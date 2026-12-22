/**
 * 会话调度台 —— Host 半。
 *
 * 只做三件事：
 *   1. 面板的数据口：读/写「我的要求」（rules.md）、读面板对话记录（panel-log.json）。
 *   2. 派发：为**每一条**消息临时建一条 dispatcher 会话，喂进去、等回复、立刻归档。
 *      —— 这样调度台永远只看得到：系统提示词 + 我的要求 + 会话清单，看不到任何历史。
 *   3. 收尾：把旧的「调度台」工作区和那条常驻会话从侧边栏抹掉（目录和日志都留着）。
 *
 * 不读对话正文、不改会话日志。
 */

export const name = 'session-dispatch-host'
export const inject = ['webServer', 'workspaceRegistry', 'sessionController', 'agentPresets', 'sessionQuery']

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { beginAttachments, bindSession, endAttachments, resolveAttachments } from './attachments.js'

/** 旧常驻会话的固定 id：只用于让八卦盘那条太极入口还能认出来。 */

const DEFAULT_RULES = `- 按会话标题和最近内容判断该派给哪条已有会话。
- 找不到明确的对应会话就不派，不要新建会话。
`

function dispatchDataDir() {
  const home = String(process.env.DSH_HOME || '').trim() || join(homedir(), '.dsh')
  return join(home, 'session-dispatch')
}

const MAX_LOG_ENTRIES = 120

function isLoopbackHost(hostHeader) {
  const host = String(hostHeader ?? '').trim().toLowerCase()
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

function readJsonBody(req, limitBytes = 262144) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limitBytes) {
        reject(new Error('请求体过大'))
        try {
          req.destroy()
        } catch {
          /* 忽略 */
        }
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (raw === '') {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch (error) {
        reject(new Error('请求体不是 JSON'))
      }
    })
    req.on('error', (error) => reject(error))
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/* 图片：与内置输入框同一套类型，发出去也是同一种 content part。 */
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const IMAGE_COUNT_MAX = 8
const IMAGE_TOTAL_MAX = 24 * 1024 * 1024

function pickImages(input) {
  const list = Array.isArray(input) ? input : []
  const out = []
  let total = 0
  for (const item of list) {
    if (out.length >= IMAGE_COUNT_MAX) break
    if (!item || typeof item !== 'object') continue
    const mediaType = typeof item.mediaType === 'string' ? item.mediaType.toLowerCase() : ''
    if (!IMAGE_TYPES.includes(mediaType)) continue
    const data = typeof item.data === 'string' ? item.data : ''
    if (data === '') continue
    const bytes = Math.floor((data.length * 3) / 4)
    if (total + bytes > IMAGE_TOTAL_MAX) break
    total += bytes
    out.push({
      type: 'image',
      mediaType,
      data,
      name: typeof item.name === 'string' ? item.name.slice(0, 120) : undefined,
    })
  }
  return out
}

export function apply(ctx, config) {
  const workspacePath = String((config && config.workspacePath) || '').trim() || join(dispatchDataDir(), 'dispatch')
  const preset = String((config && config.preset) || 'dispatcher')
  const distillerPreset = String((config && config.distillerPreset) || 'distiller')
  // 调度员只做一次判断，不需要高强度推理：降档能省掉一大截等待。
  const dispatcherEffort = String((config && config.dispatcherEffort) || 'low')
  const panelTitle = String((config && config.title) || '调度台')
  const base = workspacePath.replace(/[\\/]+$/, '')
  try { mkdirSync(base, { recursive: true }) } catch { /* 忽略 */ }
  // 在线诊断默认关闭：工作区里放一个 .dev 文件才注册（它能建会话、删会话）。
  const devMode = existsSync(join(base, '.dev'))
  const aliasesFile = String((config && config.aliasesFile) || '').trim() || join(dispatchDataDir(), 'aliases.json')
  const rulesFile = String((config && config.rulesFile) || '').trim() || join(base, 'rules.md')
  const logFile = String((config && config.logFile) || '').trim() || join(base, 'panel-log.json')

  const service = (key) => {
    try {
      return typeof ctx.get === 'function' ? ctx.get(key) : undefined
    } catch {
      return undefined
    }
  }

  function readRules() {
    try {
      return readFileSync(rulesFile, 'utf8')
    } catch {
      return ''
    }
  }

  function writeRules(text) {
    mkdirSync(dirname(rulesFile), { recursive: true })
    writeFileSync(rulesFile, text, 'utf8')
  }

  const compactFile = join(base, 'rules.compact.json')

  function fingerprint(text) {
    return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 32)
  }

  function readCompactCache() {
    try {
      const parsed = JSON.parse(readFileSync(compactFile, 'utf8'))
      if (parsed && typeof parsed.hash === 'string' && typeof parsed.text === 'string') return parsed
    } catch {
      /* 没缓存 */
    }
    return undefined
  }

  /**
   * 要求永远以「精炼版」进派发：原文一变就重新压一次，压过就复用缓存。
   * 压不动（模型不可用）就退回原文，绝不挡住派发。
   */
  async function ensureCompactRules() {
    const raw = readRules().trim()
    if (raw === '') return ''
    const hash = fingerprint(raw)
    const cached = readCompactCache()
    // manual：用户在「派发规矩」里直接改过的成品，原文没变就一直用它，不再重压。
    if (cached && cached.hash === hash && cached.text.trim() !== '') return cached.text.trim()
    let compacted = ''
    try {
      const result = await runOnce(COMPACT_PROMPT + raw, distillerPreset)
      compacted = String((result && result.reply) || '').trim()
    } catch (error) {
      console.warn('[session-dispatch] 要求精炼失败，先用原文：', error && error.message ? error.message : error)
    }
    if (compacted === '') return raw
    try {
      mkdirSync(dirname(compactFile), { recursive: true })
      writeFileSync(compactFile, JSON.stringify({ hash, at: Date.now(), text: compacted }, null, 2), 'utf8')
    } catch (error) {
      console.warn('[session-dispatch] 精炼缓存写不了：', error && error.message ? error.message : error)
    }
    return compacted
  }

  function ensureRules() {
    if (existsSync(rulesFile)) return
    try {
      writeRules(DEFAULT_RULES)
      console.log('[session-dispatch] 已生成要求文件：' + rulesFile)
    } catch (error) {
      console.warn('[session-dispatch] 要求文件不可写：', error && error.message ? error.message : error)
    }
  }

  function readLog() {
    try {
      const parsed = JSON.parse(readFileSync(logFile, 'utf8'))
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }

  function appendLog(entry) {
    const log = readLog()
    log.push(entry)
    const kept = log.slice(-MAX_LOG_ENTRIES)
    try {
      mkdirSync(dirname(logFile), { recursive: true })
      writeFileSync(logFile, JSON.stringify(kept, null, 2) + '\n', 'utf8')
    } catch (error) {
      console.warn('[session-dispatch] 面板记录不可写：', error && error.message ? error.message : error)
    }
    return kept
  }

  /** 从一条会话的当前模型面里，取最后一条带文字的助手回复。 */
  /**
   * 派发工具（dispatch_to_session / new_session）已经跑完的迹象。
   * 拿到它的结果文本就够当回执了，不用再让模型多说一句——那是白白多一步。
   */
  async function readDispatchResult(sessionId) {
    const sessionQuery = service('sessionQuery')
    if (sessionQuery === undefined || typeof sessionQuery.readSurface !== 'function') return ''
    let snapshot
    try {
      snapshot = await sessionQuery.readSurface(sessionId)
    } catch {
      return ''
    }
    const events = snapshot && Array.isArray(snapshot.events) ? snapshot.events : []
    const targets = new Set()
    let text = ''
    for (const event of events) {
      if (!event) continue
      const data = event.data || {}
      if (event.type === 'tool/call') {
        const name = String(data.name || '')
        if (name === 'dispatch_to_session' || name === 'new_session') targets.add(String(data.callId || ''))
      } else if (event.type === 'tool/result') {
        const callId = String(data.toolCallId || '')
        if (!targets.has(callId)) continue
        const message = data.message || {}
        const blocks = Array.isArray(message.content) ? message.content : []
        const joined = blocks
          .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text)
          .join('')
          .trim()
        if (joined !== '') text = joined
      }
    }
    return text
  }
  async function readReply(sessionId) {
    const sessionQuery = service('sessionQuery')
    if (sessionQuery === undefined || typeof sessionQuery.readSurface !== 'function') return ''
    let snapshot
    try {
      snapshot = await sessionQuery.readSurface(sessionId)
    } catch {
      return ''
    }
    const events = snapshot && Array.isArray(snapshot.events) ? snapshot.events : []
    let text = ''
    for (const event of events) {
      if (!event || event.type !== 'assistant/message') continue
      const message = event.data && event.data.message ? event.data.message : undefined
      const blocks = message && Array.isArray(message.content) ? message.content : []
      const joined = blocks
        .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('')
        .trim()
      if (joined !== '') text = joined
    }
    return text
  }

  /**
   * 收掉一条临时会话：先等这一轮真的停下，再归档；归档拒绝就带 stopActivity 再来，
   * 最多试三次。归档成功才删磁盘目录——先删目录会让侧边栏留一条幽灵。
   */
  async function retireSession(sessionId) {
    const registry = service('workspaceRegistry')
    if (registry === undefined || typeof registry.archiveSession !== 'function') return false
    const controller = service('sessionController')
    for (let wait = 0; wait < 12; wait += 1) {
      let running = false
      try {
        const page = controller === undefined ? null : await controller.list({})
        const row = ((page && page.items) || []).find((item) => item && item.sessionId === sessionId)
        running = !!(row && row.running)
      } catch {
        running = false
      }
      if (!running) break
      await sleep(250)
    }
    // 最多试 3 次，之后放弃并记一笔——不无限重试，免得一条坏会话拖住整个进程。
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await registry.archiveSession(sessionId, attempt === 0 ? {} : { stopActivity: true })
        sweepSession(sessionId)
        return true
      } catch (error) {
        if (attempt === 2) {
          console.warn('[session-dispatch] 归档临时会话失败，放弃：', sessionId, error && error.message ? error.message : error)
        }
        await sleep(320)
      }
    }
    return false
  }
  /** 会话存储根目录：临时会话用完全删掉，磁盘上不留垃圾。 */
  const sessionsRoot = process.env.DSH_HOME
    ? join(process.env.DSH_HOME, 'sessions')
    : join(homedir(), '.dsh', 'sessions')

  function sweepSession(sessionId) {
    if (!/^session-[0-9a-fA-F-]{8,}$/.test(sessionId)) return false
    let buckets = []
    try {
      buckets = readdirSync(sessionsRoot, { withFileTypes: true })
    } catch {
      return false
    }
    let removed = false
    for (const bucket of buckets) {
      if (!bucket || typeof bucket.isDirectory !== 'function' || !bucket.isDirectory()) continue
      const dir = join(sessionsRoot, bucket.name, sessionId)
      if (!existsSync(dir)) continue
      try {
        rmSync(dir, { recursive: true, force: true })
        removed = true
      } catch (error) {
        console.warn('[session-dispatch] 清理临时会话失败：', sessionId, error && error.message ? error.message : error)
      }
    }
    return removed
  }
  async function composePrompt(text, manifest) {
    const rules = (await ensureCompactRules()).trim()
    const lines = [
      '【派发规矩】',
      rules === '' ? '（还没写）' : rules,
      '',
      '【本次请求】',
      text,
    ]
    const images = Array.isArray(manifest) ? manifest : []
    if (images.length > 0) {
      lines.push('', '【附件】')
      lines.push('图片已经在你手里（上图），同时也在派发通道里。')
      lines.push('正文里的［图1］［图2］是用户在草稿里标好的位置，不是装饰：连标记一起原样转达，别删、别改编号、别自己另编号。')
      lines.push('派发时把要带过去的 id 写进 attachments 参数，原图会按用户贴的顺序过去，不用你描述图片内容：')
      for (const image of images) {
        lines.push('- ' + image.id + '：' + image.mediaType + (image.name ? '，' + image.name : '') + '，' + image.bytes)
      }
    }
    return lines.join('\n')
  }

  /**
   * 派发用的临时归属：把「调度台」这个工作区临时挂上，让临时会话显示在它下面，
   * 而不是落到「未分组」。跑完再摘掉。用户自己登记过同名工作区就不动它。
   */
  // 并行派发共用同一个临时工作区：用引用计数，最后一条结束才摘掉。
  let workspaceUsers = 0
  let workspaceHandle = null

  async function openDispatchWorkspace() {
    if (workspaceUsers === 0) workspaceHandle = await resolveDispatchWorkspace()
    workspaceUsers += 1
    return workspaceHandle
  }

  async function resolveDispatchWorkspace() {
    const registry = service('workspaceRegistry')
    if (registry === undefined) return null
    const target = workspacePath.replace(/[\\/]+$/, '').toLowerCase()
    const samePath = (item) => String((item && item.path) || '').replace(/[\\/]+$/, '').toLowerCase() === target
    let workspace = null
    try {
      if (typeof registry.resolveByPath === 'function') workspace = await registry.resolveByPath(workspacePath)
    } catch {
      workspace = null
    }
    if (!workspace || !workspace.id) {
      const listed = typeof registry.list === 'function' ? registry.list() : []
      workspace = (listed || []).find(samePath) || null
    }
    if (workspace && workspace.id) return { id: workspace.id, created: false }
    if (typeof registry.create !== 'function') return null
    try {
      const made = await registry.create(workspacePath, panelTitle)
      const id = String((made && (made.id || made.workspaceId)) || '')
      return id === '' ? null : { id, created: true }
    } catch (error) {
      console.warn('[session-dispatch] 临时工作区挂不上：', error && error.message ? error.message : error)
      return null
    }
  }

  async function closeDispatchWorkspace() {
    workspaceUsers = Math.max(0, workspaceUsers - 1)
    if (workspaceUsers > 0) return
    const handle = workspaceHandle
    workspaceHandle = null
    if (handle === null || handle === undefined || !handle.id) return
    const registry = service('workspaceRegistry')
    if (registry === undefined || typeof registry.delete !== 'function') return
    let leftover = handle.created === true
    if (!leftover && typeof registry.list === 'function') {
      // 上次没删干净留下的空壳：列表里已经没有它会话，就一并收走。
      const found = (registry.list() || []).find((item) => item && item.id === handle.id)
      leftover = found !== undefined && (found.sessionIds || []).length === 0
    }
    if (!leftover) return
    try {
      await registry.delete(handle.id)
    } catch (error) {
      console.warn('[session-dispatch] 临时工作区摘不掉：', error && error.message ? error.message : error)
    }
  }
  // 说明：宿主侧的 session/event 订阅在这些临时会话上收不到事件（实测），
  // 所以进度一律靠轮询 readDispatchResult；订阅那套不再启用。
  let busy = false
  /** 同时在跑的派发数量：派发之间互不相干，允许并行，别让一条卡住后面所有。 */
  let active = 0
  const MAX_ACTIVE = 4
  /** 正在跑的派发（面板切走再回来也要看得见）。 */
  const inFlight = new Map()

  /** 只给这一条调度会话降推理强度：agent.model.select 不写部署默认值。 */
  function applyEffort(sessionId) {
    const info = { hasAgents: false, hasAgent: false, hasSelect: false, hasDefault: false, route: null, error: '' }
    try {
      const agents = service('agents')
      info.hasAgents = agents !== undefined
      const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
      info.hasAgent = agent !== undefined && agent !== null
      info.hasSelect = !!(agent && agent.model && typeof agent.model.select === 'function')
      const defaults = service('agentDefaultModel')
      const current = defaults && typeof defaults.currentSelection === 'function' ? defaults.currentSelection() : undefined
      info.hasDefault = !!(current && current.provider && current.model)
      info.route = current ? { provider: current.provider, model: current.model, effort: current.reasoningEffort } : null
      if (info.hasSelect && info.hasDefault) {
        agent.model.select({ provider: current.provider, model: current.model, reasoningEffort: dispatcherEffort })
        info.applied = true
      }
    } catch (error) {
      info.error = error && error.message ? error.message : String(error)
      console.warn('[session-dispatch] 降推理强度失败：', info.error)
    }
    return info
  }
  /** 一条消息 = 一条全新的临时会话：跑完连磁盘目录一起删掉，不留垃圾。 */
  async function runOnce(promptText, presetId, images, keep, token) {
    const parts = Array.isArray(images) ? images : []
    const controller = service('sessionController')
    if (controller === undefined) throw new Error('会话服务不可用')
    const workspace = await openDispatchWorkspace()
    let sessionId = ''

    const abort = new AbortController()
    const timer = setTimeout(() => {
      try {
        abort.abort()
      } catch {
        /* 忽略 */
      }
    }, 180000)
    let timerCleared = false
    const clear = () => {
      if (timerCleared) return
      timerCleared = true
      clearTimeout(timer)
    }
    try {
      let created = null
      if (workspace) {
        try {
          created = await controller.create({ workspaceId: workspace.id, agentPreset: presetId })
        } catch (error) {
          console.warn('[session-dispatch] 挂进临时工作区失败，退回 cwd：', error && error.message ? error.message : error)
          created = null
        }
      }
      if (created === null) created = await controller.create({ cwd: workspacePath, agentPreset: presetId })
      sessionId = String((created && (created.sessionId || created.id)) || '')
      if (sessionId === '') throw new Error('没能建起临时会话')
      bindSession(sessionId, token)
      applyEffort(sessionId)


      const content = [{ type: 'text', text: promptText }].concat(parts)
      await controller.prompt({
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content,
        clientTimeZone: 'Asia/Shanghai',
      }, abort.signal)

      const startedAt = Date.now()
      let reply = ''
      let sawReceipt = ''
      while (Date.now() - startedAt < 170000) {
        await sleep(260)
        // 回执只认工具结果，不认模型复述；一旦出现就掐掉这一轮，省一次往返。
        sawReceipt = await readDispatchResult(sessionId)
        if (sawReceipt !== '') {
          try {
            abort.abort()
          } catch {
            /* 已经停了 */
          }
          return { sessionId, reply: sawReceipt, kept: keep === true }
        }
        let running = false
        try {
          const page = await controller.list({})
          const items = (page && page.items) || []
          const row = items.find((item) => item && item.sessionId === sessionId)
          running = !!(row && row.running)
        } catch {
          running = false
        }
        if (!running) {
          reply = await readReply(sessionId)
          return { sessionId, reply, kept: keep === true }
        }
      }
      return { sessionId, reply, kept: keep === true }    } finally {
      clear()
      endAttachments(token, sessionId)
      // keep 打开时：会话和工作区都留着，方便回头看它到底调了什么工具。
      if (keep !== true && sessionId !== '') {
        // 收尾放后台：回执先给用户，归档和删目录慢一点没关系，别拖住那一行字。
        setTimeout(() => {
          retireSession(sessionId)
            .catch(() => {})
            .then(() => closeDispatchWorkspace())
            .catch(() => {})
        }, 40)
      } else {
        // 引用计数减一：并行派发互不影响，最后一条结束才摘工作区。
        await closeDispatchWorkspace()
      }
    }
  }

  const COMPACT_PROMPT = [
    '把下面这段「派发要求」压成最短的中文要点：',
    '- 只留判断依据和落点（哪个工作区、哪类会话、什么情况新建）',
    '- 合并同义项，删掉举例、解释和客套话',
    '- 每条一行，以「- 」开头，最多 12 条',
    '- 只输出要点本身：不要标题、不要说明、不要代码块',
    '',
    '原文：',
    '',
  ].join('\n')

  /** 读一份「工作区/标题」台账，给确定性路由用（与工具侧同源，但不做模型判断）。 */
  let ledgerMemo = { at: 0, rows: [] }

  async function ledgerRows(options = {}) {
    if (options.fresh !== true && ledgerMemo.rows.length > 0 && Date.now() - ledgerMemo.at < 10000) {
      return ledgerMemo.rows
    }
    const rows = await buildLedgerRows()
    ledgerMemo = { at: Date.now(), rows }
    return rows
  }

  async function buildLedgerRows() {
    const registry = service('workspaceRegistry')
    const controller = service('sessionController')
    const query = service('sessionQuery')
    if (registry === undefined) return []
    const workspaces = typeof registry.list === 'function' ? registry.list() || [] : []
    let running = new Map()
    try {
      const listed = controller === undefined ? null : await controller.list({})
      running = new Map(((listed && listed.items) || []).map((item) => [item.sessionId, !!item.running]))
    } catch {
      running = new Map()
    }
    const ids = []
    for (const workspace of workspaces) for (const id of workspace.sessionIds || []) ids.push(id)
    const titles = new Map()
    if (query !== undefined && typeof query.readTitleSnapshots === 'function' && ids.length > 0) {
      try {
        for (const result of (await query.readTitleSnapshots(ids)) || []) {
          if (result && result.status === 'fulfilled' && result.value && result.value.title && typeof result.value.title.title === 'string') {
            titles.set(result.sessionId, result.value.title.title.trim())
          }
        }
      } catch {
        /* 标题拿不到就按空标题处理 */
      }
    }
    const rows = []
    for (const workspace of workspaces) {
      for (const id of workspace.sessionIds || []) {
        const title = titles.get(id) || ''
        rows.push({
          sessionId: id,
          workspace: String(workspace.title || workspace.name || ''),
          title,
          running: running.get(id) === true,
        })
      }
    }
    return rows
  }

  /** aliases.json：触发词 → 「工作区/标题」。 */
  function readAliases() {
    try {
      const parsed = JSON.parse(readFileSync(aliasesFile, 'utf8'))
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }

  /** 「工作区/标题」或标题 → 台账里那一行（同名多条时取最近活动的）。 */
  function findByLabel(rows, label) {
    const wanted = String(label || '').trim()
    if (wanted === '') return null
    const exact = rows.filter((row) => (row.workspace + '/' + row.title) === wanted)
    if (exact.length === 1) return exact[0]
    const byTitle = rows.filter((row) => row.title !== '' && row.title === wanted)
    if (byTitle.length === 1) return byTitle[0]
    return null
  }

  /**
   * 确定性路由：不叫模型，只看触发词 / 「工作区/标题」/ 标题 / id 前缀。
   * 命中就返回目标，没命中返回 null（交给模型那条路）。
   */
  function routeDeterministic(rows, text) {
    const body = String(text || '')
    if (body.trim() === '') return null
    const aliases = readAliases()
    let best = null
    for (const alias of aliases) {
      const triggers = Array.isArray(alias && alias.triggers) ? alias.triggers : []
      const hit = triggers.some((word) => String(word || '') !== '' && body.includes(String(word)))
      if (!hit) continue
      const row = findByLabel(rows, alias.target)
      if (row === null) continue
      const strength = triggers.filter((word) => body.includes(String(word))).length
      if (best === null || strength > best.strength) best = { row, strength, kind: 'trigger' }
    }
    if (best !== null) return { row: best.row, kind: best.kind }
    // 「工作区/标题」整串出现
    for (const row of rows) {
      if (row.title !== '' && body.includes(row.workspace + '/' + row.title)) return { row, kind: 'label' }
    }
    // 标题原样出现（取最长的那个，避免「话题」命中「话题清单」这类短标题）
    const byTitle = rows
      .filter((row) => row.title !== '' && body.includes(row.title))
      .sort((a, b) => b.title.length - a.title.length)
    if (byTitle.length > 0) {
      const first = byTitle[0]
      const tie = byTitle.filter((row) => row.title.length === first.title.length && row.sessionId !== first.sessionId)
      if (tie.length === 0) return { row: first, kind: 'title' }
    }
    return null
  }
  /** 「1、」「1.」「1)」开头的行拆条目；只认数字编号。 */
  function splitNumbered(text) {
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n')
    const items = []
    let current = ''
    const start = /^\s*\d+\s*[、.．)]\s*/
    for (const line of lines) {
      if (start.test(line)) {
        if (current.trim() !== '') items.push(current.trim())
        current = line.replace(start, '')
      } else if (current !== '') {
        current = current + '\n' + line
      }
    }
    if (current.trim() !== '') items.push(current.trim())
    return items
  }

  /** 这类话注定要新开会话，别抢着按触发词投。 */
  function wantsNewSession(text) {
    return /新建|新开|建一个|建条|做一个|开一个/.test(String(text || ''))
  }
  async function runDispatch(text, images, keep) {
    const parts = Array.isArray(images) ? images : []
    // 先试确定性路由：命中就不叫模型，一两条语句直接投过去。
    if (parts.length === 0) {
      try {
        const rows = await ledgerRows()
        const items = splitNumbered(text)
        if (items.length >= 2 && !wantsNewSession(text)) {
          // 多件事：每一件各自找目标，全都命中才走确定性；有一条没中就让模型接手。
          const plans = items.map((item) => ({ item, hit: routeDeterministic(rows, item) }))
          if (plans.every((plan) => plan.hit !== null && plan.hit.row.sessionId !== '')) {
            const controller2 = service('sessionController')
            if (controller2 !== undefined && typeof controller2.prompt === 'function') {
              const lines = []
              for (const plan of plans) {
                await controller2.prompt({
                  requestId: randomUUID(),
                  sessionId: plan.hit.row.sessionId,
                  mode: 'queue',
                  content: [{ type: 'text', text: plan.item }],
                  clientTimeZone: 'Asia/Shanghai',
                }, new AbortController().signal)
                lines.push('已派给 ' + plan.hit.row.workspace + '/' + (plan.hit.row.title || '(无标题)'))
              }
              return { sessionId: plans[0].hit.row.sessionId, reply: lines.join('\n'), kept: false, routeKind: 'items' }
            }
          }
        }
        const single = items.length === 1 ? items[0] : text
        const hit = wantsNewSession(text) ? null : routeDeterministic(rows, single)
        if (hit !== null && hit.row.sessionId !== '') {
          const controller = service('sessionController')
          if (controller !== undefined && typeof controller.prompt === 'function') {
            await controller.prompt({
              requestId: randomUUID(),
              sessionId: hit.row.sessionId,
              mode: 'queue',
              content: [{ type: 'text', text: String(single) }],
              clientTimeZone: 'Asia/Shanghai',
            }, new AbortController().signal)
            return {
              sessionId: hit.row.sessionId,
              reply: '已派给 ' + hit.row.workspace + '/' + (hit.row.title || '(无标题)'),
              kept: false,
              routeKind: hit.kind,
            }
          }
        }
      } catch (error) {
        console.warn('[session-dispatch] 确定性路由跳过：', error && error.message ? error.message : error)
      }
    }
    const { token, manifest } = beginAttachments(images)
    try {
      return await runOnce(await composePrompt(text, manifest), preset, images, keep, token)
    } finally {
      /* runOnce 收了尾巴；这里只兜底清一次（token 已删也无害） */
      endAttachments(token)
    }
  }

  async function runCompact(text) {
    const result = await runOnce(COMPACT_PROMPT + String(text || '').trim(), distillerPreset, [], false)
    const rules = String((result && result.reply) || '').trim()
    if (rules === '') throw new Error('精炼没拿到结果，稍后再试')
    return rules
  }
  ctx.effect(() => {
    ensureRules()
    // 预热台账：第一条派发就能走确定性路由，不用现场等标题读完。
    const warm = setTimeout(() => {
      ledgerRows().catch(() => {})
    }, 1200)
    const timer = setInterval(() => {
      ledgerRows({ fresh: true }).catch(() => {})
    }, 20000)
    return () => {
      clearTimeout(warm)
      clearInterval(timer)
    }
  }, 'session-dispatch: warm ledger')
  function route(path, handler, label) {
    ctx.effect(() => {
      const webServer = service('webServer')
      if (webServer === undefined) return () => {}
      const dispose = webServer.register({
        kind: 'exact',
        path,
        handler: (req, res) => {
          if (!isLoopbackHost(req.headers && req.headers.host)) {
            sendJson(res, 403, { ok: false, reason: 'forbidden-host' })
            return
          }
          Promise.resolve()
            .then(() => handler(req, res))
            .catch((error) => {
              sendJson(res, 500, { ok: false, error: String(error && error.message ? error.message : error) })
            })
        },
      })
      return () => {
        try {
          dispose && dispose()
        } catch {
          /* 忽略卸载期错误 */
        }
      }
    }, 'session-dispatch: ' + label)
  }

  // 面板打开时拿的一次性数据。
  route('/dispatcher/state', (req, res) => {
    let imageLimits = null
    try {
      const attachments = ctx.get('attachments')
      if (attachments && attachments.imageLimits) imageLimits = attachments.imageLimits
    } catch {
      imageLimits = null
    }
    sendJson(res, 200, {
      ok: true,
      rules: readRules(),
      rulesFile,
      compact: readCompactCache() || null,
      log: readLog(),
      busy,
      active,
      running: [...inFlight.values()],
      imageLimits,
      imageTypes: IMAGE_TYPES,
      imageCountMax: IMAGE_COUNT_MAX,
      imageTotalMax: IMAGE_TOTAL_MAX,
    })
  }, 'state route')

  // 右半边：「我的要求」保存。
  route('/dispatcher/rules', async (req, res) => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
      return
    }
    const body = await readJsonBody(req)
    const text = typeof body.text === 'string' ? body.text : ''
    writeRules(text)
    let compact = ''
    try {
      compact = await ensureCompactRules()
    } catch (error) {
      console.warn('[session-dispatch] 保存后精炼失败：', error && error.message ? error.message : error)
    }
    sendJson(res, 200, { ok: true, rules: text, compact, compacted: compact !== '' && compact !== text.trim() })
  }, 'rules route')

  // 「输入规矩」：用户打一条新规矩 → 追加到原文 → 大模型精炼 → 覆盖派发规矩。
  route('/dispatcher/rule', async (req, res) => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
      return
    }
    const body = await readJsonBody(req)
    const added = typeof body.text === 'string' ? body.text.trim() : ''
    if (added === '') {
      sendJson(res, 400, { ok: false, error: '内容为空' })
      return
    }
    if (busy) {
      sendJson(res, 409, { ok: false, error: '正在派发，稍后再加' })
      return
    }
    busy = true
    try {
      const current = readRules().trim()
      const merged = current === '' ? added : current + '\n' + added
      let compact = ''
      try {
        compact = await runCompact(merged)
      } catch (error) {
        sendJson(res, 500, { ok: false, error: String(error && error.message ? error.message : error) })
        return
      }
      writeRules(merged + '\n')
      try {
        mkdirSync(dirname(compactFile), { recursive: true })
        writeFileSync(compactFile, JSON.stringify({ hash: fingerprint(merged.trim()), at: Date.now(), text: compact, manual: false }, null, 2), 'utf8')
      } catch (error) {
        console.warn('[session-dispatch] 精炼缓存写不了：', error && error.message ? error.message : error)
      }
      sendJson(res, 200, { ok: true, compact, rules: merged })
    } finally {
      busy = false
    }
  }, 'rule route')

  // 「派发规矩」里直接改成品：存下来就一直用它，不再过模型。
  route('/dispatcher/compact', (req, res) => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
      return
    }
    return (async () => {
      const body = await readJsonBody(req)
      const text = typeof body.text === 'string' ? body.text.trim() : ''
      if (text === '') {
        sendJson(res, 400, { ok: false, error: '内容为空' })
        return
      }
      try {
        // 合并之后「派发规矩」就是唯一的规矩：成品和原文一起写，原文不再是另一份。
        writeRules(text + '\n')
        mkdirSync(dirname(compactFile), { recursive: true })
        writeFileSync(compactFile, JSON.stringify({
          hash: fingerprint(text),
          at: Date.now(),
          text,
          manual: true,
        }, null, 2), 'utf8')
      } catch (error) {
        sendJson(res, 500, { ok: false, error: String(error && error.message ? error.message : error) })
        return
      }
      sendJson(res, 200, { ok: true, compact: text, rules: text })
    })()
  }, 'compact route')
  // 左半边：发一条消息，派发，拿回复。
  route('/dispatcher/send', async (req, res) => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
      return
    }
    const body = await readJsonBody(req, 40 * 1024 * 1024)
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    const images = pickImages(body.images)
    if (text === '' && images.length === 0) {
      sendJson(res, 400, { ok: false, error: '内容为空' })
      return
    }
    if (active >= MAX_ACTIVE) {
      sendJson(res, 409, { ok: false, error: '同时派发太多，等一条跑完再发' })
      return
    }
    active += 1
    const startedAt = Date.now()
    const ticket = randomUUID()
    inFlight.set(ticket, { said: text === '' ? '（见附图）' : text, at: startedAt })
    const said = images.length === 0 ? text : (text === '' ? '（见附图）' : text + '（含 ' + images.length + ' 张图）')
    appendLog({ role: 'user', text: said, at: startedAt })
    try {
      const result = await runDispatch(text === '' ? '（见附图）' : text, images, body.keep === true)
      const tail = result.kept === true ? '（会话留着）' : ''
      const reply = (result.reply !== '' ? result.reply : '（调度台没有回复）') + tail
      const log = appendLog({ role: 'assistant', text: reply, at: Date.now(), sessionId: result.sessionId })
      sendJson(res, 200, { ok: true, reply, sessionId: result.sessionId, ms: Date.now() - startedAt, log })
    } catch (error) {
      const message = String(error && error.message ? error.message : error)
      const reply = '派发失败：' + message
      const log = appendLog({ role: 'assistant', text: reply, at: Date.now() })
      sendJson(res, 200, { ok: false, error: message, reply, log })
    } finally {
      active -= 1
      inFlight.delete(ticket)
    }
  }, 'send route')

  // 一次性诊断：建一条临时会话、投一句话、把模型面原样吐出来（看完就删）。
  // 在线诊断：默认不注册，工作区里放一个 .dev 文件才开（能建会话、删会话，别对用户开）。
  if (devMode) {
  route('/dispatcher/debug', async (req, res) => {
    const controller = service('sessionController')
    const sessionQuery = service('sessionQuery')
    if (controller === undefined || sessionQuery === undefined) {
      sendJson(res, 500, { ok: false, error: 'services-missing' })
      return
    }
    let query
    try {
      query = new URL(String(req.url || '/'), 'http://127.0.0.1')
    } catch {
      query = { searchParams: new Map() }
    }
    if (String(query.searchParams.get('probe') || '') === 'deliver') {
      // 只测投递本身：两个一次性目标会话，直接投两句话，看各自收到什么。
      const registry = service('workspaceRegistry')
      const workspaces = typeof registry.list === 'function' ? registry.list() : []
      const host = workspaces.find((item) => /插件/.test(String(item.title || ''))) || workspaces[0]
      if (host === undefined) {
        sendJson(res, 500, { ok: false, error: 'no-workspace' })
        return
      }
      const stamp = Date.now().toString(36).slice(-4)
      const targets = []
      for (const tag of ['A', 'B']) {
        const made = await controller.create({ workspaceId: host.id, agentPreset: preset })
        const id = String((made && (made.sessionId || made.id)) || '')
        if (id === '') continue
        targets.push({ tag, id })
      }
      const sent = []
      for (const row of targets) {
        const text = '投递测试 ' + stamp + row.tag
        let error = ''
        try {
          await controller.prompt({ requestId: randomUUID(), sessionId: row.id, mode: 'queue', content: [{ type: 'text', text }], clientTimeZone: 'Asia/Shanghai' }, new AbortController().signal)
        } catch (failure) {
          error = failure && failure.message ? failure.message : String(failure)
        }
        sent.push({ tag: row.tag, text, error })
      }
      await sleep(3000)
      const received = []
      for (const row of targets) {
        const texts = []
        try {
          const surface = await sessionQuery.readSurface(row.id)
          for (const event of (surface && surface.events) || []) {
            if (!event || event.type !== 'user/message') continue
            const blocks = (event.data && event.data.content) || []
            const text = blocks.filter((b) => b && b.type === 'text').map((b) => b.text).join('').trim()
            if (text !== '' && text.indexOf('<system-reminder>') < 0) texts.push(text)
          }
        } catch {
          /* 读不到就算了 */
        }
        received.push({ tag: row.tag, messages: texts })
      }
      for (const row of targets) {
        await retireSession(row.id)
      }
      sendJson(res, 200, { ok: true, sent, received })
      return
    }    if (String(query.searchParams.get('probe') || '') === 'hitrate') {
      // 拿历史派发记录跑一遍确定性路由，看命中率（不投递、不建会话）。
      const rows = await ledgerRows({ fresh: true })
      const log = readLog()
      const entries = (Array.isArray(log) ? log : []).filter((entry) => entry && entry.role === 'user' && typeof entry.text === 'string')
      const hits = []
      const misses = []
      for (const entry of entries) {
        if (wantsNewSession(entry.text)) { misses.push('(需新建) ' + entry.text.slice(0, 24)); continue }
        const items = splitNumbered(entry.text)
        if (items.length >= 2) {
          const plans = items.map((item) => routeDeterministic(rows, item))
          if (plans.every((plan) => plan !== null)) {
            hits.push({ kind: 'items', target: plans.map((p) => p.row.title).join(' + '), text: entry.text.slice(0, 20) })
            continue
          }
          misses.push(entry.text.slice(0, 30))
          continue
        }
        const single = items.length === 1 ? items[0] : entry.text
        const hit = routeDeterministic(rows, single)
        if (hit === null) misses.push(entry.text.slice(0, 30))
        else hits.push({ kind: hit.kind, target: hit.row.workspace + '/' + hit.row.title, text: entry.text.slice(0, 20) })
      }
      sendJson(res, 200, {
        ok: true,
        total: entries.length,
        hit: hits.length,
        rate: entries.length === 0 ? 0 : Math.round((hits.length / entries.length) * 100),
        byKind: hits.reduce((acc, item) => { acc[item.kind] = (acc[item.kind] || 0) + 1; return acc }, {}),
        sampleHits: hits.slice(0, 6),
        sampleMisses: misses.slice(0, 8),
        rows: rows.length,
      })
      return
    }
    if (String(query.searchParams.get('probe') || '') === 'fastroute') {
      // 量确定性路由的真实耗时：先造一条带标题的会话，再用标题触发。
      const registry = service('workspaceRegistry')
      const workspaces = typeof registry.list === 'function' ? registry.list() : []
      const host = workspaces.find((item) => /插件/.test(String(item.title || ''))) || workspaces[0]
      const stamp = Date.now().toString(36).slice(-4)
      const made = await controller.create({ workspaceId: host.id, agentPreset: preset })
      const targetId = String((made && (made.sessionId || made.id)) || '')
      await controller.prompt({ requestId: randomUUID(), sessionId: targetId, mode: 'queue', content: [{ type: 'text', text: '路由自检目标' + stamp }], clientTimeZone: 'Asia/Shanghai' }, new AbortController().signal)
      await sleep(6000)
      let title = ''
      try {
        const snaps = await sessionQuery.readTitleSnapshots([targetId])
        title = (snaps && snaps[0] && snaps[0].value && snaps[0].value.title && snaps[0].value.title.title) || ''
      } catch {
        title = ''
      }
      title = title || ('路由自检目标' + stamp)
      const started = Date.now()
      let reply = ''
      try {
        const result = await runDispatch(title + ' 这句派给这条会话', [])
        reply = String((result && result.reply) || '')
      } catch (error) {
        reply = 'ERR ' + (error && error.message ? error.message : error)
      }
      const ms = Date.now() - started
      await retireSession(targetId)
      sendJson(res, 200, { ok: true, ms, reply, title })
      return
    }    if (String(query.searchParams.get('probe') || '') === 'split') {
      const sample = query.searchParams.get('text') || '1、A\n2、B\n- markdown 一条\n- 另一条'
      const split = globalThis.__dpSplitItems
      sendJson(res, 200, { ok: true, hook: typeof split === 'function', items: typeof split === 'function' ? split(sample) : [] })
      return
    }
    if (String(query.searchParams.get('probe') || '') === 'attach') {
      // 两个并行派发各自贴一张不同的图：token 必须分开，字节不能串。
      const one = beginAttachments([{ mediaType: 'image/png', data: 'AAAA' }])
      const two = beginAttachments([{ mediaType: 'image/png', data: 'BBBB' }])
      bindSession('probe-a', one.token)
      bindSession('probe-b', two.token)
      const gotA = resolveAttachments(['img-1'], one.token).map((part) => part.data)
      const gotB = resolveAttachments(['img-1'], two.token).map((part) => part.data)
      endAttachments(one.token, 'probe-a')
      endAttachments(two.token, 'probe-b')
      sendJson(res, 200, {
        ok: true,
        distinct: one.token !== two.token,
        gotA,
        gotB,
        crossTalk: gotA.join('') === gotB.join(''),
      })
      return
    }    if (String(query.searchParams.get('probe') || '') === 'ping') {
      // 量「建会话 + 一次模型往返」的纯开销：不发工具，只让它回两个字。
      const registry = service('workspaceRegistry')
      const workspaces = typeof registry.list === 'function' ? registry.list() : []
      const host = workspaces.find((item) => /插件/.test(String(item.title || ''))) || workspaces[0]
      const t0 = Date.now()
      const compactStart = Date.now()
      try {
        await ensureCompactRules()
      } catch {
        /* 忽略 */
      }
      const compactMs = Date.now() - compactStart
      const made = await controller.create({ workspaceId: host.id, agentPreset: preset })
      const createdMs = Date.now() - t0
      const sid = String((made && (made.sessionId || made.id)) || '')
      const effortInfo = applyEffort(sid)
      const t1 = Date.now()
      await controller.prompt({ requestId: randomUUID(), sessionId: sid, mode: 'queue', content: [{ type: 'text', text: '只回答两个字：收到' }], clientTimeZone: 'Asia/Shanghai' }, new AbortController().signal)
      const promptMs = Date.now() - t1
      let said = ''
      for (let i = 0; i < 120; i += 1) {
        await sleep(150)
        said = await readReply(sid)
        if (said !== '') break
      }
      const replyMs = Date.now() - t1
      await retireSession(sid)
      sendJson(res, 200, { ok: true, compactMs, createdMs, promptMs, replyMs, said: said.slice(0, 60), effortInfo })
      return
    }    if (String(query.searchParams.get('probe') || '') === 'timing') {
      // 只量一次派发：先备好一条带标题的目标会话，再单独计时 runDispatch。
      const registry = service('workspaceRegistry')
      const workspaces = typeof registry.list === 'function' ? registry.list() : []
      const host = workspaces.find((item) => /插件/.test(String(item.title || ''))) || workspaces[0]
      const stamp = Date.now().toString(36).slice(-4)
      const made = await controller.create({ workspaceId: host.id, agentPreset: preset })
      const targetId = String((made && (made.sessionId || made.id)) || '')
      await controller.prompt({ requestId: randomUUID(), sessionId: targetId, mode: 'queue', content: [{ type: 'text', text: '自检计时目标' + stamp }], clientTimeZone: 'Asia/Shanghai' }, new AbortController().signal)
      await sleep(6000)
      let title = ''
      try {
        const snaps = await sessionQuery.readTitleSnapshots([targetId])
        title = (snaps && snaps[0] && snaps[0].value && snaps[0].value.title && snaps[0].value.title.title) || ''
      } catch {
        title = ''
      }
      title = title || ('自检计时目标' + stamp)
      const started = Date.now()
      let reply = ''
      let failure = ''
      try {
        const keepIt = String(query.searchParams.get('keep') || '') === '1'
      const result = await runDispatch(title + ' 这句派给这条会话', [], keepIt)
        reply = String((result && result.reply) || '')
      } catch (error) {
        failure = error && error.message ? error.message : String(error)
      }
      const dispatchMs = Date.now() - started
      let got = []
      try {
        const surface = await sessionQuery.readSurface(targetId)
        for (const event of (surface && surface.events) || []) {
          if (!event || event.type !== 'user/message') continue
          const blocks = (event.data && event.data.content) || []
          const text = blocks.filter((b) => b && b.type === 'text').map((b) => b.text).join('').trim()
          if (text !== '') got.push(text.slice(0, 60))
        }
      } catch {
        got = []
      }
      await retireSession(targetId)
      sendJson(res, 200, { ok: failure === '', dispatchMs, reply, failure, title, got })
      return
    }    if (String(query.searchParams.get('probe') || '') === 'multi') {
      // 多任务自检：两个一次性目标会话，一条带编号的消息，看各自收到什么。
      const registry = service('workspaceRegistry')
      const workspaces = typeof registry.list === 'function' ? registry.list() : []
      const host = workspaces.find((item) => /插件/.test(String(item.title || ''))) || workspaces[0]
      if (host === undefined) {
        sendJson(res, 500, { ok: false, error: 'no-workspace' })
        return
      }
      const stamp = Date.now().toString(36).slice(-4)
      const created = []
      for (const tag of ['A', 'B']) {
        const made = await controller.create({ workspaceId: host.id, agentPreset: preset })
        const id = String((made && (made.sessionId || made.id)) || '')
        if (id === '') continue
        await controller.prompt({ requestId: randomUUID(), sessionId: id, mode: 'queue', content: [{ type: 'text', text: '自检目标 ' + stamp + tag }], clientTimeZone: 'Asia/Shanghai' }, new AbortController().signal)
        created.push({ tag: '自检目标' + stamp + tag, id })
      }
      await sleep(6000)
      const titles = []
      for (const row of created) {
        let title = ''
        try {
          const snaps = await sessionQuery.readTitleSnapshots([row.id])
          const value = snaps && snaps[0] && snaps[0].value
          title = value && value.title && typeof value.title.title === 'string' ? value.title.title : ''
        } catch {
          title = ''
        }
        titles.push(title || row.tag)
      }
      const bogus = String(query.searchParams.get('bogus') || '') === '1'
      const request = bogus
        ? '1、第一个是 ' + titles[0] + '，把这句原样发给它\n2、第二个是 根本不存在zzz会话，把这句发给它'
        : '1、第一个是 ' + titles[0] + '，把这句原样发给它\n2、第二个是 ' + titles[1] + '，把这句原样发给它'
      let result
      try {
        result = await runDispatch(request, [])
      } catch (error) {
        result = { sessionId: '', reply: 'ERR ' + (error && error.message ? error.message : error) }
      }
      await sleep(2500)
      const received = []
      for (const row of created) {
        let texts = []
        try {
          const surface = await sessionQuery.readSurface(row.id)
          for (const event of (surface && surface.events) || []) {
            if (!event || event.type !== 'user/message') continue
            const blocks = (event.data && event.data.content) || []
            const text = blocks.filter((b) => b && b.type === 'text').map((b) => b.text).join('').trim()
            if (text !== '') texts.push(text)
          }
        } catch {
          texts = []
        }
        received.push({ tag: row.tag, title: titles[created.indexOf(row)] || '', messages: texts })
      }
      for (const row of created) {
        await retireSession(row.id)
      }
      sendJson(res, 200, { ok: true, targets: created, titles, request, receipt: result && result.reply, received })
      return
    }    if (String(query.searchParams.get('probe') || '') === 'dispatch') {
      // 端到端自检：建一个一次性目标会话，让调度台真派一条给它，再看几步、收到什么。
      const registry = service('workspaceRegistry')
      const workspaces = typeof registry.list === 'function' ? registry.list() : []
      const host = workspaces.find((item) => /插件/.test(String(item.title || ''))) || workspaces[0]
      if (host === undefined) {
        sendJson(res, 500, { ok: false, error: 'no-workspace' })
        return
      }
      const stamp = 'probe' + Date.now().toString(36)
      const target = await controller.create({ workspaceId: host.id, agentPreset: preset })
      const targetId = String((target && (target.sessionId || target.id)) || '')
      if (targetId === '') {
        sendJson(res, 500, { ok: false, error: 'target-create-failed' })
        return
      }
      await sleep(1200)
      const want = '只回两个字：收到'
      const result = await runDispatch('派给 ' + stamp + '：' + want, [])
      await sleep(1500)
      const surface = await sessionQuery.readSurface(targetId)
      const events = (surface && surface.events) || []
      const received = []
      for (const event of events) {
        if (!event || event.type !== 'user/message') continue
        const data = event.data || {}
        const blocks = Array.isArray(data.content) ? data.content : []
        const text = blocks.filter((b) => b && b.type === 'text').map((b) => b.text).join('').trim()
        if (text !== '') received.push(text)
      }
      const steps = []
      try {
        const own = await sessionQuery.readSurface(result.sessionId)
        for (const event of (own && own.events) || []) {
          const data = (event && event.data) || {}
          if (data.turn !== undefined && data.step !== undefined) steps.push(event.type + ':' + data.turn + '/' + data.step)
        }
      } catch {
        /* 会话已经删了 */
      }
      await retireSession(targetId)
      sendJson(res, 200, { ok: true, targetId, receipt: result.reply, received, steps: [...new Set(steps)] })
      return
    }    if (String(query.searchParams.get('probe') || '') === 'ws') {
      // 只校验「临时工作区」这条路：挂上 → 建会话 → 摘掉，全程不留东西。
      const registry = service('workspaceRegistry')
      const before = typeof registry.list === 'function' ? registry.list().map((item) => ({ id: item.id, name: item.name, path: item.path })) : []
      const workspace = await openDispatchWorkspace()
      let created = null
      let error = null
      if (workspace) {
        try {
          created = await controller.create({ workspaceId: workspace.id, agentPreset: preset })
        } catch (failure) {
          error = failure && failure.message ? failure.message : String(failure)
        }
      }
      const sessionId = String((created && (created.sessionId || created.id)) || '')
      if (sessionId !== '') {
        await retireSession(sessionId)
      }
      await closeDispatchWorkspace()
      const after = typeof registry.list === 'function' ? registry.list().map((item) => ({ id: item.id, name: item.name, path: item.path })) : []
      sendJson(res, 200, { ok: sessionId !== '', workspace, sessionId, attachError: error, before, after })
      return
    }    const text = String(query.searchParams.get('text') || '只回答两个字：收到')
    const presetId = String(query.searchParams.get('preset') || preset)
    const created = await controller.create({ cwd: workspacePath, agentPreset: presetId })
    const sessionId = String((created && (created.sessionId || created.id)) || '')
    if (sessionId === '') {
      sendJson(res, 500, { ok: false, error: 'create-failed', created })
      return
    }
    const startedAt = Date.now()
    let promptError = ''
    try {
      await controller.prompt({
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text }],
        clientTimeZone: 'Asia/Shanghai',
      }, new AbortController().signal)
    } catch (error) {
      promptError = String(error && error.message ? error.message : error)
    }
    let running = true
    while (Date.now() - startedAt < 90000) {
      await sleep(600)
      try {
        const page = await controller.list({})
        const row = ((page && page.items) || []).find((item) => item && item.sessionId === sessionId)
        running = !!(row && row.running)
      } catch {
        running = false
      }
      if (!running) {
        await sleep(900)
        break
      }
    }
    let snapshot
    try {
      snapshot = await sessionQuery.readSurface(sessionId)
    } catch (error) {
      snapshot = { error: String(error && error.message ? error.message : error) }
    }
    const events = (snapshot && Array.isArray(snapshot.events)) ? snapshot.events : []
    const counts = {}
    for (const event of events) {
      const key = String((event && event.type) || 'unknown')
      counts[key] = (counts[key] || 0) + 1
    }
    const tail = events.slice(-12).map((event) => JSON.stringify(event).slice(0, 700))
    const reply = await readReply(sessionId)
    let usage = { calls: 0, input: 0, output: 0, cacheRead: 0, total: 0 }
    for (const event of events) {
      const data = (event && event.data) || {}
      const row = data.usage
      if (!row) continue
      usage.calls += 1
      usage.input += Number(row.inputTokens || 0)
      usage.output += Number(row.outputTokens || 0)
      usage.cacheRead += Number(row.cacheReadTokens || 0)
      usage.total = Math.max(usage.total, Number(row.totalTokens || 0))
    }
    const keepDebug = String(query.searchParams.get('keep') || '') === '1'
    if (!keepDebug) {
      await retireSession(sessionId)
    }
    sendJson(res, 200, {
      ok: true,
      sessionId,
      preset: presetId,
      kept: keepDebug,
      ms: Date.now() - startedAt,
      running,
      promptError,
      events: events.length,
      counts,
      usage,
      reply,
      tail,
    })
  }, 'debug route')
  }

  console.log(`[session-dispatch] 调度台面板已就绪：${workspacePath}（预设 ${preset}）`)
}
