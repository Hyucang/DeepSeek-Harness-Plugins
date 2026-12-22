/**
 * 工作台 —— Host 半。
 *
 * 只做一件事：把每个会话「当前执行到哪一步」整理成一份只读快照，前端在工作台
 * 打开时轮询。数据全部来自本进程已提交的会话事件，不写文件、不改会话、不请求模型。
 *
 * 快照字段（每个会话一条）：
 *   { id, phase: 'idle' | 'thinking' | 'tool', step, tools, tool, turnStart, at }
 *   - phase     idle 空闲 / thinking 思考中 / tool 正在执行工具
 *   - step      当前回合里的第几步（step/start 的 step）
 *   - tools     本回合已调用的工具次数
 *   - tool      正在执行的工具名（phase === 'tool' 时有效）
 *   - turnStart 本回合开始时间（epoch ms，用于前端显示真实已运行时长）
 *   - at        最后一条事件时间
 *
 * 路由只接受本机 loopback，且是 GET 只读。
 */

import { appendFile, readFile, stat, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { applyDispatch } from './dispatch.js'

const ROUTE_ACTIVITY = '/workbench/activity'
/** 八卦盘组件（静态文件），由本机 loopback 提供给浏览器半。 */
const ROUTE_DISK = '/workbench/disk.js'
/** 派活：把一句话投给指定会话，等价于切过去按回车。 */
/** 超过这个时间没有事件的会话不再出现在快照里。 */
const STALE_MS = 3 * 60 * 60 * 1000

const DISK_FILE = fileURLToPath(new URL('./view/disk.js', import.meta.url))
/** 回盘逻辑的自述日志：前端把它自己的判断写进来，便于事后对账。 */
const LOG_FILE = fileURLToPath(new URL('./_idle.jsonl', import.meta.url))
const LOG_MAX_BYTES = 256 * 1024

function readRequestJson(req, limit) {
  return new Promise((resolve) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) { resolve(null); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (raw === '') { resolve({}); return }
      try { resolve(JSON.parse(raw)) } catch { resolve(null) }
    })
    req.on('error', () => resolve(null))
  })
}

function sendJs(res, status, text, head) {
  const body = Buffer.isBuffer(text) ? text : Buffer.from(String(text), 'utf8')
  res.writeHead(status, {
    'content-type': 'text/javascript; charset=utf-8',
    'cache-control': 'no-cache',
    'content-length': body.length,
  })
  if (head) res.end()
  else res.end(body)
}

function isLoopbackHost(hostHeader) {
  const host = String(hostHeader ?? '').trim().toLowerCase()
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)
}

/* 路由里的 async 抛错没人接：包一层，出错回 500，别让整个宿主进程陪葬 */
function guarded(name, handler) {
  return function (req, res) {
    const fail = (error) => {
      console.warn('[workbench] ' + name + ' 处理失败：', error)
      try {
        if (!res.headersSent) sendJson(res, 500, { ok: false, reason: 'internal' })
      } catch {
        /* 客户端早断了，写不回去就算了 */
      }
    }
    try {
      const out = handler(req, res)
      if (out && typeof out.then === 'function') out.catch(fail)
    } catch (error) {
      fail(error)
    }
  }
}

/* 只认自己人：跨站页面带上 Origin 就来路不正（Host 仍是 127.0.0.1，挡不住） */
function sameOrigin(req) {
  const origin = req.headers && req.headers.origin
  if (typeof origin !== 'string' || origin === '') return true
  try {
    return new URL(origin).host === (req.headers.host || '')
  } catch {
    return false
  }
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

function emptyActivity(id) {
  return { id, phase: 'idle', step: 0, tools: 0, tool: null, turnStart: 0, at: 0 }
}

/**
 * 折叠一条会话事件。返回同一个对象表示这条事件与执行阶段无关。
 * @param {object} record 当前记录
 * @param {object} event 会话事件
 */
function fold(record, event) {
  const data = event.data && typeof event.data === 'object' ? event.data : {}
  const at = Number.isFinite(event.time) ? event.time : Date.now()
  switch (event.type) {
    case 'turn/start':
      return { ...record, phase: 'thinking', step: 0, tools: 0, tool: null, turnStart: at, at }
    case 'step/start':
      // The stored step number is session-wide, not per turn, so count this turn's
      // steps here — that is what “第几步” means on the board.
      return { ...record, phase: 'thinking', step: record.step + 1, tool: null, at }
    case 'assistant/message':
      return { ...record, phase: 'thinking', tool: null, at }
    case 'tool/call':
      return {
        ...record,
        phase: 'tool',
        tool: typeof data.name === 'string' && data.name !== '' ? data.name : 'tool',
        tools: record.tools + 1,
        at,
      }
    case 'tool/result':
      return { ...record, phase: 'thinking', tool: null, at }
    case 'turn/end':
      return { ...record, phase: 'idle', step: 0, tools: 0, tool: null, turnStart: 0, at }
    default:
      return record
  }
}

/** 从一个已有会话的日志尾部还原执行状态（面板打开时已经在跑的会话也能显示进度）。 */
function seedFromSession(session) {
  const record = emptyActivity(session.id)
  let events = []
  try {
    // The Session keeps its raw log on a TypeScript-private field; there is no
    // public accessor in this build, so read it defensively and fall back to the
    // surface shape if a future release renames it.
    if (Array.isArray(session.log)) events = session.log
    else if (Array.isArray(session.events)) events = session.events
    else if (session.surface && Array.isArray(session.surface.events)) events = session.surface.events
  } catch {
    events = []
  }
  if (events.length === 0) return record
  let start = 0
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index] && events[index].type === 'turn/start') {
      start = index
      break
    }
  }
  let current = record
  for (let index = start; index < events.length; index += 1) {
    current = fold(current, events[index])
  }
  return current
}

export function apply(ctx, config) {
  ctx.inject(['webServer'], (scope) => {
    const webServer = typeof scope.get === 'function' ? scope.get('webServer') : undefined
    if (webServer === undefined) {
      console.warn('[workbench] webServer 不可用，执行进度接口未启动')
      return
    }

    /** sessionId -> record */
    const state = new Map()
    let seeded = false

    const seedAll = () => {
      if (seeded) return
      let sessions
      try {
        // The live Session store covers every Session in this process, including
        // ones whose Agent is not currently registered.
        const store = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
        sessions = store && typeof store.list === 'function' ? store.list() : undefined
        if (sessions === undefined) {
          const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
          sessions = agents && typeof agents.list === 'function'
            ? agents.list().map((agent) => agent && agent.session).filter(Boolean)
            : undefined
        }
      } catch {
        sessions = undefined
      }
      if (!Array.isArray(sessions)) return
      try {
        for (const session of sessions) {
          if (!session || typeof session.id !== 'string') continue
          state.set(session.id, seedFromSession(session))
        }
        // Mark seeded only after a successful pass, so an early request that ran
        // before the Session store existed does not freeze the board's progress.
        seeded = true
      } catch (error) {
        console.warn('[workbench] 读取运行中会话失败：', error)
      }
    }

    scope.effect(() => {
      const off = scope.on('session/event', (session, event) => {
        if (!session || typeof session.id !== 'string' || !event) return
        const current = state.get(session.id) || emptyActivity(session.id)
        const next = fold(current, event)
        if (next !== current) state.set(session.id, next)
      })
      return () => {
        off?.()
      }
    }, 'workbench: activity fold')

    scope.effect(() => {
      const dispose = webServer.register({
        kind: 'exact',
        path: ROUTE_ACTIVITY,
        handler: (req, res) => {
          if (!sameOrigin(req)) {
            sendJson(res, 403, { ok: false, reason: 'forbidden-origin' })
            return
          }
          if (!isLoopbackHost(req.headers?.host)) {
            sendJson(res, 403, { ok: false, reason: 'forbidden-host' })
            return
          }
          seedAll()
          const now = Date.now()
          for (const [id, record] of state) {
            if (now - (record.at || 0) > STALE_MS) state.delete(id)
          }
          const sessions = []
          for (const record of state.values()) {
            sessions.push({
              id: record.id,
              phase: record.phase,
              step: record.step,
              tools: record.tools,
              tool: record.tool,
              turnStart: record.turnStart,
              at: record.at,
            })
          }
          sendJson(res, 200, { ok: true, now, sessions })
        },
      })
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略卸载期错误 */
        }
      }
    }, 'workbench: activity route')

    /* 工作区归到哪一象的默认规则：属于个人配置，由 profile 覆盖下发，插件本体不写死工作区名。 */
    scope.effect(() => {
      const dispose = webServer.register({
        kind: 'exact',
        path: '/workbench/config',
        handler: (req, res) => {
          if (!sameOrigin(req) || !isLoopbackHost(req.headers?.host)) {
            sendJson(res, 403, { ok: false, reason: 'forbidden' })
            return
          }
          const raw = config && config.quadWorkspaces && typeof config.quadWorkspaces === 'object'
            ? config.quadWorkspaces
            : {}
          const quadWorkspaces = {}
          for (const key of ['zhu', 'qing', 'su']) {
            quadWorkspaces[key] = Array.isArray(raw[key])
              ? raw[key].map((one) => String(one).trim()).filter((one) => one !== '')
              : []
          }
          sendJson(res, 200, { ok: true, quadWorkspaces })
        },
      })
      return () => {
        try { dispose?.() } catch { /* 忽略卸载期错误 */ }
      }
    }, 'workbench: config route')

    /* 诊断用：宿主自己眼里有多少会话。
       只读，不写任何东西 —— 侧栏空、标题变成 session id 时，用它区分
       「宿主真的没有这些会话」和「宿主有、只是界面没画出来」。 */
    scope.effect(() => {
      const dispose = webServer.register({
        kind: 'exact',
        path: '/workbench/probe',
        handler: guarded('probe', async (req, res) => {
          if (!sameOrigin(req) || !isLoopbackHost(req.headers?.host)) {
            sendJson(res, 403, { ok: false, reason: 'forbidden' })
            return
          }
          const out = { ok: true, at: Date.now() }
          try {
            const store = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
            const list = store && typeof store.list === 'function' ? store.list() : null
            out.store = Array.isArray(list)
              ? { count: list.length, ids: list.slice(0, 30).map((one) => one && one.id) }
              : { error: 'sessions 服务不可用' }
          } catch (error) {
            out.store = { error: String(error && error.message ? error.message : error) }
          }
          try {
            const controller = typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined
            const page = controller && typeof controller.list === 'function' ? await controller.list({}) : null
            const items = (page && page.items) || []
            out.controller = {
              count: items.length,
              total: page === null ? null : page.total,
              ids: items.slice(0, 30).map((one) => one && one.sessionId),
            }
            /* 侧栏是「工作区登记的会话 ∩ 列表」，两边的差额就是根因所在：
               registeredButUnlisted 非空 = 列表少给了，行会整条不见；
               untitled 非空 = 列表给了但没标题/目录，侧栏会显示成 session id。 */
            const listed = new Set(items.map((one) => one && one.sessionId))
            const byId = new Map(items.map((one) => [one && one.sessionId, one]))
            out.untitled = items
              .filter((one) => one && !one.title && !one.cwd)
              .slice(0, 12)
              .map((one) => ({ id: one.sessionId, blank: one.blank, format: one.formatStatus }))
            try {
              const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
              const workspaces = registry && typeof registry.list === 'function' ? registry.list() : []
              const registered = []
              for (const one of workspaces) {
                for (const id of one.sessionIds || []) registered.push(id)
              }
              out.workspaces = workspaces.map((one) => ({
                title: one.title,
                count: (one.sessionIds || []).length,
              }))
              out.registeredButUnlisted = registered.filter((id) => !listed.has(id)).slice(0, 20)
              out.listedButUnregistered = items
                .map((one) => one && one.sessionId)
                .filter((id) => typeof id === 'string' && !registered.includes(id))
                .slice(0, 20)
              void byId
            } catch (error) {
              out.workspacesError = String(error && error.message ? error.message : error)
            }
          } catch (error) {
            out.controller = { error: String(error && error.message ? error.message : error) }
          }
          sendJson(res, 200, out)
        }),
      })
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略卸载期错误 */
        }
      }
    }, 'workbench: probe route')

    /* 前端回盘逻辑的自述：写几行 JSON，事后一眼能看出卡在哪一步。 */
    scope.effect(() => {
      const dispose = webServer.register({
        kind: 'exact',
        path: '/workbench/log',
        handler: guarded('log', async (req, res) => {
          if (!isLoopbackHost(req.headers?.host) || !sameOrigin(req)) {
            sendJson(res, 403, { ok: false, reason: 'forbidden' })
            return
          }
          if ((req.method || 'GET') !== 'POST') {
            sendJson(res, 405, { ok: false, reason: 'method-not-allowed' })
            return
          }
          const body = await readRequestJson(req, 16384)
          if (body === null) {
            sendJson(res, 400, { ok: false, reason: 'bad-json' })
            return
          }
          const line = JSON.stringify({ at: Date.now(), ...body }) + '\n'
          try {
            const info = await stat(LOG_FILE).catch(() => null)
            if (info && info.size > LOG_MAX_BYTES) await writeFile(LOG_FILE, '', 'utf8')
            await appendFile(LOG_FILE, line, 'utf8')
          } catch (error) {
            console.warn('[workbench] 日志写入失败：', error)
            sendJson(res, 500, { ok: false, reason: 'write-failed' })
            return
          }
          sendJson(res, 200, { ok: true })
        }),
      })
      return () => {
        try { dispose?.() } catch { /* 忽略 */ }
      }
    }, 'workbench: log route')

    // The bagua disk is a plain browser script (no bundler); serve it next to the
    // activity route so the client half can load it with a <script> tag.
    scope.effect(() => {
      const dispose = webServer.register({
        kind: 'exact',
        path: ROUTE_DISK,
        handler: guarded('disk.js', async (req, res) => {
          if (!isLoopbackHost(req.headers?.host) || !sameOrigin(req)) {
            res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
            res.end('forbidden')
            return
          }
          const method = req.method || 'GET'
          if (method !== 'GET' && method !== 'HEAD') {
            res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' })
            res.end('method not allowed')
            return
          }
          let body
          try {
            body = await readFile(DISK_FILE)
          } catch (error) {
            console.warn('[workbench] 盘组件读取失败：', error)
            sendJs(res, 404, '/* workbench: view/disk.js missing */', method === 'HEAD')
            return
          }
          sendJs(res, 200, body, method === 'HEAD')
        }),
      })
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略卸载期错误 */
        }
      }
    }, 'workbench: disk route')

    /* 派发：原来是「会话调度台」那块插件，现在并进盘里 ——
       白半边派发、黑半边精炼，规矩与记录从那两枚鱼眼开。
       路由仍旧在 /dispatcher/*：规矩、记录、精炼缓存都还是原来那几个文件。 */
    scope.effect(() => applyDispatch(ctx, {
      webServer,
      config: {
        workspacePath: config && config.dispatchWorkspacePath,
        title: (config && config.dispatchTitle) || '调度台',
        preset: (config && config.dispatchPreset) || 'dispatcher',
        distillerPreset: (config && config.distillerPreset) || 'distiller',
        dispatcherEffort: (config && config.dispatcherEffort) || 'low',
        aliasesFile: config && config.aliasesFile,
        rulesFile: config && config.rulesFile,
        logFile: config && config.logFile,
      },
    }), 'workbench: dispatch routes')

    console.log('[workbench] 执行进度接口已就绪：' + ROUTE_ACTIVITY)
    console.log('[workbench] 八卦盘组件已挂载：' + ROUTE_DISK)
  })
}
