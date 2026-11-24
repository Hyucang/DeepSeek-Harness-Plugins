/**
 * 步数管家离线自测：不启动 DSH，用假 ctx 抓到 handler 后手动调用。
 * 跑法：node test.mjs
 *
 * 真实契约（沿用 step-trim 实测结论）：
 *   handler(exec, resultObject, next)
 *   next() 只返回 { kind:'accept' }，不含正文
 *   resultObject 冻结 —— 只能返回新 decision，不能原地改
 */
process.env.STEP_GUARD_NO_PERSIST = '1'
const { apply } = await import('./index.js')

const handlers = new Map()
const steers = []
const logs = []
const ctx = {
  on(event, handler) {
    handlers.set(event, handler)
    return () => handlers.delete(event)
  },
  get(name) {
    if (name !== 'sessionController') return undefined
    return {
      prompt(payload) {
        steers.push(payload)
        return Promise.resolve({ ok: true })
      },
    }
  },
}

const originalLog = console.log
console.log = (...args) => {
  logs.push(args.join(' '))
  originalLog(...args)
}

apply(ctx, { readOnlyLimit: 4, windowMs: 60000 })
const run = handlers.get('tools/post-execute')
const endTurn = handlers.get('turn/end')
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

const SID = 'sess-1'
const exec = (name, args = {}, sessionId = SID) => ({ name, arguments: args, callId: 'c1', sessionId })
const result = (text) => ({ isError: false, content: [{ type: 'text', text }], meta: {}, value: {} })
const next = async () => ({ kind: 'accept' })
const deepFreeze = (o) => {
  if (o && typeof o === 'object') {
    Object.values(o).forEach(deepFreeze)
    Object.freeze(o)
  }
  return o
}
const tailOf = (out) => (Array.isArray(out.content) ? out.content.map((b) => b.text).join('\n') : '')

originalLog('\n[1] 同一条命令再跑一次 → 标注为同一份结果')
{
  const args = { command: 'git status' }
  const first = await run(exec('pwsh', args), result('clean'), next)
  check('第一次不加话', !tailOf(first).includes('步数管家'), tailOf(first).slice(0, 40))
  const second = await run(exec('pwsh', args), result('clean'), next)
  const text = tailOf(second)
  check('第二次有标注', text.includes('步数管家'), text.slice(0, 60))
  check('指出是第几步', /第 1 步完全相同/.test(text), text)
  check('说结果一字不差', text.includes('一字不差'))
  check('原结果没被改坏', text.startsWith('clean'))
}

originalLog('\n[2] 参数只差空格也算同一条')
{
  const out = await run(exec('pwsh', { command: '  git   status  ' }), result('clean'), next)
  check('归一化后判为重复', tailOf(out).includes('步数管家'), tailOf(out).slice(0, 60))
}

originalLog('\n[3b] 只差说明文字也算同一条')
{
  const out = await run(
    exec('pwsh', { command: 'git status', description: '换个说法的同一件事' }),
    result('clean'),
    next,
  )
  check('说明文字不参与比对', tailOf(out).includes('步数管家'), tailOf(out).slice(0, 60))
}

originalLog('\n[4] 结果变了 → 提示环境变了')
{
  const out = await run(exec('pwsh', { command: 'git status' }), result('M a.txt'), next)
  check('仍然标注重复', tailOf(out).includes('步数管家'))
  check('说明结果不同', tailOf(out).includes('结果不同'), tailOf(out).slice(-60))
}

originalLog('\n[4] 连续只读 → 提醒一次')
{
  steers.length = 0
  endTurn({ agent: { id: SID } })
  for (let i = 0; i < 6; i += 1) {
    await run(exec('grep', { pattern: 'x' + i }), result('hit'), next)
  }
  check('提醒了一次', steers.length === 1, `实际 ${steers.length}`)
  check('投递方式是 steer', steers[0]?.mode === 'steer', steers[0]?.mode)
  check('目标是本会话', steers[0]?.sessionId === SID, steers[0]?.sessionId)
  check('文案说清了连续几步', /连续 4 步/.test(steers[0]?.content?.[0]?.text ?? ''), steers[0]?.content?.[0]?.text)
}

originalLog('\n[5] 继续只读不会重复骚扰')
{
  const before = steers.length
  for (let i = 0; i < 3; i += 1) {
    await run(exec('grep', { pattern: 'y' + i }), result('hit'), next)
  }
  check('没有第二次提醒', steers.length === before, `实际多了 ${steers.length - before}`)
}

originalLog('\n[6] 动手之后计数清零，之后能再提醒一轮')
{
  await run(exec('pwsh', { command: 'echo hi > out.txt' }), result(''), next)
  for (let i = 0; i < 5; i += 1) {
    await run(exec('read', { file_path: 'a' + i }), result('body'), next)
  }
  check('又提醒了一次', steers.length === 2, `实际 ${steers.length}`)
}

originalLog('\n[7] 轮次结束清零')
{
  steers.length = 0
  endTurn({ agent: { id: SID } })
  for (let i = 0; i < 3; i += 1) {
    await run(exec('read', { file_path: 'b' + i }), result('body'), next)
  }
  check('新的一轮重新计数、暂不提醒', steers.length === 0, `实际 ${steers.length}`)
}

originalLog('\n[8] 冻结结果对象不抛错')
{
  const r = deepFreeze(result('frozen'))
  let thrown = null
  let out = null
  try {
    out = await run(exec('grep', { pattern: 'frozen' }), r, next)
  } catch (e) {
    thrown = e
  }
  check('不抛错', thrown === null, thrown && thrown.message)
  check('仍能返回决策', out && out.kind === 'accept')
}

originalLog('\n[9] 拿不到会话 id 时只计数、不打扰')
{
  steers.length = 0
  for (let i = 0; i < 6; i += 1) {
    await run(exec('grep', { pattern: 'z' + i }, undefined), result('hit'), next)
  }
  check('没有投递', steers.length === 0, `实际 ${steers.length}`)
}

originalLog('\n[10] 问用户 / 子代理不算空转')
{
  steers.length = 0
  endTurn({ agent: { id: SID } })
  for (let i = 0; i < 6; i += 1) {
    await run(exec('ask_user_question', { question: 'q' + i }), result('a'), next)
  }
  check('不触发只读提醒', steers.length === 0, `实际 ${steers.length}`)
}

originalLog('\n[11] 上游否决时不插手')
{
  const out = await run(exec('pwsh', { command: 'git status' }), result('clean'), async () => ({ kind: 'block', reason: 'no' }))
  check('决策原样返回', out && out.kind === 'block' && !out.content)
}

originalLog('\n[12] shell 当编辑器：读→替换→写回 会被点到')
{
  const SID2 = 'sess-2'
  endTurn({ agent: { id: SID2 } })
  const cmd = "$p='a.js'; $t=Get-Content $p -Raw; Set-Content $p ($t.Replace('x','y'))"
  const out = await run(exec('pwsh', { command: cmd }, SID2), result('done'), next)
  const text = (out.content || []).map((block) => block.text || '').join('\n')
  check('结果尾部有 edit 提示', text.includes('下次直接 edit'), text.slice(-140))
}

originalLog('\n[13] 只写新文件、只复制，不误报')
{
  endTurn({ agent: { id: 'sess-3' } })
  const a = await run(exec('pwsh', { command: 'Set-Content notes.txt "hello"' }, 'sess-3'), result('ok'), next)
  const ta = (a.content || []).map((block) => block.text || '').join('\n')
  check('纯写入不提示', !ta.includes('下次直接 edit'))
  const b = await run(exec('pwsh', { command: 'Get-ChildItem | Out-File list.txt' }, 'sess-3'), result('ok'), next)
  const tb = (b.content || []).map((block) => block.text || '').join('\n')
  check('列表导出不提示', !tb.includes('下次直接 edit'))
}

originalLog('\n[14] 同类提示每轮最多两次')
{
  endTurn({ agent: { id: 'sess-4' } })
  let hit = 0
  for (let i = 0; i < 8; i += 1) {
    const cmd = `$t=Get-Content f${i}.js -Raw; Set-Content f${i}.js $t.Replace('a','b')`
    const out = await run(exec('pwsh', { command: cmd }, 'sess-4'), result('ok'), next)
    const text = (out.content || []).map((block) => block.text || '').join('\n')
    if (text.includes('下次直接 edit')) hit += 1
  }
  check('最多两次', hit === 2, `实际 ${hit}`)
}

originalLog('\n[15] 空档超过阈值 → 自动当成新一轮')
{
  const h2 = new Map()
  const s2 = []
  const ctx2 = {
    on(event, handler) {
      h2.set(event, handler)
      return () => h2.delete(event)
    },
    get() {
      return {
        prompt(payload) {
          s2.push(payload)
          return Promise.resolve({ ok: true })
        },
      }
    },
  }
  apply(ctx2, { readOnlyLimit: 4, idleResetMs: 5 })
  const run2 = h2.get('tools/post-execute')
  for (let i = 0; i < 4; i += 1) {
    await run2(exec('grep', { pattern: 'q' + i }, 'sess-9'), result('hit'), next)
  }
  check('第一轮提醒一次', s2.length === 1, `实际 ${s2.length}`)
  await new Promise((resolve) => setTimeout(resolve, 20))
  for (let i = 0; i < 4; i += 1) {
    await run2(exec('grep', { pattern: 'w' + i }, 'sess-9'), result('hit'), next)
  }
  check('空档后重新计数、再提醒一次', s2.length === 2, `实际 ${s2.length}`)
}

originalLog('\n[16] 日志有就绪与统计')
{
  check('就绪日志', logs.some((line) => line.includes('已就绪')))
  check('重复日志', logs.some((line) => line.includes('已标注重复调用')))
}

originalLog(failed === 0 ? '\n结果：全部通过' : `\n结果：${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
