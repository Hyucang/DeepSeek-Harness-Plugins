/**
 * 需求箱 —— 自测。
 *
 * 不碰真实数据：临时目录 + 假 ctx 模拟宿主注册路由和工具。
 * 用法：node test.mjs
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createStore, apply } from './index.js'

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

let pass = 0
let fail = 0
function check(name, ok, detail = '') {
  if (ok) {
    pass += 1
    console.log(`  ok   ${name}`)
  } else {
    fail += 1
    console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`)
  }
}
async function expectError(fn, label) {
  try {
    await fn()
    check(label + '（应报错）', false, '没有抛错')
  } catch {
    check(label, true)
  }
}

const root = await mkdtemp(join(tmpdir(), 'plugin-requests-test-'))
const oldDshHome = process.env.DSH_HOME
try {
  const profileDir = join(root, 'profile')
  const dshHome = join(root, 'dshhome')
  process.env.DSH_HOME = dshHome
  await mkdir(join(dshHome, 'storages'), { recursive: true })
  await writeFile(
    join(dshHome, 'storages', 'workspace.json'),
    JSON.stringify({ global: { archivedSessionIds: ['session-archived'] } }),
  )
  await mkdir(join(profileDir, 'node_modules', 'dsh-mole'), { recursive: true })
  await mkdir(join(root, 'plugins', 'task-panel', 'locale'), { recursive: true })
  await mkdir(join(root, 'plugins', 'plugin-requests'), { recursive: true })
  await writeFile(
    join(root, 'plugins', 'task-panel', 'package.json'),
    JSON.stringify({ name: '@local/task-panel', version: '1.1.0', description: '英文 fallback 描述' }),
  )
  await writeFile(
    join(root, 'plugins', 'task-panel', 'locale', 'zh.json'),
    JSON.stringify({ meta: { title: '任务面板', description: '本地任务看板：单列清单、拖拽排序、优先级与备注。' } }),
  )
  await writeFile(
    join(root, 'plugins', 'task-panel', 'icon.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#2563eb"/></svg>',
  )
  await writeFile(
    join(root, 'plugins', 'plugin-requests', 'package.json'),
    JSON.stringify({ name: '@local/plugin-requests', version: '0.2.0', description: '需求箱。' }),
  )
  await writeFile(
    join(profileDir, 'node_modules', 'dsh-mole', 'package.json'),
    JSON.stringify({ name: 'dsh-mole', version: '0.1.12', description: '磁盘清理。' }),
  )
  const profilePackagePath = join(profileDir, 'package.json')
  await writeFile(
    profilePackagePath,
    JSON.stringify(
      {
        dependencies: {
          '@local/task-panel': 'link:' + join(root, 'plugins', 'task-panel'),
          '@local/plugin-requests': 'link:' + join(root, 'plugins', 'plugin-requests'),
          'dsh-mole': '0.1.12',
        },
        dsh: {
          profile: {
            bundles: ['@deepseek-ai/dsh-base', '@local/task-panel', 'dsh-mole', '@local/plugin-requests'],
          },
        },
      },
      null,
      2,
    ),
  )

  const dataDir = join(root, 'data')
  let clock = 1_800_000_000_000
  const store = createStore({ dataDir, profilePackagePath, now: () => (clock += 1000) })

  // 1. 插件清单
  const plugins = await store.listPlugins()
  check('插件清单含 3 个（不含官方）', plugins.length === 3, JSON.stringify(plugins.map((p) => p.id)))
  check('自制插件标 selfMade', plugins.find((p) => p.id === '@local/task-panel')?.selfMade === true)
  check('外部插件标 selfMade=false', plugins.find((p) => p.id === 'dsh-mole')?.selfMade === false)
  check('自制排前面', plugins[0].id.startsWith('@local/'))
  check('读到插件描述', plugins.find((p) => p.id === '@local/task-panel')?.description.includes('任务看板'))
  check('shortName 去掉 @local/', plugins.find((p) => p.id === '@local/task-panel')?.shortName === 'task-panel')
  check('优先用 locale 里的中文名', plugins.find((p) => p.id === '@local/task-panel')?.title === '任务面板')
  check('没有中文 locale 的插件退回短名', plugins.find((p) => p.id === 'dsh-mole')?.title === 'dsh-mole')
  check(
    '读到插件图标并转成 data URL',
    plugins.find((p) => p.id === '@local/task-panel')?.icon?.startsWith('data:image/svg+xml;base64,'),
  )
  check('没有图标的插件 icon 为空', plugins.find((p) => p.id === 'dsh-mole')?.icon === '')

  // 2. 增删改（单正文 + 图片）
  const a = await store.add({
    pluginId: '@local/task-panel',
    kind: 'feature',
    content: '第一行\n第二行',
    important: true,
    images: [
      { file: 'img-a.png', name: '截图.png', mediaType: 'image/png' },
      { file: '../坏文件.png', name: 'bad' },
      { file: 'img-b.svg', name: 'svg 不支持' },
    ],
  })
  check('新增记录 id=1', a.id === 1 && a.status === 'todo' && a.important === true)
  check('正文保留换行', a.content === '第一行\n第二行')
  check('图片只留合法图片', a.images.length === 1 && a.images[0].file === 'img-a.png' && a.images[0].mediaType === 'image/png')
  const b = await store.add({ plugin: '__new__', kind: 'bug', content: '  新插件点子  ' })
  check('新插件想法 + 正文去空白', b.id === 2 && b.pluginId === '__new__' && b.content === '新插件点子')
  const newDefault = await store.add({ plugin: '__new__', content: '没指定类型的点子' })
  check('新想法分组默认类型 new-idea', newDefault.id === 3 && newDefault.kind === 'new-idea')
  const newPluginKind = await store.add({ plugin: '__new__', kind: 'new-plugin', content: '新插件类型' })
  check('新想法分组接受 new-plugin 类型', newPluginKind.kind === 'new-plugin')
  await expectError(() => store.add({ pluginId: '__new__', content: '   ' }), '空正文拒绝')
  await expectError(() => store.add({ pluginId: '__new__', content: 'x', kind: 'nope' }), '非法类型拒绝')
  await expectError(() => store.update(999, { status: 'done' }), '不存在的编号拒绝')
  await expectError(() => store.update(1, { status: 'nope' }), '非法状态拒绝')
  await expectError(() => store.update(1, { content: '  ' }), '改成空正文拒绝')
  const doing = await store.update(1, { status: 'doing' })
  check('状态改为 doing，doneAt=0', doing.status === 'doing' && doing.doneAt === 0)
  const done = await store.update(1, { status: 'done' })
  check('状态改为 done 记 doneAt', done.status === 'done' && done.doneAt > 0)
  const reopened = await store.update(1, { status: 'todo' })
  check('改回 todo 清空 doneAt', reopened.status === 'todo' && reopened.doneAt === 0)
  const edited = await store.update(1, { content: '改过的正文', kind: 'bug', important: false })
  check('可以改正文 / 类型 / 重要', edited.content === '改过的正文' && edited.kind === 'bug' && edited.important === false)

  // 3. 旧数据迁移（title + note → content；有图无标记补标记）
  const legacyDir = join(root, 'data-legacy')
  await mkdir(legacyDir, { recursive: true })
  await writeFile(
    join(legacyDir, 'requests.json'),
    JSON.stringify({
      version: 1,
      nextId: 2,
      items: [
        {
          id: 1,
          pluginId: '@local/task-panel',
          title: '旧标题',
          note: '旧备注',
          kind: 'bug',
          status: 'todo',
          createdAt: 100,
          updatedAt: 100,
          images: [{ file: 'old.png', name: '旧图', mediaType: 'image/png' }],
        },
      ],
      defaultSessions: {
        '@local/task-panel': { sessionId: 'session-a', title: '任务面板会话', workspaceTitle: '插件' },
      },
    }),
  )
  const legacyStore = createStore({ dataDir: legacyDir, profilePackagePath })
  const legacy = await legacyStore.state()
  check('旧 title/note 合并成正文', legacy.items[0]?.content?.startsWith('旧标题\n\n旧备注'), JSON.stringify(legacy.items[0]))
  check('有图无标记时在末尾补 ［图1］', legacy.items[0]?.content === '旧标题\n\n旧备注\n［图1］')
  check('旧数据保留图片', legacy.items[0]?.images?.length === 1)
  check('按插件存的默认会话读出来', legacy.defaultSessions?.['@local/task-panel']?.sessionId === 'session-a')

  // 4. 图片存取
  const saved = await store.saveImage({ mediaType: 'image/png', data: 'data:image/png;base64,' + PNG_BASE64, name: '截图.png' })
  check('存图返回文件信息', saved.file.endsWith('.png') && saved.mediaType === 'image/png' && saved.name === '截图.png')
  const readBack = await store.readImage(saved.file)
  check('读回的图片字节一致', readBack.bytes.equals(Buffer.from(PNG_BASE64, 'base64')) && readBack.mediaType === 'image/png')
  await expectError(() => store.saveImage({ mediaType: 'image/svg+xml', data: PNG_BASE64 }), '不支持的图片类型拒绝')
  await expectError(() => store.readImage('../secret.png'), '非法图片文件名拒绝')

  // 5. 默认会话（按插件各自）
  const ds = await store.setDefaultSession('@local/task-panel', {
    sessionId: 'session-a',
    title: '任务面板会话',
    workspaceTitle: '插件',
  })
  check('设默认会话', ds['@local/task-panel']?.sessionId === 'session-a')
  const ds2 = await store.setDefaultSession('__new__', {
    sessionId: 'session-b',
    title: '别的会话',
    workspaceTitle: '插件',
  })
  check(
    '不同插件各自默认会话',
    ds2['@local/task-panel']?.sessionId === 'session-a' && ds2['__new__']?.sessionId === 'session-b',
  )
  check('state 含各插件默认会话', (await store.state()).defaultSessions['__new__']?.title === '别的会话')
  const cleared = await store.setDefaultSession('@local/task-panel', null)
  check(
    '清除某个插件的默认会话不影响别的插件',
    cleared['@local/task-panel'] === undefined && cleared['__new__']?.sessionId === 'session-b',
  )
  await expectError(() => store.setDefaultSession('', { sessionId: 'x' }), '缺插件 id 拒绝')

  // 6. apply：路由 + AI 工具 + 发到会话 / 会话列表
  const routes = new Map()
  const tools = new Map()
  const disposers = []
  const sent = []
  const fakeServices = {
    webServer: {
      register(route) {
        routes.set(route.path, route.handler)
        return () => {
          routes.delete(route.path)
        }
      },
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => {
          tools.delete(definition.name)
        }
      },
    },
    sessionController: {
      async list() {
        return {
          items: [
            { sessionId: 'session-a', updatedAt: 5000, running: true, blank: false },
            { sessionId: 'session-b', updatedAt: 4000, running: false, blank: false },
            { sessionId: 'session-c', updatedAt: 3000, running: false, blank: true },
            { sessionId: 'session-archived', updatedAt: 2000, running: false, blank: false },
            { sessionId: 'session-sub', updatedAt: 1000, running: false, blank: false, origin: 'subagent' },
          ],
        }
      },
      async prompt(request) {
        sent.push(request)
        return { accepted: true }
      },
    },
    workspaceRegistry: {
      list() {
        return [
          {
            id: 'ws1',
            title: '插件',
            sessionIds: ['session-a', 'session-b', 'session-c', 'session-archived', 'session-sub'],
          },
        ]
      },
    },
    sessionQuery: {
      async readTitleSnapshots(ids) {
        return ids.map((sessionId) => {
          if (sessionId === 'session-a') {
            return { sessionId, status: 'fulfilled', value: { title: { title: '任务面板会话' } } }
          }
          if (sessionId === 'session-b') {
            return { sessionId, status: 'fulfilled', value: { title: { title: '别的会话' } } }
          }
          return { sessionId, status: 'fulfilled', value: { title: { title: '' } } }
        })
      },
    },
  }
  const ctx = {
    get(name) {
      return fakeServices[name]
    },
    inject(services, callback) {
      const scope = {
        get(name) {
          return fakeServices[name]
        },
        effect(fn) {
          const dispose = fn()
          disposers.push(dispose)
        },
      }
      callback(scope)
    },
  }
  const dataDir2 = join(root, 'data2')
  apply(ctx, { dataDir: dataDir2, profilePackage: profilePackagePath })
  check('注册 8 条路由', routes.size === 8, [...routes.keys()].join(','))
  check('注册 4 个工具', tools.size === 4, [...tools.keys()].join(','))

  for (const name of ['plugin_requests_plugins', 'plugin_requests_list', 'plugin_requests_add', 'plugin_requests_update']) {
    const params = tools.get(name)?.parameters
    const props = params?.properties
    const okTop = params !== undefined
      && params.type === 'object'
      && props !== null && typeof props === 'object' && !Array.isArray(props)
      && Array.isArray(params.required)
    check(`工具 ${name} 参数是标准 JSON Schema`, okTop, JSON.stringify(params))
    const noFieldRequired = okTop
      && Object.values(props).every((prop) => prop === null || typeof prop !== 'object' || prop.required === undefined)
    check(`工具 ${name} 字段内没有 required 布尔值`, noFieldRequired)
  }
  const requiredAdd = tools.get('plugin_requests_add').parameters.required
  check('add 必填 plugin、content', requiredAdd.includes('plugin') && requiredAdd.includes('content'))
  const addKindEnum = tools.get('plugin_requests_add').parameters.properties.kind.enum
  check(
    'add 类型枚举含新想法三种',
    ['new-plugin', 'new-idea', 'todo'].every((kind) => addKindEnum.includes(kind)),
  )
  const requiredUpdate = tools.get('plugin_requests_update').parameters.required
  check('update 必填 id', requiredUpdate.includes('id'))

  function makeReq(method, url, body, headers = {}) {
    const base = { method, url, headers: { host: '127.0.0.1:4321', ...headers } }
    if (method === 'GET') return base
    const stream = Readable.from([Buffer.from(JSON.stringify(body === undefined ? {} : body))])
    return Object.assign(stream, base)
  }
  function makeRes() {
    return {
      statusCode: 0,
      headers: {},
      body: null,
      writeHead(status, headers) {
        this.statusCode = status
        this.headers = headers
      },
      end(data) {
        this.body = data === undefined ? Buffer.from('') : Buffer.isBuffer(data) ? data : Buffer.from(String(data))
      },
      json() {
        try {
          return JSON.parse(this.body.toString('utf8'))
        } catch {
          return null
        }
      },
    }
  }
  async function callRoute(path, { method = 'GET', body, params, withHeader = true, headers = {} } = {}) {
    const qs = params ? '?' + new URLSearchParams(params).toString() : ''
    const hdrs = { ...headers }
    if (withHeader) hdrs['x-dsh-client'] = '1'
    const req = makeReq(method, path + qs, body, hdrs)
    const res = makeRes()
    await routes.get(path)(req, res)
    return { status: res.statusCode, body: res.json(), bytes: res.body, headers: res.headers }
  }

  const state0 = await callRoute('/plugin-requests/state')
  check(
    'GET state 200 且列出插件',
    state0.status === 200
      && state0.body?.ok === true
      && state0.body.plugins.length === 3
      && state0.body.defaultSessions !== null
      && Object.keys(state0.body.defaultSessions).length === 0,
  )
  check('state 插件带图标', state0.body.plugins.some((p) => typeof p.icon === 'string' && p.icon.startsWith('data:image/svg+xml;base64,')))

  const noHeader = await callRoute('/plugin-requests/add', {
    method: 'POST',
    body: { plugin: '@local/task-panel', content: 'x' },
    withHeader: false,
  })
  check('写入缺少客户端头 → 403', noHeader.status === 403 && noHeader.body?.ok === false)
  const badHost = await callRoute('/plugin-requests/state', { withHeader: false, headers: { host: 'evil.example:80' } })
  check('非本机 Host → 403', badHost.status === 403)

  const uploaded = await callRoute('/plugin-requests/image', {
    method: 'POST',
    body: { mediaType: 'image/png', data: 'data:image/png;base64,' + PNG_BASE64, name: 'shot.png' },
  })
  check('上传图片成功', uploaded.status === 200 && uploaded.body?.ok === true && uploaded.body.image.file.endsWith('.png'))
  const imageFile = uploaded.body?.image?.file
  const imageGet = await callRoute('/plugin-requests/image', { params: { file: imageFile }, withHeader: false })
  check(
    'GET 图片返回原始字节',
    imageGet.status === 200 && imageGet.bytes?.equals(Buffer.from(PNG_BASE64, 'base64')),
    'status=' + imageGet.status,
  )
  check('GET 图片带正确 content-type', imageGet.headers?.['content-type'] === 'image/png')

  const added = await callRoute('/plugin-requests/add', {
    method: 'POST',
    body: {
      pluginId: '@local/task-panel',
      kind: 'bug',
      content: '界面闪一下\n第二行',
      important: true,
      images: [uploaded.body.image],
    },
  })
  check('add 通过 → 返回记录', added.status === 200 && added.body?.ok === true && added.body.item.id === 1, JSON.stringify(added.body))
  check('记录带正文与图片', added.body?.item?.content === '界面闪一下\n第二行' && added.body?.item?.images?.length === 1)

  const badAdd = await callRoute('/plugin-requests/add', { method: 'POST', body: { plugin: '@local/task-panel', content: '' } })
  check('add 空正文 → 400', badAdd.status === 400 && badAdd.body?.ok === false)

  const sessionsOut = await callRoute('/plugin-requests/sessions')
  const sessionIds = (sessionsOut.body?.sessions || []).map((row) => row.sessionId)
  check('会话列表读到了', sessionsOut.status === 200 && sessionsOut.body?.ok === true, JSON.stringify(sessionsOut.body))
  check(
    '会话列表过滤空会话 / 子会话 / 已删除',
    sessionIds.length === 2 && sessionIds.includes('session-a') && sessionIds.includes('session-b'),
    sessionIds.join(','),
  )
  check(
    '会话带工作区与标题',
    sessionsOut.body?.sessions?.find((row) => row.sessionId === 'session-a')?.title === '任务面板会话'
      && sessionsOut.body?.sessions?.find((row) => row.sessionId === 'session-a')?.workspaceTitle === '插件',
  )

  const setDefaultOut = await callRoute('/plugin-requests/default-session', {
    method: 'POST',
    body: { pluginId: '@local/task-panel', sessionId: 'session-a', title: '任务面板会话', workspaceTitle: '插件' },
  })
  check(
    '设置默认会话路由（按插件）',
    setDefaultOut.status === 200 && setDefaultOut.body?.defaultSessions?.['@local/task-panel']?.sessionId === 'session-a',
  )
  const setDefaultNewOut = await callRoute('/plugin-requests/default-session', {
    method: 'POST',
    body: { pluginId: '__new__', sessionId: 'session-b', title: '别的会话', workspaceTitle: '插件' },
  })
  check(
    '不同插件默认会话互不影响',
    setDefaultNewOut.status === 200
      && setDefaultNewOut.body?.defaultSessions?.['@local/task-panel']?.sessionId === 'session-a'
      && setDefaultNewOut.body?.defaultSessions?.['__new__']?.sessionId === 'session-b',
  )
  const noPlugin = await callRoute('/plugin-requests/default-session', {
    method: 'POST',
    body: { sessionId: 'session-a' },
  })
  check('默认会话缺 pluginId → 400', noPlugin.status === 400)
  const clearDefaultOut = await callRoute('/plugin-requests/default-session', {
    method: 'POST',
    body: { pluginId: '@local/task-panel', clear: true },
  })
  check(
    '清除某个插件的默认会话',
    clearDefaultOut.status === 200
      && clearDefaultOut.body?.defaultSessions?.['@local/task-panel'] === undefined
      && clearDefaultOut.body?.defaultSessions?.['__new__']?.sessionId === 'session-b',
  )
  await callRoute('/plugin-requests/default-session', { method: 'POST', body: { pluginId: '__new__', clear: true } })

  const sendOut = await callRoute('/plugin-requests/send', {
    method: 'POST',
    body: { id: 1, sessionId: 'session-a' },
  })
  check('发送到会话成功', sendOut.status === 200 && sendOut.body?.ok === true, JSON.stringify(sendOut.body))
  const sentReq = sent[0]
  check('发送调用 sessionController.prompt', sentReq?.sessionId === 'session-a' && sentReq?.mode === 'queue')
  const sentText = sentReq?.content?.find((part) => part.type === 'text')?.text || ''
  check('发送文本带插件中文名与编号', sentText.includes('【插件需求箱 #1】') && sentText.includes('任务面板') && sentText.includes('界面闪一下'))
  check('发送文本保留换行正文', sentText.includes('界面闪一下\n第二行'))
  check('发送文本带图片标记 ［图1］', sentText.includes('［图1］'))
  check(
    '发送文本末尾带默认两步提醒',
    sentText.includes(
      '先复述你对这条需求的理解，等我确认后再动手修改；修改完成后问我是否要提交；等我确认提交并完成后，把插件需求箱里的这条需求（#1）状态改成已完成。',
    ),
  )
  check('默认提醒在消息最末尾', sentText.trim().endsWith('状态改成已完成。'))
  const sentImage = sentReq?.content?.find((part) => part.type === 'image')
  check('附图一起发送', sentImage?.mediaType === 'image/png' && sentImage?.data === PNG_BASE64)
  check('发送后自动标成处理中', sendOut.body?.item?.status === 'doing')
  const stateAfterSend = await callRoute('/plugin-requests/state')
  check('处理中已落盘', stateAfterSend.body?.items?.find((it) => it.id === 1)?.status === 'doing')

  const updated = await callRoute('/plugin-requests/update', {
    method: 'POST',
    body: { id: 1, content: '改好了', status: 'done', important: false },
  })
  check('update 改正文与状态', updated.status === 200 && updated.body?.item?.content === '改好了' && updated.body?.item?.status === 'done')

  // AI 工具
  const pluginsOut = await tools.get('plugin_requests_plugins').execute({})
  check('工具 plugins 输出中文名与 id', pluginsOut.includes('任务面板') && pluginsOut.includes('@local/task-panel'))
  const addOut = await tools.get('plugin_requests_add').execute({ plugin: '任务面板', kind: 'feature', content: 'AI 记的\n第二行' })
  const aiIdMatch = /#(\d+)/.exec(addOut)
  const aiId = aiIdMatch ? aiIdMatch[1] : '2'
  check('工具 add 用中文插件名并返回编号', addOut.includes('已记下 #') && addOut.includes('任务面板'), addOut)
  const listOut = await tools.get('plugin_requests_list').execute({ plugin: '任务面板' })
  check('工具 list 含正文', listOut.includes('AI 记的') && listOut.includes('第二行'))
  const updOut = await tools.get('plugin_requests_update').execute({ id: aiId, status: 'done', content: 'AI 改完的' })
  check('工具 update 改状态与正文', updOut.includes('已完成') && updOut.includes('AI 改完的'))
  const list2 = await tools.get('plugin_requests_list').execute({ plugin: '任务面板' })
  check('工具 list 默认不列已完成的', !list2.includes('AI 改完的'))
  const listAll = await tools.get('plugin_requests_list').execute({ plugin: 'task-panel', status: 'all' })
  check('工具 list 支持短名 + all', listAll.includes('AI 改完的'))
  const newGroupOut = await tools
    .get('plugin_requests_add')
    .execute({ plugin: '新想法', kind: 'new-plugin', content: '一个新插件点子' })
  check(
    '工具 add 支持分组中文名和 new-plugin',
    newGroupOut.includes('已记下 #') && newGroupOut.includes('新想法') && newGroupOut.includes('新插件'),
    newGroupOut,
  )
  const newList = await tools.get('plugin_requests_list').execute({ plugin: 'new', status: 'all' })
  check('工具 list 新想法分组标题', newList.includes('【新想法】') && newList.includes('一个新插件点子'))
  let badErr = null
  try {
    await tools.get('plugin_requests_add').execute({ plugin: '没这个插件', content: 'x' })
  } catch (err) {
    badErr = err
  }
  check('工具 add 未知插件报错', badErr !== null)
  let missPlugin = null
  try {
    await tools.get('plugin_requests_add').execute({ content: 'x' })
  } catch (err) {
    missPlugin = err
  }
  check('工具 add 缺 plugin 报错', missPlugin !== null && String(missPlugin.message).includes('plugin'))
  let missContent = null
  try {
    await tools.get('plugin_requests_add').execute({ plugin: 'new' })
  } catch (err) {
    missContent = err
  }
  check('工具 add 缺 content 报错', missContent !== null && String(missContent.message).includes('content'))
  let missId = null
  try {
    await tools.get('plugin_requests_update').execute({ status: 'done' })
  } catch (err) {
    missId = err
  }
  check('工具 update 缺 id 报错', missId !== null && String(missId.message).includes('id'))

  const del = await callRoute('/plugin-requests/delete', { method: 'POST', body: { id: 1 } })
  check('delete 成功', del.status === 200 && del.body?.ok === true)
  const afterDel = await callRoute('/plugin-requests/state')
  check('删除后记录没了', !(afterDel.body?.items || []).some((it) => it.id === 1))

  for (const dispose of disposers) {
    try {
      if (typeof dispose === 'function') dispose()
    } catch {
      // 忽略
    }
  }
  check('卸载后路由/工具清空', routes.size === 0 && tools.size === 0)
} finally {
  if (oldDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = oldDshHome
  await rm(root, { recursive: true, force: true })
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`)
if (fail > 0) process.exitCode = 1
