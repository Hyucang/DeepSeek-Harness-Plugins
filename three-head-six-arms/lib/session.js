/**
 * 三头六臂 · 会话策略 —— Host half。
 *
 * 一个会话一份策略：关掉的工具 / MCP 服务器 / 技能，加上一个「压缩阈值」。
 * 与左侧栏全局页共用同一套语义——关掉的东西不进这一层会话的上下文，
 * 但影子仍按名字保留，明确点名时照样能调。
 *
 * 阈值用绝对量（token 数，面板按 K 显示），不再用百分比：
 * 每轮结束后量一次上下文占用，达到阈值就压一次。上限压在窗口的 78%，
 * 免得高于内置的 80% 自动压缩、永远轮不到自己。
 *
 * 状态存在 ~/.dsh/three-head-six-arms/sessions.json；
 * 首次启动时会把旧插件 ~/.dsh/context-guard/state.json 里的开关搬过来
 * （旧阈值是比例，等第一次量到窗口时换算成绝对量）。
 *
 * 接口：
 *   GET  /six-arms/session/state?session=<id>
 *   POST /six-arms/session/policy   { session, patch }
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  errorMessage, queryOf, readJsonBody, requireJsonPost, sendJson, serviceOf, writeJsonAtomic,
} from './shared.js'
import { logTiming } from './timing.js'

const DATA_DIR = join(homedir(), '.dsh', 'three-head-six-arms')
const STATE_PATH = join(DATA_DIR, 'sessions.json')
const LEGACY_PATH = join(homedir(), '.dsh', 'context-guard', 'state.json')

const ROUTE_STATE = '/six-arms/session/state'
const ROUTE_POLICY = '/six-arms/session/policy'
const ROUTE_TIMING = '/six-arms/timing'

/** 滑杆下限（K）。再小基本等于每轮都压。 */
const MIN_K = 8
/** 量不到窗口时的滑杆上限（K）。真机上一旦知道窗口就按窗口算。 */
const FALLBACK_MAX_K = 1024
/** 上限占窗口的比例：和内置自动压缩同一档（80%），到点谁先触发都会压一次。 */
const CAP_RATIO = 0.8
const BYTES_PER_K = 1024

/* ─────────────────────────── 基础工具 ─────────────────────────── */

function uniqueStrings(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const text = item.trim()
    if (text === '' || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  return out.sort()
}

function emptySession() {
  // off* = 这个会话关掉的；on* = 全局关掉了、但这个会话要强行打开的。
  return { thresholdTokens: null, offTools: [], offMcp: [], offSkills: [], onTools: [], onMcp: [], onSkills: [] }
}

function normalizeSession(raw) {
  const thresholdRaw = raw?.thresholdTokens
  return {
    thresholdTokens: typeof thresholdRaw === 'number' && Number.isFinite(thresholdRaw) && thresholdRaw > 0
      ? Math.round(thresholdRaw)
      : null,
    offTools: uniqueStrings(raw?.offTools),
    offMcp: uniqueStrings(raw?.offMcp),
    offSkills: uniqueStrings(raw?.offSkills),
    onTools: uniqueStrings(raw?.onTools),
    onMcp: uniqueStrings(raw?.onMcp),
    onSkills: uniqueStrings(raw?.onSkills),
  }
}

function isEmptyPolicy(policy) {
  return policy.thresholdTokens === null
    && policy.offTools.length === 0
    && policy.offMcp.length === 0
    && policy.offSkills.length === 0
    && policy.onTools.length === 0
    && policy.onMcp.length === 0
    && policy.onSkills.length === 0
}

function sessionIdOf(agent) {
  if (agent === null || typeof agent !== 'object') return undefined
  if (typeof agent.id === 'string' && agent.id !== '') return agent.id
  const session = agent.session
  if (session !== null && typeof session === 'object' && typeof session.id === 'string') return session.id
  return undefined
}

/** 从 MCP 工具名拆服务器名：mcp__<server>__<tool>。 */
function mcpServerOf(name) {
  if (typeof name !== 'string' || !name.startsWith('mcp__')) return undefined
  const rest = name.slice('mcp__'.length)
  const at = rest.indexOf('__')
  if (at <= 0) return undefined
  return rest.slice(0, at)
}

function boundsOf(window) {
  const windowK = typeof window === 'number' && Number.isFinite(window) && window > 0
    ? Math.max(1, Math.round(window / BYTES_PER_K))
    : null
  const maxK = windowK === null
    ? FALLBACK_MAX_K
    : Math.max(MIN_K, Math.floor(windowK * CAP_RATIO))
  return {
    minK: MIN_K,
    maxK,
    stepK: 1,
    windowK,
    capPercent: Math.round(CAP_RATIO * 100),
  }
}

/** 把用户给的值夹进滑杆范围；非数字返回 null。 */
function clampTokens(value, bounds) {
  const tokens = Number(value)
  if (!Number.isFinite(tokens) || tokens <= 0) return null
  const min = bounds.minK * BYTES_PER_K
  const max = bounds.maxK * BYTES_PER_K
  return Math.round(Math.min(max, Math.max(min, tokens)))
}

/* ─────────────────────────── 状态读写 ─────────────────────────── */

async function readJsonFile(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * 会话策略。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function createSessionPolicy(ctx) {
  /** 磁盘权威副本在内存里的镜像。 */
  let state = { version: 1, sessions: {} }
  /**
   * 旧插件留下的比例阈值：只有换算成绝对量才用得上，
   * 而换算需要窗口，所以先搁在这里，等某次量到窗口再落盘。
   * @type {Record<string, number>}
   */
  const legacyRatios = {}
  /** 由 index.js 装配进来的三块能力。 */
  let attached = null

  const saveState = () => writeJsonAtomic(STATE_PATH, state)

  async function loadState() {
    const raw = await readJsonFile(STATE_PATH)
    if (raw !== undefined) {
      const sessions = {}
      if (raw !== null && typeof raw === 'object' && raw.sessions !== null && typeof raw.sessions === 'object') {
        for (const [sessionId, value] of Object.entries(raw.sessions)) {
          const normalized = normalizeSession(value)
          if (!isEmptyPolicy(normalized)) sessions[sessionId] = normalized
        }
      }
      state = { version: 1, sessions }
      return
    }
    await migrateLegacy()
  }

  /** 旧上下文控制插件的数据：开关照搬，比例阈值留待换算。 */
  async function migrateLegacy() {
    const legacy = await readJsonFile(LEGACY_PATH)
    const sessions = {}
    if (legacy !== null && typeof legacy === 'object' && legacy.sessions !== null && typeof legacy.sessions === 'object') {
      for (const [sessionId, value] of Object.entries(legacy.sessions)) {
        const normalized = normalizeSession({ offTools: value?.offTools, offMcp: value?.offMcp, offSkills: value?.offSkills })
        const ratio = Number(value?.threshold)
        if (Number.isFinite(ratio) && ratio > 0 && ratio < 1) legacyRatios[sessionId] = ratio
        if (!isEmptyPolicy(normalized)) sessions[sessionId] = normalized
      }
    }
    state = { version: 1, sessions }
    if (Object.keys(sessions).length > 0 || existsSync(LEGACY_PATH)) {
      try {
        await saveState()
      } catch (error) {
        console.warn('[三头六臂·会话] 迁移旧设置失败：', errorMessage(error))
      }
    }
  }

  const policyOf = (sessionId) => {
    const entry = state.sessions[sessionId]
    return entry === undefined ? emptySession() : normalizeSession(entry)
  }

  const offListOf = (agent, field) => {
    const sessionId = sessionIdOf(agent)
    if (sessionId === undefined) return []
    return policyOf(sessionId)[field]
  }

  /** 活着的会话对象（面板要读窗口、要判断在线与否）。 */
  const agentOf = (sessionId) => {
    const agents = serviceOf(ctx, 'agents')
    if (agents === undefined || typeof agents.get !== 'function') return undefined
    try {
      return agents.get(sessionId)
    } catch {
      return undefined
    }
  }

  function windowOf(agent) {
    const tokenMeter = serviceOf(ctx, 'tokenMeter')
    if (tokenMeter === undefined || agent === undefined || agent === null) return undefined
    const session = agent.session
    if (session === undefined || session === null) return undefined
    try {
      const measured = tokenMeter.contextPressure(session)
      const window = Number(measured?.contextWindow)
      return Number.isFinite(window) && window > 0 ? window : undefined
    } catch {
      return undefined
    }
  }

  function pressureTokensOf(agent) {
    const tokenMeter = serviceOf(ctx, 'tokenMeter')
    if (tokenMeter === undefined || agent === undefined || agent === null) return undefined
    const session = agent.session
    if (session === undefined || session === null) return undefined
    try {
      const measured = tokenMeter.contextPressure(session)
      const tokens = Number(measured?.pressureTokens)
      return Number.isFinite(tokens) && tokens >= 0 ? tokens : undefined
    } catch {
      return undefined
    }
  }

  /**
   * 旧比例阈值换算成绝对量：必须有窗口才知道 60% 是多少 K。
   * 换算完立刻落盘，之后就是普通值。
   */
  async function flushLegacyRatio(sessionId, bounds) {
    const ratio = legacyRatios[sessionId]
    if (ratio === undefined || bounds.windowK === null) return
    delete legacyRatios[sessionId]
    const policy = policyOf(sessionId)
    if (policy.thresholdTokens !== null) return
    const tokens = clampTokens(ratio * bounds.windowK * BYTES_PER_K, bounds)
    if (tokens === null) return
    state.sessions[sessionId] = { ...policy, thresholdTokens: tokens }
    try {
      await saveState()
    } catch (error) {
      console.warn('[三头六臂·会话] 写回换算后的阈值失败：', errorMessage(error))
    }
  }

  /* ───────────────────────── 面板数据 ───────────────────────── */

  /** 全局名单里「从会话拿掉」的工具：会话面板要把它们当成全局关掉。 */
  function globalHiddenTools() {
    try {
      const names = attached === null ? undefined : attached.hiddenToolNames?.()
      return new Set(Array.isArray(names) ? names.filter((name) => typeof name === 'string' && name !== '') : [])
    } catch {
      return new Set()
    }
  }

  function toolView(entry, sets, hiddenGlobal) {
    const globalHidden = entry.enabled === false || hiddenGlobal.has(entry.name)
    const serverHidden = entry.server !== undefined && sets.offMcp.has(entry.server)
    const forced = sets.onTools.has(entry.name)
      || (entry.server !== undefined && sets.onMcp.has(entry.server))
    const sessionOff = sets.offTools.has(entry.name) || serverHidden
    return {
      name: entry.name,
      kind: entry.kind,
      category: entry.category ?? (entry.kind === 'mcp' ? 'mcp' : 'plugin'),
      ...entry.server === undefined ? {} : { server: entry.server },
      ...entry.serverTitle === undefined ? {} : { serverTitle: entry.serverTitle },
      label: entry.label ?? '',
      description: entry.description ?? '',
      detail: entry.detail ?? entry.description ?? '',
      globalHidden,
      serverHidden,
      forced,
      enabled: forced ? true : (globalHidden ? false : !sessionOff),
    }
  }

  function mcpView(entries, sets, hiddenGlobal) {
    const grouped = new Map()
    for (const entry of entries) {
      if (entry.kind !== 'mcp' || entry.server === undefined) continue
      if (!grouped.has(entry.server)) {
        grouped.set(entry.server, { server: entry.server, title: entry.serverTitle ?? '', count: 0, anyVisible: false })
      }
      const group = grouped.get(entry.server)
      group.count += 1
      if (entry.enabled !== false && !hiddenGlobal.has(entry.name)) group.anyVisible = true
    }
    return [...grouped.values()]
      .map(({ anyVisible, ...group }) => {
        const globalHidden = !anyVisible
        const forced = sets.onMcp.has(group.server)
        return {
          ...group,
          globalHidden,
          forced,
          enabled: forced ? true : (globalHidden ? false : !sets.offMcp.has(group.server)),
        }
      })
      .sort((left, right) => left.server.localeCompare(right.server))
  }

  /** 面板基础数据：策略、窗口、进度。目录很贵，单独按需取。 */
  async function basePayloadOf(sessionId) {
    const agent = agentOf(sessionId)
    const window = windowOf(agent)
    const bounds = boundsOf(window)
    await flushLegacyRatio(sessionId, bounds)
    // 刚才可能刚把旧的比例阈值换算落盘，重新读一遍才是最新的。
    const policy = policyOf(sessionId)
    return {
      ok: true,
      session: sessionId,
      live: agent !== undefined,
      policy,
      bounds,
      pressure: pressureTokensOf(agent) ?? null,
    }
  }

  /**
   * @param {string} sessionId
   * @param {{ withCatalog?: boolean }} [options]
   *   只为改阈值时带 withCatalog: false——返回体里不要目录，
   *   宿主就不用为了拖一下滑杆重建整个工具/技能目录。
   */
  async function payloadOf(sessionId, options = {}) {
    const base = await basePayloadOf(sessionId)
    if (options.withCatalog === false) return base

    const policy = base.policy
    const sets = {
      offTools: new Set(policy.offTools),
      offMcp: new Set(policy.offMcp),
      onTools: new Set(policy.onTools),
      onMcp: new Set(policy.onMcp),
    }
    const offSkills = new Set(policy.offSkills)
    const onSkills = new Set(policy.onSkills)
    const hiddenGlobal = globalHiddenTools()

    let toolEntries = []
    if (attached !== null && typeof attached.tools?.catalog === 'function') {
      try {
        // 传 agent：只列这个会话真正能看到的工具，别把别的预设的工具混进来。
        const globalCatalog = await attached.tools.catalog(base.live ? agentOf(sessionId) : undefined)
        toolEntries = Array.isArray(globalCatalog?.tools) ? globalCatalog.tools : []
      } catch (error) {
        console.warn('[三头六臂·会话] 工具目录读取失败：', errorMessage(error))
      }
    }
    const tools = toolEntries.map((entry) => toolView(entry, sets, hiddenGlobal))

    let skills = []
    if (attached !== null && typeof attached.skills?.catalog === 'function') {
      try {
        const skillCatalog = await attached.skills.catalog(offSkills, onSkills)
        skills = (Array.isArray(skillCatalog?.items) ? skillCatalog.items : []).map((item) => ({
          name: item.name,
          group: item.group ?? 'thirdparty',
          label: item.label ?? '',
          description: item.description ?? '',
          globalHidden: item.globalHidden === true,
          forced: item.forced === true,
          enabled: item.enabled !== false,
        }))
      } catch (error) {
        console.warn('[三头六臂·会话] 技能目录读取失败：', errorMessage(error))
      }
    }

    return {
      ...base,
      policy: {
        ...policy,
        offSkills: [...offSkills].sort(),
        onSkills: [...onSkills].sort(),
      },
      catalog: {
        mcp: mcpView(toolEntries, sets, hiddenGlobal),
        tools,
        skills,
      },
    }
  }

  /* ───────────────────────── 策略写入 ───────────────────────── */

  /** 会改变影子名单的字段：只有它们变了才值得重装一遍。 */
  const LIST_FIELDS = ['offTools', 'offMcp', 'offSkills', 'onTools', 'onMcp', 'onSkills']

  async function applyPatch(sessionId, patch) {
    const current = policyOf(sessionId)
    const window = windowOf(agentOf(sessionId))
    const bounds = boundsOf(window)
    const listChanged = LIST_FIELDS.some((field) => patch[field] !== undefined)
    const next = normalizeSession({
      thresholdTokens: patch.thresholdTokens === undefined ? current.thresholdTokens : patch.thresholdTokens,
      offTools: patch.offTools === undefined ? current.offTools : patch.offTools,
      offMcp: patch.offMcp === undefined ? current.offMcp : patch.offMcp,
      offSkills: patch.offSkills === undefined ? current.offSkills : patch.offSkills,
      onTools: patch.onTools === undefined ? current.onTools : patch.onTools,
      onMcp: patch.onMcp === undefined ? current.onMcp : patch.onMcp,
      onSkills: patch.onSkills === undefined ? current.onSkills : patch.onSkills,
    })
    if (patch.thresholdTokens !== undefined) {
      next.thresholdTokens = next.thresholdTokens === null ? null : clampTokens(next.thresholdTokens, bounds)
    }
    if (isEmptyPolicy(next)) delete state.sessions[sessionId]
    else state.sessions[sessionId] = next
    await saveState()

    // 只改阈值时不用动影子：影子是按名单算的，重装纯属白费力气。
    if (listChanged) {
      // 新关掉的技能要先读到真身正文，才能装同名的影子。
      const addedSkills = next.offSkills.filter((name) => !current.offSkills.includes(name))
      if (addedSkills.length > 0 && attached !== null && typeof attached.skills?.ensureDefinitions === 'function') {
        try {
          await attached.skills.ensureDefinitions(addedSkills)
        } catch (error) {
          console.warn('[三头六臂·会话] 读取技能正文失败：', errorMessage(error))
        }
      }
      if (attached !== null && typeof attached.resync === 'function') {
        await attached.resync()
      }
    }
    return next
  }

  /* ───────────────────────── 压缩 ───────────────────────── */

  /**
   * 会话回到空闲时按阈值压缩。
   *
   * 宿主并不广播 `turn/end`（那是会话日志的事件类型，不是 Cordis 事件），
   * 真正能挂的是 `agent/status`：一轮结束、Agent 变成 idle 时发。
   * compactNow 要求「idle 且没有排队的唤醒工作」，所以在 idle 这一刻调才对；
   * 忙的时候调会被包成 busy 错误，直接吞掉，等下一次 idle。
   */
  async function compactIfNeeded(agent, sessionId) {
    const tokenMeter = serviceOf(ctx, 'tokenMeter')
    const compaction = serviceOf(ctx, 'compaction')
    if (tokenMeter === undefined || compaction === undefined || typeof compaction.compactNow !== 'function') return
    // 旧插件的比例阈值可能还没换算（用户没打开过会话面板），这里顺手补上。
    if (legacyRatios[sessionId] !== undefined) {
      await flushLegacyRatio(sessionId, boundsOf(windowOf(agent)))
    }
    const policy = policyOf(sessionId)
    if (policy.thresholdTokens === null) return
    const tokens = pressureTokensOf(agent)
    if (tokens === undefined || tokens < policy.thresholdTokens) return
    try {
      await compaction.compactNow(agent, new AbortController().signal)
      console.log(`[三头六臂·会话] 已按阈值压缩 ${sessionId}：${tokens} / ${policy.thresholdTokens}`)
    } catch (error) {
      console.warn('[三头六臂·会话] 阈值压缩失败：', errorMessage(error))
    }
  }

  const ready = loadState()

  /* ───────────────────────── 装配与路由 ───────────────────────── */

  function attach(config) {
    attached = config

    ctx.effect(() => ctx.on('agent/status', (payload) => {
      const agent = payload !== null && typeof payload === 'object' && payload.agent !== undefined ? payload.agent : payload
      const status = payload !== null && typeof payload === 'object' ? payload.status : undefined
      // 只认回归空闲：running / stopping 期间调 compactNow 会报 busy。
      if (status !== undefined && status !== 'idle') return
      const sessionId = sessionIdOf(agent)
      if (sessionId === undefined) return
      void ready
        .then(() => compactIfNeeded(agent, sessionId))
        .catch((error) => {
          console.warn('[三头六臂·会话] 空闲检查失败：', errorMessage(error))
        })
    }), '三头六臂·会话: threshold compaction')

    ctx.inject(['webServer'], (scope) => {
      const webServer = serviceOf(scope, 'webServer')
      if (webServer === undefined) {
        console.warn('[三头六臂·会话] webServer 不可用，会话面板未启动')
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

      const disposers = []

      scope.effect(() => {
        // 客户端打点：只用来排时间线，不参与任何业务。
        disposers.push(webServer.register({
          kind: 'exact',
          path: ROUTE_TIMING,
          handler: (req, res) => {
            const params = queryOf(req)
            const event = String(params.get('event') ?? '').slice(0, 80)
            if (event !== '') {
              logTiming('client', event, {
                pageMs: params.get('t') ?? '',
                visibility: params.get('v') ?? '',
              })
            }
            sendJson(res, 200, { ok: true })
          },
        }))

        disposers.push(webServer.register({
          kind: 'exact',
          path: ROUTE_STATE,
          handler: (req, res) => {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
              sendJson(res, 405, { ok: false, reason: 'method-not-allowed' }, { allow: 'GET, HEAD' })
              return
            }
            handle(req, res, async () => {
              await ready
              const params = queryOf(req)
              const sessionId = String(params.get('session') ?? '').trim()
              if (sessionId === '') {
                sendJson(res, 400, { ok: false, reason: 'missing-session' })
                return
              }
              // 默认带目录；catalog=0 只给策略和窗口，输入框那个入口平时用这个。
              const withCatalog = params.get('catalog') !== '0'
              sendJson(res, 200, await payloadOf(sessionId, { withCatalog }))
            })
          },
        }))

        disposers.push(webServer.register({
          kind: 'exact',
          path: ROUTE_POLICY,
          handler: (req, res) => {
            if (requireJsonPost(req, res)) return
            handle(req, res, async () => {
              await ready
              const body = await readJsonBody(req)
              const sessionId = String(body?.session ?? '').trim()
              if (sessionId === '') {
                sendJson(res, 400, { ok: false, reason: 'missing-session' })
                return
              }
              const patch = body?.patch
              if (patch === null || typeof patch !== 'object') {
                sendJson(res, 400, { ok: false, reason: 'bad-patch' })
                return
              }
              await applyPatch(sessionId, patch)
              // 只改阈值时不回目录，省掉一次重建；前端把新策略合进旧数据就行。
              const wantsCatalog = LIST_FIELDS.some((field) => patch[field] !== undefined)
              sendJson(res, 200, await payloadOf(sessionId, { withCatalog: wantsCatalog }))
            })
          },
        }))

        console.log('[三头六臂·会话] 接口已就绪')
        return () => {
          for (const dispose of disposers) {
            try {
              dispose?.()
            } catch {
              /* 忽略 */
            }
          }
        }
      }, '三头六臂·会话: routes')
    })
  }

  return {
    ready,
    attach,
    policyOf,
    /** 会话关掉的工具名（供工具页做影子）。 */
    offToolNames: (agent) => offListOf(agent, 'offTools'),
    /** 会话关掉的 MCP 服务器名（供工具页展开成工具名）。 */
    offMcpServers: (agent) => offListOf(agent, 'offMcp'),
    /** 会话关掉的技能名（供技能页做影子）。 */
    offSkillNames: (agent) => offListOf(agent, 'offSkills'),
    /** 会话强行打开的工具 / 服务器 / 技能：全局关着的，这个会话要例外。 */
    onToolNames: (agent) => offListOf(agent, 'onTools'),
    onMcpServers: (agent) => offListOf(agent, 'onMcp'),
    onSkillNames: (agent) => offListOf(agent, 'onSkills'),
    /** 所有会话关掉的技能名并集：技能页要提前读好真身正文。 */
    allOffSkillNames: () => {
      const names = new Set()
      for (const entry of Object.values(state.sessions)) {
        for (const name of entry.offSkills ?? []) names.add(name)
      }
      return [...names]
    },
  }
}
