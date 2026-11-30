/**
 * 会话调度台 —— Host 半。
 *
 * 只做三件事，全部走宿主已有服务，不改会话日志、不写文件：
 *   list_sessions     全机所有工作区的会话台账（带标题、最后活动、运行状态）
 *   dispatch_to_session  把一句话投给指定会话，等价于你切过去按回车
 *   new_session       在指定工作区新建一个会话，可选顺带投第一句话
 *
 * 台账里不列 subagent 派生出来的子会话，那些由父会话自动带着走。
 */

let defineTool = (definition) => definition
try {
  const tools = await import('@deepseek-ai/dsh-tools')
  if (typeof tools.defineTool === 'function') defineTool = tools.defineTool
} catch {
  // 链接安装时解析不到宿主包，按结构化对象注册即可。
}

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { resolveAttachments, tokenForSession } from './attachments.js'

export const name = 'workbench-dispatch-tools'
export const inject = ['tools']

/**
 * 已经被删掉的会话。
 *
 * 侧边栏那个删除（工作区增强）删会话时**故意不把它从工作区的 sessionIds 里摘掉** ——
 * 摘了之后万一隐藏状态失效，那条会话会以「未分组」的样子重新冒出来（以前踩过的坑）。
 * 它只往 global.archivedSessionIds 里记一笔。所以工作区名单里会留着已经不在的名字。
 *
 * 台账要是不认这份名单，就会把活人死人一起摆给模型看：模型看见一条「标题和这次一模一样」
 * 的会话，以为已经有了，派过去 —— 投递失败，于是既不派给谁，也不新建。
 */
function archivedIds() {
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

/** 相对时间：把 epoch 毫秒显示成「3小时前」这种。 */
function relativeTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '未知'
  const diff = Date.now() - ms
  if (diff < 0) return '刚刚'
  const minute = 60 * 1000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)}分钟前`
  if (diff < day) return `${Math.floor(diff / hour)}小时前`
  if (diff < 30 * day) return `${Math.floor(diff / day)}天前`
  const date = new Date(ms)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** 会话 id 的短形式，便于在对话里引用。 */
function shortId(sessionId) {
  const text = String(sessionId)
  return text.replace(/^session-/, '').slice(0, 8)
}

/** 匹配用的归一化：忽略大小写、空白和全角空格。 */
function normalize(text) {
  return String(text).replace(/[\s\u3000]+/g, '').toLowerCase()
}

/** 只有「调度台」预设的会话能调用这三个工具。 */

/**
 * 把【本次请求】拆成一条条：只认数字编号（「1、」「1.」「1)」）开头的行。
 * 返回去掉编号后的条目文本，顺序跟用户写的一致。
 */
export function splitItems(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n')
  const items = []
  let current = ''
  const itemStart = /^\s*\d+\s*[、.．)]\s*/
  for (const line of lines) {
    if (itemStart.test(line)) {
      if (current.trim() !== '') items.push(current.trim())
      current = line.replace(itemStart, '')
    } else if (current !== '') {
      current = current + '\n' + line
    }
  }
  if (current.trim() !== '') items.push(current.trim())
  return items
}
// 自检用：把拆分逻辑露一手（开发探针会读它）。
globalThis.__dpSplitItems = splitItems

/* 投递成功的旁听席：派发那头挂了钩子，据此知道「真派给了哪几条会话」。
   观察者出什么事都不许影响投递本身，故一律吞掉。 */
const deliverWatchers = []

/** 谁投递成功了，通知一声。返回一个摘钩子的函数。 */
export function onDeliver(fn) {
  if (typeof fn !== 'function') return () => {}
  deliverWatchers.push(fn)
  return () => {
    const at = deliverWatchers.indexOf(fn)
    if (at >= 0) deliverWatchers.splice(at, 1)
  }
}

export function apply(ctx, config) {
  /** 触发词表：用户给自己常用任务起的固定说法 → 目标会话。 */
  const aliasesFile = config && typeof config.aliasesFile === 'string' ? config.aliasesFile : ''

  /** 每次调用都重读，改完立刻生效。 */
  function loadAliases() {
    if (aliasesFile === '') return []
    try {
      const parsed = JSON.parse(readFileSync(aliasesFile, 'utf8'))
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed && parsed.aliases) ? parsed.aliases : []
      const result = []
      for (const item of list) {
        if (!item || typeof item.target !== 'string' || !Array.isArray(item.triggers)) continue
        const triggers = item.triggers.filter((t) => typeof t === 'string' && t.trim() !== '')
        if (triggers.length === 0) continue
        result.push({
          target: item.target,
          triggers,
          note: typeof item.note === 'string' ? item.note : '',
        })
      }
      return result
    } catch {
      return []
    }
  }

  /** 取一个可选服务；缺失时返回 undefined 而不是抛错。老式 ctx.get，新式直接挂在 ctx 上。 */
  const pick = (key) => {
    try {
      if (typeof ctx.get === 'function') {
        const found = ctx.get(key)
        if (found !== undefined && found !== null) return found
      }
    } catch {
      /* 未注册时 ctx.get 会抛 */
    }
    try {
      const direct = ctx[key]
      if (direct !== undefined && direct !== null) return direct
    } catch {
      /* 忽略 */
    }
    return undefined
  }

  /** 这条调度会话这一轮用的图片 token（并行派发时各自独立）。 */
  function tokenOf(exec) {
    const session = exec && exec.agent && exec.agent.session
    return session === undefined ? undefined : tokenForSession(session.id)
  }

  /**
   * 读全机会话台账。
   * @param {{ includeEmpty?: boolean }} options
   * @returns {Promise<Array<{ workspace: string, workspacePath: string, sessionId: string, title: string, updatedAt: number, running: boolean, blank: boolean, live: boolean }>>}
   */
  const ledgerCache = new Map()
  /* 2.5 秒：只为了同一轮里并行几次工具调用不重复 list + 读标题。
     再长就容易读到「刚删掉、其实已经不在了」的那些。 */
  const LEDGER_TTL = 2500

  async function readLedger(options = {}) {
    // 同一批并行派发共用一份台账，10 秒内不重复 list + 读标题。
    const key = options && options.includeEmpty === true ? 'all' : 'live'
    const hit = ledgerCache.get(key)
    if (options && options.fresh !== true && hit !== undefined && Date.now() - hit.at < LEDGER_TTL) {
      return hit.value
    }
    const built = await buildLedger(options)
    ledgerCache.set(key, { at: Date.now(), value: built })
    return built
  }

  /** 取一条会话「最近说了什么」：从事件流里倒着找第一段带文字的。 */
  function lastLineOf(snapshot) {
    const events = (snapshot && snapshot.events) || []
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]
      if (!event || typeof event.type !== 'string') continue
      if (event.type !== 'user/message' && event.type !== 'assistant/message') continue
      const data = event.data || {}
      const blocks = Array.isArray(data.content) ? data.content : []
      const text = blocks
        .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (text !== '') return text.slice(0, 48)
    }
    return ''
  }

  /**
   * 给最近活动的几条补一句「最近在说什么」。
   * 只看标题很容易派错，模型为此还得额外跑一次检索；把这一句直接摆在清单上，
   * 一次就能判断归属。只补几条、每条最多等 400ms —— 清单是快路径的前置，不能被它拖住。
   */
  async function recentLines(rows, limit) {
    const out = new Map()
    const query = pick('sessionQuery')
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
      } catch {
        /* 单条读不到就算了，摘要只是锦上添花 */
      }
    }))
    return out
  }

  async function buildLedger(options = {}) {
    const registry = pick('workspaceRegistry')
    const controller = pick('sessionController')
    const query = pick('sessionQuery')
    if (registry === undefined || controller === undefined) {
      throw new Error('会话服务不可用（workspaceRegistry / sessionController 未挂载）')
    }

    let workspaces = []
    try {
      workspaces = registry.list() || []
    } catch (error) {
      throw new Error(`读取工作区失败：${error && error.message ? error.message : error}`)
    }

    let summaries = new Map()
    try {
      const listed = await controller.list({})
      for (const item of (listed && listed.items) || []) {
        if (item && typeof item.sessionId === 'string') summaries.set(item.sessionId, item)
      }
    } catch {
      // 台账主体仍然可用，只是少了运行状态。
    }

    const sessionIds = []
    for (const workspace of workspaces) {
      for (const sessionId of workspace.sessionIds || []) sessionIds.push(sessionId)
    }

    const titles = new Map()
    if (query !== undefined && typeof query.readTitleSnapshots === 'function' && sessionIds.length > 0) {
      try {
        const results = await query.readTitleSnapshots(sessionIds)
        for (const result of results || []) {
          if (result && result.status === 'fulfilled' && result.value && result.value.title) {
            const title = result.value.title.title
            if (typeof title === 'string' && title.trim() !== '') titles.set(result.sessionId, title.trim())
          }
        }
      } catch {
        // 标题拿不到就退化成空标题，不影响派发。
      }
    }

    const rows = []
    const archived = archivedIds()
    for (const workspace of workspaces) {
      for (const sessionId of workspace.sessionIds || []) {
        /* 已经删掉的：名单里还挂着名字，但它已经不在了，不能摆给模型看 */
        if (archived.has(String(sessionId))) continue
        const summary = summaries.get(sessionId)
        if (summary !== undefined) {
          // 子会话（subagent 派生）由父会话带着走，不进台账。
          if (summary.origin === 'subagent' || summary.parentSessionId) continue
          if (summary.blank === true && options.includeEmpty !== true) continue
        }
        rows.push({
          workspace: workspace.title,
          workspacePath: workspace.path,
          workspaceId: workspace.id,
          sessionId,
          title: titles.get(sessionId) || '',
          updatedAt: summary && Number.isFinite(summary.updatedAt) ? summary.updatedAt : 0,
          running: Boolean(summary && summary.running),
          blank: Boolean(summary && summary.blank),
          live: Boolean(summary && summary.agentAvailable),
          recent: '',
        })
      }
    }
    /* 最近在说什么：只给最近活动的八条，够判断归属了 */
    try {
      const recent = await recentLines(rows, 8)
      for (const row of rows) {
        const line = recent.get(row.sessionId)
        if (line !== undefined) row.recent = line
      }
    } catch {
      /* 拿不到就没有这一栏 */
    }
    return rows
  }

  /** 把触发词挂到对应会话上（触发词表里的 target 解析不到就跳过）。 */
  function attachTriggers(rows) {
    const aliases = loadAliases()
    if (aliases.length === 0) return rows
    for (const row of rows) row.triggers = []
    for (const alias of aliases) {
      let target
      try {
        target = resolveTarget(rows, alias.target)
      } catch {
        target = undefined
      }
      if (target === undefined) continue
      for (const trigger of alias.triggers) {
        if (target.triggers.indexOf(trigger) < 0) target.triggers.push(trigger)
      }
    }
    return rows
  }

  /** 把台账渲染成模型可读的紧凑文本。 */
  function renderLedger(rows) {
    if (rows.length === 0) return '这个 Harness 里还没有任何会话。'
    const groups = new Map()
    for (const row of rows) {
      const key = row.workspace
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(row)
    }
    const lines = [`全机会话台账（共 ${rows.length} 个，按侧边栏顺序）：`]
    for (const [workspace, items] of groups) {
      lines.push('')
      lines.push(`## ${workspace}  ${items[0].workspacePath}`)
      for (const row of items) {
        const flags = []
        if (row.running) flags.push('运行中')
        if (row.blank) flags.push('空会话')
        if (row.updatedAt > 0) flags.push(relativeTime(row.updatedAt))
        const triggers = Array.isArray(row.triggers) && row.triggers.length > 0
          ? `  ·  触发词：${row.triggers.join('、')}`
          : ''
        lines.push(
          `- ${row.title || '(无标题)'}  ·  ${flags.join(' · ') || '—'}  ·  id=${shortId(row.sessionId)}${triggers}`
            + (row.recent ? `  ·  最近：${row.recent}` : ''),
        )
      }
    }
    return lines.join('\n')
  }

  /** 触发词匹配：整句等于触发词，或整句里包含触发词。 */
  function matchTrigger(rows, text) {
    const needle = normalize(text)
    if (needle === '') return undefined
    const hits = []
    for (const row of rows) {
      for (const trigger of row.triggers || []) {
        const t = normalize(trigger)
        if (t === '') continue
        if (needle === t) return row
        if (needle.includes(t)) hits.push({ row, length: t.length })
      }
    }
    if (hits.length === 0) return undefined
    hits.sort((a, b) => b.length - a.length)
    // 只有最长的那个触发词唯一指向一个会话时才认，避免「话题」和「话题数」互相抢。
    const best = hits[0].length
    const top = hits.filter((hit) => hit.length === best)
    const distinct = new Set(top.map((hit) => hit.row.sessionId))
    return distinct.size === 1 ? top[0].row : undefined
  }

  /** 检索会话内容：这是「看一眼这个会话在干什么」的正路，比标题和触发词都准。 */
  async function searchSessions(query, limit = 8) {
    const sessionQuery = pick('sessionQuery')
    if (sessionQuery === undefined || typeof sessionQuery.searchSessions !== 'function') return []
    let page
    try {
      page = await sessionQuery.searchSessions({ query })
    } catch {
      return []
    }
    const items = (page && (page.items || page.hits)) || []
    const out = []
    for (const item of items) {
      if (out.length >= limit) break
      const hit = item && item.hit ? item.hit : item
      const sessionId = hit && (hit.sessionId || hit.session)
      if (typeof sessionId !== 'string') continue
      const snippet = String((hit && (hit.snippet || hit.text)) || '').replace(/\s+/g, ' ').trim().slice(0, 160)
      out.push({ sessionId, snippet })
    }
    return out
  }

  /** 把检索结果渲染成紧凑文本。 */
  function renderHits(rows, hits, query) {
    if (hits.length === 0) return `没有会话内容提到「${query}」。`
    const byId = new Map(rows.map((row) => [row.sessionId, row]))
    const lines = [`「${query}」出现在这些会话里：`]
    for (const hit of hits) {
      const row = byId.get(hit.sessionId)
      const name = row ? `${row.workspace}/${row.title || '(无标题)'}` : hit.sessionId
      lines.push(`- ${name}  ·  id=${shortId(hit.sessionId)}  ·  ${hit.snippet || '(无片段)'}`)
    }
    return lines.join('\n')
  }

  /** 按触发词、id 前缀、标题、或「工作区/标题」找唯一会话。 */
  function resolveTarget(rows, target, message) {
    const raw = String(target || '').trim()

    if (raw !== '' && raw !== 'auto' && raw !== '自动') {
      const exactId = rows.filter((row) => row.sessionId === raw)
      if (exactId.length === 1) return exactId[0]

      const prefix = raw.replace(/^session-/, '').toLowerCase()
      const byPrefix = rows.filter((row) => row.sessionId.replace(/^session-/, '').toLowerCase().startsWith(prefix))
      if (byPrefix.length === 1) return byPrefix[0]

      // 触发词优先：固定说法比标题可靠。
      const byTrigger = matchTrigger(rows, raw)
      if (byTrigger !== undefined) return byTrigger

      const [workspacePart, ...rest] = raw.split(/[/／]/)
      const titlePart = rest.length > 0 ? rest.join('/') : raw
      const needle = normalize(titlePart)
      const workspaceNeedle = rest.length > 0 ? normalize(workspacePart) : ''

      let candidates = rows.filter((row) => normalize(row.title) === needle)
      if (candidates.length === 0) {
        candidates = rows.filter((row) => normalize(row.title).includes(needle) && needle !== '')
      }
      if (workspaceNeedle !== '') {
        const scoped = candidates.filter((row) => normalize(row.workspace).includes(workspaceNeedle))
        if (scoped.length > 0) candidates = scoped
      }

      if (candidates.length === 1) return candidates[0]
      if (candidates.length > 1) {
        const list = candidates.map((row) => `${row.workspace}/${row.title}（id=${shortId(row.sessionId)}）`).join('、')
        throw new Error(`「${raw}」匹配到多个会话：${list}。请说得更具体，或直接用 id。`)
      }
    }

    // 只有原话里出现触发词时才兜底，不拿标题去猜。
    const fromMessage = matchTrigger(rows, message)
    if (fromMessage !== undefined) return fromMessage

    const triggers = []
    for (const row of rows) {
      for (const trigger of row.triggers || []) triggers.push(trigger)
    }
    const known = triggers.length > 0 ? `已知触发词：${triggers.join('、')}。` : ''
    throw new Error(
      `没有任何会话对得上「${raw || message}」。${known}`
      + '可以用「工作区/标题」指定；确实找不到时，用 new_session 在工作区里开一个。',
    )
  }

  /** 解析工作区：标题或路径片段，唯一命中才行。 */
  function resolveWorkspace(workspaces, target) {
    const needle = normalize(target || '')
    if (needle === '') throw new Error('缺少 workspace 参数：用工作区标题或路径片段。')
    const byTitle = workspaces.filter((workspace) => normalize(workspace.title) === needle)
    if (byTitle.length === 1) return byTitle[0]
    const loose = workspaces.filter(
      (workspace) => normalize(workspace.title).includes(needle) || normalize(workspace.path).includes(needle),
    )
    if (loose.length === 1) return loose[0]
    if (loose.length === 0) {
      throw new Error(`没有找到工作区「${target}」。现有工作区：${workspaces.map((w) => w.title).join('、')}`)
    }
    throw new Error(`工作区「${target}」匹配到多个：${loose.map((w) => w.title).join('、')}，请写全名。`)
  }

  /** 调度台自己所在的工作区：用会话的 cwd 去匹配工作区路径。 */
  function ownWorkspace(workspaces, exec) {
    let cwd = ''
    try {
      const workingDirectory = pick('workingDirectory')
      const session = exec && exec.agent && exec.agent.session
      if (workingDirectory !== undefined && typeof workingDirectory.get === 'function' && session !== undefined) {
        cwd = workingDirectory.get(session)
      } else if (session !== undefined && typeof session.cwd === 'string') {
        cwd = session.cwd
      }
    } catch {
      cwd = ''
    }
    const target = String(cwd || '').replace(/[\\/]+$/, '').toLowerCase()
    const hit = workspaces.find((workspace) => {
      const dir = String(workspace.path || '').replace(/[\\/]+$/, '').toLowerCase()
      return dir !== '' && target !== ''
        && (target === dir || target.startsWith(dir + '\\') || target.startsWith(dir + '/'))
    })
    if (hit !== undefined) return hit
    if (workspaces.length > 0) return workspaces[0]
    throw new Error('没有任何工作区，无法新建会话')
  }

  /** 没有指定工作区时的落点：优先最近有活动、且不是调度台自己的工作区。 */
  function pickFallbackWorkspace(workspaces, rows, exec) {
    let own
    try {
      own = ownWorkspace(workspaces, exec)
    } catch {
      own = undefined
    }
    const candidates = rows
      .filter((row) => own === undefined || row.workspacePath !== own.path)
      .sort((a, b) => b.updatedAt - a.updatedAt)
    for (const row of candidates) {
      const hit = workspaces.find((workspace) => workspace.path === row.workspacePath)
      if (hit !== undefined) return hit
    }
    if (own !== undefined) return own
    if (workspaces.length > 0) return workspaces[0]
    throw new Error('没有任何工作区，无法新建会话')
  }

  /** 「img-1, img-2」→ ['img-1','img-2'] */
  function splitIds(input) {
    if (typeof input !== 'string') return []
    return input.split(/[\s,，、]+/).filter((part) => part !== '')
  }

  /** 向目标会话投递一条消息，等价于在界面里按回车。 */
  async function deliver(sessionId, message, mode, signal, attachmentIds, token) {
    const controller = pick('sessionController')
    if (controller === undefined || typeof controller.prompt !== 'function') {
      throw new Error('sessionController.prompt 不可用，无法投递')
    }
    const text = String(message || '')
    if (text.trim() === '') throw new Error('message 不能为空')
    const requestId = globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const sent = await controller.prompt(
      {
        requestId,
        sessionId,
        mode: mode === 'steer' ? 'steer' : 'queue',
        content: [{ type: 'text', text }, ...resolveAttachments(attachmentIds, token)],
        clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
      signal,
    )
    for (const fn of deliverWatchers.slice()) {
      try {
        fn(sessionId, token)
      } catch {
        /* 旁听的错不算投递的错 */
      }
    }
    return sent
  }

  ctx.tools.register(defineTool({
    name: 'list_sessions',
    description: '列出这个 Harness 里所有工作区的会话（标题、最后活动、是否正在运行）。'
      + '派活之前先用它确认目标会话的准确名字；子会话（subagent 派生的）不在列表里。',
    parameters: {
      includeEmpty: {
        type: 'boolean',
        description: '是否包含还没说过话的空会话，默认 false。',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const token = tokenOf(exec)
      const rows = attachTriggers(await readLedger({ includeEmpty: args.includeEmpty === true }))
      return renderLedger(rows)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'search_sessions',
    description: '在所有会话的对话内容里检索关键词，返回命中的会话和原文片段。'
      + '当你不确定某个说法、代号、任务属于哪个会话时用它去「看一眼」，比按标题猜可靠。',
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: '关键词或短句，例如「1650」「话题」「缺少的条数」。',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const token = tokenOf(exec)
      const rows = await readLedger({ includeEmpty: true })
      const hits = await searchSessions(args.query)
      return renderHits(rows, hits, args.query)
    },
  }))


  /**
   * 用户在面板里敲的原话：从本条会话的第一条 user/message 里取【本次请求】那一段。
   * 派发时投的就是它——模型不需要、也不许改写或加「用户原话转达」这类包装。
   */
  async function readOwnRequest(exec) {
    const sessionId = exec && exec.agent && exec.agent.session ? exec.agent.session.id : undefined
    if (sessionId === undefined) return ''
    const query = pick('sessionQuery')
    if (query === undefined || typeof query.readSurface !== 'function') return ''
    try {
      const snapshot = await query.readSurface(sessionId)
      const events = (snapshot && snapshot.events) || []
      for (const event of events) {
        if (!event || event.type !== 'user/message') continue
        const data = event.data || {}
        const blocks = Array.isArray(data.content) ? data.content : []
        const text = blocks
          .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text)
          .join('\n')
        const mark = text.indexOf('【本次请求】')
        if (mark < 0) continue
        let body = text.slice(mark + '【本次请求】'.length)
        /* 到下一个「给模型看的段落」为止。现在组装时已经把请求放在最后
           （见 dispatch.js composePrompt），这一步是兜底：万一以后顺序又变了，
           也不能把内部段落当原话发出去。
           只认这几个固定的段名，不用正则扫所有【】—— 用户自己会写【需求】这类方括号，
           那是原话的一部分，不能截。 */
        for (const stop of ['【在册会话】', '【已经派出去的】', '【附件】', '【派发规矩】']) {
          const at = body.indexOf(stop)
          if (at >= 0) body = body.slice(0, at)
        }
        body = body.trim()
        if (body !== '') return body
      }
    } catch {
      /* 取不到就退回模型给的那句 */
    }
    return ''
  }
  /**
   * 让当前这一轮结束。排在微任务里执行，工具的返回值先落地，模型不会再多走一步去说「已派给…」。
   * 老版本没有 agent.cancel 就什么都不做，退化成原来的两步。
   */

  ctx.tools.register(defineTool({
    name: 'dispatch_to_session',
    description: '把一条消息投递给已经存在的会话，效果等同于用户切到那个会话里自己按回车：'
      + '对方会接着自己的上下文继续干活。用 session 指定目标（标题、id、或「工作区/标题」），不要自己代劳对方的活。',
    parameters: {
      session: {
        type: 'string',
        required: true,
        description: '目标会话：触发词（如「话题」「1650」）、标题、id 或其前缀、或「工作区/标题」。'
          + '拿不准就传 auto，由触发词表从 message 里判断。',
      },
      message: {
        type: 'string',
        description: '可选，只用来帮你判断目标（触发词/内容匹配）。真正投递的是用户在面板里敲的原话，插件自己取，不要复述，也不要加「用户原话转达」这类前缀。',
      },

      mode: {
        type: 'string',
        enum: ['queue', 'steer'],
        description: 'queue（默认）排到该会话下一轮；steer 插到它当前正在进行的回合里。',
      },
      attachments: {
        type: 'string',
        description: '要一起带过去的图片 id（来自【附件】清单，如 img-1；多张用逗号分隔）。没贴图就别填。',
      },
      preset: {
        type: 'string',
        description: '新会话的运行模式（预设 id）。省略就用默认的标准模式（standard）；'
          + '创造模式写 cordis。只在新会话上用，改不了已经存在的会话。',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const token = tokenOf(exec)
      const rows = attachTriggers(await readLedger({ includeEmpty: true }))
      let target
      try {
        target = resolveTarget(rows, args.session, args.message)
      } catch (error) {
        // 名字对不上就真去看一眼：用原话检索会话内容，命中最集中的那个就是它。
        const hits = await searchSessions(args.message || args.session)
        const counts = new Map()
        for (const hit of hits) counts.set(hit.sessionId, (counts.get(hit.sessionId) || 0) + 1)
        const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1])
        const best = ranked[0]
        const runnerUp = ranked[1]
        if (best === undefined || (runnerUp !== undefined && runnerUp[1] === best[1])) throw error
        const found = rows.find((row) => row.sessionId === best[0])
        if (found === undefined) throw error
        target = found
      }
      const self = exec && exec.agent && exec.agent.session ? exec.agent.session.id : undefined
      if (self !== undefined && target.sessionId === self) {
        throw new Error('目标就是当前这个调度台会话；派给自己没有意义，换一个会话或先看 list_sessions。')
      }
      const original = await readOwnRequest(exec)
      const outgoing = original !== '' ? original : String(args.message || '')
      // 用不会被调用方取消的 signal：调度台这一轮结束不该把已发出的那条撤回。
      await deliver(target.sessionId, outgoing, args.mode, new AbortController().signal, splitIds(args.attachments), token)
      return `已派给 ${target.workspace}/${target.title || '(无标题)'}`
    },
  }))

  /**
   * 一条消息里有多件事时的正路：一次把「第几件 → 派给谁」交上来，
   * 投递由插件按条做，既不靠模型复述，也不靠它连发多次工具调用。
   */
  ctx.tools.register(defineTool({
    name: 'dispatch_items',
    description: '用户一条消息里列了多件事（1、2、3…）时用这个：把每件事和它的目标会话一次性交上来，'
      + '插件按条逐字投递。不要用多次 dispatch_to_session 代替它，也不要整段投给一个会话。',
    parameters: {
      plan: {
        type: 'string',
        required: true,
        description: 'JSON 数组，每项形如 {"session": "JJ/1650", "item": 1}。item 是第几件事（从 1 开始），'
          + 'session 写法同 dispatch_to_session（触发词、标题、id 前缀或「工作区/标题」）。',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const token = tokenOf(exec)
      let plan
      try {
        plan = JSON.parse(String(args.plan || '[]'))
      } catch {
        throw new Error('plan 必须是 JSON 数组')
      }
      if (!Array.isArray(plan) || plan.length === 0) throw new Error('plan 是空的：每件事一行')
      const base = await readOwnRequest(exec)
      const items = splitItems(base)
      if (items.length === 0) throw new Error('这条消息里没找到编号条目，用 dispatch_to_session 就行')
      const rows = attachTriggers(await readLedger({ includeEmpty: true }))
      const self = exec && exec.agent && exec.agent.session ? exec.agent.session.id : undefined
      const done = new Set()
      const sent = []
      const failed = []
      for (const entry of plan) {
        const index = Number(entry && entry.item)
        if (!Number.isInteger(index) || index < 1 || items[index - 1] === undefined) {
          failed.push('第 ' + (Number.isInteger(index) ? index : '?') + ' 件：原文里找不到这一条')
          continue
        }
        if (done.has(index)) {
          failed.push('第 ' + index + ' 件：重复了')
          continue
        }
        done.add(index)
        let target
        try {
          target = resolveTarget(rows, String((entry && entry.session) || ''), items[index - 1])
        } catch (error) {
          failed.push('第 ' + index + ' 件：目标没找到（' + (error && error.message ? error.message : error) + '）')
          continue
        }
        if (self !== undefined && target.sessionId === self) {
          failed.push('第 ' + index + ' 件：目标就是当前调度会话，跳过')
          continue
        }
        try {
          await deliver(target.sessionId, items[index - 1], 'queue', new AbortController().signal, splitIds(entry && entry.attachments), token)
          sent.push(target.workspace + '/' + (target.title || '(无标题)'))
        } catch (error) {
          failed.push('第 ' + index + ' 件：投递失败（' + (error && error.message ? error.message : error) + '）')
        }
      }
      const missing = items.length - done.size
      const lines = []
      if (sent.length > 0) lines.push('已派给 ' + sent.join('、'))
      if (failed.length > 0) lines.push('没派成：' + failed.join('；'))
      if (missing > 0 && failed.length === 0) lines.push('（还有 ' + missing + ' 件没派：plan 里少了 item）')
      if (lines.length === 0) throw new Error('一件都没派出去，看看目标名字对不对')
      return lines.join('\n')
    },
  }))
  ctx.tools.register(defineTool({
    name: 'new_session',
    description: '在一个工作区里新建会话，可选把第一句话一起投进去。'
      + '用于开新活：新插件、新任务。会话标题会由它的第一句话自动生成。',
    parameters: {
      workspace: {
        type: 'string',
        description: '工作区标题或路径片段，如“插件”。省略则用调度台自己所在的工作区。',
      },
      message: {
        type: 'string',
        description: '新会话的第一句话。省略则建一个空会话。',
      },
      attachments: {
        type: 'string',
        description: '要一起带过去的图片 id（来自【附件】清单，如 img-1；多张用逗号分隔）。没贴图就别填。',
      },
      preset: {
        type: 'string',
        description: '新会话的运行模式（预设 id）。省略就用默认的标准模式（standard）；'
          + '创造模式写 cordis。只在新会话上用，改不了已经存在的会话。',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const token = tokenOf(exec)
      const registry = pick('workspaceRegistry')
      const controller = pick('sessionController')
      if (registry === undefined || controller === undefined) throw new Error('会话服务不可用')
      let workspaces = []
      try {
        workspaces = registry.list() || []
      } catch (error) {
        throw new Error(`读取工作区失败：${error && error.message ? error.message : error}`)
      }
      const workspace = (typeof args.workspace === 'string' && args.workspace.trim() !== '')
        ? resolveWorkspace(workspaces, args.workspace)
        : pickFallbackWorkspace(workspaces, await readLedger({ includeEmpty: true }), exec)
      const presetId = (function(){
        /* 面板上那两个下拉只对「新建出来的会话」有效（见 dispatch.js send 路由）。
           用户自己点的模式压过模型猜的：他在输入框里选的就是他的意思。 */
        const round = (typeof globalThis !== 'undefined' && globalThis.__dpRound) || null
        const picked = round && typeof round.preset === 'string' ? round.preset.trim() : ''
        if (picked !== '') return picked
        return typeof args.preset === 'string' ? args.preset.trim() : ''
      })()
      const created = await controller.create(presetId === ''
        ? { workspaceId: workspace.id }
        : { workspaceId: workspace.id, agentPreset: presetId })
      const sessionId = created && (created.sessionId || created.id)
      if (typeof sessionId !== 'string') throw new Error('创建会话失败：宿主没有返回 sessionId')
      /* 模型与思考强度：面板上选的，同样只落在这次新建出来的会话上。
         必须在第一轮开跑之前选，晚一步就只是改设置、不影响这一轮。 */
      try {
        const round = (typeof globalThis !== 'undefined' && globalThis.__dpRound) || null
        const wanted = round && round.model && typeof round.model === 'object' ? round.model : null
        if (wanted && typeof wanted.provider === 'string' && wanted.provider !== ''
          && typeof wanted.model === 'string' && wanted.model !== '') {
          const agents = pick('agents')
          const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
          const selector = agent && agent.model && typeof agent.model.select === 'function' ? agent.model : null
          if (selector !== null) {
            const choice = { provider: wanted.provider, model: wanted.model }
            if (typeof wanted.effort === 'string' && wanted.effort !== '') choice.reasoningEffort = wanted.effort
            await selector.select(choice)
          } else {
            console.warn('[workbench] 模型没选上：拿不到 agent.model')
          }
        }
      } catch (error) {
        console.warn('[workbench] 模型没选上：', error && error.message ? error.message : error)
      }
      /* 权限档位：同样只落在新会话上。拿不到 session 对象就跳过 ——
         宁可这条会话用默认档位，也不要因为设权限失败把整个新建给搞砸。 */
      try {
        const round = (typeof globalThis !== 'undefined' && globalThis.__dpRound) || null
        const wanted = round && typeof round.permission === 'string' ? round.permission.trim() : ''
        if (wanted !== '') {
          const permissions = pick('permissionPresets')
          const agents = pick('agents')
          const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
          const session = agent && agent.session
          if (permissions && typeof permissions.set === 'function' && session) {
            await permissions.set(session, wanted)
          } else {
            console.warn('[workbench] 权限档位没设上：拿不到 session 或 permissionPresets')
          }
        }
      } catch (error) {
        console.warn('[workbench] 权限档位没设上：', error && error.message ? error.message : error)
      }
      const original = await readOwnRequest(exec)
      const outgoing = original !== '' ? original : String(args.message || '')
      const said = outgoing.trim()
      if (said !== '') {
        await deliver(sessionId, outgoing, 'queue', new AbortController().signal, splitIds(args.attachments))
      }
      try {
        globalThis.__dpDispatch = { workspace: workspace.title, title: said.slice(0, 24), id: sessionId, at: Date.now() }
      } catch {
        /* 环境不允许就算了 */
      }
      return `已在「${workspace.title}」新建会话（id=${shortId(sessionId)}）`
        + (args.message ? '，并把第一句话投了进去。' : '。')
    },
  }))
}
