/**
 * 插件需求箱 —— Host half。
 *
 * 一条记录只有一个 content（正文，可多行）+ images（附图列表）。
 * 旧数据里的 title / note 在读取时自动合并成 content。
 *
 * 路由（写入都要 x-dsh-client: 1 头）：
 *   GET  /plugin-requests/state             插件清单 + 记录 + 默认会话
 *   GET  /plugin-requests/sessions          可发送的会话列表
 *   GET  /plugin-requests/image?file=...    读一张附图
 *   POST /plugin-requests/add               新增记录
 *   POST /plugin-requests/update            改记录
 *   POST /plugin-requests/delete            删记录
 *   POST /plugin-requests/image             上传附图（JSON 里带 base64）
 *   POST /plugin-requests/send              把一条记录发到指定会话（顺带标为「处理中」）
 *   POST /plugin-requests/default-session   设置 / 清除默认会话
 *
 * 另注册 4 个 AI 工具：列表、查记录、记一条、改记录。
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'

export const NEW_PLUGIN_ID = '__new__'
export const STATUSES = ['todo', 'doing', 'done', 'dropped']
export const KINDS = ['feature', 'bug', 'improve', 'new-plugin', 'new-idea', 'todo']

const KIND_LABEL = {
  feature: '新功能',
  bug: '问题',
  improve: '优化',
  'new-plugin': '新插件',
  'new-idea': '新想法',
  todo: '待办',
}
const KIND_ERROR = '类型不对：普通插件用 feature（新功能）/ bug（问题）/ improve（优化），新想法用 new-plugin（新插件）/ new-idea（新想法）/ todo（待办）'
const STATUS_LABEL = { todo: '待处理', doing: '处理中', done: '已完成', dropped: '不做' }
const MAX_CONTENT = 20000
const MAX_IMAGES = 12
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const IMAGE_SIZE_BODY_LIMIT = 24 * 1024 * 1024
const BODY_LIMIT = 1024 * 1024
const IMAGE_TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}
const IMAGE_FILE_RE = /^[A-Za-z0-9._-]+\.(png|jpg|jpeg|webp|gif)$/i
const IMAGE_MARKER_RE = /［图(\d+)］/g
const CLIENT_HEADER = 'x-dsh-client'
const MAX_ICON_BYTES = 256 * 1024
const ICON_MIME = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

/** 把候选图标路径限制在插件目录内；越界或非法返回空字符串。 */
function resolveInside(baseDir, candidate) {
  const cleaned = String(candidate ?? '').replace(/^\.\//, '').trim()
  if (cleaned === '' || cleaned.includes('\0')) return ''
  const full = join(baseDir, cleaned)
  const rel = relative(baseDir, full)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return ''
  return full
}

function iconMimeOf(file) {
  const match = /\.[A-Za-z0-9]+$/.exec(String(file))
  if (match === null) return ''
  return ICON_MIME[match[0].toLowerCase()] || ''
}

/** 读插件自己的图标（和插件管理页同一个来源：包根 icon.svg / package.json 的 icon 或 exports["./icon"]）。 */
async function readPluginIcon(pkgDir, pkgInfo) {
  const candidates = []
  if (pkgInfo !== null && typeof pkgInfo === 'object') {
    if (typeof pkgInfo.icon === 'string' && pkgInfo.icon.trim() !== '') candidates.push(pkgInfo.icon.trim())
    const exported = pkgInfo.exports !== null && typeof pkgInfo.exports === 'object' ? pkgInfo.exports['./icon'] : undefined
    if (typeof exported === 'string' && exported.trim() !== '') candidates.push(exported.trim())
  }
  candidates.push('icon.svg')
  for (const candidate of candidates) {
    const file = resolveInside(pkgDir, candidate)
    if (file === '') continue
    const mime = iconMimeOf(file)
    if (mime === '') continue
    try {
      const bytes = await readFile(file)
      if (bytes.length > 0 && bytes.length <= MAX_ICON_BYTES) {
        return `data:${mime};base64,${bytes.toString('base64')}`
      }
    } catch {
      // 没有这个图标文件，试下一个候选。
    }
  }
  return ''
}

function cleanText(value, max) {
  return String(value ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max)
}

function cleanContent(value) {
  return cleanText(value, MAX_CONTENT)
}

function cleanTitle(value) {
  return cleanText(value, 300).replace(/\s+/g, ' ')
}

function parseBoolean(value) {
  if (typeof value === 'boolean') return value
  const text = String(value ?? '').trim().toLowerCase()
  return text === '1' || text === 'true' || text === 'yes' || text === 'on'
}

function shortNameOf(packageName) {
  const name = String(packageName ?? '')
  const slash = name.lastIndexOf('/')
  return slash >= 0 ? name.slice(slash + 1) : name
}

/** locale/meta 里的字段可能是字符串，也可能是 { en, zh… } 对象；中文优先。 */
function localizedText(value) {
  if (typeof value === 'string') return value.trim()
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of ['zh', 'zh-CN', 'zh_CN', 'en']) {
      if (typeof value[key] === 'string' && value[key].trim() !== '') return value[key].trim()
    }
    for (const key of Object.keys(value)) {
      if (typeof value[key] === 'string' && value[key].trim() !== '') return value[key].trim()
    }
  }
  return ''
}

function pluginTitle(pluginId, pluginMap) {
  if (pluginId === NEW_PLUGIN_ID) return '新想法'
  const plugin = pluginMap.get(pluginId)
  if (plugin === undefined) return pluginId
  return `${plugin.title || plugin.shortName}（${plugin.selfMade ? '自制' : '外部'}）`
}

function imageMediaTypeFor(file, rawMediaType) {
  const type = String(rawMediaType ?? '').trim().toLowerCase()
  if (IMAGE_TYPES[type] !== undefined) return type
  const ext = String(file ?? '').toLowerCase().split('.').pop()
  if (ext === 'png') return 'image/png'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'gif') return 'image/gif'
  return ''
}

function normalizeImages(raw) {
  const images = []
  const seen = new Set()
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (entry === null || typeof entry !== 'object') continue
    const file = String(entry.file ?? '').trim()
    if (!IMAGE_FILE_RE.test(file) || seen.has(file)) continue
    const mediaType = imageMediaTypeFor(file, entry.mediaType)
    if (mediaType === '') continue
    seen.add(file)
    images.push({ file, name: cleanText(entry.name, 120), mediaType })
    if (images.length >= MAX_IMAGES) break
  }
  return images
}

function normalizeDefaultSession(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const sessionId = cleanText(raw.sessionId, 200)
  if (sessionId === '') return null
  return {
    sessionId,
    title: cleanText(raw.title, 200),
    workspaceTitle: cleanText(raw.workspaceTitle, 200),
  }
}

function normalizeDefaultSessions(raw) {
  const result = {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return result
  for (const [rawKey, value] of Object.entries(raw)) {
    const key = cleanText(rawKey, 200)
    if (key === '' || key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    const session = normalizeDefaultSession(value)
    if (session !== null) result[key] = session
  }
  return result
}

function normalizeItem(raw, currentNow) {
  const id = Number(raw?.id)
  if (!Number.isInteger(id) || id < 1) return null
  const images = normalizeImages(raw?.images)
  let content = cleanContent(raw?.content)
  if (content === '') {
    // 旧数据只有 title + note：合并成一段正文。
    const title = cleanTitle(raw?.title)
    const note = cleanText(raw?.note, MAX_CONTENT)
    content = [title, note].filter((part) => part !== '').join('\n\n')
  }
  if (content === '' && images.length === 0) return null
  // 老记录有图但正文没带 ［图N］ 标记的：在末尾补上，保证标记和图片顺序对得上。
  if (images.length > 0) {
    const existing = new Set()
    IMAGE_MARKER_RE.lastIndex = 0
    let hit
    while ((hit = IMAGE_MARKER_RE.exec(content)) !== null) existing.add(Number(hit[1]))
    const missing = []
    for (let i = 1; i <= images.length; i += 1) {
      if (!existing.has(i)) missing.push(`［图${i}］`)
    }
    if (missing.length > 0) content = (content === '' ? '' : content + '\n') + missing.join('')
  }
  const pluginId = cleanText(raw?.pluginId, 200) || NEW_PLUGIN_ID
  const status = STATUSES.includes(raw?.status) ? raw.status : 'todo'
  const defaultKind = pluginId === NEW_PLUGIN_ID ? 'new-idea' : 'feature'
  const kind = KINDS.includes(raw?.kind) ? raw.kind : defaultKind
  const createdAtRaw = Number(raw?.createdAt)
  const updatedAtRaw = Number(raw?.updatedAt)
  const createdAt = Number.isFinite(createdAtRaw) && createdAtRaw > 0 ? createdAtRaw : currentNow
  const updatedAt = Number.isFinite(updatedAtRaw) && updatedAtRaw > 0 ? updatedAtRaw : createdAt
  const doneAtRaw = Number(raw?.doneAt)
  const doneAt = status === 'done' ? (Number.isFinite(doneAtRaw) && doneAtRaw > 0 ? doneAtRaw : updatedAt) : 0
  return {
    id,
    pluginId,
    kind,
    content,
    images,
    status,
    important: parseBoolean(raw?.important),
    createdAt,
    updatedAt,
    doneAt,
  }
}

/**
 * 数据仓库：读写 requests.json（和 images/ 附图目录），做校验和串行写。
 */
export function createStore(options = {}) {
  const dataDir = String(options.dataDir ?? '')
  if (dataDir === '') throw new Error('createStore 需要 dataDir')
  const dataPath = join(dataDir, 'requests.json')
  const imagesDir = String(options.imagesDir ?? '').trim() || join(dataDir, 'images')
  const profilePackagePath = String(options.profilePackagePath ?? '')
  const profileDir = profilePackagePath === '' ? '' : dirname(profilePackagePath)
  const now = typeof options.now === 'function' ? options.now : () => Date.now()

  let writeChain = Promise.resolve()
  function withLock(fn) {
    const run = writeChain.then(fn, fn)
    writeChain = run.then(() => undefined, () => undefined)
    return run
  }

  async function writeAtomic(data) {
    await mkdir(dataDir, { recursive: true })
    const tmp = `${dataPath}.tmp-${process.pid}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
    try {
      await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
      await rename(tmp, dataPath)
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {})
      throw err
    }
  }

  async function readData() {
    let text
    try {
      text = await readFile(dataPath, 'utf8')
    } catch (err) {
      if (err !== null && typeof err === 'object' && err.code === 'ENOENT') {
        return { version: 3, nextId: 1, defaultSessions: {}, items: [] }
      }
      throw err
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error(`数据文件无法解析（${dataPath}），请检查 requests.json 的内容`)
    }
    const currentNow = now()
    const rawItems = Array.isArray(parsed?.items) ? parsed.items : []
    const items = []
    for (const raw of rawItems) {
      const item = normalizeItem(raw, currentNow)
      if (item !== null) items.push(item)
    }
    const maxId = items.reduce((max, item) => Math.max(max, item.id), 0)
    let nextId = Number(parsed?.nextId)
    if (!Number.isInteger(nextId) || nextId < 1 || nextId <= maxId) nextId = maxId + 1
    return {
      version: 3,
      nextId,
      defaultSessions: normalizeDefaultSessions(parsed?.defaultSessions),
      items,
    }
  }

  async function listPlugins() {
    if (profilePackagePath === '') return []
    let pkg
    try {
      pkg = JSON.parse(await readFile(profilePackagePath, 'utf8'))
    } catch {
      return []
    }
    const bundles = Array.isArray(pkg?.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : []
    const deps = pkg?.dependencies !== null && typeof pkg?.dependencies === 'object' ? pkg.dependencies : {}
    const seen = new Set()
    const list = []
    for (const rawName of bundles) {
      const name = String(rawName ?? '').trim()
      if (name === '' || seen.has(name)) continue
      // 官方内置插件不进需求箱清单：用户只关心自己做的和外面装的插件。
      if (name.startsWith('@deepseek-ai/')) continue
      seen.add(name)
      const selfMade = name.startsWith('@local/')
      let description = ''
      let title = ''
      let version = ''
      let pkgInfo = null
      const depSpec = deps[name]
      let pkgDir = ''
      if (typeof depSpec === 'string' && depSpec.startsWith('link:')) {
        const target = depSpec.slice(5)
        pkgDir = isAbsolute(target) ? target : join(profileDir, target)
      } else if (profileDir !== '') {
        pkgDir = join(profileDir, 'node_modules', ...name.split('/'))
      }
      if (pkgDir !== '') {
        try {
          pkgInfo = JSON.parse(await readFile(join(pkgDir, 'package.json'), 'utf8'))
          description = cleanText(pkgInfo?.description, 200).replace(/\s+/g, ' ')
          version = cleanText(pkgInfo?.version, 40)
        } catch {
          // 插件包读不到也不影响记录；只是描述留空。
        }
        // 名字与描述优先取 locale/zh.json 的 meta：插件管理页显示的就是它。
        for (const localeFile of ['zh.json', 'zh-CN.json']) {
          try {
            const parsed = JSON.parse(await readFile(join(pkgDir, 'locale', localeFile), 'utf8'))
            const meta = parsed !== null && typeof parsed === 'object' ? parsed.meta : undefined
            if (meta !== null && typeof meta === 'object') {
              const t = cleanTitle(localizedText(meta.title))
              if (t !== '') title = t
              const d = cleanText(localizedText(meta.description), 200).replace(/\s+/g, ' ')
              if (d !== '') description = d
              if (title !== '') break
            }
          } catch {
            // 这个插件没带中文 locale；退回包名和包描述。
          }
        }
      }
      let icon = ''
      if (pkgDir !== '') {
        icon = await readPluginIcon(pkgDir, pkgInfo)
      }
      list.push({
        id: name,
        shortName: shortNameOf(name),
        title: title !== '' ? title : shortNameOf(name),
        selfMade,
        description,
        version,
        icon,
      })
    }
    // 自己做的排前面，外部插件排后面，组内保持 profile 里的顺序。
    list.sort((a, b) => Number(b.selfMade) - Number(a.selfMade))
    return list
  }

  async function add(input = {}) {
    const content = cleanContent(input.content)
    if (content === '') throw new Error('内容不能为空')
    const pluginId = cleanText(input.pluginId ?? input.plugin ?? NEW_PLUGIN_ID, 200) || NEW_PLUGIN_ID
    const kindDefault = pluginId === NEW_PLUGIN_ID ? 'new-idea' : 'feature'
    const kindRaw = input.kind === undefined || input.kind === null || input.kind === '' ? kindDefault : String(input.kind).trim()
    if (!KINDS.includes(kindRaw)) throw new Error(KIND_ERROR)
    const important = parseBoolean(input.important)
    const images = normalizeImages(input.images)
    return withLock(async () => {
      const data = await readData()
      const stamp = now()
      const item = {
        id: data.nextId,
        pluginId,
        kind: kindRaw,
        content,
        images,
        status: 'todo',
        important,
        createdAt: stamp,
        updatedAt: stamp,
        doneAt: 0,
      }
      data.items.push(item)
      data.nextId += 1
      await writeAtomic(data)
      return item
    })
  }

  function findItem(data, rawId) {
    const id = Number(rawId)
    if (!Number.isInteger(id) || id < 1) throw new Error('编号不对')
    const item = data.items.find((row) => row.id === id)
    if (item === undefined) throw new Error(`没有编号为 #${id} 的记录`)
    return item
  }

  async function update(rawId, patch = {}) {
    return withLock(async () => {
      const data = await readData()
      const item = findItem(data, rawId)
      if (patch.content !== undefined) {
        const content = cleanContent(patch.content)
        if (content === '') throw new Error('内容不能为空')
        item.content = content
      }
      if (patch.images !== undefined) item.images = normalizeImages(patch.images)
      if (patch.kind !== undefined) {
        const kind = String(patch.kind).trim()
        if (!KINDS.includes(kind)) throw new Error(KIND_ERROR)
        item.kind = kind
      }
      if (patch.status !== undefined) {
        const status = String(patch.status).trim()
        if (!STATUSES.includes(status)) throw new Error('状态不对：只支持 todo / doing / done / dropped')
        item.status = status
        item.doneAt = status === 'done' ? (item.doneAt > 0 ? item.doneAt : now()) : 0
      }
      if (patch.important !== undefined) item.important = parseBoolean(patch.important)
      item.updatedAt = now()
      await writeAtomic(data)
      return item
    })
  }

  async function remove(rawId) {
    return withLock(async () => {
      const data = await readData()
      const item = findItem(data, rawId)
      data.items = data.items.filter((row) => row.id !== item.id)
      await writeAtomic(data)
      const used = new Set()
      for (const row of data.items) for (const image of row.images) used.add(image.file)
      for (const image of item.images) {
        if (!used.has(image.file)) await rm(join(imagesDir, image.file), { force: true }).catch(() => {})
      }
      return item
    })
  }

  async function setDefaultSession(rawPluginId, raw) {
    const pluginId = cleanText(rawPluginId, 200)
    if (pluginId === '') throw new Error('缺少插件 id')
    if (pluginId === '__proto__' || pluginId === 'constructor' || pluginId === 'prototype') {
      throw new Error('插件 id 不合法')
    }
    return withLock(async () => {
      const data = await readData()
      const next = { ...data.defaultSessions }
      if (raw === null) delete next[pluginId]
      else next[pluginId] = normalizeDefaultSession(raw)
      data.defaultSessions = normalizeDefaultSessions(next)
      await writeAtomic(data)
      return data.defaultSessions
    })
  }

  async function saveImage(input = {}) {
    const mediaType = String(input.mediaType ?? '').trim().toLowerCase()
    const ext = IMAGE_TYPES[mediaType]
    if (ext === undefined) throw new Error('只支持 png / jpg / webp / gif 图片')
    let raw = String(input.data ?? '').trim()
    if (raw.startsWith('data:')) {
      const comma = raw.indexOf(',')
      raw = comma >= 0 ? raw.slice(comma + 1) : ''
    }
    if (raw === '') throw new Error('图片内容为空')
    const bytes = Buffer.from(raw, 'base64')
    if (bytes.length === 0) throw new Error('图片内容为空')
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error('图片太大（最大 10MB）')
    await mkdir(imagesDir, { recursive: true })
    const id = `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const file = `${id}.${ext}`
    await writeFile(join(imagesDir, file), bytes)
    const name = cleanText(input.name, 120) || file
    return { file, name, mediaType }
  }

  async function readImage(rawFile) {
    const file = String(rawFile ?? '').trim()
    if (!IMAGE_FILE_RE.test(file)) throw new Error('图片文件名不对')
    const mediaType = imageMediaTypeFor(file, '')
    if (mediaType === '') throw new Error('图片格式不支持')
    const bytes = await readFile(join(imagesDir, file))
    return { bytes, mediaType }
  }

  async function state() {
    const data = await readData()
    const plugins = await listPlugins()
    return { plugins, items: data.items, defaultSessions: data.defaultSessions }
  }

  return {
    dataPath,
    imagesDir,
    read: readData,
    listPlugins,
    add,
    update,
    remove,
    setDefaultSession,
    saveImage,
    readImage,
    state,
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

function queryParams(req) {
  try {
    return new URL(req.url ?? '/', 'http://localhost').searchParams
  } catch {
    return new URLSearchParams()
  }
}

function readJsonBody(req, limitBytes = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      size += buf.length
      if (size > limitBytes) {
        reject(new Error('请求体过大'))
        try {
          req.destroy()
        } catch {
          /* 已经断了 */
        }
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (raw === '') {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', (error) => reject(error))
  })
}

function isLoopbackHost(hostHeader) {
  const host = String(hostHeader ?? '').trim().toLowerCase()
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)
}

/** 取一个可选服务；缺失时返回 undefined 而不是抛错。 */
function pickService(ctx, key) {
  try {
    if (ctx && typeof ctx.get === 'function') {
      const found = ctx.get(key)
      if (found !== undefined && found !== null) return found
    }
  } catch {
    /* 未注册时 ctx.get 会抛 */
  }
  try {
    const direct = ctx ? ctx[key] : undefined
    if (direct !== undefined && direct !== null) return direct
  } catch {
    /* 忽略 */
  }
  return undefined
}

async function readArchivedSessionIds(dshHome) {
  try {
    const parsed = JSON.parse(await readFile(join(dshHome, 'storages', 'workspace.json'), 'utf8'))
    const list = parsed && parsed.global && parsed.global.archivedSessionIds
    return new Set(Array.isArray(list) ? list.map(String) : [])
  } catch {
    return new Set()
  }
}

/**
 * 列出可以发送的会话：按侧边栏工作区顺序，跳过已删除、子会话、空会话。
 * 与八卦盘会话台账读同一批服务（workspaceRegistry / sessionController / sessionQuery）。
 */
async function collectSessions(ctx, dshHome) {
  const registry = pickService(ctx, 'workspaceRegistry')
  const controller = pickService(ctx, 'sessionController')
  const query = pickService(ctx, 'sessionQuery')
  if (registry === undefined || controller === undefined) {
    throw new Error('会话服务不可用，读不到会话列表')
  }
  let workspaces = []
  try {
    workspaces = registry.list() || []
  } catch (error) {
    throw new Error(`读取工作区失败：${error && error.message ? error.message : error}`)
  }
  const summaries = new Map()
  try {
    const listed = await controller.list({})
    for (const item of (listed && listed.items) || []) {
      if (item && typeof item.sessionId === 'string') summaries.set(item.sessionId, item)
    }
  } catch {
    // 台账主体仍然可用，只是少了运行状态。
  }
  const archived = await readArchivedSessionIds(dshHome)
  const sessionIds = []
  for (const workspace of workspaces) {
    for (const sessionId of workspace.sessionIds || []) sessionIds.push(sessionId)
  }
  const titles = new Map()
  if (query !== undefined && typeof query.readTitleSnapshots === 'function' && sessionIds.length > 0) {
    try {
      const results = await query.readTitleSnapshots(sessionIds)
      for (const result of results || []) {
        if (result && result.status === 'fulfilled' && result.value && result.value.title) {
          const title = result.value.title.title
          if (typeof title === 'string' && title.trim() !== '') titles.set(result.sessionId, title.trim())
        }
      }
    } catch {
      // 标题拿不到就显示「未命名会话」，不影响发送。
    }
  }
  const rows = []
  for (const workspace of workspaces) {
    for (const sessionId of workspace.sessionIds || []) {
      if (archived.has(String(sessionId))) continue
      const summary = summaries.get(sessionId)
      if (summary !== undefined) {
        if (summary.origin === 'subagent' || summary.parentSessionId) continue
        if (summary.blank === true) continue
      }
      rows.push({
        sessionId: String(sessionId),
        title: titles.get(sessionId) || '',
        workspaceId: workspace.id,
        workspaceTitle: workspace.title || '',
        updatedAt: summary && Number.isFinite(summary.updatedAt) ? summary.updatedAt : 0,
        running: Boolean(summary && summary.running),
      })
    }
  }
  return rows
}

/** 发给会话的消息头 + 正文。 */
function buildSendText(item, pluginMap) {
  const heading = `【插件需求箱 #${item.id}】${pluginTitle(item.pluginId, pluginMap)} · ${KIND_LABEL[item.kind]}${item.important ? ' · 重要' : ''}`
  const footer = `先复述你对这条需求的理解，等我确认后再动手修改；修改完成后问我是否要提交；等我确认提交并完成后，把插件需求箱里的这条需求（#${item.id}）状态改成已完成。`
  return `${heading}\n\n${item.content}\n\n${footer}`
}

function createHandlers(store, ctx, dshHome) {
  const loopbackGuard = (req, res) => {
    if (!isLoopbackHost(req.headers?.host)) {
      sendJson(res, 403, { ok: false, error: '只接受本机请求' })
      return false
    }
    return true
  }
  const writeGuard = (req, res) => {
    if (!loopbackGuard(req, res)) return false
    const header = req.headers?.[CLIENT_HEADER]
    const value = Array.isArray(header) ? header[0] : header
    if (String(value ?? '').trim() !== '1') {
      sendJson(res, 403, { ok: false, error: '缺少 x-dsh-client: 1 请求头' })
      return false
    }
    return true
  }
  const wrap = (fn) => async (req, res) => {
    try {
      await fn(req, res)
    } catch (err) {
      sendJson(res, 400, { ok: false, error: String(err?.message ?? err) })
    }
  }

  return {
    '/plugin-requests/state': wrap(async (req, res) => {
      if (!loopbackGuard(req, res)) return
      const state = await store.state()
      sendJson(res, 200, { ok: true, ...state })
    }),
    '/plugin-requests/sessions': wrap(async (req, res) => {
      if (!loopbackGuard(req, res)) return
      const sessions = await collectSessions(ctx, dshHome)
      sendJson(res, 200, { ok: true, sessions })
    }),
    '/plugin-requests/image': wrap(async (req, res) => {
      if ((req.method ?? 'GET').toUpperCase() === 'GET') {
        if (!loopbackGuard(req, res)) return
        const q = queryParams(req)
        const { bytes, mediaType } = await store.readImage(q.get('file') ?? '')
        res.writeHead(200, {
          'content-type': mediaType,
          'cache-control': 'public, max-age=31536000, immutable',
          'content-length': bytes.length,
        })
        res.end(bytes)
        return
      }
      if (!writeGuard(req, res)) return
      const body = await readJsonBody(req, IMAGE_SIZE_BODY_LIMIT)
      const image = await store.saveImage(body)
      sendJson(res, 200, { ok: true, image })
    }),
    '/plugin-requests/add': wrap(async (req, res) => {
      if (!writeGuard(req, res)) return
      const body = await readJsonBody(req)
      const item = await store.add({
        pluginId: body.pluginId ?? body.plugin ?? NEW_PLUGIN_ID,
        kind: body.kind,
        content: body.content,
        important: body.important,
        images: body.images,
      })
      sendJson(res, 200, { ok: true, item })
    }),
    '/plugin-requests/update': wrap(async (req, res) => {
      if (!writeGuard(req, res)) return
      const body = await readJsonBody(req)
      const patch = {}
      for (const key of ['content', 'kind', 'status', 'important', 'images']) {
        if (body[key] !== undefined) patch[key] = body[key]
      }
      const item = await store.update(body.id, patch)
      sendJson(res, 200, { ok: true, item })
    }),
    '/plugin-requests/delete': wrap(async (req, res) => {
      if (!writeGuard(req, res)) return
      const body = await readJsonBody(req)
      const item = await store.remove(body.id)
      sendJson(res, 200, { ok: true, item })
    }),
    '/plugin-requests/send': wrap(async (req, res) => {
      if (!writeGuard(req, res)) return
      const body = await readJsonBody(req)
      const sessionId = String(body.sessionId ?? '').trim()
      if (sessionId === '') throw new Error('缺少目标会话')
      const data = await store.read()
      const item = data.items.find((row) => row.id === Number(body.id))
      if (item === undefined) throw new Error(`没有编号为 #${Number(body.id)} 的记录`)
      const controller = pickService(ctx, 'sessionController')
      if (controller === undefined || typeof controller.prompt !== 'function') {
        throw new Error('会话服务不可用，发不出去')
      }
      const plugins = await store.listPlugins()
      const pluginMap = new Map(plugins.map((plugin) => [plugin.id, plugin]))
      const content = [{ type: 'text', text: buildSendText(item, pluginMap) }]
      for (const image of item.images) {
        try {
          const { bytes, mediaType } = await store.readImage(image.file)
          content.push({ type: 'image', mediaType, data: bytes.toString('base64'), name: image.name || image.file })
        } catch {
          // 图片文件丢了就跳过图片，文字仍然发出去。
        }
      }
      const requestId = globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`
      await controller.prompt(
        {
          requestId,
          sessionId,
          mode: 'queue',
          content,
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
        new AbortController().signal,
      )
      const updated = await store.update(item.id, { status: 'doing' })
      sendJson(res, 200, { ok: true, item: updated })
    }),
    '/plugin-requests/default-session': wrap(async (req, res) => {
      if (!writeGuard(req, res)) return
      const body = await readJsonBody(req)
      const pluginId = String(body.pluginId ?? '').trim()
      if (pluginId === '') throw new Error('缺少插件 pluginId')
      const clear = body.clear === true || String(body.sessionId ?? '').trim() === ''
      const defaultSessions = await store.setDefaultSession(
        pluginId,
        clear ? null : { sessionId: body.sessionId, title: body.title, workspaceTitle: body.workspaceTitle },
      )
      sendJson(res, 200, { ok: true, defaultSessions })
    }),
  }
}

/** 把用户/模型给的插件写法（id、短名、中文名、new/新插件）解析成清单里的插件 id。 */
function resolvePluginQuery(plugins, raw) {
  const text = String(raw ?? '').trim()
  if (text === '') return ''
  if (text === NEW_PLUGIN_ID || text === 'new' || text === '新插件' || text === '新想法' || text === '新插件想法') return NEW_PLUGIN_ID
  for (const plugin of plugins) {
    if (plugin.id === text || plugin.shortName === text || plugin.title === text) return plugin.id
  }
  const lower = text.toLowerCase()
  const matches = plugins.filter(
    (plugin) => plugin.id.toLowerCase().includes(lower)
      || plugin.shortName.toLowerCase().includes(lower)
      || String(plugin.title || '').toLowerCase().includes(lower),
  )
  if (matches.length === 1) return matches[0].id
  if (matches.length > 1) {
    throw new Error(`「${text}」匹配到多个插件：${matches.map((plugin) => plugin.title || plugin.id).join('、')}。请写准确一点。`)
  }
  return null
}

function toolDefinitions(store) {
  return [
    {
      name: 'plugin_requests_plugins',
      description: '列出插件需求箱能记录的已安装插件（中文名、插件 id、自制/外部、简介）。'
        + '往插件需求箱里记东西前如果不知道插件叫什么，先调这个。',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute() {
        const plugins = await store.listPlugins()
        if (plugins.length === 0) return '没有读到已安装插件清单（检查 profile/package.json 路径或配置的 profilePackage）。'
        return plugins
          .map((plugin) => `- ${plugin.title}（${plugin.id}，${plugin.selfMade ? '自制' : '外部'}）${plugin.description ? '：' + plugin.description : ''}`)
          .join('\n')
      },
    },
    {
      name: 'plugin_requests_list',
      description: '查看插件需求箱里的记录。可按插件、状态筛选；默认只看待处理和处理中（pending）。'
        + '用户让你改某个插件的待办前，先用它拿到记录编号和内容，改完用 plugin_requests_update 把状态改成 done。',
      parameters: {
        type: 'object',
        properties: {
          plugin: {
            type: 'string',
            description: '插件 id、短名或中文名（如 task-panel / 任务面板）；不填为全部插件；新想法分组用 new / 新想法。',
          },
          status: {
            type: 'string',
            enum: ['pending', 'all', 'todo', 'doing', 'done', 'dropped'],
            description: '筛选状态，默认 pending（待处理 + 处理中）。',
          },
        },
        required: [],
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args = {}) {
        const payload = args !== null && typeof args === 'object' ? args : {}
        const [data, plugins] = await Promise.all([store.read(), store.listPlugins()])
        const pluginMap = new Map(plugins.map((plugin) => [plugin.id, plugin]))
        const statusArg = String(payload.status ?? 'pending').trim() || 'pending'
        let allowed = null
        if (statusArg === 'all') allowed = null
        else if (statusArg === 'pending') allowed = ['todo', 'doing']
        else if (STATUSES.includes(statusArg)) allowed = [statusArg]
        else throw new Error('status 只能是 pending / all / todo / doing / done / dropped')

        const pluginArg = String(payload.plugin ?? '').trim()
        let resolved = ''
        if (pluginArg !== '') {
          const hit = resolvePluginQuery(plugins, pluginArg)
          resolved = hit === null ? pluginArg : hit
        }
        const rows = data.items.filter((item) => {
          if (allowed !== null && !allowed.includes(item.status)) return false
          if (resolved !== '' && item.pluginId !== resolved) {
            if (!item.pluginId.toLowerCase().includes(resolved.toLowerCase())) return false
          }
          return true
        })
        if (rows.length === 0) return '没有符合条件的记录。'
        const lines = [`共 ${rows.length} 条：`]
        const grouped = new Map()
        for (const item of rows) {
          if (!grouped.has(item.pluginId)) grouped.set(item.pluginId, [])
          grouped.get(item.pluginId).push(item)
        }
        for (const [pluginId, group] of grouped) {
          lines.push(`【${pluginTitle(pluginId, pluginMap)}】`)
          group.sort((a, b) => a.id - b.id)
          for (const item of group) {
            const tags = [STATUS_LABEL[item.status], KIND_LABEL[item.kind]]
            if (item.important) tags.push('重要')
            lines.push(`#${item.id} [${tags.join(' · ')}]`)
            for (const line of item.content.split('\n')) lines.push(`  ${line}`)
            if (item.images.length > 0) lines.push(`  附图：${item.images.length} 张`)
          }
        }
        return lines.join('\n')
      },
    },
    {
      name: 'plugin_requests_add',
      description: '往插件需求箱里记一条小想法或问题。plugin 用插件 id 或中文名（拿不准先调 plugin_requests_plugins），新想法分组传 new。',
      parameters: {
        type: 'object',
        properties: {
          plugin: {
            type: 'string',
            description: '插件 id（如 task-panel）、短名或中文名（如 任务面板）；新想法分组传 new。',
          },
          kind: {
            type: 'string',
            enum: KINDS,
            description: '类型：普通插件用 feature 新功能、bug 问题、improve 优化（默认 feature）；新想法分组用 new-plugin 新插件、new-idea 新想法、todo 待办（默认 new-idea）。',
          },
          content: {
            type: 'string',
            description: '需求正文（必填）：想记的内容，可以多行。',
          },
          important: {
            type: 'boolean',
            description: '可选，是否标记重要。',
          },
        },
        required: ['plugin', 'content'],
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args = {}) {
        const payload = args !== null && typeof args === 'object' ? args : {}
        const pluginArg = typeof payload.plugin === 'string' ? payload.plugin.trim() : ''
        if (pluginArg === '') throw new Error('缺少必填参数 plugin：写插件 id 或中文名（如 任务面板），新想法分组传 new')
        const contentArg = typeof payload.content === 'string' ? payload.content.trim() : ''
        if (contentArg === '') throw new Error('缺少必填参数 content：写想记的需求正文')
        const plugins = await store.listPlugins()
        const resolved = resolvePluginQuery(plugins, pluginArg)
        if (resolved === null) {
          const names = plugins.map((plugin) => plugin.title || plugin.shortName).join('、')
          throw new Error(`没有这个插件：「${pluginArg}」。已装插件：${names || '（未读到清单）'}；新想法分组传 new。`)
        }
        const item = await store.add({
          pluginId: resolved,
          kind: payload.kind,
          content: contentArg,
          important: payload.important,
        })
        const pluginMap = new Map(plugins.map((plugin) => [plugin.id, plugin]))
        const firstLine = contentArg.split('\n')[0].slice(0, 60)
        return `已记下 #${item.id}（${pluginTitle(item.pluginId, pluginMap)} · ${KIND_LABEL[item.kind]}）：${firstLine}`
      },
    },
    {
      name: 'plugin_requests_update',
      description: '改插件需求箱里的记录：改状态（改完后标 done）、正文、类型或重要标记。id 来自 plugin_requests_list 或 add。',
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: '记录编号（数字，不带 #）。',
          },
          status: {
            type: 'string',
            enum: ['todo', 'doing', 'done', 'dropped'],
            description: '新状态。改完了传 done，不做了传 dropped。',
          },
          content: {
            type: 'string',
            description: '新正文（会整段替换）。',
          },
          kind: {
            type: 'string',
            enum: KINDS,
            description: '新类型：普通插件用 feature / bug / improve；新想法分组用 new-plugin / new-idea / todo。',
          },
          important: {
            type: 'boolean',
            description: '是否标记重要。',
          },
        },
        required: ['id'],
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args = {}) {
        const payload = args !== null && typeof args === 'object' ? args : {}
        const idArg = payload.id === undefined || payload.id === null ? '' : String(payload.id).trim()
        if (idArg === '') throw new Error('缺少必填参数 id：记录编号（数字，不带 #），先用 plugin_requests_list 查')
        const patch = {}
        for (const key of ['status', 'content', 'kind', 'important']) {
          if (payload[key] !== undefined) patch[key] = payload[key]
        }
        if (Object.keys(patch).length === 0) throw new Error('没有给要改的内容（至少给 status / content / kind / important 之一）')
        const item = await store.update(idArg, patch)
        const firstLine = item.content.split('\n')[0].slice(0, 60)
        return `已更新 #${item.id}：${STATUS_LABEL[item.status]} · ${KIND_LABEL[item.kind]} · ${firstLine}${item.important ? '（重要）' : ''}`
      },
    },
  ]
}

export function apply(ctx, config = {}) {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  const dataDir = typeof config.dataDir === 'string' && config.dataDir.trim() !== ''
    ? config.dataDir.trim()
    : join(dshHome, 'plugin-requests')
  let profilePackagePath = ''
  if (typeof config.profilePackage === 'string' && config.profilePackage.trim() !== '') {
    profilePackagePath = config.profilePackage.trim()
  } else if (typeof config.profileDir === 'string' && config.profileDir.trim() !== '') {
    profilePackagePath = join(config.profileDir.trim(), 'package.json')
  } else {
    profilePackagePath = join(dshHome, 'profiles', 'desktop', 'package.json')
  }

  const store = createStore({ dataDir, profilePackagePath })
  const handlers = createHandlers(store, ctx, dshHome)

  // webServer 在 apply 时不一定就绪：用 inject 等它。
  ctx.inject(['webServer'], (scope) => {
    const webServer = typeof scope.get === 'function' ? scope.get('webServer') : undefined
    if (webServer === undefined || webServer === null || typeof webServer.register !== 'function') {
      console.warn('[plugin-requests] webServer 不可用，需求箱页面接口未注册')
      return
    }
    scope.effect(() => {
      const disposers = Object.entries(handlers).map(([path, handler]) => webServer.register({ kind: 'exact', path, handler }))
      return () => {
        for (const dispose of disposers) {
          try {
            if (typeof dispose === 'function') dispose()
          } catch {
            // 卸载时清理失败不影响其他路由
          }
        }
      }
    }, 'plugin-requests: routes')
  })

  // AI 读写入口：4 个工具。
  ctx.inject(['tools'], (scope) => {
    const tools = typeof scope.get === 'function' ? scope.get('tools') : undefined
    if (tools === undefined || tools === null || typeof tools.register !== 'function') {
      console.warn('[plugin-requests] tools 不可用，AI 读写入口未注册')
      return
    }
    scope.effect(() => {
      const disposers = toolDefinitions(store).map((definition) => tools.register(definition))
      return () => {
        for (const dispose of disposers) {
          try {
            if (typeof dispose === 'function') dispose()
          } catch {
            // 忽略
          }
        }
      }
    }, 'plugin-requests: tools')
  })
}
