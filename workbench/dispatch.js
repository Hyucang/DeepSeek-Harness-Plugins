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

  /* 取可选服务。老式 ctx.get(name)，新式直接挂在 ctx 上 —— 两种都试。 */
  const service = (key) => {
    try {
      if (typeof ctx.get === 'function') {
        const found = ctx.get(key)
        if (found !== undefined && found !== null) return found
      }
    } catch {
      /* 服务未注册时 ctx.get 会抛，落到下面 */
    }
    try {
      const direct = ctx[key]
      if (direct !== undefined && direct !== null) return direct
    } catch {
      /* 只读代理不给读就算了 */
    }
    return undefined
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

  /** 把 aliases 里的触发词挂回各自的会话上：模型看见「开始任务 → 某条」才知道该落哪儿。 */
  function attachTriggers(rows) {
    const aliases = readAliases()
    if (aliases.length === 0) return rows
    for (const row of rows) row.triggers = []
    for (const alias of aliases) {
      const triggers = Array.isArray(alias && alias.triggers) ? alias.triggers : []
      if (triggers.length === 0) continue
      let target = null
      try { target = findByLabel(rows, alias.target) } catch { target = null }
      if (target === null || target === undefined) continue
      if (!Array.isArray(target.triggers)) target.triggers = []
      for (const word of triggers) {
        const one = String(word || '').trim()
        if (one !== '' && target.triggers.indexOf(one) < 0) target.triggers.push(one)
      }
    }
    return rows
  }

  async function composePrompt(text, manifest, delivered, rows, hint) {
    const rules = (await ensureCompactRules()).trim()
    const lines = [
      '【派发规矩】',
      rules === '' ? '（还没写）' : rules,
    ]
    /* 在册会话：模型此前只看得见标题，等于只看见门牌号、看不见屋里有没有人。
       补上「在跑/停着」和「最后在说什么」，它才判断得出该落在哪条上。
       顺带把触发词也摆出来 —— 别名表里配过的，一眼就知道是它的活。 */
    if (Array.isArray(rows) && rows.length > 0) {
      const CAP = 40
      const shown = rows.slice(0, CAP)
      lines.push('', '【在册会话】')
      lines.push('只能从这里挑；看不准的，用工具去看全文再说。')
      for (const row of shown) {
        const bits = [row.workspace + '/' + (row.title || '(无标题)'), row.running ? '在跑' : '停着']
        if (row.recent) bits.push('最近：' + row.recent)
        if (Array.isArray(row.phrases) && row.phrases.length > 0) bits.push('常说：' + row.phrases.join('、'))
        if (Array.isArray(row.triggers) && row.triggers.length > 0) bits.push('触发词：' + row.triggers.join('、'))
        lines.push('- ' + bits.join(' · '))
      }
      if (rows.length > CAP) lines.push('（还有 ' + (rows.length - CAP) + ' 条没列出来）')
    }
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
      lines.push('【本次请求】里的［图1］［图2］是用户在草稿里标好的位置，不是装饰：连标记一起原样转达，别删、别改编号、别自己另编号。')
      lines.push('派发时把要带过去的 id 写进 attachments 参数，原图会按用户贴的顺序过去，不用你描述图片内容：')
      for (const image of images) {
        lines.push('- ' + image.id + '：' + image.mediaType + (image.name ? '，' + image.name : '') + '，' + image.bytes)
      }
    }
    /* 【本次请求】必须放在最后一段。
       插件投给对方的是「用户原话」，它是从这一条 prompt 里把【本次请求】之后的内容
       整段抠出来的（见 tools.js readOwnRequest）——后面再跟任何参考段落，
       那些段落就会被当成原话一起发到对方会话里（【在册会话】整段漏出去，就是这个原因）。
       所以：所有给模型看的材料都在前，请求永远是最后一块。 */
    if (typeof hint === 'string' && hint !== '') {
      lines.push('', '【执行要求】', hint)
    }
    lines.push('', '【本次请求】', text)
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

  async function closeDispatchWorkspace(options = {}) {
    workspaceUsers = Math.max(0, workspaceUsers - 1)
    if (options.keep === true && workspaceHandle) workspaceHandle.keep = true
    if (workspaceUsers > 0) return
    const handle = workspaceHandle
    workspaceHandle = null
    if (handle === null || handle === undefined || !handle.id) return
    /* 只收「这一趟自己刚建出来的」那个工作区；用户自己登记的「调度台」不动。
       keep 打开的那一轮会话是特意留的，工作区也跟着留。 */
    if (handle.created !== true || handle.keep === true) return
    const registry = service('workspaceRegistry')
    if (registry === undefined || typeof registry.delete !== 'function') return
    /* 以前「名下有会话就跳过删除」—— 一次没退休干净的临时会话就能把
       「调度台」工作区永久钉在侧栏里。临时工作区里的会话全是本插件建的：
       这里先把它们归档、清目录，再把工作区摘掉，不留空壳。 */
    const ids = []
    try {
      const found = (typeof registry.list === 'function' ? registry.list() : []).find((item) => item && item.id === handle.id)
      for (const sid of (found && Array.isArray(found.sessionIds) ? found.sessionIds : [])) ids.push(String(sid || ''))
    } catch {
      /* 读不到就只删工作区 */
    }
    for (const sid of ids) {
      if (sid === '') continue
      try { await registry.archiveSession(sid, { stopActivity: true }) } catch { /* 已经收掉就算了 */ }
      sweepSession(sid)
    }
    try {
      await registry.delete(handle.id)
    } catch (error) {
      console.warn('[workbench] 临时工作区摘不掉：', error && error.message ? error.message : error)
    }
  }

  /**
   * 把「调度台」这个临时工作区整个收掉：名下会话归档、目录删掉、工作区摘掉。
   * 只认配置里的那个路径 —— 别的路径一个都不碰。
   */
  async function sweepDispatchWorkspace() {
    const out = { ok: true, removed: [], archived: [], kept: [], error: '' }
    const registry = service('workspaceRegistry')
    if (registry === undefined) {
      out.ok = false
      out.error = 'workspaceRegistry 不可用'
      return out
    }
    const target = workspacePath.replace(/[\\/]+$/, '').toLowerCase()
    const samePath = (item) => String((item && item.path) || '').replace(/[\\/]+$/, '').toLowerCase() === target
    let workspace = null
    try {
      if (typeof registry.resolveByPath === 'function') workspace = await registry.resolveByPath(workspacePath)
    } catch {
      workspace = null
    }
    if (!workspace || !workspace.id) {
      try {
        workspace = (typeof registry.list === 'function' ? registry.list() : []).find(samePath) || null
      } catch {
        workspace = null
      }
    }
    if (!workspace || !workspace.id) {
      out.note = '没有这个工作区'
      return out
    }
    const ids = Array.isArray(workspace.sessionIds) ? workspace.sessionIds.slice() : []
    for (const sid of ids) {
      const one = String(sid || '')
      if (one === '') continue
      try {
        await registry.archiveSession(one, { stopActivity: true })
        out.archived.push(one)
      } catch {
        out.kept.push(one)
      }
      sweepSession(one)
    }
    try {
      await registry.delete(workspace.id)
      out.removed.push(workspace.id)
    } catch (error) {
      out.ok = false
      out.error = String(error && error.message ? error.message : error)
    }
    return out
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
        // 只有「留会话」那一轮才把工作区标成保留；建会话失败（sessionId 为空）照删。
        await closeDispatchWorkspace({ keep: keep === true })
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

  /** 一条会话最后说的那句话（用户或助手），压成一行、截断。 */
  function lastLineOf(snapshot) {
    const events = (snapshot && snapshot.events) || []
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]
      if (!event || typeof event.type !== 'string') continue
      if (event.type !== 'user/message' && event.type !== 'assistant/message') continue
      const blocks = Array.isArray(event.data && event.data.content) ? event.data.content : []
      const text = blocks
        .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (text !== '') return text.slice(0, 44)
    }
    return ''
  }

  /**
   * 给最近活动的几条补一句「最近在说什么」，顺手记下它们「常说的短句」。
   * 派活时模型只能看见标题，等于只看见门牌号、看不见屋里有没有人；
   * 补上这一句，它才判断得出该落在哪条上。
   * 只补最近活动的几条、每条最多等 400ms —— 台账是派发的前置，不能被它拖住。
   */
  async function recentLines(rows, limit) {
    const out = new Map()
    const query = service('sessionQuery')
    if (query === undefined || typeof query.readSurface !== 'function') return out
    const top = rows
      .slice()
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
      .slice(0, limit)
    await Promise.all(top.map(async (row) => {
      try {
        const snapshot = await Promise.race([
          query.readSurface(row.sessionId),
          new Promise((resolve) => setTimeout(() => resolve(null), 400)),
        ])
        const line = lastLineOf(snapshot)
        if (line !== '') out.set(row.sessionId, line)
        /* 同一个会话里被反复说的短句，就是它的固定词 —— 不必人工往别名表里填。 */
        row.phrases = phrasesOf(snapshot)
      } catch {
        /* 单条读不到就算了，摘要只是锦上添花 */
      }
    }))
    return out
  }

  /** 会话里用户反复说的短句：这就是它的固定触发词，AI 自己看，不用人填表。 */
  const PHRASE_STOP = new Set([
    '好的', '继续', '收到', '谢谢', '可以', '开始', '嗯嗯', '是的', '明白', '对', '不用', '没事',
    '再来', '好的谢谢', '辛苦了', '你继续', '继续吧', '好的好的', '算了', '可以了', '没问题',
  ])
  function phrasesOf(snapshot) {
    const events = (snapshot && snapshot.events) || []
    const counts = new Map()
    let seen = 0
    for (let i = events.length - 1; i >= 0 && seen < 40; i--) {
      const event = events[i]
      if (!event || event.type !== 'user/message') continue
      const blocks = Array.isArray(event.data && event.data.content) ? event.data.content : []
      const text = blocks
        .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (text === '') continue
      seen += 1
      const whole = text.slice(0, 16)
      if (whole.length >= 2 && !PHRASE_STOP.has(whole)) counts.set(whole, (counts.get(whole) || 0) + 1)
      for (const word of text.split(/[\s，。、！？,.!?；;：:（）()【】\[\]「」"'`~]+/)) {
        const one = word.trim()
        if (one.length < 2 || one.length > 12 || one === whole || PHRASE_STOP.has(one)) continue
        counts.set(one, (counts.get(one) || 0) + 1)
      }
    }
    return [...counts.entries()]
      .filter(([, n]) => n >= 2)
      .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
      .slice(0, 8)
      .map(([word]) => word)
  }

  /** 只在真要交给模型前补一次：把这几位「最近一句」填进去。 */
  async function fillRecent(rows, limit) {
    try {
      const todo = rows.filter((row) => row._recentDone !== true)
      if (todo.length === 0) return rows
      const recent = await recentLines(todo, limit)
      for (const row of todo) {
        const line = recent.get(row.sessionId)
        if (line !== undefined) row.recent = line
        row._recentDone = true
      }
    } catch {
      /* 拿不到就没有这一栏 */
    }
    return rows
  }

  async function buildLedgerRows() {
    const registry = service('workspaceRegistry')
    const controller = service('sessionController')
    const query = service('sessionQuery')
    if (registry === undefined) return []
    const workspaces = typeof registry.list === 'function' ? registry.list() || [] : []
    /* 会话摘要：运行状态与「最后什么时候动过」都在这里。
       子会话由父会话带着走，不进台账 —— 派给它是错投。 */
    const summaries = new Map()
    try {
      const listed = controller === undefined ? null : await controller.list({})
      for (const item of (listed && listed.items) || []) {
        if (item && typeof item.sessionId === 'string') summaries.set(item.sessionId, item)
      }
    } catch {
      /* 摘要拿不到就按「停着、无时间」处理 */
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
        const summary = summaries.get(id)
        if (summary !== undefined) {
          if (summary.origin === 'subagent' || summary.parentSessionId) continue
          /* 空白会话（建了还没说过话）：让模型派给它是错投，
             真要新建由「新建一个…」那句话去开，不靠指名。 */
          if (summary.blank === true) continue
        }
        const title = titles.get(id) || ''
        rows.push({
          sessionId: id,
          workspace: String(workspace.title || workspace.name || ''),
          title,
          updatedAt: summary && Number.isFinite(summary.updatedAt) ? summary.updatedAt : 0,
          running: Boolean(summary && summary.running),
          recent: '',
        })
      }
    }
    /* 最近在说什么：留给「要交给模型」的时候补（见 fillRecent）。
       确定性路由用不着，全命中时也就不必白等这几百毫秒。 */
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
  /**
   * 确定性路由：不叫模型，只看触发词 / 「工作区/标题」/ 标题。
   * 命中就返回目标，没命中返回 null（交给模型那条路）。
   *
   * 命中多个时**不猜**：把候选一起带回来（candidates）。
   * 「开始任务」这种触发词，好几条会话都可能配过 —— 以前是取第一个命中，
   * 等于静默投给碰巧排在前面的那条，投错了还查不出来。
   */
  function routeDeterministic(rows, text) {
    const body = String(text || '')
    if (body.trim() === '') return null
    const aliases = readAliases()
    const hits = []
    for (const alias of aliases) {
      const triggers = Array.isArray(alias && alias.triggers) ? alias.triggers : []
      const hit = triggers.some((word) => String(word || '') !== '' && body.includes(String(word)))
      if (!hit) continue
      const row = findByLabel(rows, alias.target)
      if (row === null) continue
      const strength = triggers.filter((word) => body.includes(String(word))).length
      hits.push({ row, strength })
    }
    if (hits.length > 0) {
      const max = hits.reduce((top, one) => Math.max(top, one.strength), 0)
      const uniq = []
      for (const one of hits) {
        if (one.strength !== max) continue
        if (uniq.some((kept) => kept.row.sessionId === one.row.sessionId)) continue
        uniq.push(one)
      }
      if (uniq.length === 1) return { row: uniq[0].row, kind: 'trigger' }
      return { row: uniq[0].row, kind: 'trigger', candidates: uniq.map((one) => one.row) }
    }
    /* 各会话里用户反复说的短句：命中就派 —— 固定词不必人工登记。 */
    const byPhrase = rows.filter((row) => Array.isArray(row.phrases) && row.phrases.length > 0
      && row.phrases.some((word) => body.includes(word)))
    if (byPhrase.length === 1) return { row: byPhrase[0], kind: 'phrase' }
    if (byPhrase.length > 1) return { row: byPhrase[0], kind: 'phrase', candidates: byPhrase }
    /* 「工作区/标题」整串出现：同名的那几条一起算，别拿第一条充数 */
    const labelHits = rows.filter((row) => {
      const label = String(row.title || '').trim()
      return label.length >= 2 && body.includes(row.workspace + '/' + label)
    })
    if (labelHits.length === 1) return { row: labelHits[0], kind: 'label' }
    if (labelHits.length > 1) return { row: labelHits[0], kind: 'label', candidates: labelHits }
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
      return { row: first, kind: 'title', candidates: [first].concat(tie) }
    }
    return null
  }

  /**
   * 历史派发里学到的固定词：同一句话以前「已派给」过哪条会话，就还派给那条。
   * 只认短句（≤12 字）与「已派给」回执 —— 「已在…新建」不算归属；
   * 没有精确同句的历史，就当没学过，照旧交给模型。
   */
  function historicalRoute(rows, text) {
    const said = String(text || '').trim()
    if (said === '' || said.length > 12) return null
    const log = readLog()
    for (let i = log.length - 1; i >= 0; i--) {
      const one = log[i]
      if (!one || one.role !== 'assistant') continue
      const sid = typeof one.sessionId === 'string' ? one.sessionId : ''
      if (sid === '' || !/^已派给/.test(String(one.text || ''))) continue
      /* 回执前面紧挨着的那句 user 话，就是它派出去的那一句 */
      let saidAt = -1
      for (let j = i - 1; j >= 0; j--) {
        const prev = log[j]
        if (!prev) continue
        if (prev.role === 'assistant') break
        if (prev.role === 'user') { saidAt = j; break }
      }
      if (saidAt < 0) continue
      if (String(log[saidAt].text || '').trim() !== said) continue
      const row = rows.find((item) => item.sessionId === sid) || null
      if (row !== null) return { row, kind: 'history' }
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

  /* 待确认的派发单：命中多个候选时不猜，先挂在这儿等人点。
     只存原文与那一单的设置，五分钟没人理就作废。 */
  const pendingPlans = new Map()
  const PLAN_TTL = 5 * 60 * 1000
  function sweepPlans() {
    const now = Date.now()
    for (const [key, one] of pendingPlans) {
      if (now - one.at > PLAN_TTL) pendingPlans.delete(key)
    }
  }
  /* 给界面看的精简计划：不带整条台账，只留能显示、能选的字段。
     index 是这一条在本单里的序号 —— 界面回执用它把选择对回来，
     不要用文本对：文本会被截断、空白会被压，对不上就把人的选择丢了。 */
  function briefPlan(plan) {
    return plan.map((one, index) => ({
      index,
      text: String(one.text || '').replace(/\s+/g, ' ').trim().slice(0, 160),
      kind: one.kind,
      target: one.row
        ? { sessionId: one.row.sessionId, workspace: one.row.workspace, title: one.row.title || '' }
        : null,
      candidates: Array.isArray(one.candidates)
        ? one.candidates.map((row) => ({ sessionId: row.sessionId, workspace: row.workspace, title: row.title || '' }))
        : null,
    }))
  }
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

  /* 派发框里说的每一句都得有去处。调度员唯一合法的回话形态是「报了去哪」；
     其余（寒暄、闲聊、问句、空）都不算派发 —— 再要一次，要不到 Host 才兜底。
     派发框只做派发，不存在「没有可派的目标」。 */
  const DISPATCH_REPLY = /^(已派给|已在|应派给|该新建)/
  async function ensureDispatched(result, text, images, token, rows, keep) {
    const settle = (reply) => {
      const one = String(reply || '').trim()
      const first = one.split(/\r?\n/)[0].trim()
      return DISPATCH_REPLY.test(first) ? first : ''
    }
    const first = settle(result && result.reply)
    if (first !== '') return { ...(result || {}), reply: first }
    /* 模型没派：不是「没有可派的目标」，是它偷懒了。再要一次，把「必须派」说死；
       落点仍由它按【派发规矩】决定 —— 对得上已有会话就派，对不上才新建。 */
    try {
      const hint = '上一轮你没有派发。派发框里的每一句话都必须派出去，包括寒暄、测试、开场语。'
        + '按【派发规矩】判断落点：对得上已有会话就用 dispatch_to_session，对不上就用 new_session 新建并投递原话。'
        + '不要回答内容，不要解释，不要追问，只报派发结果。'
      const retry = beginAttachments(images)
      let again = null
      try {
        again = await runOnce(
          await composePrompt(text, retry.manifest, [], rows, hint),
          preset, images, keep === true, retry.token,
        )
      } finally {
        endAttachments(retry.token)
      }
      const second = settle(again && again.reply)
      if (second !== '') return { ...(again || {}), reply: second }
    } catch (error) {
      console.warn('[workbench] 第二轮派发失败：', error && error.message ? error.message : error)
    }
    /* 两轮都不派：最后保底，Host 自己新建一条把原话投进去。 */
    try {
      const made = await createWithText(text, images, token)
      return { sessionId: made.sessionId, reply: '已在 ' + made.workspace + ' 新建会话：' + made.topic, kept: false, routeKind: 'fallback-new' }
    } catch (error) {
      console.error('[workbench] 兜底新建失败：', error)
      return { sessionId: (result && result.sessionId) || '', reply: '派发失败：' + String(error && error.message ? error.message : error), kept: false }
    }
  }

  /** 兜底新建：把原话投进一条新会话。落点选最近有活动的工作区（调度台临时工作区除外）。 */
  async function createWithText(text, images, token) {
    const controller = service('sessionController')
    const registry = service('workspaceRegistry')
    if (controller === undefined) throw new Error('会话服务不可用')
    if (registry === undefined || typeof registry.create !== 'function') throw new Error('工作区服务不可用')
    let list = []
    try { list = (typeof registry.list === 'function' && registry.list()) || [] } catch { list = [] }
    const own = workspacePath.replace(/[\\/]+$/, '').toLowerCase()
    const usable = list
      .filter((one) => one && String(one.path || '').replace(/[\\/]+$/, '').toLowerCase() !== own)
      .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
    const target = usable[0]
    if (target === undefined) throw new Error('没有可用的工作区')
    const round = (typeof globalThis !== 'undefined' && globalThis.__dpRound) || null
    const presetId = round && typeof round.preset === 'string' && round.preset.trim() !== '' ? round.preset.trim() : ''
    const created = await controller.create(presetId === ''
      ? { workspaceId: target.id }
      : { workspaceId: target.id, agentPreset: presetId })
    const sessionId = String((created && (created.sessionId || created.id)) || '')
    if (sessionId === '') throw new Error('没能建起会话')
    await applyRoundPicks(sessionId)
    bindSession(sessionId, token)
    await controller.prompt({
      requestId: randomUUID(),
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: String(text || '').trim() }].concat(Array.isArray(images) ? images : []),
      clientTimeZone: 'Asia/Shanghai',
    }, new AbortController().signal)
    return {
      sessionId,
      workspace: String(target.title || target.name || target.path || ''),
      topic: String(text || '').trim().slice(0, 24) || '新会话',
    }
  }

  /** 面板上选的三样，只落在新建的这条会话上。 */
  async function applyRoundPicks(sessionId) {
    const round = (typeof globalThis !== 'undefined' && globalThis.__dpRound) || null
    if (round === null) return
    try {
      const wanted = round.model && typeof round.model === 'object' ? round.model : null
      if (wanted && typeof wanted.provider === 'string' && wanted.provider !== '' && typeof wanted.model === 'string' && wanted.model !== '') {
        const agents = service('agents')
        const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
        const selector = agent && agent.model && typeof agent.model.select === 'function' ? agent.model : null
        if (selector !== null) {
          const choice = { provider: wanted.provider, model: wanted.model }
          if (typeof wanted.effort === 'string' && wanted.effort !== '') choice.reasoningEffort = wanted.effort
          await selector.select(choice)
        }
      }
    } catch (error) {
      console.warn('[workbench] 兜底新建：模型没选上', error && error.message ? error.message : error)
    }
    try {
      const wanted = round.permission && typeof round.permission === 'string' ? round.permission.trim() : ''
      if (wanted !== '') {
        const permissions = service('permissionPresets')
        const agents = service('agents')
        const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
        const session = agent && agent.session
        if (permissions && typeof permissions.set === 'function' && session) await permissions.set(session, wanted)
      }
    } catch (error) {
      console.warn('[workbench] 兜底新建：权限没设上', error && error.message ? error.message : error)
    }
  }

  async function runDispatch(text, images, keep, more) {
    const parts = Array.isArray(images) ? images : []
    const controller = service('sessionController')
    const canSend = controller !== undefined && typeof controller.prompt === 'function'
    const delivered = []
    const failures = []
    let rest = String(text || '')
    /* 确认过的那一单：block 原文 → 人在界面上点的目标 */
    const confirmed = (more && typeof more === 'object') ? more : {}
    const resolved = (confirmed.resolved && typeof confirmed.resolved === 'object') ? confirmed.resolved : null
    /* 这一单选的三样（只对新会话生效）。以前这里直接引用了 send 路由里的
       局部变量 —— ask 那一路一走到就 ReferenceError，等于「一有歧义就派不出去」。 */
    const wantPreset = typeof confirmed.preset === 'string' ? confirmed.preset.trim() : ''
    const wantPermission = typeof confirmed.permission === 'string' ? confirmed.permission.trim() : ''
    const wantModel = (confirmed.model && typeof confirmed.model === 'object') ? confirmed.model : null

    /* 台账先读一遍：路由要用，交给模型时也要用。
       派发这一刻重新读（不走 10 秒缓存）—— 否则刚删完就再发，会照旧派给那条已经删掉的会话。
       派发本来就不频繁，读一次不亏。 */
    let rows = []
    if (canSend) {
      try {
        rows = await ledgerRows({ fresh: true })
      } catch (error) {
        console.warn('[workbench] 台账读不到，这一轮全交给模型：', error && error.message ? error.message : error)
      }
    }

    /* 短句常常就是固定词：先把各会话「常说」的词捞出来，再看能不能直接派。 */
    if (canSend && String(text || '').trim().length <= 12 && rows.length > 0) {
      try { await fillRecent(rows, 30) } catch { /* 拿不到就照旧交给模型 */ }
    }
    /* 带图的不走确定性路由：图只有模型那条路能带过去。 */
    if (parts.length === 0 && canSend) {
      const items = splitNumbered(text)
      const blocks = items.length >= 2 ? items : [String(text || '')]
      const inviting = wantsNewSession(text)

      /* 第一趟只算不投：先把每条的去处定下来。
         row = 定死了可以直接投；ask = 命中多个候选，得人来点；
         model = 定不下来，交给调度台。 */
      const plan = []
      for (let bi = 0; bi < blocks.length; bi++) {
        const block = blocks[bi]
        const picked = resolved ? String(resolved[String(bi)] || '') : ''
        if (picked !== '') {
          const row = rows.find((one) => one.sessionId === picked) || null
          if (row !== null) { plan.push({ text: block, kind: 'row', row }); continue }
        }
        /* 「新建一个…」这类话注定要开会话，别抢着按标题投 */
        if (inviting || rows.length === 0) { plan.push({ text: block, kind: 'model' }); continue }
        const hit = routeDeterministic(rows, block)
        if (hit === null || !hit.row || String(hit.row.sessionId || '') === '') {
          /* 固定词的历史：同一句短话以前派给过哪条，就还派给那条 ——
             别因为它没写进别名表就新建一条。 */
          const past = historicalRoute(rows, block)
          if (past !== null) { plan.push({ text: block, kind: 'row', row: past.row }); continue }
          plan.push({ text: block, kind: 'model' }); continue
        }
        if (Array.isArray(hit.candidates) && hit.candidates.length > 1) {
          plan.push({ text: block, kind: 'ask', candidates: hit.candidates }); continue
        }
        plan.push({ text: block, kind: 'row', row: hit.row })
      }

      /* 有要问的：这一单原样挂起，一条都不投。
         宁可多一次确认，也不静默投给碰巧排在前面的那条 ——
         消息进了错的会话是撤不回来的。 */
      if (!resolved && plan.some((one) => one.kind === 'ask')) {
        const planId = randomUUID()
        sweepPlans()
        pendingPlans.set(planId, {
          text: String(text || ''),
          keep: keep === true,
          preset: wantPreset,
          permission: wantPermission,
          model: wantModel,
          at: Date.now(),
        })
        return {
          needConfirm: true,
          planId,
          plan: briefPlan(plan),
          sessionId: '',
          reply: '',
          kept: false,
          routeKind: 'confirm',
        }
      }

      /* 逐条分流：能定死的投出去，定不下来的才留给模型。
         以前是「有一条没中，整条就退回去叫模型」，前面算好的那几条白费了。 */
      const left = []
      for (const one of plan) {
        if (one.kind !== 'row' || !one.row) { left.push(one.text); continue }
        const sent = await deliverTo(controller, one.row.sessionId, one.text)
        if (sent.ok) {
          delivered.push({ row: one.row, text: one.text, note: sent.reason })
          noteTarget(one.row.sessionId)
        } else {
          /* 投不进去：把原因记下来，这一条也交回模型 —— 它还能新开一条。 */
          failures.push({ row: one.row, reason: sent.reason })
          left.push(one.text)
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

    /* 真有活儿要交给模型了：这时候才补「最近一句」和触发词 ——
       全命中那一趟一步都不必付。 */
    if (rows.length > 0) {
      attachTriggers(rows)
      await fillRecent(rows, 12)
    }

    const { token, manifest } = beginAttachments(images)
    try {
      const ran = await runOnce(await composePrompt(rest, manifest, delivered, rows), preset, images, keep, token)
      /* 模型只回了话、没真派：兜底新建一条把原话投进去 —— 派发框永远有去处。 */
      const result = await ensureDispatched(ran, rest, images, token, rows, keep)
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

  /* 历史上残留的「调度台」临时工作区：启动后收一次。
     它本来就是派发的中转站，跑完不该留在侧栏 —— 只认配置里的路径。 */
  const sweepTimer = setTimeout(() => {
    sweepDispatchWorkspace()
      .then((out) => {
        if (out && out.ok === true && Array.isArray(out.removed) && out.removed.length > 0) {
          console.log('[workbench] 已收掉残留的临时工作区：', out.removed.join(','))
        }
      })
      .catch(() => {})
  }, 8000)
  disposers.push(() => clearTimeout(sweepTimer))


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

  // 一次性清理：把「调度台」这个临时工作区连名下残留会话一起收掉（只认这个路径）。
  route('/dispatcher/sweep-workspace', async (req, res) => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
      return
    }
    sendJson(res, 200, await sweepDispatchWorkspace())
  }, 'sweep workspace route')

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

  /* 派发用的两个下拉：预设（只给新会话）与权限档位（只给新会话）。
     两个都只在「本次要新建会话」时生效 —— 派给已经有会话的一律忽略，
     所以它们不进 prompt，只挂在一次派发的上下文里（见 send 路由）。 */
  /* 宿主两套目录的返回值长得不一样，这里统一成一张表：
       agentPresets.list()      → { presets: [{ id, name, description, broken? }] }
       permissionPresets.catalog() → { options: [{ value, name, description }], defaultOptions: [...] }
     直接调是裸值，走 remote 通道会多包一层 { ok, value } —— 两种都认。 */
  function unwrapValue(result) {
    if (result && typeof result === 'object' && result.ok === true && 'value' in result) return result.value
    if (result && typeof result === 'object' && result.ok === false) return null
    return result
  }
  function pickList(result, keys) {
    const body = unwrapValue(result)
    if (Array.isArray(body)) return body
    if (!body || typeof body !== 'object') return []
    for (const key of keys) {
      if (Array.isArray(body[key])) return body[key]
    }
    return []
  }
  function shapeOption(raw, idKeys) {
    if (typeof raw === 'string') {
      const text = raw.trim()
      return text === '' ? null : { id: text, name: text, description: '' }
    }
    if (!raw || typeof raw !== 'object') return null
    let id = ''
    for (const key of idKeys) {
      const value = raw[key]
      if (typeof value === 'string' && value.trim() !== '') {
        id = value.trim()
        break
      }
    }
    if (id === '') return null
    let name = ''
    for (const key of ['name', 'title', 'label']) {
      const value = raw[key]
      if (typeof value === 'string' && value.trim() !== '') {
        name = value.trim()
        break
      }
    }
    return {
      id,
      name: name !== '' ? name : id,
      description: String(raw.description || raw.hint || '').trim(),
    }
  }

  // 两个下拉的候选：拿不到就回空表，界面上只剩「不改」。
  route('/dispatcher/options', async (req, res) => {
    const out = { ok: true, presets: [], permissions: [], why: [] }
    try {
      const presets = await service('agentPresets')
      if (presets && typeof presets.list === 'function') {
        const roster = await presets.list()
        out.presets = pickList(roster, ['presets', 'items', 'options'])
          /* broken 的预设（激活失败）不列出来，选了也建不成会话 */
          .filter((one) => !(one && typeof one === 'object' && one.broken !== undefined))
          .map((one) => shapeOption(one, ['id', 'preset', 'key', 'value']))
          .filter(Boolean)
        if (out.presets.length === 0) out.why.push('presets-empty')
      } else {
        out.why.push('presets-no-service')
      }
    } catch (error) {
      out.why.push('presets-error')
      console.warn('[workbench] 读不到预设目录：', error && error.message ? error.message : error)
    }
    try {
      const permissions = await service('permissionPresets')
      if (permissions && typeof permissions.catalog === 'function') {
        const catalog = await permissions.catalog()
        out.permissions = pickList(catalog, ['options', 'presets', 'items'])
          .map((one) => shapeOption(one, ['value', 'id', 'key', 'preset']))
          .filter(Boolean)
        if (out.permissions.length === 0) out.why.push('permissions-empty')
      } else {
        out.why.push('permissions-no-service')
      }
    } catch (error) {
      out.why.push('permissions-error')
      console.warn('[workbench] 读不到权限档位：', error && error.message ? error.message : error)
    }
    /* 模型目录：新版挂在 modelController.catalog()（旧版是
       sessionController.modelCatalog()，已删除）；两个都试。
       结构 { default, groups: [{ id, name, models: [{ id, name, reasoning: { efforts, defaultEffort } }] }] }。 */
    out.models = []
    try {
      let catalog = null
      const modelController = await service('modelController')
      if (modelController && typeof modelController.catalog === 'function') {
        catalog = await modelController.catalog()
      } else {
        const controller = await service('sessionController')
        if (controller && typeof controller.modelCatalog === 'function') {
          catalog = await controller.modelCatalog()
        }
      }
      if (catalog) {
        const groups = Array.isArray(catalog && catalog.groups) ? catalog.groups : []
        for (const group of groups) {
          const provider = String((group && group.id) || '').trim()
          if (provider === '') continue
          const groupName = String((group && group.name) || provider).trim()
          for (const one of (Array.isArray(group.models) ? group.models : [])) {
            const modelId = String((one && one.id) || '').trim()
            if (modelId === '') continue
            const reasoning = (one && one.reasoning) || null
            out.models.push({
              provider,
              model: modelId,
              name: String((one && one.name) || modelId).trim(),
              group: groupName,
              efforts: Array.isArray(reasoning && reasoning.efforts)
                ? reasoning.efforts.map((effort) => ({
                  id: String((effort && effort.id) || '').trim(),
                  name: String((effort && effort.name) || (effort && effort.id) || '').trim(),
                })).filter((effort) => effort.id !== '')
                : [],
              defaultEffort: String((reasoning && reasoning.defaultEffort) || '').trim(),
            })
          }
        }
        if (out.models.length === 0) out.why.push('models-empty')
        const fallback = catalog && catalog.default
        out.defaultModel = (fallback && fallback.provider && fallback.model)
          ? { provider: String(fallback.provider), model: String(fallback.model), effort: String(fallback.reasoningEffort || '') }
          : null
      } else {
        out.why.push('models-no-service')
      }
    } catch (error) {
      out.why.push('models-error')
      console.warn('[workbench] 读不到模型目录：', error && error.message ? error.message : error)
    }
    sendJson(res, 200, out)
  }, 'options route')

  /* 诊断：拿某个预设试建一条会话，看它到底能不能立起来。
     立不起来的预设，点开会话时会被宿主当成 setup 失败回滚销毁（行就没了）。
     建成的探针会话立刻收走：归档 + 删目录，不在侧栏留痕。 */
  route('/dispatcher/trypreset', async (req, res) => {
    const out = { ok: false }
    try {
      const url = new URL(req.url || '/', 'http://localhost')
      const preset = String(url.searchParams.get('preset') || '').trim()
      out.preset = preset
      const controller = service('sessionController')
      const registry = service('workspaceRegistry')
      const workspaces = registry && typeof registry.list === 'function' ? registry.list() : []
      const ws = workspaces.find((one) => one && one.path) || null
      if (ws === null) throw new Error('没有可用工作区')
      out.workspace = ws.title || ws.path
      const created = await controller.create(
        preset === '' ? { workspaceId: ws.id } : { workspaceId: ws.id, agentPreset: preset },
      )
      out.sessionId = String((created && (created.sessionId || created.id)) || '')
      out.ok = out.sessionId !== ''
      if (out.ok) {
        /* 建成了也要收走：探针不该在侧栏留一条空会话 */
        try {
          out.cleaned = await retireSession(out.sessionId)
        } catch (error) {
          out.cleanHint = String(error && error.message ? error.message : error)
        }
      }
    } catch (error) {
      out.error = String(error && error.message ? error.message : error)
      out.code = String((error && error.code) || '')
      out.stack = String((error && error.stack) || '').slice(0, 600)
    }
    sendJson(res, 200, out)
  }, 'trypreset route')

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
    /* 这一单选了什么：只影响「本轮新建出来的会话」，派给已有会话时一律不读。
       挂在 globalThis 上是因为真正建会话的是另一个插件（tools.js 的 new_session），
       两个模块不是同一个实例（见 cordis.patch.yml 里的两个子插件）。 */
    const wantPreset = typeof body.preset === 'string' ? body.preset.trim() : ''
    const wantPermission = typeof body.permission === 'string' ? body.permission.trim() : ''
    const wantModel = (body.model && typeof body.model === 'object'
      && typeof body.model.provider === 'string' && typeof body.model.model === 'string')
      ? { provider: body.model.provider.trim(), model: body.model.model.trim(), effort: typeof body.model.effort === 'string' ? body.model.effort.trim() : '' }
      : null
    const hasRoundPicks = wantPreset !== '' || wantPermission !== '' || wantModel !== null
    globalThis.__dpRound = hasRoundPicks
      ? { preset: wantPreset, permission: wantPermission, model: wantModel, at: Date.now() }
      : null
    const startedAt = Date.now()
    const ticket = randomUUID()
    inFlight.set(ticket, { said: text === '' ? '（见附图）' : text, at: startedAt })
    const said = images.length === 0 ? text : (text === '' ? '（见附图）' : text + '（含 ' + images.length + ' 张图）')
    appendLog({ role: 'user', text: said, at: startedAt })
    try {
      const result = await runDispatch(text === '' ? '（见附图）' : text, images, body.keep === true, {
        preset: wantPreset,
        permission: wantPermission,
        model: wantModel,
      })
      /* 有歧义：一个字都没投，先把清单交回去等人点。
         这一趟不进日志 —— 它不是一次「说过的话」，是一次待决。 */
      if (result.needConfirm === true) {
        sendJson(res, 200, {
          ok: true,
          needConfirm: true,
          planId: result.planId,
          plan: result.plan,
          reply: '',
          targets: [],
          ms: Date.now() - startedAt,
        })
        return
      }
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
      /* 这一单完了：别再让后来新建的会话沾上这两个选择 */
      globalThis.__dpRound = null
    }
  }, 'send route')

  /* 确认那一单：人把每个问号点成了目标，这才真派。
     整单重跑一遍（此前一条都没投），把点的结果当「已经定死的」喂回去。 */
  route('/dispatcher/confirm', async (req, res) => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
      return
    }
    const body = await readJsonBody(req, 256 * 1024)
    const planId = String(body.planId || '')
    const plan = pendingPlans.get(planId)
    if (plan === undefined) {
      sendJson(res, 410, { ok: false, error: '这一单已经过期，重新发一次吧' })
      return
    }
    pendingPlans.delete(planId)
    if (active >= MAX_ACTIVE) {
      sendJson(res, 409, { ok: false, error: '同时派发太多，等一条跑完再发' })
      return
    }
    /* 界面回的是 [{ index, sessionId }]：用这一条在本单里的序号对回去 */
    const resolved = {}
    for (const one of Array.isArray(body.picks) ? body.picks : []) {
      if (!one) continue
      const index = Number(one.index)
      const id = String(one.sessionId || '')
      if (Number.isInteger(index) && index >= 0 && id !== '') resolved[String(index)] = id
    }
    active += 1
    targets = []
    dispatchOpen = true
    /* 挂起时选的三样也跟着回来：确认后新建的会话照样按它来 */
    const planModel = (plan.model && typeof plan.model === 'object') ? plan.model : null
    globalThis.__dpRound = (plan.preset !== '' || plan.permission !== '' || planModel !== null)
      ? { preset: plan.preset || '', permission: plan.permission || '', model: planModel, at: Date.now() }
      : null
    const startedAt = Date.now()
    const ticket = randomUUID()
    inFlight.set(ticket, { said: plan.text, at: startedAt })
    appendLog({ role: 'user', text: plan.text, at: startedAt })
    try {
      const result = await runDispatch(plan.text, [], plan.keep === true, {
        resolved,
        preset: plan.preset || '',
        permission: plan.permission || '',
        model: planModel,
      })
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
      globalThis.__dpRound = null
    }
  }, 'confirm route')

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
