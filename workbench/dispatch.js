/**
 * 派发 —— 从「会话调度台」并进八卦盘的那一半（Host 侧）。
 *
 * 以前这是一块独立插件：侧栏一个入口、一整块面板。现在面板没了，盘子自己就是入口：
 *   白半边 → 派发     黑半边 → 精炼
 *   白点（黑半边那颗） → 派发规矩     墨点（白半边那颗） → 派发记录
 * 面板走了，接口照旧留在原来的路径上（/dispatcher/*），规矩、记录、精炼缓存
 * 也都还是原来那三个文件 —— 换的只是「谁来开这个口」。
 *
 * 做三件事：
 *   1. 面板的数据口：读/写「派发规矩」（rules.md）、读派发记录（panel-log.json）。
 *   2. 派发：为每一条消息临时建一条 dispatcher 会话，喂进去、等回复、立刻归档。
 *   3. 精炼：把一条新规矩并进原文，压成要点后覆盖「派发规矩」。
 *
 * 不读对话正文、不改会话日志。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { beginAttachments, bindSession, endAttachments, resolveAttachments } from './attachments.js'
import { onDeliver } from './tools.js'

const DEFAULT_RULES = `- 「插件」工作区里，每条会话对应一个固定插件的制作；说到某个插件就派到它那条会话。
- 要做的插件还没有会话 → 在那个工作区新建一条。
- 拿不准是哪个会话时，先看会话内容再决定；实在没有对应会话就新建，不要反问。
`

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

/**
 * 挂在 workbench 的 webServer 上。
 * @returns {() => void} 卸载时收掉这些路由
 */
export function applyDispatch(ctx, options = {}) {
  const webServer = options.webServer
  const config = options.config || {}
  const workspacePath = String(config.workspacePath || '').trim()
  const preset = String(config.preset || 'dispatcher')
  const distillerPreset = String(config.distillerPreset || 'distiller')
  // 调度员只做一次判断，不需要高强度推理：降档能省掉一大截等待。
  const dispatcherEffort = String(config.dispatcherEffort || 'low')
  const panelTitle = String(config.title || '调度台')
  if (webServer === undefined) {
    console.warn('[workbench] webServer 不可用，派发接口未启动')
    return () => {}
  }
  if (workspacePath === '') {
    console.warn('[workbench] 未配置 dispatchWorkspacePath，派发未启用')
    return () => {}
  }
  const base = workspacePath.replace(/[\\/]+$/, '')
  const aliasesFile = String(config.aliasesFile || join(base, 'aliases.json'))
  const rulesFile = String(config.rulesFile || join(base, 'rules.md'))
  const logFile = String(config.logFile || join(base, 'panel-log.json'))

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
      console.warn('[workbench] 要求精炼失败，先用原文：', error && error.message ? error.message : error)
    }
    if (compacted === '') return raw
    try {
      mkdirSync(dirname(compactFile), { recursive: true })
      writeFileSync(compactFile, JSON.stringify({ hash, at: Date.now(), text: compacted }, null, 2), 'utf8')
    } catch (error) {
      console.warn('[workbench] 精炼缓存写不了：', error && error.message ? error.message : error)
    }
    return compacted
  }

  function ensureRules() {
    if (existsSync(rulesFile)) return
    try {
      writeRules(DEFAULT_RULES)
      console.log('[workbench] 已生成派发规矩：' + rulesFile)
    } catch (error) {
      console.warn('[workbench] 派发规矩不可写：', error && error.message ? error.message : error)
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
      console.warn('[workbench] 派发记录不可写：', error && error.message ? error.message : error)
    }
    return kept
  }

  /**
   * 派发工具（dispatch_to_session / new_session）已经跑完的迹象。
   * 拿到它的结果文本就够当回执了，不用再让模型多说一句 —— 那是白白多一步。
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
        if (name === 'dispatch_to_session' || name === 'new_session' || name === 'dispatch_items') targets.add(String(data.callId || ''))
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

  /** 从一条会话的当前模型面里，取最后一条带文字的助手回复。 */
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
          console.warn('[workbench] 归档临时会话失败，放弃：', sessionId, error && error.message ? error.message : error)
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
        console.warn('[workbench] 清理临时会话失败：', sessionId, error && error.message ? error.message : error)
      }
    }
    return removed
  }

  async function composePrompt(text, manifest, delivered) {
    const rules = (await ensureCompactRules()).trim()
    const lines = [
      '【派发规矩】',
      rules === '' ? '（还没写）' : rules,
      '',
      '【本次请求】',
      text,
    ]
    /* 前半段已经由确定性路由投妥的那几条，得告诉模型 ——
       不然它会把整段再派一遍，目标会话里就多出一条重复的。 */
    if (Array.isArray(delivered) && delivered.length > 0) {
      lines.push('', '【已经派出去的】')
      lines.push('下面这几条刚才已经投妥，不要再派一遍；只处理【本次请求】里剩下的事：')
      for (const one of delivered) {
        const brief = String(one.text || '').replace(/\s+/g, ' ').trim().slice(0, 60)
        lines.push('- ' + one.row.workspace + '/' + (one.row.title || '(无标题)') + '：' + brief)
      }
    }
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
      console.warn('[workbench] 临时工作区挂不上：', error && error.message ? error.message : error)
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
      console.warn('[workbench] 临时工作区摘不掉：', error && error.message ? error.message : error)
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
      console.warn('[workbench] 降推理强度失败：', info.error)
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
          console.warn('[workbench] 挂进临时工作区失败，退回 cwd：', error && error.message ? error.message : error)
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
      return { sessionId, reply, kept: keep === true }
    } finally {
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

  /**
   * 已归档的会话 = 用户删掉的。
   *
   * 它们仍留在工作区的 sessionIds 里 —— 「工作区增强」删会话时故意不摘归属
   * （摘了归档一旦失效，那条会话就会以「未分组」的样子复活），只往
   * archivedSessionIds 里记一笔。所以台账必须自己滤掉，否则会派到一条
   * 已经不在的会话上：投递无声无息地失败，人还以为派出去了。
   */
  function archivedNow() {
    const file = process.env.DSH_HOME
      ? join(process.env.DSH_HOME, 'storages', 'workspace.json')
      : join(homedir(), '.dsh', 'storages', 'workspace.json')
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      const list = parsed && parsed.global && parsed.global.archivedSessionIds
      return new Set(Array.isArray(list) ? list.map(String) : [])
    } catch {
      return new Set()
    }
  }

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
    const archived = archivedNow()
    for (const workspace of workspaces) {
      for (const id of workspace.sessionIds || []) {
        if (archived.has(String(id))) continue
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
      const label = String(row.title || '').trim()
      if (label.length < 2) continue
      if (body.includes(row.workspace + '/' + label)) return { row, kind: 'label' }
    }
    /* 只认标题：三字以下不算 —— 「话题」这种两个字的标题，随便一句话都能沾上，
       猜错的代价比多叫一次模型大得多。剩下的交给模型去查内容。 */
    const byTitle = rows
      .filter((row) => {
        const label = String(row.title || '').trim()
        return label.length >= 3 && body.includes(label)
      })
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

  /* 本轮派发真投给了哪几条会话。盘上拿它演「找到了」。
     三条路都记：确定性单条、确定性多条（dispatch_items 的等价物）、以及
     dispatcher 会话里模型自己调工具 —— 后者靠 tools.js 的旁听钩子。
     只在本轮派发开着的时候记；精炼不记（它不针对某条会话）。 */
  let targets = []
  let dispatchOpen = false
  function noteTarget(id) {
    const key = String(id ?? '')
    if (key === '') return
    if (dispatchOpen !== true) return
    if (!targets.includes(key)) targets.push(key)
  }
  const offDeliver = onDeliver((sessionId) => noteTarget(sessionId))

  /* 三十秒内「同一句话派给同一个会话」不重复投：连点两下不该派两次。
     窗口很短，回执里会写明，真想再派一次等半分钟。 */
  const recentSends = new Map()
  const SEND_DEDUPE_MS = 30000

  function sendKey(sessionId, text) {
    return String(sessionId) + '|' + String(text || '').replace(/\s+/g, ' ').trim()
  }
  function seenRecently(key) {
    const at = recentSends.get(key)
    if (at === undefined) return false
    if (Date.now() - at > SEND_DEDUPE_MS) {
      recentSends.delete(key)
      return false
    }
    return true
  }
  function rememberSend(key) {
    recentSends.set(key, Date.now())
    if (recentSends.size > 200) {
      const cut = Date.now() - SEND_DEDUPE_MS
      for (const [oldKey, at] of recentSends) if (at < cut) recentSends.delete(oldKey)
    }
  }

  /** 把一句话投给一条会话。失败必须留下原因 —— 静默吞掉，人只会看到「转圈很久」。 */
  async function deliverTo(controller, sessionId, text) {
    const key = sendKey(sessionId, text)
    if (seenRecently(key)) return { ok: true, reason: '刚才已派过' }
    try {
      await controller.prompt({
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: String(text) }],
        clientTimeZone: 'Asia/Shanghai',
      }, new AbortController().signal)
    } catch (error) {
      return { ok: false, reason: String((error && error.message) || error) }
    }
    rememberSend(key)
    return { ok: true, reason: '' }
  }

  function receiptOf(delivered, failures) {
    const lines = []
    for (const one of delivered) {
      lines.push('已派给 ' + one.row.workspace + '/' + (one.row.title || '(无标题)')
        + (one.note ? '（' + one.note + '）' : ''))
    }
    for (const bad of failures) {
      lines.push('没投出去：' + bad.row.workspace + '/' + (bad.row.title || '(无标题)')
        + ' —— ' + bad.reason)
    }
    return lines.join('\n')
  }

  async function runDispatch(text, images, keep) {
    const parts = Array.isArray(images) ? images : []
    const controller = service('sessionController')
    const canSend = controller !== undefined && typeof controller.prompt === 'function'
    const delivered = []
    const failures = []
    let rest = String(text || '')

    /* 带图的不走确定性路由：图只有模型那条路能带过去。 */
    if (parts.length === 0 && canSend) {
      let rows = []
      try {
        /* 派发这一刻重新读一遍：10 秒的缓存会让人刚删完就再发，
           结果照旧派给那条已经删掉的会话。派发本来就不频繁，读一次不亏。 */
        rows = await ledgerRows({ fresh: true })
      } catch (error) {
        console.warn('[workbench] 台账读不到，这一轮全交给模型：', error && error.message ? error.message : error)
      }

      /* 逐条分流：能定死的先投出去，定不下来的才留给模型。
         以前是「有一条没中，整条就退回去叫模型」，前面算好的那几条白费了。 */
      const items = splitNumbered(text)
      const blocks = items.length >= 2 ? items : [String(text || '')]
      const inviting = wantsNewSession(text)
      const left = []

      for (const block of blocks) {
        /* 「新建一个…」这类话注定要开会话，别抢着按标题投 */
        if (inviting || rows.length === 0) { left.push(block); continue }
        const hit = routeDeterministic(rows, block)
        if (hit === null || !hit.row || String(hit.row.sessionId || '') === '') {
          left.push(block)
          continue
        }
        const sent = await deliverTo(controller, hit.row.sessionId, block)
        if (sent.ok) {
          delivered.push({ row: hit.row, text: block, note: sent.reason })
          noteTarget(hit.row.sessionId)
        } else {
          /* 投不进去：把原因记下来，这一条也交回模型 —— 它还能新开一条。 */
          failures.push({ row: hit.row, reason: sent.reason })
          left.push(block)
        }
      }

      if (left.length === 0) {
        return {
          sessionId: delivered.length > 0 ? delivered[0].row.sessionId : '',
          reply: receiptOf(delivered, failures),
          kept: false,
          routeKind: items.length >= 2 ? 'items' : 'deterministic',
        }
      }
      rest = left.length === 1 ? left[0] : left.map((one, i) => (i + 1) + '、' + one).join('\n')
    }

    const { token, manifest } = beginAttachments(images)
    try {
      const result = await runOnce(await composePrompt(rest, manifest, delivered), preset, images, keep, token)
      /* 前半段已经投妥/投失败的，也得写进回执 —— 不然用户只看到模型那一半。 */
      if (delivered.length > 0 || failures.length > 0) {
        const head = receiptOf(delivered, failures)
        const tail = String((result && result.reply) || '').trim()
        result.reply = [head, tail].filter(Boolean).join('\n')
      }
      return result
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

  ensureRules()
  // 预热台账：第一条派发就能走确定性路由，不用现场等标题读完。
  const warm = setTimeout(() => {
    ledgerRows().catch(() => {})
  }, 1200)
  const ledgerTimer = setInterval(() => {
    ledgerRows({ fresh: true }).catch(() => {})
  }, 20000)

  const disposers = []
  try { disposers.push(offDeliver) } catch { /* 没有就算了 */ }

  function route(path, handler, label) {
    try {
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
      disposers.push(dispose)
    } catch (error) {
      console.warn('[workbench] 派发路由注册失败（' + label + '）：', error && error.message ? error.message : error)
    }
  }

  // 盘打开时拿的一次性数据。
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
      /* 盘上据此演「找到了」：派给了哪几条会话。逐条报，不等齐。 */
      targets: targets.slice(),
      busy,
      active,
      running: [...inFlight.values()],
      imageLimits,
      imageTypes: IMAGE_TYPES,
      imageCountMax: IMAGE_COUNT_MAX,
      imageTotalMax: IMAGE_TOTAL_MAX,
    })
  }, 'state route')

  // 规矩原文保存（旧面板那条路，留着给别的地方用）。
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
      console.warn('[workbench] 保存后精炼失败：', error && error.message ? error.message : error)
    }
    sendJson(res, 200, { ok: true, rules: text, compact, compacted: compact !== '' && compact !== text.trim() })
  }, 'rules route')

  // 「精炼」：用户打一条新规矩 → 追加到原文 → 大模型精炼 → 覆盖派发规矩。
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
        console.warn('[workbench] 精炼缓存写不了：', error && error.message ? error.message : error)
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

  // 白半边：发一条消息，派发，拿回复。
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
    /* 新一单：名单清空，本轮只记这一单的目标 */
    targets = []
    dispatchOpen = true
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
      sendJson(res, 200, {
        ok: true,
        reply,
        sessionId: result.sessionId,
        targets: targets.slice(),
        ms: Date.now() - startedAt,
        log,
      })
    } catch (error) {
      const message = String(error && error.message ? error.message : error)
      const reply = '派发失败：' + message
      const log = appendLog({ role: 'assistant', text: reply, at: Date.now() })
      sendJson(res, 200, { ok: false, error: message, reply, targets: targets.slice(), log })
    } finally {
      active -= 1
      dispatchOpen = false
      inFlight.delete(ticket)
    }
  }, 'send route')

  console.log('[workbench] 派发已就绪：' + workspacePath + '（预设 ' + preset + '）')

  return function disposeDispatch() {
    clearTimeout(warm)
    clearInterval(ledgerTimer)
    for (const dispose of disposers) {
      try {
        if (typeof dispose === 'function') dispose()
      } catch {
        /* 忽略卸载期错误 */
      }
    }
  }
}
