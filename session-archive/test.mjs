/**
 * 自测：用假的 Host 服务把 index.js 的四条路由跑一遍。
 * 不连 DSH、不碰真实存档目录（USERPROFILE 指到临时目录）。
 *
 *   node test.mjs
 */

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const sandbox = join(
  process.env.TEMP ?? process.env.TMPDIR ?? '/tmp',
  `sa-test-${Date.now().toString(36)}`,
)
await mkdir(sandbox, { recursive: true })
process.env.USERPROFILE = sandbox
process.env.HOME = sandbox

// 假装这台机器装了全局技能，验证「只点名技能、不塞全文」这条路径。
const skillDir = join(sandbox, '.dsh', 'skills', 'project-handoff')
await mkdir(skillDir, { recursive: true })
await writeFile(
  join(skillDir, 'SKILL.md'),
  '---\nname: project-handoff\ndescription: test\n---\n\n# 项目交接书\n\n按八块写。\n',
  'utf8',
)

let failures = 0
function check(label, condition, extra) {
  if (condition) {
    console.log(`  ok   ${label}`)
  } else {
    failures += 1
    console.log(`  FAIL ${label}${extra === undefined ? '' : ` → ${String(extra)}`}`)
  }
}

/* ── 假的事件流：用户 / 助手 / 写文件 / 跑命令 ───────────── */

const EVENTS_RAW = [
  {
    // 会话元信息就在第一条 session 事件上，cwd 和 agentPreset 都在顶层。
    type: 'session',
    cwd: 'E:/DeepSeek插件',
    agentPreset: 'cordis',
  },
  {
    // 真实形态：user 消息没有 data.message，正文在 data.content 上，role 也在 data 上。
    type: 'user/message',
    data: {
      content: [{ type: 'text', text: '做一个会话存档插件，在会话名字后面加按钮' }],
      role: 'user',
      source: { kind: 'user' },
    },
  },
  {
    type: 'assistant/message',
    data: { message: { role: 'assistant', content: [{ type: 'text', text: '方案是存档 + 接档两个动作，存档走结构化提取。' }] } },
  },
  {
    type: 'tool/call',
    data: { name: 'write', arguments: JSON.stringify({ file_path: 'E:/DeepSeek插件/session-archive/index.js' }) },
  },
  {
    type: 'tool/call',
    data: { name: 'write', arguments: JSON.stringify({ file_path: 'E:/DeepSeek插件/session-archive/index.js' }) },
  },
  {
    type: 'tool/call',
    data: { name: 'pwsh', arguments: JSON.stringify({ command: 'node test.mjs' }) },
  },
  {
    type: 'tool/call',
    data: { name: 'read', arguments: JSON.stringify({ file_path: 'E:/x/README.md' }) },
  },
  {
    type: 'user/message',
    data: {
      content: [{ type: 'text', text: '侧边栏面板列表，点接档就能新建会话。' }],
      role: 'user',
      source: { kind: 'user' },
    },
  },
  {
    // DSH 自动注入的提醒块，不该被当成用户原话。
    type: 'user/message',
    data: {
      content: [
        {
          type: 'text',
          text: '<system-reminder>\nA skill is a reusable set of instructions.\n<available_skills>\n- foo\n</available_skills>\n</system-reminder>\n真正的需求在这里',
        },
      ],
      role: 'user',
      source: { kind: 'user' },
    },
  },
  {
    // DSH 压缩上下文后塞回来的英文摘要块，也不该被当成用户原话。
    type: 'user/message',
    data: {
      content: [
        {
          type: 'text',
          text: 'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context.\n\n<compacted-summary>\n## Primary Request and Intent\n- do stuff\n</compacted-summary>',
        },
      ],
      role: 'user',
      source: { kind: 'user' },
    },
  },
]

/** 真实事件都带 seq，用它定位新回复；下标会因上下文压缩而漂。 */
const EVENTS = EVENTS_RAW.map((event, index) => ({ ...event, seq: index + 1 }))

const controllerCalls = []
const permissionCalls = []
const services = {
  sessionQuery: {
    async readSurface() {
      return { header: { cwd: 'E:/DeepSeek插件' }, events: EVENTS }
    },
    async readTitleSnapshots() {
      // 真实返回是 PromiseSettledResult 数组，value 里带着源会话 header。
      return [
        {
          status: 'fulfilled',
          value: {
            title: '会话存档插件',
            header: { cwd: 'E:/DeepSeek插件', agentPreset: 'cordis' },
          },
        },
      ]
    },
  },
  sessionController: {
    async create(options) {
      controllerCalls.push(['create', options])
      return { sessionId: 'session-new-1' }
    },
    async prompt(options) {
      controllerCalls.push(['prompt', options])
    },
    async list() {
      // 会话列表直接带着归属：存档要能从这儿认出工作区。
      return {
        items: [
          { sessionId: 'session-old-1', running: false, workspaceId: 'ws-1', cwd: 'E:/DeepSeek插件' },
        ],
      }
    },
  },
  workspaceRegistry: {
    async resolveByPath() {
      return { id: 'ws-1' }
    },
    async list() {
      return [
        { id: 'ws-1', name: '插件', path: 'E:/DeepSeek插件' },
        { id: 'ws-2', name: '小任务', path: 'E:/DeepSeek工作区/小任务' },
      ]
    },
  },
  // AgentPresetRegistry.list 是 Remote 方法，返回 Promise —— 不 await 就永远是空列表。
  permissionPresets: {
    async catalog() {
      return {
        options: [
          { value: 'read-only', name: 'read-only' },
          { value: 'workspace-write', name: 'workspace-write' },
          { value: 'danger-full-access', name: 'danger-full-access' },
          { value: 'auto', name: 'auto' },
        ],
        defaultPreset: 'workspace-write',
      }
    },
    set(session, name) {
      permissionCalls.push([session, name])
    },
  },
  agents: {
    get(sessionId) {
      return { session: { id: sessionId } }
    },
  },
  agentPresets: {
    async list() {
      return [
        { id: 'standard', name: '标准模式' },
        { id: 'cordis', name: '创造模式' },
      ]
    },
  },
}

const handlers = new Map()
const webServer = {
  register({ path, handler }) {
    handlers.set(path, handler)
    return () => handlers.delete(path)
  },
}

const ctx = {
  get(key) {
    if (key === 'webServer') return webServer
    return services[key]
  },
  effect(fn) {
    return fn()
  },
}

const mod = await import('./index.js')

console.log('\n[1] 插件导出')
check('有 apply', typeof mod.apply === 'function')
check('inject 含 webServer', Array.isArray(mod.inject) && mod.inject.includes('webServer'))
check('inject 含 sessionController', mod.inject.includes('sessionController'))

mod.apply(ctx, { useModel: false })

console.log('\n[2] 路由注册')
for (const route of [
  '/session-archive/list',
  '/session-archive/save',
  '/session-archive/delete',
  '/session-archive/resume',
  '/session-archive/seen',
  '/session-archive/status',
  '/session-archive/lineage',
]) {
  check(route, handlers.has(route))
}

/** 调一条路由，返回解析后的 JSON。 */
async function call(path, search = '', map = handlers, post) {
  const handler = map.get(path)
  if (!handler) throw new Error(`没有这条路由：${path}`)
  const req = {
    url: search === '' ? path : `${path}?${search}`,
    headers: { host: '127.0.0.1:13744', 'x-dsh-client': '1' },
    method: post === undefined ? 'GET' : 'POST',
  }
  if (post !== undefined) {
    // readJsonBody 走 req.on('data'|'end')：给它一个最小的事件壳，到微任务里再喂数据
    const text = JSON.stringify(post)
    const listeners = { data: [], end: [], error: [] }
    req.on = (name, fn) => {
      if (listeners[name]) listeners[name].push(fn)
      if (name === 'end') {
        queueMicrotask(() => {
          listeners.data.forEach((f) => f(Buffer.from(text, 'utf8')))
          listeners.end.forEach((f) => f())
        })
      }
      return req
    }
    req.destroy = () => {}
  }
  let status = 0
  let raw = ''
  const res = {
    writeHead(code) {
      status = code
    },
    end(text) {
      raw = String(text ?? '')
    },
  }
  await handler(req, res)
  let body = {}
  try {
    body = JSON.parse(raw)
  } catch {
    body = { parseError: raw }
  }
  return { status, body }
}

/** 存档是后台任务：拿任务号，再轮询到完成。 */
async function saveAndWait(sessionId, map = handlers, extra = '') {
  const start = await call('/session-archive/save', `session=${encodeURIComponent(sessionId)}${extra}`, map)
  const jobId = start.body.jobId
  if (typeof jobId !== 'string' || jobId === '') return { start, job: null }
  for (let i = 0; i < 300; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    const probe = await call('/session-archive/job', `id=${encodeURIComponent(jobId)}`, map)
    if (probe.body.state === 'done' || probe.body.state === 'failed') return { start, job: probe.body }
  }
  return { start, job: null }
}

console.log('\n[3] 存档（异步任务）')
const s3 = await saveAndWait('session-old-1')
check('立刻返回 202 和任务号', s3.start.status === 202 && typeof s3.start.body.jobId === 'string', s3.start.status)
check('后台任务跑完', s3.job?.state === 'done', s3.job?.state)
const saved = { body: s3.job }
let archiveId = saved.body?.archive?.id ?? ''
check('拿到存档 id', archiveId !== '')
check('标题取到了', saved.body.archive?.title === '会话存档插件', saved.body.archive?.title)
check('记下了工作区', saved.body.archive?.workspaceId === 'ws-1', saved.body.archive?.workspaceId)

const brief = String(saved.body.archive?.brief ?? '')
check('正文含背景段', brief.includes('背景与目标'))
check('结构化路径抓到了用户原话', brief.includes('做一个会话存档插件'))
check('用户轮次统计正确', saved.body.archive?.stats?.user === 3, saved.body.archive?.stats?.user)
check('system-reminder 被剥掉了', !brief.includes('available_skills'))
check('压缩摘要没混进正文', !brief.includes('Primary Request and Intent'))
check('提醒块后面的真话留住了', brief.includes('真正的需求在这里'))
check('降级时不归档', saved.body.archived !== true, saved.body.archived)
check('正文含结论段', brief.includes('已经得出的结论'))
check('正文含文件段', brief.includes('动过的文件'))
check('正文含写过的文件', brief.includes('session-archive/index.js'))
check('文件合并计数为 2 次', brief.includes('2 次'), brief.split('\n').find((l) => l.includes('index.js')))
check('正文含命令段', brief.includes('跑过的命令'))
check('正文含跑过的命令', brief.includes('node test.mjs'))
check('读文件不算动过的文件', !brief.includes('README.md'))
check('正文含接手须知', brief.includes('接手须知'))

console.log('\n[3b] 接档目标')
const targets = await call('/session-archive/targets')
check('工作区列表拿到了', targets.body.workspaces?.length === 2, JSON.stringify(targets.body.workspaces))
check('预设列表拿到了（要 await 远程方法）', targets.body.presets?.length === 2, JSON.stringify(targets.body.presets))
check('预设 id 对得上', targets.body.presets?.[1]?.id === 'cordis', targets.body.presets?.[1]?.id)

console.log('\n[4] 列表')
const listed = await call('/session-archive/list')
check('HTTP 200', listed.status === 200, listed.status)
check('1 条存档', Array.isArray(listed.body.archives) && listed.body.archives.length === 1)

console.log('\n[5] 重复存档同一会话 → 覆盖而不是堆叠')
const a5 = await saveAndWait('session-old-1')
const listed2 = await call('/session-archive/list')
check('仍然只有 1 条', listed2.body.archives.length === 1, listed2.body.archives.length)
check('id 更新了', a5.job?.archive?.id !== archiveId)
archiveId = a5.job?.archive?.id ?? archiveId

console.log('\n[6] 接档新建会话')
const resumed = await call('/session-archive/resume', `id=${archiveId}`)
check('HTTP 200', resumed.status === 200, resumed.status)
check('拿到新会话 id', resumed.body.sessionId === 'session-new-1', resumed.body.sessionId)
const createdCall = controllerCalls.find((entry) => entry[0] === 'create')
check('按工作区建会话', createdCall?.[1]?.workspaceId === 'ws-1', JSON.stringify(createdCall?.[1]))
const promptCall = controllerCalls.find((entry) => entry[0] === 'prompt')
check('发出了一条消息', promptCall !== undefined)
const sentText = promptCall?.[1]?.content?.[0]?.text ?? ''
check('发的是存档正文', sentText.includes('接手须知'))
check('发到了新会话', promptCall?.[1]?.sessionId === 'session-new-1')

console.log('\n[7] 删除')
const removed = await call('/session-archive/delete', `id=${archiveId}`)
check('HTTP 200', removed.status === 200, removed.status)
const listed3 = await call('/session-archive/list')
check('删干净了', listed3.body.archives.length === 0, listed3.body.archives.length)

console.log('\n[7b] 落子：分到某一册谱')
const p1 = await saveAndWait('session-seat-1')
const p2 = await saveAndWait('session-seat-2')
const seat1 = p1.job?.archive?.id ?? ''
const seat2 = p2.job?.archive?.id ?? ''
check('两条存档都在', seat1 !== '' && seat2 !== '', seat1 + '/' + seat2)

const fresh = await call('/session-archive/list')
check(
  '新存档默认未分类',
  fresh.body.archives.every((item) => (item.cat ?? '') === '' && (item.seq ?? 0) === 0),
  JSON.stringify(fresh.body.archives.map((item) => [item.cat, item.seq])),
)

const first = await call('/session-archive/assign', `id=${encodeURIComponent(seat1)}&cat=b1`)
check('落子 HTTP 200', first.status === 200, first.status)
check('落在第一手', first.body.record?.seq === 1, JSON.stringify(first.body.record))

const second = await call('/session-archive/assign', `id=${encodeURIComponent(seat2)}&cat=b1`)
check('第二颗落在第二手', second.body.record?.seq === 2, JSON.stringify(second.body.record))

const reAssign = await call('/session-archive/assign', `id=${encodeURIComponent(seat1)}&cat=b1`)
check('已经在这一册的子不动座位', reAssign.body.record?.seq === 1, JSON.stringify(reAssign.body.record))

const back = await call('/session-archive/assign', `id=${encodeURIComponent(seat1)}&cat=`)
check('退回 HTTP 200', back.status === 200, back.status)
check('退回后没有分类', (back.body.record?.cat ?? '') === '', JSON.stringify(back.body.record))

const after = await call('/session-archive/list')
const stillSeated = after.body.archives.find((item) => item.id === seat2)
check('剩下的那手自动前移成第一手', stillSeated?.seq === 1, JSON.stringify(stillSeated?.seq))

const badCat = await call('/session-archive/assign', `id=${encodeURIComponent(seat2)}&cat=Bad-Cat`)
check('非法分类被拒', badCat.status === 400 && badCat.body.reason === 'missing-cat', badCat.status)

const noId = await call('/session-archive/assign', 'cat=b1')
check('缺 id 被拒', noId.status === 400 && noId.body.reason === 'missing-id', noId.status)

const goneId = await call('/session-archive/assign', 'id=arch-none&cat=b1')
check('不存在的存档被拒', goneId.status === 404 && goneId.body.reason === 'not-found', goneId.status)

console.log('\n[7c] 接档血缘与回原存档')
const linkSrc = await saveAndWait('session-link-src')
const linkId = linkSrc.job?.archive?.id ?? ''
await call('/session-archive/assign', `id=${encodeURIComponent(linkId)}&cat=b2`)
const linkSeat = (await call('/session-archive/list')).body.archives.find((x) => x.id === linkId)
check('源存档有了座位', linkSeat?.cat === 'b2' && linkSeat?.seq === 1, JSON.stringify([linkSeat?.cat, linkSeat?.seq]))

const resumed2 = await call('/session-archive/resume', `id=${encodeURIComponent(linkId)}`)
check('接档 HTTP 200', resumed2.status === 200, resumed2.status)
const newSession = String(resumed2.body.sessionId ?? '')
check('拿到新会话 id', newSession !== '', newSession)

const lin1 = await call('/session-archive/lineage', `session=${encodeURIComponent(newSession)}`)
check('新会话查得到血缘', lin1.body.archive?.id === linkId, JSON.stringify(lin1.body.archive))

const countBefore = (await call('/session-archive/list')).body.archives.length
const replaced = await saveAndWait(newSession, handlers, `&mode=replace&target=${encodeURIComponent(linkId)}`)
check('回原存档跑完', replaced.job?.state === 'done', replaced.job?.state)
check('任务回报 replace', replaced.job?.mode === 'replace', replaced.job?.mode)

const afterRep = (await call('/session-archive/list')).body.archives
const keptRep = afterRep.find((x) => x.id === linkId)
check('原存档还在（id 没变）', Boolean(keptRep), JSON.stringify(afterRep.map((x) => x.id)))
check('位置没挪', keptRep?.cat === 'b2' && keptRep?.seq === 1, JSON.stringify([keptRep?.cat, keptRep?.seq]))
check('会话换成新的了', keptRep?.sessionId === newSession, keptRep?.sessionId)
check('条数没有多出来', afterRep.length === countBefore, `${afterRep.length}/${countBefore}`)

// 血缘被断（回原档之后不再问）
await new Promise((resolve) => setTimeout(resolve, 60))
const lin2 = await call('/session-archive/lineage', `session=${encodeURIComponent(newSession)}`)
check('回原档后血缘清掉', lin2.body.archive === null, JSON.stringify(lin2.body.archive))

console.log('\n[7d] 接档带权限与新需求（POST）')

const postSrc = await saveAndWait('session-post-src')
const postId = postSrc.job?.archive?.id ?? ''

const tg2 = await call('/session-archive/targets')
check('targets 带回权限目录', (tg2.body.permissions ?? []).length === 4, JSON.stringify((tg2.body.permissions ?? []).map((x) => x.id)))
check('targets 带回默认权限', tg2.body.defaultPermission === 'workspace-write', tg2.body.defaultPermission)

controllerCalls.length = 0
permissionCalls.length = 0
const postResume = await call('/session-archive/resume', '', handlers, {
  id: postId,
  permission: 'auto',
  note: '把这一版的按钮挪到右边',
})
check('POST 接档 200', postResume.status === 200, JSON.stringify(postResume.body))
check('回报用了 auto', postResume.body.permissionApplied === 'auto', postResume.body.permissionApplied)
check('回报带了新需求', postResume.body.withNote === true, postResume.body.withNote)
check('权限写到了会话上', permissionCalls.length === 1 && permissionCalls[0][1] === 'auto', JSON.stringify(permissionCalls.map((x) => x[1])))

const postPromptCall = controllerCalls.find((x) => x[0] === 'prompt')
const promptText = String(postPromptCall?.[1]?.content?.[0]?.text ?? '')
check('首条消息含分隔与新需求标题', promptText.includes('## 这次的新需求'), promptText.slice(-60))
check('首条消息含需求正文', promptText.includes('把这一版的按钮挪到右边'), promptText.slice(-40))

// 不带新需求：还是只发交接书，不留空标题
controllerCalls.length = 0
permissionCalls.length = 0
const plainResume = await call('/session-archive/resume', '', handlers, { id: postId })
const plainPrompt = String(controllerCalls.find((x) => x[0] === 'prompt')?.[1]?.content?.[0]?.text ?? '')
check('不带需求时不加标题', !plainPrompt.includes('这次的新需求'), plainPrompt.slice(-40))
check('不带权限时不乱设', permissionCalls.length === 0, permissionCalls.length)
check('GET 仍可用', (await call('/session-archive/resume', `id=${encodeURIComponent(postId)}`)).status === 200)

// 收尾：别把这几条留给后面的删除断言
for (const item of after.body.archives) {
  await call('/session-archive/delete', `id=${encodeURIComponent(item.id)}`)
}

console.log('\n[8] 防御')
const noHeader = await (async () => {
  const handler = handlers.get('/session-archive/list')
  let status = 0
  let raw = ''
  await handler({ url: '/session-archive/list', headers: { host: '127.0.0.1:13744' } }, {
    writeHead(code) {
      status = code
    },
    end(text) {
      raw = String(text ?? '')
    },
  })
  return { status, body: JSON.parse(raw) }
})()
check('缺 x-dsh-client 头被拒', noHeader.status === 400 && noHeader.body.reason === 'missing-client-header', noHeader.status)
const noSession = await call('/session-archive/save', '')
check('缺 session 被拒', noSession.status === 400 && noSession.body.reason === 'missing-session', noSession.status)
const badId = await call('/session-archive/resume', 'id=arch-nope')
check('不存在的存档被拒', badId.status === 409 && badId.body.reason === 'not-found', badId.status)

console.log('\n[9] 走模型的那条路')
const aiHandlers = new Map()
const aiWebServer = {
  register({ path, handler }) {
    aiHandlers.set(path, handler)
    return () => aiHandlers.delete(path)
  },
}
const HANDOFF_TEXT = '## 1. 项目是什么\n存档插件。\n## 4. 需求变更\n原来叫精炼，后来改成项目交接。'
const promptCalls = []
let surfaceCalls = 0
const archiveCalls = []
const aiServices = {
  sessionQuery: {
    async readSurface(id) {
      if (String(id).startsWith('session-old')) {
        surfaceCalls += 1
        // 故意不给 header：验证能从 session 事件里取出 cwd 和预设。
        if (surfaceCalls <= 2) {
          return { events: EVENTS }
        }
        return {
          events: [
            ...EVENTS,
            {
              type: 'assistant/message',
              seq: EVENTS.length + 1,
              data: {
                message: { role: 'assistant', content: [{ type: 'text', text: HANDOFF_TEXT }] },
              },
            },
          ],
        }
      }
      return { events: EVENTS }
    },
    async readTitleSnapshots() {
      return [
        {
          status: 'fulfilled',
          value: {
            title: '会话存档插件',
            header: { cwd: 'E:/DeepSeek插件', agentPreset: 'cordis' },
          },
        },
      ]
    },
  },
  sessionController: {
    async create() {
      return { sessionId: 'session-new-should-not-be-used' }
    },
    async prompt(options, signal) {
      promptCalls.push({ options, signal })
    },
    async list() {
      return { items: [{ sessionId: 'session-old-2', running: false }] }
    },
  },
  workspaceRegistry: {
    async resolveByPath() {
      return { id: 'ws-1' }
    },
    async archiveSession(id) {
      archiveCalls.push(id)
    },
  },
}
const aiCtx = {
  get(key) {
    if (key === 'webServer') return aiWebServer
    return aiServices[key]
  },
  effect(fn) {
    return fn()
  },
}
mod.apply(aiCtx, { useModel: true })

const s9 = await saveAndWait('session-old-2', aiHandlers)
const aiSaved = { body: s9.job }
check('走的是模型路径', aiSaved.body?.archive?.briefMode === 'model', aiSaved.body?.archive?.briefMode)
check('正文是模型写的', aiSaved.body?.archive?.brief === HANDOFF_TEXT)
check('源会话被归档', aiSaved.body?.archived === true, aiSaved.body?.archived)
check('归档的是当前会话', archiveCalls[0] === 'session-old-2', archiveCalls[0])
check('cwd 从 session 事件里取到了', aiSaved.body?.archive?.cwd === 'E:/DeepSeek插件', aiSaved.body?.archive?.cwd)
check('原会话预设记录下来了', aiSaved.body?.archive?.agentPreset === 'cordis', aiSaved.body?.archive?.agentPreset)
const sentText2 = promptCalls[promptCalls.length - 1]?.options?.content?.[0]?.text ?? ''
check('投递里只点名了技能', sentText2.includes('project-handoff'))
check('投递里没有贴技能全文', !sentText2.includes('## 写完之后自查'))
check('投递时带了 AbortSignal', promptCalls[promptCalls.length - 1]?.signal !== undefined)
check('投递里要求用子智能体', sentText2.includes('subagent'))
check('投递里点名 fork 模式（普通 subagent 看不到会话）', sentText2.includes('subagent_fork'))
check('投递里安排了审查这一步', sentText2.includes('审查'))
check('没有把流水灌进投递（让它用自身上下文）', !sentText2.includes('node test.mjs'))
check('投递里不含 system-reminder', !sentText2.includes('available_skills'))

await rm(sandbox, { recursive: true, force: true })

if (failures > 0) {
  console.log(`\n${failures} 项失败\n`)
  process.exit(1)
}
console.log('\n全部通过\n')
