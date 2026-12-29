/**
 * 自测：用假的 Host 服务把 index.js 的四条路由跑一遍。
 * 不连 DSH、不碰真实存档目录（USERPROFILE 指到临时目录）。
 *
 *   node test.mjs
 */

import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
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
  [
    '---',
    'name: project-handoff',
    'description: test',
    '---',
    '',
    '# 项目交接书',
    '',
    '按九节写。',
    '',
    '## 输出模板',
    '',
    '```markdown',
    '# <项目名> 交接书',
    '',
    '> 原会话：<sessionId>　整理时间：<时间>　工作目录：<路径>',
    '',
    '## 一、项目快照',
    '## 二、现在在哪儿',
    '## 三、需求与演变',
    '## 四、已定的决策',
    '## 五、走过的路',
    '## 六、关键文件',
    '## 七、边界与禁忌',
    '## 八、下一步',
    '## 九、未确认',
    '```',
    '',
  ].join('\n'),
  'utf8',
)

const HANDOFF_DIR = join(sandbox, '.dsh', 'session-archive', 'handoff')

/** 假模型产出的交接书：九节齐全、够长，用来验「读文件」这条路。 */
const FILE_BRIEF = `# 会话存档插件 交接书

> 原会话：session-old-1　整理时间：2026-11-26 10:00　工作目录：C:/demo-workspace

## 一、项目快照
- 在做什么：做一个会话存档插件，把一条长会话整理成可交接的项目交接书。
- 给谁用：给要换新会话继续干活的人。
- 现在能不能用：能用，存档、接档、回原档三条路都跑通。

## 二、现在在哪儿
- 整体状态：可用。
- 最近停在哪：刚把交接书改成由子智能体直接写文件。

## 三、需求与演变
- 最初：把会话存下来，别丢。
- 变更：从「结构化清单」改成「像有记忆一样的交接书」。
- 现在要的：读完就能接着干。

## 四、已定的决策
- 决定：交接书由 fork 子智能体写文件 —— 因为主会话转述会压缩内容。
- 付出的代价：多一次文件读写。

## 五、走过的路
1. 先做了结构化提取，发现信息不够。
2. 改成模型整理，但在会话里转述，出现丢内容。

## 六、关键文件
- \`session-archive/index.js\` —— Host 半，存档与接档。
- \`session-archive/client.js\` —— 面板与按钮。

## 七、边界与禁忌
- 不能碰：archives.json 只能通过 writeAtomic 写，直接覆盖会丢别人刚写的条目。
- 必须守：所有路由都要带 x-dsh-client 头。
- 已知的坑：先截断再重排，否则谱上会留空号；开卷时 kuan 的定位要跟着棋盘实际边长走。
- 已知的坑：预设在 readSurface 里可能读不到，要回落到会话缓存文件。

## 八、下一步
1. 给结果加质量校验。具体到 inspectBrief()。
2. 用户最后一句是「真正的需求在这里」，这条还没落地。

## 八点五、补充说明
- 交接书由 fork 子智能体直接写进文件，插件读文件，不再从聊天记录里截取。
- 这条链路上任何一步断了都要报错，不生成低质量的替代品。
- 同一会话重复点按钮会复用同一个任务，不会投两条指令进去。
- 存档落盘前会做一次体检：章节是否齐全、字数是否合理、有没有混进转述残留。

## 九、未确认
- 未确认：自动审查在某些环境下是否可用，没验证。
`

/** 模拟模型把交接书写进文件（新链路的主路径）。 */
async function writeFakeBrief(sessionId) {
  await mkdir(HANDOFF_DIR, { recursive: true })
  await writeFile(join(HANDOFF_DIR, `${sessionId}.md`), FILE_BRIEF, 'utf8')
}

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
    cwd: 'C:/demo-workspace',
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
    data: { name: 'write', arguments: JSON.stringify({ file_path: 'C:/demo-workspace/session-archive/index.js' }) },
  },
  {
    type: 'tool/call',
    data: { name: 'write', arguments: JSON.stringify({ file_path: 'C:/demo-workspace/session-archive/index.js' }) },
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
const titleCalls = []
const liveSessions = new Map()
const services = {
  sessionQuery: {
    async readSurface() {
      return { header: { cwd: 'C:/demo-workspace' }, events: EVENTS }
    },
    async readTitleSnapshots() {
      // 真实返回是 PromiseSettledResult 数组，value 里带着源会话 header。
      return [
        {
          status: 'fulfilled',
          value: {
            title: '会话存档插件',
            header: { cwd: 'C:/demo-workspace', agentPreset: 'cordis' },
          },
        },
      ]
    },
  },
  sessionController: {
    async create(options) {
      controllerCalls.push(['create', options])
      const sessionId = 'session-new-1'
      liveSessions.set(sessionId, { id: sessionId })
      return { sessionId }
    },
    async prompt(options) {
      controllerCalls.push(['prompt', options])
      // 新链路：模型把交接书写进文件，插件读文件。
      if (String(options?.content?.[0]?.text ?? '').includes('项目交接整理任务')) {
        await writeFakeBrief(String(options.sessionId ?? ''))
      }
    },
    async list() {
      // 会话列表直接带着归属：存档要能从这儿认出工作区。
      return {
        items: [
          { sessionId: 'session-old-1', running: false, workspaceId: 'ws-1', cwd: 'C:/demo-workspace' },
        ],
      }
    },
  },
  workspaceRegistry: {
    get(id) {
      return ['ws-1', 'ws-2'].includes(String(id)) ? { id } : undefined
    },
    async resolveByPath() {
      return { id: 'ws-1' }
    },
    environments: {
      mainDirectory(envId) {
        return envId === 'env-1' ? 'C:/demo-workspace' : 'C:/demo-small-task'
      },
    },
    async list() {
      // 新版 Workspace 只有 title 和 defaultEnvironmentId，没有 name / path。
      return [
        { id: 'ws-1', title: '插件', defaultEnvironmentId: 'env-1' },
        { id: 'ws-2', title: '小任务', defaultEnvironmentId: 'env-2' },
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
  // 接档时插件会主动把会话标题钉成存档名，绕开 DSH 按首条消息拼标题的兜底。
  sessions: {
    get(id) {
      return liveSessions.get(id)
    },
  },
  sessionTitle: {
    rename(session, title) {
      titleCalls.push([session?.id ?? '', title])
      return { title }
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

mod.apply(ctx, { useModel: true, autoArchive: false })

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
  for (let i = 0; i < 900; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    const probe = await call('/session-archive/job', `id=${encodeURIComponent(jobId)}`, map)
    if (probe.body.state === 'done' || probe.body.state === 'failed') return { start, job: probe.body }
  }
  return { start, job: null }
}

console.log('\n[3] 存档（异步任务）')
const s3 = await saveAndWait('session-old-1')
check('立刻返回 202 和任务号', s3.start.status === 202 && typeof s3.start.body.jobId === 'string', s3.start.status)
check('后台任务跑完', s3.job?.state === 'done', `${s3.job?.state} / ${s3.job?.error} / ${s3.job?.detail}`)
const saved = { body: s3.job }
let archiveId = saved.body?.archive?.id ?? ''
check('拿到存档 id', archiveId !== '')
check('标题取到了', saved.body.archive?.title === '会话存档插件', saved.body.archive?.title)
check('记下了工作区', saved.body.archive?.workspaceId === 'ws-1', saved.body.archive?.workspaceId)

const brief = String(saved.body.archive?.brief ?? '')
check('交接书来自模型写的文件', saved.body.archive?.briefSource === 'file', saved.body.archive?.briefSource)
check('正文是文件里的那一份', brief.startsWith('# 会话存档插件 交接书'), brief.slice(0, 24))
check('九节齐全', saved.body.archive?.briefCheck?.sections === 9, JSON.stringify(saved.body.archive?.briefCheck))
check('质量检查没有疑点', saved.body.archive?.briefCheck?.ok === true, JSON.stringify(saved.body.archive?.briefCheck?.warnings))
check('用户轮次统计正确', saved.body.archive?.stats?.user === 3, saved.body.archive?.stats?.user)
check('system-reminder 不进正文', !brief.includes('available_skills'))
check('压缩摘要没混进正文', !brief.includes('Primary Request and Intent'))
check('autoArchive 关掉时不动源会话', saved.body.archived !== true, saved.body.archived)
check('正文含下一步', brief.includes('下一步'))
check('正文没有降到清单式提取', saved.body.archive?.briefMode === 'model', saved.body.archive?.briefMode)

console.log('\n[3b] 接档目标')
const targets = await call('/session-archive/targets')
check('工作区列表拿到了', targets.body.workspaces?.length === 2, JSON.stringify(targets.body.workspaces))
check('工作区名取 title 不是 id', targets.body.workspaces?.[0]?.name === '插件', JSON.stringify(targets.body.workspaces?.[0]))
check('工作区路径从默认环境取到', targets.body.workspaces?.[0]?.path === 'C:/demo-workspace', JSON.stringify(targets.body.workspaces?.[0]))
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
// 覆盖前留旧版：.history 下应该有一份旧稿，否则重存一次就等于把上一版永久删掉。
const kept = (await readdir(join(HANDOFF_DIR, '.history'), { withFileTypes: true }))
  .filter((d) => d.isFile() && d.name.startsWith('session-old-1')).map((d) => d.name)
check('旧版留了一份在 .history', kept.length === 1, JSON.stringify(kept))

console.log('\n[6] 接档新建会话')
const resumed = await call('/session-archive/resume', `id=${archiveId}`)
check('HTTP 200', resumed.status === 200, resumed.status)
check('拿到新会话 id', resumed.body.sessionId === 'session-new-1', resumed.body.sessionId)
const createdCall = controllerCalls.find((entry) => entry[0] === 'create')
check('按工作区建会话', createdCall?.[1]?.workspaceId === 'ws-1', JSON.stringify(createdCall?.[1]))
// 主测试也会投一条整理指令，所以按会话 id 找接档那一条。
const promptCall = controllerCalls.find(
  (entry) => entry[0] === 'prompt' && entry[1]?.sessionId === 'session-new-1',
)
check('发出了一条消息', promptCall !== undefined)
const sentText = promptCall?.[1]?.content?.[0]?.text ?? ''
check('发的是存档正文', sentText.includes('## 七、边界与禁忌') && sentText.includes('archives.json'))
check('首行不带井号（否则会话标题会变成「# …」）', !sentText.startsWith('#'), sentText.slice(0, 40))
check('首行是纯项目名', sentText.startsWith('会话存档插件 交接书'), sentText.slice(0, 40))
// DSH 拿首条消息开头当标题，副标题行紧跟标题就会被一起卷进标题。
check('开头不带「原会话」（否则会话标题会拖个尾巴）', !sentText.slice(0, 120).includes('原会话'), sentText.slice(0, 120))
check('原会话 id 挪到末尾但没丢', sentText.includes('> 原会话：session-old-1'), sentText.slice(-80))
check('发到了新会话', promptCall?.[1]?.sessionId === 'session-new-1')
// 光靠首行还不够：DSH 的兜底标题会把第二行「## 一、项目快照」也拼进来。
check(
  '接档时把会话标题钉成存档名',
  titleCalls.some(([sid, name]) => sid === 'session-new-1' && name === '会话存档插件'),
  JSON.stringify(titleCalls),
)

console.log('\n[6b] 接档时自己填标题')
const titled = await call('/session-archive/resume', '', handlers, { id: archiveId, title: '素材库日常' })
check('HTTP 200', titled.status === 200, titled.status)
check('返回的标题就是填的那个', titled.body.title === '素材库日常', titled.body.title)
const titledPrompt = controllerCalls
  .filter((entry) => entry[0] === 'prompt' && entry[1]?.sessionId === 'session-new-1')
  .pop()
const titledText = titledPrompt?.[1]?.content?.[0]?.text ?? ''
check('首行换成了填的标题', titledText.startsWith('素材库日常\n'), JSON.stringify(titledText.slice(0, 30)))
check('正文其余部分还在', titledText.includes('## 一、项目快照') && titledText.includes('## 七、边界与禁忌'))
const harsh = await call('/session-archive/resume', '', handlers, { id: archiveId, title: '  # 带井号的标题  ' })
const harshText = controllerCalls
  .filter((entry) => entry[0] === 'prompt' && entry[1]?.sessionId === 'session-new-1')
  .pop()?.[1]?.content?.[0]?.text ?? ''
check('填的标题里开头的井号会被摘掉', harshText.startsWith('带井号的标题\n'), JSON.stringify(harshText.slice(0, 30)))
check('带标题也还是 200', harsh.status === 200, harsh.status)
check(
  '自己填的标题也钉进会话',
  titleCalls.some(([sid, name]) => sid === 'session-new-1' && name === '素材库日常'),
  JSON.stringify(titleCalls),
)
check(
  '钉进会话的标题也摘了井号',
  titleCalls.some(([sid, name]) => sid === 'session-new-1' && name === '带井号的标题'),
  JSON.stringify(titleCalls),
)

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
check('退回 HTTP 200', back.status === 200, JSON.stringify(back.body))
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

// 手改过的标题：回原存档覆盖内容时不能连名字一起换掉。
const renamed = await call('/session-archive/update', '', handlers, { id: linkId, title: '我手改的名字' })
check('改名 HTTP 200', renamed.status === 200 && renamed.body.archive?.title === '我手改的名字', JSON.stringify(renamed.body))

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
check('回原档后手改的标题还在', keptRep?.title === '我手改的名字', String(keptRep?.title))
check('回原档后标题仍算手改', Number(keptRep?.titleEditedAt) > 0, String(keptRep?.titleEditedAt))

// 旧会话的正文不再挂在任何记录上：挪进 .history，原位置不留过期副本。
let oldLeft = true
try {
  await readFile(join(HANDOFF_DIR, 'session-link-src.md'), 'utf8')
} catch {
  oldLeft = false
}
check('旧会话正文从 handoff/ 挪走了', oldLeft === false)
const retiredFiles = (await readdir(join(HANDOFF_DIR, '.history'))).filter((name) =>
  name.startsWith('session-link-src-retired-'),
)
check('旧正文进了备份区', retiredFiles.length === 1, JSON.stringify(retiredFiles))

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
const HANDOFF_TEXT = [
  '# 会话存档插件 交接书',
  '',
  '> 整理时间：2026-11-26 10:00',
  '',
  '## 一、项目快照',
  '- 在做什么：把一条长会话整理成能直接接手的交接书。',
  '- 现在能不能用：能用。',
  '',
  '## 二、现在在哪儿',
  '- 整体状态：可用，正在把交接书改成写文件。',
  '',
  '## 三、需求与演变',
  '- 最初：把会话存下来。',
  '- 变更：从「精炼摘要」改成「项目交接书」。',
  '',
  '## 四、已定的决策',
  '- 决定：由 fork 子智能体来写 —— 因为只有它看得到完整上下文。',
  '',
  '## 五、走过的路',
  '1. 先做了结构化提取，信息不够。',
  '2. 后来改成模型整理，质量明显提升。',
  '',
  '## 六、关键文件',
  '- session-archive/index.js —— Host 半。',
  '',
  '## 七、边界与禁忌',
  '- 不能碰：archives.json 只能原子写。',
  '- 已知的坑：先截断再重排，否则会留空号。',
  '',
  '## 八、下一步',
  '1. 把结果写进文件，不再从聊天里截。',
  '2. 用户最后一句是「真正的需求在这里」，这条还没落地。',
  '',
  '## 九、未确认',
  '- 未确认：某些环境下自动审查是否可用。',
  '',
  '补充：这条会话的上下文很长，交接书需要把需求演变、死路、边界都写清楚，',
  '让接手的人不用回看原会话。以上为测试用的固定文本，长度足以通过最小字数检查。',
  '还要说明一点：这份文本是从会话末尾的助手回复里取回来的，属于次选路径；',
  '首选是子智能体把正文写进文件，插件直接读文件，不经主会话转述。',
].join('\n')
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
            header: { cwd: 'C:/demo-workspace', agentPreset: 'cordis' },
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
// 尾部那条用户原话里带逗号（「侧边栏面板列表，点接档就能新建会话。」）。
// 指纹去标点、正文却没去，就会报假警——这里把它焊死。
const aiWarns = aiSaved.body?.archive?.briefCheck?.warnings ?? []
check(
  '尾部指纹对上了（原话带标点也算对上）',
  !aiWarns.some((w) => w.includes('没用上会话最后一条用户消息')),
  JSON.stringify(aiWarns),
)
check('源会话被归档', aiSaved.body?.archived === true, aiSaved.body?.archived)
check('归档的是当前会话', archiveCalls[0] === 'session-old-2', archiveCalls[0])
check('cwd 从 session 事件里取到了', aiSaved.body?.archive?.cwd === 'C:/demo-workspace', aiSaved.body?.archive?.cwd)
check('原会话预设记录下来了', aiSaved.body?.archive?.agentPreset === 'cordis', aiSaved.body?.archive?.agentPreset)
const sentText2 = promptCalls[promptCalls.length - 1]?.options?.content?.[0]?.text ?? ''
check('投递里只点名了技能', sentText2.includes('project-handoff'))
check('投递里没有贴技能全文', !sentText2.includes('最常见的五种失败'))
check('投递时带了 AbortSignal', promptCalls[promptCalls.length - 1]?.signal !== undefined)
check('投递里要求用子智能体', sentText2.includes('subagent'))
check('投递里点名 fork 模式（普通 subagent 看不到会话）', sentText2.includes('subagent_fork'))
// 写手自造分节、漏 session- 前缀，各在两条不同会话上出过，所以骨架和副标题都直接给原文。
check(
  '投递里给了九节骨架',
  sentText2.includes('## 一、项目快照') && sentText2.includes('## 九、未确认'),
)
check('投递里给了完整的原会话 id', sentText2.includes('> 原会话：session-old-2'), sentText2.includes('session-old-2'))
// 有一份写手直接从「> 原会话」开头，漏了一级标题，列表里的名字就变成兜底值。
check('投递里点明第一行是一级标题', sentText2.includes('# <项目名> 交接书'), sentText2.includes('# <项目名> 交接书'))
check('测试期不再要求写完审查（审查段已从技能摘掉）', !sentText2.includes('写完之后的审查'))
check('没有把流水灌进投递（让它用自身上下文）', !sentText2.includes('node test.mjs'))
check('投递里不含 system-reminder', !sentText2.includes('available_skills'))
// 「最近停在哪」最容易凭印象挑回合，投递里要把尾部原文钉进去。
check('投递里带会话尾部核对', sentText2.includes('会话尾部核对'))
check('尾部带最后一条用户消息原文', sentText2.includes('侧边栏面板列表，点接档就能新建会话'))
check('尾部没有把注入块当成用户原话', !sentText2.includes('A skill is a reusable') && !sentText2.includes('automatically generated checkpoint'))

/* ── 失败与并发：不再有降级、同一会话不重复投递 ── */

function makeHost(overrides = {}, config = { useModel: true, autoArchive: false }) {
  const map = new Map()
  const services = {
    sessionQuery: {
      async readSurface() {
        return { events: EVENTS }
      },
      async readTitleSnapshots() {
        return [{ status: 'fulfilled', value: { title: '测试会话', header: { cwd: 'E:/x', agentPreset: 'cordis' } } }]
      },
    },
    sessionController: {
      async create() {
        return { sessionId: 's-created' }
      },
      async prompt() {},
      async list() {
        return { items: [] }
      },
    },
    workspaceRegistry: {
      async resolveByPath() {
        return { id: 'ws-1' }
      },
      async list() {
        return []
      },
      async archiveSession() {},
    },
    agentPresets: { async list() { return [] } },
  }
  for (const [key, value] of Object.entries(overrides)) {
    services[key] = { ...(services[key] ?? {}), ...value }
  }
  const ctx2 = {
    get(key) {
      if (key === 'webServer') {
        return {
          register({ path, handler }) {
            map.set(path, handler)
            return () => map.delete(path)
          },
        }
      }
      return services[key]
    },
    effect(fn) {
      return fn()
    },
  }
  mod.apply(ctx2, config)
  return map
}

console.log('\n[9b] 写不出交接书 → 直接失败，不留替代品')
let probesB = 0
const mapB = makeHost({
  sessionController: {
    async prompt() {},
    async list() {
      probesB += 1
      return { items: [{ sessionId: 's-b', running: probesB < 3 }] }
    },
  },
})
const s9b = await saveAndWait('s-b', mapB)
check('任务失败而不是降级', s9b.job?.state === 'failed', s9b.job?.state)
check('原因是没有产出', s9b.job?.error === 'no-result', s9b.job?.error)
const listB = await call('/session-archive/list', '', mapB)
check('没有落下存档', !(listB.body.archives ?? []).some((x) => x.sessionId === 's-b'), JSON.stringify((listB.body.archives ?? []).map((x) => x.sessionId)))

console.log('\n[9c] 同一会话连点两次 → 复用同一个任务')
let probesC = 0
const mapC = makeHost({
  sessionController: {
    async prompt() {
      await new Promise((resolve) => setTimeout(resolve, 400))
    },
    async list() {
      probesC += 1
      return { items: [{ sessionId: 's-c', running: probesC < 3 }] }
    },
  },
})
const firstSave = await call('/session-archive/save', 'session=s-c', mapC)
const secondSave = await call('/session-archive/save', 'session=s-c', mapC)
check('第二次没有新建任务', secondSave.body.jobId === firstSave.body.jobId, `${firstSave.body.jobId} / ${secondSave.body.jobId}`)
check('第二次标了 reused', secondSave.body.reused === true, JSON.stringify(secondSave.body))
await new Promise((resolve) => setTimeout(resolve, 3000))

console.log('\n[9d] 关掉模型整理 → 拒绝存档')
const mapD = makeHost({}, { useModel: false, autoArchive: false })
const s9d = await saveAndWait('s-d', mapD)
check('任务失败', s9d.job?.state === 'failed', s9d.job?.state)
check('明确报模型被关掉', s9d.job?.error === 'model-disabled', s9d.job?.error)

console.log('\n[9e] 没装技能 → 直接失败，不拿内置规范凑')
await rm(join(skillDir, 'SKILL.md'), { force: true })
const mapE = makeHost()
const s9e = await saveAndWait('s-e', mapE)
check('任务失败', s9e.job?.state === 'failed', s9e.job?.state)
check('明确报技能缺失', s9e.job?.error === 'skill-missing', s9e.job?.error)
check('没有投递出去', promptCalls.length === 1, promptCalls.length)
await writeFile(
  join(skillDir, 'SKILL.md'),
  '---\nname: project-handoff\ndescription: test\n---\n\n# 项目交接书\n',
  'utf8',
)

console.log('\n[10] 改标题：只动 title，不碰正文')
const mapT = makeHost()
const ARCH = join(sandbox, '.dsh', 'session-archive', 'archives.json')
await writeFile(ARCH, JSON.stringify([{
  id: 'arch-t1',
  sessionId: 's-t',
  title: '旧标题',
  cwd: 'E:/x',
  savedAt: Date.now(),
  brief: '# 旧标题 交接书\n\n正文',
  briefMode: 'model',
}], null, 2), 'utf8')

const ren = await call('/session-archive/update', '', mapT, { id: 'arch-t1', title: '新标题' })
check('只改标题：200', ren.status === 200, JSON.stringify(ren.body))
check('标题换了', ren.body.archive?.title === '新标题', ren.body.archive?.title)
check('正文没动', ren.body.archive?.brief === '# 旧标题 交接书\n\n正文', JSON.stringify(ren.body.archive?.brief))
check('没被标成 edited', ren.body.archive?.briefMode === 'model', ren.body.archive?.briefMode)

const both = await call('/session-archive/update', '', mapT, { id: 'arch-t1', title: '再改', brief: '# 新 交接书\n\n新正文' })
check('标题和正文能一起改', both.status === 200 && both.body.archive?.title === '再改' && both.body.archive?.briefMode === 'edited', JSON.stringify(both.body))

const emptyUpd = await call('/session-archive/update', '', mapT, { id: 'arch-t1' })
check('空更新被拒', emptyUpd.status === 400 && emptyUpd.body.reason === 'empty-update', `${emptyUpd.status} ${emptyUpd.body.reason}`)

const goneUpd = await call('/session-archive/update', '', mapT, { id: 'arch-nope', title: 'x' })
check('不存在的 id 404', goneUpd.status === 404 && goneUpd.body.reason === 'not-found', `${goneUpd.status} ${goneUpd.body.reason}`)

const listed4 = await call('/session-archive/list', '', mapT)
check('列表里是新标题', listed4.body.archives?.[0]?.title === '再改', String(listed4.body.archives?.[0]?.title))

console.log('\n[11] 手动新增：粘一份外来交接书')
const mapN = makeHost()
await writeFile(ARCH, JSON.stringify([], null, 2), 'utf8')
const made = await call('/session-archive/create', '', mapN, {
  title: '外来的',
  brief: '# 外来项目 交接书\n\n## 一、项目快照\n- 别的 Agent 写的。',
})
check('手动新增 200', made.status === 200, JSON.stringify(made.body))
check('标题按填的来', made.body.archive?.title === '外来的', String(made.body.archive?.title))
check('sessionId 带 manual- 前缀', String(made.body.archive?.sessionId ?? '').startsWith('manual-'), String(made.body.archive?.sessionId))
check('落在未分类', (made.body.archive?.cat ?? '') === '', JSON.stringify(made.body.archive?.cat))
check('体检一并算好', made.body.archive?.briefCheck?.sections >= 1, JSON.stringify(made.body.archive?.briefCheck))

const emptyC = await call('/session-archive/create', '', mapN, { title: 'x', brief: '   ' })
check('空正文被拒', emptyC.status === 400 && emptyC.body.reason === 'empty-brief', `${emptyC.status} ${emptyC.body.reason}`)

// 标题留空时跟自动存档一样，从正文第一行取。
const noTitle = await call('/session-archive/create', '', mapN, { brief: '# 只有正文 交接书\n\n正文' })
check('标题留空从正文首行取', noTitle.body.archive?.title === '只有正文', String(noTitle.body.archive?.title))

const afterList = await call('/session-archive/list', '', mapN)
check('两条都进了列表', afterList.body.archives?.length === 2, String(afterList.body.archives?.length))

console.log('\n[12] 存档记下压缩模板/人格，接档带到新会话')
const settingsMap = makeHost({
  sessionController: {
    async create() {
      return { sessionId: 's-settings-created' }
    },
    async prompt(options) {
      if (String(options?.content?.[0]?.text ?? '').includes('项目交接整理任务')) {
        await writeFakeBrief(String(options.sessionId ?? ''))
      }
    },
    async list() {
      return { items: [] }
    },
  },
})
const savedSettings = await saveAndWait('s-settings', settingsMap, `&settings=${encodeURIComponent(JSON.stringify({
  compaction: { templateId: 'compact-zh', templateName: '记忆索引', thresholdRatio: 0.8, retainRatio: 0.16 },
  persona: { id: 'p-general', name: '全能工作助理' },
}))}`)
check('带设置的存档跑完', savedSettings.job?.state === 'done', `${savedSettings.job?.state} / ${savedSettings.job?.error}`)
const settingsArchiveId = String(savedSettings.job?.archive?.id ?? '')
check('存档记下压缩模板和两条线', savedSettings.job?.archive?.compaction?.templateId === 'compact-zh'
  && savedSettings.job?.archive?.compaction?.thresholdRatio === 0.8
  && savedSettings.job?.archive?.compaction?.retainRatio === 0.16, JSON.stringify(savedSettings.job?.archive?.compaction))
check('存档记下人格', savedSettings.job?.archive?.persona?.id === 'p-general', JSON.stringify(savedSettings.job?.archive?.persona))
const settingsList = await call('/session-archive/list', '', settingsMap)
check('列表把设置带给前端', settingsList.body.archives?.[0]?.compaction?.templateId === 'compact-zh'
  && settingsList.body.archives?.[0]?.persona?.name === '全能工作助理', JSON.stringify(settingsList.body.archives?.[0]))

const pluginCalls = []
const realFetch = globalThis.fetch
globalThis.fetch = async (url) => {
  const parsed = new URL(String(url))
  pluginCalls.push({ path: parsed.pathname, params: Object.fromEntries(parsed.searchParams) })
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
}
try {
  const resumedSettings = await call('/session-archive/resume', '', settingsMap, {
    id: settingsArchiveId,
    compaction: { templateId: 'compact-zh', thresholdRatio: 0.75, retainRatio: 0.2 },
    persona: 'p-general',
  })
  check('带设置接档 200', resumedSettings.status === 200, JSON.stringify(resumedSettings.body))
  const compCall = pluginCalls.find((entry) => entry.path === '/compaction-zh/session/set')
  check('压缩模板写到新会话', compCall?.params?.id === 's-settings-created'
    && compCall?.params?.templateId === 'compact-zh'
    && compCall?.params?.thresholdRatio === '0.75'
    && compCall?.params?.retainRatio === '0.2', JSON.stringify(compCall))
  const personaCall = pluginCalls.find((entry) => entry.path === '/persona-library/select')
  check('人格写到新会话', personaCall?.params?.id === 's-settings-created'
    && personaCall?.params?.persona === 'p-general', JSON.stringify(personaCall))
  check('返回里标了都设上了', resumedSettings.body.compactionApplied === true && resumedSettings.body.personaApplied === true, JSON.stringify(resumedSettings.body))

  pluginCalls.length = 0
  const fallbackSettings = await call('/session-archive/resume', '', settingsMap, { id: settingsArchiveId })
  check('没传设置时沿用原存档的压缩设置',
    pluginCalls.some((entry) => entry.path === '/compaction-zh/session/set'
      && entry.params.templateId === 'compact-zh'
      && entry.params.thresholdRatio === '0.8'
      && entry.params.retainRatio === '0.16'), JSON.stringify(pluginCalls))
  check('没传设置时沿用原存档的人格',
    pluginCalls.some((entry) => entry.path === '/persona-library/select' && entry.params.persona === 'p-general'),
    JSON.stringify(pluginCalls))
  check('沿用成功也标了设上', fallbackSettings.body.compactionApplied === true && fallbackSettings.body.personaApplied === true, JSON.stringify(fallbackSettings.body))
} finally {
  globalThis.fetch = realFetch
}

await rm(sandbox, { recursive: true, force: true })

if (failures > 0) {
  console.log(`\n${failures} 项失败\n`)
  process.exit(1)
}
console.log('\n全部通过\n')
