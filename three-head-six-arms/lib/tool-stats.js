/**
 * 三头六臂 · 工具用量 —— 实时计数、按会话/工作区汇总、落盘缓存。
 *
 * 只统计 tools/result 通知到的调用：进程启动后每一次模型发起的根调用记一次，
 * 失败也记（"调过"本身有价值）。嵌套分派的子调用不单独计，避免一次根调用被放大。
 * 不做历史扫描：计数从进程启动开始，跨重启靠缓存文件恢复；文件坏了就当空表重来，
 * 统计是增值功能，不能挡住插件加载。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const CACHE_VERSION = 2
const FLUSH_DELAY_MS = 4000
/** 单个工具最多记多少个会话 / 工作区；超出丢最早的，防止文件无限长。 */
const MAX_SESSIONS_PER_TOOL = 300
const MAX_WORKSPACES_PER_TOOL = 60

function emptyEntry() {
  return { all: 0, sessions: new Map(), workspaces: new Map() }
}

/**
 * 打开一个用量表，并从缓存文件恢复上次的计数。
 * @param {string} file 缓存文件路径
 * @returns {{ record: (exec: object) => void, countsFor: (name: string, agent?: object) => object, flush: () => void, dispose: () => void }}
 */
export function createToolStats(file) {
  /** @type {Map<string, ReturnType<typeof emptyEntry>>} */
  const tools = new Map()
  /** 历史扫描：文件路径 → { size, mtimeMs, counts }，以及汇总后的每个工具总数。 */
  const historyFiles = new Map()
  const historyTotals = new Map()
  let timer
  let dirty = false

  const bumpHistory = (name, delta) => {
    const next = (historyTotals.get(name) ?? 0) + delta
    if (next <= 0) historyTotals.delete(name)
    else historyTotals.set(name, next)
  }

  const load = () => {
    try {
      if (!existsSync(file)) return
      const parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
      // 版本 1 只有实时计数；读到它时保留 tools，历史为空。
      if (parsed?.version !== 1 && parsed?.version !== CACHE_VERSION) return
      for (const [name, raw] of Object.entries(parsed.tools)) {
        if (raw === null || typeof raw !== 'object') continue
        const all = Number.isFinite(raw.all) && raw.all > 0 ? Math.floor(raw.all) : 0
        if (all === 0) continue
        const entry = emptyEntry()
        entry.all = all
        for (const [key, value] of Object.entries(raw.sessions ?? {})) {
          if (Number.isFinite(value) && value > 0) entry.sessions.set(key, Math.floor(value))
        }
        for (const [key, value] of Object.entries(raw.workspaces ?? {})) {
          if (Number.isFinite(value) && value > 0) entry.workspaces.set(key, Math.floor(value))
        }
        tools.set(name, entry)
      }
      const history = parsed.history?.files
      if (history !== null && typeof history === 'object') {
        for (const [path, raw] of Object.entries(history)) {
          if (raw === null || typeof raw !== 'object') continue
          const counts = new Map()
          for (const [name, value] of Object.entries(raw.counts ?? {})) {
            if (Number.isFinite(value) && value > 0) counts.set(name, Math.floor(value))
          }
          historyFiles.set(path, {
            size: Number.isFinite(raw.size) ? raw.size : 0,
            mtimeMs: Number.isFinite(raw.mtimeMs) ? raw.mtimeMs : 0,
            counts,
          })
          for (const [name, value] of counts) bumpHistory(name, value)
        }
      }
    } catch {
      /* 缓存坏了就当空表：统计不能挡住插件加载 */
    }
  }

  const bumpBounded = (map, key, limit) => {
    map.set(key, (map.get(key) ?? 0) + 1)
    while (map.size > limit) map.delete(map.keys().next().value)
  }

  const flush = () => {
    if (!dirty) return
    dirty = false
    try {
      const serialized = {}
      for (const [name, entry] of tools) {
        if (entry.all === 0) continue
        serialized[name] = {
          all: entry.all,
          sessions: Object.fromEntries(entry.sessions),
          workspaces: Object.fromEntries(entry.workspaces),
        }
      }
      const history = {}
      for (const [path, entry] of historyFiles) {
        history[path] = {
          size: entry.size,
          mtimeMs: entry.mtimeMs,
          counts: Object.fromEntries(entry.counts),
        }
      }
      mkdirSync(dirname(file), { recursive: true })
      const temporary = `${file}.${process.pid}.tmp`
      writeFileSync(
        temporary,
        JSON.stringify({ version: CACHE_VERSION, updatedAt: Date.now(), tools: serialized, history: { files: history } }),
        'utf8',
      )
      renameSync(temporary, file)
    } catch {
      /* 写不进去就下次再写；内存里的计数照常 */
    }
  }

  const schedule = () => {
    dirty = true
    if (timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      flush()
    }, FLUSH_DELAY_MS)
    if (typeof timer.unref === 'function') timer.unref()
  }

  /**
   * 记一次调用。
   * @param {object} exec tools/result 的第一个参数（执行记录）
   */
  const record = (exec) => {
    if (exec === null || typeof exec !== 'object') return
    // 只收根调用：带 parent 的是同一次根调用的内部嵌套分派。
    if (exec.parent !== undefined) return
    const name = typeof exec.name === 'string' ? exec.name : ''
    if (name === '') return
    let entry = tools.get(name)
    if (entry === undefined) {
      entry = emptyEntry()
      tools.set(name, entry)
    }
    entry.all += 1
    const agent = exec.agent
    if (agent !== null && agent !== undefined) {
      if (typeof agent.id === 'string' && agent.id !== '') bumpBounded(entry.sessions, agent.id, MAX_SESSIONS_PER_TOOL)
      const workspace = agent.session?.header?.cwd
      if (typeof workspace === 'string' && workspace !== '') bumpBounded(entry.workspaces, workspace, MAX_WORKSPACES_PER_TOOL)
    }
    schedule()
  }

  /**
   * 某个工具对某个会话的计数：总是带 all；给了会话再带 session / workspace。
   * @param {string} name 工具名
   * @param {object} [agent] 会话；不传只返回全局数
   * @returns {{ all: number, session?: number, workspace?: number }}
   */
  const countsFor = (name, agent) => {
    const entry = tools.get(name)
    const history = historyTotals.get(name) ?? 0
    const total = (entry?.all ?? 0) + history
    if (total === 0) return { all: 0 }
    const result = { all: total }
    if (agent !== null && agent !== undefined) {
      const session = typeof agent.id === 'string' ? agent.id : ''
      result.session = session === '' || entry === undefined ? 0 : (entry.sessions.get(session) ?? 0)
      const workspace = agent.session?.header?.cwd
      result.workspace = typeof workspace !== 'string' || workspace === '' || entry === undefined
        ? 0
        : (entry.workspaces.get(workspace) ?? 0)
    }
    return result
  }

  /**
   * 记下一个日志文件的历史计数；同一个文件重扫时先减旧的再加新的。
   * @param {string} path 日志文件路径
   * @param {{size: number, mtimeMs: number, counts: Map<string, number>}} entry
   */
  const recordHistory = (path, entry) => {
    const previous = historyFiles.get(path)
    if (previous !== undefined) {
      for (const [name, value] of previous.counts) bumpHistory(name, -value)
    }
    const counts = new Map()
    for (const [name, value] of entry.counts) {
      if (typeof name === 'string' && name !== '' && Number.isFinite(value) && value > 0) {
        counts.set(name, Math.floor(value))
      }
    }
    historyFiles.set(path, { size: entry.size, mtimeMs: entry.mtimeMs, counts })
    for (const [name, value] of counts) bumpHistory(name, value)
    schedule()
  }

  const dispose = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    flush()
  }

  load()
  return { record, countsFor, recordHistory, scannedFiles: historyFiles, flush, dispose }
}
