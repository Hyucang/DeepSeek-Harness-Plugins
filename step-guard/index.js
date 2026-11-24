/**
 * 步数管家 —— 把「来回趟数」压下来。
 *
 * 前三层省的是每一步的单价（关工具、截结果），这一层动的是步数本身：
 *   1. 同一条调用又跑一遍 → 在结果后面直接说明「这是第 N 步的同一份结果」，
 *      模型不用再花一步去确认自己刚才看过什么。
 *   2. 连续只查看、不动手超过阈值 → 往当前这轮里插一句提醒（steer），
 *      让它先把最小改动落地，而不是无限探路。
 *   3. 每轮结束记一笔账单（步数 / 触发次数），用来判断到底有没有变少。
 *
 * 为什么不用 tools/pre-execute 的 deny 去拦重复调用：
 * deny 只能省一次执行的时间，模型该发的调用还是发了，步数一点没少；
 * 反而可能把「同一条命令、不同时机」的正常用法误伤掉。先只做「说明白」这一件。
 *
 * 所有判断都以「会话」为单位；拿不到会话 id 时只计数、不打扰模型。
 */

import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

const DIR = join(homedir(), '.dsh', 'step-guard')
const READY_FILE = join(DIR, 'ready.json')
const STATS_FILE = join(DIR, 'stats.jsonl')
const PROBE_FILE = join(DIR, 'probe.jsonl')
const STATS_MAX_BYTES = 512 * 1024

/** 离线自测时置 STEP_GUARD_NO_PERSIST=1，避免测试数据混进真实统计。 */
const NO_PERSIST = process.env.STEP_GUARD_NO_PERSIST === '1'

const DEFAULTS = {
  enabled: true,
  /** 重复调用的判定窗口：窗口内同工具同参数再出现，就算「又跑了一遍」。 */
  windowMs: 30 * 60 * 1000,
  /** 在结果尾部说明重复。 */
  dedupe: true,
  /** 连续只读多少步后提醒一次（0 = 不提醒）。 */
  readOnlyLimit: 6,
  /** 检测「用 shell 当编辑器」（读→替换→写回），提示改用 edit。默认开。 */
  shellEditHint: true,
  /** 结果尾部附带「本轮第 N 步」，给模型一点进度感；默认关，怕变成噪音。 */
  stepCounter: false,
  /**
   * 两次调用之间的空档超过这个时长，就当「换了一轮」，所有计数清零。
   * 宿主没有可靠的轮次结束事件（DSH 的 turn/end 只写进会话日志，不广播），
   * 所以用空闲间隔来近似轮边界：同一轮里模型连续动手不会停这么久，
   * 而用户看完结论、打完「继续」之间的空档一定超过它。
   */
  idleResetMs: 90 * 1000,
  verbose: true,
}

/** 只查看、不产生改动的工具。命令类的写入由 commandWrites() 判断。 */
const READ_ONLY_TOOLS = new Set([
  'read',
  'grep',
  'glob',
  'ls',
  'list_dir',
  'list_files',
  'web_search',
  'web_fetch',
  'search',
  'search_files',
  'find_files',
  'get_file',
  'view_image',
])

/** 命令里出现这些就视为「动手了」（写入 / 改动 / 执行构建）。 */
const WRITE_HINTS = [
  /(^|\s)>\s*[^\s]/,
  /(^|\s)>>/, 
  /(^|\s)sed\s+-i/,
  /\bset-content\b/i,
  /\bout-file\b/i,
  /\bnew-item\b/i,
  /\bremove-item\b/i,
  /\bmove-item\b/i,
  /\bcopy-item\b/i,
  /\bnpm\s+(run|i|install|ci)\b/i,
  /\bgit\s+(commit|add|checkout|reset|apply|merge|rebase)\b/i,
  /\bnode\s+\S+\.m?js\b/i,
]

function ensureDir() {
  if (NO_PERSIST) return false
  try {
    mkdirSync(DIR, { recursive: true })
    return true
  } catch {
    return false
  }
}

function writeReady(cfg) {
  try {
    if (!ensureDir()) return
    writeFileSync(
      READY_FILE,
      JSON.stringify({ plugin: 'step-guard', startedAt: new Date().toISOString(), pid: process.pid, config: cfg }, null, 2),
      'utf8',
    )
  } catch {
    /* 落盘只是辅助 */
  }
}

function appendLine(file, record) {
  try {
    if (!ensureDir()) return
    try {
      if (statSync(file).size > STATS_MAX_BYTES) {
        writeFileSync(file, JSON.stringify({ type: 'reset', at: new Date().toISOString() }) + '\n', 'utf8')
      }
    } catch {
      /* 还没有文件，正常 */
    }
    appendFileSync(file, JSON.stringify(record) + '\n', 'utf8')
  } catch {
    /* 静默 */
  }
}

function toInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function normalize(config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  return {
    enabled: raw.enabled === undefined ? DEFAULTS.enabled : Boolean(raw.enabled),
    windowMs: toInt(raw.windowMs, DEFAULTS.windowMs, 10_000, 8 * 60 * 60 * 1000),
    dedupe: raw.dedupe === undefined ? DEFAULTS.dedupe : Boolean(raw.dedupe),
    readOnlyLimit: toInt(raw.readOnlyLimit, DEFAULTS.readOnlyLimit, 0, 200),
    shellEditHint: raw.shellEditHint === undefined ? DEFAULTS.shellEditHint : Boolean(raw.shellEditHint),
    stepCounter: raw.stepCounter === undefined ? DEFAULTS.stepCounter : Boolean(raw.stepCounter),
    idleResetMs: toInt(raw.idleResetMs, DEFAULTS.idleResetMs, 0, 30 * 60 * 1000),
    verbose: raw.verbose === undefined ? DEFAULTS.verbose : Boolean(raw.verbose),
  }
}

/** 从各种可能的宿主对象里找出会话 id；找不到就返回 undefined。 */
function sessionIdOf(value) {
  if (value === null || typeof value !== 'object') return undefined
  const direct = [value.sessionId, value.session?.id, value.agent?.session?.id, value.agent?.sessionId, value.agent?.id]
  for (const item of direct) {
    if (typeof item === 'string' && item !== '') return item
  }
  return undefined
}

function toolNameOf(exec) {
  if (exec === null || typeof exec !== 'object') return '?'
  if (typeof exec.name === 'string') return exec.name
  if (exec.tool !== null && typeof exec.tool === 'object' && typeof exec.tool.name === 'string') return exec.tool.name
  if (typeof exec.toolName === 'string') return exec.toolName
  return '?'
}

function argsOf(exec) {
  if (exec === null || typeof exec !== 'object') return {}
  const value = exec.arguments ?? exec.args ?? exec.input
  return value !== null && typeof value === 'object' ? value : {}
}

/**
 * 把参数压成一个稳定的键：键排序、去掉首尾空白的字符串、长文本取摘要。
 * 目的是「同一条命令」能判成同一个键，而不会因为空格或键顺序不同漏判。
 */
/**
 * 不参与比对参数：只影响说明，不影响结果。
 * description 是模型给这条命令写的一行说明，同一条命令跑两次说明往往换个说法；
 * 拿它进比对，会把「完全相同的重跑」判成「不是重复」——实测就这么漏过三次连跑。
 */
const IGNORED_ARGS = new Set(['description', 'timeout', 'timeoutMs', 'label'])

function callKey(tool, args) {
  const parts = []
  for (const key of Object.keys(args).sort()) {
    if (IGNORED_ARGS.has(key)) continue
    const value = args[key]
    if (value === null || value === undefined) continue
    if (typeof value === 'string') {
      const text = value.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim()
      parts.push(key + '=' + (text.length > 400 ? text.slice(0, 400) + '#' + hashOf(text) : text))
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      parts.push(key + '=' + String(value))
    } else {
      parts.push(key + '=' + hashOf(JSON.stringify(value)))
    }
  }
  return tool + '|' + parts.join('&')
}

function hashOf(text) {
  try {
    return createHash('sha1').update(String(text)).digest('hex').slice(0, 12)
  } catch {
    return 'nohash'
  }
}

/** 结果的指纹：长度 + 头尾各 200 字。用来判断「是不是同一份结果」。 */
function fingerprintOf(text) {
  if (typeof text !== 'string') return ''
  return text.length + ':' + hashOf(text.slice(0, 200) + '\u0000' + text.slice(-200))
}

function textOf(result) {
  const blocks = result && typeof result === 'object' ? result.content : undefined
  if (!Array.isArray(blocks)) return ''
  return blocks.map((block) => (block && typeof block.text === 'string' ? block.text : '')).join('\n')
}

/** 这次调用算不算「动手」。命令类工具看命令串里有没有写入痕迹。 */
function isReadOnlyCall(tool, args) {
  if (READ_ONLY_TOOLS.has(tool)) return true
  if (tool !== 'pwsh' && tool !== 'bash' && tool !== 'shell') return false
  const command = String(args.command ?? args.cmd ?? args.script ?? '')
  if (command === '') return true
  return !WRITE_HINTS.some((pattern) => pattern.test(command))
}

/**
 * 是不是拿 shell 在改既有文件（读 → 替换 → 写回）。
 * 要求「写回 API」与「读入 API 或替换动作」同时出现，避免把「生成一份新报告」误判。
 */
function isShellEdit(tool, args) {
  if (tool !== 'pwsh' && tool !== 'bash' && tool !== 'shell') return false
  const command = String(args.command ?? args.cmd ?? args.script ?? '')
  if (command === '') return false
  if (!SHELL_WRITE_API.some((pattern) => pattern.test(command))) return false
  return SHELL_READ_API.some((pattern) => pattern.test(command)) || SHELL_MUTATE.some((pattern) => pattern.test(command))
}

/** 只读调用里，问用户、跑子代理这种明显不是在探路的，不该算「空转」。 */
const NEUTRAL_TOOLS = new Set(['ask_user_question', 'todo_write', 'todo_read', 'task', 'subagent'])

/**
 * 「用 shell 当编辑器」的三件套：读文件、字符串替换、写回。
 * 只有三样凑齐才提示——单纯写新文件、单纯生成报告不在此列。
 */
const SHELL_WRITE_API = [
  /\bset-content\b/i,
  /\bout-file\b/i,
  /\badd-content\b/i,
  /\bwritealltext\b/i,
  /\bwritealllines\b/i,
  /\bwritefilesync\b/i,
]
const SHELL_READ_API = [
  /\bget-content\b/i,
  /\breadalltext\b/i,
  /\breadalllines\b/i,
  /\breadfilesync\b/i,
]
const SHELL_MUTATE = [/\.replace\(/i, /\s-replace\b/i, /\bsed\s+-i/i, /\bperl\s+-i/i]

export const name = 'step-guard'

export const inject = ['tools', 'agents']

export function apply(ctx, config) {
  const cfg = normalize(config)
  /** 会话状态：{ steps, readStreak, nudged, startedAt, seen: Map<callKey, {step, at, fp}> } */
  const sessions = new Map()
  const totals = { calls: 0, duplicates: 0, nudges: 0, shellEdits: 0 }
  let probeLeft = 3

  function stateOf(bucket, sessionId) {
    const key = bucket ?? 'unknown'
    let state = sessions.get(key)
    if (state === undefined) {
      state = {
        sessionId: typeof sessionId === 'string' && sessionId !== '' ? sessionId : undefined,
        steps: 0,
        readStreak: 0,
        nudged: false,
        shellEditHints: 0,
        shellEditAt: -99,
        startedAt: Date.now(),
        lastCallAt: 0,
        seen: new Map(),
      }
      sessions.set(key, state)
      if (sessions.size > 60) {
        const oldest = sessions.keys().next().value
        if (oldest !== undefined) sessions.delete(oldest)
      }
    }
    return state
  }

  /** 按会话 id 找状态：bucket 可能是 cwd，所以要再按 state.sessionId 扫一遍。 */
  function stateBySession(sessionId) {
    const direct = sessions.get(sessionId ?? 'unknown')
    if (direct !== undefined) return direct
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    for (const state of sessions.values()) {
      if (state.sessionId === sessionId) return state
    }
    return undefined
  }

  /** 往当前这一轮插一句话。拿不到会话或投递服务就放弃，绝不因此卡住工具。 */
  function steer(sessionId, text) {
    if (typeof sessionId !== 'string' || sessionId === '') return false
    let controller
    try {
      controller = ctx.get('sessionController')
    } catch {
      return false
    }
    if (controller === undefined || controller === null || typeof controller.prompt !== 'function') return false
    const requestId =
      globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`
    try {
      void controller
        .prompt(
          {
            requestId,
            sessionId,
            mode: 'steer',
            content: [{ type: 'text', text }],
            clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
          new AbortController().signal,
        )
        .catch(() => {})
      return true
    } catch {
      return false
    }
  }

  /** 一轮结束：计数全部清零，账单落一行。宿主轮次事件不可靠时，也由空闲间隔调用。 */
  function resetTurn(state, reason) {
    if (state.steps > 0) {
      appendLine(STATS_FILE, {
        type: 'turn',
        at: new Date().toISOString(),
        session: state.sessionId ?? 'unknown',
        steps: state.steps,
        nudged: state.nudged === true,
        reason,
        durationMs: Date.now() - state.startedAt,
      })
    }
    state.steps = 0
    state.readStreak = 0
    state.nudged = false
    state.shellEditHints = 0
    state.shellEditAt = -99
    state.startedAt = Date.now()
    state.seen.clear()
  }

  /** 把追加的一行塞进结果正文：沿用 content 替换（展示层），保留其它块。 */
  function withExtra(result, decision, extra) {
    if (extra === '') return decision
    const blocks = result && typeof result === 'object' ? result.content : undefined
    if (!Array.isArray(blocks) || blocks.length === 0) {
      return Object.assign({}, decision, { content: [{ type: 'text', text: extra }] })
    }
    const tail = []
    let placed = false
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      if (typeof blocks[i]?.text === 'string') {
        tail[i] = Object.assign({}, blocks[i], { text: blocks[i].text + extra })
        placed = true
        break
      }
    }
    if (!placed) return Object.assign({}, decision, { content: blocks.concat([{ type: 'text', text: extra }]) })
    const out = blocks.map((block, index) => (tail[index] === undefined ? block : tail[index]))
    return Object.assign({}, decision, { content: out })
  }

  const disposeHook = ctx.on('tools/post-execute', async function (exec, result, next) {
    const args = Array.from(arguments)
    const resolvedNext = typeof next === 'function' ? next : findNext(args)
    const passthrough = result && typeof result === 'object' ? result : args.length > 1 ? args[1] : undefined

    if (resolvedNext === null) return passthrough
    const decision = await resolvedNext()
    if (decision === null || typeof decision !== 'object') return decision === undefined ? passthrough : decision
    if (cfg.enabled !== true) return decision
    if (typeof decision.kind === 'string' && decision.kind !== 'accept') return decision

    try {
      const execArg = args.length > 0 ? args[0] : undefined
      const target = args.length > 1 && args[1] && typeof args[1] === 'object' ? args[1] : result

      // 头几次把真实结构记下来：不同版本的字段名不一定一样，靠猜会白忙。
      if (probeLeft > 0) {
        probeLeft -= 1
        appendLine(PROBE_FILE, {
          at: new Date().toISOString(),
          execKeys: execArg === null || typeof execArg !== 'object' ? [] : Object.keys(execArg),
          execSessionId: sessionIdOf(execArg) ?? null,
          resultKeys: target === null || typeof target !== 'object' ? [] : Object.keys(target),
          tool: toolNameOf(execArg),
          argKeys: Object.keys(argsOf(execArg)),
        })
      }

      const tool = toolNameOf(execArg)
      const sessionId = sessionIdOf(execArg)
      // 拿不到会话 id 时，至少按工作目录分桶——否则两个会话跑同一条命令会被误判成重复。
      const cwd = String(target?.meta?.cwd ?? execArg?.cwd ?? '')
      const bucket = sessionId ?? (cwd === '' ? 'unknown' : 'cwd:' + cwd)
      const state = stateOf(bucket, sessionId)
      const now = Date.now()
      // 空档够长就当成新的一轮。宿主没有可靠的轮次结束事件（turn/end 只写日志、不广播），
      // 这是唯一稳定的轮边界信号：同一轮里连续动手不会停这么久，用户打完「继续」一定超过它。
      if (cfg.idleResetMs > 0 && state.lastCallAt > 0 && now - state.lastCallAt >= cfg.idleResetMs) {
        resetTurn(state, 'idle')
      }
      state.lastCallAt = now
      state.steps += 1
      totals.calls += 1

      const callArgs = argsOf(execArg)
      const key = callKey(tool, callArgs)
      const text = textOf(target)
      const fp = fingerprintOf(text)
      const previous = state.seen.get(key)

      let extra = ''

      // 1. 重复调用：同一份结果就直说，不再让模型自己比对两遍。
      if (cfg.dedupe && previous !== undefined && now - previous.at < cfg.windowMs) {
        totals.duplicates += 1
        const same = previous.fp !== '' && previous.fp === fp
        extra +=
          `\n\n…[步数管家] 这条调用与第 ${previous.step} 步完全相同` +
          (same ? '，结果一字不差，直接用上面的内容，不要再跑一次。' : '；结果不同，说明环境变了。') +
          ']\n'
        appendLine(STATS_FILE, {
          type: 'duplicate',
          at: new Date().toISOString(),
          session: bucket,
          step: state.steps,
          tool,
          same,
          gapSteps: state.steps - previous.step,
        })
      }
      state.seen.set(key, { step: state.steps, at: now, fp })
      if (state.seen.size > 200) {
        const oldest = state.seen.keys().next().value
        if (oldest !== undefined) state.seen.delete(oldest)
      }

      // 2. 连续只查看不动手：提醒一次就够，重复提醒只会变成噪音。
      if (NEUTRAL_TOOLS.has(tool)) {
        state.readStreak = 0
      } else if (isReadOnlyCall(tool, callArgs)) {
        state.readStreak += 1
      } else {
        state.readStreak = 0
        state.nudged = false
      }
      if (cfg.readOnlyLimit > 0 && state.readStreak >= cfg.readOnlyLimit && state.nudged !== true) {
        const limit = cfg.readOnlyLimit
        const sent = steer(
          sessionId,
          `［步数管家］你已经连续 ${limit} 步只在查看、没动手。` +
            '把手上最小的一步先落下来（改文件 / 写配置 / 跑一次验证），需要细节再回来查；' +
            '不要再用同类搜索重复确认同一件事。',
        )
        if (sent) {
          state.nudged = true
          totals.nudges += 1
          appendLine(STATS_FILE, {
            type: 'nudge',
            at: new Date().toISOString(),
            session: bucket,
            step: state.steps,
            readStreak: state.readStreak,
          })
          if (cfg.verbose) console.log(`[step-guard] 连续 ${limit} 步只读，已提醒（${sessionId ?? 'unknown'}）`)
        }
      }

      // 3. 用 shell 当编辑器：读 → 替换 → 写回，edit 一步就能干完。
      if (cfg.shellEditHint === true && isShellEdit(tool, callArgs)) {
        // 每轮最多提示 2 次、间隔至少 5 步：说多了只会变成背景噪音。
        if (state.shellEditHints < 2 && state.steps - state.shellEditAt >= 5) {
          state.shellEditHints += 1
          state.shellEditAt = state.steps
          totals.shellEdits += 1
          extra +=
            '\n\n…[步数管家] 这条命令是在用 shell 改文件内容（读 → 字符串替换 → 写回）。' +
            '同样的改动走 edit 一步就能落：精确替换、出错会明确告诉你没匹配上，改完也不必回读校验。下次直接 edit。\n'
          appendLine(STATS_FILE, {
            type: 'shell-edit',
            at: new Date().toISOString(),
            session: bucket,
            step: state.steps,
            tool,
            head: String(callArgs.command ?? callArgs.cmd ?? callArgs.script ?? '').slice(0, 160),
          })
        }
      }

      // 4. 可选：结果尾部带一句本轮进度。
      if (cfg.stepCounter) extra += `\n[第 ${state.steps} 步]\n`

      if (extra === '') return decision
      if (cfg.verbose && extra.includes('步数管家')) {
        console.log(`[step-guard] ${tool} 第 ${state.steps} 步：已标注重复调用`)
      }
      return withExtra(target, decision, extra)
    } catch (error) {
      // 这一层只做「多说一句」，任何失败都原样放行。
      appendLine(STATS_FILE, {
        type: 'warn',
        at: new Date().toISOString(),
        reason: 'guard-error',
        message: String(error && error.message !== undefined ? error.message : error),
      })
      return decision
    }
  })

  // 宿主如果有轮次结束事件，也接一下（当前 DSH 只把它写进会话日志、不广播，收不到；
  // 保留是为了兼容将来会广播的实现。真正兜底的是上面的空闲间隔判定）。
  ctx.on('turn/end', (payload) => {
    try {
      const sessionId = sessionIdOf(payload)
      const state = stateBySession(sessionId)
      if (state === undefined) return
      resetTurn(state, 'turn-end')
    } catch {
      /* 清账失败不影响下一步 */
    }
  })

  /** 面板/排查用：当前会话的状态快照。 */
  const status = () => ({
    enabled: cfg.enabled,
    readOnlyLimit: cfg.readOnlyLimit,
    shellEditHint: cfg.shellEditHint,
    windowMinutes: Math.round(cfg.windowMs / 60000),
    idleMinutes: cfg.idleResetMs === 0 ? 0 : Math.round((cfg.idleResetMs / 60000) * 10) / 10,
    totals: { ...totals },
    sessions: [...sessions.entries()].map(([id, state]) => ({
      session: id,
      steps: state.steps,
      readStreak: state.readStreak,
      nudged: state.nudged,
    })),
  })

  writeReady(cfg)
  console.log(
    `[step-guard] 已就绪：重复说明 ${cfg.dedupe ? '开' : '关'}，只读提醒阈值 ${cfg.readOnlyLimit} 步` +
      `，shell 改文件提示 ${cfg.shellEditHint ? '开' : '关'}` +
      `，空档 ${cfg.idleResetMs === 0 ? '不判定轮次' : Math.round(cfg.idleResetMs / 1000) + ' 秒算新一轮'}` +
      `｜记录 ${STATS_FILE}`,
  )

  return { status, dispose: disposeHook, readStats: () => readStatsTail() }
}

/** 调试用：读最近 40 行账单。 */
function readStatsTail() {
  try {
    const text = readFileSync(STATS_FILE, 'utf8')
    return text.trim().split('\n').slice(-40)
  } catch {
    return []
  }
}

function findNext(args) {
  for (let i = args.length - 1; i >= 0; i -= 1) {
    if (typeof args[i] === 'function') return args[i]
  }
  return null
}
