/**
 * step-trim —— 在工具结果进入会话历史之前，把过大的结果截断。
 *
 * 为什么需要它：
 * 一次 grep / pwsh 拉回几万字正文时，这些字会进入会话历史，之后**每一步请求**
 * 都要把这段历史重发一遍。实测某次插件审查任务里，19 次搜索拉回约 20 万字，
 * 占整轮成本的 76%。截断发生在结果落盘之前，所以省的是后面每一步的钱。
 *
 * 为什么挂在 tools/post-execute：
 * 它是 waterfall，能在「结果已产出、尚未冻结」的时刻替换返回值。
 * 替换 value 而不是只替换 content —— content 只影响展示，模型读的仍是完整值，
 * 那样截断等于白做。
 *
 * 设计取舍：
 * 1. 不做去重拦截（tools/pre-execute 的 deny）。拦截有误伤风险，且失败后重试是
 *    合理行为，先只上这一道纯收益的闸，验证有效再加第二道。
 * 2. 截断一定附带回执：告诉模型「被省略了多少、该怎么取回」，否则它会原样重跑，
 *    省下的 token 又花回去，步数反而变多。
 * 3. 任何异常都放行原结果。这个插件坏掉可以，卡住工具不行。
 */

import { appendFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * 落盘位置。为什么不只用 console：
 * DSH 桌面版的启动日志没有稳定路径可查，验证时容易「找不到输出」而误判插件没工作。
 * 所以自己记一份，用文件是否存在就能区分三种状态：
 *   ready.json 不存在        → 插件没被加载（配置/依赖问题）
 *   ready.json 有、stats 空  → 加载成功，但一次都没触发（阈值没到或钩子没生效）
 *   stats.jsonl 有内容       → 真的在截断
 */
const STATS_DIR = join(homedir(), '.dsh', 'step-trim')
const LOADED_FILE = join(STATS_DIR, 'loaded.json')
const READY_FILE = join(STATS_DIR, 'ready.json')
const STATS_FILE = join(STATS_DIR, 'stats.jsonl')
/** 统计文件上限，超过就重置，避免长期跑下来无限增长。 */
const STATS_MAX_BYTES = 512 * 1024

/** 离线自测时置 STEP_TRIM_NO_PERSIST=1，避免测试数据污染真实统计。 */
const NO_PERSIST = process.env.STEP_TRIM_NO_PERSIST === '1'

function ensureDir() {
  if (NO_PERSIST) return false
  try {
    mkdirSync(STATS_DIR, { recursive: true })
    return true
  } catch {
    return false
  }
}

/**
 * 模块级标记：这个文件一被 import 就写。
 * 用来把「插件根本没被加载」和「加载了但 apply 没被调用」区分开——
 * 这两种失败原因完全不同，混在一起排查会走弯路。
 */
function writeLoaded() {
  try {
    if (!ensureDir()) return
    writeFileSync(
      LOADED_FILE,
      JSON.stringify({ at: new Date().toISOString(), pid: process.pid, node: process.version }, null, 2),
      'utf8',
    )
  } catch {
    /* 静默 */
  }
}

/** 写就绪标记。失败静默——落盘只是辅助，不能因为它坏了就拦住插件。 */
function writeReady(cfg) {
  try {
    if (!ensureDir()) return
    writeFileSync(
      READY_FILE,
      JSON.stringify(
        {
          plugin: 'step-trim',
          startedAt: new Date().toISOString(),
          pid: process.pid,
          node: process.version,
          config: cfg,
          statsFile: STATS_FILE,
        },
        null,
        2,
      ),
      'utf8',
    )
  } catch {
    /* 静默 */
  }
}

writeLoaded()

/** 追加一条截断记录。 */
function appendStat(record) {
  try {
    if (!ensureDir()) return
    try {
      if (statSync(STATS_FILE).size > STATS_MAX_BYTES) {
        writeFileSync(STATS_FILE, JSON.stringify({ type: 'reset', at: new Date().toISOString() }) + '\n', 'utf8')
      }
    } catch {
      /* 文件还不存在，正常 */
    }
    appendFileSync(STATS_FILE, JSON.stringify(record) + '\n', 'utf8')
  } catch {
    /* 静默 */
  }
}

const DEFAULTS = {
  /**
   * 单个工具结果的上限（字符数）。3500 字符约 1k-1.4k token。
   * 原定 20000 在实测里一次都没触发（两组共 223 条结果最大 9381），
   * 等于装了空转；降到 3500 后同一批数据每组能触发 2-3 次。
   */
  maxChars: 3500,
  /** 截断后头部保留比例，其余留给尾部。头部通常是结论，尾部是错误信息。 */
  headRatio: 0.6,
  /**
   * 按工具单独设上限，不写的工具走 maxChars。
   * read 动辄两三万字，一个文件读进来就常驻上下文，之后每一步都在重发它；
   * 但它又是模型主动取的内容，上限压到 3500 会让它拆成多次重读，反而多花步数。
   * 12000 是折中：一个正常源文件仍能一次看全，只有超大文件才断。
   */
  toolLimits: { read: 12000 },
  /**
   * 不参与截断的工具。
   * skill 返回的是技能说明书，截掉中间等于把执行依据砍残，省的字远不够赔。
   */
  skipTools: ['skill'],
  /** 是否打印每次截断的日志，用于观察效果。 */
  verbose: true,
}

function toInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function toFloat(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/** 归一化配置：用户只写想改的那几项。 */
function normalize(config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  const skip = Array.isArray(raw.skipTools) ? raw.skipTools.map((item) => String(item)) : null
  return {
    maxChars: toInt(raw.maxChars, DEFAULTS.maxChars, 1000, 400000),
    headRatio: toFloat(raw.headRatio, DEFAULTS.headRatio, 0.1, 0.9),
    skipTools: skip === null ? DEFAULTS.skipTools.slice() : skip,
    toolLimits: limitsOf(raw.toolLimits),
    verbose: raw.verbose === undefined ? DEFAULTS.verbose : Boolean(raw.verbose),
  }
}

/** 按工具的上限表：只收正数，别的一律忽略（写错了就退回大上限，不拦结果）。 */
function limitsOf(raw) {
  const out = Object.assign({}, DEFAULTS.toolLimits)
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [name, value] of Object.entries(raw)) {
    const n = Number(value)
    if (Number.isFinite(n) && n >= 500) out[String(name)] = Math.round(n)
  }
  return out
}

/** 某个工具该用多大上限：单独设了就用它，否则用全局值。 */
function limitFor(toolName, cfg) {
  const own = cfg.toolLimits[toolName]
  return typeof own === 'number' ? own : cfg.maxChars
}

/**
 * 从输出开头提取「共 N 条命中」。搜索类结果被截断后，模型最容易犯的错是
 * 只看到剩下的几条就当全部；把总数原样写进回执，它才知道还有没看的。
 */
function totalMatchesOf(text) {
  const m = /^\s*(?:Found\s+)?(\d+)\s+(?:matches?|results?)\b/i.exec(text)
  return m === null ? null : Number(m[1])
}

/** 统计换行个数：用来把「多少字符」换算成「多少行」，模型按行找东西更准。 */
function countNewlines(text) {
  let n = 0
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) n += 1
  return n
}

/**
 * 断口回执。三件事必须说清：
 * 1. 原文多大（字符 + 行数），保留了多少；
 * 2. 如果是搜索结果，总共命中多少条 —— 否则模型会把残留的几条当成全部；
 * 3. 怎么取回被省略的部分，且不要原样重跑。
 */
function trimNote(text, headPart, tailPart, omitted) {
  const totalLines = countNewlines(text) + (text.endsWith('\n') ? 0 : 1)
  const headLines = countNewlines(headPart)
  const tailLines = countNewlines(tailPart) + (tailPart !== '' && !tailPart.endsWith('\n') ? 1 : 0)
  const omitLines = Math.max(0, totalLines - headLines - tailLines)
  const size =
    omitLines > 0
      ? `原文 ${text.length} 字符、共 ${totalLines} 行，保留了开头 ${headLines} 行和结尾 ${tailLines} 行，中间 ${omitLines} 行省略`
      : `原文 ${text.length} 字符，中间 ${omitted} 字符被省略`
  const matches = totalMatchesOf(text)
  const count = matches === null ? '' : `。本次检索共 ${matches} 条命中，上面只显示了其中一部分`
  return (
    `\n\n…[step-trim 已截断：${size}${count}。` +
    `要看被省略的部分，请换更精确的取法（限定路径 / 搜索模式 / 行范围），不要原样重跑同一条命令。]\n\n`
  )
}

/**
 * 头尾保留 + 中间省略，并在断口插入回执。
 *
 * 按行边界切，不按字符硬切：字符预算只是上限，切在半行上会让模型
 * 把断掉的半句话当成完整内容，反而多跑一趟。所以头部回退到最近的换行，
 * 尾部前进到下一个换行；只有回退过头（超过预算四成）才退化为纯字符切。
 */
function cutText(text, cfg, cap) {
  // 回执本身也要占字符，先从预算里扣掉，保证截断后的总长不超这个工具的上限。
  const budget = Math.max(200, cap - 160)
  const head = Math.max(1, Math.floor(budget * cfg.headRatio))
  const tail = Math.max(0, budget - head)
  let headEnd = head
  let tailStart = text.length - tail

  if (tail > 0) {
    const headBreak = text.lastIndexOf('\n', head)
    if (headBreak >= Math.floor(head * 0.6)) headEnd = headBreak + 1
    const tailBreak = text.indexOf('\n', tailStart)
    if (tailBreak !== -1 && tailBreak + 1 <= text.length - Math.floor(tail * 0.4)) tailStart = tailBreak + 1
    // 头尾撞上了（极端配置），退回纯字符切，保证有省略、有回执。
    if (tailStart <= headEnd) {
      headEnd = head
      tailStart = text.length - tail
    }
  } else {
    tailStart = text.length
  }

  const headPart = text.slice(0, headEnd)
  const tailPart = tailStart < text.length ? text.slice(tailStart) : ''
  return headPart + trimNote(text, headPart, tailPart, text.length - headPart.length - tailPart.length) + tailPart
}

/**
 * 原地截断工具结果。
 *
 * 真实结构是实测出来的（2026-11-21 20:33 probe，argCount=3）：
 *   args[0] = 执行上下文  { name:'pwsh', arguments:{ command… }, callId… }
 *   args[1] = 结果本体    { isError, content:[{type:'text',text}], meta:{cwd},
 *                          value:{ cwd, kind, exitCode, signal, stdout, stderr… } }
 *   args[2] = next()     → 返回 { kind:'accept' }，只是决策，不携带正文
 *
 * 所以正文在 args[1] 里，必须原地改它；next() 的返回值改不动任何内容。
 * 返回 { before, after }；返回 null 表示不需要改。
 */
/**
 * 依据引擎契约构造替换决策。
 * 文档原文：PostToolDecision 里「替换内容或值（不能同时）」，
 * 「替换值会重新校验并重算内容/元数据」。所以优先替换 value——
 * 引擎会据新 value 重算 content，模型读到的自然就短了。
 * 结果对象是冻结的，一律返回新对象，绝不原地赋值。
 * 返回 null 表示无需改动。
 */
function buildValueDecision(result, cfg, cap) {
  const value = result && typeof result === 'object' ? result.value : undefined
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null

  const next = Object.assign({}, value)
  let before = 0
  let after = 0
  let changed = false
  const fields = []

  for (const key of ['stdout', 'stderr', 'text', 'output']) {
    const text = next[key]
    if (typeof text !== 'string') continue
    before += text.length
    if (text.length > cap) {
      next[key] = cutText(text, cfg, cap)
      changed = true
      fields.push('value.' + key)
    }
    after += next[key].length
  }

  if (!changed) return null
  return { decision: { kind: 'accept', value: next }, before, after, fields }
}

/** value 不可用时的退路：替换 content（展示层）。 */
function buildContentDecision(result, cfg, cap) {
  const blocks = result && typeof result === 'object' ? result.content : undefined
  if (!Array.isArray(blocks)) return null

  let before = 0
  let after = 0
  let changed = false
  const out = blocks.map((block) => {
    if (block === null || typeof block !== 'object') return block
    if (typeof block.text !== 'string') return block
    before += block.text.length
    let text = block.text
    if (text.length > cap) {
      text = cutText(text, cfg, cap)
      changed = true
    }
    after += text.length
    return text === block.text ? block : Object.assign({}, block, { text })
  })

  if (!changed) return null
  return { decision: { kind: 'accept', content: out }, before, after, fields: ['content'] }
}

function toolNameOf(exec) {
  if (exec === null || typeof exec !== 'object') return '?'
  if (typeof exec.name === 'string') return exec.name
  if (exec.tool !== null && typeof exec.tool === 'object' && typeof exec.tool.name === 'string') return exec.tool.name
  if (typeof exec.toolName === 'string') return exec.toolName
  return '?'
}

/**
 * 探测用：把参数压成可落盘的结构（只取浅层，避免循环引用）。
 * 目的是搞清这个事件的真实签名 —— 文档只说「waterfall 调 next()」，
 * 没写参数顺序，实测 next 也不在第二个位置。
 */
function describeArg(value) {
  const t = typeof value
  if (t === 'function') return { type: 'function', name: value.name || 'anonymous', src: String(value).slice(0, 100) }
  if (value === null) return { type: 'null' }
  if (t !== 'object') return { type: t, value: String(value).slice(0, 80) }
  const keys = Object.keys(value).slice(0, 24)
  const shape = {}
  for (const key of keys) {
    const item = value[key]
    if (typeof item === 'string') shape[key] = { t: 'str', len: item.length, head: item.slice(0, 50) }
    else if (typeof item === 'function') shape[key] = { t: 'fn' }
    else if (item && typeof item === 'object') {
      shape[key] = { t: Array.isArray(item) ? 'arr' : 'obj', keys: Object.keys(item).slice(0, 12) }
    } else shape[key] = { t: typeof item, v: item }
  }
  return { type: Array.isArray(value) ? 'array' : 'object', ctor: (value.constructor && value.constructor.name) || null, keys, shape }
}

/** 在参数里从后往前找第一个函数，当成 waterfall 的 next。 */
function findNext(args) {
  for (let i = args.length - 1; i >= 0; i -= 1) {
    if (typeof args[i] === 'function') return args[i]
  }
  return null
}

/** 量关键字段的字符数：判断结果到底多大、该改哪个字段。 */
function lengthsOf(result) {
  const out = {}
  if (result === null || typeof result !== 'object') return out
  if (typeof result.kind === 'string') out.kind = result.kind
  const value = result.value
  if (value && typeof value === 'object') {
    for (const key of ['stdout', 'stderr', 'text', 'output', 'content']) {
      if (typeof value[key] === 'string') out['value.' + key] = value[key].length
    }
  }
  if (Array.isArray(result.content)) {
    out.contentTexts = result.content.map((block) => (block && typeof block.text === 'string' ? block.text.length : null))
  }
  return out
}

export const name = 'step-trim'

export function apply(ctx, config) {
  const cfg = normalize(config)
  const skip = new Set(cfg.skipTools)
  /** 累计统计：插件装好后一直在记，用来判断这道闸到底有没有用。 */
  const totals = { trimmed: 0, saved: 0 }
  const probe = { used: 0 }

  // 必须用 function 且显式写出 3 个参数：cordis 依据 listener.length 判断它是不是
  // waterfall 监听器。(...args) 的 length 是 0，会被当成普通监听器，永远不被调用——
  // 这一点是实测出来的：两个参数时钩子被调用 4 次，换成 rest 参数后 0 次。
  // 同时用 arguments 兜底，即便真实参数多于 3 个也不会丢。
  ctx.on('tools/post-execute', async function (exec, result, next) {
    const args = Array.from(arguments)
    const resolvedNext = typeof next === 'function' ? next : findNext(args)
    // 透传用的原结果：任何异常路径都把它交回去，绝不返回 undefined，
    // 否则上游读 decision.kind 会拿到 undefined 而报错（实测过）。
    const passthrough = result && typeof result === 'object' ? result : args.length > 1 ? args[1] : undefined

    if (resolvedNext === null) {
      // 不是 waterfall 形态，取不到默认决策就无法改写。原样放行。
      appendStat({
        type: 'warn',
        at: new Date().toISOString(),
        reason: 'no-next-in-args',
        argCount: args.length,
        types: args.map((x) => typeof x),
      })
      return passthrough
    }

    // 取默认决策。这里的异常必须冒泡 —— 下游出错是 DSH 自己的事，
    // 吞掉会变成「结果凭空消失」，比报错严重。
    const decision = await resolvedNext()
    if (decision === null || typeof decision !== 'object') return decision === undefined ? passthrough : decision

    // 前几次把「进来什么、出去什么」都记下来，用来确认该改哪个字段。
    if (probe.used < 3) {
      probe.used += 1
      try {
        appendStat({
          type: 'probe',
          at: new Date().toISOString(),
          argCount: args.length,
          incoming: describeArg(args[1]),
          incomingLengths: lengthsOf(args[1]),
          outgoing: describeArg(decision),
          outgoingLengths: lengthsOf(decision),
        })
      } catch {
        /* 探测失败不影响主流程 */
      }
    }

    // 决策不是 accept 就说明上游已经否决/拦截了这次结果，没必要再动内容。
    if (typeof decision.kind === 'string' && decision.kind !== 'accept') return decision

    try {
      const toolName = toolNameOf(args[0])
      if (skip.has(toolName)) return decision

      // 正文在 args[1]（结果本体）里，但它被冻结了 —— 只能构造新决策交回去。
      const target = args.length > 1 && args[1] && typeof args[1] === 'object' ? args[1] : result
      const cap = limitFor(toolName, cfg)
      let stats = buildValueDecision(target, cfg, cap)
      if (stats === null) stats = buildContentDecision(target, cfg, cap)
      if (stats === null) return decision

      totals.trimmed += 1
      totals.saved += stats.before - stats.after
      const saved = stats.before - stats.after
      appendStat({
        type: 'trim',
        at: new Date().toISOString(),
        tool: toolName,
        cap,
        before: stats.before,
        after: stats.after,
        saved,
        fields: stats.fields,
      })
      if (cfg.verbose) {
        console.log(
          `[step-trim] 截断 ${toolName}：${stats.before} → ${stats.after} 字符` +
            `（省 ${saved}）｜累计 ${totals.trimmed} 次 / ${totals.saved} 字符`,
        )
      }
      // 保留下游可能挂上的 additionalContexts，别丢。
      if (Array.isArray(decision.additionalContexts) && decision.additionalContexts.length > 0) {
        return Object.assign({}, stats.decision, { additionalContexts: decision.additionalContexts })
      }
      return stats.decision
    } catch (error) {
      // 只有「截断」本身失败才降级放行，原样交回默认决策。
      console.warn('[step-trim] 截断失败，放行原结果：', error && error.message ? error.message : error)
      appendStat({ type: 'warn', at: new Date().toISOString(), reason: 'trim-error', message: String(error && error.message) })
      return decision
    }
  })

  writeReady(cfg)
  const own = Object.entries(cfg.toolLimits)
    .map(([tool, cap]) => `${tool} ${cap}`)
    .join('、')
  console.log(
    `[step-trim] 已就绪：单条结果上限 ${cfg.maxChars} 字符` +
      (own === '' ? '' : `，单独上限 ${own}`) +
      `，跳过 [${cfg.skipTools.join(', ') || '无'}]｜记录 ${STATS_FILE}`,
  )
}
