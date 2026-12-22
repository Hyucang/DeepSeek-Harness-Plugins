/**
 * Workspace Enhance — Host half。
 *
 * 三件事：
 *  1) 只对「小任务」工作区生效：会话创建时把工作目录挪进
 *     `<小任务工作区>\<日期-会话号>`，产物互不干扰。
 *  2) 提供删除会话的 HTTP 入口（webServer 只收 GET，所以用 GET + 自定义头防误触发）。
 *  3) 删除会话：先归档（持久化的隐藏标记，防列表重建时复活），再删数据；
 *     「小任务」工作区额外连会话文件夹一起删。
 *
 * 会话的 header.cwd 必须留在工作区根 —— 归属判定是精确相等
 * （candidateMatches: sessionPaths.get(id) === path），改成子目录会让会话消失。
 */
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** 只有这个工作区做「一会话一文件夹」。默认放用户目录下，个人机器可用配置 smallTaskRoot 覆盖。 */
const DEFAULT_SMALL_TASK_ROOT = join(homedir(), 'DeepSeek工作区', '小任务')
const SESSION_FOLDER_RE = /^\d{4}-\d{2}-\d{2}-[0-9a-z]{4}$/i
const DELETE_ROUTE = '/workspace-enhance/delete'
const CONFIG_ROUTE = '/workspace-enhance/config'

function normalizePath(value) {
  return resolve(String(value)).toLowerCase()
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
 * 收集一个会话名下所有的子代理会话（可能还有孙会话）。
 * 依据持久化快照 header.parentSession，不靠目录名猜。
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

export function apply(ctx, config) {
  const configuredRoot = config && typeof config.smallTaskRoot === 'string' ? config.smallTaskRoot.trim() : ''
  const smallTaskRoot = resolve(configuredRoot || DEFAULT_SMALL_TASK_ROOT)
  const smallTaskNormalized = normalizePath(smallTaskRoot)
  // ── 0) 让「子目录里的会话」也算作父工作区的成员 ─────────────
  //
  // 默认判定是 cwd 精确等于工作区路径（candidateMatches），所以子代理会话
  // （cwd 继承父会话的子文件夹）登记的瞬间会被 prune 掉，掉进「未分组」。
  // 这里把判定放宽成「cwd 等于工作区路径，或落在它下面」。
  ctx.inject(['workspaceRegistry'], (scope) => {
    const registry = typeof scope.get === 'function' ? scope.get('workspaceRegistry') : undefined
    const host = registry?.host
    if (host === undefined || typeof host.candidateMatches !== 'function') {
      console.warn('[workspace-enhance] workspaceRegistry.host 不可用，子目录归属未放宽')
      return
    }
    scope.effect(() => {
      const original = host.candidateMatches
      const patched = function patchedCandidateMatches(id, path) {
        if (original.call(this, id, path)) return true
        const cwd = host.sessionPaths?.get?.(id)
        if (typeof cwd !== 'string' || cwd === '') return false
        const base = String(path).replace(/[\\/]+$/, '').toLowerCase()
        const target = String(cwd).replace(/[\\/]+$/, '').toLowerCase()
        return target.startsWith(base + '\\')
      }
      host.candidateMatches = patched
      console.log('[workspace-enhance] 已放宽工作区归属：子目录也算父工作区')
      return () => {
        if (host.candidateMatches === patched) host.candidateMatches = original
      }
    }, 'workspace-enhance: candidate matches')
  })

  // ── 1) 每个会话一个文件夹 ────────────────────────────────
  ctx.inject(['workingDirectory'], (scope) => {
    const workingDirectory = typeof scope.get === 'function' ? scope.get('workingDirectory') : undefined
    if (workingDirectory === undefined) {
      console.warn('[workspace-enhance] workingDirectory 服务不可用，目录隔离未启动')
      return
    }

    /** 把会话登记进「小任务」工作区（幂等，已在里面则无操作）。 */
    async function attachToSmallTask(sessionId) {
      const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined
      if (registry === undefined) return
      const workspace = registry
        .list()
        .find((item) => normalizePath(item.path ?? '') === smallTaskNormalized)
      if (workspace === undefined || typeof workspace.mutate !== 'function') return
      await workspace.mutate((record) =>
        record.sessionIds.includes(sessionId)
          ? record
          : { ...record, sessionIds: [sessionId, ...record.sessionIds] },
      )
    }

    scope.effect(
      () =>
        scope.on('agent/created', async ({ agent }) => {
          try {
            const cwd = await workingDirectory.ensure(agent)
            // 只关心小任务工作区（根或它下面）
            const inSmallTask =
              normalizePath(cwd) === smallTaskNormalized ||
              normalizePath(cwd).startsWith(smallTaskNormalized + '\\')
            if (!inSmallTask) return

            // 还停在根目录 → 切到本会话的子文件夹
            if (normalizePath(cwd) === smallTaskNormalized) {
              const target = join(cwd, sessionFolderName(agent.id))
              await mkdir(target, { recursive: true })
              await workingDirectory.set(agent, target)
              console.log('[workspace-enhance] 会话目录已切换 →', target)
            }

            // 子代理会话继承的是子文件夹，不会走进上面的分支；
            // 这里统一补登记，避免它掉进「未分组」。
            await attachToSmallTask(agent.id)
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

    /**
     * 删除一个会话。
     * @returns 结果对象，含删掉的位置列表。
     */
    async function deleteSession(sessionId) {
      const registry = getRegistry()
      const agents = getAgents()
      // 运行中的会话拒绝删除：日志被持有，删了会让它崩在半路
      const agent = agents?.get?.(sessionId)
      if (agent !== undefined && agent !== null && agent.status === 'running') {
        return { ok: false, reason: 'running' }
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

      // 3) 判断是否属于「小任务」工作区。
      //    归档不动归属，所以这里仍查得到；也绝不再调 unarchiveSession
      //    （会撤销第 1 步）或 detachSession（摘掉归属后，一旦归档状态失效
      //    会话就会以「未分组」重新出现 —— 正是之前的症状）。
      let isSmallTask = false
      if (registry !== undefined) {
        for (const workspace of registry.list()) {
          if (!workspace.sessionIds.includes(sessionId)) continue
          if (normalizePath(workspace.path ?? '') === smallTaskNormalized) isSmallTask = true
          break
        }
      }

      // 4) 小任务额外删除会话文件夹
      if (isSmallTask) {
        try {
          const folder = await removeSessionFolder(sessionId, smallTaskRoot)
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

      return {
        ok: true,
        reason: 'deleted',
        scopedToFolder: isSmallTask,
        hidden,
        descendants: descendants.map((child) => child.id),
        removed,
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
          sendJson(res, 200, { ok: true, smallTaskRoot })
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
        disposeConfig?.()
      }
    }, 'workspace-enhance: delete route')
  })
}
