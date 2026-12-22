/**
 * global-memory —— 把 Obsidian 里的「全局记忆」注入系统提示词。
 *
 * 为什么必须走系统提示词，而不是 AGENTS.md 或工具调用：
 * 1. 写进 AGENTS.md 走的是**消息管道**，长会话被摘要压缩后，那些规矩就没了。
 * 2. 靠模型自觉 read 一次，既不稳也贵，而且读进来的结果照样进历史、照样被压。
 * 3. 系统提示词是第三个管道：每步重发、不参与压缩、不占历史。
 *    代价是它也不衰减 —— 每步都要付一次，所以 maxBytes 必须有硬上限。
 *
 * 几个关键实现决定（都踩过）：
 *
 * - text 只能是「字符串或同步函数」。异步读盘在类型层面就不成立，
 *   所以全部用 readFileSync，缓存只能在**同步**路径里做。
 * - 每次 assemble 都真读盘会让每一步都慢一拍。这里用「探测 + 重建」两层：
 *   探测只做 readdir + stat（约几十微秒），签名没变就直接返回缓存串；
 *   签名变了才重读文件。既能做到秒级热更新，又不会每步真读盘。
 * - interpolate 必须设 false。段文本默认做 {{变量}} 插值，记忆里出现一个
 *   没注册的 {{...}}（代码片段、模板、举例）就会让**整个请求**发不出去。
 * - text 函数绝不能抛异常。它抛一次，这一轮的请求就废了。
 *   所以整个函数体包在 try/catch 里，出错就返回上一次成功的文本。
 *
 * 关于 order：DSH 里 prompt section 的语义槽位是一张固定表（SECTION_ORDERS）。
 *   600 是 TEAM_POLICY 占着的位置，600 会跟团队规矩的段混排（同 order 按名字排）。
 *   700 是 600 与 800（PTC_ONLY）之间的空档，语义上正好是「规矩讲完了、工具说明之前」。
 *   所以默认 700，不是 600。
 */

import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 段名。固定值：重复注册同名段会在同一层直接抛错（layers.sections.insert 去重）。 */
const SECTION_NAME = 'global-memory'

/** 设置页的数据入口：GET 取预览、POST 切目录。宿主 webServer 由 handler 自己看 req.method。 */
const PREVIEW_ROUTE = '/global-memory/preview'
const DIR_ROUTE = '/global-memory/dir'

/** 递归深度兜底。防的是符号链接成环导致的无限下钻。 */
const MAX_DEPTH = 8

/** 坚果云/Onedrive 的冲突副本。读进来只会污染记忆，默认跳过。 */
const CONFLICT_RE = /\.conflict|冲突|\(\d+\)\.md$/i

/** 默认段位置：600(TEAM_POLICY) 之后、800(PTC_ONLY) 之前。 */
const DEFAULT_ORDER = 700

/** 默认排序：ob = 文件夹置顶 + 中文区域比较，与 Obsidian 文件浏览器看到的一致。 */
const DEFAULT_SORT = 'ob'

/** 默认预算 10KB。中文 3 字节/字，约 3400 汉字。 */
const DEFAULT_MAX_BYTES = 10240

/** 没配 dir 时的可移植默认目录：DSH 数据目录下的 global-memory/memory，不写死盘符或用户名。 */
const DEFAULT_DIR = join(homedir(), '.dsh', 'global-memory', 'memory')

/** 缓存有效期。探测签名正常时用不到它，它是给「mtime 被同步工具保留」兜底的。 */
const DEFAULT_TTL_MS = 30000

/** 探测节流。同一秒内连续 assemble 不重复 stat。 */
const DEFAULT_PROBE_MS = 1000

/** 段首说明。要让模型知道这是什么、以及和当前任务冲突时听谁的。 */
const DEFAULT_HEADING = [
  '## 全局记忆',
  '',
  '以下是用户长期积累的判断、偏好与做事规则，默认一直有效。',
  '与当前任务的明确指令冲突时，以当前任务为准；不确定该不该套用时，照记忆里的做法执行。',
].join('\n')

/**
 * Obsidian 文件浏览器的排序规则：同一层里文件夹在前，名字按中文区域规则比较。
 *
 * 这里固定用 zh-Hans-CN，而不是跟随系统默认 locale：换一台区域设置不同的机器，
 * 顺序不会变。numeric 让「第10.md」排在「第2.md」后面，符合自然序直觉。
 *
 * 没有完整 ICU 的极端环境里 Collator 可能不可用，这时退回纯码点比较，
 * 顺序仍确定，只是和 OB 不一致（此时把 sort 显式配成 codepoint 效果相同）。
 */
let OB_COLLATOR = null
try {
  OB_COLLATOR = new Intl.Collator('zh-Hans-CN', { numeric: true })
} catch {
  OB_COLLATOR = null
}

/**
 * 逐段比较两个相对路径，复现 OB 树的顺序：每层先文件夹后文件，再按名字比。
 * 例：关于我/我是谁 在 Agent/协作方式 之前（中文比较里汉字先于拉丁字母），
 *     Agent/协作方式 在 Agent/做事规则 之前（协 xie < 做 zuo）。
 */
function compareOb(a, b) {
  const pa = a.split('/')
  const pb = b.split('/')
  const shared = Math.min(pa.length, pb.length)
  for (let i = 0; i < shared; i += 1) {
    const aIsDir = i < pa.length - 1
    const bIsDir = i < pb.length - 1
    if (aIsDir !== bIsDir) return aIsDir ? -1 : 1
    const diff = OB_COLLATOR !== null
      ? OB_COLLATOR.compare(pa[i], pb[i])
      : (pa[i] < pb[i] ? -1 : pa[i] > pb[i] ? 1 : 0)
    if (diff !== 0) return diff
  }
  return pa.length - pb.length
}

/** 状态文件目录，用来离线验证插件到底有没有工作。测试可用 GLOBAL_MEMORY_STATE_DIR 改到临时目录。 */
const STATE_DIR = process.env.GLOBAL_MEMORY_STATE_DIR || join(homedir(), '.dsh', 'global-memory')
const STATE_FILE = join(STATE_DIR, 'state.json')
/** 设置页「选文件夹」写下的目录覆盖；有它时优先于配置里的 dir。 */
const CONFIG_FILE = join(STATE_DIR, 'config.json')
const STATE_FLUSH_MS = 5000
const NO_PERSIST = process.env.GLOBAL_MEMORY_NO_PERSIST === '1'

/** 同一 ctx 上重复 apply 时，先释放上一份注册，避免同名段抛错。 */
const registered = new WeakMap()

function byteLen(text) {
  return Buffer.byteLength(text, 'utf8')
}

/** 设置页只有这一个响应格式：JSON，不缓存。 */
function sendJson(res, status, body) {
  try {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.end(JSON.stringify(body))
  } catch {
    /* 连接已经断了，什么都不用做 */
  }
}

/** 读设置页选过的目录覆盖；没有或读坏了返回 null（退回配置里的 dir）。 */
function readDirOverride() {
  try {
    const parsed = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'))
    const dir = parsed && typeof parsed.dir === 'string' ? parsed.dir.trim() : ''
    return dir === '' ? null : dir
  } catch {
    return null
  }
}

/** 写目录覆盖；传 null / '' 表示清除，回到配置里的 dir。 */
function writeDirOverride(dir) {
  mkdirSync(STATE_DIR, { recursive: true })
  const payload = typeof dir === 'string' && dir.trim() !== '' ? { dir: dir.trim() } : {}
  writeFileSync(CONFIG_FILE, JSON.stringify(payload, null, 2), 'utf8')
}

function isExistingDir(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** 读 POST 的 JSON body（小体量，够设置页用）。 */
function readJsonBody(req, limitBytes = 65536) {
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

/** 只在子目录里找 .md（不碰根目录）；recursive 关掉时用来发现没读到的文件。 */
function findMdInSubdirs(rootDir) {
  const scan = (absDir, relDir, depth) => {
    if (depth > MAX_DEPTH) return null
    let entries
    try {
      entries = readdirSync(absDir, { withFileTypes: true })
    } catch {
      return null
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || CONFLICT_RE.test(entry.name)) continue
      const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`
      if (entry.isDirectory()) {
        const nested = scan(join(absDir, entry.name), rel, depth + 1)
        if (nested !== null) return nested
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        return rel
      }
    }
    return null
  }
  let entries
  try {
    entries = readdirSync(rootDir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || CONFLICT_RE.test(entry.name)) continue
    const hit = scan(join(rootDir, entry.name), entry.name, 1)
    if (hit !== null) return hit
  }
  return null
}

/** 按字符边界截断，保证不把多字节汉字切一半（Buffer.slice 会切出乱码）。 */
function truncateAtChar(text, maxBytes) {
  if (maxBytes <= 0) return ''
  let used = 0
  let out = ''
  for (const ch of text) {
    const size = Buffer.byteLength(ch, 'utf8')
    if (used + size > maxBytes) break
    used += size
    out += ch
  }
  return out
}

/** 去掉 BOM 与开头的空行，尾部空白一并收掉；中间格式一律不动。 */
function tidy(text) {
  return String(text)
    .replace(/^\uFEFF/, '')
    .replace(/^(?:[ \t]*\r?\n)+/, '')
    .replace(/\s+$/, '')
}

/**
 * 行首的索引标记：`- [rule] …`。只认「列表符号 + 方括号里是词」的形状，
 * 且方括号里必须是字母/汉字开头（`[\p{L}]`），这样 `[1]` 这种脚注编号不会被吃，
 * `- [x] 待办` 这类勾选框仍会被当标记处理——记忆里不用勾选框，这个取舍写进 README 了。
 */
const TAG_LEAD_RE = /^([ \t]*[-*+][ \t]+)\[[\p{L}][\p{L}\p{N} _-]{0,15}\][ \t]*/u

/** 行尾的索引标签：`… #强制`、`… #做事 #协作`。必须有空白分隔，否则会把 URL 里的 #锚点 一起吃掉。 */
const TAG_TAIL_RE = /(?:[ \t]+#[\p{L}\p{N}_/-]+)+[ \t]*$/u

/**
 * 去掉写给 Obsidian / basic-memory 索引用的标签，只留正文。
 *
 * 记进记忆库的条目长这样：`- [rule] 内容 #强制`。
 * `[rule]` 标类型、`#强制` 标归属，都是给人翻库用的；模型读到的是一整段纯文本，
 * 这些方括号和井号既不产生约束力，还容易被当成正文照抄。
 *
 * 两条保护：
 * - 代码块（``` / ~~~）里一个字都不动，那是正文的一部分。
 * - 去掉标记后只剩一个空列表符号的行整行丢掉，不留空弹头。
 */
function stripIndexTags(text) {
  const out = []
  let fence = null
  for (const line of String(text).split('\n')) {
    const fenceMatch = /^[ \t]*(`{3,}|~{3,})/.exec(line)
    if (fenceMatch !== null) {
      const char = fenceMatch[1][0]
      if (fence === null) fence = char
      else if (fence === char) fence = null
      out.push(line)
      continue
    }
    if (fence !== null) {
      out.push(line)
      continue
    }
    const next = line.replace(TAG_LEAD_RE, '$1').replace(TAG_TAIL_RE, '').replace(/[ \t]+$/, '')
    if (/^[ \t]*[-*+][ \t]*$/.test(next)) continue
    out.push(next)
  }
  return out.join('\n')
}

/**
 * 剥掉对模型没用的部分。
 *
 * Obsidian 笔记顶上是一段 YAML frontmatter（title / tags / permalink），
 * 这些字段是给 Obsidian 自己用的，模型看到只会当噪音。
 * 实测这份记忆 8 个文件里有近 2KB 是 frontmatter，占预算 1/5，纯浪费。
 *
 * 紧跟其后的 H1 也去掉：段里已经用「### 相对路径」标了这份文件是谁，
 * 正文再顶一个同名标题，重复且占字节。
 *
 * 两道都可以用配置关掉（stripFrontmatter / keepH1），万一有人真拿 `---` 当分割线。
 * 第三道是 stripTags：去掉 `[rule]` / `#强制` 这类索引标记，理由见下面 stripIndexTags。
 */
function cleanContent(text, cfg) {
  let body = String(text).replace(/^\uFEFF/, '')
  if (cfg.stripFrontmatter) {
    body = body.replace(/^\s*---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '')
  }
  body = body.replace(/^(?:[ \t]*\r?\n)+/, '')
  if (!cfg.keepH1) {
    body = body.replace(/^#[ \t]+[^\r\n]*(?:\r?\n|$)/, '')
  }
  body = body.replace(/^(?:[ \t]*\r?\n)+/, '')
  if (cfg.stripTags) body = stripIndexTags(body)
  return body.replace(/^(?:[ \t]*\r?\n)+/, '').replace(/\s+$/, '')
}

function normalizeConfig(raw) {
  const cfg = raw && typeof raw === 'object' ? raw : {}
  const number = (value, fallback, min) => {
    const n = Number(value)
    return Number.isFinite(n) && n >= min ? n : fallback
  }
  return {
    dir: typeof cfg.dir === 'string' && cfg.dir.trim() !== '' ? cfg.dir.trim() : DEFAULT_DIR,
    order: number(cfg.order, DEFAULT_ORDER, -1e6),
    sort: cfg.sort === 'codepoint' ? 'codepoint' : DEFAULT_SORT,
    maxBytes: number(cfg.maxBytes, DEFAULT_MAX_BYTES, 512),
    ttlMs: number(cfg.ttlMs, DEFAULT_TTL_MS, 0),
    probeMs: number(cfg.probeMs, DEFAULT_PROBE_MS, 0),
    recursive: cfg.recursive === true,
    heading: typeof cfg.heading === 'string' ? cfg.heading : DEFAULT_HEADING,
    stripFrontmatter: cfg.stripFrontmatter !== false,
    keepH1: cfg.keepH1 === true,
    stripTags: cfg.stripTags !== false,
    debug: cfg.debug === true,
  }
}

/**
 * 列出记忆文件。返回相对路径（统一用 /），并按码点升序排好。
 *
 * 排序两种模式：
 * - ob（默认）：文件夹置顶 + 中文区域比较，和 Obsidian 文件浏览器看到的一致。
 *   在 OB 里改文件名/文件夹名，注入顺序跟着变，不用动插件配置。
 * - codepoint：纯 Unicode 码点升序。与 OB 不一致，但不依赖 ICU，
 *   换任何机器、任何 Node 版本顺序都完全一样（前缀缓存最稳）。
 *
 * 注意「码点序」和「OB 序」在中文上往往不同：'A' 的码点小于所有汉字，
 * 所以码点序里 Agent/ 永远在最前；中文比较里汉字排在拉丁字母之前。
 * 这是两者唯一但很显眼的差异。
 */
function collectFiles(dir, recursive, onWarn, sortMode) {
  const out = []
  const walk = (absDir, relDir, depth) => {
    let entries
    try {
      entries = readdirSync(absDir, { withFileTypes: true })
    } catch (error) {
      onWarn(`读目录失败 ${absDir}: ${String(error && error.message)}`)
      return
    }
    for (const entry of entries) {
      const entryName = entry.name
      if (entryName.startsWith('.')) continue
      if (CONFLICT_RE.test(entryName)) continue
      const abs = join(absDir, entryName)
      const rel = relDir === '' ? entryName : `${relDir}/${entryName}`
      if (entry.isDirectory()) {
        if (recursive && depth < MAX_DEPTH) walk(abs, rel, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      if (!entryName.toLowerCase().endsWith('.md')) continue
      try {
        const stat = statSync(abs)
        out.push({ abs, rel, mtimeMs: stat.mtimeMs, size: stat.size })
      } catch (error) {
        onWarn(`读文件信息失败 ${rel}: ${String(error && error.message)}`)
      }
    }
  }
  walk(dir, '', 0)
  if (sortMode === 'codepoint') {
    out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  } else {
    out.sort((a, b) => compareOb(a.rel, b.rel))
  }
  return out
}

/** 签名：相对路径 + mtime + 大小。任一项变了就重建。 */
function signatureOf(files) {
  return files.map((file) => `${file.rel}:${file.mtimeMs}:${file.size}`).join('|')
}

/**
 * 拼接成最终要注入的那段文本。
 *
 * 预算按「注入后真正占提示词的字数」算：段首说明、文件标题、空行、截断提示行全算在内。
 * 截断粒度是**整文件**（不是切半个文件）—— 这样不会把多字节汉字切断，
 * 也不会给模型一段读不通的半截话。代价是可能浪费几百字节预算，值。
 */
function buildText(files, config, onWarn) {
  const headingRaw = tidy(config.heading)
  const heading = byteLen(headingRaw) > Math.floor(config.maxBytes * 0.5) ? '' : headingRaw

  const blocks = []
  for (const file of files) {
    let content
    try {
      content = cleanContent(readFileSync(file.abs, 'utf8'), config)
    } catch (error) {
      onWarn(`读文件失败，已跳过 ${file.rel}: ${String(error && error.message)}`)
      continue
    }
    if (content === '') continue
    const title = file.rel.replace(/\.md$/i, '')
    blocks.push({ rel: title, text: `### ${title}\n${content}` })
  }

  // 一个文件都没有时返回空串，而不是只留段首说明。
  // 宿主 renderPrompt 会把空文本的段直接丢掉，所以空目录/目录不存在都不会产生空块。
  if (blocks.length === 0) {
    return { text: '', files: 0, bytes: 0, truncated: false, dropped: 0, detail: [] }
  }

  const head = heading === '' ? '' : `${heading}\n\n`
  const parts = []
  let used = byteLen(head)
  let index = 0
  for (; index < blocks.length; index += 1) {
    const gap = parts.length === 0 ? 0 : 2
    const cost = byteLen(blocks[index].text) + gap
    if (used + cost > config.maxBytes) break
    used += cost
    parts.push(blocks[index])
  }

  let dropped = blocks.length - index
  let text = head + parts.map((part) => part.text).join('\n\n')
  let partialFirst = false

  // 一个文件都装不下（单文件就超过预算）：保底给第一段的前半截，别让记忆整段消失。
  if (parts.length === 0) {
    const block = blocks[0].text
    const room = config.maxBytes - byteLen(head) - 64
    if (room > 0) {
      const piece = truncateAtChar(block, room)
      if (piece !== '') {
        text = head + piece
        dropped = blocks.length - 1
        partialFirst = true
      }
    }
  }

  let notice = ''
  if (dropped > 0) {
    notice = `\n\n…[全局记忆已截断，共 ${dropped} 个文件超出预算]`
    // 提示行本身也占预算：装不下就把最后一段整段退回去，直到装得下。
    while (byteLen(text + notice) > config.maxBytes && parts.length > 0) {
      parts.pop()
      dropped += 1
      notice = `\n\n…[全局记忆已截断，共 ${dropped} 个文件超出预算]`
      text = head + parts.map((part) => part.text).join('\n\n')
    }
  }

  const included = parts.length > 0 ? parts.length : partialFirst ? 1 : 0

  return {
    text: text + notice,
    files: parts.length,
    bytes: byteLen(text + notice),
    truncated: dropped > 0,
    dropped,
    // 给设置页用：每个文件多大、有没有进段。included 是「进没进」，partial 是「进了但只进了前半截」。
    detail: blocks.map((block, at) => ({
      rel: block.rel,
      bytes: byteLen(block.text),
      included: at < included,
      partial: partialFirst && at === 0,
    })),
  }
}

export const name = 'global-memory'

/** 只依赖 systemPrompt。声明 inject 后 apply 一定在服务就绪之后才跑。 */
export const inject = ['systemPrompt']

export function apply(ctx, config) {
  const cfg = normalizeConfig(config)
  const log = {
    warn: (message) => (ctx.logger && ctx.logger.warn ? ctx.logger.warn(message) : console.warn(message)),
    info: (message) => (ctx.logger && ctx.logger.info ? ctx.logger.info(message) : console.info(message)),
    debug: (message) => (ctx.logger && ctx.logger.debug ? ctx.logger.debug(message) : console.debug(message)),
  }

  const systemPrompt = ctx.get('systemPrompt')
  if (systemPrompt === undefined) {
    log.warn('global-memory: 取不到 systemPrompt 服务，插件不注册')
    return
  }

  const warned = new Set()
  /** 给设置页看的最近警告，和运行日志同一批，去重过一次。 */
  const warnings = []
  const warnOnce = (message) => {
    if (warned.has(message)) return
    warned.add(message)
    if (warnings.length >= 50) warnings.shift()
    warnings.push(message)
    log.warn(`global-memory: ${message}`)
  }

  /** 设置页「选文件夹」写下的覆盖目录优先；没有就用配置里的 dir。 */
  const activeDir = () => readDirOverride() ?? cfg.dir

  /** 缓存状态。text 是同步函数，所有可变状态只能挂在这个闭包里。 */
  const state = {
    text: '',
    dir: null,
    signature: null,
    builtAt: 0,
    lastProbe: 0,
    rebuilt: 0,
    assembles: 0,
    lastFlush: 0,
    stats: { files: 0, bytes: 0, truncated: false, dropped: 0 },
  }

  const probe = () => {
    const dir = activeDir()
    if (!existsSync(dir)) {
      warnOnce(`记忆目录不存在：${dir}（目录建好后会自动开始读取，不用重启）`)
      return { files: [], missing: true, dir }
    }
    const files = collectFiles(dir, cfg.recursive, warnOnce, cfg.sort)
    // recursive 关掉时，子目录里有 md 也读不到；以前只在根目录一个文件都没有时才警告，
    // 根目录恰好有 1 个 md 就会静默漏掉整个子目录，这里改成只要子目录有 md 就提醒。
    if (cfg.recursive !== true) {
      const nested = findMdInSubdirs(dir)
      if (nested !== null) {
        warnOnce(`子目录里还有 .md 文件（例如 ${nested}），当前 recursive=false 没读到；要读子目录请把配置里的 recursive 改成 true`)
      }
    }
    return { files, missing: false, dir }
  }

  /** 清掉上一轮目录留下的警告和签名，切目录时用。 */
  const resetWarnings = () => {
    warned.clear()
    warnings.length = 0
    state.signature = null
  }

  const rebuild = (files, dir) => {
    const result = buildText(files, cfg, warnOnce)
    state.dir = dir
    state.text = result.text
    state.builtAt = Date.now()
    state.rebuilt += 1
    state.stats = {
      files: result.files,
      bytes: result.bytes,
      truncated: result.truncated,
      dropped: result.dropped,
    }
    flushState(true)
  }

  const flushState = (force) => {
    if (NO_PERSIST) return
    const now = Date.now()
    if (!force && now - state.lastFlush < STATE_FLUSH_MS) return
    state.lastFlush = now
    try {
      mkdirSync(STATE_DIR, { recursive: true })
      writeFileSync(
        STATE_FILE,
        JSON.stringify(
          {
            at: new Date(now).toISOString(),
            dir: state.dir ?? activeDir(),
            recursive: cfg.recursive,
            order: cfg.order,
            sort: cfg.sort,
            maxBytes: cfg.maxBytes,
            files: state.stats.files,
            bytes: state.stats.bytes,
            truncated: state.stats.truncated,
            dropped: state.stats.dropped,
            assembles: state.assembles,
            rebuilds: state.rebuilt,
          },
          null,
          2,
        ),
        'utf8',
      )
    } catch {
      /* 状态文件写不出来不影响注入本身 */
    }
  }

  /**
   * 真正被每步调用的那个函数。同步、不抛异常、绝大多数步只做一次 stat 比对。
   */
  const renderSection = () => {
    state.assembles += 1
    try {
      const dir = activeDir()
      const dirChanged = dir !== state.dir
      if (dirChanged) resetWarnings()
      const now = Date.now()
      const probeDue = now - state.lastProbe >= cfg.probeMs
      if (probeDue) {
        state.lastProbe = now
        const map = probe()
        const signature = signatureOf(map.files)
        const expired = now - state.builtAt >= cfg.ttlMs
        if (dirChanged || signature !== state.signature || expired) {
          const before = state.signature
          state.signature = signature
          rebuild(map.files, map.dir)
          if (cfg.debug) {
            log.debug(
              `global-memory: rebuild files=${state.stats.files} bytes=${state.stats.bytes}`
                + `${before === null ? ' (initial)' : ''}`,
            )
          }
        } else if (cfg.debug) {
          log.debug(`global-memory: cache-hit files=${state.stats.files}`)
        }
      }
      flushState(false)
      return state.text
    } catch (error) {
      // 这里绝不能抛：抛一次这一轮请求就发不出去。
      // 退化成上一次成功的文本，再不行就空串（空段会被宿主直接丢掉）。
      log.warn(`global-memory: assemble 出错，沿用上次内容: ${String(error && error.message)}`)
      return state.text
    }
  }

  const previous = registered.get(ctx)
  if (previous !== undefined) {
    try {
      previous()
    } catch {
      /* 旧注册释放失败不挡新注册 */
    }
    registered.delete(ctx)
  }

  let dispose
  try {
    dispose = ctx.effect(
      () => systemPrompt.section({
        name: SECTION_NAME,
        order: cfg.order,
        text: renderSection,
        // 必须 false：记忆里的 {{...}} 一旦被当变量插值，未注册就整请求失败。
        interpolate: false,
      }),
      'global-memory: section',
    )
  } catch (error) {
    log.warn(`global-memory: 注册提示词段失败: ${String(error && error.message)}`)
    return
  }

  registered.set(ctx, dispose)

  // 启动时先算一遍：省得等到下一轮才知道配错没有，状态文件当场就能看。
  try {
    const map = probe()
    state.signature = signatureOf(map.files)
    rebuild(map.files, map.dir)
    log.info(
      `global-memory: 已注入 ${state.stats.files} 个文件 / ${state.stats.bytes} 字节`
        + `${state.stats.truncated ? `（已截断 ${state.stats.dropped} 个）` : ''}`
        + `，order=${cfg.order}，sort=${cfg.sort}，recursive=${cfg.recursive}`,
    )
  } catch (error) {
    log.warn(`global-memory: 首次读取失败: ${String(error && error.message)}`)
  }

  /**
   * 设置页用的快照：每次调用都真读一遍盘，不碰缓存、不改计数。
   *
   * 为什么不直接回缓存串：页面要的是「现在改个记忆文件，刷新就能看到」，
   * 缓存可能还停在上一秒；7 个小文件重算一次只要几毫秒，页面又是人手动打开的。
   */
  const preview = () => {
    const map = probe()
    const result = buildText(map.files, cfg, warnOnce)
    return {
      ok: true,
      at: new Date().toISOString(),
      dir: map.dir,
      configuredDir: cfg.dir,
      usingOverride: readDirOverride() !== null,
      warnings: [...warnings],
      recursive: cfg.recursive,
      order: cfg.order,
      sort: cfg.sort,
      maxBytes: cfg.maxBytes,
      missing: map.missing === true,
      text: result.text,
      bytes: result.bytes,
      truncated: result.truncated,
      dropped: result.dropped,
      files: result.detail,
      cache: {
        assembles: state.assembles,
        rebuilds: state.rebuilt,
        builtAt: state.builtAt > 0 ? new Date(state.builtAt).toISOString() : null,
      },
    }
  }

  // 界面是可选件：没有 webServer（比如无头部署）时，注入照常，只是设置页拉不到数据。
  ctx.inject(['webServer'], (scope) => {
    const webServer = typeof scope.get === 'function' ? scope.get('webServer') : undefined
    if (webServer === undefined) {
      log.warn('global-memory: 没有 webServer 服务，设置页预览不可用（注入不受影响）')
      return
    }
    scope.effect(() => {
      const disposePreview = webServer.register({
        kind: 'exact',
        path: PREVIEW_ROUTE,
        handler: async (req, res) => {
          try {
            sendJson(res, 200, preview())
          } catch (error) {
            sendJson(res, 500, { ok: false, reason: String((error && error.message) || error) })
          }
        },
      })
      const disposeDir = webServer.register({
        kind: 'exact',
        path: DIR_ROUTE,
        handler: async (req, res) => {
          try {
            if (req.method !== 'POST') {
              sendJson(res, 405, { ok: false, reason: '只支持 POST' })
              return
            }
            const body = await readJsonBody(req)
            const reset = body !== null && typeof body === 'object' && body.reset === true
            const rawDir = body !== null && typeof body === 'object' && typeof body.dir === 'string'
              ? body.dir.trim()
              : ''
            if (!reset && rawDir === '') {
              sendJson(res, 400, { ok: false, reason: '缺少 dir（或 reset: true）' })
              return
            }
            if (!reset && !isExistingDir(rawDir)) {
              sendJson(res, 400, { ok: false, reason: `目录不存在或不是文件夹：${rawDir}` })
              return
            }
            writeDirOverride(reset ? null : rawDir)
            resetWarnings()
            try {
              const map = probe()
              state.signature = signatureOf(map.files)
              rebuild(map.files, map.dir)
            } catch (error) {
              log.warn(`global-memory: 切目录后重建失败: ${String(error && error.message)}`)
            }
            sendJson(res, 200, {
              ok: true,
              dir: activeDir(),
              usingOverride: readDirOverride() !== null,
            })
          } catch (error) {
            sendJson(res, 500, { ok: false, reason: String((error && error.message) || error) })
          }
        },
      })
      return () => {
        if (typeof disposePreview === 'function') disposePreview()
        if (typeof disposeDir === 'function') disposeDir()
      }
    }, 'global-memory: routes')
  })
}
