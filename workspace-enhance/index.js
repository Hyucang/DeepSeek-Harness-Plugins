/**
 * Workspace Enhance — Host half。
 *
 * 三件事：
 *  1) 只对「小任务」工作区生效：会话创建时把工作目录挪进
 *     `<小任务工作区>\<日期-会话号>`，产物互不干扰。
 *  2) 提供删除会话的 HTTP 入口（webServer 只收 GET，所以用 GET + 自定义头防误触发）。
 *  3) 删除会话：先归档（持久化的隐藏标记，防列表重建时复活），再删数据；
 *     「小任务」工作区额外连会话文件夹一起删。
 *  4) 删除成功后清掉官方接口不管的残留：回退快照、投影缓存，
 *     以及不再被任何其他会话引用的附件。
 *
 * 0.4 起工作区不再按目录判定归属：由工作区自己的 sessionIds 决定，
 * 新版本主目录要问 workspaceRegistry.environments.mainDirectory()。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

/** 默认仍是「小任务」工作区做「一会话一文件夹」，其他工作区可在右键菜单里逐个切换。 */
const DEFAULT_SMALL_TASK_ROOT = join(homedir(), 'DeepSeek工作区', '小任务')
const SESSION_FOLDER_RE = /^\d{4}-\d{2}-\d{2}-[0-9a-z]{4}$/i
const DELETE_ROUTE = '/workspace-enhance/delete'
const CONFIG_ROUTE = '/workspace-enhance/config'
const MODE_ROUTE = '/workspace-enhance/workspace-mode'

function normalizePath(value) {
  return resolve(String(value)).toLowerCase()
}

/** 用户给工作区选过的文件夹模式：isolated = 单独文件夹，shared = 共享文件夹。 */
export function normalizeModeState(value) {
  const unique = (list) => [...new Set((Array.isArray(list) ? list : []).map(String).filter((id) => id !== ''))]
  const isolated = unique(value?.isolated)
  const shared = unique(value?.shared).filter((id) => !isolated.includes(id))
  return { isolated, shared }
}

/**
 * 判断一个工作区当前用哪种文件夹模式。
 * 只有「小任务」根目录默认是单独文件夹，其余默认共享；用户明确选过的以用户选择为准。
 */
export function workspaceModeOf(state, workspaceId, mainDirectory, smallTaskRoot) {
  const id = String(workspaceId ?? '')
  if (id !== '' && state.isolated.includes(id)) return 'isolated'
  if (id !== '' && state.shared.includes(id)) return 'shared'
  if (smallTaskRoot !== '' && normalizePath(mainDirectory) === normalizePath(smallTaskRoot)) return 'isolated'
  return 'shared'
}

/** 切换一个工作区的模式，返回新的状态（不改原对象）。 */
export function setWorkspaceModeState(state, workspaceId, mode) {
  const id = String(workspaceId ?? '')
  if (id === '' || (mode !== 'isolated' && mode !== 'shared')) return state
  const next = {
    isolated: state.isolated.filter((item) => item !== id),
    shared: state.shared.filter((item) => item !== id),
  }
  if (mode === 'isolated') next.isolated.push(id)
  else next.shared.push(id)
  return next
}

function workspaceModeStateFile() {
  return join(dshHome(), 'workspace-enhance', 'state.json')
}

function loadWorkspaceModeState() {
  try {
    return normalizeModeState(JSON.parse(readFileSync(workspaceModeStateFile(), 'utf8')))
  } catch {
    return { isolated: [], shared: [] }
  }
}

function persistWorkspaceModeState(state) {
  const file = workspaceModeStateFile()
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temp, JSON.stringify(state, null, 2), 'utf8')
  renameSync(temp, file)
}

function workspaceIdOf(workspace) {
  return String((workspace && (workspace.id ?? workspace.workspaceId)) ?? '')
}

/** target 是不是 root 的直接子目录（和客户端 isDirectChild 同一判据）。 */
function isDirectChildDirectory(root, target) {
  const base = String(root).replace(/[\\/]+$/, '')
  const real = String(target)
  if (!real.toLowerCase().startsWith(base.toLowerCase() + '\\')) return false
  const rest = real.slice(base.length + 1)
  return rest !== '' && !rest.includes('\\') && !rest.includes('/')
}

/** 当前机器的 DSH 数据目录；测试可用 DSH_HOME 指向临时目录。 */
function dshHome() {
  const overridden = String(process.env.DSH_HOME || '').trim()
  return overridden !== '' ? resolve(overridden) : join(homedir(), '.dsh')
}

/** 0.4 起 Workspace 不再带 path，主目录要问它的默认环境；旧版的 path 留作兜底。 */
function workspaceMainDirectory(registry, workspace) {
  try {
    const envs = registry && registry.environments
    if (workspace && typeof workspace.defaultEnvironmentId === 'string'
      && envs && typeof envs.mainDirectory === 'function') {
      return envs.mainDirectory(workspace.defaultEnvironmentId)
    }
  } catch {
    /* 退回旧字段 */
  }
  return String((workspace && workspace.path) || '')
}

/** 按默认环境主目录找「小任务」工作区。 */
async function findWorkspaceByDirectory(registry, directory) {
  if (registry === undefined || registry === null) return undefined
  try {
    if (typeof registry.resolveByPath === 'function') {
      const hit = await registry.resolveByPath(directory)
      if (hit !== undefined && hit !== null) return hit
    }
  } catch {
    /* 退回列表比较 */
  }
  const target = normalizePath(directory)
  let items = []
  try {
    items = typeof registry.list === 'function' ? registry.list() : []
  } catch {
    items = []
  }
  return (items || []).find((item) => normalizePath(workspaceMainDirectory(registry, item)) === target)
}

/** 日期 + 会话号前 4 位。 */
function sessionFolderName(sessionId, now = new Date()) {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  const tail = String(sessionId).replace(/^session-/i, '').slice(0, 4) || '0000'
  return `${year}-${month}-${day}-${tail}`
}

/** 只接受本机 loopback。 */
function isLoopbackHost(hostHeader) {
  const host = String(hostHeader ?? '').trim().toLowerCase()
  if (host === '') return false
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

/** 在 `~/.dsh/sessions/<workspace>/` 下按会话号找日志目录（不依赖目录名编码规则）。 */
async function findSessionLogDir(sessionId) {
  const base = join(homedir(), '.dsh', 'sessions')
  let entries
  try {
    entries = await readdir(base, { withFileTypes: true })
  } catch {
    return undefined
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const candidate = join(base, entry.name, sessionId)
    try {
      if ((await stat(candidate)).isDirectory()) return candidate
    } catch {
      /* 该工作区下没有这个会话 */
    }
  }
  return undefined
}

/** 删除会话的持久化数据：会话日志目录 + 投影缓存。返回删掉的路径列表。 */
async function removeSessionData(sessionId, knownLocation) {
  const removed = []
  // 优先用持久化快照给出的真实位置；拿不到再退回扫描。
  let logDir
  if (typeof knownLocation === 'string' && knownLocation !== '') logDir = knownLocation
  else logDir = await findSessionLogDir(sessionId)
  if (logDir !== undefined) {
    // Windows 上刚释放的文件句柄会短暂占用，重试几次更稳。
    let lastError
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await rm(logDir, { recursive: true, force: true })
        lastError = undefined
        break
      } catch (error) {
        lastError = error
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
    if (lastError !== undefined) throw lastError
    removed.push(logDir)
  }
  // 缓存文件名有两种写法：带 session- 前缀的（新）和裸 uuid 的（旧），都试一遍。
  const cacheDir = join(homedir(), '.dsh', 'storages', 'session_projcache', 'sessions')
  const bare = String(sessionId).replace(/^session-/i, '')
  for (const name of new Set([`${String(sessionId)}.json`, `${bare}.json`])) {
    const cacheFile = join(cacheDir, name)
    try {
      await stat(cacheFile)
    } catch {
      continue // 本来就不存在，不算「删掉了」
    }
    try {
      await rm(cacheFile, { force: true })
      removed.push(cacheFile)
    } catch {
      /* 删除失败时忽略 */
    }
  }
  return removed
}

/**
 * 收集一个会话名下会随它一起被删除的子会话（子代理、侧边会话，含孙会话）。
 * 依据持久化快照 header.parentSession，不靠目录名猜；只跟官方删除集合同样的
 * origin 类型，普通分叉（fork）、回退（rewind）出来的会话不算在内。
 */
async function collectDescendants(ctx, sessionId) {
  const persistence = typeof ctx.get === 'function' ? ctx.get('sessionPersistence') : undefined
  if (persistence === undefined || typeof persistence.list !== 'function') return []
  let snapshots
  try {
    snapshots = await persistence.list()
  } catch {
    return []
  }
  const byParent = new Map()
  for (const snapshot of snapshots) {
    const header = snapshot?.header
    const parent = header?.parentSession
    const id = header?.id
    if (typeof parent !== 'string' || typeof id !== 'string') continue
    if (header?.origin !== 'subagent' && header?.origin !== 'side') continue
    if (!byParent.has(parent)) byParent.set(parent, [])
    byParent.get(parent).push({ id, location: snapshot?.location?.path })
  }
  const found = []
  const seen = new Set([sessionId])
  const queue = [sessionId]
  while (queue.length > 0) {
    const current = queue.shift()
    for (const child of byParent.get(current) ?? []) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      found.push(child)
      queue.push(child.id)
    }
  }
  return found
}

/**
 * 把一条还驻留在内存里的会话 Agent 释放掉（删除前用）。
 *
 * DSH 0.4 官方的 workspaceRegistry.deleteSession 只会让正在跑的回复停下来
 * （workspace/session-stop 里 agent 的监听只 cancel 运行中的 turn），不会
 * 释放「点开看过、现在空闲」的常驻 Agent；常驻 Agent 一直占着会话的写句柄，
 * 官方删除就会抛 SessionAlreadyOwnedError（already owned by an active
 * write handle）。正常收尾用的 AgentHandle.dispose 被上层丢掉了，官方也
 * 没有按 id 释放 Agent 的接口，所以这里按 Agent 生命周期自己的顺序补一遍：
 * 停任务 → 等空闲 → 释放 Agent 作用域 → 关会话写句柄 → 从 agents / sessions
 * 两张活表里摘掉。只对空闲 Agent 做，运行中的交给调用方拒绝。
 */
export async function releaseLiveSessionAgent(ctx, sessionId) {
  const getService = (name) => (typeof ctx?.get === 'function' ? ctx.get(name) : undefined)
  const agents = getService('agents')
  const agent = agents?.get?.(sessionId)
  if (agent === undefined || agent === null) return { live: false, released: false }
  if (agent.status === 'running') return { live: true, released: false, reason: 'running' }
  try {
    if (typeof agent.cancel === 'function') agent.cancel({ kind: 'disposed' }, { keepInbox: true })
    if (typeof agent.whenIdle === 'function') await agent.whenIdle()
    if (typeof agent.scope?.dispose === 'function') await agent.scope.dispose()
    const data = agent.session?.data
    if (data !== undefined && data !== null && typeof data.close === 'function') await data.close()
    const agentEntry = agents?.store?.get?.(sessionId)
    if (agentEntry !== undefined && typeof agents.detachEntered === 'function') {
      agents.detachEntered(agentEntry)
    }
    const sessions = getService('sessions')
    const sessionEntry = sessions?.store?.get?.(sessionId)
    if (sessionEntry !== undefined && typeof sessionEntry.detach === 'function') sessionEntry.detach()
    const stillLive = agents?.get?.(sessionId) !== undefined || sessions?.get?.(sessionId) !== undefined
    return { live: true, released: !stillLive, ...(stillLive ? { reason: 'still-live' } : {}) }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    console.warn('[workspace-enhance] 释放常驻会话失败：', sessionId, error)
    return { live: true, released: false, reason: 'release-failed', detail }
  }
}

/** 小任务工作区：按会话号前缀找到并删除对应文件夹。 */
async function removeSessionFolder(sessionId, root) {
  const tail = String(sessionId).replace(/^session-/i, '').slice(0, 4).toLowerCase()
  if (tail === '') return undefined
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return undefined
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !SESSION_FOLDER_RE.test(entry.name)) continue
    if (!entry.name.toLowerCase().endsWith(`-${tail}`)) continue
    const target = join(root, entry.name)
    await rm(target, { recursive: true, force: true })
    return target
  }
  return undefined
}

/** 读一份持久化会话快照的原始日志文本；支持 zstd 压缩和旧版纯文本。 */
async function snapshotLogText(snapshot) {
  const file = snapshot && snapshot.location && snapshot.location.path
  if (typeof file !== 'string' || file === '') return undefined
  let bytes
  try {
    bytes = await readFile(file)
  } catch {
    return undefined
  }
  try {
    return zstdDecompressSync(bytes).toString('utf8')
  } catch {
    return bytes.toString('utf8')
  }
}

/** 收集这些会话的原始日志里引用过的附件哈希（只认 sha256:... 形式的引用）。 */
export async function collectAttachmentHashes(ctx, sessionIds) {
  const hashes = new Set()
  const persistence = typeof ctx?.get === 'function' ? ctx.get('sessionPersistence') : undefined
  if (persistence === undefined || typeof persistence.list !== 'function') return hashes
  let snapshots
  try {
    snapshots = await persistence.list()
  } catch {
    return hashes
  }
  const wanted = new Set(sessionIds.map(String))
  for (const snapshot of snapshots || []) {
    if (!wanted.has(String(snapshot?.header?.id))) continue
    const text = await snapshotLogText(snapshot)
    if (text === undefined) continue
    for (const match of text.matchAll(/sha256:([0-9a-f]{64})/g)) hashes.add(match[1])
  }
  return hashes
}

/** 现在还留在磁盘上的会话日志里，是否还有会话引用这些附件。读不到任何一份日志时 complete=false。 */
async function referencedAttachmentHashes(ctx, candidates) {
  const referenced = new Set()
  if (candidates.size === 0) return { referenced, complete: true }
  const persistence = typeof ctx?.get === 'function' ? ctx.get('sessionPersistence') : undefined
  if (persistence === undefined || typeof persistence.list !== 'function') return { referenced, complete: false }
  let snapshots
  try {
    snapshots = await persistence.list()
  } catch {
    return { referenced, complete: false }
  }
  let complete = true
  for (const snapshot of snapshots || []) {
    const file = snapshot && snapshot.location && snapshot.location.path
    if (typeof file !== 'string' || file === '') continue
    let bytes
    try {
      bytes = await readFile(file)
    } catch {
      complete = false
      continue
    }
    let text
    try {
      text = zstdDecompressSync(bytes).toString('utf8')
    } catch {
      text = bytes.toString('utf8')
    }
    for (const match of text.matchAll(/sha256:([0-9a-f]{64})/g)) {
      if (candidates.has(match[1])) referenced.add(match[1])
    }
  }
  return { referenced, complete }
}

/** 删除被删会话独有的回退快照。 */
async function removeRewindSnapshots(sessionIds) {
  const removed = []
  const base = join(dshHome(), 'rewind-snapshots')
  for (const id of sessionIds) {
    const dir = join(base, String(id))
    try {
      await stat(dir)
    } catch {
      continue
    }
    try {
      await rm(dir, { recursive: true, force: true })
      removed.push(dir)
    } catch (error) {
      console.warn('[workspace-enhance] 删除回退快照失败：', dir, error)
    }
  }
  return removed
}

/** 删除被删会话的投影缓存（带 session- 前缀和裸 uuid 两种命名都试）。 */
async function removeProjectionCaches(sessionIds) {
  const removed = []
  const base = join(dshHome(), 'storages', 'session_projcache', 'sessions')
  for (const id of sessionIds) {
    const bare = String(id).replace(/^session-/i, '')
    for (const name of new Set([`${String(id)}.json`, `${bare}.json`])) {
      const file = join(base, name)
      try {
        await stat(file)
      } catch {
        continue
      }
      try {
        await rm(file, { force: true })
        removed.push(file)
      } catch (error) {
        console.warn('[workspace-enhance] 删除投影缓存失败：', file, error)
      }
    }
  }
  return removed
}

/** 删除附件对象和文件别名；只接收已确认没有其他会话引用的哈希。 */
async function removeAttachmentObjects(hashes) {
  const removed = []
  const root = join(dshHome(), 'attachments', 'v1')
  for (const hash of hashes) {
    const prefix = hash.slice(0, 2)
    for (const file of [
      join(root, 'objects', prefix, hash),
      join(root, 'file-objects', prefix, hash),
    ]) {
      try {
        await stat(file)
      } catch {
        continue
      }
      try {
        await rm(file, { force: true })
        removed.push(file)
      } catch (error) {
        console.warn('[workspace-enhance] 删除附件失败：', file, error)
      }
    }
    const aliasDir = join(root, 'files', prefix, hash)
    try {
      await stat(aliasDir)
    } catch {
      continue
    }
    try {
      await rm(aliasDir, { recursive: true, force: true })
      removed.push(aliasDir)
    } catch (error) {
      console.warn('[workspace-enhance] 删除附件别名失败：', aliasDir, error)
    }
  }
  return removed
}

/**
 * 官方删除会话后，清掉官方不管的残留：回退快照、投影缓存，以及不再被其他会话引用的附件。
 * 任何一步失败只记日志，不改变「会话已删除」的结果。
 */
export async function cleanupDeletedSessionResidue(ctx, sessionIds, candidateHashes) {
  const result = { rewindSnapshots: [], projectionCaches: [], attachments: [], attachmentsSkipped: false }
  const ids = [...new Set(sessionIds.map(String))]
  if (ids.length === 0) return result
  result.rewindSnapshots = await removeRewindSnapshots(ids)
  result.projectionCaches = await removeProjectionCaches(ids)
  if (candidateHashes && candidateHashes.size > 0) {
    let referenced
    let complete
    try {
      ({ referenced, complete } = await referencedAttachmentHashes(ctx, candidateHashes))
    } catch (error) {
      console.warn('[workspace-enhance] 检查附件引用失败，跳过附件清理：', error)
      return { ...result, attachmentsSkipped: true }
    }
    if (!complete) {
      console.warn('[workspace-enhance] 有会话日志读取失败，跳过附件清理以免误删')
      return { ...result, attachmentsSkipped: true }
    }
    const unused = new Set([...candidateHashes].filter((hash) => !referenced.has(hash)))
    if (unused.size > 0) result.attachments = await removeAttachmentObjects(unused)
  }
  return result
}

export function apply(ctx, config) {
  const configuredRoot = config && typeof config.smallTaskRoot === 'string' ? config.smallTaskRoot.trim() : ''
  const smallTaskRoot = resolve(configuredRoot || DEFAULT_SMALL_TASK_ROOT)
  const smallTaskNormalized = normalizePath(smallTaskRoot)
  let modeState = loadWorkspaceModeState()

  /** 某个工作区现在是不是「单独文件夹」模式。 */
  const isWorkspaceIsolated = (registry, workspace) =>
    workspaceModeOf(modeState, workspaceIdOf(workspace), workspaceMainDirectory(registry, workspace), smallTaskRoot)
    === 'isolated'
  // ── 0) 会话归属不再按目录判定（0.4 workspace v3）─────────────
  //
  // 旧版覆写 workspaceRegistry.host.candidateMatches，把子目录里的会话算进父工作区；
  // 0.4 已没有 host/candidateMatches，归属只看工作区自己的 sessionIds。下面
  // 会话登记进工作区在 agent/created 时显式完成（attachToWorkspace），不再需要那段私有补丁。

  // ── 1) 每个会话一个文件夹 ────────────────────────────────
  ctx.inject(['workingDirectory'], (scope) => {
    const workingDirectory = typeof scope.get === 'function' ? scope.get('workingDirectory') : undefined
    if (workingDirectory === undefined) {
      console.warn('[workspace-enhance] workingDirectory 服务不可用，目录隔离未启动')
      return
    }

    /** 把会话登记进指定工作区（幂等，已在里面则无操作）。 */
    async function attachToWorkspace(workspace, sessionId) {
      if (workspace === undefined || workspace === null) return
      if (Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(sessionId)) return
      try {
        if (typeof workspace.attachSession === 'function') {
          await workspace.attachSession(sessionId)
          return
        }
        if (typeof workspace.mutate === 'function') {
          await workspace.mutate((record) =>
            record.sessionIds.includes(sessionId)
              ? record
              : { ...record, sessionIds: [sessionId, ...record.sessionIds] },
          )
        }
      } catch (error) {
        console.warn('[workspace-enhance] 会话登记进工作区失败：', error)
      }
    }

    scope.effect(
      () =>
        scope.on('agent/created', async ({ agent }) => {
          try {
            const cwd = await workingDirectory.ensure(agent)
            const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined

            if (registry !== undefined) {
              // 优先按会话归属找工作区；新会话可能尚未登记，退回按目录匹配。
              let owner
              try {
                owner = typeof registry.resolveBySession === 'function' ? registry.resolveBySession(agent.id) : undefined
              } catch {
                owner = undefined
              }
              if (owner === undefined || owner === null) {
                let items = []
                try {
                  items = typeof registry.list === 'function' ? registry.list() : []
                } catch {
                  items = []
                }
                for (const workspace of items || []) {
                  if (!isWorkspaceIsolated(registry, workspace)) continue
                  const root = workspaceMainDirectory(registry, workspace)
                  if (root === '') continue
                  // 根目录 = 新建会话；直接子目录 = 子代理继承来的会话文件夹
                  if (normalizePath(cwd) === normalizePath(root) || isDirectChildDirectory(root, cwd)) {
                    owner = workspace
                    break
                  }
                }
              }
              if (owner === undefined || !isWorkspaceIsolated(registry, owner)) return

              const root = workspaceMainDirectory(registry, owner)
              if (root !== '' && normalizePath(cwd) === normalizePath(root)) {
                const target = join(root, sessionFolderName(agent.id))
                await mkdir(target, { recursive: true })
                await workingDirectory.set(agent, target)
                console.log('[workspace-enhance] 会话目录已切换 →', target)
              }

              // 子代理会话继承的是子文件夹，不会走进上面的分支；
              // 这里统一补登记，避免它掉进「未分组」。
              await attachToWorkspace(owner, agent.id)
              return
            }

            // 拿不到工作区注册表时退回旧判定：只有小任务根目录做独立文件夹。
            const inSmallTask =
              normalizePath(cwd) === smallTaskNormalized ||
              normalizePath(cwd).startsWith(smallTaskNormalized + '\\')
            if (!inSmallTask) return
            if (normalizePath(cwd) === smallTaskNormalized) {
              const target = join(cwd, sessionFolderName(agent.id))
              await mkdir(target, { recursive: true })
              await workingDirectory.set(agent, target)
              console.log('[workspace-enhance] 会话目录已切换 →', target)
            }
          } catch (error) {
            console.warn('[workspace-enhance] 会话目录处理失败：', error)
          }
        }),
      'workspace-enhance: per-session folder',
    )
  })

  // ── 2) 删除会话 ─────────────────────────────────────────
  //
  // 只 inject webServer：inject 要求列出的服务**全部**就绪才回调，
  // 把 workspaceRegistry / agents 一起列进去会导致一个取不到就整个路由不注册。
  // 这两个服务在真正删除时才用到，那时必然已就绪，用 ctx.get 懒取即可。
  ctx.inject(['webServer'], (scope) => {
    const webServer = typeof scope.get === 'function' ? scope.get('webServer') : undefined
    if (webServer === undefined) {
      console.warn('[workspace-enhance] webServer 不可用，删除会话未启用')
      return
    }
    const getRegistry = () => (typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined)
    const getAgents = () => (typeof ctx.get === 'function' ? ctx.get('agents') : undefined)

    /** 会话所属工作区如果是「单独文件夹」模式，返回它的根目录；否则 undefined。 */
    const isolationRootOf = (sessionId) => {
      const registry = getRegistry()
      if (registry === undefined) return undefined
      let workspace
      try {
        workspace = typeof registry.resolveBySession === 'function' ? registry.resolveBySession(sessionId) : undefined
      } catch {
        workspace = undefined
      }
      if (workspace === undefined || workspace === null) {
        try {
          for (const item of registry.list() || []) {
            if (Array.isArray(item.sessionIds) && item.sessionIds.includes(sessionId)) {
              workspace = item
              break
            }
          }
        } catch {
          /* 归属判断失败不影响删除 */
        }
      }
      if (workspace === undefined || workspace === null) return undefined
      if (!isWorkspaceIsolated(registry, workspace)) return undefined
      const root = workspaceMainDirectory(registry, workspace)
      return root === '' ? undefined : root
    }

    /**
     * 删除一个会话。
     * @returns 结果对象，含删掉的位置列表。
     */
    async function deleteSession(sessionId) {
      const registry = getRegistry()
      const agents = getAgents()
      // 删工作区记录之前先记下会话的独立文件夹根目录。
      const isolationRoot = isolationRootOf(sessionId)
      // 运行中的会话拒绝删除：日志被持有，删了会让它崩在半路
      const agent = agents?.get?.(sessionId)
      if (agent !== undefined && agent !== null && agent.status === 'running') {
        return { ok: false, reason: 'running' }
      }

      // DSH 0.4 起官方提供 deleteSession：会先停活动、等写锁释放、连同子会话一起删。
      // 小任务归属必须在删除前判断，官方删除会立刻清掉 registry 里的记录。
      if (registry !== undefined && typeof registry.deleteSession === 'function') {
        const descendants = await collectDescendants(ctx, sessionId)
        const deletionIds = [sessionId, ...descendants.map((child) => child.id)]
        // 任何一个成员还在跑都拒绝，交给用户先停任务；只看过、空闲的成员下面释放。
        for (const id of deletionIds) {
          if (agents?.get?.(id)?.status === 'running') return { ok: false, reason: 'running' }
        }
        // 官方 deleteSession 不会释放点开看过的常驻 Agent（只 cancel 运行中的 turn），
        // 常驻 Agent 占着写句柄会让官方删除报 SessionAlreadyOwnedError；先释放掉。
        const released = []
        for (const id of deletionIds) {
          const outcome = await releaseLiveSessionAgent(ctx, id)
          if (outcome.live && !outcome.released) {
            return {
              ok: false,
              reason: outcome.reason === 'running' ? 'running' : 'release-failed',
              ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
              sessionId: id,
            }
          }
          if (outcome.released) released.push(id)
        }
        // 官方删除前先收集这些会话日志里引用过的附件哈希；日志删掉后就来不及了。
        const attachmentHashes = await collectAttachmentHashes(ctx, deletionIds)
        let deleted
        try {
          deleted = await registry.deleteSession(sessionId)
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error)
          console.warn('[workspace-enhance] 官方删除会话失败：', error)
          return { ok: false, reason: 'delete-failed', detail }
        }
        const removedPaths = []
        if (isolationRoot !== undefined) {
          try {
            const folder = await removeSessionFolder(sessionId, isolationRoot)
            if (folder !== undefined) removedPaths.push(folder)
          } catch (error) {
            console.warn('[workspace-enhance] 删除会话文件夹失败：', error)
          }
        }
        const gone = Array.isArray(deleted) && deleted.length > 0 ? deleted : [sessionId]
        for (const id of gone) {
          try {
            ctx.emit('api-session/removed', id)
          } catch {
            /* 忽略 */
          }
        }
        const cleanupIds = [...new Set([...deletionIds, ...gone.map((id) => String(id))])]
        let cleanup
        try {
          cleanup = await cleanupDeletedSessionResidue(ctx, cleanupIds, attachmentHashes)
        } catch (error) {
          console.warn('[workspace-enhance] 清理会话残留失败（会话本身已删除）：', error)
        }
        return {
          ok: true,
          reason: 'deleted',
          scopedToFolder: isolationRoot !== undefined,
          hidden: true,
          released,
          descendants: descendants.map((child) => child.id),
          removed: removedPaths,
          cleanup,
        }
      }

      const removed = []

      // 1) 先把会话归档 —— 这是唯一能拦住「删了又回来」的持久化标记。
      //
      //    官方没有「删除会话」：侧栏每次重建列表都走 sessionQuery.listSessions()，
      //    它把「磁盘日志」和「Host 内存里的 live 会话注册表」合并；
      //    dsh-api-session-controller 的 ApiSessionList.list() 只要
      //    ctx.sessions.get(id) 还在，就会把它重新列出来。
      //    我们手动 emit 的 api-session/removed 只是 session/disposed 的转发，
      //    Client 端 handleRemoved() 仅标一个 removed 位（保留驻留实例），
      //    Host 的 live 实例根本没被销毁，所以 refresh() / 重连 / 定时重拉
      //    基线时它一定复活。
      //
      //    归档写入 workspace.json 的 archivedSessionIds，侧栏
      //    sessionVisible() 默认视图恒返回 !archived.has(id)，
      //    无论列表怎么重建都不显示，也不会掉进「未分组」。
      //
      //    顺序关键：archiveSession 要求会话「已知」(live 或 persistence)，
      //    所以必须趁日志还在时调用；对只剩 live 的复活会话同样成立。
      // 0) 先收集子代理会话。它们也是独立会话（日志里带 parentSession），
      //    只删父会话会在磁盘上留下孤儿目录。
      const descendants = await collectDescendants(ctx, sessionId)
      const deletionIds = [sessionId, ...descendants.map((child) => child.id)]
      const attachmentHashes = await collectAttachmentHashes(ctx, deletionIds)

      let hidden = false
      if (registry !== undefined && typeof registry.archiveSession === 'function') {
        try {
          await registry.archiveSession(sessionId, { stopActivity: true })
          hidden = true
        } catch (error) {
          console.warn('[workspace-enhance] 归档会话失败，删除后可能重新出现：', error)
        }
      } else {
        console.warn('[workspace-enhance] workspaceRegistry 不可用，无法归档会话')
      }

      // 2) 再删持久化数据，并确认真的删掉了。
      try {
        removed.push(...(await removeSessionData(sessionId)))
      } catch (error) {
        console.warn('[workspace-enhance] 删除会话数据失败：', error)
      }

      // 2b) 子代理会话一并删除（先归档隐藏，再删磁盘）。
      for (const child of descendants) {
        if (registry !== undefined && typeof registry.archiveSession === 'function') {
          try {
            await registry.archiveSession(child.id, { stopActivity: true })
          } catch {
            /* 子会话可能已不在，忽略 */
          }
        }
        try {
          removed.push(...(await removeSessionData(child.id, child.location)))
        } catch (error) {
          console.warn('[workspace-enhance] 删除子会话数据失败：', error)
        }
      }

      const leftover = await findSessionLogDir(sessionId)
      if (leftover !== undefined) {
        // 数据没删掉 → 撤销归档，不能让会话凭空消失却还占着磁盘。
        if (hidden && typeof registry.unarchiveSession === 'function') {
          try {
            await registry.unarchiveSession(sessionId)
          } catch {
            /* 回滚失败时保留归档，至少界面是干净的 */
          }
        }
        return { ok: false, reason: 'log-locked', detail: leftover }
      }

      // 3) 单独文件夹模式的工作区，额外删除这个会话的文件夹。
      //    根目录在删除前已经记下（isolationRoot），归档不动归属，这里不用再查。
      if (isolationRoot !== undefined) {
        try {
          const folder = await removeSessionFolder(sessionId, isolationRoot)
          if (folder !== undefined) removed.push(folder)
        } catch (error) {
          console.warn('[workspace-enhance] 删除会话文件夹失败：', error)
        }
      }

      // 5) 通知客户端即时隐藏那一行（只是 UI 反馈，不是删除本身）
      try {
        ctx.emit('api-session/removed', sessionId)
      } catch {
        /* 忽略 */
      }

      let cleanup
      try {
        cleanup = await cleanupDeletedSessionResidue(ctx, deletionIds, attachmentHashes)
      } catch (error) {
        console.warn('[workspace-enhance] 清理会话残留失败（会话本身已删除）：', error)
      }
      return {
        ok: true,
        reason: 'deleted',
        scopedToFolder: isolationRoot !== undefined,
        hidden,
        descendants: descendants.map((child) => child.id),
        removed,
        cleanup,
      }
    }

    scope.effect(() => {
      const disposeConfig = webServer.register({
        kind: 'exact',
        path: CONFIG_ROUTE,
        handler: (req, res) => {
          if (!isLoopbackHost(req.headers?.host)) {
            sendJson(res, 403, { ok: false, reason: 'forbidden-host' })
            return
          }
          sendJson(res, 200, {
            ok: true,
            smallTaskRoot,
            releaseLiveAgent: true,
            isolatedWorkspaceIds: modeState.isolated,
            sharedWorkspaceIds: modeState.shared,
          })
        },
      })
      const disposeMode = webServer.register({
        kind: 'exact',
        path: MODE_ROUTE,
        handler: (req, res) => {
          if (!isLoopbackHost(req.headers?.host)) {
            sendJson(res, 403, { ok: false, reason: 'forbidden-host' })
            return
          }
          if (req.headers?.['x-dsh-client'] !== '1') {
            sendJson(res, 400, { ok: false, reason: 'missing-client-header' })
            return
          }
          let workspaceId = ''
          let mode = ''
          try {
            const url = new URL(req.url ?? '/', 'http://localhost')
            workspaceId = (url.searchParams.get('workspace') ?? '').trim()
            mode = (url.searchParams.get('mode') ?? '').trim()
          } catch {
            /* 忽略 */
          }
          if (workspaceId === '' || (mode !== 'isolated' && mode !== 'shared')) {
            sendJson(res, 400, { ok: false, reason: 'bad-request' })
            return
          }
          const registry = getRegistry()
          let workspace
          try {
            workspace = typeof registry?.get === 'function' ? registry.get(workspaceId) : undefined
          } catch {
            workspace = undefined
          }
          if (workspace === undefined || workspace === null) {
            sendJson(res, 404, { ok: false, reason: 'unknown-workspace' })
            return
          }
          const next = setWorkspaceModeState(modeState, workspaceId, mode)
          try {
            persistWorkspaceModeState(next)
          } catch (error) {
            console.warn('[workspace-enhance] 保存工作区文件夹模式失败：', error)
            sendJson(res, 500, { ok: false, reason: 'save-failed' })
            return
          }
          modeState = next
          console.log('[workspace-enhance] 工作区文件夹模式 →', workspaceId, mode)
          sendJson(res, 200, {
            ok: true,
            workspaceId,
            mode,
            isolatedWorkspaceIds: next.isolated,
            sharedWorkspaceIds: next.shared,
          })
        },
      })
      const dispose = webServer.register({
        kind: 'exact',
        path: DELETE_ROUTE,
        handler: async (req, res) => {
          if (!isLoopbackHost(req.headers?.host)) {
            sendJson(res, 403, { ok: false, reason: 'forbidden-host' })
            return
          }
          // webServer 只有 GET；用自定义头挡住浏览器预取之类的误触发
          if (req.headers?.['x-dsh-client'] !== '1') {
            sendJson(res, 400, { ok: false, reason: 'missing-client-header' })
            return
          }
          let sessionId = ''
          try {
            const url = new URL(req.url ?? '/', 'http://localhost')
            sessionId = (url.searchParams.get('session') ?? '').trim()
          } catch {
            /* 忽略 */
          }
          if (sessionId === '') {
            sendJson(res, 400, { ok: false, reason: 'missing-session' })
            return
          }
          const result = await deleteSession(sessionId)
          console.log('[workspace-enhance] 删除会话', sessionId, '→', JSON.stringify(result))
          sendJson(res, result.ok ? 200 : 409, result)
        },
      })
      return () => {
        dispose?.()
        disposeMode?.()
        disposeConfig?.()
      }
    }, 'workspace-enhance: delete route')
  })
}
