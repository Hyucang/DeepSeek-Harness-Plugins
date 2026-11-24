/**
 * 三头六臂 · 技能页 —— Host half（原 skill-manager，合并后只留技能部分）。
 *
 * 一个全局开关：关掉的技能，所有会话的模型目录里都不再出现，模型也就
 * 不会主动触发；但技能文件没被改动，用户自己输入 `/名字` 仍能手动注入正文。
 *
 * 生效方式（与 DSH 原生的 disable-model-invocation 等价）：
 *   在 agent 自己的作用域里注册一个同名「影子」技能，
 *   invocation = { modelInvocable: false, userInvocable: true }，
 *   正文照抄真身。技能注册表是分层作用域、最近一层同名优先，所以模型目录
 *   （dsh-tool-skill 每轮按 modelInvocable 过滤）看到的是影子并被过滤掉；
 *   `/` 菜单与 `/名字` 手动路径仍按 userInvocable 认它，读到的也是同一份正文。
 *
 * 状态沿用 ~/.dsh/skill-manager/state.json（合并前关掉的技能不会丢）。
 * 读用 GET /six-arms/skills，写用 POST /six-arms/skills/toggle。
 */
import { readFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, normalize, sep } from 'node:path'
import {
  errorMessage, queryOf, readJsonBody, requireJsonPost, sendJson, serviceOf, writeJsonAtomic,
} from './shared.js'
import { SKILLS_ZH } from './glossary.js'
import { logTiming } from './timing.js'

const DATA_DIR = join(homedir(), '.dsh', 'skill-manager')
const STATE_PATH = join(DATA_DIR, 'state.json')

const ROUTE_LIST = '/six-arms/skills'
const ROUTE_TOGGLE = '/six-arms/skills/toggle'

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * 影子注册表放在 globalThis 上，而不是模块变量里。
 *
 * 插件被重载（HMR、禁用再启用）会换一个模块实例；旧实例装下的影子如果只记在
 * 旧模块的 Map 里，新实例就再也找不到它们，会话会一直把技能藏下去。放在进程
 * 级的 Symbol 表里，新实例启动时能先清掉上一代的残留，再按当前状态重装。
 */
const SHADOWS_KEY = Symbol.for('dsh.three-head-six-arms.skills.shadows')
/** 本模块实例的记号：只清理自己装的影子，避免重载瞬间误拆新实例的注册。 */
const instanceToken = Symbol('three-head-six-arms skills instance')

/** sessionId -> { signature, dispose, count }。 */
function shadowTable() {
  let table = globalThis[SHADOWS_KEY]
  if (!(table instanceof Map)) {
    table = new Map()
    globalThis[SHADOWS_KEY] = table
  }
  return table
}
/** 正在安装/拆除影子时忽略 skills/change，否则 register 触发的变更会把自己再叫一遍。 */
let applying = 0
/** reinstallAll 自己的重入保护，和 applying 分开，否则进入时就把自己挡回去了。 */
let reinstalling = false
/** skills/change 的合并定时器。 */
let refreshTimer = null
/** name -> 真身定义（正文也缓存，安装影子时必须是同步的）。 */
const definitions = new Map()
/** 每刷新一次正文就 +1，让已装影子的签名变化、下次重装带上新正文。 */
let definitionRevision = 0
/** 插件被卸载后，迟到的定时器和事件不能再动会话。 */
let disposed = false
/** 插件自己的 ctx：影子注册的清理效果挂在它上面，卸载时自动收尾。 */
let ownerCtx
/** 内存里的状态，磁盘是权威副本。 */
let state = { version: 1, off: [] }
let ready = null
/** 同一时刻只跑一轮「补读正文 + 重装影子」，避免启动时几路变更叠在一起跑。 */
let refreshing = null
/** 由 applySkills 填进来：会话面板那两路回调。 */
let hooks = {}

/** 这个会话要例外打开的技能名（全局关着、这里要开）。 */
function sessionOnNames(agent) {
  let extra = []
  try {
    extra = hooks?.sessionOnSkills?.(agent) ?? []
  } catch {
    extra = []
  }
  return (Array.isArray(extra) ? extra : []).filter((name) => typeof name === 'string' && NAME_RE.test(name))
}

/**
 * 这个会话关掉的技能名（全局那批 + 会话自己那批，再减掉会话强开的）。
 * 关掉的技能要装同名影子，所以名字必须和真身正文一起进缓存。
 */
function offNamesFor(agent) {
  const names = new Set(state.off)
  let extra = []
  try {
    extra = hooks?.sessionOffSkills?.(agent) ?? []
  } catch {
    extra = []
  }
  for (const name of Array.isArray(extra) ? extra : []) {
    if (typeof name === 'string' && NAME_RE.test(name)) names.add(name)
  }
  for (const name of sessionOnNames(agent)) names.delete(name)
  return [...names].sort()
}

/** 所有会话关掉的技能名并集：刷新正文时不能漏掉会话来关的那几个。 */
function allOffNames() {
  const names = new Set(state.off)
  let extra = []
  try {
    extra = hooks?.allSessionOffSkills?.() ?? []
  } catch {
    extra = []
  }
  for (const name of Array.isArray(extra) ? extra : []) {
    if (typeof name === 'string' && NAME_RE.test(name)) names.add(name)
  }
  return [...names].sort()
}

/* ─────────────────────────── 基础工具 ─────────────────────────── */

function uniqueNames(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (!NAME_RE.test(name) || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out.sort()
}

/* ─────────────────────────── 状态读写 ─────────────────────────── */

async function loadState() {
  try {
    const raw = JSON.parse(await readFile(STATE_PATH, 'utf8'))
    state = { version: 1, off: uniqueNames(raw?.off) }
  } catch {
    state = { version: 1, off: [] }
  }
}

async function saveState() {
  await writeJsonAtomic(STATE_PATH, state)
}

/* ─────────────────────────── 目录与分类 ─────────────────────────── */

/** DSH 安装目录（应用自带技能的 path 落在这里）。 */
function installRoots() {
  const roots = []
  const push = (value) => {
    if (typeof value !== 'string' || value.trim() === '') return
    roots.push(normalize(value.trim()).replace(/[\\/]+$/, '').toLowerCase())
  }
  push(process.env.DSH_INSTALL_DIR)
  if (typeof process.resourcesPath === 'string') push(process.resourcesPath)
  try {
    push(dirname(process.execPath))
  } catch {
    /* 拿不到就少一条 */
  }
  return roots
}

/** 官方内置：随应用/预设发布；其余都算第三方（用户安装、插件安装、项目目录）。 */
function classify(skill) {
  if (skill.source === 'bundled') return 'official'
  const path = typeof skill.path === 'string' ? normalize(skill.path).toLowerCase() : ''
  if (path === '') return 'thirdparty'
  if (path.includes('app.asar')) return 'official'
  for (const root of installRoots()) {
    if (root !== '' && path.startsWith(`${root}${sep}`)) return 'official'
  }
  return 'thirdparty'
}

function sessionIdOf(agent) {
  if (agent === null || typeof agent !== 'object') return undefined
  if (typeof agent.id === 'string' && agent.id !== '') return agent.id
  const session = agent.session
  if (session !== null && typeof session === 'object' && typeof session.id === 'string') return session.id
  return undefined
}

function agentCtxOf(agent) {
  const value = agent === null || typeof agent !== 'object' ? undefined : agent.ctx
  return value !== undefined && value !== null ? value : undefined
}

/** 默认工作目录：优先取一个活着的会话，让项目级技能也能出现在目录里。 */
function defaultCwdOf(scope) {
  const workingDirectory = serviceOf(scope, 'workingDirectory')
  if (workingDirectory === undefined) return undefined
  const agents = serviceOf(scope, 'agents')
  if (agents !== undefined && typeof agents.list === 'function') {
    let list = []
    try {
      list = agents.list()
    } catch {
      list = []
    }
    for (const agent of list) {
      const session = agent === null || typeof agent !== 'object' ? undefined : agent.session
      if (session === undefined) continue
      try {
        const value = typeof workingDirectory.get === 'function' ? workingDirectory.get(session) : undefined
        if (typeof value === 'string' && value !== '') return value
      } catch {
        /* 换下一个 */
      }
    }
  }
  const fallback = workingDirectory.defaultDirectory
  return typeof fallback === 'string' && fallback !== '' ? fallback : undefined
}

/* ─────────────────────────── 真身定义缓存 ─────────────────────────── */

async function loadDefinition(scope, name, cwd) {
  const skills = serviceOf(scope, 'skills')
  if (skills === undefined || typeof skills.get !== 'function') return undefined
  const options = cwd === undefined ? {} : { cwd }
  // 目录技能挂在 preset 作用域里，必须借一个 preset 租约才读得到。
  const presets = serviceOf(scope, 'agentPresets')
  if (presets !== undefined && typeof presets.list === 'function' && typeof presets.acquireScope === 'function') {
    let rows = []
    try {
      rows = await presets.list()
    } catch {
      rows = []
    }
    for (const preset of rows) {
      let lease
      try {
        lease = await presets.acquireScope(preset.id)
      } catch {
        continue
      }
      try {
        const scoped = await skills.list({ ...options, scope: lease.key })
        if (!scoped.some((item) => item.name === name)) continue
        return await skills.get(name, { ...options, scope: lease.key })
      } catch {
        /* 试下一个 preset */
      } finally {
        try {
          await lease[Symbol.asyncDispose]()
        } catch {
          /* 释放失败不影响结果 */
        }
      }
    }
  }
  try {
    return await skills.get(name, options)
  } catch (error) {
    console.warn(`[skill-manager] 读取技能正文失败 ${name}：`, errorMessage(error))
    return undefined
  }
}

/**
 * 把一批技能的真身读进缓存。
 *
 * 关键：每个 preset 作用域只租一次，在这一层里把这批名字都取完；
 * 而不是「对每个名字把所有 preset 租一遍」——关掉几十个技能时，
 * 后者是启动卡顿的主因（几十次作用域租约 + 几十次列表）。
 */
/** 去掉 SKILL.md 的 YAML frontmatter，让影子正文和 skills.get 返回的一致。 */
function stripFrontmatter(text) {
  if (!text.startsWith('---')) return text
  const end = text.indexOf('\n---', 3)
  if (end === -1) return text
  const after = text.indexOf('\n', end + 1)
  return after === -1 ? '' : text.slice(after + 1)
}

/**
 * 直接扫用户技能目录，得到「名字 → SKILL.md 路径」。
 *
 * 为什么不问技能服务要：它的预设层要 acquireScope，一次能把主进程堵几十秒
 *（实测 merged-list 31.8s，而扫目录是几十毫秒）。file 技能的目录结构就是
 * <root>/<name>/SKILL.md，扫一层就够。
 */
function skillRoots() {
  // 面板只管「私有集」：~/.dsh/skills。共享集（~/.agents/skills）与随包技能不再参与。
  return [join(homedir(), '.dsh', 'skills')]
}

/** 从 frontmatter 里抠一行 description，够面板显示用。 */
function descriptionOf(head) {
  const match = /^description:\s*(.+)$/m.exec(head)
  if (match === null) return ''
  let value = match[1].trim()
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1)
  }
  return value.slice(0, 400)
}

async function scanSkillRoots() {
  const map = new Map()
  for (const root of skillRoots()) {
    let entries = []
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      // 不能用 entry.isDirectory() 判断：Windows 的 Junction/符号链接不算目录，
      // 会把链接过来的技能整批跳过。直接试着读 SKILL.md，读得到就算一个技能。
      const name = entry.name
      if (name.startsWith('.')) continue
      const dirFile = join(root, name, 'SKILL.md')
      try {
        const head = (await readFile(dirFile, 'utf8')).slice(0, 4096)
        map.set(name, {
          name,
          path: dirFile,
          description: descriptionOf(head),
          source: 'custom',
        })
        continue
      } catch {
        /* 不是目录型技能，再看是不是单文件 .md */
      }
      if (!/\.md$/i.test(name)) continue
      const flat = join(root, name)
      try {
        const head = (await readFile(flat, 'utf8')).slice(0, 4096)
        map.set(name.replace(/\.md$/i, ''), {
          name: name.replace(/\.md$/i, ''),
          path: flat,
          description: descriptionOf(head),
          source: 'custom',
        })
      } catch {
        /* 这个条目不是技能 */
      }
    }
  }
  return map
}

/** 同一时刻只跑一轮补正文：多个会话同时创建时，不必各读一遍 66 个技能。 */
let inflightDefinitions = null

/**
 * 名字 → SKILL.md 路径的小索引，落在磁盘上。
 *
 * 有了它，下次启动可以直接读文件，不用再问技能服务要列表
 * （列表和预设作用域是启动卡顿的大头，取一次要好几秒）。
 * 只存路径、不存正文，文件很小；路径失效就回落到正常流程。
 */
const PATH_CACHE_PATH = join(DATA_DIR, 'skill-paths.json')
/**
 * 正文缓存：启动时不再逐个打开 SKILL.md。
 *
 * 实测 66 个 SKILL.md 一次读要 15 秒（同样的文件用别的进程只要 14ms，
 * 说明是文件过滤器/云同步在拦读写），而读我们自己目录里的一个 JSON 是毫秒级。
 * 技能真有变化时由 skills/change 触发重读并覆盖这份缓存。
 */
const BODIES_CACHE_PATH = join(DATA_DIR, 'skill-bodies.json')
const BODIES_CACHE_MAX_BYTES = 8 * 1024 * 1024
let bodyCache = null
let bodyCacheBytes = 0
let bodyCacheLoad = null
let bodyCacheSaveTimer = null

async function ensureBodyCache() {
  if (bodyCache !== null) return bodyCache
  if (bodyCacheLoad !== null) return bodyCacheLoad
  bodyCacheLoad = (async () => {
    const map = new Map()
    try {
      const raw = JSON.parse(await readFile(BODIES_CACHE_PATH, 'utf8'))
      if (raw !== null && typeof raw === 'object' && raw.entries !== null && typeof raw.entries === 'object') {
        for (const [name, entry] of Object.entries(raw.entries)) {
          if (entry === null || typeof entry !== 'object' || typeof entry.content !== 'string') continue
          map.set(name, entry)
          bodyCacheBytes += entry.content.length
        }
      }
    } catch {
      /* 没缓存就按没有处理 */
    }
    bodyCache = map
    return bodyCache
  })()
  return bodyCacheLoad
}

function rememberBody(name, definition) {
  if (bodyCache === null) return
  const content = typeof definition.content === 'string' ? definition.content : ''
  if (content === '') return
  const previous = bodyCache.get(name)
  if (previous !== undefined) bodyCacheBytes -= previous.content.length
  if (bodyCacheBytes + content.length > BODIES_CACHE_MAX_BYTES) return
  bodyCache.set(name, {
    content,
    description: definition.description ?? '',
    source: definition.source,
    path: definition.path,
    whenToUse: definition.whenToUse,
  })
  bodyCacheBytes += content.length
  if (bodyCacheSaveTimer !== null) return
  bodyCacheSaveTimer = setTimeout(() => {
    bodyCacheSaveTimer = null
    void (async () => {
      try {
        const entries = {}
        for (const [key, value] of bodyCache) entries[key] = value
        await writeJsonAtomic(BODIES_CACHE_PATH, { version: 1, entries })
      } catch {
        /* 缓存写不进去不影响功能 */
      }
    })()
  }, 2000)
  if (typeof bodyCacheSaveTimer.unref === 'function') bodyCacheSaveTimer.unref()
}

let pathCache = null
let pathCacheSaveTimer = null

async function ensurePathCache() {
  if (pathCache !== null) return pathCache
  try {
    const raw = JSON.parse(await readFile(PATH_CACHE_PATH, 'utf8'))
    pathCache = raw !== null && typeof raw === 'object' && raw.entries !== null && typeof raw.entries === 'object'
      ? raw.entries
      : {}
  } catch {
    pathCache = {}
  }
  return pathCache
}

function rememberPath(name, entry) {
  if (pathCache === null) pathCache = {}
  pathCache[name] = entry
  if (pathCacheSaveTimer !== null) return
  pathCacheSaveTimer = setTimeout(() => {
    pathCacheSaveTimer = null
    void (async () => {
      try {
        await writeJsonAtomic(PATH_CACHE_PATH, { version: 1, entries: pathCache })
      } catch {
        /* 缓存写不进去不影响功能 */
      }
    })()
  }, 1500)
  if (typeof pathCacheSaveTimer.unref === 'function') pathCacheSaveTimer.unref()
}

/**
 * 把一批技能的真身读进缓存。
 *
 * 优先直接读 SKILL.md（列表里已经给了路径，一次几毫秒）；
 * skills.get() 走的是技能服务，单次 300+ms，66 个就是二十多秒——
 * 这是会话打开慢的主因。读不到才退回 get，最后才去租预设作用域。
 */
async function loadDefinitionsBatch(scope, names, cwd) {
  const skills = serviceOf(scope, 'skills')
  if (skills === undefined || typeof skills.get !== 'function') return 0
  let wanted = new Set(names.filter((name) => !definitions.has(name)))
  if (wanted.size === 0) return 0

  if (inflightDefinitions !== null) {
    await inflightDefinitions.catch(() => {})
    wanted = new Set([...wanted].filter((name) => !definitions.has(name)))
    if (wanted.size === 0) return 0
  }

  const run = (async () => {
    const options = cwd === undefined ? {} : { cwd }
    let changed = 0
    let sinceYield = 0
    const breathe = async () => {
      sinceYield += 1
      if (sinceYield < 8) return
      sinceYield = 0
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    /** 按名字→文件路径的索引直接读盘；一次几毫秒。 */
    const readFromList = async (list) => {
      for (const name of [...wanted]) {
        const item = list.get(name)
        if (item === undefined || typeof item.path !== 'string' || item.path === '') continue
        const file = /\.(md|markdown)$/i.test(item.path) ? item.path : join(item.path, 'SKILL.md')
        try {
          const raw = await readFile(file, 'utf8')
          const definition = {
            name,
            description: typeof item.description === 'string' ? item.description : '',
            content: stripFrontmatter(raw.replace(/^\uFEFF/, '')),
            source: typeof item.source === 'string' ? item.source : undefined,
            path: item.path,
            ...item.whenToUse === undefined ? {} : { whenToUse: item.whenToUse },
          }
          definitions.set(name, definition)
          rememberBody(name, definition)
          wanted.delete(name)
          changed += 1
          rememberPath(name, {
            path: item.path,
            description: typeof item.description === 'string' ? item.description : '',
            source: typeof item.source === 'string' ? item.source : undefined,
            whenToUse: item.whenToUse,
          })
        } catch {
          /* 读不到，留给 skills.get */
        }
        await breathe()
      }
    }

    // 先吃正文缓存：命中就完全不用打开 SKILL.md。
    try {
      const cache = await ensureBodyCache()
      const cacheStartedAt = Date.now()
      let hits = 0
      for (const name of [...wanted]) {
        const entry = cache.get(name)
        if (entry === undefined) continue
        definitions.set(name, {
          name,
          description: typeof entry.description === 'string' ? entry.description : '',
          content: entry.content,
          source: typeof entry.source === 'string' ? entry.source : undefined,
          path: entry.path,
          ...entry.whenToUse === undefined ? {} : { whenToUse: entry.whenToUse },
        })
        wanted.delete(name)
        changed += 1
        hits += 1
      }
      if (hits > 0) {
        logTiming('host', 'defs-phase', { phase: 'body-cache', names: hits, ms: Date.now() - cacheStartedAt })
      }
    } catch {
      /* 缓存不可用就照常读盘 */
    }

    // 第一优先：磁盘索引里的路径，直接读文件，完全不碰技能服务。
    try {
      const cache = await ensurePathCache()
      const cacheStartedAt = Date.now()
      let hits = 0
      for (const name of [...wanted]) {
        const entry = cache[name]
        if (entry === undefined || entry === null || typeof entry.path !== 'string' || entry.path === '') continue
        try {
          const raw = await readFile(entry.path, 'utf8')
          definitions.set(name, {
            name,
            description: typeof entry.description === 'string' ? entry.description : '',
            content: stripFrontmatter(raw.replace(/^\uFEFF/, '')),
            source: typeof entry.source === 'string' ? entry.source : undefined,
            path: entry.path,
            ...entry.whenToUse === undefined ? {} : { whenToUse: entry.whenToUse },
          })
          wanted.delete(name)
          changed += 1
          hits += 1
        } catch {
          delete cache[name]
        }
        await breathe()
      }
      if (hits > 0) logTiming('host', 'defs-phase', { phase: 'path-cache', names: hits, ms: Date.now() - cacheStartedAt })
    } catch {
      /* 索引没读出来就走正常流程 */
    }

    // 扫用户技能目录（几十毫秒）：拿到路径直接读，完全不碰预设作用域。
    try {
      const scanStartedAt = Date.now()
      const scanned = await scanSkillRoots()
      const map = new Map()
      for (const name of wanted) {
        const item = scanned.get(name)
        if (item !== undefined) map.set(name, item)
      }
      await readFromList(map)
      logTiming('host', 'defs-phase', { phase: 'dir-scan', ms: Date.now() - scanStartedAt, left: wanted.size })
    } catch {
      /* 扫不到就退到技能服务 */
    }

    // 再只扫全局层（便宜）；预设层等真的缺了再去碰，别为了一个名字把预设作用域租出来。
    try {
      const listStartedAt = Date.now()
      const globalList = await skills.list(options)
      const map = new Map()
      for (const item of globalList) {
        if (item !== null && typeof item === 'object' && typeof item.name === 'string') map.set(item.name, item)
      }
      await readFromList(map)
      logTiming('host', 'defs-phase', { phase: 'global-list', ms: Date.now() - listStartedAt, left: wanted.size })
    } catch {
      /* 全局列表拿不到就退到逐个 get */
    }

    const take = async (scoped) => {
      for (const name of [...wanted]) {
        let definition
        try {
          definition = await skills.get(name, scoped)
        } catch {
          continue
        }
        if (definition === undefined || definition.name !== name) continue
        definitions.set(name, definition)
        wanted.delete(name)
        changed += 1
        await breathe()
      }
    }

    if (wanted.size > 0) await take(options)

    if (changed > 0) definitionRevision += 1
    return changed
  })()

  inflightDefinitions = run
  try {
    return await run
  } finally {
    if (inflightDefinitions === run) inflightDefinitions = null
  }
}

/** 把缓存对齐到「当前 off 名单」：多余的删掉、缺的补上。 */
async function refreshDefinitions(scope, cwd) {
  const startedAt = Date.now()
  const names = new Set(allOffNames())
  for (const name of [...definitions.keys()]) {
    if (names.has(name)) continue
    definitions.delete(name)
    definitionRevision += 1
  }
  const loaded = await loadDefinitionsBatch(scope, [...names], cwd)
  logTiming('host', 'skills-refresh', {
    wanted: names.size,
    loaded,
    cached: definitions.size,
    ms: Date.now() - startedAt,
  })
}

/** 把指定技能的真身读进缓存：会话面板新关掉一个技能时，先有正文才能装影子。 */
async function loadDefinitions(scope, names) {
  return loadDefinitionsBatch(scope, Array.isArray(names) ? names : [], defaultCwdOf(scope))
}

/* ─────────────────────────── 影子安装 ─────────────────────────── */

/** 补读正文并重装影子；并发调用直接复用同一轮。 */
function runRefresh(scope) {
  if (refreshing !== null) return refreshing
  refreshing = refreshDefinitions(scope, defaultCwdOf(scope))
    .then(() => reinstallAll(scope))
    .catch((error) => {
      console.warn('[skill-manager] 补读技能正文失败：', errorMessage(error))
    })
    .finally(() => {
      refreshing = null
    })
  return refreshing
}

function safeDispose(dispose) {
  try {
    dispose?.()
  } catch {
    /* 忽略 */
  }
}

/**
 * 把一个 agent 的可见技能改成「off 名单里的一律 modelInvocable:false」。
 * 必须在 agent 自己的 ctx 上注册，作用域才会落在这一层，从而盖住全局真身。
 * 清理动作挂在插件自己的 ctx 上，插件卸载时 Cordis 会替我们收尾。
 */
function installPolicy(agent) {
  if (disposed) return
  const sessionId = sessionIdOf(agent)
  const agentCtx = agentCtxOf(agent)
  if (sessionId === undefined || agentCtx === undefined) return

  const table = shadowTable()
  const offForAgent = offNamesFor(agent)
  const signature = JSON.stringify({ off: offForAgent, rev: definitionRevision })
  const previous = table.get(sessionId)
  if (previous !== undefined && previous.token === instanceToken && previous.signature === signature) return
  if (previous !== undefined) {
    table.delete(sessionId)
    safeDispose(previous.dispose)
  }
  if (offForAgent.length === 0) return

  const skills = serviceOf(agentCtx, 'skills')
  if (skills === undefined || typeof skills.register !== 'function') return

  const names = offForAgent.filter((name) => definitions.has(name))
  if (names.length === 0) return

  let registered = 0
  const register = () => {
    const disposers = []
    for (const name of names) {
      const definition = definitions.get(name)
      if (definition === undefined) continue
      try {
        disposers.push(skills.register({
          name: definition.name,
          description: definition.description,
          content: definition.content,
          source: definition.source,
          ...definition.whenToUse !== undefined ? { whenToUse: definition.whenToUse } : {},
          ...definition.path !== undefined ? { path: definition.path } : {},
          ...definition.resourceBase !== undefined ? { resourceBase: definition.resourceBase } : {},
          ...definition.metadata !== undefined ? { metadata: definition.metadata } : {},
          invocation: { modelInvocable: false, userInvocable: true },
        }))
        registered += 1
      } catch (error) {
        console.warn(`[skill-manager] 遮盖技能失败 ${name}：`, errorMessage(error))
      }
    }
    return () => {
      for (const disposes of disposers) safeDispose(disposes)
    }
  }

  const owner = ownerCtx !== undefined && typeof ownerCtx.effect === 'function' ? ownerCtx : agentCtx
  applying += 1
  try {
    const dispose = owner.effect(register, 'skill-manager: hidden skills')
    table.set(sessionId, { token: instanceToken, signature, dispose, count: registered })
  } catch (error) {
    console.warn('[skill-manager] 安装会话策略失败：', errorMessage(error))
  } finally {
    applying -= 1
  }
}

function uninstallPolicy(sessionId) {
  const table = shadowTable()
  const previous = table.get(sessionId)
  if (previous === undefined) return
  table.delete(sessionId)
  safeDispose(previous.dispose)
}

/** 重新装一遍所有活着的会话。 */
function reinstallAll(scope) {
  if (disposed || reinstalling) return
  reinstalling = true
  try {
    const agents = serviceOf(scope, 'agents')
    let list = []
    try {
      list = agents === undefined || typeof agents.list !== 'function' ? [] : agents.list()
    } catch {
      list = []
    }
    for (const agent of list) installPolicy(agent)
  } finally {
    reinstalling = false
  }
}

/* ─────────────────────────── 接口数据 ─────────────────────────── */

/**
 * 目录技能挂在 preset 的作用域里（文件系统 provider 就装在那儿），
 * 所以只看全局层会漏掉它们。按每个 preset 的作用域读一遍再合并，
 * 不需要有活着的会话。
 */
async function listPresetSkills(scope, skills, cwd) {
  const presets = serviceOf(scope, 'agentPresets')
  const collected = new Map()
  if (presets === undefined || typeof presets.list !== 'function' || typeof presets.acquireScope !== 'function') {
    return collected
  }
  let rows = []
  try {
    rows = await presets.list()
  } catch (error) {
    console.warn('[skill-manager] 读取预设失败：', errorMessage(error))
    return collected
  }
  for (const preset of rows) {
    let lease
    try {
      lease = await presets.acquireScope(preset.id)
    } catch (error) {
      console.warn(`[skill-manager] 预设 ${preset.id} 作用域不可用：`, errorMessage(error))
      continue
    }
    try {
      const options = cwd === undefined ? { scope: lease.key } : { scope: lease.key, cwd }
      const list = await skills.list(options)
      for (const skill of list) {
        if (skill === null || typeof skill !== 'object' || typeof skill.name !== 'string') continue
        if (!collected.has(skill.name)) collected.set(skill.name, skill)
      }
    } catch (error) {
      console.warn(`[skill-manager] 读取预设 ${preset.id} 技能失败：`, errorMessage(error))
    } finally {
      try {
        await lease[Symbol.asyncDispose]()
      } catch {
        /* 释放失败不影响这一次读取 */
      }
    }
  }
  return collected
}

/** 技能目录按目录扫描现算，缓存只用来挡同一秒内的重复请求。 */
const MERGED_CACHE_TTL_MS = 2_000
let mergedCache = { at: 0, map: new Map() }

async function mergedSkillsOf(scope, cwd) {
  if (mergedCache.map.size > 0 && Date.now() - mergedCache.at < MERGED_CACHE_TTL_MS) return mergedCache.map
  // 只扫私有集目录：官方内置与共享集不进这个面板。
  const merged = await scanSkillRoots()
  mergedCache = { at: Date.now(), map: merged }
  return merged
}

/**
 * 技能被上游改名时（例如 ChatCut 给自家技能加了 chatcut- 前缀），
 * 旧的关闭记录会变成「已移除」。这里按后缀把它们迁到新名字上：
 * 旧名 N 在全量目录里恰好有一个 `*-N`，就认为 N 已改名为它。
 */
function migrateRenamedOffNames(merged) {
  const present = new Set(merged.keys())
  const missing = state.off.filter((name) => !present.has(name))
  if (missing.length === 0) return false
  const renamed = new Map()
  for (const name of missing) {
    const candidates = [...present].filter((key) => key.endsWith(`-${name}`))
    if (candidates.length === 1) renamed.set(name, candidates[0])
  }
  if (renamed.size === 0) return false
  const next = new Set()
  for (const name of state.off) next.add(renamed.get(name) ?? name)
  state.off = [...next].sort()
  void saveState().catch(() => {})
  definitionRevision += 1
  mergedCache = { at: 0, map: new Map() }
  logTiming('host', 'skills-renamed', { count: renamed.size, from: [...renamed.keys()].slice(0, 6) })
  return true
}

/**
 * 目录里已经没有的名字，从关闭名单里清掉：
 * 面板显示的数量必须和文件夹里的技能数一致，旧名字不再保留。
 */
function pruneOffNames(merged) {
  const present = new Set(merged.keys())
  const next = state.off.filter((name) => present.has(name))
  if (next.length === state.off.length) return false
  state.off = next
  void saveState().catch(() => {})
  return true
}

async function catalogOf(scope, cwd, offExtra, onExtra) {
  // 面板 = 私有集目录里的技能（官方内置和共享集不进来）。
  const merged = await mergedSkillsOf(scope, cwd)
  migrateRenamedOffNames(merged)
  pruneOffNames(merged)
  const globalOff = new Set(state.off)
  const extraOff = offExtra instanceof Set ? offExtra : new Set()
  const extraOn = onExtra instanceof Set ? onExtra : new Set()
  /** 全局关掉的默认不可见，除非本会话强行打开；其余只看本会话的 off。 */
  const enabledOf = (name) => (globalOff.has(name) ? extraOn.has(name) : !extraOff.has(name))
  const items = []
  {
    for (const skill of merged.values()) {
      const description = typeof skill.description === 'string' ? skill.description : ''
      items.push({
        name: skill.name,
        description,
        label: SKILLS_ZH[skill.name] ?? '',
        whenToUse: typeof skill.whenToUse === 'string' ? skill.whenToUse : '',
        group: classify(skill),
        source: typeof skill.source === 'string' ? skill.source : '',
        provider: typeof skill.provider === 'string' ? skill.provider : '',
        path: typeof skill.path === 'string' ? skill.path : '',
        enabled: enabledOf(skill.name),
        globalHidden: globalOff.has(skill.name),
        forced: globalOff.has(skill.name) && extraOn.has(skill.name),
        missing: false,
      })
    }
  }
  items.sort((left, right) => {
    if (left.group !== right.group) return left.group === 'official' ? -1 : 1
    return left.name < right.name ? -1 : left.name > right.name ? 1 : 0
  })
  const enabledCount = items.filter((item) => item.enabled).length
  const agents = serviceOf(scope, 'agents')
  let live = 0
  try {
    live = agents === undefined || typeof agents.list !== 'function' ? 0 : agents.list().length
  } catch {
    live = 0
  }
  const table = shadowTable()
  return {
    items,
    stats: {
      total: items.length,
      enabled: enabledCount,
      disabled: items.length - enabledCount,
      official: items.filter((item) => item.group === 'official').length,
      thirdparty: items.filter((item) => item.group === 'thirdparty').length,
      live,
      applied: table.size,
      shadows: [...table.values()].reduce((total, entry) => total + entry.count, 0),
    },
  }
}

async function payloadOf(scope, cwd, offExtra, onExtra) {
  const { items, stats } = await catalogOf(scope, cwd, offExtra, onExtra)
  return { ok: true, cwd: cwd ?? null, stats, items }
}

/* ─────────────────────────── 插件入口 ─────────────────────────── */

export function applySkills(ctx, incomingHooks = {}) {
  hooks = incomingHooks !== null && typeof incomingHooks === 'object' ? incomingHooks : {}
  ownerCtx = ctx
  disposed = false

  // 进程没有重启时，上一代模块可能留下影子：先清干净，再按当前状态重装。
  for (const [sessionId, entry] of [...shadowTable().entries()]) {
    if (entry.token !== instanceToken) uninstallPolicy(sessionId)
  }

  ready = (async () => {
    await loadState()
    // 没有任何活着的会话时，不必预读技能正文：等第一个会话出现再按需读。
    const agents = serviceOf(ctx, 'agents')
    let live = 0
    try {
      live = agents === undefined || typeof agents.list !== 'function' ? 0 : agents.list().length
    } catch {
      live = 0
    }
    // 技能正文改为「会话出现时按需读 + 路径索引缓存」，启动阶段不再预读。
  })()

  // 新会话一出现：先把它要关的技能正文读好，再装影子，赶在第一条目录消息之前。
  ctx.on('agent/created', (payload) => {
    const agent = payload !== null && typeof payload === 'object' && payload.agent !== undefined ? payload.agent : payload
    void ready.then(async () => {
      try {
        const names = offNamesFor(agent)
        if (names.some((name) => !definitions.has(name))) {
          const startedAt = Date.now()
          await loadDefinitionsBatch(ctx, names, defaultCwdOf(ctx))
          logTiming('host', 'agent-skill-load', { names: names.length, ms: Date.now() - startedAt })
        }
        installPolicy(agent)
      } catch (error) {
        console.warn('[skill-manager] 新会话装策略失败：', errorMessage(error))
      }
    })
  })

  // 技能目录变了（磁盘改动、插件增删）：刷新正文，再把所有会话的签名推进一格。
  // 注意：我们自己的 register 也会发 skills/change，必须靠 applying 挡回去，并且合并多次变更。
  ctx.on('skills/change', () => {
    mergedCache = { at: 0, map: new Map() }
    if (disposed || applying > 0 || refreshTimer !== null) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      if (disposed || applying > 0) return
      void ready.then(() => {
        if (disposed) return
        void runRefresh(ctx)
      })
    }, 400)
  })

  ctx.effect(() => () => {
    disposed = true
    if (refreshTimer !== null) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
    for (const [sessionId, entry] of [...shadowTable().entries()]) {
      if (entry.token === instanceToken) uninstallPolicy(sessionId)
    }
  }, 'skill-manager: teardown')

  ctx.inject(['webServer'], (scope) => {
    const webServer = serviceOf(scope, 'webServer')
    if (webServer === undefined) {
      console.warn('[三头六臂·技能] webServer 不可用，技能页未启动')
      return
    }

    const handle = (req, res, run) => {
      Promise.resolve()
        .then(() => run())
        .catch((error) => {
          try {
            sendJson(res, 500, { ok: false, reason: errorMessage(error) })
          } catch {
            /* 响应已经发出去就算了 */
          }
        })
    }

    const cwdOf = (req) => {
      const fromQuery = String(queryOf(req).get('cwd') ?? '').trim()
      if (fromQuery !== '') return fromQuery
      return defaultCwdOf(scope)
    }

    const disposers = []

    scope.effect(() => {
      disposers.push(webServer.register({
        kind: 'exact',
        path: ROUTE_LIST,
        handler: (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            sendJson(res, 405, { ok: false, reason: 'method-not-allowed' }, { allow: 'GET, HEAD' })
            return
          }
          handle(req, res, async () => {
            await ready
            sendJson(res, 200, await payloadOf(scope, cwdOf(req)))
          })
        },
      }))

      disposers.push(webServer.register({
        kind: 'exact',
        path: ROUTE_TOGGLE,
        handler: (req, res) => {
          if (requireJsonPost(req, res)) return
          handle(req, res, async () => {
            const body = await readJsonBody(req)
            // 单个（name）或整组（names）都走同一条路径：一次写盘、一次重装影子。
            const names = Array.isArray(body?.names)
              ? [...new Set(body.names.map((item) => String(item ?? '').trim()).filter((item) => item !== ''))]
              : [String(body?.name ?? '').trim()]
            if (names.length === 0 || names.some((item) => !NAME_RE.test(item))) {
              sendJson(res, 400, { ok: false, reason: 'bad-name' })
              return
            }
            if (typeof body?.enabled !== 'boolean' && body?.enabled !== '1' && body?.enabled !== '0') {
              sendJson(res, 400, { ok: false, reason: 'bad-enabled' })
              return
            }
            const enabled = body.enabled === true || body.enabled === '1'
            await ready

            if (!enabled) {
              // 先把真身读进缓存，再装影子；顺序反了会把自己盖上。
              // 走批量读（目录扫描优先），不要为了一个名字去租预设作用域。
              await loadDefinitionsBatch(scope, names, cwdOf(req))
              const missing = names.find((name) => definitions.get(name) === undefined)
              if (missing !== undefined) {
                sendJson(res, 200, { ok: false, reason: 'skill-not-found', name: missing })
                return
              }
              definitionRevision += 1
              state.off = [...new Set([...state.off, ...names])].sort()
            } else {
              for (const name of names) definitions.delete(name)
              definitionRevision += 1
              const drop = new Set(names)
              state.off = state.off.filter((item) => !drop.has(item))
            }
            await saveState()

            applying += 1
            try {
              reinstallAll(scope)
            } finally {
              applying -= 1
            }
            sendJson(res, 200, await payloadOf(scope, cwdOf(req)))
          })
        },
      }))

      console.log('[三头六臂·技能] 接口已就绪')
      return () => {
        for (const dispose of disposers) safeDispose(dispose)
      }
    }, '三头六臂·技能: routes')
  })

  // 插件启动前就活着的会话，也要补装（正文走路径索引，第二次启动起很快）。
  void ready.then(() => runRefresh(ctx)).catch(() => {})

  return {
    /** 会话策略改动后重装所有会话的影子。 */
    resync() {
      applying += 1
      try {
        reinstallAll(ctx)
      } finally {
        applying -= 1
      }
    },
    /** 先把真身读进缓存，再让 resync 装影子。 */
    async ensureDefinitions(names) {
      await ready
      await loadDefinitions(ctx, Array.isArray(names) ? names : [])
    },
    /** 会话面板的技能目录：offExtra 是这一会话关掉的，onExtra 是强行打开的。 */
    async catalog(offExtra, onExtra) {
      await ready
      return payloadOf(ctx, defaultCwdOf(ctx), offExtra, onExtra)
    },
  }
}
