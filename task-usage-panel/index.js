/**
 * 任务面板 + Token 统计 —— Host half。
 *
 * 两件事：
 *  1) 任务清单：读写 `~/.dsh/task-usage/tasks.json`，给前端提供增删改查接口；
 *  2) Token 统计：汇总 `~/.dsh/storages/session_projcache/sessions/*.json`
 *     里每个会话的 tokenUsage 合计，按会话和模型归并。
 *
 * 接口全部是 GET（宿主的 webServer 目前只注册 GET），写操作靠查询参数，
 * 并额外要求 `x-dsh-client: 1` 头，避免被浏览器预取或第三方页面误触发。
 */
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const DATA_DIR = join(homedir(), '.dsh', 'task-usage')
const TASKS_PATH = join(DATA_DIR, 'tasks.json')
const PROJ_DIR = join(homedir(), '.dsh', 'storages', 'session_projcache', 'sessions')
const SESSIONS_DIR = join(homedir(), '.dsh', 'sessions')
const USAGE_CACHE_PATH = join(DATA_DIR, 'daily-cache.json')

const ROUTE_TASKS = '/task-usage/tasks'
const ROUTE_ADD = '/task-usage/tasks/add'
const ROUTE_SET = '/task-usage/tasks/set'
const ROUTE_DELETE = '/task-usage/tasks/delete'
const ROUTE_USAGE = '/task-usage/usage'
const ROUTE_SESSION = '/task-usage/session'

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

async function readTasks() {
  try {
    const raw = await readFile(TASKS_PATH, 'utf8')
    const parsed = JSON.parse(raw)
    const tasks = Array.isArray(parsed?.tasks) ? parsed.tasks : []
    return tasks.filter((task) => typeof task?.id === 'string' && typeof task?.title === 'string')
  } catch {
    return []
  }
}

async function saveTasks(tasks) {
  await writeAtomic(TASKS_PATH, { version: 1, tasks })
}

const STATUSES = ['todo', 'doing', 'done']

function normalizeStatus(value) {
  const text = String(value ?? '').trim()
  return STATUSES.includes(text) ? text : 'todo'
}

/** 汇总所有会话的 token 用量。 */
async function summarizeUsage() {
  let files = []
  try {
    files = (await readdir(PROJ_DIR)).filter((name) => name.endsWith('.json'))
  } catch {
    return { ok: true, sessions: 0, totals: emptyTotals(), models: [], top: [], days: [] }
  }

  const rows = []
  for (const file of files) {
    try {
      const raw = JSON.parse(await readFile(join(PROJ_DIR, file), 'utf8'))
      const record = raw?.record ?? {}
      const totals = record?.rows?.tokenUsage?.val?.totals ?? {}
      const sum =
        (totals.uncachedInputTokens ?? 0) +
        (totals.outputTokens ?? 0) +
        (totals.cacheReadTokens ?? 0) +
        (totals.cacheWriteTokens ?? 0)
      rows.push({
        id: record?.identity?.id ?? file.replace(/^session-/, '').replace(/\.json$/, ''),
        createdAt: Number(record?.identity?.createdAt ?? 0),
        cwd: String(record?.identity?.cwd ?? ''),
        title: record?.rows?.title?.val ?? null,
        model: record?.rows?.modelSelection?.val?.lastUsed?.model ?? null,
        turns: Number(record?.rows?.sessionStats?.val?.turns ?? 0),
        totals: {
          uncachedInputTokens: Number(totals.uncachedInputTokens ?? 0),
          outputTokens: Number(totals.outputTokens ?? 0),
          cacheReadTokens: Number(totals.cacheReadTokens ?? 0),
          cacheWriteTokens: Number(totals.cacheWriteTokens ?? 0),
        },
        sum,
      })
    } catch {
      /* 单个文件坏了就跳过，不影响整体 */
    }
  }

  const grand = emptyTotals()
  const byModel = new Map()
  const byDay = new Map()
  for (const row of rows) {
    grand.uncachedInputTokens += row.totals.uncachedInputTokens
    grand.outputTokens += row.totals.outputTokens
    grand.cacheReadTokens += row.totals.cacheReadTokens
    grand.cacheWriteTokens += row.totals.cacheWriteTokens
    grand.total += row.sum

    const modelKey = row.model ?? '未知模型'
    byModel.set(modelKey, (byModel.get(modelKey) ?? 0) + row.sum)

    const day = row.createdAt > 0 ? new Date(row.createdAt) : null
    if (day !== null) {
      const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
      byDay.set(key, (byDay.get(key) ?? 0) + row.sum)
    }
  }

  rows.sort((a, b) => b.sum - a.sum)
  const daily = await aggregateDaily()

  /** 模型 × 天的序列，只保留用量前 5 的模型，供前端画堆叠图。 */
  const modelTotals = Object.entries(daily.modelDaily ?? {})
    .map(([model, days]) => [model, Object.values(days).reduce((acc, item) => acc + Number(item.tokens ?? 0), 0)])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
  const modelSeries = modelTotals.map(([model]) => ({
    model,
    days: Object.entries(daily.modelDaily[model] ?? {}).map(([day, item]) => ({ day, tokens: item.tokens })),
  }))

  return {
    ok: true,
    sessions: rows.length,
    totals: grand,
    daily: daily.daily,
    dailyFiles: daily.files,
    tools: daily.tools ?? [],
    hours: daily.hours ?? new Array(24).fill(0),
    modelSeries,
    models: [...byModel]
      .map(([model, tokens]) => ({ model, tokens }))
      .sort((a, b) => b.tokens - a.tokens),
    days: [...byDay]
      .map(([day, tokens]) => ({ day, tokens }))
      .sort((a, b) => (a.day < b.day ? 1 : -1))
      .slice(0, 30),
    rows: rows.map((row) => ({
      id: row.id,
      title: row.title ?? row.id,
      model: row.model,
      cwd: row.cwd,
      createdAt: row.createdAt,
      turns: row.turns,
      uncachedInputTokens: row.totals.uncachedInputTokens,
      outputTokens: row.totals.outputTokens,
      cacheReadTokens: row.totals.cacheReadTokens,
      cacheWriteTokens: row.totals.cacheWriteTokens,
      total: row.sum,
      share: grand.total > 0 ? row.sum / grand.total : 0,
    })),
  }
}

function emptyTotals() {
  return { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, total: 0 }
}

/** 本地日期键 YYYY-MM-DD。 */
function dateKey(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

/**
 * 解出 JSONL.zstd 的所有行。
 * 这类文件是「一次追加一帧」拼起来的，所以先按魔数切成若干帧再逐帧解压；
 * 万一魔数出现在压缩数据内部，就用下一个边界重试一次。
 */
function readZstdFrames(buffer) {
  const offsets = []
  for (let i = 0; i + 4 <= buffer.length; i += 1) {
    if (
      buffer[i] === ZSTD_MAGIC[0] &&
      buffer[i + 1] === ZSTD_MAGIC[1] &&
      buffer[i + 2] === ZSTD_MAGIC[2] &&
      buffer[i + 3] === ZSTD_MAGIC[3]
    ) {
      offsets.push(i)
    }
  }
  const lines = []
  for (let i = 0; i < offsets.length; i += 1) {
    let decoded = null
    for (let skip = 1; skip <= 3 && decoded === null; skip += 1) {
      const end = i + skip < offsets.length ? offsets[i + skip] : buffer.length
      try {
        decoded = zstdDecompressSync(buffer.subarray(offsets[i], end)).toString('utf8')
        i += skip - 1
      } catch {
        decoded = null
      }
    }
    if (decoded === null) continue
    for (const line of decoded.split(/\r?\n/)) {
      if (line.trim() !== '') lines.push(line)
    }
  }
  return lines
}

/** 同一会话可能同时留着 v3/v4 等版本，取版本号最高的那个。 */
function pickSessionFile(names) {
  let best = null
  for (const name of names) {
    const matched = /^session(?:\.v(\d+))?\.jsonl\.zstd$/.exec(name)
    if (matched === null) continue
    const version = Number(matched[1] ?? 0)
    if (best === null || version > best.version) best = { name, version }
  }
  return best === null ? null : best.name
}

/**
 * 从一个会话日志里收集统计：
 *  - daily：按天的 token 用量（来自每次 assistant 请求的 usage）
 *  - modelDaily：按模型 × 天的 token 用量（模型取自 request/header）
 *  - tools：各工具调用次数、失败次数、总耗时
 *  - hours：24 小时分布（按请求时间）
 */
function collectFromLines(lines) {
  const daily = {}
  const modelDaily = {}
  const tools = {}
  const hours = new Array(24).fill(0)
  const pendingCalls = new Map()
  let currentModel = '未知模型'

  for (const line of lines) {
    if (!line.includes('"type"')) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    const time = Number(event.time ?? 0)

    if (event.type === 'request/header') {
      const model = event.data?.header?.config?.model
      if (typeof model === 'string' && model !== '') currentModel = model
      continue
    }

    if (event.type === 'tool/call') {
      const callId = event.data?.callId
      if (typeof callId === 'string') {
        pendingCalls.set(callId, { name: String(event.data?.name ?? 'unknown'), time })
      }
      continue
    }

    if (event.type === 'tool/result') {
      const callId = event.data?.toolCallId ?? event.data?.message?.toolCallId
      const call = typeof callId === 'string' ? pendingCalls.get(callId) : undefined
      const name = call?.name ?? String(event.data?.message?.source?.toolName ?? 'unknown')
      const bucket = (tools[name] ??= { count: 0, failed: 0, ms: 0 })
      bucket.count += 1
      if (event.data?.message?.isError === true) bucket.failed += 1
      if (call !== undefined && time > call.time) bucket.ms += Math.min(time - call.time, 600000)
      if (typeof callId === 'string') pendingCalls.delete(callId)
      continue
    }

    if (event.type !== 'assistant/message') continue
    const usage = event.data?.usage
    if (usage === null || typeof usage !== 'object') continue
    if (!Number.isFinite(time) || time <= 0) continue

    const input = Number(usage.inputTokens ?? 0)
    const output = Number(usage.outputTokens ?? 0)
    const cacheRead = Number(usage.cacheReadTokens ?? 0)
    const total = input + output + cacheRead
    const day = dateKey(time)

    const bucket = (daily[day] ??= { input: 0, output: 0, cacheRead: 0, total: 0, requests: 0 })
    bucket.input += input
    bucket.output += output
    bucket.cacheRead += cacheRead
    bucket.total += total
    bucket.requests += 1

    const perModel = (modelDaily[currentModel] ??= {})
    const modelBucket = (perModel[day] ??= { tokens: 0, requests: 0 })
    modelBucket.tokens += total
    modelBucket.requests += 1

    hours[new Date(time).getHours()] += total
  }

  return { daily, modelDaily, tools, hours }
}

async function readDailyCache() {
  try {
    const parsed = JSON.parse(await readFile(USAGE_CACHE_PATH, 'utf8'))
    if (parsed?.version === 2 && parsed.files && typeof parsed.files === 'object') return parsed
  } catch {
    /* 缓存不存在或坏了就重建 */
  }
  return { version: 2, files: {} }
}

/**
 * 扫描全部会话日志，按天汇总 token。
 * 每个文件按 (mtime, size) 缓存，只有变动过的才重新解压。
 */
async function aggregateDaily() {
  const cache = await readDailyCache()
  const nextFiles = {}
  let changed = false

  let workspaces = []
  try {
    workspaces = await readdir(SESSIONS_DIR, { withFileTypes: true })
  } catch {
    return { daily: {}, cached: false }
  }

  for (const workspace of workspaces) {
    if (!workspace.isDirectory()) continue
    const workspacePath = join(SESSIONS_DIR, workspace.name)
    let sessions = []
    try {
      sessions = await readdir(workspacePath, { withFileTypes: true })
    } catch {
      continue
    }
    for (const session of sessions) {
      if (!session.isDirectory()) continue
      const sessionPath = join(workspacePath, session.name)
      let names = []
      try {
        names = await readdir(sessionPath)
      } catch {
        continue
      }
      const fileName = pickSessionFile(names)
      if (fileName === null) continue
      const fullPath = join(sessionPath, fileName)
      const relPath = `${workspace.name}/${session.name}/${fileName}`
      let info
      try {
        info = await stat(fullPath)
      } catch {
        continue
      }
      const cached = cache.files[relPath]
      if (cached !== undefined && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
        nextFiles[relPath] = cached
        continue
      }
      try {
        const buffer = await readFile(fullPath)
        nextFiles[relPath] = {
          mtimeMs: info.mtimeMs,
          size: info.size,
          stats: collectFromLines(readZstdFrames(buffer)),
        }
        changed = true
      } catch {
        /* 读不了就跳过这个会话 */
      }
    }
  }

  if (changed || Object.keys(nextFiles).length !== Object.keys(cache.files).length) {
    try {
      await writeAtomic(USAGE_CACHE_PATH, { version: 2, files: nextFiles })
    } catch {
      /* 缓存写失败不影响返回结果 */
    }
  }

  const merged = {}
  const modelDaily = {}
  const tools = {}
  const hours = new Array(24).fill(0)

  for (const entry of Object.values(nextFiles)) {
    const stats = entry.stats ?? {}
    for (const [day, bucket] of Object.entries(stats.daily ?? {})) {
      const target = (merged[day] ??= { date: day, input: 0, output: 0, cacheRead: 0, total: 0, requests: 0 })
      target.input += bucket.input
      target.output += bucket.output
      target.cacheRead += bucket.cacheRead
      target.total += bucket.total
      target.requests += bucket.requests
    }
    for (const [model, days] of Object.entries(stats.modelDaily ?? {})) {
      const target = (modelDaily[model] ??= {})
      for (const [day, bucket] of Object.entries(days)) {
        const slot = (target[day] ??= { tokens: 0, requests: 0 })
        slot.tokens += bucket.tokens
        slot.requests += bucket.requests
      }
    }
    for (const [name, bucket] of Object.entries(stats.tools ?? {})) {
      const target = (tools[name] ??= { count: 0, failed: 0, ms: 0 })
      target.count += bucket.count
      target.failed += bucket.failed
      target.ms += bucket.ms
    }
    const buckets = stats.hours ?? []
    for (let index = 0; index < 24; index += 1) hours[index] += Number(buckets[index] ?? 0)
  }

  return {
    daily: Object.values(merged).sort((a, b) => (a.date < b.date ? -1 : 1)),
    modelDaily,
    tools: Object.entries(tools)
      .map(([name, bucket]) => ({
        name,
        count: bucket.count,
        failed: bucket.failed,
        ms: bucket.ms,
        avgMs: bucket.count > 0 ? Math.round(bucket.ms / bucket.count) : 0,
      }))
      .sort((a, b) => b.count - a.count),
    hours,
    files: Object.keys(nextFiles).length,
    cached: !changed,
  }
}

/**
 * 单个会话的统计：会话日志（按天 / 工具）+ 投影缓存（标题、模型、轮次）。
 * 日志文件解析结果走同一份缓存，命中就不重复解压。
 */
async function sessionStats(rawId) {
  const raw = String(rawId ?? '').trim()
  if (raw === '') return null
  const bare = raw.replace(/^session-/, '')

  let workspaces = []
  try {
    workspaces = await readdir(SESSIONS_DIR, { withFileTypes: true })
  } catch {
    return null
  }

  const cache = await readDailyCache()
  let entry = null
  let relPath = null

  for (const workspace of workspaces) {
    if (!workspace.isDirectory()) continue
    const workspacePath = join(SESSIONS_DIR, workspace.name)
    let sessions = []
    try {
      sessions = await readdir(workspacePath, { withFileTypes: true })
    } catch {
      continue
    }
    for (const session of sessions) {
      if (!session.isDirectory()) continue
      const dirBare = session.name.replace(/^session-/, '')
      if (dirBare !== bare) continue
      const sessionPath = join(workspacePath, session.name)
      let names = []
      try {
        names = await readdir(sessionPath)
      } catch {
        continue
      }
      const fileName = pickSessionFile(names)
      if (fileName === null) continue
      const fullPath = join(sessionPath, fileName)
      const rel = `${workspace.name}/${session.name}/${fileName}`
      const cached = cache.files[rel]
      try {
        const info = await stat(fullPath)
        if (cached !== undefined && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
          entry = cached
        } else {
          const buffer = await readFile(fullPath)
          entry = { mtimeMs: info.mtimeMs, size: info.size, stats: collectFromLines(readZstdFrames(buffer)) }
          cache.files[rel] = entry
          try {
            await writeAtomic(USAGE_CACHE_PATH, { version: 2, files: cache.files })
          } catch {
            /* 缓存写失败不影响本次结果 */
          }
        }
        relPath = rel
      } catch {
        continue
      }
      break
    }
    if (entry !== null) break
  }

  /* 投影缓存里的会话元信息。 */
  let meta = null
  for (const candidate of [`session-${bare}.json`, `${bare}.json`]) {
    try {
      const parsed = JSON.parse(await readFile(join(PROJ_DIR, candidate), 'utf8'))
      const record = parsed?.record ?? {}
      const totals = record?.rows?.tokenUsage?.val?.totals ?? {}
      const sum =
        Number(totals.uncachedInputTokens ?? 0) +
        Number(totals.outputTokens ?? 0) +
        Number(totals.cacheReadTokens ?? 0) +
        Number(totals.cacheWriteTokens ?? 0)
      meta = {
        id: record?.identity?.id ?? raw,
        title: record?.rows?.title?.val ?? null,
        model: record?.rows?.modelSelection?.val?.lastUsed?.model ?? null,
        cwd: String(record?.identity?.cwd ?? ''),
        createdAt: Number(record?.identity?.createdAt ?? 0),
        turns: Number(record?.rows?.sessionStats?.val?.turns ?? 0),
        total: sum,
      }
      break
    } catch {
      /* 试下一个文件名 */
    }
  }

  const stats = entry?.stats ?? {}
  const daily = Object.entries(stats.daily ?? {})
    .map(([date, bucket]) => ({ date, ...bucket }))
    .sort((a, b) => (a.date < b.date ? -1 : 1))
  const tools = Object.entries(stats.tools ?? {})
    .map(([name, bucket]) => ({
      name,
      count: bucket.count,
      failed: bucket.failed,
      ms: bucket.ms,
      avgMs: bucket.count > 0 ? Math.round(bucket.ms / bucket.count) : 0,
    }))
    .sort((a, b) => b.count - a.count)

  const totals = daily.reduce(
    (acc, item) => {
      acc.input += Number(item.input ?? 0)
      acc.output += Number(item.output ?? 0)
      acc.cacheRead += Number(item.cacheRead ?? 0)
      acc.total += Number(item.total ?? 0)
      acc.requests += Number(item.requests ?? 0)
      return acc
    },
    { input: 0, output: 0, cacheRead: 0, total: 0, requests: 0 },
  )

  if (entry === null && meta === null) return null

  return {
    ok: true,
    id: meta?.id ?? raw,
    found: relPath !== null,
    title: meta?.title ?? null,
    model: meta?.model ?? null,
    cwd: meta?.cwd ?? '',
    createdAt: meta?.createdAt ?? 0,
    turns: meta?.turns ?? 0,
    sessionTotal: meta?.total ?? 0,
    totals,
    daily,
    tools,
  }
}

export function apply(ctx) {
  ctx.inject(['webServer'], (scope) => {
    const webServer = typeof scope.get === 'function' ? scope.get('webServer') : undefined
    if (webServer === undefined) {
      console.warn('[task-usage] webServer 不可用，插件未启动')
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

      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_TASKS,
          handler: async (req, res) => {
            if (!guard(req, res)) return
            const tasks = await readTasks()
            sendJson(res, 200, { ok: true, path: TASKS_PATH, tasks })
          },
        }),
      )

      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_ADD,
          handler: async (req, res) => {
            if (!guard(req, res, { write: true })) return
            const title = String(query(req).get('title') ?? '').trim()
            if (title === '') {
              sendJson(res, 400, { ok: false, reason: '标题不能为空' })
              return
            }
            const tasks = await readTasks()
            const now = Date.now()
            const task = {
              id: `t${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
              title: title.slice(0, 200),
              status: 'todo',
              note: '',
              createdAt: now,
              updatedAt: now,
            }
            tasks.unshift(task)
            await saveTasks(tasks)
            sendJson(res, 200, { ok: true, task })
          },
        }),
      )

      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_SET,
          handler: async (req, res) => {
            if (!guard(req, res, { write: true })) return
            const params = query(req)
            const id = String(params.get('id') ?? '').trim()
            const tasks = await readTasks()
            const target = tasks.find((task) => task.id === id)
            if (target === undefined) {
              sendJson(res, 404, { ok: false, reason: '任务不存在' })
              return
            }
            const status = params.get('status')
            const title = params.get('title')
            const note = params.get('note')
            if (status !== null) target.status = normalizeStatus(status)
            if (title !== null && String(title).trim() !== '') target.title = String(title).trim().slice(0, 200)
            if (note !== null) target.note = String(note).slice(0, 2000)
            target.updatedAt = Date.now()
            await saveTasks(tasks)
            sendJson(res, 200, { ok: true, task: target })
          },
        }),
      )

      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_DELETE,
          handler: async (req, res) => {
            if (!guard(req, res, { write: true })) return
            const id = String(query(req).get('id') ?? '').trim()
            const tasks = await readTasks()
            const next = tasks.filter((task) => task.id !== id)
            if (next.length === tasks.length) {
              sendJson(res, 404, { ok: false, reason: '任务不存在' })
              return
            }
            await saveTasks(next)
            sendJson(res, 200, { ok: true })
          },
        }),
      )

      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_USAGE,
          handler: async (req, res) => {
            if (!guard(req, res)) return
            try {
              sendJson(res, 200, await summarizeUsage())
            } catch (error) {
              sendJson(res, 500, { ok: false, reason: String(error?.message ?? error) })
            }
          },
        }),
      )

      disposers.push(
        webServer.register({
          kind: 'exact',
          path: ROUTE_SESSION,
          handler: async (req, res) => {
            if (!guard(req, res)) return
            const id = String(query(req).get('id') ?? '').trim()
            if (id === '') {
              sendJson(res, 400, { ok: false, reason: 'missing-id' })
              return
            }
            try {
              const result = await sessionStats(id)
              if (result === null) {
                sendJson(res, 404, { ok: false, reason: '会话不存在' })
                return
              }
              sendJson(res, 200, result)
            } catch (error) {
              sendJson(res, 500, { ok: false, reason: String(error?.message ?? error) })
            }
          },
        }),
      )

      console.log('[task-usage] 已注册任务与用量接口')
      return () => {
        for (const dispose of disposers) {
          try {
            dispose?.()
          } catch {
            /* 忽略 */
          }
        }
      }
    }, 'task-usage: routes')
  })
}
