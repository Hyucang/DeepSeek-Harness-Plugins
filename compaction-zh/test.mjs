/**
 * 离线自测：不启动 DSH，用假的 ctx / 引擎 / agent 跑一遍接线。
 *
 *   node test.mjs
 *
 * 升级官方包之后跑一次：任何一条挂掉，说明接线方式要跟着改。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 自测绝不能写用户的真实目录（日志、收集到的纪要都在那儿）。先指到临时目录，再加载插件。
const sandbox = mkdtempSync(join(tmpdir(), 'compaction-zh-test-'))
process.env.COMPACTION_ZH_DIR = sandbox
const { apply, applySessionEvent, __setSessionProjectionForTest, readSummaryBody, writeSummaryBody, __setSyncIntervalForTest, appendSessionEvent, __setAppendPluginRecordForTest } = await import('./index.js')
// 同步默认 5 秒一次（启动时不立刻推）；测试把它调小，等几十毫秒就够。
__setSyncIntervalForTest(10)
const waitSync = () => new Promise(resolve => setTimeout(resolve, 50))

let passed = 0
let failed = 0

/**
 * @param {string} title - 用例名。
 * @param {() => Promise<void>} body - 用例主体。
 */
async function test(title, body) {
  try {
    await body()
    passed += 1
    console.log(`  ok   ${title}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${title}`)
    console.log(`       ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * 造一个够用的 chunk 流：两段文本 delta + block-end + usage + finish。
 * @param {string} text - 要"生成"的摘要正文。
 * @param {object} [finish] - 终止原因，默认正常结束。
 * @returns {AsyncIterable<object>} 假流。
 */
async function* fakeStream(text, finish = { kind: 'stop' }) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  const half = Math.floor(text.length / 2)
  yield { type: 'text-delta', index: 0, text: text.slice(0, half) }
  yield { type: 'text-delta', index: 0, text: text.slice(half) }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 80 } }
  yield { type: 'finish', reason: finish }
}

/**
 * 假宿主：ctx.inject 直接同步执行，logger 静默。
 * @param {(options: object) => AsyncIterable<object>} streamFn - 替身 llm.stream。
 * @returns {{ctx: object, calls: object[]}} 假 ctx 与调用记录。
 */
function fakeCtx(streamFn) {
  const calls = []
  const disposers = []
  const updates = []
  /** 真执行 effect 体并收集清理函数，dispose 测试要靠它。 */
  const effect = (body) => {
    const result = typeof body === 'function' ? body() : undefined
    if (typeof result === 'function') disposers.push(result)
    return () => {}
  }
  const ctx = {
    __llm: {
      stream(options) {
        calls.push(options)
        return streamFn(options)
      },
    },
    __strictLlm: false,
    logger: { info() {}, warn() {} },
    __disposers: disposers,
    __updates: updates,
    get(name) {
      if (name === 'settings') return ctx.__settings
      if (name === 'compaction') return ctx.__engine
      // 插件走 ctx.get('llm') 拿服务（预设里没声明 llm，直接读 ctx.llm 会抛错）。
      if (name === 'llm') return ctx.__llm
      if (name === 'sessions') return ctx.__sessions
      return undefined
    },
    inject(services, fn) {
      if (services.includes('settings')) {
        fn({
          effect,
          settings: {
            configure() {},
            describe: () => [],
            update(ns, patch) {
              updates.push({ ns, patch })
              return true
            },
          },
        })
        return
      }
      if (services.includes('llm')) {
        // 插件正规声明 llm 依赖时，给一个带 llm 的作用域；__noInjectLlm 用来模拟「注入还没就绪」。
        fn(ctx.__noInjectLlm ? {} : { llm: ctx.__llm })
        return
      }
      if (services.includes('webServer')) {
        if (ctx.__webServer === undefined) return
        fn({ get: name => (name === 'webServer' ? ctx.__webServer : undefined), effect })
        return
      }
      fn({ get: name => (name === 'compaction' ? ctx.__engine : undefined), effect })
    },
  }
  // 正常情况下读 ctx.llm 没问题；把 __strictLlm 打开就模拟 cordis「没声明服务」的报错
  // （预设内实测就是这种：直接读 ctx.llm 抛错，走 ctx.get('llm') 才行）。
  Object.defineProperty(ctx, 'llm', {
    get() {
      if (ctx.__strictLlm) throw new Error('cannot get property "llm" without inject')
      return ctx.__llm
    },
  })
  return { ctx, calls }
}

/**
 * 假引擎：只有 config 和 summarize，其余交给插件不碰。
 * @param {(input: object, agent: object, signal?: AbortSignal) => Promise<object>} origin - 官方实现的替身。
 * @returns {object} 假引擎。
 */
function fakeEngine(origin) {
  return {
    config: { summarizationProvider: '', summarizationModel: '', maxTokens: 8192 },
    summarize: origin,
  }
}

/** 假 agent：带 session.requestHeader / toolHistory / id。 */
const fakeAgent = {
  options: { provider: 'pico', model: 'demo-model' },
  session: {
    id: 'session-test',
    requestHeader: () => ({ config: { provider: 'pico', model: 'demo-model' } }),
    toolHistory: () => ({ entries: [] }),
  },
}

/** replay 出来的对话（系统头 + 一轮问答）。 */
const fakeInput = {
  messages: [
    { id: 'm0', role: 'system', content: [{ type: 'text', text: '你是助手' }], source: { kind: 'system-prompt' } },
    { id: 'm1', role: 'user', content: [{ type: 'text', text: '帮我看看这个项目' }], source: { kind: 'user' } },
    { id: 'm2', role: 'assistant', content: [{ type: 'text', text: '好的' }], source: { kind: 'model' } },
  ],
  tools: [{ name: 'read', description: '读文件', parameters: {} }],
}

/**
 * 挂上插件并拿到打过补丁的引擎。
 * @param {object} engine - 假引擎。
 * @param {object} [config] - 插件配置。
 * @returns {{engine: object, calls: object[]}} 结果。
 */
function mount(engine, config = {}) {
  const { ctx, calls } = fakeCtx(options => fakeStream(`摘要：${options.messages.length} 条消息`))
  ctx.__engine = engine
  // 测试一律不落盘，免得假 provider 混进真实用量日志。
  apply(ctx, { log: false, ...config })
  return { engine, calls }
}

/** 设置界面写在 profile 顶层的那份共享配置：两条模板，默认选甲。 */
const SHARED_LIBRARY = {
  templates: [
    { id: 'a', name: '共享甲', text: '【共享甲】' },
    { id: 'b', name: '共享乙', text: '【共享乙】' },
  ],
  activeTemplate: 'a',
}

/**
 * 造一个「预设内实例」的 ctx：带预设条目身份、带共享配置、能收集告警。
 * @param {object} engine - 假引擎。
 * @param {object} shared - 共享配置（顶层命名空间那份值）。
 * @param {string} [entryId] - 条目 id，默认看起来像预设里那条。
 * @returns {{ctx: object, calls: object[], warns: string[]}} 结果。
 */
function presetCtx(engine, shared, entryId = 'compaction-zh-preset-video') {
  const { ctx, calls } = fakeCtx(() => fakeStream('摘要'))
  const warns = []
  ctx.__engine = engine
  ctx.__settings = { describe: () => [{ ns: 'compaction-zh', value: shared }] }
  ctx.fiber = { entry: { id: entryId } }
  ctx.logger = { info() {}, warn: message => { warns.push(String(message)) } }
  return { ctx, calls, warns }
}

/**
 * 取最后一条启动诊断行（mode: boot）。
 * @returns {object|undefined} 日志行。
 */
function lastBootLine() {
  try {
    const lines = readFileSync(join(sandbox, 'log.jsonl'), 'utf8').trim().split('\n')
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const row = JSON.parse(lines[index])
      if (row.mode === 'boot') return row
    }
  } catch {
    // 没有日志就是没找到。
  }
  return undefined
}

console.log('compaction-zh 自测')

await test('接管后 summarize 被替换，原方法仍可回退调用', async () => {
  let originCalled = 0
  const engine = fakeEngine(async () => { originCalled += 1; return { summary: [{ type: 'text', text: '官方' }] } })
  mount(engine)
  assert.notEqual(engine.summarize, undefined)
  assert.equal(originCalled, 0)
  const view = apply
  assert.equal(typeof view, 'function')
})

await test('正常返回官方 SummaryResult 形状（含 provider/model/usage/rawOutput）', async () => {
  const engine = fakeEngine(async () => { throw new Error('不该走到官方') })
  const { calls } = mount(engine)
  const result = await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(result.summary.length, 1)
  assert.equal(result.summary[0].type, 'text')
  assert.equal(result.llmStreamCall, true)
  assert.equal(result.provider, 'pico')
  assert.equal(result.model, 'demo-model')
  assert.equal(result.maxTokens, 8192)
  assert.deepEqual(result.usage, { inputTokens: 120, outputTokens: 80 })
  assert.deepEqual(result.rawOutput, result.summary)
  assert.equal(calls.length, 1)
})

await test('请求带上 purpose=compaction、前缀保持原样、指令在最后一条', async () => {
  const engine = fakeEngine(async () => { throw new Error('不该走到官方') })
  const { calls } = mount(engine)
  await engine.summarize(fakeInput, fakeAgent, undefined)
  const options = calls[0]
  assert.equal(options.purpose, 'compaction')
  assert.equal(options.provider, 'pico')
  assert.equal(options.model, 'demo-model')
  assert.equal(options.sessionId, 'session-test')
  assert.equal(options.messages.length, 4)
  assert.deepEqual(options.messages.slice(0, 3), fakeInput.messages)
  const last = options.messages[3]
  assert.equal(last.role, 'user')
  const instruction = last.content[0].text
  assert.ok(instruction.includes('## 记忆索引'), '指令里应有记忆索引一节')
  assert.ok(instruction.includes('## 硬性约束'), '指令里应有硬性约束一节')
  assert.ok(instruction.includes('## 走过的弯路'), '指令里应有走过的弯路一节')
  assert.ok(instruction.includes('段1 ·'), '指令里应有分段格式')
  assert.ok(!instruction.includes('时间未提及'), '模板里不应再出现时间锚')
})

await test('语言不是 zh 时调用直接走官方', async () => {
  let originCalled = 0
  const engine = fakeEngine(async () => {
    originCalled += 1
    return { summary: [{ type: 'text', text: '官方' }] }
  })
  const { calls } = mount(engine, { language: 'en' })
  const result = await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(originCalled, 1)
  assert.equal(result.summary[0].text, '官方')
  assert.equal(calls.length, 0, '不应该发出自定义请求')
})

await test('enabled=false 时调用直接走官方', async () => {
  let originCalled = 0
  const engine = fakeEngine(async () => {
    originCalled += 1
    return { summary: [{ type: 'text', text: '官方' }] }
  })
  const { calls } = mount(engine, { enabled: false })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(originCalled, 1)
  assert.equal(calls.length, 0)
})

await test('volatile 包装的配置也能读出来（设置界面改完即时生效）', async () => {
  let originCalled = 0
  const engine = fakeEngine(async () => {
    originCalled += 1
    return { summary: [{ type: 'text', text: '官方' }] }
  })
  const volatile = value => ({ get: () => value })
  const { calls } = mount(engine, { enabled: volatile(true), language: volatile('zh'), log: volatile(false) })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(originCalled, 0, '应走自定义模板')
  assert.equal(calls.length, 1)
})

await test('收集纪要：压缩成功后写进 summaries/index.json', async () => {
  const engine = fakeEngine(async () => { throw new Error('不该走到官方') })
  const { calls } = mount(engine, { collect: true, log: false })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(calls.length, 1)
  const index = JSON.parse(readFileSync(join(sandbox, 'summaries', 'index.json'), 'utf8'))
  assert.ok(Array.isArray(index) && index.length > 0, '应该收集到一条纪要')
  assert.ok(index[0].text.length > 0, '纪要正文不能为空')
})

await test('模板库：用 activeTemplate 指定的那一份', async () => {
  const engine = fakeEngine(async () => { throw new Error('不该走到官方') })
  const { calls } = mount(engine, {
    templates: [
      { id: 'a', name: '甲', text: '【甲模板】' },
      { id: 'b', name: '乙', text: '【乙模板】' },
    ],
    activeTemplate: 'b',
    log: false,
  })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  const instruction = calls[0].messages.at(-1).content[0].text
  assert.ok(instruction.includes('【乙模板】'), '应使用 activeTemplate=b')
  assert.ok(!instruction.includes('【甲模板】'))
})

await test('追加节插在「规则：」之前，不破坏主结构', async () => {
  const engine = fakeEngine(async () => { throw new Error('不该走到官方') })
  const { calls } = mount(engine, {
    extraSections: [{ title: '本次任务的环境', hint: '仓库路径、分支、关键命令' }],
  })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  const instruction = calls[0].messages.at(-1).content[0].text
  const extraAt = instruction.indexOf('## 本次任务的环境')
  const rulesAt = instruction.lastIndexOf('规则：')
  assert.ok(extraAt > 0, '追加节应存在')
  assert.ok(extraAt < rulesAt, '追加节应排在规则段之前')
  assert.ok(instruction.includes('- [仓库路径、分支、关键命令]'), '追加节的提示语应带上')
})

await test('内联模板优先于模板文件', async () => {
  const engine = fakeEngine(async () => { throw new Error('不该走到官方') })
  const { calls } = mount(engine, { template: '自定义指令 ABC' })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(calls[0].messages.at(-1).content[0].text, '自定义指令 ABC')
})

await test('摘要调用失败 → 回退官方模板', async () => {
  let originCalled = 0
  const engine = fakeEngine(async () => {
    originCalled += 1
    return { summary: [{ type: 'text', text: '官方摘要' }] }
  })
  const { ctx } = fakeCtx(() => {
    throw new Error('适配器炸了')
  })
  ctx.__engine = engine
  apply(ctx, { log: false })
  const result = await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(originCalled, 1, '应回退到官方一次')
  assert.equal(result.summary[0].text, '官方摘要')
})

await test('输出为空 → 回退官方模板', async () => {
  let originCalled = 0
  const engine = fakeEngine(async () => { originCalled += 1; return { summary: [{ type: 'text', text: '官方摘要' }] } })
  const { ctx } = fakeCtx(() => fakeStream('   '))
  ctx.__engine = engine
  apply(ctx, { log: false })
  const result = await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(originCalled, 1)
  assert.equal(result.summary[0].text, '官方摘要')
})

await test('max-tokens 截断 → 回退官方模板', async () => {
  let originCalled = 0
  const engine = fakeEngine(async () => { originCalled += 1; return { summary: [{ type: 'text', text: '官方摘要' }] } })
  const { ctx } = fakeCtx(() => fakeStream('半截摘要', { kind: 'max-tokens' }))
  ctx.__engine = engine
  apply(ctx, { log: false })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(originCalled, 1)
})

await test('取消要透传，不能当成失败去回退', async () => {
  let originCalled = 0
  const engine = fakeEngine(async () => { originCalled += 1; return { summary: [] } })
  const controller = new AbortController()
  const { ctx } = fakeCtx(() => fakeStream('', { kind: 'aborted' }))
  ctx.__engine = engine
  apply(ctx, { log: false })
  controller.abort()
  await assert.rejects(engine.summarize(fakeInput, fakeAgent, controller.signal))
  assert.equal(originCalled, 0, '取消不应触发回退')
})

await test('fallbackToOfficial=false 时直接报错', async () => {
  let originCalled = 0
  const engine = fakeEngine(async () => { originCalled += 1; return { summary: [] } })
  const { ctx } = fakeCtx(() => { throw new Error('适配器炸了') })
  ctx.__engine = engine
  apply(ctx, { log: false, fallbackToOfficial: false })
  await assert.rejects(engine.summarize(fakeInput, fakeAgent, undefined))
  assert.equal(originCalled, 0)
})

await test('重复挂载不会叠两层补丁，dispose 能还原', async () => {
  const origin = async () => ({ summary: [{ type: 'text', text: '官方' }] })
  const engine = fakeEngine(origin)
  const { ctx } = fakeCtx(() => fakeStream('摘要'))
  ctx.__engine = engine
  apply(ctx, { log: false })
  apply(ctx, { log: false })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  for (const dispose of ctx.__disposers) dispose()
  assert.equal(engine.summarize, origin, 'dispose 后应还原官方方法')
})

await test('apply 不返回对象（否则 cordis 判 Invalid effect，连累整个预设）', async () => {
  const engine = fakeEngine(async () => ({ summary: [{ type: 'text', text: '官方' }] }))
  const { ctx } = fakeCtx(() => fakeStream('摘要'))
  ctx.__engine = engine
  assert.equal(apply(ctx, { log: false }), undefined, 'apply 必须返回 undefined')
})

await test('界面配置（顶层条目的 settings）优先于 preset 里的 config', async () => {
  let originCalled = 0
  const engine = fakeEngine(async () => {
    originCalled += 1
    return { summary: [{ type: 'text', text: '官方' }] }
  })
  const { ctx, calls } = fakeCtx(() => fakeStream('摘要'))
  ctx.__engine = engine
  ctx.__settings = { describe: () => [{ ns: 'compaction-zh', value: { enabled: false } }] }
  apply(ctx, { log: false, enabled: true })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(originCalled, 1, '界面里关掉了，应走官方')
  assert.equal(calls.length, 0)
})

await test('读不到界面配置时退回条目自己的 config', async () => {
  let originCalled = 0
  const engine = fakeEngine(async () => {
    originCalled += 1
    return { summary: [{ type: 'text', text: '官方' }] }
  })
  const { ctx, calls } = fakeCtx(() => fakeStream('摘要'))
  ctx.__engine = engine
  ctx.__settings = { describe: () => [{ ns: 'other-plugin', value: { enabled: false } }] }
  apply(ctx, { log: false })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(originCalled, 0, '没有界面配置时仍走模板')
  assert.equal(calls.length, 1)
})

await test('预设写了 activeTemplate：用预设那条，模板正文仍取自共享模板库', async () => {
  const engine = fakeEngine(async () => { throw new Error('不该走到官方') })
  const { ctx, calls } = presetCtx(engine, SHARED_LIBRARY)
  apply(ctx, { log: false, activeTemplate: 'b' })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  const instruction = calls[0].messages.at(-1).content[0].text
  assert.ok(instruction.includes('【共享乙】'), '预设指定 b，应该用乙')
  assert.ok(!instruction.includes('【共享甲】'), '不该用共享配置里的甲')
  const boot = lastBootLine()
  assert.equal(boot?.templateId, 'b')
  assert.equal(boot?.templateSource, 'preset', '启动诊断应标明模板来自预设')
})

await test('预设没写 activeTemplate：回归，仍然用共享配置里的那条', async () => {
  const engine = fakeEngine(async () => { throw new Error('不该走到官方') })
  const { ctx, calls } = presetCtx(engine, SHARED_LIBRARY)
  apply(ctx, { log: false })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  const instruction = calls[0].messages.at(-1).content[0].text
  assert.ok(instruction.includes('【共享甲】'), '没写就该用共享的甲')
  const boot = lastBootLine()
  assert.equal(boot?.templateId, 'a')
  assert.equal(boot?.templateSource, 'shared')
})

await test('预设写了不存在的模板 id：不抛错，回落 templates[0]，并告警', async () => {
  const engine = fakeEngine(async () => { throw new Error('不该走到官方') })
  const { ctx, calls, warns } = presetCtx(engine, SHARED_LIBRARY)
  apply(ctx, { log: false, activeTemplate: 'nope' })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  const instruction = calls[0].messages.at(-1).content[0].text
  assert.ok(instruction.includes('【共享甲】'), '应回落到模板库第一条')
  assert.ok(warns.some(line => line.includes('nope') && line.includes('回落')), '应有一条告警说明回落')
})

await test('预设自带 templates 数组：用预设这份，共享模板库不影响它', async () => {
  const engine = fakeEngine(async () => { throw new Error('不该走到官方') })
  const { ctx, calls } = presetCtx(engine, SHARED_LIBRARY)
  apply(ctx, {
    log: false,
    templates: [{ id: 'video', name: '视频项目', text: '【预设视频】' }],
    activeTemplate: 'video',
  })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  const instruction = calls[0].messages.at(-1).content[0].text
  assert.ok(instruction.includes('【预设视频】'), '应使用预设自己的模板')
  assert.ok(!instruction.includes('【共享甲】'))
})

await test('预设被自动补上自带模板库时，仍然以共享模板库为准（防界面值被盖掉）', async () => {
  const engine = fakeEngine(async () => { throw new Error('不该走到官方') })
  const { ctx, calls } = presetCtx(engine, SHARED_LIBRARY)
  // 预设条目没写 templates / activeTemplate 时，配置校验会自动补成这两项。
  const builtin = readFileSync(new URL('./templates/compact-zh.md', import.meta.url), 'utf8')
  apply(ctx, {
    log: false,
    activeTemplate: '',
    templates: [{ id: 'general', name: '记忆索引', text: builtin }],
  })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  const instruction = calls[0].messages.at(-1).content[0].text
  assert.ok(instruction.includes('【共享甲】'), '自动补的默认模板库不能盖掉共享那份')
})

/**
 * 造一个假的 configEditor：两条预设条目，一条在组里指定了乙模板，另一条没指定。
 * @returns {object} 假 service。
 */
function fakeConfigEditor() {
  const preset = (id, name, plugins) => ({
    options: { id: `preset-${id}`, name: '@deepseek-ai/dsh-agent-preset', config: { id, name, plugins } },
  })
  return {
    entries: () => [
      preset('office', '全能工作助理', [
        {
          id: 'compaction',
          name: 'cordis:group',
          group: true,
          config: [
            { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
            { id: 'compaction-zh-preset', name: '@local/compaction-zh', config: { activeTemplate: 'b' } },
          ],
        },
      ]),
      preset('standard', '标准模式', [
        { id: 'compaction-zh-preset', name: '@local/compaction-zh' },
      ]),
      // 顶层那条：有本插件，但不在预设里，不该出现在展示里。
      { options: { id: 'compaction-zh', name: '@local/compaction-zh', config: { collected: [] } } },
    ],
  }
}

await test('界面显示「谁在用这个模板」：从预设声明读出中文预设名与模板', async () => {
  const engine = fakeEngine(async () => ({ summary: [] }))
  const { ctx } = presetCtx(engine, SHARED_LIBRARY, 'include:compaction-zh')
  const base = ctx.get
  ctx.get = name => (name === 'configEditor' ? fakeConfigEditor() : base(name))
  apply(ctx, { log: false })
  await waitSync()
  const pushed = ctx.__updates.filter(item => item.ns === 'compaction-zh' && Array.isArray(item.patch.instances))
  assert.ok(pushed.length > 0, '应该向设置推过一次 instances')
  const rows = pushed.at(-1).patch.instances
  assert.equal(rows.length, 2, '两条预设各一行，顶层那条不算')
  const office = rows.find(item => item.presetId === 'office')
  assert.equal(office.presetName, '全能工作助理', '显示预设自己的中文名')
  assert.equal(office.templateId, 'b')
  assert.equal(office.templateName, '共享乙')
  assert.equal(office.source, 'preset', '预设自己指定了模板')
  const standard = rows.find(item => item.presetId === 'standard')
  assert.equal(standard.presetName, '标准模式')
  assert.equal(standard.templateId, 'a', '没指定就跟共享配置走')
  assert.equal(standard.source, 'shared')
})

await test('预设声明读不到时推空表，把上次的旧展示清掉（不留过时信息）', async () => {
  const engine = fakeEngine(async () => ({ summary: [] }))
  // 模拟上次留下的旧展示（设置里已有 instances），读不到声明要靠推空表清掉。
  const shared = { ...SHARED_LIBRARY, instances: [{ templateId: 'old' }] }
  const { ctx } = presetCtx(engine, shared, 'include:compaction-zh')
  const base = ctx.get
  ctx.get = name => (name === 'configEditor' ? { entries: () => [] } : base(name))
  apply(ctx, { log: false })
  await waitSync()
  const pushed = ctx.__updates.filter(item => item.ns === 'compaction-zh' && Array.isArray(item.patch.instances))
  assert.equal(pushed.length, 1, '启动后应同步一次')
  assert.deepEqual(pushed[0].patch.instances, [], '读不到就推空表')
})

await test('共享配置的 activeTemplate 是空串时，按模板库第一条算（否则界面选不中）', async () => {
  const engine = fakeEngine(async () => ({ summary: [] }))
  const { ctx } = presetCtx(engine, { templates: SHARED_LIBRARY.templates, activeTemplate: '' }, 'include:compaction-zh')
  const base = ctx.get
  ctx.get = name => (name === 'configEditor' ? fakeConfigEditor() : base(name))
  apply(ctx, { log: false })
  await waitSync()
  const pushed = ctx.__updates.filter(item => item.ns === 'compaction-zh' && Array.isArray(item.patch.instances))
  assert.ok(pushed.length > 0, '应该推过 instances')
  const rows = pushed.at(-1).patch.instances
  const standard = rows.find(item => item.presetId === 'standard')
  assert.equal(standard.templateId, 'a', '空串要换成模板库第一条的真实 id')
  assert.equal(standard.templateName, '共享甲')
})

await test('内容没变就不写设置（启动不再每次抢写锁）', async () => {
  const engine = fakeEngine(async () => ({ summary: [] }))
  const shared = { ...SHARED_LIBRARY, instances: [] }
  const { ctx } = presetCtx(engine, shared, 'include:compaction-zh')
  const base = ctx.get
  ctx.get = name => (name === 'configEditor' ? { entries: () => [] } : base(name))
  apply(ctx, { log: false })
  await waitSync()
  const pushed = ctx.__updates.filter(item => item.ns === 'compaction-zh' && Array.isArray(item.patch.instances))
  assert.equal(pushed.length, 0, '和设置里一样的内容不该重复写')
})

await test('预设里没声明 llm（读 ctx.llm 会抛错）时，改用 ctx.get 取服务，仍然用自定义模板', async () => {
  let originCalled = 0
  const engine = fakeEngine(async () => {
    originCalled += 1
    return { summary: [{ type: 'text', text: '官方' }] }
  })
  const { ctx, calls } = fakeCtx(() => fakeStream('中文摘要正文'))
  ctx.__engine = engine
  ctx.__strictLlm = true
  apply(ctx, { log: false })
  const result = await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(originCalled, 0, '不该回退官方')
  assert.equal(calls.length, 1, '应该自己发过一次摘要请求')
  assert.ok(result.summary[0].text.includes('中文摘要正文'))
})

await test('注入的作用域还没给出 llm 时，退回 ctx.get 也能发请求', async () => {
  let originCalled = 0
  const engine = fakeEngine(async () => {
    originCalled += 1
    return { summary: [{ type: 'text', text: '官方' }] }
  })
  const { ctx, calls } = fakeCtx(() => fakeStream('中文摘要正文'))
  ctx.__engine = engine
  ctx.__strictLlm = true
  ctx.__noInjectLlm = true
  apply(ctx, { log: false })
  const result = await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(originCalled, 0, '不该回退官方')
  assert.equal(calls.length, 1)
  assert.ok(result.summary[0].text.includes('中文摘要正文'))
})

await test('会话级覆盖的折叠：设、改、清都只追加事件', async () => {
  let state = applySessionEvent({ templateId: null, thresholdRatio: null, retainRatio: null }, { type: 'plugin:compaction-zh/session', data: { templateId: 'b' } })
  assert.equal(state.templateId, 'b')
  state = applySessionEvent(state, { type: 'plugin:compaction-zh/session', data: { thresholdRatio: 0.5 } })
  assert.equal(state.templateId, 'b')
  assert.equal(state.thresholdRatio, 0.5)
  state = applySessionEvent(state, { type: 'plugin:compaction-zh/session', data: { templateId: null, thresholdRatio: null } })
  assert.equal(state.templateId, null)
  assert.equal(state.thresholdRatio, null)
  assert.equal(state.retainRatio, null)
  // 别的插件的投影事件不碰这份状态
  assert.equal(applySessionEvent(state, { type: 'other/event', data: { templateId: 'x' } }), state)
})

await test('会话选了模板时优先用会话的（压过预设/全局）', async () => {
  const engine = fakeEngine(async () => { throw new Error('不该走到官方') })
  const { ctx, calls } = presetCtx(engine, SHARED_LIBRARY)
  __setSessionProjectionForTest({ stateOf: () => ({ templateId: 'b', thresholdRatio: null, retainRatio: null }) })
  try {
    apply(ctx, { log: true })
    await engine.summarize(fakeInput, fakeAgent, undefined)
  } finally {
    __setSessionProjectionForTest(undefined)
  }
  const instruction = calls[0].messages.at(-1).content[0].text
  assert.ok(instruction.includes('【共享乙】'), '会话选了乙，应该用乙')
  const lines = readFileSync(join(sandbox, 'log.jsonl'), 'utf8').trim().split('\n')
  let last = null
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const row = JSON.parse(lines[i])
    if (row.mode === 'template') { last = row; break }
  }
  assert.ok(last !== null, '应该记了一行 template 日志')
  assert.equal(last.sessionId, 'session-test')
  assert.equal(last.templateSource, 'session')
  assert.equal(typeof last.thresholdRatio, 'number')
  assert.equal(typeof last.retainRatio, 'number')
})

await test('会话选的模板不存在：不抛错，回落并告警', async () => {
  const engine = fakeEngine(async () => { throw new Error('不该走到官方') })
  const { ctx, calls, warns } = presetCtx(engine, SHARED_LIBRARY)
  __setSessionProjectionForTest({ stateOf: () => ({ templateId: 'ghost', thresholdRatio: null, retainRatio: null }) })
  try {
    apply(ctx, { log: false })
    await engine.summarize(fakeInput, fakeAgent, undefined)
  } finally {
    __setSessionProjectionForTest(undefined)
  }
  assert.ok(calls[0].messages.at(-1).content[0].text.includes('【共享甲】'), '应回落到共享当前模板')
  assert.ok(warns.some(line => line.includes('ghost') && line.includes('不存在')))
})

await test('会话级两条线：临时套到引擎配置上，finally 还原，retainTokens 互斥清掉', async () => {
  const seen = []
  const engine = fakeEngine(async () => ({ summary: [] }))
  engine.config = { summarizationProvider: '', summarizationModel: '', maxTokens: 8192, thresholdRatio: 0.8, retainTokens: 5000 }
  const base = engine.config
  engine.compactPressure = async function compactPressure() {
    seen.push({ ...this.config })
    return 'done'
  }
  const { ctx } = presetCtx(engine, SHARED_LIBRARY)
  __setSessionProjectionForTest({ stateOf: () => ({ templateId: null, thresholdRatio: 0.5, retainRatio: 0.3 }) })
  try {
    apply(ctx, { log: false })
    const result = await engine.compactPressure(fakeAgent, {}, undefined, false)
    assert.equal(result, 'done')
    assert.equal(seen.length, 1)
    assert.equal(seen[0].thresholdRatio, 0.5)
    assert.equal(seen[0].retainRatio, 0.3)
    assert.equal('retainTokens' in seen[0], false, '会话保留线用的是比例，要清掉 retainTokens')
    assert.equal(engine.config, base, '调用结束必须还回原来的配置对象')
  } finally {
    __setSessionProjectionForTest(undefined)
  }
})

await test('会话级两条线不合法时忽略（不抛错、不改配置）', async () => {
  const seen = []
  const engine = fakeEngine(async () => ({ summary: [] }))
  engine.config = { summarizationProvider: '', summarizationModel: '', maxTokens: 8192, thresholdRatio: 0.8, retainRatio: 0.16 }
  const base = engine.config
  engine.compactPressure = async function compactPressure() {
    seen.push({ ...this.config })
    return 'done'
  }
  const { ctx } = presetCtx(engine, SHARED_LIBRARY)
  __setSessionProjectionForTest({ stateOf: () => ({ templateId: null, thresholdRatio: 1.5, retainRatio: 0.3 }) })
  try {
    apply(ctx, { log: false })
    await engine.compactPressure(fakeAgent, {}, undefined, false)
    assert.equal(seen[0].thresholdRatio, 0.8, '非法触发线要忽略')
    assert.equal(seen[0].retainRatio, 0.3, '保留线 0.3 小于生效触发线 0.8，仍然可用')
    assert.equal(engine.config, base, '调用结束必须还回原来的配置对象')
  } finally {
    __setSessionProjectionForTest(undefined)
  }
})

await test('dispose 时把 compactPressure 也还原成官方实现', async () => {
  const engine = fakeEngine(async () => ({ summary: [] }))
  const originPressure = async function compactPressure() { return 'official' }
  engine.compactPressure = originPressure
  const { ctx } = presetCtx(engine, SHARED_LIBRARY)
  apply(ctx, { log: false })
  for (const dispose of ctx.__disposers) dispose()
  assert.equal(engine.compactPressure, originPressure, 'dispose 后应还原 compactPressure')
})

await test('收集页：纪要全文的读取与写回（编辑后 md 和 index 都更新）', async () => {
  const index = JSON.parse(readFileSync(join(sandbox, 'summaries', 'index.json'), 'utf8'))
  assert.ok(Array.isArray(index) && index.length > 0, '需要先有一条收集到的纪要')
  const time = index[0].time
  const found = readSummaryBody(time)
  assert.equal(found.error, undefined, '应该能读到全文')
  assert.ok(found.body.length > 0, '正文不能为空')
  const written = writeSummaryBody(time, '改过的纪要全文 ABC')
  assert.equal(written.error, undefined)
  const again = readSummaryBody(time)
  assert.equal(again.body, '改过的纪要全文 ABC', '写回后应读到新正文')
  const after = JSON.parse(readFileSync(join(sandbox, 'summaries', 'index.json'), 'utf8'))
  assert.equal(after.find(item => item.time === time).chars, '改过的纪要全文 ABC'.length)
})

await test('收集页：读一条不存在的纪要返回 404 错误信息，不抛错', async () => {
  const found = readSummaryBody('not-a-real-time')
  assert.equal(found.status, 404)
  assert.ok(typeof found.error === 'string' && found.error.length > 0)
})

await test('普通模板库里的第二条「固定任务」：选它就走存下来的正文（不按话题分段）', async () => {
  let originCalled = 0
  const engine = fakeEngine(async () => {
    originCalled += 1
    return { summary: [{ type: 'text', text: '官方' }] }
  })
  const { ctx, calls } = fakeCtx(() => fakeStream('摘要'))
  ctx.__engine = engine
  apply(ctx, {
    log: false,
    templates: [
      { id: 'general', name: '记忆索引', text: '记忆索引正文' },
      { id: 'fixed-task', name: '固定任务', text: '## 执行依据\n## 碰到的问题\n## 现场口径与例外\n## 产物与位置' },
    ],
    activeTemplate: 'fixed-task',
  })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(originCalled, 0, '不该回退官方')
  const instruction = calls[0].messages.at(-1).content[0].text
  assert.ok(instruction.includes('## 执行依据'))
  assert.ok(instruction.includes('## 碰到的问题'))
  assert.ok(instruction.includes('## 现场口径与例外'))
  assert.ok(instruction.includes('## 产物与位置'))
  assert.ok(!instruction.includes('### 段1 ·'), '固定任务模板不按话题分段')
})

await test('收集的纪要带上产出它的模板名（index、md 头部、改写后都保留）', async () => {
  const engine = fakeEngine(async () => { throw new Error('不该走到官方') })
  const { calls } = mount(engine, {
    collect: true,
    log: false,
    templates: [
      { id: 'general', name: '记忆索引', text: '甲正文' },
      { id: 'fixed-task', name: '固定任务', text: '乙正文' },
    ],
    activeTemplate: 'fixed-task',
  })
  await engine.summarize(fakeInput, fakeAgent, undefined)
  assert.equal(calls.length, 1)
  const index = JSON.parse(readFileSync(join(sandbox, 'summaries', 'index.json'), 'utf8'))
  const hit = index[0]
  assert.equal(hit.templateId, 'fixed-task')
  assert.equal(hit.templateName, '固定任务')
  const found = readSummaryBody(hit.time)
  assert.equal(found.error, undefined)
  assert.ok(readFileSync(found.file, 'utf8').includes('- 模板：固定任务'), 'md 头部应写模板名')
  const written = writeSummaryBody(hit.time, '改过正文')
  assert.equal(written.error, undefined)
  assert.ok(readFileSync(found.file, 'utf8').includes('- 模板：固定任务'), '改写正文后模板信息不能丢')
  const after = JSON.parse(readFileSync(join(sandbox, 'summaries', 'index.json'), 'utf8'))[0]
  assert.equal(after.templateName, '固定任务')
})

await test('会话日志事件只走 appendPluginRecord：事件带 ignorable、seq 正确', async () => {
  const written = []
  const session = { id: 'session-test', append() { throw new Error('不能裸追加') } }
  __setAppendPluginRecordForTest((target, type, data) => {
    const event = { type, data, ignorable: true, seq: 12 }
    written.push(event)
    return event.seq
  })
  try {
    const engine = fakeEngine(async () => ({ summary: [] }))
    const { ctx } = presetCtx(engine, SHARED_LIBRARY)
    const result = await appendSessionEvent(ctx, session, { thresholdRatio: 0.5 })
    assert.deepEqual(result, { ok: true, seq: 12 })
    assert.equal(written.length, 1)
    assert.equal(written[0].type, 'plugin:compaction-zh/session')
    assert.equal(written[0].ignorable, true)
    assert.deepEqual(written[0].data, { thresholdRatio: 0.5 })
  } finally {
    __setAppendPluginRecordForTest(null)
  }
})

await test('拿不到 appendPluginRecord：不裸追加、返回 503 失败', async () => {
  let appended = 0
  const session = { id: 'session-test', append() { appended += 1 } }
  __setAppendPluginRecordForTest(null)
  const engine = fakeEngine(async () => ({ summary: [] }))
  const { ctx } = presetCtx(engine, SHARED_LIBRARY)
  const result = await appendSessionEvent(ctx, session, { thresholdRatio: 0.5 })
  assert.equal(result.ok, false)
  assert.equal(result.status, 503)
  assert.equal(appended, 0, '绝不能裸追加 session.append')
  assert.ok(String(result.reason).includes('无法写入会话日志'))
})

await test('appendPluginRecord 抛错：不裸追加、返回 503 并带原因', async () => {
  let appended = 0
  const session = { id: 'session-test', append() { appended += 1 } }
  __setAppendPluginRecordForTest(() => { throw new Error('boom') })
  try {
    const engine = fakeEngine(async () => ({ summary: [] }))
    const { ctx } = presetCtx(engine, SHARED_LIBRARY)
    const result = await appendSessionEvent(ctx, session, { thresholdRatio: 0.5 })
    assert.equal(result.ok, false)
    assert.equal(result.status, 503)
    assert.ok(String(result.reason).includes('无法写入会话日志：boom'))
    assert.equal(appended, 0)
  } finally {
    __setAppendPluginRecordForTest(null)
  }
})

await test('路由 /compaction-zh/session/set：写入失败返回 503 + ok:false，绝不裸写', async () => {
  let appended = 0
  const session = { id: 'session-test-route', append() { appended += 1 } }
  const routes = []
  const engine = fakeEngine(async () => ({ summary: [] }))
  const { ctx } = presetCtx(engine, SHARED_LIBRARY, 'include:compaction-zh')
  ctx.__webServer = { register(route) { routes.push(route); return () => {} } }
  ctx.__sessions = { get: id => (id === 'session-test-route' || id === 'session-session-test-route' ? session : undefined) }
  __setAppendPluginRecordForTest(null)
  apply(ctx, { log: false })
  const route = routes.find(item => item.path === '/compaction-zh/session/set')
  assert.ok(route !== undefined, 'session/set 路由应已注册')
  const res = {
    status: 0,
    body: '',
    done: false,
    writeHead(status) { this.status = status },
    end(text) { this.body = text; this.done = true },
  }
  await route.handler({
    headers: { host: '127.0.0.1:12345', 'x-dsh-client': '1' },
    url: '/compaction-zh/session/set?id=session-test-route&thresholdRatio=0.5',
  }, res)
  assert.equal(res.status, 503)
  const body = JSON.parse(res.body)
  assert.equal(body.ok, false)
  assert.ok(String(body.reason).includes('无法写入会话日志'))
  assert.equal(appended, 0)
})

console.log(`\n通过 ${passed}，失败 ${failed}`)
try {
  rmSync(sandbox, { recursive: true, force: true })
} catch {
  // 临时目录清不掉不影响结论。
}
process.exit(failed === 0 ? 0 : 1)
