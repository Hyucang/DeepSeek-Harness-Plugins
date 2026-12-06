/**
 * 三头六臂 · 工具页 —— Host half（原 tool-manager，合并后只留工具部分）。
 *
 * Keeps one profile-wide catalog of built-in and MCP tools with a per-tool
 * switch. A disabled tool is shadowed in every agent scope by a same-named
 * registration whose activation condition is false, so it leaves the model's
 * declarations and cannot run unless the current turn's user message names it
 * — the deliberate lease — or the switch is turned back on.
 *
 * 合并后多了一路来源：MCP 页签把某台服务器「从会话中拿掉」时，它的工具也走同一套
 * 影子逻辑（一个工具名只装一次影子），由 index.js 通过 hooks.hiddenToolNames() 提供。
 *
 * 状态沿用 ~/.dsh/tool-manager/state.json。
 * 工具页另带用量（tools/result 实时计数，缓存在同目录 tool-stats.json）与参数表，只读展示。
 * 读用 GET /six-arms/tools，写用 POST /six-arms/tools/toggle。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { errorMessage, readJsonBody, requireJsonPost, sendJson } from './shared.js'
import { TOOLS_ZH } from './glossary.js'
import { TOOL_DETAIL_ZH } from './tools-zh-detail.js'
import { categoryOfTool } from './official-tools.js'
import { logTiming } from './timing.js'
import { createToolStats } from './tool-stats.js'
import { scanSessionFiles } from './tool-history.js'
import { createCategories } from './categories.js'

const SKILL_TOOL = 'skill'
const RESERVED_TOOL_NAMES = new Set(['run_code'])
const STATE_VERSION = 1
const TAG_INDEX_BUDGET_BYTES = 6_000_000
const TAG_INDEX_TTL_MS = 10 * 60 * 1000
const SECTION_INDEX_TTL_MS = 60_000

const ROUTE_STATE = '/six-arms/tools'
const ROUTE_TOGGLE = '/six-arms/tools/toggle'
const ROUTE_CATEGORIES = '/six-arms/tools/categories'
const ROUTE_NOTE = '/six-arms/tools/note'
const NOTE_MAX_LENGTH = 8000

function resolveHomeDir() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.length > 0) return fromEnv
  return join(homedir(), '.dsh')
}

function readState(file) {
  try {
    if (!existsSync(file)) return { disabled: [] }
    const parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    const disabled = Array.isArray(parsed?.disabled)
      ? parsed.disabled.filter((entry) => typeof entry === 'string')
      : []
    return { disabled: [...new Set(disabled)] }
  } catch {
    return { disabled: [] }
  }
}

function writeState(file, state) {
  const payload = JSON.stringify({ version: STATE_VERSION, disabled: state.disabled }, null, 2)
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, payload, 'utf8')
  renameSync(temporary, file)
}

function shortDescription(value) {
  if (typeof value !== 'string') return ''
  const normalized = value.replaceAll(/\s+/g, ' ').trim()
  return normalized.length <= 400 ? normalized : `${normalized.slice(0, 397)}...`
}

/** MCP 工具名的裸名：mcp__<server>__<tool> → <tool>；不是 MCP 就返回空。 */
function bareToolName(name) {
  if (typeof name !== 'string' || !name.startsWith('mcp__')) return ''
  const rest = name.slice('mcp__'.length)
  const at = rest.indexOf('__')
  return at > 0 ? rest.slice(at + 2) : ''
}

/** 详细说明：手写备注 > 词典（含 MCP 裸名）> 英文描述 > 占位。 */
function detailFor(toolName, definition) {
  if (TOOL_DETAIL_ZH[toolName] !== undefined) return TOOL_DETAIL_ZH[toolName]
  const bare = bareToolName(toolName)
  if (bare !== '' && TOOL_DETAIL_ZH[bare] !== undefined) return TOOL_DETAIL_ZH[bare]
  const description = shortDescription(definition?.description ?? '')
  if (description !== '') return description
  return toolName.startsWith('mcp__') ? '（该 MCP 工具没有提供说明）' : '（该工具没有提供说明）'
}

/** 一句话用途：词典里查全名，再查 MCP 裸名。 */
function labelFor(toolName) {
  const bare = bareToolName(toolName)
  return TOOLS_ZH[toolName] ?? (bare === '' ? '' : TOOLS_ZH[bare]) ?? ''
}

/** 读用户备注（双击编辑保存的那份）。 */
function readNotes(file) {
  try {
    if (!existsSync(file)) return {}
    const parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    const raw = parsed?.tools
    if (raw === null || typeof raw !== 'object') return {}
    const notes = {}
    for (const [name, text] of Object.entries(raw)) {
      if (typeof name === 'string' && name !== '' && typeof text === 'string' && text.trim() !== '') {
        notes[name] = text
      }
    }
    return notes
  } catch {
    return {}
  }
}

/** 原子写入用户备注。 */
function writeNotes(file, notes) {
  const payload = JSON.stringify({ version: 1, tools: notes }, null, 2)
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, payload, 'utf8')
  renameSync(temporary, file)
}

/** 工具结果的一句话说明：输出 schema 自带的描述优先。 */
function describeReturns(definition) {
  const schema = definition?.output?.schema
  if (schema === null || typeof schema !== 'object') return ''
  if (typeof schema.description === 'string') return shortDescription(schema.description)
  if (typeof schema.type === 'string') return schema.type
  return ''
}

/** 从 MCP 工具名拆出服务器名：mcp__<server>__<tool>。 */
function mcpServerOf(name) {
  if (typeof name !== 'string' || !name.startsWith('mcp__')) return undefined
  const rest = name.slice('mcp__'.length)
  const at = rest.indexOf('__')
  if (at <= 0) return undefined
  return rest.slice(0, at)
}

/** Tool names written in one user message, for the deliberate-lease check. */
function messageText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  const parts = []
  for (const block of Array.isArray(content) ? content : []) {
    if (typeof block === 'string') {
      parts.push(block)
      continue
    }
    if (typeof block?.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

function mentionedToolNames(messages, candidates) {
  const found = new Set()
  const texts = []
  for (const message of Array.isArray(messages) ? messages : []) {
    if ((message?.source && message.source.kind !== 'user') === true) continue
    const text = messageText(message)
    if (text !== '') texts.push(text)
  }
  if (texts.length === 0) return found
  const body = texts.join('\n')
  for (const name of candidates) {
    const pattern = new RegExp('(^|[^A-Za-z0-9_])' + name + '($|[^A-Za-z0-9_])')
    if (pattern.test(body)) found.add(name)
  }
  return found
}

/**
 * Host half of the plugin.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export async function applyTools(ctx, hooks = {}) {
  const stateFile = join(resolveHomeDir(), 'tool-manager', 'state.json')
  const state = readState(stateFile)
  const disabled = new Set(state.disabled)
  /** 用量表：订阅 tools/result 实时记，跨重启靠同目录下的缓存文件。 */
  const stats = createToolStats(join(resolveHomeDir(), 'tool-manager', 'tool-stats.json'))
  /** 历史扫描：会话库 + 归档库，后台跑；结果并进总数，不挡界面。 */
  const historyAbort = new AbortController()
  const historyScan = scanSessionFiles({
    dirs: [join(resolveHomeDir(), 'sessions'), join(resolveHomeDir(), 'session-archive')],
    known: stats.scannedFiles,
    signal: historyAbort.signal,
    onFile: (path, entry) => stats.recordHistory(path, entry),
  }).catch((error) => {
    ctx.logger.warn(`三头六臂·工具: history scan failed: ${String(error)}`)
  })
  /** 工具分类：没手动分过的按官方 / MCP / 插件自动归类。 */
  const categories = createCategories(join(resolveHomeDir(), 'tool-manager', 'categories.json'), {
    autoCategory: categoryOfTool,
  })
  /** 用户给自己写的详细说明（双击编辑），优先于内置词典。 */
  const notesFile = join(resolveHomeDir(), 'tool-manager', 'notes.json')
  const notes = readNotes(notesFile)

  /** MCP 页签要求「从会话拿掉」的服务器，它们的工具名（由 index.js 提供）。 */
  const hiddenFromMcp = () => {
    try {
      const names = hooks?.hiddenToolNames?.()
      return Array.isArray(names) ? names.filter((name) => typeof name === 'string' && name !== '') : []
    } catch {
      return []
    }
  }

  /** 会话面板关掉的工具名（由 lib/session.js 提供）。 */
  const sessionOffTools = (agent) => {
    try {
      const names = hooks?.sessionOffTools?.(agent)
      return Array.isArray(names) ? names.filter((name) => typeof name === 'string' && name !== '') : []
    } catch {
      return []
    }
  }

  /** 会话面板关掉的 MCP 服务器名（由 lib/session.js 提供）。 */
  const sessionOffServers = (agent) => {
    try {
      const names = hooks?.sessionOffMcp?.(agent)
      return Array.isArray(names) ? names.filter((name) => typeof name === 'string' && name !== '') : []
    } catch {
      return []
    }
  }

  /** 会话面板强行打开的工具名（全局关掉的，这个会话要例外）。 */
  const sessionOnTools = (agent) => {
    try {
      const names = hooks?.sessionOnTools?.(agent)
      return Array.isArray(names) ? names.filter((name) => typeof name === 'string' && name !== '') : []
    } catch {
      return []
    }
  }

  /** 会话面板强行打开的 MCP 服务器名。 */
  const sessionOnServers = (agent) => {
    try {
      const names = hooks?.sessionOnMcp?.(agent)
      return Array.isArray(names) ? names.filter((name) => typeof name === 'string' && name !== '') : []
    } catch {
      return []
    }
  }

  /** 全局要装影子的工具名：工具页关掉的 ∪ MCP 页签从会话拿掉的。 */
  const gatedNames = () => {
    const names = new Set(disabled)
    for (const name of hiddenFromMcp()) names.add(name)
    return names
  }

  /**
   * 某一个会话真正要装影子的工具名：全局那批，加上这个会话自己关掉的，
   * 以及这个会话关掉的服务器下面的全部工具。
   */
  const gatedNamesFor = (agent) => {
    const names = gatedNames()
    for (const name of sessionOffTools(agent)) names.add(name)
    const servers = sessionOffServers(agent)
    if (servers.length > 0) {
      const wanted = new Set(servers)
      for (const definition of definitionsFor(agent)) {
        const server = mcpServerOf(definition.name)
        if (server !== undefined && wanted.has(server)) names.add(definition.name)
      }
    }
    // 会话要例外开着的，从影子名单里摘掉：影子不装，这个会话就回到全局真身。
    const forced = new Set(sessionOnTools(agent))
    const onServers = sessionOnServers(agent)
    if (onServers.length > 0) {
      const wanted = new Set(onServers)
      for (const definition of definitionsFor(agent)) {
        const server = mcpServerOf(definition.name)
        if (server !== undefined && wanted.has(server)) forced.add(definition.name)
      }
    }
    for (const name of forced) names.delete(name)
    return names
  }

  /** @type {Map<object, Map<string, () => void>>} */
  const agents = new Map()
  /** @type {Map<object, Set<string>>} */
  const leases = new Map()
  /** @type {Map<string, string> | undefined} */
  let sectionIndex
  let sectionIndexBuiltAt = 0
  /** @type {{ at: number, map: Map<string, string[]>, skills: number } | undefined} */
  let tagIndex
  let reconcileTimer
  let internalChanges = 0

  const withInternalChanges = (operation) => {
    internalChanges += 1
    try {
      return operation()
    } finally {
      internalChanges -= 1
    }
  }

  const globalDefinitions = () => {
    try {
      return ctx.tools.definitions()
    } catch {
      return []
    }
  }

  const definitionsFor = (agent) => {
    try {
      return agent === undefined ? [] : ctx.tools.definitions(agent)
    } catch {
      return []
    }
  }

  const liveAgents = () => {
    const registry = ctx.get('agents')
    if (registry === undefined) return []
    try {
      const list = registry.list()
      return Array.isArray(list) ? list : []
    } catch {
      return []
    }
  }

  /** Every tool name this profile can expose, keyed to one representative definition. */
  const catalogDefinitions = () => {
    const merged = new Map()
    for (const definition of globalDefinitions()) merged.set(definition.name, definition)
    for (const agent of liveAgents()) {
      for (const definition of definitionsFor(agent)) {
        if (!merged.has(definition.name)) merged.set(definition.name, definition)
      }
    }
    return merged
  }

  /**
   * 某一个会话能看到的工具（全局 + 它自己那一层）。
   * 会话面板要用这个而不是全量并集，否则会显示预设根本没挂的工具。
   */
  const catalogDefinitionsFor = (agent) => {
    const merged = new Map()
    for (const definition of globalDefinitions()) merged.set(definition.name, definition)
    if (agent !== undefined && agent !== null) {
      for (const definition of definitionsFor(agent)) merged.set(definition.name, definition)
    } else {
      for (const [name, definition] of catalogDefinitions()) merged.set(name, definition)
    }
    return merged
  }

  const definitionFor = (toolName, agent) => {
    try {
      return ctx.tools.get(toolName, agent)
    } catch {
      return undefined
    }
  }

  const remember = () => {
    try {
      writeState(stateFile, { disabled: [...disabled] })
    } catch (error) {
      ctx.logger.warn(`tool-manager: cannot persist state: ${String(error)}`)
    }
  }

  /** Whether the current turn of this agent deliberately named the tool. */
  const leased = (agent, toolName) => leases.get(agent)?.has(toolName) === true

  /**
   * Shadow one disabled tool inside one agent: same definition, activation only
   * while the current turn's user message names it.
   */
  const registerShadow = (agent, toolName, owned) => {
    if (RESERVED_TOOL_NAMES.has(toolName)) return
    const key = `tool:${toolName}`
    if (owned.has(key)) return
    const definition = definitionFor(toolName, agent)
    if (definition === undefined) return
    try {
      const dispose = withInternalChanges(() => agent.ctx.tools.register(
        { ...definition },
        {
          when: () => {
            const active = leased(agent, toolName)
            if (active) logTiming('host', 'lease-active', { tool: toolName })
            return active
          },
        },
      ))
      owned.set(key, dispose)
    } catch (error) {
      ctx.logger.warn(`tool-manager: cannot gate "${toolName}" for one agent: ${String(error)}`)
    }
  }

  const registerGuidanceGap = (agent, sectionName) => {
    const systemPrompt = agent.ctx.get('systemPrompt')
    if (systemPrompt === undefined) return undefined
    try {
      return systemPrompt.section({ name: sectionName, order: 0, text: '' })
    } catch {
      return undefined
    }
  }

  const buildSectionIndex = async (agent) => {
    const startedAt = Date.now()
    const systemPrompt = ctx.get('systemPrompt')
    if (systemPrompt === undefined) {
      sectionIndex = new Map()
      return sectionIndex
    }
    const map = new Map()
    try {
      const assembly = await systemPrompt.assemble({ scope: agent })
      for (const section of assembly.sections) {
        for (const [toolName] of catalogDefinitions()) {
          if (
            section.name === toolName
            || section.name.endsWith(`:${toolName}`)
            || section.name.endsWith(`/${toolName}`)
            || section.name.endsWith(`.${toolName}`)
            || section.name.includes(`:${toolName}:`)
          ) {
            map.set(toolName, section.name)
          }
        }
      }
    } catch (error) {
      ctx.logger.warn(`tool-manager: cannot index prompt guidance: ${String(error)}`)
    }
    sectionIndex = map
    sectionIndexBuiltAt = Date.now()
    logTiming('host', 'section-index', { sections: map.size, ms: Date.now() - startedAt })
    return map
  }

  const ensureSectionIndex = async (agent) => {
    if (sectionIndex !== undefined && Date.now() - sectionIndexBuiltAt < SECTION_INDEX_TTL_MS) return sectionIndex
    return buildSectionIndex(agent)
  }

  const syncGuidance = async (agent, owned) => {
    const names = gatedNamesFor(agent)
    // 没有要遮的工具就完全不必组装系统提示：assemble 很贵，启动和开会话时尤其明显。
    if (names.size === 0) {
      for (const [key, dispose] of [...owned]) {
        if (!key.startsWith('section:')) continue
        dispose()
        owned.delete(key)
      }
      return
    }
    const sections = await ensureSectionIndex(agent)
    for (const [key, dispose] of [...owned]) {
      if (!key.startsWith('section:')) continue
      dispose()
      owned.delete(key)
    }
    for (const toolName of names) {
      const sectionName = sections.get(toolName)
      if (sectionName === undefined) continue
      const gap = registerGuidanceGap(agent, sectionName)
      if (gap !== undefined) owned.set(`section:${sectionName}`, gap)
    }
  }

  /** Full re-sync; only safe at a quiescent boundary (creation, turn end, explicit toggle). */
  const syncAgent = async (agent) => {
    const startedAt = Date.now()
    let owned = agents.get(agent)
    if (owned === undefined) {
      owned = new Map()
      agents.set(agent, owned)
    }
    withInternalChanges(() => {
      for (const [key, dispose] of [...owned]) {
        if (!key.startsWith('tool:')) continue
        dispose()
        owned.delete(key)
      }
      for (const toolName of gatedNamesFor(agent)) registerShadow(agent, toolName, owned)
    })
    await syncGuidance(agent, owned)
    logTiming('host', 'sync-agent', {
      agent: agent === null || agent === undefined ? '' : agent.id,
      ms: Date.now() - startedAt,
    })
  }

  const applyToLiveAgents = async () => {
    for (const agent of liveAgents()) {
      if (agents.has(agent)) continue
      await syncAgent(agent)
    }
  }

  /**
   * Add gates for tools that appeared after an agent was prepared. Never
   * replaces an existing gate: a step in flight holds the exact definition
   * object its admission set recorded.
   */
  const reconcile = () => {
    reconcileTimer = undefined
    for (const [agent, owned] of agents) {
      const names = gatedNamesFor(agent)
      if (names.size === 0) continue
      withInternalChanges(() => {
        for (const toolName of names) {
          if (owned.has(`tool:${toolName}`)) continue
          registerShadow(agent, toolName, owned)
        }
      })
    }
  }

  const scheduleReconcile = () => {
    if (internalChanges > 0) return
    if (reconcileTimer !== undefined) return
    reconcileTimer = setTimeout(reconcile, 300)
    if (typeof reconcileTimer.unref === 'function') reconcileTimer.unref()
  }

  /**
   * 一次改一组工具：同一个状态写盘、同一轮影子重装。
   * 单个开关也走这里（names 只有一条），行为与原来一致。
   */
  const setToolsEnabled = async (names, enabled) => {
    const changed = []
    for (const toolName of names) {
      if (typeof toolName !== 'string' || toolName.length === 0) continue
      if (enabled) disabled.delete(toolName)
      else disabled.add(toolName)
      changed.push(toolName)
    }
    if (changed.length === 0) return
    // Touch only the affected tools; other gates keep their registration identity.
    for (const [agent, owned] of agents) {
      const gated = gatedNamesFor(agent)
      withInternalChanges(() => {
        for (const toolName of changed) {
          const key = `tool:${toolName}`
          const dispose = owned.get(key)
          const needed = gated.has(toolName)
          // 全局重新打开也要看这个会话自己有没有关掉它，别把会话级的影子一起拆了。
          if (dispose !== undefined && !needed) {
            dispose()
            owned.delete(key)
          }
          if (needed) registerShadow(agent, toolName, owned)
        }
      })
      await syncGuidance(agent, owned)
    }
    remember()
  }

  const setToolEnabled = async (toolName, enabled) => setToolsEnabled([toolName], enabled)

  const buildTagIndex = async () => {
    const skills = ctx.get('skills')
    if (skills === undefined) return { map: new Map(), skills: 0 }
    const toolNames = [...catalogDefinitions().keys()]
      .filter((toolName) => toolName.includes('_') && !RESERVED_TOOL_NAMES.has(toolName))
    if (toolNames.length === 0) return { map: new Map(), skills: 0 }
    const matchers = toolNames.map((toolName) => ({
      toolName,
      quoted: new RegExp('`{1,3}' + toolName + '(?:[^A-Za-z0-9_]|`)'),
      bare: new RegExp('(^|[^A-Za-z0-9_])' + toolName + '([^A-Za-z0-9_]|$)'),
    }))
    const collected = new Map()
    let budget = TAG_INDEX_BUDGET_BYTES
    let skillCount = 0
    try {
      const summaries = await skills.list({})
      skillCount = summaries.length
      for (const summary of summaries) {
        if (budget <= 0) break
        let definition
        try {
          definition = await skills.get(summary.name, {})
        } catch {
          continue
        }
        if (typeof definition?.content !== 'string') continue
        const body = definition.content
        budget -= body.length
        for (const entry of matchers) {
          if (!entry.bare.test(body) && !entry.quoted.test(body)) continue
          const owners = collected.get(entry.toolName) ?? []
          owners.push(summary.name)
          collected.set(entry.toolName, owners)
        }
      }
    } catch (error) {
      ctx.logger.warn(`tool-manager: cannot index skill owners: ${String(error)}`)
    }
    return { map: collected, skills: skillCount }
  }

  const ensureTagIndex = async () => {
    if (tagIndex !== undefined && Date.now() - tagIndex.at < TAG_INDEX_TTL_MS) return tagIndex
    const built = await buildTagIndex()
    tagIndex = { at: Date.now(), map: built.map, skills: built.skills }
    return tagIndex
  }

  /** 服务器展示名由 MCP 页签提供（serverName → 标题）。 */
  const mcpServerViews = () => {
    try {
      const titles = hooks?.serverTitles?.()
      return titles instanceof Map ? titles : new Map()
    } catch {
      return new Map()
    }
  }

  /**
   * @param {object} [agent] 传了会话就只算它能看到的工具，并且不建标签索引（会话面板不显示标签）。
   */
  const catalog = async (agent) => {
    const startedAt = Date.now()
    const scoped = agent !== undefined && agent !== null
    const tags = scoped ? { map: new Map() } : await ensureTagIndex()
    const servers = mcpServerViews()
    const tools = []
    const definitions = scoped ? catalogDefinitionsFor(agent) : catalogDefinitions()
    // MCP 页「从会话拿掉」的服务器：它下面的工具要显示成关闭，而不是开着。
    const hiddenByServer = new Set(hiddenFromMcp())
    /** 配置里已停用的服务器：工具页直接不显示它们（停用要重启才真正断开）。 */
    const disabledServers = (() => {
      try {
        const value = hooks?.disabledServerNames?.()
        if (value instanceof Set) return value
        return new Set(Array.isArray(value) ? value : [])
      } catch {
        return new Set()
      }
    })()
    for (const definition of definitions.values()) {
      const toolName = definition.name
      if (RESERVED_TOOL_NAMES.has(toolName)) continue
      const isMcp = toolName.startsWith('mcp__')
      const serverHidden = hiddenByServer.has(toolName)
      let server
      if (isMcp) {
        const rest = toolName.slice('mcp__'.length)
        const split = rest.indexOf('__')
        server = split > 0 ? rest.slice(0, split) : undefined
      }
      const view = server === undefined ? undefined : servers.get(server)
      if (server !== undefined && disabledServers.has(server)) continue
      const returnsText = describeReturns(definition)
      const note = typeof notes[toolName] === 'string' ? notes[toolName] : ''
      tools.push({
        name: toolName,
        description: shortDescription(definition.description),
        // 面板要能展开看完整说明：自己的备注 > 词典 > 英文描述。
        detail: (note !== '' ? note : detailFor(toolName, definition)).slice(0, NOTE_MAX_LENGTH),
        ...note === '' ? {} : { note: true },
        label: labelFor(toolName),
        kind: isMcp ? 'mcp' : 'builtin',
        category: categoryOfTool(toolName),
        ...server === undefined ? {} : { server },
        ...view === undefined || typeof view !== 'string' || view === '' ? {} : { serverTitle: view },
        ...serverHidden ? { hiddenByServer: true } : {},
        tags: (tags.map.get(toolName) ?? []).slice(0, 6),
        // 服务器被「从会话拿掉」时，它下面的工具一律显示为关闭。
        enabled: !disabled.has(toolName) && !serverHidden,
        // 用量：传了会话就给三档口径，没传只有全局。
        usage: stats.countsFor(toolName, scoped ? agent : undefined),
        // 分类：手动分的优先，否则按官方 / MCP / 插件自动归类。
        group: categories.groupFor(toolName),
        ...returnsText === '' ? {} : { returns: returnsText },
      })
    }
    const categoryOrder = { official: 0, mcp: 1, plugin: 2 }
    tools.sort((left, right) =>
      (categoryOrder[left.category] ?? 3) - (categoryOrder[right.category] ?? 3)
      || String(left.server ?? '').localeCompare(String(right.server ?? ''))
      || left.name.localeCompare(right.name))
    const skillTool = tools.find((entry) => entry.name === SKILL_TOOL)
    let skillCount = tagIndex?.skills ?? 0
    if (skillCount === 0) {
      const registry = ctx.get('skills')
      if (registry !== undefined) {
        try {
          skillCount = (await registry.list({})).length
        } catch {
          /* keep the cached count */
        }
      }
    }
    logTiming('host', 'tools-catalog', { scoped, tools: tools.length, ms: Date.now() - startedAt })
    return {
      ok: true,
      tools,
      categories: categories.view(),
      skill: {
        name: SKILL_TOOL,
        available: skillTool !== undefined,
        enabled: skillTool === undefined ? true : skillTool.enabled,
        count: skillCount,
      },
      // 真正被影子挡住的工具数：工具页关掉的 + MCP 页从会话拿掉的。
      gated: gatedNames().size,
      updatedAt: Date.now(),
    }
  }

  ctx.effect(() => ctx.on('agent/created', async ({ agent }) => {
    try {
      await syncAgent(agent)
    } catch (error) {
      ctx.logger.warn(`tool-manager: cannot prepare one agent: ${String(error)}`)
    }
  }), 'tool-manager: per-agent gating')

  ctx.effect(() => ctx.on('agent/disposed', ({ agent }) => {
    agents.delete(agent)
    leases.delete(agent)
  }), 'tool-manager: per-agent cleanup')

  ctx.effect(() => ctx.on('agent/inbox/claimed', (payload) => {
    const agent = payload?.agent
    const message = payload?.message
    const gated = gatedNamesFor(agent)
    const found = mentionedToolNames([message], gated)
    logTiming('host', 'lease-check', {
      agent: agent === null || agent === undefined ? 'none' : agent.id,
      gated: gated.size,
      found: [...found].slice(0, 4),
      payloadKeys: payload !== null && typeof payload === 'object' ? Object.keys(payload) : [],
    })
    if (found.size === 0) return
    const current = leases.get(agent) ?? new Set()
    for (const name of found) current.add(name)
    leases.set(agent, current)
  }), '三头六臂·工具: claimed lease')

  ctx.effect(() => ctx.on('agent/turn-stopping', ({ agent }) => {
    leases.delete(agent)
    if (gatedNamesFor(agent).size > 0) {
      void syncAgent(agent).catch((error) => {
        ctx.logger.warn(`tool-manager: cannot refresh one agent: ${String(error)}`)
      })
    }
  }), 'tool-manager: lease and gate cleanup')

  ctx.effect(() => ctx.on('tools/change', () => {
    sectionIndex = undefined
    scheduleReconcile()
  }), 'tool-manager: registry changes')

  ctx.effect(() => ctx.on('skills/change', () => {
    tagIndex = undefined
  }), 'tool-manager: skill changes')

  ctx.effect(() => ctx.on('tools/result', (exec) => {
    stats.record(exec)
  }), '三头六臂·工具: usage counting')

  ctx.effect(() => () => {
    if (reconcileTimer !== undefined) clearTimeout(reconcileTimer)
    historyAbort.abort()
    stats.dispose()
    for (const owned of agents.values()) {
      for (const dispose of owned.values()) {
        try {
          dispose()
        } catch {
          /* agent teardown owns the rest */
        }
      }
      owned.clear()
    }
    agents.clear()
    leases.clear()
  }, '三头六臂·工具: teardown')

  ctx.inject(['webServer'], (scope) => {
    const webServer = scope.get('webServer')
    if (webServer === undefined) return

    const handle = (req, res, run) => {
      Promise.resolve()
        .then(() => run())
        .catch((error) => {
          try {
            sendJson(res, 500, { ok: false, error: errorMessage(error) })
          } catch {
            /* 响应已经发出去就算了 */
          }
        })
    }

    scope.effect(() => {
      const disposeState = webServer.register({
        kind: 'exact',
        path: ROUTE_STATE,
        handler: (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            sendJson(res, 405, { ok: false, reason: 'method-not-allowed' }, { allow: 'GET, HEAD' })
            return
          }
          handle(req, res, async () => {
            sendJson(res, 200, await catalog())
          })
        },
      })

      const disposeToggle = webServer.register({
        kind: 'exact',
        path: ROUTE_TOGGLE,
        handler: (req, res) => {
          if (requireJsonPost(req, res)) return
          handle(req, res, async () => {
            const body = await readJsonBody(req)
            const enabled = body?.enabled === true || body?.enabled === '1'
            // 整组（names）与单个（kind/name）都收；整组只对工具生效，技能总开关还是单个。
            if (Array.isArray(body?.names)) {
              const names = [...new Set(body.names.map((item) => String(item ?? '').trim()).filter((item) => item !== ''))]
              if (names.length === 0) {
                sendJson(res, 400, { ok: false, error: 'missing tool name' })
                return
              }
              await setToolsEnabled(names, enabled)
              sendJson(res, 200, await catalog())
              return
            }
            const kind = body?.kind === 'skill' ? 'skill' : 'tool'
            const toolName = kind === 'skill' ? SKILL_TOOL : String(body?.name ?? '').trim()
            if (toolName.length === 0) {
              sendJson(res, 400, { ok: false, error: 'missing tool name' })
              return
            }
            await setToolEnabled(toolName, enabled)
            sendJson(res, 200, await catalog())
          })
        },
      })

      const disposeCategories = webServer.register({
        kind: 'exact',
        path: ROUTE_CATEGORIES,
        handler: (req, res) => {
          if (req.method === 'GET' || req.method === 'HEAD') {
            sendJson(res, 200, { ok: true, ...categories.view() })
            return
          }
          if (requireJsonPost(req, res)) return
          handle(req, res, async () => {
            const body = await readJsonBody(req)
            try {
              const action = body?.action
              if (action === 'create') categories.create({ name: body?.name, parent: body?.parent })
              else if (action === 'rename') categories.rename({ id: body?.id, name: body?.name })
              else if (action === 'delete') categories.remove({ id: body?.id })
              else if (action === 'order') categories.reorder({ ids: body?.ids })
              else if (action === 'assign') categories.assign({ names: body?.names, group: body?.group })
              else {
                sendJson(res, 400, { ok: false, error: 'unknown action' })
                return
              }
              sendJson(res, 200, { ok: true, ...categories.view() })
            } catch (error) {
              sendJson(res, 400, { ok: false, error: errorMessage(error) })
            }
          })
        },
      })

      const disposeNote = webServer.register({
        kind: 'exact',
        path: ROUTE_NOTE,
        handler: (req, res) => {
          if (requireJsonPost(req, res)) return
          handle(req, res, async () => {
            const body = await readJsonBody(req)
            const name = typeof body?.name === 'string' ? body.name.trim() : ''
            if (name === '') {
              sendJson(res, 400, { ok: false, error: 'missing tool name' })
              return
            }
            const text = typeof body?.text === 'string' ? body.text.trim() : ''
            try {
              if (text === '') delete notes[name]
              else notes[name] = text.slice(0, NOTE_MAX_LENGTH)
              writeNotes(notesFile, notes)
            } catch (error) {
              ctx.logger.warn(`三头六臂·工具: cannot save note: ${String(error)}`)
              sendJson(res, 500, { ok: false, error: 'write failed' })
              return
            }
            sendJson(res, 200, { ok: true })
          })
        },
      })

      return () => {
        disposeState?.()
        disposeToggle?.()
        disposeCategories?.()
        disposeNote?.()
      }
    }, '三头六臂·工具: routes')
  })

  await applyToLiveAgents()

  /**
   * MCP 页签改了「从会话拿掉」的名单之后，把每个活着的会话重装一遍影子。
   * 只重算工具影子，技能那一层由技能模块自己管。
   */
  return {
    async resyncGates() {
      for (const agent of liveAgents()) {
        try {
          await syncAgent(agent)
        } catch (error) {
          ctx.logger.warn(`三头六臂·工具: cannot refresh one agent: ${String(error)}`)
        }
      }
    },
    /** 全局工具目录（会话面板要在它的基础上算会话级的开关状态）。 */
    catalog,
    /** 用量表：测试与后续历史扫描要能直接拿到。 */
    stats,
    /** 历史扫描的完成信号（测试用）。 */
    historyScan,
    /** 工具分类表（测试用）。 */
    categories,
  }
}
