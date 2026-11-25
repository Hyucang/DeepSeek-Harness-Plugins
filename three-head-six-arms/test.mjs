/**
 * 三头六臂 —— Host 半区自测。
 *
 * 用一个假的 Cordis 上下文把三块拼起来，验证合并后的核心约定：
 *   1. 会话级关掉的工具 / MCP / 技能只在那个会话装影子，全局不受影响；
 *   2. 全局重新打开一个工具，不会把会话级的影子一起拆掉；
 *   3. 阈值按绝对 token 记，到量才压缩，并把上限夹在窗口的 78%；
 *   4. 旧的 context-guard 开关能搬过来，比例阈值在量到窗口后换算成 K。
 *
 * 全程把 HOME 指到临时目录，不碰真实的 ~/.dsh。
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'six-arms-test-'))
process.env.USERPROFILE = home
process.env.HOME = home
delete process.env.DSH_HOME

const WINDOW = 128 * 1024

/* ─────────────────────────── 假宿主 ─────────────────────────── */

const handlers = new Map()
const routes = new Map()
const scopedTools = []
const scopedSkills = []
const compactCalls = []
let pressureTokens = 0
/** 全局「从会话拿掉」的名单（MCP 页签那份）。 */
const hiddenMcpTools = []
/** 配置里已停用的服务器名（停用后工具应立即从列表消失）。 */
const disabledServers = []

const globalToolDefs = new Map([
  ['alpha', { name: 'alpha', description: 'Alpha tool' }],
  ['beta', { name: 'beta', description: 'Beta tool' }],
  ['mcp__demo__ping', { name: 'mcp__demo__ping', description: 'Ping on demo server' }],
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
  tools: {
    register(definition, options = {}) {
      scopedTools.push({ name: definition.name, when: options.when })
      return () => {
        const at = scopedTools.findIndex((entry) => entry.name === definition.name)
        if (at !== -1) scopedTools.splice(at, 1)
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

const agent = { id: 's1', session: { id: 's1' }, ctx: agentCtx }

/**
 * 第二个会话：模拟「另一个预设」——它多挂了一个 delta 工具。
 * 用来验证会话面板只列本会话能看到的工具，而全局页仍按并集显示。
 */
const otherScopedTools = []
const otherAgent = {
  id: 's2',
  session: { id: 's2' },
  ctx: {
    get: () => undefined,
    tools: {
      register(definition) {
        otherScopedTools.push(definition.name)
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
  tokenMeter: {
    contextPressure: () => ({ pressureTokens, contextWindow: WINDOW }),
  },
  compaction: {
    async compactNow() {
      compactCalls.push(pressureTokens)
    },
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
    // 传 agent 时返回「那个会话能看到的」：s2 多一个 delta，模拟另一个预设。
    definitions: (value) => {
      const base = [...globalToolDefs.values()]
      return value === otherAgent ? [...base, { name: 'delta', description: 'Delta tool' }] : base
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
/** 压缩路径里有一次写盘，等够一次真实 I/O 再断言。 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 60))
const shadowOf = (name) => scopedTools.find((entry) => entry.name === name)

/* ─────────────────────────── 装配 ─────────────────────────── */

// 旧插件的数据：开关 + 一个 60% 的比例阈值。
await mkdir(join(home, '.dsh', 'context-guard'), { recursive: true })
await writeFile(join(home, '.dsh', 'context-guard', 'state.json'), JSON.stringify({
  version: 1,
  sessions: { s1: { threshold: 0.6, offTools: [], offMcp: [], offSkills: [] } },
}), 'utf8')

// 面板只认私有集目录：放一个真实技能进去，目录扫描才看得到。
await mkdir(join(home, '.dsh', 'skills', 'demo-skill'), { recursive: true })
await writeFile(
  join(home, '.dsh', 'skills', 'demo-skill', 'SKILL.md'),
  '---\nname: demo-skill\ndescription: Demo skill\n---\n# demo\n',
  'utf8',
)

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
const skills = applySkills(ctx, {
  sessionOffSkills: (value) => session.offSkillNames(value),
  sessionOnSkills: (value) => session.onSkillNames(value),
  allSessionOffSkills: () => session.allOffSkillNames(),
})
session.attach({
  tools,
  skills,
  hiddenToolNames: () => hiddenMcpTools,
  resync: async () => {
    await tools.resyncGates()
    skills.resync()
  },
})
await tick()

emit('agent/created', { agent })
await tick()

/* ─────────────────────────── 0. 没打开过面板，旧阈值也要生效 ─────────────────────────── */

pressureTokens = Math.round(0.6 * WINDOW) + 1024
emit('agent/status', { agent, status: 'idle' })
await settle()
assert.deepEqual(compactCalls, [pressureTokens], '旧比例阈值在压缩路径上也要先换算再生效')
compactCalls.length = 0
pressureTokens = 0

/* ─────────────────────────── 1. 旧数据搬迁 ─────────────────────────── */

const first = await call('/six-arms/session/state', { query: { session: 's1' } })
assert.equal(first.status, 200)
assert.equal(first.body.ok, true)
assert.equal(first.body.live, true)
assert.equal(first.body.bounds.windowK, 128, '窗口按 token/1024 显示')
assert.equal(first.body.bounds.maxK, Math.floor(128 * 0.8), '上限与内置一致（窗口 80%）')
assert.equal(first.body.policy.thresholdTokens, Math.round(0.6 * WINDOW), '旧比例阈值换算成绝对量')
assert.equal(first.body.catalog.tools.length, 3)
assert.equal(first.body.catalog.mcp.length, 1, 'MCP 工具按服务器归组')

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

/* ─────────────────────────── 2. 阈值写入与夹取 ─────────────────────────── */

const written = await call('/six-arms/session/policy', {
  method: 'POST',
  body: { session: 's1', patch: { thresholdTokens: 40 * 1024 } },
})
assert.equal(written.status, 200)
assert.equal(written.body.policy.thresholdTokens, 40 * 1024)

const clamped = await call('/six-arms/session/policy', {
  method: 'POST',
  body: { session: 's1', patch: { thresholdTokens: 999 * 1024 } },
})
assert.equal(clamped.body.policy.thresholdTokens, Math.floor(128 * 0.8) * 1024, '超过上限要夹回来')

// 只改阈值时，宿主不该把整个目录再算一遍（拖滑杆卡顿的根源）。
const light = await call('/six-arms/session/policy', {
  method: 'POST',
  body: { session: 's1', patch: { thresholdTokens: 30 * 1024 } },
})
assert.equal(light.body.catalog, undefined, '只改阈值不回目录')
assert.equal(light.body.policy.thresholdTokens, 30 * 1024)
assert.equal(typeof light.body.bounds.maxK, 'number', '轻量响应也要带窗口信息')

/* ─────────────────────────── 3. 会话级工具影子 ─────────────────────────── */

await call('/six-arms/session/policy', {
  method: 'POST',
  body: { session: 's1', patch: { offTools: ['alpha'] } },
})
await tick()
const alpha = shadowOf('alpha')
assert.ok(alpha !== undefined, '会话关掉的工具要装影子')
assert.equal(alpha.when(), false, '没点名时影子不生效')

// 用户消息里点名 → 租约放行
emit('agent/inbox/claimed', { agent, message: { source: { kind: 'user' }, content: [{ type: 'text', text: '请用 alpha 跑一下' }] } })
assert.equal(shadowOf('alpha').when(), true, '点名后这一轮可以调用')
emit('agent/turn-stopping', { agent })
await tick()
assert.equal(shadowOf('alpha').when(), false, '这一轮结束租约作废')

/* ─────────────────────────── 4. 会话关掉整台 MCP ─────────────────────────── */

await call('/six-arms/session/policy', {
  method: 'POST',
  body: { session: 's1', patch: { offMcp: ['demo'] } },
})
await tick()
assert.ok(shadowOf('mcp__demo__ping') !== undefined, '关掉服务器要把它的工具一起装影子')

// 服务器被关掉后，它下面的工具在面板里应该显示为「服务器已关」，不能再单点。
const serverOff = await call('/six-arms/session/state', { query: { session: 's1' } })
const pingView = serverOff.body.catalog.tools.find((tool) => tool.name === 'mcp__demo__ping')
assert.ok(pingView !== undefined, 'MCP 工具还在目录里')
assert.equal(pingView.serverHidden, true, '服务器关掉要能标出来')
assert.equal(pingView.enabled, false, '服务器关掉后工具默认不可见')

/* ─────────────────────────── 4.5 全局拿掉的服务器，会话面板要标成「全局已关」 ─────────────────────────── */

// 先把会话自己的服务器关闭清掉，只看全局那一层。
await call('/six-arms/session/policy', { method: 'POST', body: { session: 's1', patch: { offMcp: [] } } })
hiddenMcpTools.push('mcp__demo__ping')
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
disabledServers.length = 0

/* ─────────────────────────── 5. 全局重开不拆会话影子 ─────────────────────────── */

await call('/six-arms/tools/toggle', { method: 'POST', body: { kind: 'tool', name: 'beta', enabled: false } })
await tick()
assert.ok(shadowOf('beta') !== undefined, '全局关掉的工具要装影子')
await call('/six-arms/tools/toggle', { method: 'POST', body: { kind: 'tool', name: 'beta', enabled: true } })
await tick()
assert.equal(shadowOf('beta'), undefined, '全局重开要拆掉全局影子')
assert.ok(shadowOf('alpha') !== undefined, '全局重开不能误伤会话级影子')

/* ─────────────────────────── 5.5 全局关掉的工具，会话可以单独打开 ─────────────────────────── */

await call('/six-arms/tools/toggle', { method: 'POST', body: { kind: 'tool', name: 'beta', enabled: false } })
await tick()
assert.ok(shadowOf('beta') !== undefined, '全局关掉要先装影子')

const forcedWrite = await call('/six-arms/session/policy', {
  method: 'POST',
  body: { session: 's1', patch: { onTools: ['beta'] } },
})
await tick()
assert.equal(shadowOf('beta'), undefined, '会话强开要把这条全局影子摘掉')
const betaView = forcedWrite.body.catalog.tools.find((tool) => tool.name === 'beta')
assert.equal(betaView.globalHidden, true, '要能标出它是全局关的')
assert.equal(betaView.forced, true, '要能标出是仅本会话打开')
assert.equal(betaView.enabled, true, '这个会话里它是可见的')

// 复位，别影响后面的用例
await call('/six-arms/session/policy', { method: 'POST', body: { session: 's1', patch: { onTools: [] } } })
await call('/six-arms/tools/toggle', { method: 'POST', body: { kind: 'tool', name: 'beta', enabled: true } })
await tick()
assert.ok(shadowOf('beta') === undefined, '复位后全局影子也撤了')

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

/* ─────────────────────────── 7. 到阈值才压缩 ─────────────────────────── */

// 前面测夹取时把阈值抬到了上限，这里按 40K 重新设一次。
await call('/six-arms/session/policy', {
  method: 'POST',
  body: { session: 's1', patch: { thresholdTokens: 40 * 1024 } },
})
await tick()

pressureTokens = 10 * 1024
emit('agent/status', { agent, status: 'idle' })
await settle()
assert.equal(compactCalls.length, 0, '没到阈值不压缩')

pressureTokens = 40 * 1024
emit('agent/status', { agent, status: 'idle' })
await settle()
assert.deepEqual(compactCalls, [40 * 1024], '到阈值压一次')

pressureTokens = 0

/* ─────────────────────────── 8. 会话之间互不影响 ─────────────────────────── */

const other = await call('/six-arms/session/state', { query: { session: 's2' } })
assert.equal(other.body.policy.offTools.length, 0)
assert.equal(other.body.policy.thresholdTokens, null)

/* ─────────────────────────── 收尾 ─────────────────────────── */

assert.ok(existsSync(join(home, '.dsh', 'three-head-six-arms', 'sessions.json')), '会话策略要落盘')
await rm(home, { recursive: true, force: true })
console.log('三头六臂 host 自测通过')
