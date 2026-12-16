/**
 * 三头六臂 —— Host 半区自测。
 *
 * 用一个假的 Cordis 上下文把三块拼起来，验证合并后的核心约定：
 *   1. 会话级关掉的工具 / MCP / 技能只在那个会话装影子，全局不受影响；
 *   2. 全局重新打开一个工具，不会把会话级的影子一起拆掉；
 *   3. 会话策略落盘，会话之间互不影响；
 *   4. 旧的 context-guard 开关能搬过来。
 *
 * 全程把 HOME 指到临时目录，不碰真实的 ~/.dsh。
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'

const home = await mkdtemp(join(tmpdir(), 'six-arms-test-'))
process.env.USERPROFILE = home
process.env.HOME = home
delete process.env.DSH_HOME

/* ─────────────────────────── 假宿主 ─────────────────────────── */

const handlers = new Map()
const routes = new Map()
const scopedSkills = []
/** 全局「从会话拿掉」的名单（MCP 页签那份）。 */
const hiddenMcpTools = []
/** 配置里已停用的服务器名（停用后工具应立即从列表消失）。 */
const disabledServers = []

const globalToolDefs = new Map([
  ['alpha', { name: 'alpha', description: 'Alpha tool', output: { schema: { type: 'string', description: 'Echoed value' } } }],
  ['beta', { name: 'beta', description: 'Beta tool' }],
  ['mcp__demo__ping', { name: 'mcp__demo__ping', description: 'Ping on demo server' }],
  ['mcp__demo__bm_search', { name: 'mcp__demo__bm_search', description: 'Search notes' }],
])
const skillDefs = new Map([
  ['demo-skill', { name: 'demo-skill', description: 'Demo skill', content: '# demo', source: 'bundled' }],
])

const skillService = {
  async list() {
    return [...skillDefs.values()].map(({ name, description, source }) => ({ name, description, source }))
  },
  async get(name) {
    const found = skillDefs.get(name)
    if (found === undefined) throw new Error('not found')
    return found
  },
}

const agentCtx = {
  get: () => undefined,
  // 新版工具注册表用作用域级限制来表示「关掉」；这里记下当前挂的限制。
  restrictedFilters: new Set(),
  tools: {
    restrict(filter = {}) {
      const entry = { deny: new Set(Array.isArray(filter.deny) ? filter.deny : []) }
      agentCtx.restrictedFilters.add(entry)
      return () => {
        agentCtx.restrictedFilters.delete(entry)
      }
    },
  },
  skills: {
    register(definition) {
      scopedSkills.push(definition)
      return () => {
        const at = scopedSkills.findIndex((entry) => entry.name === definition.name)
        if (at !== -1) scopedSkills.splice(at, 1)
      }
    },
  },
}

const agent = { id: 's1', session: { id: 's1', header: { cwd: 'C:/demo-workspace' } }, ctx: agentCtx }

/**
 * 第二个会话：模拟「另一个预设」——它多挂了一个 delta 工具。
 * 用来验证会话面板只列本会话能看到的工具，而全局页仍按并集显示。
 */
const otherAgent = {
  id: 's2',
  session: { id: 's2', header: { cwd: 'C:/demo-workspace' } },
  ctx: {
    get: () => undefined,
    restrictedFilters: new Set(),
    tools: {
      restrict() {
        return () => {}
      },
    },
    skills: { register: () => () => {} },
  },
}

const scope = {
  get: (name) => services[name],
  effect: (fn) => fn(),
}

const services = {
  agents: {
    list: () => [agent, otherAgent],
    get: (id) => (id === 's1' ? agent : id === 's2' ? otherAgent : undefined),
  },
  workingDirectory: { defaultDirectory: () => undefined },
  skills: skillService,
  webServer: {
    register(entry) {
      routes.set(entry.path, entry.handler)
      return () => routes.delete(entry.path)
    },
  },
}

const ctx = {
  logger: { warn: () => {}, info: () => {} },
  get: (name) => services[name],
  effect: (fn) => {
    const disposer = fn()
    return typeof disposer === 'function' ? disposer : () => {}
  },
  inject: (_deps, callback) => callback(scope),
  on: (event, handler) => {
    if (!handlers.has(event)) handlers.set(event, [])
    handlers.get(event).push(handler)
    return () => {}
  },
  tools: {
    // 新版宿主接口是 getAll(scope)：传 agent 时返回「那个会话能看到的」。
    // 作用域限制（restrict 的 deny）会把继承来的工具挡掉——跟真宿主一样。
    getAll: (value) => {
      const base = [...globalToolDefs.values()]
      const list = value === otherAgent ? [...base, { name: 'delta', description: 'Delta tool' }] : base
      const filters = value?.ctx?.restrictedFilters
      if (filters === undefined || filters.size === 0) return list
      return list.filter((definition) => {
        for (const filter of filters) if (filter.deny.has(definition.name)) return false
        return true
      })
    },
    get: (name) => globalToolDefs.get(name),
  },
}

function emit(event, payload) {
  for (const handler of handlers.get(event) ?? []) handler(payload)
}

async function call(route, { method = 'GET', query = {}, body } = {}) {
  const handler = routes.get(route)
  assert.equal(typeof handler, 'function', `route ${route} is not registered`)
  const search = new URLSearchParams(query).toString()
  const req = {
    method,
    url: search === '' ? route : `${route}?${search}`,
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body), 'utf8')
    },
  }
  let settle
  const done = new Promise((resolve) => {
    settle = resolve
  })
  const res = {
    status: 0,
    writeHead(status) {
      this.status = status
    },
    end(text) {
      this.text = text
      settle()
    },
  }
  handler(req, res)
  await done
  return { status: res.status, body: JSON.parse(res.text) }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
/** 某个会话当前被作用域限制挡掉的工具名（模型上下文里看不到的那些）。 */
const gatedFor = (agentObj) => {
  const names = new Set()
  for (const filter of agentObj?.ctx?.restrictedFilters ?? []) {
    for (const name of filter.deny) names.add(name)
  }
  return names
}

/* ─────────────────────────── 装配 ─────────────────────────── */

// 旧插件的数据：一个会话级开关，确认能搬过来。
await mkdir(join(home, '.dsh', 'context-guard'), { recursive: true })
await writeFile(join(home, '.dsh', 'context-guard', 'state.json'), JSON.stringify({
  version: 1,
  sessions: { s1: { offTools: ['alpha'], offMcp: [], offSkills: [] } },
}), 'utf8')

// 面板只认私有集目录：放一个真实技能进去，目录扫描才看得到。
await mkdir(join(home, '.dsh', 'skills', 'demo-skill'), { recursive: true })
await writeFile(
  join(home, '.dsh', 'skills', 'demo-skill', 'SKILL.md'),
  '---\nname: demo-skill\ndescription: Demo skill\n---\n# demo\n',
  'utf8',
)

// 历史用量：一条多帧 zstd 的会话日志，里面两次工具调用。
const sessionLog = join(home, '.dsh', 'sessions', 'ws-demo', 'session-fake', 'session.v4.jsonl.zstd')
await mkdir(dirname(sessionLog), { recursive: true })
const logFrames = [
  `${JSON.stringify({ type: 'session', version: 4, id: 'session-fake', cwd: 'C:/demo-workspace' })}\n`,
  `${JSON.stringify({ type: 'tool/call', seq: 1, data: { name: 'alpha' } })}\n${JSON.stringify({ type: 'tool/call', seq: 2, data: { name: 'beta' } })}\n`,
].map((text) => zstdCompressSync(Buffer.from(text, 'utf8')))
await writeFile(sessionLog, Buffer.concat(logFrames))

const { createSessionPolicy } = await import('./lib/session.js')
const { applyTools } = await import('./lib/tools.js')
const { applySkills } = await import('./lib/skills.js')

const session = createSessionPolicy(ctx)
await session.ready

const tools = await applyTools(ctx, {
  hiddenToolNames: () => hiddenMcpTools,
  disabledServerNames: () => disabledServers,
  serverTitles: () => new Map(),
  sessionOffTools: (value) => session.offToolNames(value),
  sessionOffMcp: (value) => session.offMcpServers(value),
  sessionOnTools: (value) => session.onToolNames(value),
  sessionOnMcp: (value) => session.onMcpServers(value),
})
await tools.historyScan
const skills = applySkills(ctx, {
  sessionOffSkills: (value) => session.offSkillNames(value),
  sessionOnSkills: (value) => session.onSkillNames(value),
  allSessionOffSkills: () => session.allOffSkillNames(),
})

/** 会话面板拿到的服务器卡片：跟 MCP 页同一份，含没工具、未连接的那台。 */
const serverCardViews = async () => [
  {
    id: 'demo-entry',
    name: 'demo',
    toolCount: 2,
    status: 'connected',
    transport: 'stdio',
    url: null,
    command: 'demo-cmd',
    args: ['--demo'],
    disabled: disabledServers.includes('demo'),
    hidden: hiddenMcpTools.length > 0,
  },
  {
    id: 'idle-entry',
    name: 'idle',
    toolCount: 0,
    status: 'offline',
    transport: 'streamable-http',
    url: 'http://127.0.0.1:9999/mcp',
    command: null,
    args: [],
    disabled: false,
    hidden: false,
  },
]
session.attach({
  tools,
  skills,
  hiddenToolNames: () => hiddenMcpTools,
  serverCards: serverCardViews,
  resync: async () => {
    await tools.resyncGates()
    skills.resync()
  },
})
await tick()

emit('agent/created', { agent })
await tick()

/* ─────────────────────────── 1. 旧数据搬迁 ─────────────────────────── */

const first = await call('/six-arms/session/state', { query: { session: 's1' } })
assert.equal(first.status, 200)
assert.equal(first.body.ok, true)
assert.equal(first.body.live, true)
assert.deepEqual(first.body.policy.offTools, ['alpha'], '旧插件的会话开关要搬过来')
assert.equal(first.body.catalog.tools.length, 4)
assert.equal(first.body.catalog.mcp.length, 2, '会话面板按服务器卡片列，没工具的那台也要在')
const idleServer = first.body.catalog.mcp.find((entry) => entry.server === 'idle')
assert.ok(idleServer !== undefined, '未连接的服务器不能被漏掉')
assert.equal(idleServer.status, 'offline', '未连接状态要带给会话面板')
assert.equal(idleServer.count, 0, '没工具的服务器工具数为 0')
assert.equal(idleServer.url, 'http://127.0.0.1:9999/mcp', '地址也带给会话面板')

// 三分类：MCP 按前缀，官方按名单，其余算插件。
const alphaCategory = first.body.catalog.tools.find((tool) => tool.name === 'alpha')
assert.equal(alphaCategory.category, 'plugin', '非官方、非 MCP 的工具归插件类')
const pingCategory = first.body.catalog.tools.find((tool) => tool.name === 'mcp__demo__ping')
assert.equal(pingCategory.category, 'mcp', 'mcp__ 前缀归 MCP 类')
const officeCategory = first.body.catalog.tools.find((tool) => tool.name === 'office_render')
if (officeCategory !== undefined) assert.equal(officeCategory.category, 'official', 'Office 工具属于官方内置')

/* ───────────── 1.5 会话面板只列本会话可见的工具，全局页才用并集 ───────────── */

assert.ok(
  !first.body.catalog.tools.some((tool) => tool.name === 'delta'),
  '别的预设才有的工具不能出现在本会话面板里',
)
const globalCatalog = await call('/six-arms/tools')
assert.ok(
  globalCatalog.body.tools.some((tool) => tool.name === 'delta'),
  '全局页按所有会话的并集显示',
)
const otherSession = await call('/six-arms/session/state', { query: { session: 's2' } })
assert.ok(
  otherSession.body.catalog.tools.some((tool) => tool.name === 'delta'),
  's2 自己的面板能看到它',
)

/* ─────────────────────────── 3. 会话级工具影子 ─────────────────────────── */

await call('/six-arms/session/policy', {
  method: 'POST',
  body: { session: 's1', patch: { offTools: ['alpha'] } },
})
await tick()
const alphaGated = gatedFor(agent)
assert.ok(alphaGated.has('alpha'), '会话关掉的工具要挂限制（模型看不到）')

// 用户消息里点名 → 租约放行
emit('agent/inbox/claimed', { agent, message: { source: { kind: 'user' }, content: [{ type: 'text', text: '请用 alpha 跑一下' }] } })
assert.equal(gatedFor(agent).has('alpha'), false, '点名后这一轮不挡它')
emit('agent/turn-stopping', { agent })
await tick()
assert.equal(gatedFor(agent).has('alpha'), true, '这一轮结束限制恢复')

/* ─────────────────────────── 4. 会话关掉整台 MCP ─────────────────────────── */

await call('/six-arms/session/policy', {
  method: 'POST',
  body: { session: 's1', patch: { offMcp: ['demo'] } },
})
await tick()
assert.ok(gatedFor(agent).has('mcp__demo__ping'), '关掉服务器要把它的工具一起挡住')

// 服务器被关掉后，它下面的工具在面板里应该显示为「服务器已关」，不能再单点。
const serverOff = await call('/six-arms/session/state', { query: { session: 's1' } })
const pingView = serverOff.body.catalog.tools.find((tool) => tool.name === 'mcp__demo__ping')
assert.ok(pingView !== undefined, 'MCP 工具还在目录里')
assert.equal(pingView.serverHidden, true, '服务器关掉要能标出来')
assert.equal(pingView.enabled, false, '服务器关掉后工具默认不可见')

/* ─────────────────────────── 4.5 全局拿掉的服务器，会话面板要标成「全局已关」 ─────────────────────────── */

// 先把会话自己的服务器关闭清掉，只看全局那一层。
await call('/six-arms/session/policy', { method: 'POST', body: { session: 's1', patch: { offMcp: [] } } })
hiddenMcpTools.push('mcp__demo__ping', 'mcp__demo__bm_search')
const hiddenView = await call('/six-arms/session/state', { query: { session: 's1' } })
const demoServer = hiddenView.body.catalog.mcp.find((entry) => entry.server === 'demo')
assert.equal(demoServer.globalHidden, true, '全局拿掉的服务器要标成全局已关')
assert.equal(demoServer.enabled, false, '全局拿掉的服务器默认不可见')

// 全局工具页也要跟着显示成关闭，而不是开着。
const globalTools = await call('/six-arms/tools')
const hiddenPing = globalTools.body.tools.find((tool) => tool.name === 'mcp__demo__ping')
assert.equal(hiddenPing.enabled, false, '服务器被拿掉后，工具要显示为关闭')
assert.equal(hiddenPing.hiddenByServer, true, '要能标出是服务器级关闭')
hiddenMcpTools.length = 0

// 服务器被「停用」（配置级）时，工具应立即从列表消失，不等重启。
disabledServers.push('demo')
const afterDisable = await call('/six-arms/tools')
assert.equal(
  afterDisable.body.tools.some((tool) => tool.name === 'mcp__demo__ping'),
  false,
  '停用的服务器，其工具要从列表消失',
)
// 会话面板也要跟着标成「已停用」，开关直接禁用。
const afterDisableView = await call('/six-arms/session/state', { query: { session: 's1' } })
const disabledDemo = afterDisableView.body.catalog.mcp.find((entry) => entry.server === 'demo')
assert.equal(disabledDemo.disabled, true, '停用的服务器在会话面板里要标出来')
assert.equal(disabledDemo.enabled, false, '停用的服务器在会话面板里不可开')
disabledServers.length = 0

/* ─────────────────────────── 5. 全局重开不拆会话影子 ─────────────────────────── */

await call('/six-arms/tools/toggle', { method: 'POST', body: { kind: 'tool', name: 'beta', enabled: false } })
await tick()
assert.ok(gatedFor(agent).has('beta'), '全局关掉的工具要挡住')
await call('/six-arms/tools/toggle', { method: 'POST', body: { kind: 'tool', name: 'beta', enabled: true } })
await tick()
assert.equal(gatedFor(agent).has('beta'), false, '全局重开要解除限制')
assert.ok(gatedFor(agent).has('alpha'), '全局重开不能误伤会话级限制')

/* ─────────────────────────── 5.5 全局关掉的工具，会话可以单独打开 ─────────────────────────── */

await call('/six-arms/tools/toggle', { method: 'POST', body: { kind: 'tool', name: 'beta', enabled: false } })
await tick()
assert.ok(gatedFor(agent).has('beta'), '全局关掉要先挡住')

const forcedWrite = await call('/six-arms/session/policy', {
  method: 'POST',
  body: { session: 's1', patch: { onTools: ['beta'] } },
})
await tick()
assert.equal(gatedFor(agent).has('beta'), false, '会话强开要把这条限制摘掉')
const betaView = forcedWrite.body.catalog.tools.find((tool) => tool.name === 'beta')
assert.equal(betaView.globalHidden, true, '要能标出它是全局关的')
assert.equal(betaView.forced, true, '要能标出是仅本会话打开')
assert.equal(betaView.enabled, true, '这个会话里它是可见的')

// 复位，别影响后面的用例
await call('/six-arms/session/policy', { method: 'POST', body: { session: 's1', patch: { onTools: [] } } })
await call('/six-arms/tools/toggle', { method: 'POST', body: { kind: 'tool', name: 'beta', enabled: true } })
await tick()
assert.equal(gatedFor(agent).has('beta'), false, '复位后也不再挡 beta')

/* ─────────────────────────── 6. 会话级技能影子 ─────────────────────────── */

await call('/six-arms/session/policy', {
  method: 'POST',
  body: { session: 's1', patch: { offSkills: ['demo-skill'] } },
})
await tick()
const skillShadow = scopedSkills.find((entry) => entry.name === 'demo-skill')
assert.ok(skillShadow !== undefined, '会话关掉的技能要装同名影子')
assert.equal(skillShadow.invocation.modelInvocable, false, '模型目录里看不到')
assert.equal(skillShadow.invocation.userInvocable, true, '手动 /名字 仍能调')

/* ─────────────────────────── 6.5 全局关掉的技能，会话可以单独打开 ─────────────────────────── */

// 先把会话自己的 off 清掉，这样只剩下全局那一层。
await call('/six-arms/session/policy', {
  method: 'POST',
  body: { session: 's1', patch: { offSkills: [] } },
})
await tick()
assert.ok(!scopedSkills.some((entry) => entry.name === 'demo-skill'), '会话关掉清空后影子应消失')

await call('/six-arms/skills/toggle', { method: 'POST', body: { name: 'demo-skill', enabled: false } })
await tick()
assert.ok(scopedSkills.some((entry) => entry.name === 'demo-skill'), '全局关掉要先装影子')

await call('/six-arms/session/policy', {
  method: 'POST',
  body: { session: 's1', patch: { onSkills: ['demo-skill'] } },
})
await tick()
assert.ok(!scopedSkills.some((entry) => entry.name === 'demo-skill'), '会话强开要把技能影子摘掉')

// 复位
await call('/six-arms/session/policy', { method: 'POST', body: { session: 's1', patch: { onSkills: [] } } })
await call('/six-arms/skills/toggle', { method: 'POST', body: { name: 'demo-skill', enabled: true } })
await tick()

/* ─────────────────────────── 8. 会话之间互不影响 ─────────────────────────── */

const other = await call('/six-arms/session/state', { query: { session: 's2' } })
assert.equal(other.body.policy.offTools.length, 0)

/* ─────────────────────────── 8.5 自定义分类 ─────────────────────────── */

const created = await call('/six-arms/tools/categories', { method: 'POST', body: { action: 'create', name: '开发' } })
assert.equal(created.body.ok, true, '要能新建分类')
const dev = created.body.groups.find((group) => group.name === '开发')
assert.ok(dev !== undefined, '新分类要出现在列表里')
const childCreated = await call('/six-arms/tools/categories', {
  method: 'POST',
  body: { action: 'create', name: '文件', parent: dev.id },
})
assert.ok(childCreated.body.groups.some((group) => group.name === '文件' && group.parent === dev.id), '支持一层子分类')
const duplicate = await call('/six-arms/tools/categories', { method: 'POST', body: { action: 'create', name: '开发' } })
assert.equal(duplicate.status, 400, '重名分类要被拦住')
const assigned = await call('/six-arms/tools/categories', {
  method: 'POST',
  body: { action: 'assign', names: ['alpha'], group: dev.id },
})
assert.equal(assigned.body.assign.alpha, dev.id, '批量归位要能改到自定义分类')
const groupedCatalog = await call('/six-arms/tools')
assert.equal(groupedCatalog.body.tools.find((tool) => tool.name === 'alpha').group, dev.id)
const sessionCategories = await call('/six-arms/session/state', { query: { session: 's1' } })
assert.ok(
  sessionCategories.body.catalog.categories.groups.some((group) => group.id === dev.id),
  '会话面板要拿到同一份分类表',
)
const removedCategory = await call('/six-arms/tools/categories', { method: 'POST', body: { action: 'delete', id: dev.id } })
assert.equal(removedCategory.body.assign.alpha, 'unclassified', '删掉分类，里面的工具落到未分类')
assert.equal(
  removedCategory.body.groups.some((group) => group.id === dev.id || group.parent === dev.id),
  false,
  '子分类要跟着父分类一起删掉',
)
const afterDeleteCatalog = await call('/six-arms/tools')
assert.equal(afterDeleteCatalog.body.tools.find((tool) => tool.name === 'alpha').group, 'unclassified')

/* ─────────────────────────── 8.6 详细说明与自己的备注 ─────────────────────────── */

const mcpTool = afterDeleteCatalog.body.tools.find((tool) => tool.name === 'mcp__demo__bm_search')
assert.ok(mcpTool.detail.includes('笔记库'), 'MCP 工具按裸名查到中文说明')
assert.equal(mcpTool.label, '在笔记库里搜索', '一句话用途同样按裸名查')

await call('/six-arms/tools/note', { method: 'POST', body: { name: 'alpha', text: '我自己的说明' } })
const noted = await call('/six-arms/tools')
const notedAlpha = noted.body.tools.find((tool) => tool.name === 'alpha')
assert.equal(notedAlpha.detail, '我自己的说明', '自己的备注优先于词典')
assert.equal(notedAlpha.note, true, '要能标出这是我的备注')
await call('/six-arms/tools/note', { method: 'POST', body: { name: 'alpha', text: '' } })
const resetNote = await call('/six-arms/tools')
assert.equal(resetNote.body.tools.find((tool) => tool.name === 'alpha').detail, 'Alpha tool', '清空备注回退到原描述')

/* ─────────────────────────── 9. 调用用量与口径 ─────────────────────────── */

emit('tools/result', { name: 'alpha', agent, callId: 'c1' })
emit('tools/result', { name: 'alpha', agent, callId: 'c2' })
emit('tools/result', { name: 'alpha', agent: otherAgent, callId: 'c3' })
// 嵌套分派的子调用不算一次独立调用。
emit('tools/result', { name: 'alpha', agent, callId: 'c4', parent: 'root-token' })

const globalUsage = await call('/six-arms/tools')
const alphaGlobal = globalUsage.body.tools.find((tool) => tool.name === 'alpha')
assert.equal(alphaGlobal.usage.all, 4, '历史调用要并进总数（3 次实时 + 1 次历史）')
assert.equal(globalUsage.body.tools.find((tool) => tool.name === 'beta').usage.all, 1, '历史里 beta 调过一次')
assert.equal(alphaGlobal.usage.session, undefined, '全局视图不带会话口径')
assert.equal(alphaGlobal.returns, 'Echoed value', '返回说明来自输出 schema')

const sessionUsage = await call('/six-arms/session/state', { query: { session: 's1' } })
const alphaSession = sessionUsage.body.catalog.tools.find((tool) => tool.name === 'alpha')
assert.equal(alphaSession.usage.all, 4, '会话视图的总数同样含历史')
assert.equal(alphaSession.usage.session, 2, '本会话口径只算这个会话')
assert.equal(alphaSession.usage.workspace, 3, '本工作区口径按 cwd 汇总')

// 缓存落盘：用例结束后手动刷一次，确认重启能恢复。
tools.stats.flush()
const statsPath = join(home, '.dsh', 'tool-manager', 'tool-stats.json')
assert.ok(existsSync(statsPath), '用量要落盘')
const statsJson = JSON.parse(await readFile(statsPath, 'utf8'))
assert.equal(statsJson.tools.alpha.all, 3, '缓存文件里要有总数')
assert.equal(statsJson.tools.alpha.sessions.s1, 2, '缓存文件里要有会话明细')
assert.ok(
  Object.keys(statsJson.history?.files ?? {}).some((path) => path.endsWith('session.v4.jsonl.zstd')),
  '历史扫描结果要落盘',
)

/* ─────────────────────────── 收尾 ─────────────────────────── */

assert.ok(existsSync(join(home, '.dsh', 'three-head-six-arms', 'sessions.json')), '会话策略要落盘')
await rm(home, { recursive: true, force: true })
console.log('三头六臂 host 自测通过')
