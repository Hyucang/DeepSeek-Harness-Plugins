/**
 * step-trim 离线自测：不需要启动 DSH，用假 ctx 抓到 handler 后手动调用。
 * 跑法：node test.mjs
 *
 * 真实契约（实测 + 官方文档 references/tools.md「执行流水线」）：
 *   handler(exec, resultObject, next)
 *   next() 只返回 { kind:'accept' }，不含正文
 *   resultObject 是冻结的 —— 必须返回新的 decision，不能原地改
 *   替换优先级：{kind:'accept', value}（引擎重算 content）> {kind:'accept', content}
 */
process.env.STEP_TRIM_NO_PERSIST = '1'
const { apply } = await import('./index.js')

const handlers = new Map()
const logs = []
const ctx = {
  on(event, handler) {
    handlers.set(event, handler)
    return () => handlers.delete(event)
  },
}

const originalLog = console.log
console.log = (...args) => {
  logs.push(args.join(' '))
  originalLog(...args)
}

apply(ctx, { maxChars: 1000, headRatio: 0.6, skipTools: ['read', 'skill'] })
const run = handlers.get('tools/post-execute')
if (typeof run !== 'function') {
  console.error('FAIL：没注册 tools/post-execute')
  process.exit(1)
}

let failed = 0
function check(label, condition, detail) {
  if (condition) originalLog(`  ok   ${label}`)
  else {
    failed += 1
    originalLog(`  FAIL ${label}${detail ? ' — ' + detail : ''}`)
  }
}

const exec = (name) => ({ name, arguments: { command: 'x' }, callId: 'c1' })
const result = (text, extra = {}) => ({
  isError: false,
  content: [{ type: 'text', text }],
  meta: { cwd: 'E:\\tmp' },
  value: { cwd: 'E:\\tmp', kind: 'pwsh', exitCode: 0, stdout: '', stderr: '', ...extra },
})
const next = async () => ({ kind: 'accept' })
const deepFreeze = (o) => {
  if (o && typeof o === 'object') {
    Object.values(o).forEach(deepFreeze)
    Object.freeze(o)
  }
  return o
}

// 1. 超大正文 → 返回替换 content 的新决策
originalLog('\n[1] 超大正文')
{
  const r = result('y'.repeat(50000))
  const out = await run(exec('pwsh'), r, next)
  const text = out && out.content && out.content[0] && out.content[0].text
  check('返回 accept', out && out.kind === 'accept', JSON.stringify(out && out.kind))
  check('带了替换内容', typeof text === 'string', typeof text)
  check('正文被截短', text && text.length < 50000, text && `实际 ${text.length}`)
  check('断口有回执', text && text.includes('step-trim 已截断'))
  check('保留头尾', text && text.startsWith('y') && text.endsWith('y'))
  check('原对象未被改动', r.content[0].text.length === 50000)
}

// 2. 小结果不动
originalLog('\n[2] 小结果不动')
{
  const r = result('hello')
  const out = await run(exec('pwsh'), r, next)
  check('返回 accept', out && out.kind === 'accept')
  check('没有替换内容', !out.content && !out.value)
}

// 3. skip 名单（read 不截）
originalLog('\n[3] skip 名单')
{
  const r = result('z'.repeat(50000), { stdout: 'z'.repeat(50000) })
  const out = await run(exec('read'), r, next)
  check('read 未被替换', !out.content && !out.value)
}

// 4. value.stdout 超长 → 优先替换 value（引擎会重算 content）
originalLog('\n[4] value.stdout')
{
  const r = result('', { stdout: 'w'.repeat(50000) })
  const out = await run(exec('pwsh'), r, next)
  const v = out && out.value
  check('替换的是 value 而非 content', !!v && !out.content)
  check('stdout 被截短', v && v.stdout.length < 50000, v && `实际 ${v.stdout.length}`)
  check('stdout 断口有回执', v && v.stdout.includes('step-trim 已截断'))
  check('exitCode 等元数据保留', v && v.exitCode === 0 && v.cwd === 'E:\\tmp')
}

// 5. 冻结对象（真实情况）
originalLog('\n[5] 冻结结果对象')
{
  const r = deepFreeze(result('f'.repeat(50000), { stdout: 'f'.repeat(50000) }))
  let thrown = null
  let out = null
  try {
    out = await run(exec('pwsh'), r, next)
  } catch (e) {
    thrown = e
  }
  check('不抛错', thrown === null, thrown && thrown.message)
  check('仍完成替换', out && out.value && out.value.stdout.length < 50000)
  check('原对象仍是满长', r.value.stdout.length === 50000)
}

// 6. 上游已否决时不改内容
originalLog('\n[6] 非 accept 决策')
{
  const r = result('v'.repeat(50000))
  const out = await run(exec('pwsh'), r, async () => ({ kind: 'block', reason: 'no' }))
  check('决策原样返回', out && out.kind === 'block')
  check('没有塞替换内容', !out.content && !out.value)
}

// 7. 下游异常必须冒泡（不能被吞掉）
originalLog('\n[7] 下游异常')
{
  const r = result('abc')
  let thrown = null
  try {
    await run(exec('pwsh'), r, async () => {
      throw new Error('boom')
    })
  } catch (e) {
    thrown = e
  }
  check('异常向上冒泡', thrown !== null && thrown.message === 'boom')
}

// 8. 没有 next 时不抛错、原样交回结果
originalLog('\n[8] next 缺失')
{
  const r = result('abc')
  let out
  let thrown = null
  try {
    out = await run(exec('pwsh'), r)
  } catch (e) {
    thrown = e
  }
  check('不抛错', thrown === null, thrown && thrown.message)
  check('原样交回结果对象', out === r)
}

// 9. exec 结构缺失也能工作
originalLog('\n[9] exec 缺失')
{
  const r = result('u'.repeat(50000))
  const out = await run(undefined, r, next)
  check('仍能截断', out && out.content && out.content[0].text.length < 50000)
  check('返回 accept', out && out.kind === 'accept')
}

// 10. 下游挂的 additionalContexts 不能被丢掉
originalLog('\n[10] additionalContexts 保留')
{
  const r = result('a'.repeat(50000))
  const out = await run(exec('pwsh'), r, async () => ({
    kind: 'accept',
    additionalContexts: [{ role: 'user', content: 'keep-me' }],
  }))
  check('context 被带回来了', out && Array.isArray(out.additionalContexts) && out.additionalContexts.length === 1)
  check('同时仍有替换内容', out && out.content && out.content[0].text.length < 50000)
}

// 11. 累计统计
originalLog('\n[11] 累计日志')
{
  const stat = logs.filter((line) => line.includes('累计')).pop()
  check('有累计统计', /累计\s+\d+\s+次/.test(stat || ''), stat)
}

// 12. 按行边界切，回执写清行数
originalLog('\n[12] 行边界与行数')
{
  const lines = Array.from({ length: 300 }, (_, i) => `第${i + 1}行内容${'x'.repeat(10)}`)
  const r = result(lines.join('\n'))
  const out = await run(exec('pwsh'), r, next)
  const text = out && out.content && out.content[0] && out.content[0].text
  const noteIdx = text ? text.indexOf('…[step-trim 已截断') : -1
  check('保留块以换行收尾', noteIdx > 0 && text.slice(0, noteIdx).endsWith('\n'), JSON.stringify(text && text.slice(noteIdx - 6, noteIdx)))
  check('回执写了总行数', /共 300 行/.test(text || ''), text && text.slice(noteIdx, noteIdx + 70))
  check('回执行数自洽', /保留了开头 \d+ 行和结尾 \d+ 行，中间 \d+ 行省略/.test(text || ''))
}

// 13. 搜索结果被截断时带上总命中数
originalLog('\n[13] 搜索命中总数')
{
  const body = Array.from({ length: 200 }, (_, i) => `E:\\a\\f${i}.js\nLine ${i}: export function apply(ctx) {`)
  const r = result('Found 42 matches\n\n' + body.join('\n'))
  const out = await run(exec('grep'), r, next)
  const text = out && out.content && out.content[0] && out.content[0].text
  check('回执带上命中总数', (text || '').includes('本次检索共 42 条命中'), text && text.slice(text.indexOf('已截断'), text.indexOf('已截断') + 110))
}

// 14. 技能说明不截（裁了等于把执行依据砍残）
originalLog('\n[14] 技能说明不截')
{
  const r = result('<skill_content>' + 'k'.repeat(50000) + '</skill_content>')
  const out = await run(exec('skill'), r, next)
  check('skill 未被替换', !out.content && !out.value)
}

// 15. 单工具上限：read 走自己的 12000，其余走全局 1000
originalLog('\n[15] 单工具上限')
{
  const h2 = new Map()
  apply({ on: (event, handler) => (h2.set(event, handler), () => h2.delete(event)) }, {
    maxChars: 1000,
    skipTools: [],
    toolLimits: { read: 12000 },
  })
  const run2 = h2.get('tools/post-execute')
  const big = result('r'.repeat(20000), { stdout: 'r'.repeat(20000) })
  const out1 = await run2(exec('read'), big, next)
  const cut = out1 && out1.value && out1.value.stdout
  check('read 超过 12000 被裁', typeof cut === 'string' && cut.length < 20000, cut && `实际 ${cut.length}`)
  check('裁后不超单工具上限', typeof cut === 'string' && cut.length <= 12000, cut && `实际 ${cut.length}`)
  const mid = result('m'.repeat(11000), { stdout: 'm'.repeat(11000) })
  const out2 = await run2(exec('read'), mid, next)
  check('read 未到 12000 不动', !out2.value && !out2.content)
  const out3 = await run2(exec('pwsh'), big, next)
  const sh = out3 && out3.value && out3.value.stdout
  check('其他工具仍走 1000', typeof sh === 'string' && sh.length <= 1000, sh && `实际 ${sh.length}`)
}

originalLog(failed === 0 ? '\n结果：全部通过' : `\n结果：${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
