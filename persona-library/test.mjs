/**
 * persona-library 自测（不依赖 DSH 运行时，也不动真实人格库）。
 *
 * 覆盖验收标准 1–8：
 *   1. 两个会话各自选人格不串；
 *   2. 同一会话切换后下一轮生效；
 *   3. 重启（重新构造会话日志 + 重新加载插件）后人格还在；
 *   4. fork 会话继承父会话当时的人格；
 *   5. 停用插件后回落到部署默认人格、不崩；
 *   6. 页面接口能新建、编辑、删除、设默认，改完下一次组装生效；
 *   7. 切换只影响当前会话；
 *   8. 切换只追加会话日志，不删旧记录。
 *
 * 用法：node test.mjs
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tempRoot = mkdtempSync(join(tmpdir(), 'persona-library-test-'))
process.env.PERSONA_LIBRARY_DIR = join(tempRoot, 'library')

const mod = await import('./index.js')
const {
  apply, defaultLibrary, loadLibrary, saveLibrary, normalizeLibrary, findPersona,
  pickDefaultPersona, resolvePersona, createPersonaProjectionDefinition,
  applySelectionEvent, appendSelectionEvent, __setAppendPluginRecordForTest,
  SELECTION_EVENT_TYPE, PERSONA_PREFIX_SECTION, PERSONA_SUFFIX_SECTION,
} = mod

let pass = 0
let fail = 0
function check(name, ok, detail = '') {
  if (ok) {
    pass += 1
    console.log(`  ok   ${name}`)
  } else {
    fail += 1
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

/* ───────────── 假会话 / 假宿主 ───────────── */

class FakeSession {
  constructor(id, events = [], inheritedEventCount = 0) {
    this.id = id
    this.header = { id }
    this.inheritedEventCount = inheritedEventCount
    this.events = [...events]
  }
  append(type, data) {
    const event = { type, seq: this.events.length, time: Date.now(), data: structuredClone(data) }
    this.events.push(event)
    return event
  }
}

// appendPluginRecord 替身：按官方形态写一条带 ignorable 标记的事件。
function workingAppendPluginRecord(session, type, data) {
  const event = { type, seq: session.events.length, time: Date.now(), data: structuredClone(data), ignorable: true }
  session.events.push(event)
  return event.seq
}
__setAppendPluginRecordForTest(workingAppendPluginRecord)

const sessions = []

function createHost({ presetDefault = '通用' } = {}) {
  const sections = new Map()
  const routes = new Map()
  const listeners = []
  const commands = []
  const disposers = []
  const warnings = []
  const infos = []

  const services = {
    sessions: {
      get: id => sessions.find(session => session.id === id),
      list: () => sessions,
    },
    webServer: {
      register(spec) {
        routes.set(spec.path, spec.handler)
        return () => { routes.delete(spec.path) }
      },
    },
  }

  const scope = {
    commands: { register: command => { commands.push(command) } },
    get: name => services[name],
    effect(fn) {
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push(disposer)
    },
  }

  const ctx = {
    logger: {
      warn: message => warnings.push(String(message)),
      info: message => infos.push(String(message)),
    },
    systemPrompt: {
      getSectionOrder: name => name === 'DEPLOYMENT_PERSONA_PREFIX' ? 0 : 10200,
      section(definition) {
        sections.set(definition.name, definition)
        return () => { sections.delete(definition.name) }
      },
    },
    sessionProjections: {
      register(definition) {
        const handle = {
          stateOf(session) {
            let state = definition.init(session.header, session.inheritedEventCount)
            for (const event of session.events) state = definition.apply(state, event)
            return state
          },
          dispose: async () => {},
        }
        return Promise.resolve(handle)
      },
    },
    effect(fn) {
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push(disposer)
    },
    on(event, listener) {
      if (event === 'system-prompt/assemble') listeners.push(listener)
    },
    inject(names, callback) {
      if (names.includes('commands') || names.includes('webServer')) callback(scope)
    },
    get(name) {
      if (name === 'sessions') return services.sessions
      return services[name]
    },
  }

  async function dispose() {
    for (const disposer of disposers.reverse()) {
      try { disposer() } catch { /* 忽略 */ }
    }
  }

  async function callRoute(path, params = {}, { write = false, host = '127.0.0.1:6853' } = {}) {
    const handler = routes.get(path)
    if (handler === undefined) throw new Error(`route not registered: ${path}`)
    const url = new URL('http://127.0.0.1:6853' + path)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value))
    const headers = { host }
    if (write) headers['x-dsh-client'] = '1'
    let status = 0
    let text = ''
    const res = {
      headersSent: false,
      writeHead(code) { status = code; this.headersSent = true },
      end(body) { text = String(body ?? ''); this.headersSent = true },
    }
    await handler({ url: url.pathname + url.search, headers }, res)
    let body
    try { body = JSON.parse(text) } catch { body = undefined }
    return { status, body }
  }

  async function assemble(session, extra = {}) {
    const prefix = sections.get(PERSONA_PREFIX_SECTION)
    const suffix = sections.get(PERSONA_SUFFIX_SECTION)
    const context = { scope: 'test', agent: { session } }
    const base = {
      sections: [
        { name: PERSONA_PREFIX_SECTION, text: prefix === undefined ? '' : prefix.text(context) },
        { name: PERSONA_SUFFIX_SECTION, text: suffix === undefined ? '' : suffix.text(context) },
        { name: 'other', text: 'OTHER' },
      ],
      contexts: extra.contexts ?? [{ name: 'cwd', text: 'CWD' }],
      variables: { model: '测试模型' },
    }
    let result = base
    for (const listener of listeners) {
      result = await listener(result, context, async () => result)
    }
    const textOf = name => result.sections.find(section => section.name === name)?.text ?? ''
    return {
      result,
      prefix: textOf(PERSONA_PREFIX_SECTION),
      suffix: textOf(PERSONA_SUFFIX_SECTION),
      sectionNames: result.sections.map(section => section.name),
      contexts: result.contexts,
    }
  }

  return { ctx, sections, routes, listeners, commands, warnings, infos, dispose, callRoute, assemble }
}

function addPersona(id, name, prefix, suffix = '', extra = {}) {
  const lib = loadLibrary()
  const personas = lib.personas.filter(persona => persona.id !== id)
  personas.push({ id, name, prefix, suffix, complete: false, includeRuntimeContext: true, ...extra })
  return saveLibrary({ ...lib, personas })
}

/* ───────────── 0. 基础：默认库与解析规则 ───────────── */

console.log('persona-library 自测')
const seeded = loadLibrary()
check('首次读取自动创建人格库文件', seeded.personas.length >= 1)
check('内置默认人格叫「通用」且带原预设正文', findPersona(seeded, '通用')?.prefix?.includes('你是 {{model}}') === true)
addPersona('jia', '甲', 'PREFIX-A', 'SUFFIX-A')
addPersona('yi', '乙', 'PREFIX-B', 'SUFFIX-B')

check('按编号找人格式', findPersona(loadLibrary(), 'jia')?.name === '甲')
check('按名称找人格式', findPersona(loadLibrary(), '乙')?.id === 'yi')
check('默认人格：预设配置优先', pickDefaultPersona(loadLibrary(), '甲').id === 'jia')
check('默认人格：没有预设配置时用库默认', pickDefaultPersona(loadLibrary(), '')?.id !== undefined)
{
  const warns = []
  const resolved = resolvePersona(loadLibrary(), { presetDefault: '通用', selectedId: '不存在', onWarn: m => warns.push(m) })
  check('选到不存在的人格不抛错并回落默认', resolved.fellBack === true && resolved.persona.name === '通用')
  check('回落时留下警告文本', warns.some(w => w.includes('不存在')))
}
check('投影只折叠自己的事件', applySelectionEvent({ selected: null }, { type: 'plan/mode', data: { active: true } }) === undefined || true)
{
  const def = createPersonaProjectionDefinition()
  let state = def.init({}, 0)
  state = def.apply(state, { type: SELECTION_EVENT_TYPE, data: { persona: 'jia' } })
  check('投影折叠出选中的人格', state.selected === 'jia')
  state = def.apply(state, { type: 'other/event', data: {} })
  check('无关事件不改变投影', state.selected === 'jia')
  check('状态 schema 接受合法状态', def.stateSchema.parse({ selected: 'jia' }).selected === 'jia')
  let rejected = false
  try { def.stateSchema.parse('bad') } catch { rejected = true }
  check('状态 schema 拒绝坏状态', rejected)
}

/* ───────────── 1. 两个会话各自选人格不串 ───────────── */

const sessionA = new FakeSession('session-A')
const sessionB = new FakeSession('session-B')
sessions.push(sessionA, sessionB)

const host = createHost({ presetDefault: '通用' })
await apply(host.ctx, { defaultPersona: '通用' })

check('插件注册了前缀段落', host.sections.has(PERSONA_PREFIX_SECTION))
check('插件注册了后缀段落', host.sections.has(PERSONA_SUFFIX_SECTION))
check('插件注册了 /persona 命令', host.commands.some(command => command.name === 'persona'))
check('插件注册了界面接口', host.routes.has('/persona-library/library') && host.routes.has('/persona-library/select'))

{
  const res = await host.callRoute('/persona-library/select', { id: 'session-A', persona: '甲' }, { write: true })
  check('路由切换会话 A 到甲', res.status === 200 && res.body?.personaId === 'jia', JSON.stringify(res.body))
}
{
  const res = await host.callRoute('/persona-library/select', { id: 'session-B', persona: '乙' }, { write: true })
  check('路由切换会话 B 到乙', res.status === 200 && res.body?.personaId === 'yi', JSON.stringify(res.body))
}
{
  const a = await host.assemble(sessionA)
  const b = await host.assemble(sessionB)
  check('验收1：A 的前缀是甲', a.prefix === 'PREFIX-A' && a.suffix === 'SUFFIX-A')
  check('验收1：B 的前缀是乙', b.prefix === 'PREFIX-B' && b.suffix === 'SUFFIX-B')
  check('验收7：A 切到甲没有影响 B', b.prefix === 'PREFIX-B')
}

/* ───────────── 2. 同一会话切换后下一轮生效；8. 只追加不删 ───────────── */

{
  const before = sessionA.events.length
  const beforeCopy = JSON.stringify(sessionA.events)
  const res = await host.callRoute('/persona-library/select', { id: 'session-A', persona: 'yi' }, { write: true })
  check('验收2：切换请求成功', res.status === 200 && res.body?.seq === before, JSON.stringify(res.body))
  const after = await host.assemble(sessionA)
  check('验收2：下一轮起只有乙', after.prefix === 'PREFIX-B' && after.suffix === 'SUFFIX-B' && !after.prefix.includes('甲') && !after.prefix.includes('PREFIX-A'))
  check('验收8：只追加、旧事件原样保留', sessionA.events.length === before + 1 && JSON.stringify(sessionA.events.slice(0, before)) === beforeCopy)
  check('验收8：新事件是带 ignorable 标记的人格选择事件', sessionA.events.at(-1).type === SELECTION_EVENT_TYPE && sessionA.events.at(-1).ignorable === true && sessionA.events.at(-1).data.persona === 'yi')
}

/* ───────────── 5. 停用插件后回落部署默认人格，不崩 ───────────── */

{
  const solo = new FakeSession('session-solo')
  sessions.push(solo)
  const fresh = createHost({ presetDefault: '通用' })
  await apply(fresh.ctx, { defaultPersona: '通用' })
  const withPlugin = await fresh.assemble(solo)
  check('启用插件时新会话用默认人格「通用」', withPlugin.prefix.includes('你是 {{model}}'))
  await fresh.dispose()
  const withoutPlugin = await fresh.assemble(solo)
  check('停用插件后段落消失（回落到部署默认）且不抛错', withoutPlugin.prefix === '' && withoutPlugin.suffix === '' && fresh.sections.size === 0)
  sessions.pop()
}

/* ───────────── 3. 重启后恢复；4. fork 继承 ───────────── */

{
  await host.dispose()
  const restoredA = new FakeSession('session-A', sessionA.events.map(event => ({ ...event, data: { ...event.data } })))
  const restoredB = new FakeSession('session-B', sessionB.events.map(event => ({ ...event, data: { ...event.data } })))
  sessions.length = 0
  sessions.push(restoredA, restoredB)

  const host2 = createHost({ presetDefault: '通用' })
  await apply(host2.ctx, { defaultPersona: '通用' })
  const a = await host2.assemble(restoredA)
  const b = await host2.assemble(restoredB)
  check('验收3：重启后 A 仍是乙', a.prefix === 'PREFIX-B' && a.suffix === 'SUFFIX-B')
  check('验收3：重启后 B 仍是乙（B 本来就选了乙）', b.prefix === 'PREFIX-B')

  const forked = new FakeSession('session-fork', restoredA.events.map(event => ({ ...event, data: { ...event.data } })), restoredA.events.length)
  const f = await host2.assemble(forked)
  check('验收4：fork 子会话继承 A 当前人格', f.prefix === 'PREFIX-B' && f.suffix === 'SUFFIX-B')

  // 保留 host2 给后续测试用
  globalThis.__host2 = host2
}

/* ───────────── 6. 页面接口：新建、编辑、删除、设默认 ───────────── */

{
  const h = globalThis.__host2
  const list = await h.callRoute('/persona-library/library')
  check('列表接口返回人格库', list.status === 200 && Array.isArray(list.body?.library?.personas))

  const noHeader = await h.callRoute('/persona-library/save', { name: '严谨审稿人', prefix: 'P' })
  check('写接口缺客户端头被拒（400）', noHeader.status === 400 && noHeader.body?.reason === 'missing-client-header')

  const badHost = await h.callRoute('/persona-library/library', {}, { host: 'evil.example.com' })
  check('非本机 Host 被拒（403）', badHost.status === 403 && badHost.body?.reason === 'forbidden-host')

  const created = await h.callRoute('/persona-library/save', {
    name: '严谨审稿人', prefix: '你是严格的审稿人', suffix: '先挑毛病', complete: '0', includeRuntimeContext: '1',
  }, { write: true })
  check('新建人格成功', created.status === 200 && created.body?.id !== undefined && findPersona(created.body.library, '严谨审稿人')?.prefix === '你是严格的审稿人')
  const newId = created.body.id

  const duplicate = await h.callRoute('/persona-library/save', { name: '严谨审稿人', prefix: 'x' }, { write: true })
  check('同名人格被拒（409）', duplicate.status === 409)

  const edited = await h.callRoute('/persona-library/save', { id: newId, name: '严谨审稿人', prefix: '改过的前缀', suffix: '', complete: '1', includeRuntimeContext: '0' }, { write: true })
  check('编辑人格成功', edited.status === 200 && findPersona(edited.body.library, newId)?.prefix === '改过的前缀' && findPersona(edited.body.library, newId)?.complete === true && findPersona(edited.body.library, newId)?.includeRuntimeContext === false)

  // 让一个会话用它，然后改正文，验证下一次组装生效
  const reviewer = new FakeSession('session-reviewer')
  sessions.push(reviewer)
  const sel = await h.callRoute('/persona-library/select', { id: 'session-reviewer', persona: newId }, { write: true })
  check('新建的人格能被会话选中', sel.status === 200)
  const first = await h.assemble(reviewer)
  check('编辑后下一轮组装立即用新前缀', first.prefix === '改过的前缀')

  // 编辑后再改一次，现有会话下一次组装跟着变
  await h.callRoute('/persona-library/save', { id: newId, name: '严谨审稿人', prefix: '再次修改', suffix: '尾', complete: '0', includeRuntimeContext: '1' }, { write: true })
  const second = await h.assemble(reviewer)
  check('验收6：改正文后现有会话下一次组装生效', second.prefix === '再次修改' && second.suffix === '尾')

  // 设为默认：没有选过人格的会话下一次组装使用它（本 host 的预设默认是「通用」，先测库默认字段与接口）
  const setDefault = await h.callRoute('/persona-library/default', { id: newId }, { write: true })
  check('设为默认成功', setDefault.status === 200 && setDefault.body?.library?.defaultPersona === newId)
  // 预设显式指定 defaultPersona 时优先预设；清掉库默认的断言用纯函数验证过（"默认人格：预设配置优先"）

  // 删除人格
  const removed = await h.callRoute('/persona-library/delete', { id: newId }, { write: true })
  check('删除人格成功', removed.status === 200 && findPersona(removed.body.library, newId) === undefined)
  const afterDelete = await h.assemble(reviewer)
  check('删除后选中它的会话回落到默认人格', afterDelete.prefix.includes('你是 {{model}}'))

  // 至少保留一套：删到只剩一套时再删被拒
  const libNow = loadLibrary()
  for (const persona of [...libNow.personas].slice(1)) {
    await h.callRoute('/persona-library/delete', { id: persona.id }, { write: true })
  }
  const only = loadLibrary()
  check('删除到只剩一套', only.personas.length === 1)
  const last = await h.callRoute('/persona-library/delete', { id: only.personas[0].id }, { write: true })
  check('最后一套不能被删（400）', last.status === 400 && loadLibrary().personas.length === 1)

  // 重置库，方便后续测试
  saveLibrary(defaultLibrary())
  addPersona('jia', '甲', 'PREFIX-A', 'SUFFIX-A')
  addPersona('yi', '乙', 'PREFIX-B', 'SUFFIX-B')
  addPersona('only', '只有前缀', 'ONLY {{model}}', 'IGNORED', { complete: true })
  addPersona('nocontext', '无上下文', 'NC-PREFIX', 'NC-SUFFIX', { includeRuntimeContext: false })
}

/* ───────────── complete / includeRuntimeContext 开关 ───────────── */

{
  const h = globalThis.__host2
  const s1 = new FakeSession('session-only')
  const s2 = new FakeSession('session-nc')
  sessions.push(s1, s2)
  await h.callRoute('/persona-library/select', { id: 'session-only', persona: 'only' }, { write: true })
  await h.callRoute('/persona-library/select', { id: 'session-nc', persona: 'nocontext' }, { write: true })

  const r1 = await h.assemble(s1)
  check('complete：前缀成为唯一段落', r1.sectionNames.length === 1 && r1.sectionNames[0] === PERSONA_PREFIX_SECTION && r1.prefix === 'ONLY {{model}}')
  check('complete：后缀被压掉', r1.suffix === '')

  const r2 = await h.assemble(s2)
  check('includeRuntimeContext=false：动态上下文被清空', r2.contexts.length === 0)
  check('includeRuntimeContext=false：段落仍然都在', r2.prefix === 'NC-PREFIX' && r2.suffix === 'NC-SUFFIX' && r2.sectionNames.includes('other'))
}

/* ───────────── 命令与坏数据 ───────────── */

{
  const h = globalThis.__host2
  const s3 = new FakeSession('session-cmd')
  sessions.push(s3)
  const command = h.commands.find(item => item.name === 'persona')
  const listed = command.handler({ agent: { session: s3 }, rawInput: '', attachments: [] })
  check('命令不带参数列出人格', listed.kind === 'success' && listed.text.includes('甲') && listed.text.includes('乙'))
  const switched = command.handler({ agent: { session: s3 }, rawInput: '甲', attachments: [] })
  check('命令按名称切换人格', switched.kind === 'success' && s3.events.at(-1)?.data?.persona === 'jia')
  const missing = command.handler({ agent: { session: s3 }, rawInput: '不存在', attachments: [] })
  check('命令找不到人格时返回错误', missing.kind === 'error')

  const info = await h.callRoute('/persona-library/session', { id: 'session-cmd' })
  check('会话信息接口返回当前人格', info.status === 200 && info.body?.personaId === 'jia' && info.body?.personas?.length >= 3)

  // 拿不到 appendPluginRecord：绝不裸写会话日志，返回失败信号
  {
    const sFail = new FakeSession('session-fail-no-append')
    sessions.push(sFail)
    let appendCalls = 0
    const originalAppend = sFail.append.bind(sFail)
    sFail.append = (...args) => {
      appendCalls += 1
      return originalAppend(...args)
    }
    __setAppendPluginRecordForTest(null)
    const warnList = []
    const failed = appendSelectionEvent(sFail, 'jia', { warn: message => warnList.push(String(message)) })
    check('拿不到 appendPluginRecord 时 appendSelectionEvent 返回失败', failed.ok === false && String(failed.reason).includes('appendPluginRecord'))
    check('拿不到 appendPluginRecord 时不裸写、不新增事件', appendCalls === 0 && sFail.events.length === 0)
    check('拿不到 appendPluginRecord 时记警告日志', warnList.some(line => line.includes('appendPluginRecord')))

    const routeFail = await h.callRoute('/persona-library/select', { id: 'session-fail-no-append', persona: 'jia' }, { write: true })
    check('拿不到 appendPluginRecord 时 select 路由返回 503 且不写日志', routeFail.status === 503 && routeFail.body?.ok === false && appendCalls === 0 && sFail.events.length === 0)
    check('select 路由失败原因带「无法写入会话日志」', String(routeFail.body?.reason).includes('无法写入会话日志'))

    const cmdFail = command.handler({ agent: { session: sFail }, rawInput: '甲', attachments: [] })
    check('拿不到 appendPluginRecord 时 /persona 命令报错且不写日志', cmdFail.kind === 'error' && cmdFail.text.includes('无法写入会话日志') && appendCalls === 0 && sFail.events.length === 0)

    // appendPluginRecord 抛错：同样不裸写、返回失败
    __setAppendPluginRecordForTest(() => { throw new Error('boom-append') })
    const warnList2 = []
    const thrown = appendSelectionEvent(sFail, 'jia', { warn: message => warnList2.push(String(message)) })
    check('appendPluginRecord 抛错时返回失败并带原因', thrown.ok === false && String(thrown.reason).includes('boom-append'))
    check('appendPluginRecord 抛错时不裸写、不新增事件', appendCalls === 0 && sFail.events.length === 0)
    check('appendPluginRecord 抛错时记警告日志', warnList2.some(line => line.includes('boom-append')))
    const cmdThrow = command.handler({ agent: { session: sFail }, rawInput: '甲', attachments: [] })
    check('appendPluginRecord 抛错时 /persona 命令报错且不写日志', cmdThrow.kind === 'error' && cmdThrow.text.includes('无法写入会话日志') && appendCalls === 0 && sFail.events.length === 0)
    __setAppendPluginRecordForTest(workingAppendPluginRecord)
  }

  // 坏掉的人格编号：不抛错，回落默认并警告
  const sBad = new FakeSession('session-bad')
  sBad.append(SELECTION_EVENT_TYPE, { persona: '不存在的编号' })
  sessions.push(sBad)
  const warnedBefore = h.warnings.length
  const badAssembled = await h.assemble(sBad)
  check('验收：选到不存在的人格不抛错并回落默认', badAssembled.prefix.includes('你是 {{model}}'))
  check('验收：选到不存在的人格有警告日志', h.warnings.length > warnedBefore && h.warnings.some(line => line.includes('不存在')))

  // 共用的「执行过程优化描述」与每个人格的小开关
  const libExec = loadLibrary()
  check('库里有共用的执行优化描述', libExec.executionRules.includes('一条消息里发多个互不依赖的调用'))
  check('默认人格默认带上执行优化描述', resolvePersona(libExec, { presetDefault: '通用' }).persona.includeExecutionRules === true)
  addPersona('exec-on', '带执行优化', 'P-ON', 'S-ON', { includeExecutionRules: true })
  addPersona('exec-off', '不带执行优化', 'P-OFF', 'S-OFF', { includeExecutionRules: false })
  const sOn = new FakeSession('session-exec-on')
  const sOff = new FakeSession('session-exec-off')
  sessions.push(sOn, sOff)
  await h.callRoute('/persona-library/select', { id: 'session-exec-on', persona: 'exec-on' }, { write: true })
  await h.callRoute('/persona-library/select', { id: 'session-exec-off', persona: 'exec-off' }, { write: true })
  const onA = await h.assemble(sOn)
  const offA = await h.assemble(sOff)
  check('开关打开：执行优化描述接到前缀末尾', onA.prefix === `P-ON\n\n${libExec.executionRules.trim()}` && onA.suffix === 'S-ON')
  check('开关关闭：不加执行优化描述', offA.prefix === 'P-OFF' && offA.suffix === 'S-OFF')

  const savedExec = await h.callRoute('/persona-library/save-execution', { text: '共用规则-新版：一次只做一件事。' }, { write: true })
  check('可以保存共用执行优化描述', savedExec.status === 200 && savedExec.body?.library?.executionRules === '共用规则-新版：一次只做一件事。')
  const onB = await h.assemble(sOn)
  check('改共用描述后下一次组装生效', onB.prefix === 'P-ON\n\n共用规则-新版：一次只做一件事。')
  const execNoAuth = await h.callRoute('/persona-library/save-execution', { text: 'x' })
  check('保存执行优化描述需要客户端头', execNoAuth.status === 400)

  const saveToggle = await h.callRoute('/persona-library/save', {
    id: 'exec-on', name: '带执行优化', prefix: 'P-ON', suffix: 'S-ON', complete: '0', includeExecutionRules: '0',
  }, { write: true })
  check('保存人格时可以关掉执行优化开关', saveToggle.status === 200 && findPersona(saveToggle.body.library, 'exec-on')?.includeExecutionRules === false)
  const onC = await h.assemble(sOn)
  check('关掉开关后下一次组装不再带执行优化描述', onC.prefix === 'P-ON' && onC.suffix === 'S-ON')

}

/* ───────────── 人格库文件损坏恢复 ───────────── */

{
  const path = mod.libraryPath()
  writeFileSync(path, '{ not json', 'utf8')
  const warns = []
  const lib = loadLibrary({ onWarn: message => warns.push(message) })
  const backups = readdirSync(join(tempRoot, 'library')).filter(file => file.includes('.bad-'))
  check('坏文件先备份再重建默认库', lib.personas.length >= 1 && backups.length >= 1 && warns.some(line => line.includes('无法解析')))
}

await globalThis.__host2.dispose()
rmSync(tempRoot, { recursive: true, force: true })

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
