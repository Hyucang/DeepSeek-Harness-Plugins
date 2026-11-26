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

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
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
const ROUTE_JOB = '/session-archive/job'
const ROUTE_TARGETS = '/session-archive/targets'
const ROUTE_ASSIGN = '/session-archive/assign'
const ROUTE_LINEAGE = '/session-archive/lineage'

/** 后台整理任务。整理要读完整会话再跑两个子智能体，可能十几分钟，不能靠一条长连接等。 */
const jobs = new Map()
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
function buildBrief(meta, info) {
  const lines = []
  lines.push(`# 接档：${meta.title}`)
  lines.push('')
  lines.push(
    `> 来自一条已存档的会话。原会话 \`${meta.sessionId}\`，存档时间 ${meta.savedAtText}。`,
  )
  if (meta.cwd !== '') lines.push(`> 工作目录：\`${meta.cwd}\``)
  lines.push(
    `> 规模：我说过 ${info.counts.user} 轮，助手回复 ${info.counts.assistant} 轮，事件 ${info.counts.calls} 条。`,
  )
  lines.push('')

  lines.push('## 一、背景与目标（我当时原话的要点）')
  lines.push('')
  if (info.user.length === 0) {
    lines.push('- （这条会话里没有留下可读的用户文字）')
  } else {
    // 最早的几轮交代背景，最后的几轮是最新要求；两头都要，中间掐掉。
    const head = info.user.slice(0, 8)
    const tail = info.user.length > 12 ? info.user.slice(-4) : []
    for (const turn of head) lines.push(`- ${clip(turn, MAX_USER_CHARS).replace(/\n/g, '\n  ')}`)
    if (tail.length > 0) {
      lines.push(`- …（中间 ${info.user.length - head.length - tail.length} 轮略）`)
      for (const turn of tail) lines.push(`- ${clip(turn, MAX_USER_CHARS).replace(/\n/g, '\n  ')}`)
    }
  }
  lines.push('')

  lines.push('## 二、已经得出的结论与现状')
  lines.push('')
  if (info.assistant.length === 0) {
    lines.push('- （无）')
  } else {
    const tail = info.assistant.slice(-6)
    for (const turn of tail) lines.push(`- ${clip(turn, MAX_ASSISTANT_CHARS).replace(/\n/g, '\n  ')}`)
  }
  lines.push('')

  lines.push('## 三、动过的文件')
  lines.push('')
  if (info.files.length === 0) {
    lines.push('- （这条会话没有写过文件）')
  } else {
    for (const [path, count] of info.files) lines.push(`- \`${path}\`（${count} 次）`)
  }
  lines.push('')

  if (info.commands.length > 0) {
    lines.push('## 四、跑过的命令')
    lines.push('')
    for (const command of info.commands) lines.push(`- \`${clip(command, 200)}\``)
    lines.push('')
  }

  lines.push(`## ${info.commands.length > 0 ? '五' : '四'}、接手须知`)
  lines.push('')
  lines.push('你在接着上面这个项目往下做，不是从头开始。请：')
  lines.push('')
  lines.push('1. 先读「一」「二」，把背景和已经定下来的结论恢复过来。')
  lines.push('2. 「三」里的文件默认已经改过了；要细节再去读原文，不要凭猜测重写。')
  lines.push('3. 不要重复已完成的工作，不要重新讲一遍设计方案。')
  lines.push('4. 有歧义时先问我一句，不要自己改方向。')
  lines.push('')

  return lines.join('\n')
}

/* ────────────────────── 大模型交接文档 ────────────────────── */

/** 喂给模型的流水上限：上下文再大，也没必要把整个会话原样塞进去。 */
const MATERIAL_MAX_CHARS = 120000
/** 前情提要（DSH 自己压的那份）最多取这么多。 */
const MATERIAL_SUMMARY_CHARS = 30000
const MATERIAL_USER_CHARS = 3000
const MATERIAL_ASSISTANT_CHARS = 2000
/** 等模型写完最多等这么久，超时就退回结构化提取。整理要跑两个子智能体，得给足时间。 */
const MODEL_WAIT_MS = 1800000
const MODEL_POLL_MS = 700

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

const HANDOFF_INSTRUCTION = `你是一名项目交接官。下面是一条 AI 编程会话从开始到现在的完整流水。

请写一份交接文档，让另一个 AI 读完就能直接接手这个项目，不需要回看原会话。

严格按下面八节写，每节用「## 1. …」这样的二级标题：

## 1. 项目是什么
一句话说清这个项目／任务到底在做什么。

## 2. 时间线
从流水看，这段工作大概什么时候开始、做了多久、有没有明显停顿。

## 3. 最初需求
用户最开始的原话要点。

## 4. 需求变更
用户中途改过主意吗？原来要什么 → 后来改成什么 → 为什么改。
没有变更就写「未发生变更」。

## 5. 做过的事
按时间顺序列出实际做了什么：改了哪些文件、跑了什么、试过什么又放弃了。

## 6. 现在到哪一步
明确写「已完成 / 进行中 / 未开始」，并说明当前卡在哪里。

## 7. 下一步
接着做的话，第一件事是什么。

## 8. 约束与坑
不能碰的东西、踩过的坑、必须遵守的约定。

硬性要求：
- 中文，全文 800～1500 字。
- 只写流水里真实出现过的事实。没出现的写「未提及」，绝不推测、绝不补充建议。
- 第 4 节是重点，务必逐条对照流水确认需求有没有变。
- 用陈述句：不要寒暄，不要第一人称，不要开场白和结尾总结。
- 直接输出正文，不要用代码块包裹。`

/** 全局技能：交接文档怎么写，由它说了算，不写死在这里。 */
const SKILL_PATH = join(homedir(), '.dsh', 'skills', 'project-handoff', 'SKILL.md')

/** 读技能正文，去掉 frontmatter；读不到就返回空，调用方退回内置指令。 */
async function readSkill() {
  try {
    const raw = await readFile(SKILL_PATH, 'utf8')
    return raw.replace(/^---[\s\S]*?\n---\s*\n/, '').trim()
  } catch {
    return ''
  }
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
 * 从交接书正文里取标题：第一行通常是「# 某某 交接书」，取「某某」。
 * 取不到就用原来的会话标题兜底。
 */
function titleFromBrief(brief, fallback) {
  const line = String(brief ?? '')
    .split('\n')
    .find((row) => row.trim().startsWith('# '))
  if (line === undefined) return fallback
  const raw = line.replace(/^#\s*/, '').trim()
  const cleaned = raw
    .replace(/交接书\s*$/, '')
    .replace(/[：:—\-–\s]+$/, '')
    .trim()
  return cleaned === '' ? fallback : cleaned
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
      const header = value.header ?? value.sourceHeader ?? {}
      return {
        title: String(value.title ?? value.displayTitle ?? header.title ?? '').trim(),
        cwd: String(header.cwd ?? '').trim(),
        preset: String(header.agentPreset ?? header.preset ?? '').trim(),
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
   * 等这次投递真的产出内容。
   *
   * 「没在跑」不等于「写完了」：刚投递时它可能还没开跑，或者根本没被接收。
   * 所以必须看到 fromIndex 之后新增的助手文字才算数。
   */
  async function waitReply(sessionId, fromIndex, timeoutMs) {
    const controller = svc('sessionController')
    if (!controller || typeof controller.list !== 'function') return true
    const startedAt = Date.now()
    let sawRunning = false
    let idleProbes = 0

    while (Date.now() - startedAt < timeoutMs) {
      await sleep(MODEL_POLL_MS)
      let running = false
      try {
        const page = await controller.list({})
        const row = ((page && page.items) || []).find((item) => item && item.sessionId === sessionId)
        running = !!(row && row.running)
      } catch {
        running = false
      }
      if (running) {
        sawRunning = true
        continue
      }

      const fresh = await readAssistantSince(sessionId, fromIndex)
      if (fresh !== '') return true

      // 见过它跑却没产出 → 这一轮失败了，别干等满 150 秒。
      if (sawRunning) return false
      idleProbes += 1
      if (idleProbes > 20) return false
    }
    return false
  }

  /**
   * 就在这条会话里，让它自己把这段对话写成交接书。
   *
   * 不新建会话：往当前会话投一条指令，等它写完，取回这次新增的助手文字。
   * 「怎么写」由全局技能 project-handoff 决定，插件只负责喂流水和收结果。
   */
  async function handoffInSession(sessionId, events, meta) {
    const controller = svc('sessionController')
    const sessionQuery = svc('sessionQuery')
    if (!controller || typeof controller.prompt !== 'function') {
      throw new Error('会话控制服务不可用')
    }

    if (events.length === 0) throw new Error('这条会话没有可整理的流水')

    // 技能装在 ~/.dsh/skills/project-handoff，会话自己能加载，不必把整篇规范塞进投递。
    // 只有这台机器没装技能时，才退回内置规范，免得子智能体无规可依。
    const skillInstalled = (await readSkill()) !== ''

    // 记下投递前的最大 seq，之后只取比它新的助手消息。
    let sinceSeq = maxSeq(events)
    try {
      const snap = await sessionQuery.readSurface(sessionId)
      if (snap && Array.isArray(snap.events)) sinceSeq = maxSeq(snap.events)
    } catch {
      /* 用传进来的算 */
    }

    const task = skillInstalled
      ? [
          '请用 subagent_fork 来做——fork 模式的子智能体会**继承本次会话的完整上下文**，',
          '这正是整理交接书需要的。让它调用 project-handoff 技能，按该技能的完整流程执行',
          '（包括写完之后的审查与修订）。',
          '',
          '注意：普通的 subagent 是独立上下文，看不到本次会话的内容，不能用它；',
          '如果 fork 不可用，就由你自己直接按技能写。',
        ].join('\n')
      : [
          '请用子智能体来做。这台机器上没有安装 project-handoff 技能，按下面的规范写：',
          '',
          HANDOFF_INSTRUCTION,
        ].join('\n')

    const instruction = [
      '这是一次项目交接整理任务。',
      '',
      '这次会话从头到尾的过程你都在场，不用另外提供资料——直接依据本次会话的上下文来整理。',
      '',
      task,
      '',
      '只贴**最终版交接书正文**：不要贴审查意见，不要解释过程，不要加任何前后说明。',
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
    }, MODEL_WAIT_MS)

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

      const ready = await waitReply(sessionId, sinceSeq, MODEL_WAIT_MS)
      if (!ready) throw new Error('投递后没有产出新的回复（这个会话可能收不了投递）')

      const reply = cleanHandoff(await readAssistantSince(sessionId, sinceSeq))
      if (reply === '') throw new Error('没有拿到交接书')
      return reply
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

    const header = (snapshot && (snapshot.header ?? snapshot.meta)) ?? {}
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
            if (cwd === '') cwd = String(workspace.path ?? '').trim()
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
        const hit = all.find((item) => String(item?.path ?? '').trim() === cwd)
        if (hit && hit.id) workspaceId = String(hit.id)
      } catch {
        /* 找不到就留空，按 cwd 建 */
      }
    }

    // 先用大模型写交接文档；失败或超时就退回结构化提取，不让存档落空。
    let brief = ''
    let briefMode = 'model'
    let fallbackReason = ''
    if (options.useModel) {
      try {
        brief = await handoffInSession(sessionId, events, meta)
      } catch (error) {
        fallbackReason = error?.message ?? String(error)
        runtime.lastError = fallbackReason
        runtime.lastErrorAt = Date.now()
        console.warn('[session-archive] 模型整理失败，退回结构化提取：', fallbackReason)
        // 落一份盘：runtime 会随重启清空，写文件才查得到历史原因。
        try {
          await mkdir(DATA_DIR, { recursive: true })
          await writeFile(
            join(DATA_DIR, 'errors.log'),
            `${new Date().toISOString()}\t${fallbackReason}\n`,
            { flag: 'a' },
          )
        } catch {
          /* 记不下来也不影响存档 */
        }
        brief = ''
      }
    }
    if (brief === '') {
      briefMode = 'extract'
      brief = buildBrief(meta, info)
    }

    // 标题用 AI 总结出来的那个，比 session-xxx 有信息量。
    const displayTitle = briefMode === 'model' ? titleFromBrief(brief, title) : title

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
      briefMode,
      fallbackReason,
      brief,
    }

    const saved = await withLock(async () => {
      const all = await readArchives()

      // 回原存档：把它整条换成这次整理出来的内容，但座位（哪一册、第几手）不动。
      const targetId = String(how?.targetId ?? '').trim()
      const hitting = targetId === '' ? null : all.find((item) => item && item.id === targetId) ?? null
      if (hitting !== null) {
        archive.id = hitting.id
        if (typeof hitting.cat === 'string' && hitting.cat !== '') {
          archive.cat = hitting.cat
          archive.seq = Number(hitting.seq) || 0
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
      const next = [archive, ...all.filter((item) => item && item.sessionId !== sessionId)]
      // 先截断再重排：超出上限丢的是最旧的，别在谱上留一个空号
      const kept = next.slice(0, MAX_ARCHIVES)
      reindexSeq(kept)
      await writeAtomic(ARCHIVES_PATH, kept)
      return kept.length
    })

    console.log('[session-archive] 已存档', sessionId, '→', archive.id, `(${saved} 条)`)

    // 只有模型真的写出来才归档：降级出来的东西不值得拿会话去换。
    let archived = false
    if (options.autoArchive && briefMode === 'model') archived = await archiveSource(sessionId)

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
          .map((item) => ({
            id: String(item?.id ?? ''),
            name: String(item?.name ?? item?.path ?? item?.id ?? ''),
            path: String(item?.path ?? ''),
          }))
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

  async function resumeArchive(id, workspaceOverride, presetOverride, extra = {}) {
    const all = await readArchives()
    const archive = all.find((item) => item && item.id === id)
    if (!archive) return { ok: false, reason: 'not-found' }

    const controller = svc('sessionController')
    if (!controller || typeof controller.create !== 'function') {
      return { ok: false, reason: 'session-controller-unavailable' }
    }

    // 用户在面板上选的工作区优先；没选就用原会话的，再没有就按 cwd。
    const workspaceId = String(workspaceOverride ?? '').trim() || String(archive.workspaceId ?? '').trim()
    // 用户在面板上选的优先；没选就沿用原会话的预设。
    const presetId = String(presetOverride ?? '').trim() || String(archive.agentPreset ?? '').trim()

    const base = {}
    if (workspaceId !== '') base.workspaceId = workspaceId
    else if (String(archive.cwd ?? '').trim() !== '') base.cwd = String(archive.cwd).trim()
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

    // 交接书 + 这次的新需求：一条消息发进去，AI 一上来就同时有背景和任务。
    const note = String(extra.note ?? '').trim()
    const brief = String(archive.brief ?? '')
    const messageBody = note === '' ? brief : `${brief}\n\n---\n\n## 这次的新需求\n\n${note}`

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
          title: archive.title,
          promptFailed: true,
          detail: String(error?.message ?? error),
          permissionApplied: permission.ok === true ? permission.permission : '',
        }
      }
    }

    // 记下血缘：这条新会话是从哪条存档接出来的。下次存档时前端据此多问一句。
    await rememberLink(sessionId, archive.id)

    console.log('[session-archive] 已接档', id, '→', sessionId)
    return {
      ok: true,
      sessionId,
      title: archive.title,
      permissionApplied: permission.ok === true ? permission.permission : '',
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
                savedAt: item.savedAt,
                cat: typeof item.cat === 'string' ? item.cat : '',
                seq: Number(item.seq) || 0,
                stats: item.stats,
                briefMode: item.briefMode,
                fallbackReason: item.fallbackReason,
                // 标题始终与正文对齐：老存档也按正文第一行重算，不用重新整理。
                title:
                  item.briefMode === 'model' ? titleFromBrief(item.brief, item.title) : item.title,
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

          saveArchive(sessionId, params.get('title') ?? '', { mode, targetId })
            .then((result) => {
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
              }
            })
            .catch((error) => {
              const job = jobs.get(jobId)
              if (!job) return
              job.finishedAt = Date.now()
              job.state = 'failed'
              job.error = String(error?.message ?? error)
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
          if (id === '') {
            sendJson(res, 400, { ok: false, reason: 'missing-id' })
            return
          }
          if (brief.trim() === '') {
            sendJson(res, 400, { ok: false, reason: 'empty-brief' })
            return
          }
          try {
            const found = await withLock(async () => {
              const all = await readArchives()
              if (!all.some((item) => item && item.id === id)) return null
              const next = all.map((item) =>
                item && item.id === id
                  ? { ...item, brief, briefMode: 'edited', editedAt: Date.now() }
                  : item,
              )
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
