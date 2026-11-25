/**
 * 任务面板 —— Host half。
 *
 * 只做一件事：读写 `~/.dsh/task-panel/tasks.json`，给前端提供任务接口。
 *
 * 任务结构：
 *   { id, title, note, status: 'todo' | 'doing' | 'done',
 *     priority: 0..3, order, createdAt, updatedAt, completedAt }
 *
 * 拆分前的旧数据在 `~/.dsh/task-usage/tasks.json`，首次读取时自动迁移；
 * 旧任务缺少的字段（priority / order / completedAt）在读取时补齐。
 *
 * 接口全部是 GET（宿主的 webServer 只注册 GET），写操作靠查询参数，并额外要求
 * `x-dsh-client: 1` 头，避免被浏览器预取或第三方页面误触发。
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const DATA_DIR = join(homedir(), '.dsh', 'task-panel')
const TASKS_PATH = join(DATA_DIR, 'tasks.json')
/** 拆分前的位置，只在本地文件还不存在时读一次做迁移。 */
const LEGACY_TASKS_PATH = join(homedir(), '.dsh', 'task-usage', 'tasks.json')

const ROUTE_TASKS = '/task-panel/tasks'
const ROUTE_ADD = '/task-panel/tasks/add'
const ROUTE_SET = '/task-panel/tasks/set'
const ROUTE_DELETE = '/task-panel/tasks/delete'
const ROUTE_REORDER = '/task-panel/tasks/reorder'
const ROUTE_CLEAR = '/task-panel/tasks/clear'

const STATUSES = ['todo', 'doing', 'done']
const MAX_TITLE = 300
const MAX_NOTE = 4000

/** 只接受本机 loopback。 */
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
  // 临时名必须唯一：并发写共用同一个 tmp 会互相覆盖内容，rename 还可能 ENOENT。
  const tmp = `${path}.tmp-${process.pid}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  try {
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

/**
 * 写串行化。所有写操作都是「整表读 → 改一条 → 整表写回」，
 * 不排队的话两个并发请求会各自基于同一份快照写回，后写的覆盖先写的。
 */
let writeChain = Promise.resolve()
function withLock(fn) {
  const run = writeChain.then(fn, fn)
  // 队列本身不能因为某一次失败而卡死；调用方仍能拿到自己这次的错误。
  writeChain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

function clampText(value, max) {
  return String(value ?? '').replace(/\r\n?/g, '\n').slice(0, max)
}

function normalizeStatus(value) {
  const text = String(value ?? '').trim()
  return STATUSES.includes(text) ? text : 'todo'
}

/**
 * 路由入参用：缺省走 fallback，非法值返回 null 交给调用方拒绝。
 *
 * 和 normalizeStatus 分工不同 —— 那个是修文件里的坏数据，静默回退没关系；
 * 接口入参静默回退会把「传错了」变成「改错了」，比如 clear?status=乱写 会清空待办组。
 */
function parseStatus(value, fallback) {
  if (value === null || value === undefined) return fallback
  const text = String(value).trim()
  return STATUSES.includes(text) ? text : null
}

function normalizePriority(value) {
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 && n <= 3 ? n : 0
}

/** 补齐旧版本任务缺失的字段，保证前端拿到的一定是完整结构。 */
function normalizeTask(raw, index, now) {
  const id = typeof raw?.id === 'string' ? raw.id : ''
  const title = clampText(raw?.title, MAX_TITLE).trim()
  if (id === '' || title === '') return null
  const status = normalizeStatus(raw?.status)
  const createdAt = Number.isFinite(Number(raw?.createdAt)) && Number(raw.createdAt) > 0 ? Number(raw.createdAt) : now
  const updatedAt = Number.isFinite(Number(raw?.updatedAt)) && Number(raw.updatedAt) > 0 ? Number(raw.updatedAt) : createdAt
  const order = Number.isFinite(Number(raw?.order)) ? Number(raw.order) : index
  const completedAtRaw = Number(raw?.completedAt)
  return {
    id,
    title,
    note: clampText(raw?.note, MAX_NOTE),
    status,
    priority: normalizePriority(raw?.priority),
    order,
    createdAt,
    updatedAt,
    completedAt: status === 'done' ? (completedAtRaw > 0 ? completedAtRaw : updatedAt) : 0,
  }
}

function sortTasks(tasks) {
  return tasks.slice().sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order
    return b.createdAt - a.createdAt
  })
}

/** 把文件内容解析成任务列表；内容不合法就抛错，由调用方决定怎么处理。 */
function parseTasks(text) {
  const raw = JSON.parse(text)
  const list = Array.isArray(raw?.tasks) ? raw.tasks : []
  const now = Date.now()
  const tasks = []
  list.forEach((item, index) => {
    const task = normalizeTask(item, index, now)
    if (task !== null) tasks.push(task)
  })
  return sortTasks(tasks)
}

/** 读任务：优先新位置，没有就从拆分前的旧文件迁移一次。 */
async function readTasks() {
  let text
  try {
    text = await readFile(TASKS_PATH, 'utf8')
  } catch {
    text = undefined /* 新位置还没有 */
  }

  if (text !== undefined) {
    try {
      return parseTasks(text)
    } catch (err) {
      // 文件在、内容坏了：先留一份备份，再让下面的迁移逻辑接手。绝不静默覆盖。
      const backup = `${TASKS_PATH}.bad-${Date.now()}`
      try {
        await rename(TASKS_PATH, backup)
        console.warn(`[task-panel] tasks.json 无法解析，已备份到 ${backup}：`, err?.message ?? err)
      } catch (renameErr) {
        console.warn('[task-panel] tasks.json 无法解析，且备份失败：', renameErr?.message ?? renameErr)
        return []
      }
    }
  }

  try {
    const legacy = parseTasks(await readFile(LEGACY_TASKS_PATH, 'utf8'))
    try {
      await saveTasks(legacy)
    } catch {
      /* 迁移失败不阻塞读取，下次再试 */
    }
    return legacy
  } catch {
    return []
  }
}

async function saveTasks(tasks) {
  await writeAtomic(TASKS_PATH, { version: 2, tasks })
}

/** 生成一个不重复的短 id。 */
function newId(existing) {
  const used = new Set(existing.map((task) => task.id))
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const id = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
    if (!used.has(id)) return id
  }
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
}

export function apply(ctx) {
  ctx.inject(['webServer'], (scope) => {
    const webServer = typeof scope.get === 'function' ? scope.get('webServer') : undefined
    if (webServer === undefined) {
      console.warn('[task-panel] webServer 不可用，插件未启动')
      return
    }

    /** 统一的请求预处理：本机校验 + 写操作要求客户端头。 */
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

    /**
     * 统一兜底：handler 里任何 await 抛错都必须给客户端一个响应，
     * 否则 res 不结束、前端 fetch 永不 resolve，面板会一直卡在 loading / busy。
     */
    const wrap = (handler) => async (req, res) => {
      try {
        await handler(req, res)
      } catch (err) {
        console.error('[task-panel] 请求失败：', err)
        if (!res.headersSent) sendJson(res, 500, { ok: false, reason: '服务端错误' })
      }
    }

    scope.effect(() => {
      const disposers = []

      /* 列表 */
      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_TASKS,
          handler: wrap(async (req, res) => {
            if (!guard(req, res)) return
            // 也上锁：readTasks 在迁移旧数据时会写盘。
            await withLock(async () => {
              const tasks = await readTasks()
              sendJson(res, 200, { ok: true, path: TASKS_PATH, version: 2, tasks })
            })
          }),
        }),
      )

      /* 新增（也用于撤销删除：带 id 与 createdAt 还原原任务） */
      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_ADD,
          handler: wrap(async (req, res) => {
            if (!guard(req, res, { write: true })) return
            const params = query(req)
            const title = clampText(params.get('title'), MAX_TITLE).trim()
            if (title === '') {
              sendJson(res, 400, { ok: false, reason: '标题不能为空' })
              return
            }
            const status = parseStatus(params.get('status'), 'todo')
            if (status === null) {
              sendJson(res, 400, { ok: false, reason: '非法状态' })
              return
            }
            await withLock(async () => {
              const tasks = await readTasks()
              const now = Date.now()
              const restoredId = clampText(params.get('id'), 80).trim()
              const createdAt = Number(params.get('createdAt'))
              const orderTop = tasks.reduce((min, task) => Math.min(min, task.order), 0) - 1
              const task = {
                id: restoredId !== '' ? restoredId : newId(tasks),
                title,
                note: clampText(params.get('note'), MAX_NOTE),
                status,
                priority: normalizePriority(params.get('priority')),
                order: status === 'done' ? tasks.reduce((max, item) => Math.max(max, item.order), 0) + 1 : orderTop,
                createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : now,
                updatedAt: now,
                completedAt: status === 'done' ? now : 0,
              }
              const next = tasks.filter((item) => item.id !== task.id)
              next.unshift(task)
              await saveTasks(next)
              sendJson(res, 200, { ok: true, task })
            })
          }),
        }),
      )

      /* 修改任意字段 */
      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_SET,
          handler: wrap(async (req, res) => {
            if (!guard(req, res, { write: true })) return
            const params = query(req)
            const statusRaw = params.get('status')
            const nextStatus = parseStatus(statusRaw, null)
            if (statusRaw !== null && nextStatus === null) {
              sendJson(res, 400, { ok: false, reason: '非法状态' })
              return
            }
            await withLock(async () => {
              const id = clampText(params.get('id'), 80).trim()
              const tasks = await readTasks()
              const target = tasks.find((task) => task.id === id)
              if (target === undefined) {
                sendJson(res, 404, { ok: false, reason: '任务不存在' })
                return
              }
              const title = params.get('title')
              const note = params.get('note')
              const priority = params.get('priority')
              const order = params.get('order')

              if (title !== null && clampText(title, MAX_TITLE).trim() !== '') target.title = clampText(title, MAX_TITLE).trim()
              if (note !== null) target.note = clampText(note, MAX_NOTE)
              if (priority !== null) target.priority = normalizePriority(priority)
              if (order !== null && Number.isFinite(Number(order))) target.order = Number(order)
              if (nextStatus !== null && nextStatus !== target.status) {
                target.status = nextStatus
                target.completedAt = nextStatus === 'done' ? Date.now() : 0
                if (nextStatus === 'done') {
                  target.order = tasks.reduce((max, item) => Math.max(max, item.order), 0) + 1
                }
              }
              target.updatedAt = Date.now()
              await saveTasks(sortTasks(tasks))
              sendJson(res, 200, { ok: true, task: target })
            })
          }),
        }),
      )

      /* 删除 */
      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_DELETE,
          handler: wrap(async (req, res) => {
            if (!guard(req, res, { write: true })) return
            await withLock(async () => {
              const id = clampText(query(req).get('id'), 80).trim()
              const tasks = await readTasks()
              const target = tasks.find((task) => task.id === id)
              if (target === undefined) {
                sendJson(res, 404, { ok: false, reason: '任务不存在' })
                return
              }
              const next = tasks.filter((task) => task.id !== id)
              await saveTasks(next)
              sendJson(res, 200, { ok: true, task: target })
            })
          }),
        }),
      )

      /* 整体重排（拖拽后一次写回全部顺序） */
      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_REORDER,
          handler: wrap(async (req, res) => {
            if (!guard(req, res, { write: true })) return
            const ids = String(query(req).get('ids') ?? '')
              .split(',')
              .map((value) => value.trim())
              .filter((value) => value !== '')
            if (ids.length === 0) {
              sendJson(res, 400, { ok: false, reason: '缺少顺序' })
              return
            }
            await withLock(async () => {
              const tasks = await readTasks()
              const rank = new Map(ids.map((id, index) => [id, index]))
              const now = Date.now()
              for (const task of tasks) {
                const next = rank.get(task.id)
                if (next !== undefined) {
                  task.order = next
                  task.updatedAt = now
                }
              }
              await saveTasks(sortTasks(tasks))
              sendJson(res, 200, { ok: true, count: ids.length })
            })
          }),
        }),
      )

      /* 清空某个状态（默认清空已完成） */
      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_CLEAR,
          handler: wrap(async (req, res) => {
            if (!guard(req, res, { write: true })) return
            const statusRaw = query(req).get('status')
            const status = parseStatus(statusRaw, 'done')
            if (status === null) {
              sendJson(res, 400, { ok: false, reason: '非法状态' })
              return
            }
            await withLock(async () => {
              const tasks = await readTasks()
              const next = tasks.filter((task) => task.status !== status)
              const removed = tasks.length - next.length
              if (removed > 0) await saveTasks(next)
              sendJson(res, 200, { ok: true, removed })
            })
          }),
        }),
      )

      console.log('[task-panel] 任务接口已就绪')
      return () => {
        for (const dispose of disposers) {
          try {
            dispose?.()
          } catch {
            /* 忽略 */
          }
        }
      }
    }, 'task-panel: routes')
  })
}
