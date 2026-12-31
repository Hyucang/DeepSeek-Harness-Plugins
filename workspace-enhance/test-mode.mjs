import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from './index.js'

const exists = async (path) => {
  try { await stat(path); return true } catch { return false }
}

const root = await mkdtemp(join(tmpdir(), 'workspace-enhance-mode-test-'))
const dshHome = join(root, 'dsh-home')
const smallTaskRoot = join(root, '小任务')
const otherRoot = join(root, '其他工作区')
await mkdir(smallTaskRoot, { recursive: true })
await mkdir(otherRoot, { recursive: true })
process.env.DSH_HOME = dshHome

function createHarness() {
  const workspaces = [
    {
      id: 'w-small',
      defaultEnvironmentId: 'env-small',
      sessionIds: [],
      async attachSession(sessionId) { this.sessionIds = [sessionId, ...this.sessionIds] },
    },
    {
      id: 'w-other',
      defaultEnvironmentId: 'env-other',
      sessionIds: [],
      async attachSession(sessionId) { this.sessionIds = [sessionId, ...this.sessionIds] },
    },
  ]
  const directories = { 'env-small': smallTaskRoot, 'env-other': otherRoot }
  const registry = {
    environments: { mainDirectory: (id) => directories[id] },
    list: () => workspaces,
    get: (id) => workspaces.find((workspace) => workspace.id === id),
    resolveBySession: (sessionId) => workspaces.find((workspace) => workspace.sessionIds.includes(sessionId)),
    async deleteSession(sessionId) {
      for (const workspace of workspaces) {
        workspace.sessionIds = workspace.sessionIds.filter((id) => id !== sessionId)
      }
      return [sessionId]
    },
  }
  const routes = new Map()
  const createdHandlers = []
  const webServer = {
    register(route) {
      routes.set(route.path, route.handler)
      return () => routes.delete(route.path)
    },
  }
  const workingDirectory = {
    async ensure(agent) { return agent.cwd },
    async set(agent, target) { agent.cwd = target; return target },
  }
  const ctx = {
    get: (name) => (name === 'workspaceRegistry' ? registry : name === 'agents' ? undefined : undefined),
    inject(deps, callback) {
      const services = {
        workingDirectory: () => workingDirectory,
        webServer: () => webServer,
      }
      const picked = {}
      for (const dep of deps) {
        const value = services[dep]?.()
        if (value === undefined) return
        picked[dep] = value
      }
      const scope = {
        get: (name) => picked[name],
        effect: (fn) => {
          const dispose = fn()
          return dispose
        },
        on: (event, handler) => {
          if (event === 'agent/created') createdHandlers.push(handler)
          return () => {}
        },
      }
      callback(scope)
    },
    emit: () => {},
  }
  async function invoke(path, query = '') {
    const handler = routes.get(path)
    assert.equal(typeof handler, 'function', `路由未注册：${path}`)
    let status = 0
    let text = ''
    const req = { url: `${path}${query}`, headers: { host: '127.0.0.1:52863', 'x-dsh-client': '1' } }
    const res = {
      writeHead(code) { status = code },
      end(body) { text = body },
    }
    await handler(req, res)
    return { status, body: JSON.parse(text) }
  }
  async function created(sessionId, cwd) {
    const agent = { id: sessionId, cwd }
    for (const handler of createdHandlers) await handler({ agent })
    return agent
  }
  return { ctx, routes, registry, workspaces, invoke, created }
}

try {
  // 1) 首次启动：小任务默认单独文件夹，其他工作区默认共享
  let h = createHarness()
  apply(h.ctx, { smallTaskRoot })

  let config = await h.invoke('/workspace-enhance/config')
  assert.equal(config.status, 200)
  assert.deepEqual(config.body.isolatedWorkspaceIds, [])
  assert.deepEqual(config.body.sharedWorkspaceIds, [])

  const smallAgent = await h.created('session-aaaa-1111', smallTaskRoot)
  assert.match(smallAgent.cwd, /[\\/]小任务[\\/]\d{4}-\d{2}-\d{2}-aaaa$/, '小任务新会话应进入独立文件夹')
  assert.equal(await exists(smallAgent.cwd), true)

  const sharedAgent = await h.created('session-bbbb-2222', otherRoot)
  assert.equal(sharedAgent.cwd, otherRoot, '共享文件夹工作区的会话应留在根目录')

  // 2) 右键把其他工作区切成单独文件夹
  const switched = await h.invoke(
    '/workspace-enhance/workspace-mode',
    '?workspace=w-other&mode=isolated',
  )
  assert.equal(switched.status, 200)
  assert.deepEqual(switched.body.isolatedWorkspaceIds, ['w-other'])
  config = await h.invoke('/workspace-enhance/config')
  assert.deepEqual(config.body.isolatedWorkspaceIds, ['w-other'])

  const isolatedAgent = await h.created('session-cccc-3333', otherRoot)
  assert.match(isolatedAgent.cwd, /其他工作区[\\/]\d{4}-\d{2}-\d{2}-cccc$/, '单独文件夹工作区新会话应进入独立文件夹')
  assert.equal(await exists(isolatedAgent.cwd), true)
  assert.equal(h.workspaces[1].sessionIds.includes('session-cccc-3333'), true, '会话应登记进所属工作区')

  // 3) 改回共享文件夹：只影响以后新建的会话
  const back = await h.invoke('/workspace-enhance/workspace-mode', '?workspace=w-other&mode=shared')
  assert.equal(back.status, 200)
  assert.deepEqual(back.body.sharedWorkspaceIds, ['w-other'])
  const sharedAgain = await h.created('session-dddd-4444', otherRoot)
  assert.equal(sharedAgain.cwd, otherRoot, '改回共享后新会话应留在根目录')
  assert.equal(await exists(isolatedAgent.cwd), true, '已有会话的文件夹不能被动到')

  // 4) 重启后设置还在；非法参数被拒绝
  h = createHarness()
  apply(h.ctx, { smallTaskRoot })
  config = await h.invoke('/workspace-enhance/config')
  assert.ok(config.body.sharedWorkspaceIds.includes('w-other'), '共享模式设置应持久化')
  const rejected = await h.invoke('/workspace-enhance/workspace-mode', '?workspace=w-missing&mode=isolated')
  assert.equal(rejected.status, 404)
  const bad = await h.invoke('/workspace-enhance/workspace-mode', '?workspace=w-other&mode=whatever')
  assert.equal(bad.status, 400)
  console.log('workspace-enhance mode tests passed')
} finally {
  await rm(root, { recursive: true, force: true })
}
