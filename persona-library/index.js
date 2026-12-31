/**
 * 人格库（persona-library）—— Host 半。
 *
 * 把人格从预设里拆出来：
 *   - 人格正文存放在 `~/.dsh/persona-library/library.json`，界面与命令读写它；
 *   - 在挂载作用域内注册 `deployment:persona-prefix` / `deployment:persona-suffix`
 *     两个段落，每次组装提示词时按「当前会话选的人格」返回正文；
 *   - 每个会话切换人格时往会话日志追加一条 `plugin:persona-library/selected`
 *     事件，再由同名投影折叠成「当前会话选的人格」，所以恢复、fork 都能还原；
 *   - 通过 GET 路由给界面提供读写接口（宿主 webServer 只接受 GET/HEAD）。
 *
 * 这个插件必须挂在预设内部（与官方 dsh-persona 同样的 scope 约束）：全局挂载会
 * 与提示词注册表自己的默认人格段落撞名。apply() 内所有异常都要吞掉并记日志，
 * 否则会拖垮整个预设的初始化。
 */
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const name = 'persona-library'
export const inject = ['systemPrompt', 'sessionProjections']

export const PERSONA_PREFIX_SECTION = 'deployment:persona-prefix'
export const PERSONA_SUFFIX_SECTION = 'deployment:persona-suffix'
export const SELECTION_EVENT_TYPE = 'plugin:persona-library/selected'
export const PROJECTION_KEY = 'persona'

const LOG_PREFIX = '[persona-library] '

/** 所有人格共用的「大模型执行过程优化」规则：人格打开对应开关时追加到后缀末尾。 */
export const DEFAULT_EXECUTION_RULES = `一条消息里发多个互不依赖的调用。判据：后一个不需要前一个的结果。典型场景：读多个文件、查多处信息、改同一文件的多处。

读写文件用 read / edit / glob / grep。禁止用 pwsh 的 Get-Content、Set-Content、Select-String 读写文件内容。

一轮里连续 20 次调用还没有结论时，先停下来汇总一次：已知什么、还差什么、下一步做哪件。

要读很多文件、查很多方向才有结论（彼此独立、能并行）就派子代理，主会话只收结论；写代码、改同一批文件、有先后依赖的活自己做，不要拆。

超过三步的活，先 todo_write 列 3–7 条，只留一条进行中；做完一步就更新，清空即交付。
问答、解释、闲聊不需要清单，直接回答。
同一件事连续两次失败，换办法或问我，不要第三次硬试。`

/** 首次运行时写入的「通用」人格：原预设 office 里的人格正文（执行优化规则另存共用块）。 */
const SEED_PERSONA = {
  id: 'general',
  name: '通用',
  prefix: `你是 {{model}}，全能工作助理，杂活和插件开发都接；准确、利落，不写废话。

做 DSH 插件、改 DSH 配置这类活时，先读本机已安装的包与源码，再看文档，最后才问用户——不要凭印象讲 DSH 的能力。`,
  suffix: '',
  complete: false,
  includeRuntimeContext: true,
  includeExecutionRules: true,
}

/** 人格库目录：允许用环境变量覆盖，测试用。 */
export function libraryDir() {
  const override = process.env.PERSONA_LIBRARY_DIR
  if (typeof override === 'string' && override.trim() !== '') return resolve(override.trim())
  return join(homedir(), '.dsh', 'persona-library')
}

export function libraryPath() {
  return join(libraryDir(), 'library.json')
}

/** 内置默认人格库（只有一套「通用」）。 */
export function defaultLibrary() {
  return {
    version: 1,
    defaultPersona: SEED_PERSONA.id,
    executionRules: DEFAULT_EXECUTION_RULES,
    personas: [{ ...SEED_PERSONA }],
  }
}

function cleanText(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n') : ''
}

/** 把磁盘上的原始数据整理成合法的人格库，保证至少有一套。 */
export function normalizeLibrary(raw) {
  const list = []
  const usedIds = new Set()
  const source = Array.isArray(raw?.personas) ? raw.personas : []
  source.forEach((item, index) => {
    if (item === null || typeof item !== 'object') return
    let id = typeof item.id === 'string' ? item.id.trim() : ''
    const name = typeof item.name === 'string' && item.name.trim() !== '' ? item.name.trim() : (id || `人格${index + 1}`)
    if (id === '') id = `persona-${index + 1}`
    let unique = id
    let n = 2
    while (usedIds.has(unique)) {
      unique = `${id}-${n}`
      n += 1
    }
    usedIds.add(unique)
    list.push({
      id: unique,
      name,
      prefix: cleanText(item.prefix),
      suffix: cleanText(item.suffix),
      complete: item.complete === true,
      includeRuntimeContext: item.includeRuntimeContext !== false,
      includeExecutionRules: item.includeExecutionRules === true,
    })
  })
  if (list.length === 0) return defaultLibrary()
  const wanted = typeof raw?.defaultPersona === 'string' ? raw.defaultPersona.trim() : ''
  const defaultHit = list.find(persona => persona.id === wanted) ?? list.find(persona => persona.name === wanted)
  return {
    version: 1,
    defaultPersona: defaultHit !== undefined ? defaultHit.id : list[0].id,
    executionRules: typeof raw?.executionRules === 'string'
      ? cleanText(raw.executionRules)
      : DEFAULT_EXECUTION_RULES,
    personas: list,
  }
}

let cache = { path: '', mtimeMs: -1, size: -1, library: null }
let warnedMissingFile = false

/**
 * 读人格库（按 mtime 缓存，改完下一次组装即生效）。
 * 文件不存在时创建内置默认库；内容坏了先备份再重建，绝不静默覆盖。
 */
export function loadLibrary({ create = true, onWarn } = {}) {
  const path = libraryPath()
  let stat
  try {
    stat = statSync(path)
  } catch {
    stat = undefined
  }
  if (stat !== undefined && cache.path === path && cache.mtimeMs === stat.mtimeMs && cache.size === stat.size) {
    return cache.library
  }
  if (stat === undefined) {
    const lib = defaultLibrary()
    if (create) {
      try {
        saveLibrary(lib)
        if (!warnedMissingFile) {
          warnedMissingFile = true
          onWarn?.(`人格库文件不存在，已按内置默认库创建：${path}`)
        }
      } catch (error) {
        onWarn?.(`创建人格库文件失败（继续使用内置默认库）：${errorMessage(error)}`)
      }
    }
    return lib
  }
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'))
    const lib = normalizeLibrary(raw)
    cache = { path, mtimeMs: stat.mtimeMs, size: stat.size, library: lib }
    return lib
  } catch (error) {
    const backup = `${path}.bad-${Date.now()}`
    try {
      renameSync(path, backup)
      onWarn?.(`人格库文件无法解析，已备份到 ${backup}，并重建默认库：${errorMessage(error)}`)
    } catch (renameError) {
      onWarn?.(`人格库文件无法解析且备份失败，使用内置默认库：${errorMessage(renameError)}`)
      return defaultLibrary()
    }
    const lib = defaultLibrary()
    try {
      saveLibrary(lib)
    } catch {
      /* 保存失败就用内存里的默认库 */
    }
    return lib
  }
}

/** 原子写人格库并清掉缓存。 */
export function saveLibrary(library) {
  const path = libraryPath()
  const lib = normalizeLibrary(library)
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  try {
    writeFileSync(tmp, `${JSON.stringify(lib, null, 2)}\n`, 'utf8')
    renameSync(tmp, path)
  } catch (error) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      /* 忽略清理失败 */
    }
    throw error
  }
  try {
    const stat = statSync(path)
    cache = { path, mtimeMs: stat.mtimeMs, size: stat.size, library: lib }
  } catch {
    cache = { path: '', mtimeMs: -1, size: -1, library: null }
  }
  return lib
}

/** 写串行化：避免两个请求各自基于旧快照写回。 */
let writeChain = Promise.resolve()
export function withLibraryLock(fn) {
  const run = writeChain.then(fn, fn)
  writeChain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

/** 按编号或名称找人格式。 */
export function findPersona(library, key) {
  const text = typeof key === 'string' ? key.trim() : ''
  if (text === '') return undefined
  return library.personas.find(persona => persona.id === text) ?? library.personas.find(persona => persona.name === text)
}

/** 默认人格：预设配置的 defaultPersona → 人格库的 defaultPersona → 第一套。 */
export function pickDefaultPersona(library, presetDefault = '') {
  return findPersona(library, presetDefault)
    ?? findPersona(library, library.defaultPersona)
    ?? library.personas[0]
}

/**
 * 解析某个会话最终使用的人格。
 * 选到不存在的编号不抛错：回落到默认人格，并回调 onWarn 记一行警告。
 */
export function resolvePersona(library, { presetDefault = '', selectedId = '', onWarn } = {}) {
  const selectedKey = typeof selectedId === 'string' ? selectedId.trim() : ''
  if (selectedKey !== '') {
    const hit = findPersona(library, selectedKey)
    if (hit !== undefined) return { persona: hit, selectedId: hit.id, missing: '', fellBack: false }
    onWarn?.(`人格 ${JSON.stringify(selectedKey)} 不存在，回落到默认人格`)
  }
  const presetKey = typeof presetDefault === 'string' ? presetDefault.trim() : ''
  let fallback = findPersona(library, presetKey)
  if (fallback === undefined && presetKey !== '') {
    onWarn?.(`默认人格 ${JSON.stringify(presetKey)} 不存在，改用人格库默认人格`)
  }
  if (fallback === undefined) fallback = pickDefaultPersona(library, '')
  return { persona: fallback, selectedId: null, missing: selectedKey, fellBack: selectedKey !== '' }
}

/** 投影状态：{ selected: 人格编号 | null }。 */
export function applySelectionEvent(state, event) {
  if (event === null || typeof event !== 'object' || event.type !== SELECTION_EVENT_TYPE) return state
  const id = event.data !== null && typeof event.data === 'object' && typeof event.data.persona === 'string' && event.data.persona.trim() !== ''
    ? event.data.persona.trim()
    : null
  const previous = state !== null && typeof state === 'object' && typeof state.selected === 'string' ? state.selected : null
  if (previous === id) return state
  return { selected: id }
}

/** 注册到 sessionProjections 的投影定义（纯 host 单元，不需要 wire）。 */
export function createPersonaProjectionDefinition() {
  return {
    key: PROJECTION_KEY,
    stateVersion: 1,
    stateSchema: {
      parse(value) {
        if (value !== null && typeof value === 'object' && (value.selected === null || typeof value.selected === 'string')) {
          return { selected: value.selected }
        }
        throw new Error('invalid persona-library projection state')
      },
    },
    init: () => ({ selected: null }),
    apply: (state, event) => applySelectionEvent(state, event),
  }
}

/* ───────────────────────── 追加会话日志事件 ───────────────────────── */

let appendPluginRecordImpl = null
let appendModulePromise = null

/** 测试用：直接注入 appendPluginRecord 的替身。 */
export function __setAppendPluginRecordForTest(fn) {
  appendPluginRecordImpl = fn
  appendModulePromise = null
}

function appendCandidateSpecifiers() {
  const list = []
  const resourcesCandidates = []
  if (typeof process.resourcesPath === 'string' && process.resourcesPath !== '') {
    resourcesCandidates.push(process.resourcesPath)
  }
  // 兜底：从可执行文件位置推 resources 目录（Electron 作为 Node 运行时 resourcesPath 一般存在）。
  if (typeof process.execPath === 'string' && process.execPath !== '') {
    resourcesCandidates.push(join(dirname(process.execPath), 'resources'))
  }
  // 官方包在新版把 Session / appendPluginRecord 从 dsh-session 移到了 dsh-session-store；
  // 两个包名都试，优先当前版本。
  const packageNames = ['dsh-session-store', 'dsh-session']
  for (const packageName of packageNames) {
    for (const resources of resourcesCandidates) {
      list.push(pathToFileURL(join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', packageName, 'lib', 'index.js')).href)
      list.push(pathToFileURL(join(resources, 'app.asar.unpacked', 'dsh', 'node_modules', '@deepseek-ai', packageName, 'lib', 'index.js')).href)
    }
  }
  for (const packageName of packageNames) list.push(`@deepseek-ai/${packageName}`)
  return list
}

function pickAppendPluginRecord(mod) {
  if (mod === null || mod === undefined) return null
  if (typeof mod.appendPluginRecord === 'function') return mod.appendPluginRecord
  if (mod.default !== null && mod.default !== undefined && typeof mod.default.appendPluginRecord === 'function') {
    return mod.default.appendPluginRecord
  }
  return null
}

/**
 * 取官方 appendPluginRecord：外部插件写会话日志必须走它（事件带 ignorable 标记，
 * 恢复时才会被保留；裸追加未知事件类型会让整个会话在下次启动时拒绝恢复）。
 */
export async function loadAppendPluginRecord() {
  if (typeof appendPluginRecordImpl === 'function') return appendPluginRecordImpl
  if (appendModulePromise !== null) return appendModulePromise
  appendModulePromise = (async () => {
    for (const spec of appendCandidateSpecifiers()) {
      try {
        const mod = await import(spec)
        const fn = pickAppendPluginRecord(mod)
        if (fn !== null) {
          appendPluginRecordImpl = fn
          return appendPluginRecordImpl
        }
      } catch {
        /* 试下一个候选 */
      }
    }
    return null
  })()
  const result = await appendModulePromise
  if (result === null) appendModulePromise = null // 失败不永久缓存，后续可重试
  return result
}

/**
 * 往会话日志追加一条人格选择事件。
 * 只走官方 appendPluginRecord：拿不到它、或它抛错时绝不裸写 session.append
 * （裸追加的未知事件没有 ignorable 标记，会让整个会话下次启动时拒绝加载）。
 * @returns {{ok: true, seq: number} | {ok: false, reason: string}}
 */
export function appendSelectionEvent(session, personaId, logger) {
  if (typeof appendPluginRecordImpl !== 'function') {
    const reason = '拿不到官方写入接口 appendPluginRecord（拒绝裸写会话日志）'
    logger?.warn?.(`${LOG_PREFIX}${reason}`)
    return { ok: false, reason }
  }
  try {
    const seq = appendPluginRecordImpl(session, SELECTION_EVENT_TYPE, { persona: personaId })
    return { ok: true, seq }
  } catch (error) {
    const reason = errorMessage(error)
    logger?.warn?.(`${LOG_PREFIX}写入会话日志失败，本次未切换：${reason}`)
    return { ok: false, reason }
  }
}

/* ───────────────────────── 小工具 ───────────────────────── */

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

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

function queryOf(req) {
  try {
    return new URL(req.url ?? '/', 'http://localhost').searchParams
  } catch {
    return new URLSearchParams()
  }
}

function parseBool(value, fallback) {
  if (value === null || value === undefined) return fallback
  const text = String(value).trim().toLowerCase()
  if (text === '1' || text === 'true' || text === 'yes' || text === 'on') return true
  if (text === '0' || text === 'false' || text === 'no' || text === 'off') return false
  return fallback
}

function newPersonaId(existing) {
  const used = new Set(existing.map(persona => persona.id))
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const id = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    if (!used.has(id)) return id
  }
  return `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

const warnTimes = new Map()
function warnThrottled(key, logger, message) {
  const now = Date.now()
  const last = warnTimes.get(key)
  if (last !== undefined && now - last < 60000) return
  if (warnTimes.size > 500) warnTimes.clear()
  warnTimes.set(key, now)
  const line = `${LOG_PREFIX}${message}`
  if (typeof logger?.warn === 'function') logger.warn(line)
  else console.warn(line)
}

function logLine(logger, message) {
  const line = `${LOG_PREFIX}${message}`
  if (typeof logger?.info === 'function') logger.info(line)
  else console.log(line)
}

/* ───────────────────────── 运行时实例登记 ───────────────────────── */

/** 同一进程里若多个预设都挂了这个插件，路由共用一份，取最近活跃的实例。 */
const instances = []
let activeRuntime

function currentRuntime() {
  return activeRuntime
}

let routesRegistered = false

/* ───────────────────────── 插件主体 ───────────────────────── */

export async function apply(ctx, config = {}) {
  try {
    await start(ctx, config)
  } catch (error) {
    const line = `${LOG_PREFIX}启动失败（人格库未生效，预设继续运行）：${errorMessage(error)}`
    if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(line)
    else console.warn(line)
  }
}

async function start(ctx, config) {
  const presetDefault = typeof config?.defaultPersona === 'string' ? config.defaultPersona.trim() : ''
  const logger = ctx.logger

  let projectionHandle
  try {
    projectionHandle = await ctx.sessionProjections.register(createPersonaProjectionDefinition())
  } catch (error) {
    warnThrottled('projection', logger, `会话人格投影注册失败（仍按默认人格工作）：${errorMessage(error)}`)
  }

  // 拿 appendPluginRecord，供命令与路由写会话日志。
  try {
    const fn = await loadAppendPluginRecord()
    if (typeof fn !== 'function') {
      warnThrottled('append-loader', logger, '未找到 appendPluginRecord（人格切换会被拒绝，不会裸写会话日志）')
    }
  } catch {
    /* 警告已在内部吞掉 */
  }

  let libraryWarning = false
  const readLib = (onWarn) => loadLibrary({
    create: true,
    onWarn: (message) => {
      if (!libraryWarning) {
        libraryWarning = true
        onWarn?.(message)
      }
    },
  })

  function selectedIdOf(session) {
    if (projectionHandle === undefined || session === undefined || session === null) return ''
    try {
      const state = projectionHandle.stateOf(session)
      return state !== null && typeof state === 'object' && typeof state.selected === 'string' ? state.selected : ''
    } catch {
      return ''
    }
  }

  function personaFor(session) {
    let lib
    try {
      lib = readLib((message) => logLine(logger, message))
    } catch (error) {
      warnThrottled('library-read', logger, `读取人格库失败，使用内置默认库：${errorMessage(error)}`)
      lib = defaultLibrary()
    }
    const selectedId = selectedIdOf(session)
    const sessionLabel = session?.id !== undefined ? String(session.id) : 'unknown'
    return {
      ...resolvePersona(lib, {
        presetDefault,
        selectedId,
        onWarn: (message) => warnThrottled(`${sessionLabel}:${selectedId}:${message}`, logger, `会话 ${sessionLabel}：${message}`),
      }),
      library: lib,
    }
  }

  const sectionText = (which) => (context) => {
    try {
      const session = context?.agent?.session
      const resolved = personaFor(session)
      const persona = resolved.persona
      if (persona === undefined) return ''
      if (which === 'prefix') {
        const parts = []
        if (persona.prefix !== '') parts.push(persona.prefix)
        if (persona.includeExecutionRules === true) {
          const shared = typeof resolved.library?.executionRules === 'string' ? resolved.library.executionRules.trim() : ''
          if (shared !== '') parts.push(shared)
        }
        return parts.join('\n\n')
      }
      return persona.suffix
    } catch (error) {
      warnThrottled('section-text', logger, `组装人格段落失败，使用空文本：${errorMessage(error)}`)
      return ''
    }
  }

  // 同一份包会挂两处：
  //   · 预设内部那一行（默认角色）：注册人格段落、装配瀑布、/persona 命令；
  //   · profile 顶层的界面宿主（config.interfaceOnly: true）：只负责投影与 HTTP 接口。
  // 客户端界面只认 profile 顶层条目的包，所以必须有顶层宿主；但人格段落绝不能挂到
  // 全局（会与提示词注册表自己的默认人格段落同名），因此宿主不注册段落。
  const interfaceOnly = config?.interfaceOnly === true
  let sectionsActive = false
  if (!interfaceOnly) {
    try {
      ctx.effect(() => ctx.systemPrompt.section({
        name: PERSONA_PREFIX_SECTION,
        order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
        text: sectionText('prefix'),
      }), 'persona-library: prefix section')
      ctx.effect(() => ctx.systemPrompt.section({
        name: PERSONA_SUFFIX_SECTION,
        order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX'),
        text: sectionText('suffix'),
      }), 'persona-library: suffix section')
      sectionsActive = true
    } catch (error) {
      warnThrottled('sections', logger, `注册人格段落失败（本实例只提供界面与接口）：${errorMessage(error)}`)
    }
  }

  // complete / includeRuntimeContext 要按会话变化，静态注册表达不了，走装配瀑布。
  if (sectionsActive) {
    ctx.on('system-prompt/assemble', async (assembly, context, next) => {
      const result = await next()
      try {
        // 0.4 的 AssembleContext 正式字段是 session；旧宿主仍可能只把 agent 挂在 context 上。
        const session = context?.session ?? context?.agent?.session
        const persona = personaFor(session).persona
        if (persona === undefined || persona === null) return result
        let sections = result.sections
        let contexts = result.contexts
        let changed = false
        if (persona.complete === true) {
          const prefix = result.sections.find(section => section.name === PERSONA_PREFIX_SECTION)
          if (prefix !== undefined) {
            sections = [prefix]
            changed = true
          }
        }
        if (persona.includeRuntimeContext === false) {
          // 只保留必需的运行时上下文：注册表在 refreshContext 时会自动补回 required 项。
          if (contexts.length > 0) {
            contexts = []
            changed = true
          }
        }
        if (!changed) return result
        return { ...result, sections, contexts }
      } catch (error) {
        warnThrottled('assemble', logger, `装配时应用人格开关失败：${errorMessage(error)}`)
        return result
      }
    })
  }

  const instance = { ctx, logger, presetDefault, get projectionHandle() { return projectionHandle } }
  instances.push(instance)
  activeRuntime = instance
  ctx.effect(() => () => {
    const index = instances.indexOf(instance)
    if (index >= 0) instances.splice(index, 1)
    if (activeRuntime === instance) activeRuntime = instances[instances.length - 1]
  }, 'persona-library: instance')

  // ── 命令 /persona ──────────────────────────────────────────────
  if (sectionsActive) {
    try {
    ctx.inject(['commands'], (scope) => {
      scope.commands.register({
        definitionId: '@local/persona-library',
        name: 'persona',
        description: '查看或切换当前会话的人格',
        input: { hint: '[人格名称]', attachments: false },
        handler: ({ agent, rawInput }) => {
          try {
            const lib = readLib((message) => logLine(logger, message))
            const arg = String(rawInput ?? '').trim()
            const session = agent?.session
            const current = personaFor(session)
            if (arg === '') {
              const lines = lib.personas.map(persona => {
                const mark = current.persona !== undefined && persona.id === current.persona.id ? '（当前）' : ''
                const def = persona.id === lib.defaultPersona ? '（默认）' : ''
                return `- ${persona.name}${def}${mark}`
              })
              return { kind: 'success', text: `人格库：\n${lines.join('\n')}\n用 /persona 名称 切换当前会话。` }
            }
            const hit = findPersona(lib, arg)
            if (hit === undefined) {
              return { kind: 'error', text: `人格库：找不到人格「${arg}」。可选：${lib.personas.map(p => p.name).join('、')}` }
            }
            if (session === undefined) return { kind: 'error', text: '人格库：当前没有可切换的会话。' }
            const before = current.persona?.id ?? ''
            const result = appendSelectionEvent(session, hit.id, logger)
            if (!result.ok) {
              return { kind: 'error', text: `人格库：无法写入会话日志，本次未切换（原因：${result.reason}）` }
            }
            logLine(logger, `命令切换人格：会话 ${session.id} ${before || '(默认)'} -> ${hit.id} seq=${result.seq}`)
            return { kind: 'success', text: `已切换人格：${hit.name}（下一轮生效）` }
          } catch (error) {
            return { kind: 'error', text: `人格库操作失败：${errorMessage(error)}` }
          }
        },
      })
    })
    } catch (error) {
      warnThrottled('command', logger, `注册 /persona 命令失败：${errorMessage(error)}`)
    }
  } else {
    logLine(logger, `当前实例为界面宿主（interfaceOnly=${interfaceOnly}），不注册人格段落与 /persona 命令`)
  }

  // ── 路由（GET）────────────────────────────────────────────────
  try {
    ctx.inject(['webServer'], (scope) => {
      const webServer = typeof scope.get === 'function' ? scope.get('webServer') : undefined
      if (webServer === undefined) {
        warnThrottled('webserver', logger, 'webServer 不可用，人格库界面接口未启动')
        return
      }
      if (routesRegistered) return

      const guard = (req, res, { write = false } = {}) => {
        if (!isLoopbackHost(req.headers?.host)) {
          sendJson(res, 403, { ok: false, reason: 'forbidden-host' })
          return false
        }
        if (write && req.headers?.['x-dsh-client'] !== '1') {
          sendJson(res, 400, { ok: false, reason: 'missing-client-header' })
          return false
        }
        return true
      }
      const wrap = (handler) => async (req, res) => {
        try {
          await handler(req, res)
        } catch (error) {
          if (typeof logger?.warn === 'function') logger.warn(`${LOG_PREFIX}接口处理失败：${errorMessage(error)}`)
          if (!res.headersSent) sendJson(res, 500, { ok: false, reason: '服务端错误' })
        }
      }
      const lookupSession = (sessionId) => {
        try {
          const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
          if (sessions === undefined || sessions === null || typeof sessions.get !== 'function') return undefined
          const id = String(sessionId ?? '').trim()
          if (id === '') return undefined
          return sessions.get(id) ?? sessions.get(id.startsWith('session-') ? id : `session-${id}`)
        } catch {
          return undefined
        }
      }
      const readForWarning = (onWarn) => {
        try {
          return loadLibrary({ create: true, onWarn })
        } catch {
          return defaultLibrary()
        }
      }

      const disposers = []
      const dispose = () => {
        for (const off of disposers) {
          try {
            off?.()
          } catch {
            /* 忽略 */
          }
        }
        routesRegistered = false
      }
      scope.effect(() => dispose, 'persona-library: routes')

      /* 列出人格库 */
      disposers.push(webServer.register({
        kind: 'exact',
        path: '/persona-library/library',
        handler: wrap(async (req, res) => {
          if (!guard(req, res)) return
          const runtime = currentRuntime()
          const lib = readForWarning((message) => logLine(logger, message))
          const effectiveDefault = pickDefaultPersona(lib, runtime?.presetDefault ?? '')
          sendJson(res, 200, {
            ok: true,
            path: libraryPath(),
            library: lib,
            defaultPersona: effectiveDefault?.id ?? '',
            libraryDefault: lib.defaultPersona,
            presetDefault: runtime?.presetDefault ?? '',
          })
        }),
      }))

      /* 新建 / 编辑人格 */
      disposers.push(webServer.register({
        kind: 'exact',
        path: '/persona-library/save',
        handler: wrap(async (req, res) => {
          if (!guard(req, res, { write: true })) return
          const params = queryOf(req)
          await withLibraryLock(async () => {
            const lib = readForWarning((message) => logLine(logger, message))
            const rawId = String(params.get('id') ?? '').trim()
            const name = String(params.get('name') ?? '').trim()
            if (name === '') {
              sendJson(res, 400, { ok: false, reason: '名称不能为空' })
              return
            }
            const others = lib.personas.filter(persona => persona.id !== rawId)
            if (others.some(persona => persona.name === name)) {
              sendJson(res, 409, { ok: false, reason: '已存在同名人格' })
              return
            }
            const existing = rawId === '' ? undefined : lib.personas.find(persona => persona.id === rawId)
            const id = existing !== undefined ? existing.id : newPersonaId(lib.personas)
            const nextPersona = {
              id,
              name,
              prefix: cleanText(params.get('prefix') ?? existing?.prefix ?? ''),
              suffix: cleanText(params.get('suffix') ?? existing?.suffix ?? ''),
              complete: parseBool(params.get('complete'), existing?.complete ?? false),
              includeRuntimeContext: parseBool(params.get('includeRuntimeContext'), existing?.includeRuntimeContext ?? true),
              includeExecutionRules: parseBool(params.get('includeExecutionRules'), existing?.includeExecutionRules ?? false),
            }
            const personas = existing !== undefined
              ? lib.personas.map(persona => persona.id === existing.id ? nextPersona : persona)
              : [...lib.personas, nextPersona]
            const saved = saveLibrary({ ...lib, personas })
            logLine(logger, `保存人格 ${saved.personas.find(p => p.id === id)?.name ?? id}（id=${id}）`)
            sendJson(res, 200, { ok: true, id, library: saved })
          })
        }),
      }))

      /* 保存共用的大模型执行过程优化描述 */
      disposers.push(webServer.register({
        kind: 'exact',
        path: '/persona-library/save-execution',
        handler: wrap(async (req, res) => {
          if (!guard(req, res, { write: true })) return
          const rawText = queryOf(req).get('text')
          if (rawText === null) {
            sendJson(res, 400, { ok: false, reason: '缺少 text' })
            return
          }
          await withLibraryLock(async () => {
            const lib = readForWarning((message) => logLine(logger, message))
            const saved = saveLibrary({ ...lib, executionRules: cleanText(rawText) })
            logLine(logger, `保存执行过程优化描述（${saved.executionRules.length} 字）`)
            sendJson(res, 200, { ok: true, library: saved })
          })
        }),
      }))

      /* 删除人格（至少保留一套） */
      disposers.push(webServer.register({
        kind: 'exact',
        path: '/persona-library/delete',
        handler: wrap(async (req, res) => {
          if (!guard(req, res, { write: true })) return
          const wanted = String(queryOf(req).get('id') ?? '').trim()
          await withLibraryLock(async () => {
            const lib = readForWarning((message) => logLine(logger, message))
            const target = findPersona(lib, wanted)
            if (target === undefined) {
              sendJson(res, 404, { ok: false, reason: '人格不存在' })
              return
            }
            if (lib.personas.length <= 1) {
              sendJson(res, 400, { ok: false, reason: '至少保留一套人格' })
              return
            }
            const personas = lib.personas.filter(persona => persona.id !== target.id)
            const defaultPersona = lib.defaultPersona === target.id ? personas[0].id : lib.defaultPersona
            const saved = saveLibrary({ ...lib, defaultPersona, personas })
            logLine(logger, `删除人格 ${target.name}（id=${target.id}）`)
            sendJson(res, 200, { ok: true, library: saved })
          })
        }),
      }))

      /* 设为默认 */
      disposers.push(webServer.register({
        kind: 'exact',
        path: '/persona-library/default',
        handler: wrap(async (req, res) => {
          if (!guard(req, res, { write: true })) return
          const wanted = String(queryOf(req).get('id') ?? '').trim()
          await withLibraryLock(async () => {
            const lib = readForWarning((message) => logLine(logger, message))
            const target = findPersona(lib, wanted)
            if (target === undefined) {
              sendJson(res, 404, { ok: false, reason: '人格不存在' })
              return
            }
            const saved = saveLibrary({ ...lib, defaultPersona: target.id })
            logLine(logger, `设为默认人格 ${target.name}（id=${target.id}）`)
            sendJson(res, 200, { ok: true, library: saved })
          })
        }),
      }))

      /* 当前会话的人格信息（输入框入口用） */
      disposers.push(webServer.register({
        kind: 'exact',
        path: '/persona-library/session',
        handler: wrap(async (req, res) => {
          if (!guard(req, res)) return
          const sessionId = String(queryOf(req).get('id') ?? '').trim()
          const runtime = currentRuntime()
          const lib = readForWarning((message) => logLine(logger, message))
          const session = lookupSession(sessionId)
          const selectedId = session !== undefined ? selectedIdOf(session) : ''
          const label = session?.id ?? (sessionId || 'unknown')
          const resolved = resolvePersona(lib, {
            presetDefault: runtime?.presetDefault ?? '',
            selectedId,
            onWarn: (message) => warnThrottled(`${label}:${selectedId}:${message}`, logger, `会话 ${label}：${message}`),
          })
          const persona = resolved.persona
          sendJson(res, 200, {
            ok: true,
            sessionFound: session !== undefined,
            sessionId: label,
            personaId: persona?.id ?? '',
            personaName: persona?.name ?? '',
            selectedId: resolved.selectedId,
            fellBack: resolved.fellBack,
            defaultId: pickDefaultPersona(lib, runtime?.presetDefault ?? '')?.id ?? '',
            personas: lib.personas.map(item => ({ id: item.id, name: item.name })),
          })
        }),
      }))

      /* 切换当前会话的人格：只追加会话日志事件 */
      disposers.push(webServer.register({
        kind: 'exact',
        path: '/persona-library/select',
        handler: wrap(async (req, res) => {
          if (!guard(req, res, { write: true })) return
          const params = queryOf(req)
          const sessionId = String(params.get('id') ?? '').trim()
          const wanted = String(params.get('persona') ?? '').trim()
          const lib = readForWarning((message) => logLine(logger, message))
          const target = findPersona(lib, wanted)
          if (target === undefined) {
            sendJson(res, 404, { ok: false, reason: `人格不存在：${wanted}` })
            return
          }
          const session = lookupSession(sessionId)
          if (session === undefined) {
            sendJson(res, 404, { ok: false, reason: '会话不存在或尚未加载' })
            return
          }
          const before = selectedIdOf(session) || '(默认)'
          const result = appendSelectionEvent(session, target.id, logger)
          if (!result.ok) {
            sendJson(res, 503, { ok: false, reason: `无法写入会话日志：${result.reason}` })
            return
          }
          logLine(logger, `切换人格：会话 ${session.id} ${before} -> ${target.id} seq=${result.seq}`)
          sendJson(res, 200, { ok: true, personaId: target.id, personaName: target.name, seq: result.seq, event: SELECTION_EVENT_TYPE })
        }),
      }))

      logLine(logger, `接口已就绪：/persona-library/*（默认人格=${presetDefault || '(人格库默认)'}，投影=${projectionHandle !== undefined ? 'ok' : '不可用'}）`)
      routesRegistered = true
    })
  } catch (error) {
    warnThrottled('routes', logger, `注册界面接口失败：${errorMessage(error)}`)
  }

  logLine(logger, `人格库已加载：角色=${sectionsActive ? '预设人格段落' : '界面宿主'}${interfaceOnly ? '(interfaceOnly)' : ''} 文件=${libraryPath()} 预设默认人格=${presetDefault || '(未指定)'} 投影=${projectionHandle !== undefined ? 'ok' : '不可用'}`)
}

export default { name, inject, apply }
