/**
 * 会话存档 —— Host 半。
 *
 * 只做四件事，不碰会话日志正文、不改任何会话：
 *   1. 存档：读一条会话的全部事件，结构化成「背景 / 结论 / 动过的文件 / 跑过的命令」，
 *      落盘成一条存档。不调模型，所以不花钱、也不用等。
 *   2. 列表：给面板列全部存档。
 *   3. 删除：丢掉一条存档。
 *   4. 接档：按存档新建一条会话，并把存档正文当作第一条消息发进去。
 *
 * 宿主 webServer 只收 GET，所以写操作走查询参数，并额外要求 `x-dsh-client: 1` 头，
 * 挡住浏览器预取和第三方页面误触发。
 */

import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

export const name = 'session-archive-host'
export const inject = ['webServer', 'sessionQuery', 'sessionController', 'workspaceRegistry', 'agentPresets']

const DATA_DIR = join(homedir(), '.dsh', 'session-archive')
const ARCHIVES_PATH = join(DATA_DIR, 'archives.json')
/** 接档血缘：新会话 id → 它接自哪条存档。存档时要靠它问用户"新建还是回原档"。 */
const LINKS_PATH = join(DATA_DIR, 'links.json')
/** 血缘只留最近这么多条，避免文件无限长。 */
const MAX_LINKS = 500

const ROUTE_LIST = '/session-archive/list'
const ROUTE_SAVE = '/session-archive/save'
const ROUTE_DELETE = '/session-archive/delete'
const ROUTE_RESUME = '/session-archive/resume'
const ROUTE_SEEN = '/session-archive/seen'
const ROUTE_STATUS = '/session-archive/status'
const ROUTE_UPDATE = '/session-archive/update'
const ROUTE_CREATE = '/session-archive/create'
const ROUTE_JOB = '/session-archive/job'
const ROUTE_TARGETS = '/session-archive/targets'
const ROUTE_ASSIGN = '/session-archive/assign'
const ROUTE_LINEAGE = '/session-archive/lineage'

/** 0.4 起 Workspace 不再带 path，主目录要问它的默认环境；旧版的 path 留作兜底。 */
function workspaceMainDirectory(registry, workspace) {
  try {
    const envs = registry && registry.environments
    if (workspace && typeof workspace.defaultEnvironmentId === 'string'
      && envs && typeof envs.mainDirectory === 'function') {
      return envs.mainDirectory(workspace.defaultEnvironmentId)
    }
  } catch {
    /* 退回旧字段 */
  }
  return String((workspace && workspace.path) || '')
}

/** 压缩模板与人格是会话级设置：存档时记下来，接档时写给新会话。 */
function normalizeCompactionSettings(value) {
  if (!value || typeof value !== 'object') return null
  const templateId = String(value.templateId ?? '').trim()
  const templateName = String(value.templateName ?? '').trim()
  const thresholdRatio = Number(value.thresholdRatio)
  const retainRatio = Number(value.retainRatio)
  const out = {}
  if (templateId !== '') out.templateId = templateId
  if (templateName !== '') out.templateName = templateName
  if (Number.isFinite(thresholdRatio) && thresholdRatio > 0 && thresholdRatio <= 1) out.thresholdRatio = thresholdRatio
  if (Number.isFinite(retainRatio) && retainRatio > 0 && retainRatio < 1) out.retainRatio = retainRatio
  return Object.keys(out).length > 0 ? out : null
}

function normalizePersonaSetting(value) {
  const raw = typeof value === 'string' ? { id: value } : value
  if (!raw || typeof raw !== 'object') return null
  const id = String(raw.id ?? '').trim()
  if (id === '') return null
  return { id, name: String(raw.name ?? '').trim() }
}

/** 后台整理任务。整理要读完整会话再跑两个子智能体，可能十几分钟，不能靠一条长连接等。 */
const jobs = new Map()
/** 哪条会话正在整理：同一会话重复点按钮，返回同一个任务，不重复投递。 */
const inflight = new Map()
const JOB_KEEP_MS = 6 * 60 * 60 * 1000

/** 客户端来过没有、注入了几个按钮：只用于诊断，不参与业务。 */
const runtime = { clientSeenAt: 0, clientRows: 0, clientNote: '', lastError: '', lastErrorAt: 0 }

/** 存档条数上限：超出后丢掉最旧的，避免这个文件无限长。 */
const MAX_ARCHIVES = 200
const MAX_USER_TURNS = 40
const MAX_ASSISTANT_TURNS = 20
const MAX_FILES = 60
const MAX_COMMANDS = 25
const MAX_USER_CHARS = 1200
const MAX_ASSISTANT_CHARS = 700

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

/** 读 POST 的 JSON body。宿主的 webServer 不在注册时分方法，由 handler 自己看 req.method。 */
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
          /* 已经断了 */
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
      } catch {
        reject(new Error('请求体不是 JSON'))
      }
    })
    req.on('error', (error) => reject(error))
  })
}

function query(req) {
  try {
    return new URL(req.url ?? '/', 'http://localhost').searchParams
  } catch {
    return new URLSearchParams()
  }
}

/** 原子写：先写临时文件再改名，避免半截 JSON。 */
async function writeAtomic(path, data) {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  try {
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

/** 写串行化：整表读 → 改 → 整表写回，不排队会互相覆盖。 */
let writeChain = Promise.resolve()
function withLock(fn) {
  const run = writeChain.then(fn, fn)
  writeChain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

/**
 * 一册谱里的手数必须是从 1 开始的连续整数：第 n 条存档 = 第 n 手。
 * 删除或退回之后重排一遍，后面那些子整体前移一手。
 */
function reindexSeq(all) {
  const groups = new Map()
  for (const item of all) {
    if (!item || typeof item.cat !== 'string' || item.cat === '') continue
    if (!groups.has(item.cat)) groups.set(item.cat, [])
    groups.get(item.cat).push(item)
  }
  for (const list of groups.values()) {
    list.sort(
      (a, b) =>
        (Number(a.seq) || 0) - (Number(b.seq) || 0) ||
        (Number(a.savedAt) || 0) - (Number(b.savedAt) || 0),
    )
    list.forEach((item, index) => {
      item.seq = index + 1
    })
  }
}

/* ────────────────────────── 接档血缘 ────────────────────────── */

async function readArchives() {
  try {
    const raw = await readFile(ARCHIVES_PATH, 'utf8')
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed
    if (parsed && Array.isArray(parsed.archives)) return parsed.archives
    return []
  } catch {
    return []
  }
}

/**
 * 读链接表。文件不存在或坏了都当空表——它只是"要不要多问一句"的依据，
 * 读不到就按"不是接档来的"处理，不会挡存档。
 */
async function readLinks() {
  try {
    const raw = await readFile(LINKS_PATH, 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    return {}
  } catch {
    return {}
  }
}

/** 记一条血缘：这条新会话接自哪条存档。 */
async function rememberLink(sessionId, archiveId) {
  if (sessionId === '' || archiveId === '') return
  await withLock(async () => {
    const links = await readLinks()
    links[sessionId] = { archiveId, at: Date.now() }
    // 只留最近的若干条：v1 的值都是 { at }，按时间倒序砍尾。
    const entries = Object.entries(links)
    if (entries.length > MAX_LINKS) {
      entries.sort((a, b) => (Number(b[1]?.at) || 0) - (Number(a[1]?.at) || 0))
      const kept = Object.fromEntries(entries.slice(0, MAX_LINKS))
      await writeAtomic(LINKS_PATH, kept)
      return
    }
    await writeAtomic(LINKS_PATH, links)
  })
}

/** 删一条血缘（原存档已不在、或已经用"回原档"消化掉之后）。 */
async function forgetLink(sessionId) {
  if (sessionId === '') return
  await withLock(async () => {
    const links = await readLinks()
    if (!(sessionId in links)) return
    delete links[sessionId]
    await writeAtomic(LINKS_PATH, links)
  })
}


/* ────────────────────────── 事件 → 结构化 ────────────────────────── */

function clip(text, max) {
  const s = String(text ?? '').replace(/\r\n/g, '\n').trim()
  if (s === '') return ''
  return s.length <= max ? s : `${s.slice(0, max)}\n…（此处省略 ${s.length - max} 字）`
}

function textOf(content) {
  const blocks = Array.isArray(content) ? content : []
  const parts = []
  for (const block of blocks) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

/**
 * 从一条事件里取出「谁说了什么」。
 *
 * 两种形态必须都认：
 *   assistant/message → data.message.role + data.message.content
 *   user/message      → data.role + data.content（没有 data.message）
 * 只认前者的话，用户原话会一条都读不到。
 */
function messageOf(data) {
  if (!data || typeof data !== 'object') return { role: '', text: '' }
  const inner =
    data.message && typeof data.message === 'object' && data.message !== null ? data.message : null
  const content = inner ? inner.content : data.content
  const role = String((inner ? inner.role : data.role) ?? '')
  return { role, text: textOf(content) }
}

/** DSH 会自动往会话里注入各种系统文本，它们不是用户说的话。 */
const REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/gi
/** 上下文压缩后塞回来的那份摘要块，也是注入的。 */
const COMPACTED_RE = /<compacted-summary>[\s\S]*?<\/compacted-summary>/gi

/**
 * 剥掉自动注入的内容，只留真人写的话。
 *
 * 除了 system-reminder，还有 compaction 塞回来的「This is an automatically generated
 * checkpoint…」+ <compacted-summary> 一大段英文——那是 DSH 的压缩产物，
 * 被当成用户原话写进交接书就完全跑偏了。
 */
function stripReminders(text) {
  const raw = String(text ?? '')
  if (/automatically generated checkpoint/i.test(raw)) return ''
  return raw
    .replace(REMINDER_RE, '')
    .replace(COMPACTED_RE, '')
    .trim()
}

/** 事件流里最大的 seq。用它做「新回复」的分界线，比数组下标可靠：
 *  DSH 压缩上下文时事件列表会重排，下标会漂。 */
function maxSeq(events) {
  let max = 0
  for (const event of events) {
    const seq = Number(event?.seq)
    if (Number.isFinite(seq) && seq > max) max = seq
  }
  return max
}

/**
 * 会话尾部：最后几条真人消息 + 最后一句助手回复。
 *
 * 为什么要它：交接书最容易出错的一行是「最近停在哪」——写手凭印象挑一个完整回合，
 * 把最后那个没答完的提问整段跳过。这里把尾部原文直接塞进投递，让它无凭印象可借。
 */
function tailAnchors(events, limit = 3) {
  const isInstruction = (event) => {
    if (String(event?.type ?? '') !== 'user/message') return false
    return stripReminders(messageOf(event.data).text).includes('项目交接整理')
  }
  const cleanUser = (event) => {
    if (String(event?.type ?? '') !== 'user/message') return ''
    const { role, text } = messageOf(event.data)
    if (role !== '' && role !== 'user') return ''
    // 只认真人敲的消息。DSH 会把自己的东西也记成 user/message：
    // runtime-context、time-context、skill-catalog、agent-instructions、subagent-settled、dsh-rewind…
    // 它们的 source.kind 都不是 user，一律跳过。
    const kind = String(event.data?.source?.kind ?? '')
    if (kind !== '' && kind !== 'user') return ''
    const clean = stripReminders(text).replace(/\s+/g, ' ')
    if (clean === '') return ''
    if (/^Time sampled|^Current runtime context/i.test(clean)) return ''
    // 点界面按钮时 DSH 会记一条空消息；占位符文案随版本/语言变，所以再兜一层「没有任何文字」。
    if (/^[（(]?\s*(empty message|空消息|无内容)\s*[)）]?$/i.test(clean)) return ''
    if (!/[\p{L}\p{N}]/u.test(clean)) return ''
    if (clean.includes('项目交接整理')) return ''
    return clean
  }

  // 整理任务本身也是 user/message，会把尾巴顶掉——从最后一次整理任务往前找。
  let end = events.length
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (isInstruction(events[index])) { end = index; break }
  }

  const users = []
  let newestIndex = -1
  for (let index = end - 1; index >= 0 && users.length < limit; index -= 1) {
    const clean = cleanUser(events[index])
    if (clean === '') continue
    if (newestIndex < 0) newestIndex = index
    users.push({ at: Number(events[index].time) || 0, text: clean.slice(0, 80) })
  }

  // 最后一条真人消息之后的那句助手回复。找不到就是没答完——这本身就是信号。
  let lastAssistant = ''
  for (let index = newestIndex + 1; newestIndex >= 0 && index < events.length; index += 1) {
    const event = events[index]
    if (isInstruction(event)) break
    const type = String(event?.type ?? '')
    if (type === 'user/message') {
      // 中间夹着的注入块不算「下一轮」；真人再开口才算。
      if (cleanUser(event) !== '') break
      continue
    }
    if (type !== 'assistant/message') continue
    const clean = stripReminders(messageOf(event.data).text).replace(/\s+/g, ' ')
    if (clean === '') continue
    lastAssistant = clean.slice(0, 80)
    break
  }

  return { users: users.reverse(), lastAssistant }
}

/**
 * 从会话日志原文里取尾部事件。
 *
 * 为什么不直接用 readSurface 的 events：那份是派生视图，会把较早的消息按压缩切成摘要，
 * 实测最后一句真人发言（2026-11-26 那条提问）在视图里已经没有，在磁盘原文里还在。
 * 尾部核对要的就是"原文"，所以直接读 `session.v4.jsonl.zstd` 的尾部几 MB。
 */
const TAIL_BYTES = 6 * 1024 * 1024
function tailEventsFromDisk(sessionId) {
  const root = join(homedir(), '.dsh', 'sessions')
  let dirs = []
  try {
    dirs = readdirSync(root)
  } catch {
    return []
  }
  for (const dir of dirs) {
    const path = join(root, dir, sessionId, 'session.v4.jsonl.zstd')
    try {
      statSync(path)
    } catch {
      continue
    }
    try {
      const size = statSync(path).size
      const start = Math.max(0, size - TAIL_BYTES)
      const buf = Buffer.alloc(size - start)
      const fd = openSync(path, 'r')
      readSync(fd, buf, 0, buf.length, start)
      closeSync(fd)

      const cuts = []
      for (let i = 0; i + 4 <= buf.length; i += 1) {
        if (buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd) cuts.push(i)
      }
      let text = ''
      for (let k = 0; k < cuts.length; k += 1) {
        const seg = buf.subarray(cuts[k], k + 1 < cuts.length ? cuts[k + 1] : buf.length)
        try {
          text += zstdDecompressSync(seg).toString('utf8')
        } catch {
          /* 半帧（截断在多帧交界），跳过 */
        }
      }
      const events = []
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue
        try {
          events.push(JSON.parse(line))
        } catch {
          /* 断行，跳过 */
        }
      }
      return events
    } catch {
      return []
    }
  }
  return []
}

/** 尾部核对统一走磁盘原文；读不到才退回传进来的事件。 */
function anchorsFor(sessionId, events) {
  const disk = tailEventsFromDisk(sessionId)
  return tailAnchors(disk.length > 0 ? disk : events)
}

function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw
  if (typeof raw !== 'string' || raw.trim() === '') return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

const FILE_KEYS = ['file_path', 'filePath', 'notebook_path', 'target_file', 'path']

function fileOf(args) {
  if (!args || typeof args !== 'object') return ''
  for (const key of FILE_KEYS) {
    const value = args[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

const WRITE_HINTS = ['write', 'edit', 'patch', 'replace', 'create', 'mkdir', 'move', 'remove', 'delete', 'apply']
const COMMAND_HINTS = ['shell', 'bash', 'terminal', 'exec', 'pwsh', 'powershell', 'command', 'run']

function looksLike(name, hints) {
  const lower = String(name ?? '').toLowerCase()
  return hints.some((hint) => lower.includes(hint))
}

function commandOf(args) {
  if (!args || typeof args !== 'object') return ''
  for (const key of ['command', 'cmd', 'script', 'line']) {
    const value = args[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

/**
 * 把事件流拆成「我说过什么 / 助手得出过什么 / 动过哪些文件 / 跑过哪些命令」。
 *
 * 事件 type 的名字在不同版本可能不一样，所以不硬编码：凡带 `data.message` 的按
 * role 归类，工具调用单独认。归类不出来的直接跳过，不猜。
 */
function digest(events) {
  const user = []
  const assistant = []
  const files = new Map()
  const commands = []
  const tools = new Set()

  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    const type = String(event.type ?? '')
    const data = event.data && typeof event.data === 'object' ? event.data : {}

    if (type === 'tool/call') {
      const toolName = String(data.name ?? data.toolName ?? '')
      if (toolName === '') continue
      tools.add(toolName)
      const args = parseArgs(data.arguments ?? data.args ?? data.input)
      if (looksLike(toolName, WRITE_HINTS)) {
        const path = fileOf(args)
        if (path !== '') files.set(path, (files.get(path) ?? 0) + 1)
        continue
      }
      if (looksLike(toolName, COMMAND_HINTS)) {
        const command = commandOf(args)
        if (command !== '') commands.push(command.split('\n')[0].trim())
      }
      continue
    }

    const { role: rawRole, text: rawText } = messageOf(data)
    const text = stripReminders(rawText)
    if (text === '') continue

    let role = rawRole
    if (role === '') {
      if (type.includes('user')) role = 'user'
      else if (type.includes('assistant')) role = 'assistant'
    }
    if (role === 'user') {
      // 工具结果回填的假 user 消息通常没有文字块，前面已经过滤掉了。
      user.push(text)
    } else if (role === 'assistant') {
      assistant.push(text)
    }
  }

  return {
    user: user.slice(-MAX_USER_TURNS),
    assistant: assistant.slice(-MAX_ASSISTANT_TURNS),
    files: [...files.entries()].slice(0, MAX_FILES),
    commands: [...new Set(commands)].slice(0, MAX_COMMANDS),
    tools: [...tools].sort(),
    counts: { user: user.length, assistant: assistant.length, calls: events.length },
  }
}

/** 把结构化结果写成一段可以直接发给新会话的正文。 */
/* ────────────────────── 大模型交接文档 ────────────────────── */

/** 喂给模型的流水上限：上下文再大，也没必要把整个会话原样塞进去。 */
const MATERIAL_MAX_CHARS = 120000
/** 前情提要（DSH 自己压的那份）最多取这么多。 */
const MATERIAL_SUMMARY_CHARS = 30000
const MATERIAL_USER_CHARS = 3000
const MATERIAL_ASSISTANT_CHARS = 2000
/** 等模型写完最多等这么久（绝对上限）；真正的失败判定靠下面两条：不跑了、或长时间没进展。 */
const MODEL_WAIT_MS = 20 * 60 * 1000
const MODEL_POLL_MS = 700
/** 还在跑、但这么久没有任何新事件，就当它卡住了。 */
const MODEL_STALL_MS = 12 * 60 * 1000
/** 交接书落在盘上的位置：子智能体直接写文件，插件读文件——不经主会话转述。 */
const HANDOFF_DIR = join(DATA_DIR, 'handoff')
/** 少于这么多字的多半只写了一半，不认。 */
const HANDOFF_MIN_CHARS = 500

/**
 * 从技能的「输出模板」里取九节标题，原样给写手看。
 *
 * 为什么不把标题写死在插件里：技能是唯一权威，写死就会两边漂移。
 * 但只在投递里说一句「按技能写」不够——实测两次写手自造了一套八节，
 * 体检按名核对判缺节，接手的人也就找不到「需求与演变」。
 */
function templateHeadings(skillText) {
  const block = String(skillText ?? '').match(/##\s*输出模板[\s\S]*?```(?:markdown)?\n([\s\S]*?)```/)
  if (!block) return []
  return block[1]
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^##\s+\S/.test(line))
}

/**
 * 覆盖前把上一版留一份到 handoff/.history/，每会话只留最近 5 份。
 *
 * 重存等于「更新」，但新版未必比旧版好——同一条会话今天已经出过两次
 * 「新版缺节、旧版九节齐全」，而文件一覆盖就再也找不回来。
 */
async function keepHistory(filePath, sessionId) {
  let prev = ''
  try {
    prev = await readFile(filePath, 'utf8')
  } catch {
    return
  }
  if (prev.trim() === '') return
  const dir = join(HANDOFF_DIR, '.history')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, `${sessionId}-${stampNow()}.md`), prev, 'utf8')
  try {
    const mine = (await readdir(dir)).filter((name) => name.startsWith(sessionId)).sort()
    for (const name of mine.slice(0, Math.max(0, mine.length - 5))) {
      await rm(join(dir, name), { force: true })
    }
  } catch {
    /* 清理失败不影响本次存档 */
  }
}

/** 备份文件名里的时间戳：20261208-102733。 */
function stampNow() {
  const now = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return (
    `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}` +
    `-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
  )
}

/**
 * 一条会话的正文已经不挂在任何存档上了（回原档把它吃掉了）：
 * 把它的 md 挪进 .history/，原位置不留。
 *
 * 直接删掉就没退路了；原样留着会变成一份没人认领的过期正文——
 * 有人按「md 文件就是存档正文」去读，读到的就是旧版。
 */
async function retireHandoff(sessionId) {
  if (sessionId === '') return
  const filePath = join(HANDOFF_DIR, `${sessionId}.md`)
  let prev = ''
  try {
    prev = await readFile(filePath, 'utf8')
  } catch {
    return
  }
  try {
    if (prev.trim() === '') {
      await rm(filePath, { force: true })
      return
    }
    const dir = join(HANDOFF_DIR, '.history')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, `${sessionId}-retired-${stampNow()}.md`), prev, 'utf8')
    await rm(filePath, { force: true })
    // 和 keepHistory 一样每会话只留最近 5 份，别让备份区无限长。
    const mine = (await readdir(dir)).filter((name) => name.startsWith(`${sessionId}-`)).sort()
    for (const name of mine.slice(0, Math.max(0, mine.length - 5))) {
      await rm(join(dir, name), { force: true })
    }
  } catch {
    /* 挪不动不影响存档本身，记录已经写好了 */
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 带错误码的失败：前端据此说人话，别都给一句「存档失败」。 */
function fail(code, detail) {
  const error = new Error(detail)
  error.code = code
  return error
}

/**
 * 把事件流排成给模型看的流水：谁说了什么、做过什么。
 *
 * 工具只留「做了什么」（文件路径 / 命令行），不留输出——输出占了体积的绝大部分，
 * 而交接文档要的是「做了哪些事」，不是命令的原始回显。
 */
function buildMaterial(events, meta) {
  const lines = []
  lines.push(`原会话：${meta.title}`)
  if (meta.cwd !== '') lines.push(`工作目录：${meta.cwd}`)
  lines.push('')

  let used = 0
  const push = (text) => {
    if (text === '') return
    if (used + text.length > MATERIAL_MAX_CHARS) return
    lines.push(text)
    used += text.length
  }

  // 大会话能到上亿字符，逐条塞根本装不下。DSH 自己压过：取最近一次 compaction/summary
  // 当「前情提要」，只补它之后的流水 —— 历史精华和最新进展都不丢。
  let startIndex = 0
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (!event || String(event.type ?? '') !== 'compaction/summary') continue
    const summary = textOf(event.data?.summary)
    if (summary !== '') {
      push('【DSH 早前自动压缩出的前情提要】')
      push(clip(summary, MATERIAL_SUMMARY_CHARS))
      push('')
      push('【前情提要之后的流水】')
      push('')
      startIndex = i + 1
    }
    break
  }

  for (const event of events.slice(startIndex)) {
    if (!event || typeof event !== 'object') continue
    const type = String(event.type ?? '')
    const data = event.data && typeof event.data === 'object' ? event.data : {}

    if (type === 'tool/call') {
      const toolName = String(data.name ?? data.toolName ?? '')
      if (toolName === '') continue
      const args = parseArgs(data.arguments ?? data.args ?? data.input)
      const path = fileOf(args)
      const command = commandOf(args)
      if (path !== '') push(`[工具] ${toolName} → ${clip(path, 300)}`)
      else if (command !== '') push(`[工具] ${toolName} → ${clip(command, 300)}`)
      else push(`[工具] ${toolName}`)
      continue
    }

    const { role: rawRole, text: rawText } = messageOf(data)
    const text = stripReminders(rawText)
    if (text === '') continue
    let role = rawRole
    if (role === '') {
      if (type.includes('user')) role = 'user'
      else if (type.includes('assistant')) role = 'assistant'
    }
    if (role === 'user') push(`[我] ${clip(text, MATERIAL_USER_CHARS)}`)
    else if (role === 'assistant') push(`[助手] ${clip(text, MATERIAL_ASSISTANT_CHARS)}`)
  }

  return lines.join('\n')
}

/** 全局技能：交接文档怎么写，由它说了算，不写死在这里，也没有内置兜底。 */
const SKILL_PATH = join(homedir(), '.dsh', 'skills', 'project-handoff', 'SKILL.md')

/** 读技能正文，去掉 frontmatter。读不到就返回空，调用方据此直接失败——没有内置指令可退。 */
async function readSkill() {
  try {
    const raw = await readFile(SKILL_PATH, 'utf8')
    return raw.replace(/^---[\s\S]*?\n---\s*\n/, '').trim()
  } catch {
    return ''
  }
}

/**
 * 会话起始时间（毫秒）。DSH 的 projcache 里记着 identity.createdAt。
 * 只读，取不到就返回 0——没有时间锚也能写，只是会少一个参照。
 */
async function sessionStartAt(sessionId) {
  try {
    const file = join(homedir(), '.dsh', 'storages', 'session_projcache', 'sessions', `${sessionId}.json`)
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    const at = Number(parsed?.record?.identity?.createdAt)
    return Number.isFinite(at) && at > 0 ? at : 0
  } catch {
    return 0
  }
}

const pad2 = (n) => String(n).padStart(2, '0')

function stampTime(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** 模型有时把整篇文档包进代码块，剥掉。 */
function stripFence(text) {
  const value = String(text ?? '').trim()
  const match = value.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/)
  return match ? match[1].trim() : value
}

/**
 * 拿到的是「主会话转述子智能体结果」的整段文字，
 * 前面可能带一句客套。从第一个标题行开始截，去掉那些。
 */
function cleanHandoff(text) {
  const value = stripFence(text)
  const start = value.search(/^#{1,2}\s/m)
  return start > 0 ? value.slice(start).trim() : value
}

/**
 * 交接书的九个必备块。用关键词认，不要求标题一字不差——
 * 技能里的模板会被模型改写成「## 2. 现在在哪儿」这类形式。
 */
const HANDOFF_SECTIONS = [
  ['项目快照', /项目快照|项目是什么|在做什么/],
  ['现在在哪儿', /现在在哪儿|现在到哪|当前状态|整体状态/],
  ['需求与演变', /需求与演变|需求变更|需求变化|最初需求/],
  ['已定的决策', /已定的决策|决策与理由|已定决策|决定：/],
  ['走过的路', /走过的路|做过的事|时间线|走过的|试过/],
  ['关键文件', /关键文件|文件与位置|关键路径/],
  ['边界与禁忌', /边界|禁忌|坑/],
  ['下一步', /下一步|接下来/],
  ['未确认', /未确认|待确认|未定/],
]

/**
 * 存盘前给交接书做一次体检。
 *
 * 这里只记录、不拦截：真正写坏了（没内容、只写一半）在前面已经失败了，
 * 能走到这一步的至少是一篇完整文档。检查结果跟着存档走，界面上能看见，
 * 用户自己判断要不要重存。
 */
function inspectBrief(text) {
  const body = String(text ?? '')
  const chars = body.trim().length
  const missing = []
  for (const [label, pattern] of HANDOFF_SECTIONS) {
    if (!pattern.test(body)) missing.push(label)
  }

  const warnings = []
  if (missing.length > 0) warnings.push(`缺 ${missing.length} 节：${missing.join('、')}`)
  // 一级标题漏了，列表里就没名字可用（只能退到会话标题），也说明它没照着骨架写。
  if (!/^\s*#\s+\S/m.test(body)) {
    warnings.push('正文缺一级标题（开头应是「# 项目名 交接书」）')
  }
  if (chars < 800) warnings.push(`只有 ${chars} 字，偏短`)
  if (chars > 40000) warnings.push(`有 ${chars} 字，过长`)
  // 转述残留：主会话爱加一句开场白，或者把审查意见一起贴进来。
  if (/^以下是/m.test(body) || /审查意见|修订说明|希望这份文档/.test(body)) {
    warnings.push('疑似混进了转述或审查的残留')
  }
  const placeholder = (body.match(/未提及/g) ?? []).length
  if (placeholder > 8) warnings.push(`「未提及」出现 ${placeholder} 次，信息可能不足`)
  // 自我指涉：标题行本身带「交接书」，先剔掉再看正文有没有把写作规范当内容写。
  // 「见第九节」这类章节引用不算，只认「按九节 / 九节齐 / 九节标题」这种写法要求。
  const noTitle = body.replace(/^\s*#\s.*$/m, '')
  if (/按九节|九节(齐|标题|格式|模板|写法)|本技能|交接书的?(格式|模板|标题|写法|要求)/.test(noTitle)) {
    warnings.push('疑似把交接书的写作规范写进了正文')
  }
  // 会话 id 少了 session- 前缀，接手的人按这个 id 去 sessions 目录里找不到会话。
  if (/原会话[:：]\s*(?!session-)/.test(body)) {
    warnings.push('副标题里的会话 id 少了 session- 前缀')
  }
  // 时间锚：整篇找不到年月，接手的人判断不了这些事是哪天发生的。
  if (!/20\d{2}\s*[-/年]\s*\d{1,2}/.test(body)) {
    warnings.push('没有时间锚（通篇找不到日期）')
  }
  // 脚手架混进「关键文件」：交接书技能、整理工具不是这个项目的文件。
  // 只认「交接书技能自己」的路径，别把项目里合法导出的其他 SKILL.md（如 dsh-doc）打成误报。
  const fileSection = (body.match(/##[^\n]*关键文件[\s\S]*?(?=\n##\s|$)/) ?? [''])[0]
  if (/project-handoff|\.dsh[\\/]skills[\\/]/.test(fileSection)) {
    warnings.push('「关键文件」里出现了交接书技能本身，这不是项目文件')
  }
  // 把交接书自己（存档产物目录）列进关键文件，是另一种自我指涉。
  if (/\.dsh[\\/]session-archive[\\/]handoff[\\/]/.test(fileSection)) {
    warnings.push('「关键文件」里列了这份交接书自己')
  }

  return {
    ok: warnings.length === 0,
    sections: HANDOFF_SECTIONS.length - missing.length,
    missing,
    chars,
    warnings,
  }
}

/**
 * 从交接书正文里取标题：第一行通常是「# 某某 交接书」，取「某某」。
 * 取不到就用原来的会话标题兜底。
 */
/**
 * 把「可能是字符串、也可能是对象」的字段变成干净的字符串。
 *
 * DSH 给过来的会话标题不是每次都一样：有时是 string，有时是带语言或元信息的对象。
 * 直接 String() 会得到「[object Object]」，这个串一旦进存档就再也洗不掉。
 */
function plainText(value, depth = 0) {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (depth > 2 || value === null || typeof value !== 'object') return ''
  // 常见形状：{ zh, en } / { text } / { value } / { title } / { label }
  for (const key of ['zh', 'text', 'value', 'title', 'label', 'name', 'en']) {
    const hit = plainText(value[key], depth + 1)
    if (hit !== '') return hit
  }
  return ''
}

/**
 * DSH 拿第一条消息的开头当会话标题，所以接档时首行写什么，新会话就叫什么。
 * 填了标题就顶掉首行；没填就沿用正文首行，只把 markdown 的「#」摘掉。
 */
function applyLeadingTitle(text, title) {
  const s = String(text ?? '')
  const wanted = String(title ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^#{1,6}[ \t]*/, '')
    .trim()
  const m = /^[ \t]{0,3}#{1,6}[ \t]+([^\n]*)/.exec(s)
  const rest = m === null ? s : s.slice(m[0].length)
  if (wanted !== '') return m === null ? `${wanted}\n${s}` : `${wanted}${rest}`
  return m === null ? s : m[1] + rest
}

/**
 * DSH 拿第一条消息的开头当会话标题，而交接书的副标题行（> 原会话：session-…）
 * 紧贴在标题下面，会被一起压进标题 —— 于是标题成了「某某 > 原会话：session-xxx」。
 * 接档投递时把这一行挪到消息末尾：信息一个字没少，标题只留棋盘上那个名字。
 */
function demoteCaption(text) {
  const s = String(text ?? '')
  const lines = s.split('\n')
  const index = lines.findIndex((row) => /^[ \t]*>[ \t]*原会话[:：]/.test(row))
  if (index === -1) return s
  const [caption] = lines.splice(index, 1)
  const body = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  if (body === '') return caption.trim()
  return `${body}\n\n---\n\n${caption.trim()}`
}

function titleFromBrief(brief, fallback) {
  // 兜底也要干净：会话标题有时是对象，String() 出来是「[object Object]」，
  // 这种串当标题挂在列表上比没有更糟。
  const safe = (value) => {
    const s = String(value ?? '').trim()
    return s === '' || s === '[object Object]' ? '' : s
  }
  const line = String(brief ?? '')
    .split('\n')
    .find((row) => row.trim().startsWith('# '))
  if (line === undefined) return safe(fallback)
  const raw = line.replace(/^#\s*/, '').trim()
  const cleaned = raw
    .replace(/交接书\s*$/, '')
    .replace(/[：:—\-–\s]+$/, '')
    .trim()
  return cleaned === '' ? safe(fallback) : cleaned
}

/**
 * 从会话快照里取出 cwd 和预设。
 *
 * readSurface 的 header 常常是空的，真正的元信息在事件流第一条 `session` 事件上
 * （cwd / agentPreset 都在顶层，不在 data 里）。
 */
function metaOf(events, header) {
  let cwd = String(header?.cwd ?? header?.meta?.cwd ?? '').trim()
  let preset = cellText(header?.agentPreset)

  for (const event of events) {
    if (!event || String(event.type ?? '') !== 'session') continue
    if (cwd === '') cwd = String(event.cwd ?? event.data?.cwd ?? '').trim()
    if (preset === '') preset = cellText(event.agentPreset ?? event.data?.agentPreset)
    break
  }

  return { cwd, preset }
}

/**
 * DSH 把会话状态存成 { ver, seq, val } 的格子，读出来可能是格子也可能是裸值。
 * 统一取字符串，省得各处都判一次。
 */
function cellText(value) {
  if (value && typeof value === 'object' && 'val' in value) return String(value.val ?? '').trim()
  return String(value ?? '').trim()
}

/**
 * 会话用的预设散落在好几个地方：readSurface 的 rows、header、会话列表行、标题快照。
 * 逐处找第一个非空的——位置随版本变，写死一处迟早读成空。
 */
function pickPreset(...holders) {
  for (const holder of holders) {
    if (!holder || typeof holder !== 'object') continue
    for (const key of ['agentPreset', 'preset']) {
      const value = cellText(holder[key])
      if (value !== '') return value
    }
  }
  return ''
}

/** 同理，workingDirectory 也常在 rows 里，cwd 兜底用。 */
function pickCwd(...holders) {
  for (const holder of holders) {
    if (!holder || typeof holder !== 'object') continue
    const value = cellText(holder.cwd ?? holder.workingDirectory ?? holder.path)
    if (value !== '') return value
  }
  return ''
}

/**
 * 最后一招：直接读会话缓存文件里的状态格子。
 * 走 API 读不到预设时（不同版本的 readSurface 返回结构不一样），这是唯一可靠的来源。
 * 只读、失败就当没有——不能因为读不到预设把存档挡下来。
 */
async function presetFromCache(sessionId) {
  if (sessionId === '') return ''
  const path = join(homedir(), '.dsh', 'storages', 'session_projcache', 'sessions', `${sessionId}.json`)
  try {
    const raw = await readFile(path, 'utf8')
    const parsed = JSON.parse(raw)
    const rows = parsed?.record?.rows ?? parsed?.rows ?? null
    if (!rows || typeof rows !== 'object') return ''
    return pickPreset(rows)
  } catch {
    return ''
  }
}

function savedAtText(ms) {
  const d = new Date(ms)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/* ────────────────────────── 路由 ────────────────────────── */

export function apply(ctx, config) {
  const options = { useModel: config?.useModel !== false, autoArchive: config?.autoArchive !== false }

  const svc = (key) => {
    try {
      return typeof ctx.get === 'function' ? ctx.get(key) : undefined
    } catch {
      return undefined
    }
  }

  /**
   * 从 readTitleSnapshots 里取出会话的标题、cwd 和预设。
   *
   * 它返回的是 PromiseSettledResult 数组，真数据在 value 上：`{ header, title }`。
   * header 就是源会话头，cwd 和 agentPreset 都在里面——之前直接读 first.title，
   * 读到的永远是 undefined。
   */
  async function sourceInfo(sessionId) {
    const sessionQuery = svc('sessionQuery')
    if (!sessionQuery || typeof sessionQuery.readTitleSnapshots !== 'function') return null
    try {
      const snaps = await sessionQuery.readTitleSnapshots([sessionId])
      const entry = Array.isArray(snaps) ? snaps[0] : undefined
      if (!entry || typeof entry !== 'object') return null
      if (entry.status === 'rejected') return null
      const value = entry.status === 'fulfilled' ? entry.value : entry
      if (!value || typeof value !== 'object') return null
        // 0.4 的 readTitleSnapshots 把会话头放在 value.session；旧版的 header/sourceHeader 留作兜底。
        const header = value.header ?? value.sourceHeader ?? value.session ?? {}
      return {
        // 标题有时不是字符串而是一个对象（多语言/带元信息的形状），
        // 直接 String() 会得到「[object Object]」并一路写进存档。
        title: plainText(value.title ?? value.displayTitle ?? header.title),
        cwd: plainText(header.cwd),
        preset: plainText(header.agentPreset ?? header.preset),
      }
    } catch {
      return null
    }
  }

  /** 会话标题：优先问 sessionQuery，问不到就退回 sessionId。 */
  async function titleOf(sessionId) {
    const info = await sourceInfo(sessionId)
    return info !== null && info.title !== '' ? info.title : sessionId
  }

  /** 取 seq 大于 sinceSeq 的全部助手文字。 */
  async function readAssistantSince(sessionId, sinceSeq) {
    const sessionQuery = svc('sessionQuery')
    if (!sessionQuery || typeof sessionQuery.readSurface !== 'function') return ''
    let snapshot
    try {
      snapshot = await sessionQuery.readSurface(sessionId)
    } catch {
      return ''
    }
    const events = snapshot && Array.isArray(snapshot.events) ? snapshot.events : []
    const parts = []
    for (const event of events) {
      if (!event || String(event.type ?? '') !== 'assistant/message') continue
      const seq = Number(event.seq)
      if (Number.isFinite(seq) && seq <= sinceSeq) continue
      const message = event.data && event.data.message
      if (!message) continue
      const joined = textOf(message.content)
      if (joined !== '') parts.push(joined)
    }
    return parts.join('\n\n').trim()
  }

  /**
   * 等交接书出现。
   *
   * 判据只有一条：文件里出现了合格的正文，或者会话自己把全文贴回来了。
   * 期间盯三件事——投递有没有被接住、模型还在不在跑、事件序号有没有在动。
   * 不设「等到某个时刻再说」，任何一条断了就立刻失败，让用户马上看到原因。
   */
  async function waitForHandoff(sessionId, sinceSeq, filePath) {
    const controller = svc('sessionController')
    const sessionQuery = svc('sessionQuery')
    const startedAt = Date.now()
    let sawRunning = false
    let idleProbes = 0
    let lastSeq = sinceSeq
    let lastProgressAt = Date.now()

    const readFileBrief = async () => {
      try {
        const raw = await readFile(filePath, 'utf8')
        const text = stripFence(String(raw).trim())
        return text.length >= HANDOFF_MIN_CHARS ? text : ''
      } catch {
        return ''
      }
    }

    while (true) {
      // 文件先看：写完了就立刻收工，不等会话收尾。
      const ready = await readFileBrief()
      if (ready !== '') return { text: ready, source: 'file' }

      const elapsed = Date.now() - startedAt
      if (elapsed > MODEL_WAIT_MS) {
        throw fail('timeout', `等了 ${Math.round(MODEL_WAIT_MS / 60000)} 分钟还没写完`)
      }
      if (elapsed > MODEL_STALL_MS && Date.now() - lastProgressAt > MODEL_STALL_MS) {
        throw fail('stalled', `会话还在跑，但 ${Math.round(MODEL_STALL_MS / 60000)} 分钟没有任何新动静`)
      }

      await sleep(MODEL_POLL_MS)

      let running = false
      try {
        const page = await controller.list({})
        const row = ((page && page.items) || []).find((item) => item && item.sessionId === sessionId)
        running = !!(row && row.running)
      } catch {
        running = false
      }

      // 事件序号在动 = 它还在干活，把「卡住」的计时重置。
      try {
        const snap = await sessionQuery.readSurface(sessionId)
        const seq = snap && Array.isArray(snap.events) ? maxSeq(snap.events) : lastSeq
        if (seq > lastSeq) {
          lastSeq = seq
          lastProgressAt = Date.now()
        }
      } catch {
        /* 读不到就不重置 */
      }

      if (running) {
        sawRunning = true
        idleProbes = 0
        continue
      }

      // 不跑了：先确认文件（可能刚落盘），再看它有没有把正文贴回来。
      const afterStop = await readFileBrief()
      if (afterStop !== '') return { text: afterStop, source: 'file' }

      const fresh = cleanHandoff(await readAssistantSince(sessionId, sinceSeq))
      if (fresh.length >= HANDOFF_MIN_CHARS) return { text: fresh, source: 'chat' }

      if (sawRunning) {
        throw fail('no-result', '这一轮跑完了，但既没有写出文件，也没有交回交接书正文')
      }
      idleProbes += 1
      if (idleProbes > 20) {
        throw fail('not-delivered', '指令投出去之后会话没有开跑——这条会话可能收不了投递')
      }
    }
  }

  /**
   * 就在这条会话里，让它把这段对话写成交接书。
   *
   * 不新建会话：往当前会话投一条指令，由 fork 出来的子智能体继承完整上下文来写。
   * 关键改动：**让它把结果写成文件**，插件读文件——不再经主会话转述，
   * 转述会压缩、加话术、只贴摘要，是交接书掉质量最狠的一环。
   */
  async function handoffInSession(sessionId, events, meta) {
    const controller = svc('sessionController')
    const sessionQuery = svc('sessionQuery')
    if (!controller || typeof controller.prompt !== 'function') {
      throw fail('service-unavailable', '会话控制服务不可用')
    }

    if (events.length === 0) throw fail('empty-session', '这条会话没有可整理的流水')

    // 交接书怎么写完全由 ~/.dsh/skills/project-handoff 决定，会话自己能加载，不必塞进投递。
    // 没装技能就不做——低质量的交接书比没有更糟，不用内置规范兜底。
    const skillText = await readSkill()
    if (skillText === '') {
      throw fail('skill-missing', '这台机器没装 project-handoff 技能，交接书不生成')
    }

    // 每次先清掉上一次的产物，免得读到旧文件当成本次结果。
    const filePath = join(HANDOFF_DIR, `${sessionId}.md`)
    try {
      await mkdir(HANDOFF_DIR, { recursive: true })
      // 覆盖前把上一版留一份：重存等于「更新」，但新版未必比旧版好，
      // 而文件一覆盖就再也找不回来（今天已经丢过两次更好的旧版）。
      await keepHistory(filePath, sessionId)
      await rm(filePath, { force: true })
    } catch {
      /* 删不掉也继续，后面按内容长度判断 */
    }

    // 记下投递前的最大 seq，之后只取比它新的助手消息。
    let sinceSeq = maxSeq(events)
    try {
      const snap = await sessionQuery.readSurface(sessionId)
      if (snap && Array.isArray(snap.events)) sinceSeq = maxSeq(snap.events)
    } catch {
      /* 用传进来的算 */
    }

    const task = [
      '请用 subagent_fork 来做——fork 模式的子智能体会**继承本次会话的完整上下文**，',
      '这正是整理交接书需要的。让它调用 project-handoff 技能，按该技能的流程写。',
      '',
      '注意：普通的 subagent 是独立上下文，看不到本次会话的内容，不能用它；',
      '如果 fork 不可用，就由你自己直接按技能写。',
    ].join('\n')

    // 给写手一个绝对时间锚：没有它，交接书里只剩「15:06」这种钟点，接手的人不知道是哪天。
    const startAt = await sessionStartAt(sessionId)
    const timeAnchor = startAt > 0
      ? `（时间锚：本次会话起于 ${stampTime(startAt)}，整理于 ${stampTime(Date.now())}。写「走过的路」「现在在哪儿」时按这个换算；看不到确切日期的地方写「日期未提及」，不要编。）`
      : ''

    // 会话尾部原文：不止给时间锚，还要给「最后到底说到哪」——这一行错了，接手的人会漏活。
    const tail = anchorsFor(sessionId, events)
    const tailLines = []
    if (tail.users.length > 0) {
      tailLines.push(
        '会话尾部核对。下面三行是会话真正的收尾原文。**传给 fork 子智能体时逐字照抄，不许摘要、不许按你的判断删减任何一行**——',
        '实测过：中间层漏掉最后一行，交接书就会把「最近停在哪」写成更早的一轮，那个没答完的问题从此消失。',
      )
      tailLines.push('')
      tailLines.push('```')
      for (const item of tail.users) {
        tailLines.push(`- ${item.at > 0 ? stampTime(item.at) + ' ' : ''}用户：「${item.text}」`)
      }
      if (tail.lastAssistant !== '') {
        tailLines.push(`- 最后一条助手回复开头：「${tail.lastAssistant}」`)
      }
      tailLines.push('```')
      tailLines.push('')
      tailLines.push('交接书里，「最近停在哪」和「最后一次动作」必须落在这个区间的最后一行上；如果最后一条是没答完的提问，照实写「未回答」，并且它要出现在「八、下一步」里。这一段本身不要抄进正文。')
    }

    // 骨架与副标题：写手自造分节、漏 session- 前缀，两样都在两条不同会话上出过。
    // 这两处讲道理没用，直接把该照抄的东西原样摆出来。
    const skeletonLines = []
    const headings = templateHeadings(skillText)
    if (headings.length > 0) {
      skeletonLines.push('交接书的骨架（以下标题逐字照抄，顺序不变、不合并不改名；不要换成你自己那套分节）：')
      skeletonLines.push('```markdown')
      skeletonLines.push('# <项目名> 交接书')
      skeletonLines.push(...headings)
      skeletonLines.push('```')
      skeletonLines.push('第一行那个一级标题别丢——缺了它，列表里就没有名字可用。')
      skeletonLines.push('')
    }
    skeletonLines.push('副标题这一行照抄，会话 id 一个字符都不能省——少了 session- 前缀，接手的人按 id 去 sessions 目录找不到原会话：')
    skeletonLines.push('```')
    skeletonLines.push(`> 原会话：${sessionId}`)
    skeletonLines.push('```')
    skeletonLines.push('「整理时间」「工作目录」按模板补在同一行里，id 不要动。')

    const instruction = [
      '这是一次项目交接整理任务。',
      '',
      '这次会话从头到尾的过程你都在场，不用另外提供资料——直接依据本次会话的上下文来整理。',
      timeAnchor,
      ...(tailLines.length > 0 ? ['', ...tailLines] : []),
      '',
      ...skeletonLines,
      '',
      task,
      '',
      '**最终版交接书必须写进这个文件（覆盖写，没有就新建）：**',
      filePath,
      '',
      '用你手上的文件写入工具写，UTF-8，纯 Markdown，文件里只放交接书正文：',
      '不要写审查意见，不要写「以下是」，不要写任何前后说明。',
      '',
      '写完之后，回复里只留一行：「已写入 ' + filePath + '」。',
      '不要顺手把全文再贴一遍——文件已经有全文了。',
      '只有在你确实无法写文件时，才把正文贴回回复里，并说明「无法写文件」。',
      '',
      '如果子智能体读不到本次会话的内容，就由你自己按同样的流程做。',
    ].join('\n')

    // prompt 的第二个参数是 AbortSignal，不传会直接抛错（throwIfAborted），模型根本跑不起来。
    const abort = new AbortController()
    const killer = setTimeout(() => {
      try {
        abort.abort()
      } catch {
        /* 已经结束 */
      }
    }, MODEL_WAIT_MS + 60000)

    try {
      await controller.prompt(
        {
          requestId: randomUUID(),
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: instruction }],
          clientTimeZone: 'Asia/Shanghai',
        },
        abort.signal,
      )

      return await waitForHandoff(sessionId, sinceSeq, filePath)
    } finally {
      clearTimeout(killer)
    }
  }

  /** 把源会话归档掉（DSH 自带功能）。失败就带 stopActivity 再来一次。 */
  async function archiveSource(sessionId) {
    const registry = svc('workspaceRegistry')
    if (!registry || typeof registry.archiveSession !== 'function') return false
    try {
      await registry.archiveSession(sessionId)
      return true
    } catch {
      try {
        await registry.archiveSession(sessionId, { stopActivity: true })
        return true
      } catch (error) {
        console.warn('[session-archive] 归档源会话失败：', error?.message ?? String(error))
        return false
      }
    }
  }

  async function saveArchive(sessionId, givenTitle, how = {}) {
    const sessionQuery = svc('sessionQuery')
    if (!sessionQuery || typeof sessionQuery.readSurface !== 'function') {
      return { ok: false, reason: 'session-query-unavailable' }
    }

    let snapshot
    try {
      snapshot = await sessionQuery.readSurface(sessionId)
    } catch (error) {
      return { ok: false, reason: 'read-failed', detail: String(error?.message ?? error) }
    }

    const events = snapshot && Array.isArray(snapshot.events) ? snapshot.events : []
    if (events.length === 0) return { ok: false, reason: 'empty-session' }

    // 0.4 的 readSurface 把会话头放在 snapshot.session；旧版的 header/meta 留作兜底。
    const header = (snapshot && (snapshot.header ?? snapshot.meta ?? snapshot.session)) ?? {}
    const source = metaOf(events, header)
    // 会话状态格子：readSurface 的返回里它可能在 rows / record.rows / state.rows。
    const rows =
      snapshot?.rows ??
      snapshot?.record?.rows ??
      snapshot?.state?.rows ??
      null
    let cwd = source.cwd || pickCwd(rows, header)
    let sourcePreset = source.preset || pickPreset(rows, header)

    // 找会话控制器要这条会话的归属信息：它的列表里每条会话都带着 workspaceId。
    let liveRow = null
    {
      const controller = svc('sessionController')
      if (controller && typeof controller.list === 'function') {
        try {
          const page = await controller.list({})
          liveRow = ((page && page.items) || []).find((item) => item && item.sessionId === sessionId) ?? null
          if (liveRow !== null && cwd === '') {
            cwd = String(liveRow.cwd ?? liveRow.path ?? liveRow.worktreePath ?? '').trim()
          }
          if (liveRow !== null && sourcePreset === '') {
            sourcePreset = pickPreset(liveRow)
          }
        } catch {
          /* 拿不到就算了 */
        }
      }
    }
    // readTitleSnapshots 的 value 里带着源会话 header：cwd 和预设都能从这儿补上。
    const src = await sourceInfo(sessionId)
    if (src !== null) {
      if (cwd === '') cwd = src.cwd
      if (sourcePreset === '') sourcePreset = cellText(src.preset)
    }
    // 上面几条都没读到就翻缓存文件：这条会话用的哪个预设，不能让存档里留空。
    if (sourcePreset === '') sourcePreset = await presetFromCache(sessionId)

    const title =
      String(givenTitle ?? '').trim() !== ''
        ? String(givenTitle).trim()
        : src !== null && src.title !== ''
          ? src.title
          : sessionId

    const info = digest(events)
    const savedAt = Date.now()
    const meta = {
      sessionId,
      title,
      cwd,
      savedAt,
      savedAtText: savedAtText(savedAt),
    }

    // 确定这条会话属于哪个工作区。三条路，按可靠性从高到低试。
    const registry = svc('workspaceRegistry')
    let workspaceId = ''

    // 1) 最硬：会话控制器直接说它属于谁。
    if (liveRow !== null) {
      const direct = liveRow.workspaceId ?? liveRow.workspace?.id
      if (direct !== undefined && direct !== null && String(direct) !== '') workspaceId = String(direct)
    }

    // 2) 次硬：哪个工作区的会话清单里列着它。
    if (workspaceId === '' && registry && typeof registry.list === 'function') {
      try {
        const all = (await registry.list()) || []
        for (const workspace of all) {
          const ids = workspace?.sessionIds
          if (Array.isArray(ids) && ids.includes(sessionId)) {
            workspaceId = String(workspace.id ?? '')
            if (cwd === '') cwd = String(workspaceMainDirectory(registry, workspace)).trim()
            break
          }
        }
      } catch {
        /* 继续下一条路 */
      }
    }

    // 3) 退回按路径问注册表。
    if (workspaceId === '' && registry && cwd !== '' && typeof registry.resolveByPath === 'function') {
      try {
        const found = await registry.resolveByPath(cwd)
        const id = found?.id ?? found?.workspaceId ?? found?.key
        if (id !== undefined && id !== null && String(id) !== '') workspaceId = String(id)
      } catch {
        /* 继续下一条路 */
      }
    }

    // 4) 最后按 path 在工作区列表里比一遍。
    if (workspaceId === '' && registry && cwd !== '' && typeof registry.list === 'function') {
      try {
        const all = (await registry.list()) || []
        const hit = all.find((item) => String(workspaceMainDirectory(registry, item)).trim() === cwd)
        if (hit && hit.id) workspaceId = String(hit.id)
      } catch {
        /* 找不到就留空，按 cwd 建 */
      }
    }

    // 只走模型这条路：写不出来就报错，不拿清单式提取凑数。
    // 一份低质量的交接书比没有更糟——接手的人会照着它干错方向。
    if (!options.useModel) {
      return { ok: false, reason: 'model-disabled', detail: '模型整理已关闭，不再生成清单式存档' }
    }

    let briefResult
    try {
      briefResult = await handoffInSession(sessionId, events, meta)
    } catch (error) {
      const reason = String(error?.code ?? '') || 'handoff-failed'
      const detail = String(error?.message ?? error)
      runtime.lastError = detail
      runtime.lastErrorAt = Date.now()
      console.warn('[session-archive] 交接书没生成出来：', reason, detail)
      // 落一份盘：runtime 会随重启清空，写文件才查得到历史原因。
      try {
        await mkdir(DATA_DIR, { recursive: true })
        await writeFile(
          join(DATA_DIR, 'errors.log'),
          `${new Date().toISOString()}\t${reason}\t${detail}\n`,
          { flag: 'a' },
        )
      } catch {
        /* 记不下来也照常报错 */
      }
      return { ok: false, reason, detail }
    }

    const brief = briefResult.text
    const briefCheck = inspectBrief(brief)

    // 尾部指纹：交接书的「最近停在哪」必须落在会话最后一句真人发言上。
    // 这一步不看措辞，只查那 8 个字在不在——查得出对错，就不该靠写手自觉。
    const newest = anchorsFor(sessionId, events).users.at(-1)
    if (newest) {
      const fp = newest.text
        .replace(/[［【\[]\s*(图|image)\s*#?\d+\s*[］】\]]/gi, '')
        .replace(/[\s\p{P}\p{S}]/gu, '')
        .slice(0, 8)
      // 正文也要同样去掉标点再比：指纹是无标点的，正文里有逗号就永远比不中
      // （「测试，派发给图片锚点那个会话」被判没写，其实写得一字不差）。
      const flatBrief = brief.replace(/[\s\p{P}\p{S}]/gu, '')
      if (fp.length >= 4 && !flatBrief.includes(fp)) {
        briefCheck.warnings.push(`「最近停在哪」没用上会话最后一条用户消息（${newest.text.slice(0, 16)}）`)
        briefCheck.ok = false
      }
    }

    if (briefCheck.warnings.length > 0) {
      console.warn('[session-archive] 交接书有疑点：', briefCheck.warnings.join('；'))
    }

    // 标题用 AI 总结出来的那个，比 session-xxx 有信息量。
    // 正文没给一级标题、会话标题又读不出时，宁可用 sessionId，也不要空着或挂个 [object Object]。
    const displayTitle = titleFromBrief(brief, title) || sessionId
    const incomingSettings = how && how.settings && typeof how.settings === 'object' ? how.settings : {}
    const compaction = normalizeCompactionSettings(incomingSettings.compaction)
    const persona = normalizePersonaSetting(incomingSettings.persona)

    const archive = {
      id: `arch-${savedAt.toString(36)}-${randomUUID().slice(0, 8)}`,
      sessionId,
      title: displayTitle,
      cwd,
      workspaceId,
      agentPreset: sourcePreset,
      savedAt,
      stats: info.counts,
      files: info.files.map(([path, count]) => ({ path, count })),
      commands: info.commands,
      tools: info.tools,
      briefMode: 'model',
      briefSource: briefResult.source,
      briefCheck,
      brief,
      ...(compaction ? { compaction } : {}),
      ...(persona ? { persona } : {}),
    }

    // 回原档吃掉的那条旧会话：写盘之后要把它的正文 md 挪进备份区。
    let retiredSessionId = ''
    const saved = await withLock(async () => {
      const all = await readArchives()

      // 回原存档：把它整条换成这次整理出来的内容，但座位（哪一册、第几手）不动。
      const targetId = String(how?.targetId ?? '').trim()
      const hitting = targetId === '' ? null : all.find((item) => item && item.id === targetId) ?? null
      if (hitting !== null) {
        archive.id = hitting.id
        // 这次覆盖之后，原档的旧会话不再挂在任何记录上，写盘后把它的正文 md 挪走。
        retiredSessionId = String(hitting.sessionId ?? '')
        // 手改过的名字是用户自己起的，覆盖内容时不能连名字一起换掉。
        if (hitting.titleEditedAt) {
          archive.title = String(hitting.title ?? '')
          archive.titleEditedAt = Number(hitting.titleEditedAt) || 0
        }
        if (typeof hitting.cat === 'string' && hitting.cat !== '') {
          archive.cat = hitting.cat
          archive.seq = Number(hitting.seq) || 0
        }
        // 这次没采集到（插件暂时没读到）就沿用原档记下的设置，别把它们弄丢。
        if (!archive.compaction && hitting.compaction) {
          const keptCompaction = normalizeCompactionSettings(hitting.compaction)
          if (keptCompaction) archive.compaction = keptCompaction
        }
        if (!archive.persona && hitting.persona) {
          const keptPersona = normalizePersonaSetting(hitting.persona)
          if (keptPersona) archive.persona = keptPersona
        }
        // 目标记录和新会话自己的旧记录都清掉：前者被这次覆盖，后者是同一会话的残影。
        const rest = all.filter(
          (item) => item && item.id !== hitting.id && item.sessionId !== sessionId,
        )
        const kept = [archive, ...rest]
        const trimmed = kept.slice(0, MAX_ARCHIVES)
        reindexSeq(trimmed)
        await writeAtomic(ARCHIVES_PATH, trimmed)
        return trimmed.length
      }

      // 同一会话只留最新一份：按 sessionId 去重，不是按刚生成的 id。
      const previous = all.find((item) => item && item.sessionId === sessionId)
      // 它原本落在哪一册、第几手，重新整理后还坐那儿：座位不该因为重存而挪。
      if (previous && typeof previous.cat === 'string' && previous.cat !== '') {
        archive.cat = previous.cat
        archive.seq = Number(previous.seq) || 0
      }
      if (previous) {
        if (!archive.compaction && previous.compaction) {
          const keptCompaction = normalizeCompactionSettings(previous.compaction)
          if (keptCompaction) archive.compaction = keptCompaction
        }
        if (!archive.persona && previous.persona) {
          const keptPersona = normalizePersonaSetting(previous.persona)
          if (keptPersona) archive.persona = keptPersona
        }
      }
      const next = [archive, ...all.filter((item) => item && item.sessionId !== sessionId)]
      // 先截断再重排：超出上限丢的是最旧的，别在谱上留一个空号
      const kept = next.slice(0, MAX_ARCHIVES)
      reindexSeq(kept)
      await writeAtomic(ARCHIVES_PATH, kept)
      return kept.length
    })

    // 只有「回原档」会把一条旧会话从记录上摘掉；普通重存只动自己那条。
    if (retiredSessionId !== '' && retiredSessionId !== sessionId) {
      await retireHandoff(retiredSessionId)
    }

    console.log('[session-archive] 已存档', sessionId, '→', archive.id, `(${saved} 条)`)

    // 走到这儿就一定是模型写出来的（失败的早返回了）。
    let archived = false
    if (options.autoArchive) archived = await archiveSource(sessionId)

    return { ok: true, archive, total: Math.min(saved, MAX_ARCHIVES), archived }
  }

  /** 接档时可选的目标：工作区和预设。拿不到的就返回空列表，前端只是少一个下拉。 */
  async function listTargets() {
    let workspaces = []
    const registry = svc('workspaceRegistry')
    if (registry && typeof registry.list === 'function') {
      try {
        const items = (await registry.list()) || []
        workspaces = items
          .map((item) => {
            const id = String(item?.id ?? '')
            // 新版 Workspace 没有 name / path：名字在 title，目录要问默认环境。
            const path = String(workspaceMainDirectory(registry, item) ?? '').trim()
            const name = String(item?.title ?? item?.name ?? '').trim() || path || id
            return { id, name, path }
          })
          .filter((item) => item.id !== '')
      } catch {
        workspaces = []
      }
    }

    // AgentPresetRegistry 上的 list/select 是 Remote 方法，返回 Promise——必须 await，
    // 否则拿到的是 Promise，Array.isArray 永远是 false，预设列表就永远是空的。
    let presets = []
    const agentPresets = svc('agentPresets')
    if (agentPresets) {
      for (const method of ['list', 'all', 'listPresets', 'values', 'getSnapshot']) {
        const fn = agentPresets[method]
        if (typeof fn !== 'function') continue
        try {
          const value = await fn.call(agentPresets)
          const arr = Array.isArray(value)
            ? value
            : value && Array.isArray(value.items)
              ? value.items
              : value && Array.isArray(value.presets)
                ? value.presets
                : value && Array.isArray(value.values)
                  ? value.values
                  : undefined
          if (arr !== undefined && arr.length > 0) {
            presets = arr
              .map((item) => ({
                id: String(item?.id ?? item?.key ?? ''),
                // name 是可选的：内置预设往往没有，界面上的中文名由前端 i18n 补。
                name: String(item?.name ?? ''),
                order: Number.isFinite(Number(item?.order)) ? Number(item.order) : 999,
              }))
              .filter((item) => item.id !== '')
            break
          }
        } catch {
          /* 换下一个方法 */
        }
      }
    }

    // 权限预设：DSH 把「沙箱模式 + 审批策略」捆成一个下拉，目录由宿主给。
    // catalog 是 Remote 方法，可能返回 Promise；auto 只在 Auto 集成在线时才出现。
    let permissions = []
    let defaultPermission = ''
    const permissionPresets = svc('permissionPresets')
    if (permissionPresets && typeof permissionPresets.catalog === 'function') {
      try {
        const catalog = await permissionPresets.catalog()
        const options = Array.isArray(catalog?.options) ? catalog.options : []
        permissions = options
          .map((item) => ({
            id: String(item?.value ?? item?.id ?? ''),
            name: String(item?.name ?? ''),
            note: String(item?.description ?? ''),
          }))
          .filter((item) => item.id !== '')
        defaultPermission = String(catalog?.defaultPreset ?? '')
      } catch {
        permissions = []
      }
    }

    return { workspaces, presets, permissions, defaultPermission }
  }

  /**
   * 把用户选的权限预设写进新会话。
   *
   * DSH 的权限不是创建参数，而是「沙箱模式 + 审批策略」两个会话事实，
   * 只能拿活着的 session 对象调 permissionPresets.set。刚建好的会话
   * 可能还没登记进 agents，所以这里重试几次，别一上来就判死。
   */
  async function applyPermission(sessionId, name) {
    const wanted = String(name ?? '').trim()
    if (wanted === '') return { ok: false, reason: 'not-requested' }
    const permissionPresets = svc('permissionPresets')
    if (!permissionPresets || typeof permissionPresets.set !== 'function') {
      return { ok: false, reason: 'service-unavailable' }
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      // 会话对象两条路都试：agents.get 拿 Agent 再取 session，sessions.get 直接拿 session。
      const agent = typeof svc('agents')?.get === 'function' ? svc('agents').get(sessionId) : undefined
      const session = (agent && agent.session) ?? (typeof svc('sessions')?.get === 'function' ? svc('sessions').get(sessionId) : undefined)
      if (session !== undefined && session !== null) {
        try {
          permissionPresets.set(session, wanted)
          return { ok: true, permission: wanted }
        } catch (error) {
          return { ok: false, reason: 'set-failed', detail: String(error?.message ?? error) }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
    return { ok: false, reason: 'session-not-found' }
  }

  /** 调本机同端口其他插件的 HTTP 接口（压缩模板、人格库都只暴露了这一层）。 */
  async function callLocalJson(origin, path, params) {
    if (String(origin) === '' || typeof fetch !== 'function') {
      return { ok: false, status: 0, reason: '本机接口不可用' }
    }
    try {
      const url = new URL(path, origin)
      for (const [key, value] of Object.entries(params || {})) {
        if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
      }
      const response = await fetch(url, {
        method: 'GET',
        headers: { accept: 'application/json', 'x-dsh-client': '1' },
        cache: 'no-store',
      })
      let body = null
      try {
        body = await response.json()
      } catch {
        body = null
      }
      if (!response.ok || !body || body.ok !== true) {
        return { ok: false, status: response.status, reason: String(body?.reason ?? `HTTP ${response.status}`) }
      }
      return { ok: true, status: response.status, reason: '', body }
    } catch (error) {
      return { ok: false, status: 0, reason: String(error?.message ?? error) }
    }
  }

  /** 刚建好的会话可能还没登记进 sessions；插件路由要读到它才会收设置。 */
  async function callLocalJsonWhenSessionReady(origin, path, params) {
    let sent = await callLocalJson(origin, path, params)
    for (let attempt = 0; attempt < 10 && !sent.ok && /会话不存在|尚未加载/.test(sent.reason); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 60))
      sent = await callLocalJson(origin, path, params)
    }
    return sent
  }

  /** 把压缩模板（含触发线、保留线）和人格写到新会话上。失败只告警，不拦接档。 */
  async function applySessionPlugins(sessionId, compaction, persona, origin) {
    const result = { compactionApplied: false, personaApplied: false, warnings: [] }
    if (compaction && (compaction.templateId || compaction.thresholdRatio || compaction.retainRatio)) {
      const params = { id: sessionId }
      if (compaction.templateId) params.templateId = compaction.templateId
      if (Number.isFinite(compaction.thresholdRatio)) params.thresholdRatio = compaction.thresholdRatio
      if (Number.isFinite(compaction.retainRatio)) params.retainRatio = compaction.retainRatio
      let sent = await callLocalJsonWhenSessionReady(origin, '/compaction-zh/session/set', params)
      // 原模板可能已经被删了：模板带不过去就别连触发线、保留线一起丢。
      if (!sent.ok && params.templateId && /模板不存在/.test(sent.reason)) {
        delete params.templateId
        sent = await callLocalJsonWhenSessionReady(origin, '/compaction-zh/session/set', params)
      }
      result.compactionApplied = sent.ok
      if (!sent.ok) {
        result.warnings.push(`压缩模板没设上：${sent.reason}`)
        console.warn('[session-archive] 压缩模板没设上', sent.reason)
      }
    }
    if (persona && persona.id) {
      const sent = await callLocalJsonWhenSessionReady(origin, '/persona-library/select', {
        id: sessionId,
        persona: persona.id,
      })
      result.personaApplied = sent.ok
      if (!sent.ok) {
        result.warnings.push(`人格没设上：${sent.reason}`)
        console.warn('[session-archive] 人格没设上', sent.reason)
      }
    }
    return result
  }

  async function resumeArchive(id, workspaceOverride, presetOverride, extra = {}) {
    const all = await readArchives()
    const archive = all.find((item) => item && item.id === id)
    if (!archive) return { ok: false, reason: 'not-found' }

    const controller = svc('sessionController')
    if (!controller || typeof controller.create !== 'function') {
      return { ok: false, reason: 'session-controller-unavailable' }
    }

    // 用户在面板上选的工作区优先；没选就用原会话的，再没有就按 cwd。
    let workspaceId = String(workspaceOverride ?? '').trim() || String(archive.workspaceId ?? '').trim()
    const archiveCwd = String(archive.cwd ?? '').trim()
    const registry = svc('workspaceRegistry')
    // 重装或重建工作区后，旧存档记的工作区 id 可能已经不存在；失效就按原目录找回当前工作区。
    if (workspaceId !== '' && registry && typeof registry.get === 'function' && registry.get(workspaceId) === undefined) {
      workspaceId = ''
    }
    if (workspaceId === '' && archiveCwd !== '' && registry && typeof registry.resolveByPath === 'function') {
      try {
        const found = await registry.resolveByPath(archiveCwd)
        const foundId = found?.id ?? found?.workspaceId ?? found?.key
        if (foundId !== undefined && foundId !== null && String(foundId) !== '') workspaceId = String(foundId)
      } catch {
        /* 找不到就按 cwd 建 */
      }
    }
    // 用户在面板上选的优先；没选就沿用原会话的预设。
    const presetId = String(presetOverride ?? '').trim() || String(archive.agentPreset ?? '').trim()
    // 压缩模板（含触发线、保留线）和人格：面板上选的优先，没选就沿用原存档记下的。
    const compaction = normalizeCompactionSettings(extra.compaction) || normalizeCompactionSettings(archive.compaction)
    const personaSetting = normalizePersonaSetting(extra.persona) || normalizePersonaSetting(archive.persona)

    const base = {}
    if (workspaceId !== '') base.workspaceId = workspaceId
    else if (archiveCwd !== '') base.cwd = archiveCwd
    if (presetId !== '') base.agentPreset = presetId

    let created = null
    try {
      created = await controller.create(base)
    } catch {
      created = null
    }
    // 带预设建不起来就退回不带预设——总比一个新会话都开不出来强。
    if (created === null && presetId !== '') {
      delete base.agentPreset
      try {
        created = await controller.create(base)
      } catch {
        created = null
      }
    }
    if (created === null) {
      try {
        created = await controller.create({})
      } catch (error) {
        return { ok: false, reason: 'create-failed', detail: String(error?.message ?? error) }
      }
    }

    const sessionId = String((created && (created.sessionId ?? created.id)) ?? '')
    if (sessionId === '') return { ok: false, reason: 'create-failed' }

    // 权限要在第一条消息之前落到会话上，否则 AI 第一轮还按老权限跑。
    // 失败不拦流程：会话已经建好了，顶多是权限用 DSH 默认值。
    const permission = await applyPermission(sessionId, extra.permission)
    if (permission.ok !== true && permission.reason !== 'not-requested') {
      console.warn('[session-archive] 权限没设上', permission.reason, permission.detail ?? '')
    }

    // 标题：DSH 的自动标题是拿首条消息按空格取前几个词拼起来的（没配模型时走这条兜底），
    // 交接书第二行「## 一、项目快照」会被一起卷进去——实测标题成了「项目名 ## 一、项目快照」。
    // 会话已经建好、还在 live 里，这里直接把标题写死；DSH 会把它当用户改的名，钉住不再自动改。
    const pinnedTitle = (String(extra.title ?? '').trim() || String(archive.title ?? '').trim())
      .replace(/^#{1,6}[ \t]*/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120)
    if (pinnedTitle !== '') {
      try {
        const titleService = svc('sessionTitle')
        const sessionsService = svc('sessions')
        const liveSession = sessionsService && typeof sessionsService.get === 'function'
          ? sessionsService.get(sessionId)
          : undefined
        if (titleService && typeof titleService.rename === 'function' && liveSession) {
          titleService.rename(liveSession, pinnedTitle)
        }
      } catch (error) {
        // 钉不上不拦接档：首行里还带着标题，顶多是自动标题拼得难看。
        console.warn('[session-archive] 会话标题没设上：', String(error?.message ?? error))
      }
    }

    // 压缩设置和人格也要在第一条消息之前落到会话上，否则第一轮还按默认值跑。
    // 失败不拦接档：会话已经建好了，顶多这两项用默认。
    const pluginApplied = await applySessionPlugins(
      sessionId,
      compaction,
      personaSetting,
      String(extra.origin ?? '').trim(),
    )

    // 交接书 + 这次的新需求：一条消息发进去，AI 一上来就同时有背景和任务。
    const note = String(extra.note ?? '').trim()
    const brief = String(archive.brief ?? '')
    // 首行决定 DSH 给新会话取什么名字：用户在接档面板上填的标题优先。
    const titled = applyLeadingTitle(brief, extra.title)
    // 副标题行会被 DSH 一起卷进标题，投递前挪到末尾去。
    const briefBody = demoteCaption(titled)
    const messageBody = note === '' ? briefBody : `${briefBody}\n\n---\n\n## 这次的新需求\n\n${note}`

    if (typeof controller.prompt === 'function') {
      // 和整理时同一个坑：prompt 的第二个参数是 AbortSignal，不传直接抛错。
      const abort = new AbortController()
      try {
        await controller.prompt(
          {
            requestId: randomUUID(),
            sessionId,
            mode: 'queue',
            content: [{ type: 'text', text: messageBody }],
            clientTimeZone: 'Asia/Shanghai',
          },
          abort.signal,
        )
      } catch (error) {
        // 会话已经建好了，只是没把话送进去。把 sessionId 交回前端，让它提示用户手动发。
        return {
          ok: true,
          sessionId,
          title: String(extra.title ?? '').trim() || archive.title,
          promptFailed: true,
          detail: String(error?.message ?? error),
          permissionApplied: permission.ok === true ? permission.permission : '',
          compactionApplied: pluginApplied.compactionApplied,
          personaApplied: pluginApplied.personaApplied,
          pluginWarnings: pluginApplied.warnings,
        }
      }
    }

    // 记下血缘：这条新会话是从哪条存档接出来的。下次存档时前端据此多问一句。
    await rememberLink(sessionId, archive.id)

    console.log('[session-archive] 已接档', id, '→', sessionId)
    return {
      ok: true,
      sessionId,
      title: String(extra.title ?? '').trim() || archive.title,
      permissionApplied: permission.ok === true ? permission.permission : '',
      compactionApplied: pluginApplied.compactionApplied,
      personaApplied: pluginApplied.personaApplied,
      pluginWarnings: pluginApplied.warnings,
      withNote: note !== '',
    }
  }

  ctx.effect(() => {
    const webServer = svc('webServer')
    if (!webServer || typeof webServer.register !== 'function') {
      console.warn('[session-archive] webServer 不可用，存档面板未启用')
      return () => {}
    }

    const guard = (req, res) => {
      if (!isLoopbackHost(req.headers?.host)) {
        sendJson(res, 403, { ok: false, reason: 'forbidden-host' })
        return false
      }
      if (req.headers?.['x-dsh-client'] !== '1') {
        sendJson(res, 400, { ok: false, reason: 'missing-client-header' })
        return false
      }
      return true
    }

    const disposers = []

    disposers.push(
      webServer.register({
        kind: 'exact',
        path: ROUTE_LIST,
        handler: async (req, res) => {
          if (!guard(req, res)) return
          try {
            const all = await readArchives()
            sendJson(res, 200, {
              ok: true,
              archives: all.map((item) => ({
                id: item.id,
                sessionId: item.sessionId,
                title: item.title,
                cwd: item.cwd,
                workspaceId: item.workspaceId,
                agentPreset: item.agentPreset,
                compaction: item.compaction ?? null,
                persona: item.persona ?? null,
                savedAt: item.savedAt,
                cat: typeof item.cat === 'string' ? item.cat : '',
                seq: Number(item.seq) || 0,
                stats: item.stats,
                briefMode: item.briefMode,
                briefSource: item.briefSource ?? '',
                briefCheck: item.briefCheck ?? null,
                // 手改过的标题以它为准；没改过的仍跟着正文第一行走，老存档不必重新整理。
                title: item.titleEditedAt ? String(item.title ?? '') : titleFromBrief(item.brief, item.title),
                // 前端不显示它，但测试要能验「手改标题有没有被覆盖丢掉」。
                titleEditedAt: Number(item.titleEditedAt) || 0,
                brief: item.brief,
              })),
            })
          } catch (error) {
            sendJson(res, 500, { ok: false, reason: 'list-failed', detail: String(error?.message ?? error) })
          }
        },
      }),
    )

    disposers.push(
      webServer.register({
        kind: 'exact',
        path: ROUTE_SAVE,
        handler: async (req, res) => {
          if (!guard(req, res)) return
          const params = query(req)
          const sessionId = (params.get('session') ?? '').trim()
          if (sessionId === '') {
            sendJson(res, 400, { ok: false, reason: 'missing-session' })
            return
          }
          // mode=replace 表示"回原存档"：target 是要覆盖的那条。默认新建。
          const mode = (params.get('mode') ?? 'new').trim() === 'replace' ? 'replace' : 'new'
          const targetId = mode === 'replace' ? (params.get('target') ?? '').trim() : ''
          // 同一会话已经在整理了：把同一个任务号还给前端，别再投一条指令。
          // 两条指令同时进一条会话，模型会把两份要求混在一起写，交接书直接废掉。
          const runningId = inflight.get(sessionId)
          if (runningId !== undefined) {
            const running = jobs.get(runningId)
            if (running !== undefined && running.state === 'running') {
              sendJson(res, 200, { ok: true, pending: true, jobId: runningId, reused: true })
              return
            }
            inflight.delete(sessionId)
          }

          // 顺手扫掉过期任务，别让 jobs 随着次数无限长。
          for (const [key, value] of jobs) {
            if (value.state !== 'running' && Date.now() - value.finishedAt > JOB_KEEP_MS) jobs.delete(key)
          }

          // 整理要读完整会话、还要跑两个子智能体，可能十几分钟。
          // 长连接会被浏览器或服务器掐断，所以立刻返回任务号，让它在后台跑。
          const jobId = `job-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
          jobs.set(jobId, {
            id: jobId,
            sessionId,
            state: 'running',
            startedAt: Date.now(),
            finishedAt: 0,
            error: '',
            archive: null,
            archived: false,
          })

          inflight.set(sessionId, jobId)

          let settings = null
          const rawSettings = params.get('settings') ?? ''
          if (rawSettings !== '') {
            try {
              settings = JSON.parse(rawSettings)
            } catch {
              settings = null
            }
          }
          saveArchive(sessionId, params.get('title') ?? '', { mode, targetId, settings })
            .then((result) => {
              if (inflight.get(sessionId) === jobId) inflight.delete(sessionId)
              const job = jobs.get(jobId)
              if (!job) return
              job.finishedAt = Date.now()
              job.archived = result.archived === true
              job.mode = mode
              if (result.ok) {
                job.state = 'done'
                job.archive = result.archive
                // 无论"新建"还是"回原档"，这条会话都已经有了归宿：
                // 断掉血缘，下次存档直接更新自己那条，不再重复问。
                forgetLink(sessionId).catch(() => {})
              } else {
                job.state = 'failed'
                job.error = result.reason ?? 'save-failed'
                job.detail = result.detail ?? ''
              }
            })
            .catch((error) => {
              if (inflight.get(sessionId) === jobId) inflight.delete(sessionId)
              const job = jobs.get(jobId)
              if (!job) return
              job.finishedAt = Date.now()
              job.state = 'failed'
              job.error = String(error?.message ?? error)
              job.detail = String(error?.message ?? error)
            })

          sendJson(res, 202, { ok: true, pending: true, jobId })
        },
      }),
    )

    // 这条会话是不是接档来的？存档前问一句"新建还是回原档"要用。
    disposers.push(
      webServer.register({
        kind: 'exact',
        path: ROUTE_LINEAGE,
        handler: async (req, res) => {
          if (!guard(req, res)) return
          const params = query(req)
          const sessionId = (params.get('session') ?? '').trim()
          if (sessionId === '') {
            sendJson(res, 400, { ok: false, reason: 'missing-session' })
            return
          }
          try {
            const links = await readLinks()
            const link = links[sessionId]
            const archiveId = String(link?.archiveId ?? '')
            if (archiveId === '') {
              sendJson(res, 200, { ok: true, archive: null })
              return
            }
            const all = await readArchives()
            const archive = all.find((item) => item && item.id === archiveId) ?? null
            if (archive === null) {
              // 原存档被删了：这条链接作废，下次别再问。
              await forgetLink(sessionId)
              sendJson(res, 200, { ok: true, archive: null })
              return
            }
            sendJson(res, 200, {
              ok: true,
              archive: {
                id: archive.id,
                title: archive.title,
                cat: archive.cat ?? '',
                seq: Number(archive.seq) || 0,
                savedAt: Number(archive.savedAt) || 0,
              },
            })
          } catch (error) {
            sendJson(res, 500, { ok: false, reason: 'lineage-failed', detail: String(error?.message ?? error) })
          }
        },
      }),
    )

    // 分到某一册谱（落一子）。cat 为空 = 从谱上退回，回到「落一子」。
    disposers.push(
      webServer.register({
        kind: 'exact',
        path: ROUTE_ASSIGN,
        handler: async (req, res) => {
          if (!guard(req, res)) return
          const params = query(req)
          const id = (params.get('id') ?? '').trim()
          const cat = (params.get('cat') ?? '').trim()
          const limit = Number(params.get('max') ?? 0) || 0
          if (id === '') {
            sendJson(res, 400, { ok: false, reason: 'missing-id' })
            return
          }
          if (cat !== '' && !/^[a-z][a-z0-9_]{0,23}$/.test(cat)) {
            sendJson(res, 400, { ok: false, reason: 'missing-cat' })
            return
          }
          try {
            const result = await withLock(async () => {
              const all = await readArchives()
              const index = all.findIndex((item) => item && item.id === id)
              if (index < 0) return { ok: false, reason: 'not-found' }

              const record = { ...all[index] }
              if (cat !== '' && limit > 0 && record.cat !== cat) {
                // 这一册的容量是棋谱的手数，满了就不能再落子
                const used = all.filter((item) => item && item.cat === cat && item.id !== id).length
                if (used >= limit) return { ok: false, reason: 'book-full' }
              }
              if (cat === '') {
                delete record.cat
                delete record.seq
              } else if (record.cat !== cat) {
                // 落到目标册的末尾：那一册现有的最大手数 + 1
                let last = 0
                for (const item of all) {
                  if (!item || item.id === id || item.cat !== cat) continue
                  last = Math.max(last, Number(item.seq) || 0)
                }
                record.cat = cat
                record.seq = last + 1
              }

              all[index] = record
              reindexSeq(all)
              await writeAtomic(ARCHIVES_PATH, all)
              const saved = all.find((item) => item && item.id === id) || record
              return { ok: true, record: { id: saved.id, cat: saved.cat ?? '', seq: saved.seq ?? 0 } }
            })
            sendJson(res, result.ok ? 200 : 404, result)
          } catch (error) {
            sendJson(res, 500, {
              ok: false,
              reason: 'assign-failed',
              detail: String(error?.message ?? error),
            })
          }
        },
      }),
    )

    disposers.push(
      webServer.register({
        kind: 'exact',
        path: ROUTE_DELETE,
        handler: async (req, res) => {
          if (!guard(req, res)) return
          const id = (query(req).get('id') ?? '').trim()
          if (id === '') {
            sendJson(res, 400, { ok: false, reason: 'missing-id' })
            return
          }
          try {
            const removed = await withLock(async () => {
              const all = await readArchives()
              const next = all.filter((item) => item && item.id !== id)
              if (next.length === all.length) return false
              // 抽掉一手，后面那些手往前挪；不然谱上会留一个洞。
              reindexSeq(next)
              await writeAtomic(ARCHIVES_PATH, next)
              return true
            })
            sendJson(res, removed ? 200 : 404, { ok: removed, reason: removed ? undefined : 'not-found' })
          } catch (error) {
            sendJson(res, 500, { ok: false, reason: 'delete-failed', detail: String(error?.message ?? error) })
          }
        },
      }),
    )

    disposers.push(
      webServer.register({
        kind: 'exact',
        path: ROUTE_RESUME,
        handler: async (req, res) => {
          if (!guard(req, res)) return
          const params = query(req)
          // 新需求可能很长，放不进 URL：POST 走 body，GET 留着兼容旧调用。
          let body = {}
          if (req.method === 'POST') {
            try {
              body = await readJsonBody(req, 1024 * 1024)
            } catch (error) {
              sendJson(res, 400, { ok: false, reason: 'bad-body', detail: String(error?.message ?? error) })
              return
            }
          }
          const id = (req.method === 'POST' ? body.id : params.get('id')) ?? ''
          if (String(id).trim() === '') {
            sendJson(res, 400, { ok: false, reason: 'missing-id' })
            return
          }
          try {
            const result = await resumeArchive(
              String(id).trim(),
              req.method === 'POST' ? body.workspace ?? '' : params.get('workspace') ?? '',
              req.method === 'POST' ? body.preset ?? '' : params.get('preset') ?? '',
              {
                permission: req.method === 'POST' ? body.permission ?? '' : params.get('permission') ?? '',
                note: req.method === 'POST' ? body.note ?? '' : params.get('note') ?? '',
                title: req.method === 'POST' ? body.title ?? '' : params.get('title') ?? '',
                compaction: req.method === 'POST' ? body.compaction : undefined,
                persona: req.method === 'POST' ? body.persona : undefined,
                origin: typeof req.headers?.host === 'string' && req.headers.host !== ''
                  ? `http://${req.headers.host}`
                  : '',
              },
            )
            sendJson(res, result.ok ? 200 : 409, result)
          } catch (error) {
            sendJson(res, 500, { ok: false, reason: 'resume-failed', detail: String(error?.message ?? error) })
          }
        },
      }),
    )

    disposers.push(
      webServer.register({
        kind: 'exact',
        path: ROUTE_SEEN,
        handler: async (req, res) => {
          if (!guard(req, res)) return
          const params = query(req)
          const rows = Number.parseInt(params.get('rows') ?? '0', 10)
          runtime.clientSeenAt = Date.now()
          runtime.clientRows = Number.isFinite(rows) ? rows : 0
          runtime.clientNote = (params.get('note') ?? '').slice(0, 200)
          sendJson(res, 200, { ok: true })
        },
      }),
    )

    disposers.push(
      webServer.register({
        kind: 'exact',
        path: ROUTE_STATUS,
        handler: async (req, res) => {
          if (!guard(req, res)) return
          const all = await readArchives()
          sendJson(res, 200, {
            ok: true,
            clientSeenAt: runtime.clientSeenAt,
            clientRows: runtime.clientRows,
            clientNote: runtime.clientNote,
            lastError: runtime.lastError,
            lastErrorAt: runtime.lastErrorAt,
            archives: all.length,
          })
        },
      }),
    )

    // 编辑存档正文：面板里改完直接落盘。
    disposers.push(
      webServer.register({
        kind: 'exact',
        path: ROUTE_UPDATE,
        handler: async (req, res) => {
          if (!guard(req, res)) return
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, reason: 'method-not-allowed' })
            return
          }
          let body = {}
          try {
            body = await readJsonBody(req, 512 * 1024)
          } catch (error) {
            sendJson(res, 400, { ok: false, reason: 'bad-body', detail: String(error?.message ?? error) })
            return
          }
          const id = String(body.id ?? '').trim()
          const brief = typeof body.brief === 'string' ? body.brief : ''
          const title = typeof body.title === 'string' ? body.title.trim() : ''
          if (id === '') {
            sendJson(res, 400, { ok: false, reason: 'missing-id' })
            return
          }
          // 正文和标题各改各的：只改标题时不必带正文，也不会把正文冲掉。
          if (brief.trim() === '' && title === '') {
            sendJson(res, 400, { ok: false, reason: 'empty-update' })
            return
          }
          try {
            const found = await withLock(async () => {
              const all = await readArchives()
              if (!all.some((item) => item && item.id === id)) return null
              const patch = {}
              if (brief.trim() !== '') {
                patch.brief = brief
                patch.briefMode = 'edited'
                patch.editedAt = Date.now()
              }
              if (title !== '') {
                patch.title = title.slice(0, 120)
                patch.titleEditedAt = Date.now()
              }
              const next = all.map((item) => (item && item.id === id ? { ...item, ...patch } : item))
              await writeAtomic(ARCHIVES_PATH, next)
              return next.find((item) => item && item.id === id) ?? null
            })
            sendJson(res, found ? 200 : 404, found ? { ok: true, archive: found } : { ok: false, reason: 'not-found' })
          } catch (error) {
            sendJson(res, 500, { ok: false, reason: 'update-failed', detail: String(error?.message ?? error) })
          }
        },
      }),
    )

    // 手动新增：从别的 Agent / 别的机器拿来的交接书，粘进来当一条存档。
    // 它没有本机会话，所以 sessionId 用 manual- 前缀——免得跟真会话撞，也免得被「同会话覆盖」误伤。
    disposers.push(
      webServer.register({
        kind: 'exact',
        path: ROUTE_CREATE,
        handler: async (req, res) => {
          if (!guard(req, res)) return
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, reason: 'method-not-allowed' })
            return
          }
          let body = {}
          try {
            body = await readJsonBody(req, 1024 * 1024)
          } catch (error) {
            sendJson(res, 400, { ok: false, reason: 'bad-body', detail: String(error?.message ?? error) })
            return
          }
          const title = typeof body.title === 'string' ? body.title.trim() : ''
          const brief = typeof body.brief === 'string' ? body.brief : ''
          if (brief.trim() === '') {
            sendJson(res, 400, { ok: false, reason: 'empty-brief' })
            return
          }
          // 标题留空就从正文第一行取，跟自动存档同一把尺子。
          const finalTitle = (title !== '' ? title : titleFromBrief(brief, '')).slice(0, 120)
          const savedAt = Date.now()
          const archive = {
            id: `arch-${savedAt.toString(36)}-${randomUUID().slice(0, 8)}`,
            sessionId: `manual-${randomUUID()}`,
            title: finalTitle,
            cwd: '',
            workspaceId: '',
            agentPreset: '',
            savedAt,
            stats: { user: 0, assistant: 0, calls: 0 },
            files: [],
            commands: [],
            tools: [],
            cat: '',
            seq: 0,
            brief,
            briefMode: 'imported',
            briefSource: 'manual',
            briefCheck: inspectBrief(brief),
            // 标题是用户填的，别让列表再拿正文首行把它顶掉。
            titleEditedAt: savedAt,
          }
          try {
            await withLock(async () => {
              const all = await readArchives()
              await writeAtomic(ARCHIVES_PATH, [archive, ...all])
            })
            sendJson(res, 200, { ok: true, archive })
          } catch (error) {
            sendJson(res, 500, { ok: false, reason: 'create-failed', detail: String(error?.message ?? error) })
          }
        },
      }),
    )

    // 接档时能选的工作区和预设。
    disposers.push(
      webServer.register({
        kind: 'exact',
        path: ROUTE_TARGETS,
        handler: async (req, res) => {
          if (!guard(req, res)) return
          try {
            sendJson(res, 200, { ok: true, ...(await listTargets()) })
          } catch (error) {
            sendJson(res, 500, { ok: false, reason: 'targets-failed', detail: String(error?.message ?? error) })
          }
        },
      }),
    )

    // 查询后台整理任务的进度。
    disposers.push(
      webServer.register({
        kind: 'exact',
        path: ROUTE_JOB,
        handler: async (req, res) => {
          if (!guard(req, res)) return
          const id = (query(req).get('id') ?? '').trim()
          const job = jobs.get(id)
          if (!job) {
            sendJson(res, 404, { ok: false, reason: 'not-found' })
            return
          }
          sendJson(res, 200, {
            ok: true,
            id: job.id,
            sessionId: job.sessionId,
            state: job.state,
            startedAt: job.startedAt,
            finishedAt: job.finishedAt,
            error: job.error,
            detail: job.detail ?? '',
            archive: job.archive,
            archived: job.archived,
            mode: job.mode ?? 'new',
          })
        },
      }),
    )

    return () => {
      for (const dispose of disposers) {
        try {
          dispose?.()
        } catch {
          /* 已经释放 */
        }
      }
    }
  }, 'session-archive: routes')
}
