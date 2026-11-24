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
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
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
  const tmp = `${path}.tmp-${process.pid}`
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  await rename(tmp, path)
}

function clampText(value, max) {
  return String(value ?? '').replace(/\r\n?/g, '\n').slice(0, max)
}

function normalizeStatus(value) {
  const text = String(value ?? '').trim()
  return STATUSES.includes(text) ? text : 'todo'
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

/** 读一个任务文件；内容不合法就当成空列表。 */
async function readTasksFile(path) {
  const raw = JSON.parse(await readFile(path, 'utf8'))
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
  try {
    return await readTasksFile(TASKS_PATH)
  } catch {
    /* 新位置还没有（或读坏了），继续看旧文件 */
  }
  try {
    const legacy = await readTasksFile(LEGACY_TASKS_PATH)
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

    scope.effect(() => {
      const disposers = []

      /* 列表 */
      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_TASKS,
          handler: async (req, res) => {
            if (!guard(req, res)) return
            const tasks = await readTasks()
            sendJson(res, 200, { ok: true, path: TASKS_PATH, version: 2, tasks })
          },
        }),
      )

      /* 新增（也用于撤销删除：带 id 与 createdAt 还原原任务） */
      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_ADD,
          handler: async (req, res) => {
            if (!guard(req, res, { write: true })) return
            const params = query(req)
            const title = clampText(params.get('title'), MAX_TITLE).trim()
            if (title === '') {
              sendJson(res, 400, { ok: false, reason: '标题不能为空' })
              return
            }
            const tasks = await readTasks()
            const now = Date.now()
            const restoredId = clampText(params.get('id'), 80).trim()
            const createdAt = Number(params.get('createdAt'))
            const status = normalizeStatus(params.get('status'))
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
          },
        }),
      )

      /* 修改任意字段 */
      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_SET,
          handler: async (req, res) => {
            if (!guard(req, res, { write: true })) return
            const params = query(req)
            const id = clampText(params.get('id'), 80).trim()
            const tasks = await readTasks()
            const target = tasks.find((task) => task.id === id)
            if (target === undefined) {
              sendJson(res, 404, { ok: false, reason: '任务不存在' })
              return
            }
            const title = params.get('title')
            const note = params.get('note')
            const status = params.get('status')
            const priority = params.get('priority')
            const order = params.get('order')

            if (title !== null && clampText(title, MAX_TITLE).trim() !== '') target.title = clampText(title, MAX_TITLE).trim()
            if (note !== null) target.note = clampText(note, MAX_NOTE)
            if (priority !== null) target.priority = normalizePriority(priority)
            if (order !== null && Number.isFinite(Number(order))) target.order = Number(order)
            if (status !== null) {
              const nextStatus = normalizeStatus(status)
              if (nextStatus !== target.status) {
                target.status = nextStatus
                target.completedAt = nextStatus === 'done' ? Date.now() : 0
                if (nextStatus === 'done') {
                  target.order = tasks.reduce((max, item) => Math.max(max, item.order), 0) + 1
                }
              }
            }
            target.updatedAt = Date.now()
            await saveTasks(sortTasks(tasks))
            sendJson(res, 200, { ok: true, task: target })
          },
        }),
      )

      /* 删除 */
      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_DELETE,
          handler: async (req, res) => {
            if (!guard(req, res, { write: true })) return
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
          },
        }),
      )

      /* 整体重排（拖拽后一次写回全部顺序） */
      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_REORDER,
          handler: async (req, res) => {
            if (!guard(req, res, { write: true })) return
            const ids = String(query(req).get('ids') ?? '')
              .split(',')
              .map((value) => value.trim())
              .filter((value) => value !== '')
            if (ids.length === 0) {
              sendJson(res, 400, { ok: false, reason: '缺少顺序' })
              return
            }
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
          },
        }),
      )

      /* 清空某个状态（默认清空已完成） */
      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_CLEAR,
          handler: async (req, res) => {
            if (!guard(req, res, { write: true })) return
            const status = normalizeStatus(query(req).get('status') ?? 'done')
            const tasks = await readTasks()
            const next = tasks.filter((task) => task.status !== status)
            const removed = tasks.length - next.length
            if (removed > 0) await saveTasks(next)
            sendJson(res, 200, { ok: true, removed })
          },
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
