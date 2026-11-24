// 素材架 —— Host 半边：给浏览器提供只读的目录列举与递归搜索接口。
// allowAnyRoot 为 false 时，所有路径都必须落在配置的 roots 之内。
import { readdir } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

/** 递归搜索时不再下钻的目录（构建产物与依赖目录，避免大仓库卡死）。 */
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg',
  'dist', 'build', 'out', 'coverage',
  '.next', '.nuxt', '.turbo', '__pycache__', '.venv', 'target',
])

/** 把 YAML 里的 config 规整成可用的配置。 */
function normalize(config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  const roots = Array.isArray(raw.roots)
    ? raw.roots.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => resolve(item.trim()))
    : []
  const maxEntries = Number.isInteger(raw.maxEntries) && raw.maxEntries > 0 ? raw.maxEntries : 500
  const maxResults = Number.isInteger(raw.maxResults) && raw.maxResults > 0 ? raw.maxResults : 120
  const maxScan = Number.isInteger(raw.maxScan) && raw.maxScan > 0 ? raw.maxScan : 6000
  // allowAnyRoot：允许面板里“设为默认文件夹”挑到 roots 之外的位置（本机回环使用）。
  const allowAnyRoot = raw.allowAnyRoot !== false
  return { roots, maxEntries, maxResults, maxScan, allowAnyRoot }
}

/** 目标是否落在某个根目录之内（含根本身）。 */
function insideRoots(roots, target) {
  return roots.some((root) => {
    const rel = relative(root, target)
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  })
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

/** 在一个根目录下广度优先地递归查找名字包含 needle 的条目。 */
async function searchTree(root, needle, limits) {
  const entries = []
  const queue = [{ dir: root, rel: '' }]
  let scanned = 0
  let truncated = false

  while (queue.length > 0) {
    if (entries.length >= limits.maxResults || scanned >= limits.maxScan) {
      truncated = true
      break
    }
    const current = queue.shift()
    let dirents
    try {
      dirents = await readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    dirents.sort((left, right) => left.name.localeCompare(right.name, 'zh'))
    for (const dirent of dirents) {
      if (entries.length >= limits.maxResults || scanned >= limits.maxScan) {
        truncated = true
        break
      }
      if (SKIP_DIRS.has(dirent.name)) continue
      scanned += 1
      const full = resolve(current.dir, dirent.name)
      const rel = current.rel === '' ? dirent.name : `${current.rel}/${dirent.name}`
      if (dirent.name.toLowerCase().includes(needle)) {
        entries.push({ name: dirent.name, path: full, dir: dirent.isDirectory(), relative: rel })
      }
      if (dirent.isDirectory()) queue.push({ dir: full, rel })
    }
  }

  entries.sort((left, right) => {
    if (left.dir !== right.dir) return left.dir ? -1 : 1
    return left.name.localeCompare(right.name, 'zh')
  })
  return { entries, scanned, truncated }
}

export function apply(ctx, config) {
  const { roots, maxEntries, maxResults, maxScan, allowAnyRoot } = normalize(config)

  const allowed = (target) => allowAnyRoot || insideRoots(roots, target)

  const listHandler = async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const requested = (url.searchParams.get('path') ?? '').trim()
      const target = requested === '' ? '' : resolve(requested)

      if (target !== '' && !allowed(target)) {
        sendJson(res, 403, { error: 'outside-roots', message: '该路径不在配置的素材根目录内' })
        return
      }

      const listPath = target === '' ? roots[0] : target
      if (listPath === undefined) {
        sendJson(res, 200, { path: '', parent: null, roots, entries: [] })
        return
      }

      const dirents = await readdir(listPath, { withFileTypes: true })
      const entries = []
      for (const dirent of dirents) {
        if (entries.length >= maxEntries) break
        entries.push({ name: dirent.name, path: resolve(listPath, dirent.name), dir: dirent.isDirectory() })
      }
      entries.sort((left, right) => {
        if (left.dir !== right.dir) return left.dir ? -1 : 1
        return left.name.localeCompare(right.name, 'zh')
      })

      const parent = target === '' ? null : resolve(listPath, '..')
      sendJson(res, 200, {
        path: listPath,
        parent: parent !== null && allowed(parent) ? parent : null,
        roots,
        entries,
      })
    } catch (error) {
      const code = error !== null && typeof error === 'object' && 'code' in error ? String(error.code) : 'unknown'
      sendJson(res, 200, { error: code, message: String(error?.message ?? error) })
    }
  }

  const searchHandler = async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const rootParam = (url.searchParams.get('root') ?? '').trim()
      const needle = (url.searchParams.get('q') ?? '').trim().toLowerCase()
      const root = rootParam === '' ? roots[0] : resolve(rootParam)

      if (root === undefined) {
        sendJson(res, 200, { root: '', entries: [], scanned: 0, truncated: false })
        return
      }
      if (!allowed(root)) {
        sendJson(res, 403, { error: 'outside-roots', message: '该路径不在配置的素材根目录内' })
        return
      }
      if (needle === '') {
        sendJson(res, 200, { root, entries: [], scanned: 0, truncated: false })
        return
      }

      const result = await searchTree(root, needle, { maxResults, maxScan })
      sendJson(res, 200, { root, ...result })
    } catch (error) {
      const code = error !== null && typeof error === 'object' && 'code' in error ? String(error.code) : 'unknown'
      sendJson(res, 200, { error: code, message: String(error?.message ?? error) })
    }
  }

  // webServer 在插件 apply 那一刻不一定就绪：用 inject 等它，别再静默 return。
  // 之前用 ctx.get('webServer') 探测 + return，服务晚到时两个路由就永远没注册，
  // 前端 fetch 拿到空响应 → response.json() 抛 "Unexpected end of JSON input"。
  ctx.inject(['webServer'], (scope) => {
    const webServer = typeof scope.get === 'function' ? scope.get('webServer') : undefined
    if (webServer === undefined) {
      console.warn('[media-shelf] webServer 服务不可用，素材架接口未注册')
      return
    }
    scope.effect(() => {
      const disposeList = webServer.register({ kind: 'exact', path: '/media-shelf/list', handler: listHandler })
      const disposeSearch = webServer.register({ kind: 'exact', path: '/media-shelf/search', handler: searchHandler })
      console.log('[media-shelf] 已注册 /media-shelf/list 与 /media-shelf/search')
      return () => {
        disposeSearch?.()
        disposeList?.()
      }
    }, 'media-shelf: routes')
  })
}
