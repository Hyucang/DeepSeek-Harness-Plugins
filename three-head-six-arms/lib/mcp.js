/**
 * 三头六臂 · MCP 页 —— Host half。
 *
 * 三件事：
 *  1) `GET  /six-arms/mcp/list`：读本 profile 的 cordis.patch.yml，列出 MCP 服务器；
 *     再从宿主 pluginManager 取真实启停状态、从 tools 取它注册了多少个工具。
 *  2) `POST /six-arms/mcp/hidden`：把这台服务器的工具「从会话里拿掉」——
 *     连接保留、工具仍注册、仍可按名字调用，只是不再出现在模型上下文里。
 *  3) `POST /six-arms/mcp/enable`：真正卸载 / 重新加载 mcp-client 条目
 *     （应付已经挂掉、一直重连的服务器）。
 *
 * 启停由宿主 pluginManager 完成：同文件加锁、原子写盘、写完立即热重载。
 * 本插件不自己改 cordis.patch.yml，也不留 .bak。
 *
 * 「从会话拿掉」的名单存在 ~/.dsh/three-head-six-arms/mcp-hidden.json。
 */
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  errorMessage, readFlag, readJsonBody, requireJsonPost, sendJson, serviceOf, writeJsonAtomic,
} from './shared.js'
import { logTiming } from './timing.js'

const LIST_ROUTE = '/six-arms/mcp/list'
const HIDDEN_ROUTE = '/six-arms/mcp/hidden'
const ENABLE_ROUTE = '/six-arms/mcp/enable'

/** 宿主的 MCP 客户端模块名：只有这些行才是一个 MCP 服务器。 */
const MCP_MODULE = '@deepseek-ai/dsh-mcp-client'

/** 宿主的 MCP 客户端把工具注册成 `mcp__<serverName>__<tool>`。 */
const TOOL_PREFIX = 'mcp__'

const STATE_VERSION = 1

/** 已连接 / 未连接 / 已禁用。 */
const STATUS_CONNECTED = 'connected'
const STATUS_OFFLINE = 'offline'
const STATUS_DISABLED = 'disabled'

function resolveHomeDir() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.length > 0) return fromEnv
  return join(homedir(), '.dsh')
}

const STATE_PATH = join(resolveHomeDir(), 'three-head-six-arms', 'mcp-hidden.json')

function readState() {
  try {
    if (!existsSync(STATE_PATH)) return { version: STATE_VERSION, hidden: [] }
    const parsed = JSON.parse(readFileSync(STATE_PATH, 'utf8').replace(/^\uFEFF/, ''))
    const hidden = Array.isArray(parsed?.hidden) ? parsed.hidden.filter((entry) => typeof entry === 'string' && entry !== '') : []
    return { version: STATE_VERSION, hidden: [...new Set(hidden)] }
  } catch {
    return { version: STATE_VERSION, hidden: [] }
  }
}

/**
 * 当前 profile 的配置位置。
 * 优先用宿主给当前 profile 的事实（profileContext），其次用启动环境里的目录，
 * 两者都没有就报错——绝不退回写死 desktop。
 */
function profileFacts(scope) {
  const profile = serviceOf(scope, 'profileContext')
  if (profile !== undefined && typeof profile.patchPath === 'string' && profile.patchPath !== '') {
    return { patchPath: profile.patchPath, name: typeof profile.name === 'string' ? profile.name : '' }
  }
  const dir = process.env.DSH_PROFILE_DIR
  if (typeof dir === 'string' && dir !== '') {
    return {
      patchPath: join(dir, 'cordis.patch.yml'),
      name: typeof process.env.DSH_PROFILE === 'string' ? process.env.DSH_PROFILE : '',
    }
  }
  throw new Error('无法确定当前 profile 的配置文件位置（profileContext 不可用）')
}

/**
 * 从配置文件里摘出 MCP 服务器条目。
 * 结构固定（id + name: dsh-mcp-client + config 下的几行），按行解析即可，
 * 不引入 YAML 依赖，避免版本差异。
 */
function parseMcpServers(text) {
  const lines = String(text).split(/\r?\n/)
  const servers = []
  let current = null
  let inConfig = false

  const flush = () => {
    if (current !== null && current.isMcp) servers.push(current)
    current = null
    inConfig = false
  }

  for (const raw of lines) {
    const line = raw.replace(/\t/g, '  ')
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const indent = line.length - line.trimStart().length

    // 任意缩进都算一个新条目的开始：嵌在 group 里的行不会再被静默漏掉。
    // id 取到空白为止：行内注释前面必有空格，所以 `- id: x  # 说明` 仍取到 x。
    const idMatch = /^-\s+id:\s*(\S+)/.exec(trimmed)
    if (idMatch !== null) {
      flush()
      current = { id: idMatch[1].replace(/^["']|["']$/g, ''), isMcp: false, disabled: false }
      continue
    }
    if (current === null) continue

    const item = /^-\s+(.+)$/.exec(trimmed)
    if (item !== null) {
      const pending = current.pendingListKey
      const pendingIndent = current.pendingIndent
      const value = item[1].trim().replace(/^["']|["']$/g, '')
      // YAML 的映射项必须写成 `key: value`（冒号后带空格）；`C:\Windows\…` 这类
      // Windows 路径没有那个空格，仍是标量，不能当映射丢掉。
      if (pending !== undefined && indent > (pendingIndent ?? -1) && !/^[\w.-]+:(\s|$)/.test(value)) {
        const target = current[pending]
        if (Array.isArray(target)) target.push(value)
      } else {
        delete current.pendingListKey
        delete current.pendingIndent
      }
      continue
    }

    // 非列表行结束任何挂起的标量列表。
    delete current.pendingListKey
    delete current.pendingIndent

    if (/^name:\s*/.test(trimmed)) {
      if (trimmed.includes(MCP_MODULE)) current.isMcp = true
      continue
    }
    if (/^disabled:\s*true\s*$/.test(trimmed)) {
      current.disabled = true
      continue
    }
    if (/^config:\s*$/.test(trimmed)) {
      inConfig = true
      continue
    }
    if (!inConfig) continue

    const kv = /^([\w-]+):\s*(.*)$/.exec(trimmed)
    if (kv !== null) {
      const key = kv[1]
      const value = kv[2].trim().replace(/^["']|["']$/g, '')
      if (value !== '') {
        current[key] = value
      } else {
        current[key] = []
        current.pendingListKey = key
        current.pendingIndent = indent
      }
    }
  }
  flush()

  return servers.map((server) => {
    const transport = server.transport ?? (server.url !== undefined ? 'http' : 'stdio')
    return {
      id: server.id,
      name: server.serverName ?? server.id,
      transport,
      url: server.url ?? null,
      command: server.command ?? null,
      args: Array.isArray(server.args) ? server.args : [],
      disabled: server.disabled === true,
    }
  })
}

/** 宿主 tools 注册表里的全部工具名（全局视图）。 */
function toolNamesOf(scope) {
  const tools = serviceOf(scope, 'tools')
  if (tools === undefined) return []
  try {
    // 新版注册表是 getAll()，旧版叫 definitions()；两样都没有就返回空。
    const list = typeof tools.getAll === 'function'
      ? tools.getAll()
      : (typeof tools.definitions === 'function' ? tools.definitions() : [])
    return (Array.isArray(list) ? list : [])
      .map((definition) => String(definition?.name ?? ''))
      .filter((name) => name !== '')
  } catch {
    return []
  }
}

/** 一台 MCP 在工具表里的条目数。 */
function countTools(names, serverName) {
  if (typeof serverName !== 'string' || serverName === '') return 0
  const prefix = `${TOOL_PREFIX}${serverName}__`
  let count = 0
  for (const name of names) if (name.startsWith(prefix)) count += 1
  return count
}

/** 一台 MCP 的全部工具名。 */
function toolsOfServer(names, serverName) {
  if (typeof serverName !== 'string' || serverName === '') return []
  const prefix = `${TOOL_PREFIX}${serverName}__`
  return names.filter((name) => name.startsWith(prefix))
}

/**
 * 宿主的 pluginManager 条目表；拿不到时返回空表（列表仍然可读）。
 *
 * listPlugins 会把整个插件清单重算一遍（读每个包的 manifest、locale、图标，全同步），
 * 一次 200ms 上下。启动阶段 tools/change 会连着来上百次，必须节流：
 *  - ROWS_TTL 之内的重复调用共用上一次结果；
 *  - 同一时刻只放一个请求出去（并发调用共用同一个 Promise），免得排成队。
 * 要拿「刚变过的状态」时传 `force`，跳过节流。
 */
const ROWS_TTL = 2000
let rowsCache = { at: 0, rows: [] }
let rowsInFlight = null

function invalidateRows() {
  rowsCache = { at: 0, rows: [] }
}

async function pluginRows(scope, options = {}) {
  const manager = serviceOf(scope, 'pluginManager')
  if (manager === undefined || typeof manager.listPlugins !== 'function') return []
  if (options.force !== true && Date.now() - rowsCache.at < ROWS_TTL) return rowsCache.rows
  if (options.force !== true && rowsInFlight !== null) return rowsInFlight
  const run = (async () => {
    try {
      const rows = await manager.listPlugins()
      rowsCache = { at: Date.now(), rows: Array.isArray(rows) ? rows : [] }
      return rowsCache.rows
    } catch {
      // 取不到就当没有：让卡片按配置判断，与未加缓存前一致。
      rowsCache = { at: 0, rows: [] }
      return []
    }
  })()
  if (options.force === true) return run
  rowsInFlight = run
  try {
    return await run
  } finally {
    if (rowsInFlight === run) rowsInFlight = null
  }
}

/** YAML 里的条目 → 宿主条目。配置行 id 是 patchId，启停 API 要的是 loader entryId。 */
function rowOf(rows, serverId) {
  return rows.find((row) => row?.patchId === serverId) ?? rows.find((row) => row?.entryId === serverId)
}

/**
 * 把「配置里写了什么」和「宿主里现在是什么状态」合成一张卡片。
 * 开关以宿主的 enabled 为准；状态以工具表为准：有工具 = 已连接，没工具 = 未连接。
 * hidden 是「从会话里拿掉」的名单，和 enabled 是两回事。
 */
function decorate(server, rows, toolNames, hiddenSet) {
  const row = rowOf(rows, server.id)
  const enabled = row === undefined ? server.disabled !== true : row.enabled === true
  const toolCount = countTools(toolNames, server.name)
  const status = !enabled ? STATUS_DISABLED : toolCount > 0 ? STATUS_CONNECTED : STATUS_OFFLINE
  const writable = row !== undefined && row.readOnlyReason === undefined
  return {
    ...server,
    // disabled 保持旧字段名，但值改用宿主判定，前端开关才不会和实际状态打架。
    disabled: !enabled,
    enabled,
    hidden: hiddenSet.has(server.id),
    toolCount,
    status,
    writable,
    ...row === undefined
      ? {}
      : {
        entryId: row.entryId,
        fiberPhase: row.fiberPhase ?? null,
        ...row.readOnlyReason === undefined ? {} : { readOnlyReason: row.readOnlyReason },
      },
  }
}

/**
 * MCP 页的 Host 半。
 * @param ctx Cordis 上下文
 * @param hooks `onHiddenChanged`：隐藏名单变了之后请工具页重装影子
 * @returns 供工具页使用的 `hiddenToolNames()` 和 `serverTitles()`
 */
export function applyMcp(ctx, hooks = {}) {
  let state = readState()
  /** 最近一次快照，供同步查询用（hiddenToolNames 不能是 async）。 */
  let cache = { servers: [], toolNames: [] }
  /** routes 里那份 scope：会话面板要拼同一份服务器卡片。 */
  let liveScope = null

  const hiddenSet = () => new Set(state.hidden)

  let snapSeq = 0
  /**
   * 只刷新「配置里的服务器 + 当前工具名」，不问 pluginManager。
   * 启动阶段 tools/change 会连着来上百次，这条路径必须便宜；
   * 宿主条目只在真要拼卡片时（HTTP 快照）才去取。
   */
  async function refreshQuick(scope) {
    const facts = profileFacts(scope)
    const text = await readFileSafe(facts.patchPath)
    const parsed = parseMcpServers(text)
    cache = { servers: parsed, toolNames: toolNamesOf(scope) }
    return facts
  }

  /** 上百次并发只跑一轮：正在跑就记一笔 dirty，跑完再补一次。 */
  let quickRunning = null
  let quickDirty = false
  function requestQuick(scope) {
    if (quickRunning !== null) {
      quickDirty = true
      return quickRunning
    }
    quickRunning = (async () => {
      try {
        do {
          quickDirty = false
          await refreshQuick(scope)
        } while (quickDirty)
      } catch {
        /* 配置读不到就沿用上一份缓存 */
      } finally {
        quickRunning = null
      }
    })()
    return quickRunning
  }

  /** 读一次完整快照：配置文件里的条目 + 宿主的状态 + 工具数。 */
  async function snapshot(scope) {
    const snapAt = Date.now()
    const facts = await refreshQuick(scope)
    const rows = await pluginRows(scope)
    const toolNames = cache.toolNames
    const hidden = hiddenSet()
    logTiming('host', 'mcp-snapshot', { seq: ++snapSeq, ms: Date.now() - snapAt })
    return {
      configPath: facts.patchPath,
      profile: facts.name,
      servers: cache.servers.map((server) => decorate(server, rows, toolNames, hidden)),
    }
  }

  async function readFileSafe(path) {
    try {
      return await readFile(path, 'utf8')
    } catch (error) {
      throw new Error(`读不到配置文件 ${path}：${errorMessage(error)}`)
    }
  }

  async function persist() {
    await writeJsonAtomic(STATE_PATH, { version: STATE_VERSION, hidden: state.hidden })
  }

  const onHiddenChanged = () => {
    try {
      hooks?.onHiddenChanged?.()
    } catch (error) {
      ctx.logger?.warn?.(`三头六臂·MCP: resync failed: ${errorMessage(error)}`)
    }
  }

  ctx.inject(['webServer', 'pluginManager', 'tools'], (scope) => {
    liveScope = scope
    const webServer = serviceOf(scope, 'webServer')
    if (webServer === undefined) {
      console.warn('[三头六臂·MCP] webServer 不可用，MCP 页未启动')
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

    scope.effect(() => {
      const disposeList = webServer.register({
        kind: 'exact',
        path: LIST_ROUTE,
        handler: (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            sendJson(res, 405, { ok: false, reason: 'method-not-allowed' }, { allow: 'GET, HEAD' })
            return
          }
          handle(req, res, async () => {
            sendJson(res, 200, { ok: true, ...(await snapshot(scope)) })
          })
        },
      })

      const disposeHidden = webServer.register({
        kind: 'exact',
        path: HIDDEN_ROUTE,
        // 带副作用的路由只收 POST + JSON。
        handler: (req, res) => {
          if (requireJsonPost(req, res)) return
          handle(req, res, async () => {
            const body = await readJsonBody(req)
            const serverId = String(body?.server ?? '').trim()
            const hidden = readFlag(body?.hidden)
            if (serverId === '') {
              sendJson(res, 400, { ok: false, reason: 'missing-server' })
              return
            }
            const current = await snapshot(scope)
            if (!current.servers.some((server) => server.id === serverId)) {
              sendJson(res, 404, { ok: false, reason: 'not-found' })
              return
            }
            const next = new Set(state.hidden)
            if (hidden) next.add(serverId)
            else next.delete(serverId)
            state = { version: STATE_VERSION, hidden: [...next].sort() }
            await persist()
            const after = await snapshot(scope)
            onHiddenChanged()
            sendJson(res, 200, {
              ok: true,
              server: after.servers.find((server) => server.id === serverId) ?? null,
            })
          })
        },
      })

      const disposeEnable = webServer.register({
        kind: 'exact',
        path: ENABLE_ROUTE,
        handler: (req, res) => {
          if (requireJsonPost(req, res)) return
          handle(req, res, async () => {
            const body = await readJsonBody(req)
            const serverId = String(body?.server ?? '').trim()
            const enabled = readFlag(body?.enabled)
            if (serverId === '') {
              sendJson(res, 400, { ok: false, reason: 'missing-server' })
              return
            }
            const manager = serviceOf(scope, 'pluginManager')
            if (manager === undefined || typeof manager.setPluginEnabled !== 'function') {
              sendJson(res, 503, { ok: false, reason: 'plugin-manager-unavailable' })
              return
            }
            // 启停要按当前状态判断，跳过 TTL 缓存。
            const rows = await pluginRows(scope, { force: true })
            const row = rowOf(rows, serverId)
            if (row === undefined) {
              sendJson(res, 404, { ok: false, reason: 'not-found' })
              return
            }
            if (row.readOnlyReason !== undefined) {
              sendJson(res, 409, { ok: false, reason: row.readOnlyReason })
              return
            }
            const change = await manager.setPluginEnabled(row.entryId, enabled)
            if (change?.application === 'failed') {
              sendJson(res, 500, { ok: false, reason: String(change?.error?.code ?? 'failed') })
              return
            }
            // 刚才的 setPluginEnabled 改了开关，缓存必须作废，否则回读的是旧状态。
            invalidateRows()
            const after = await snapshot(scope)
            sendJson(res, 200, {
              ok: true,
              result: {
                application: change?.application ?? 'applied',
                restartReason: change?.restartReason ?? null,
                changed: change?.changed === true,
                server: after.servers.find((server) => server.id === serverId) ?? null,
              },
            })
          })
        },
      })

      // 工具表变了（MCP 连上 / 断开 / 被禁用）：只刷工具名与计数。
      // 这里绝不能走 snapshot —— 那会为每次变更重算一遍整份插件清单，
      // 启动阶段上百次变更叠起来就是十几秒的卡死。
      const off = ctx.on('tools/change', () => {
        void requestQuick(scope)
      })

      console.log('[三头六臂·MCP] 接口已就绪')
      return () => {
        liveScope = null
        off?.()
        disposeList?.()
        disposeHidden?.()
        disposeEnable?.()
      }
    }, '三头六臂·MCP: routes')
  })

  return {
    /** 隐藏服务器当前注册着的工具名（工具页据此装影子）。 */
    hiddenToolNames() {
      if (state.hidden.length === 0) return []
      const hidden = hiddenSet()
      const names = toolNamesOf(ctx)
      const out = []
      for (const server of cache.servers) {
        if (!hidden.has(server.id)) continue
        out.push(...toolsOfServer(names, server.name))
      }
      return out
    },
    /** serverName → 展示名，给工具页分组用。 */
    serverTitles() {
      const map = new Map()
      for (const server of cache.servers) {
        if (typeof server.name === 'string' && server.name !== '') map.set(server.name, server.name)
      }
      return map
    },
    /**
     * 配置里已经停用的服务器名。
     * 停用是配置级操作，要重启才真正断开；在那之前工具仍然注册着，
     * 但工具页不该继续显示它们——按这份名单直接隐藏。
     */
    disabledServerNames() {
      const names = new Set()
      for (const server of cache.servers) {
        // 缓存里是配置解析结果：停用写在 disabled:true；宿主行字段只在拼卡片时才有。
        if (server.disabled !== true && server.enabled !== false && server.status !== 'disabled') continue
        if (typeof server.name === 'string' && server.name !== '') names.add(server.name)
      }
      return names
    },
    /** 启动时把配置与工具名填好，免得第一次查询是空的；不碰 pluginManager。 */
    async warm(scope) {
      await refreshQuick(scope)
    },
    /**
     * 会话面板要的服务器卡片：跟 MCP 页同一份（含未连接、已停用的），
     * 这样会话面板看到的是全部服务器，而不是「恰好有工具的」那几台。
     */
    async serverCards() {
      const scope = liveScope
      if (scope === null) return []
      try {
        await refreshQuick(scope)
        const rows = await pluginRows(scope)
        const hidden = hiddenSet()
        return cache.servers.map((server) => decorate(server, rows, cache.toolNames, hidden))
      } catch {
        return []
      }
    },
  }
}
