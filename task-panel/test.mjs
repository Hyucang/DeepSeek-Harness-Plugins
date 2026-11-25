/**
 * task-panel 最小自测。
 *
 * 只做「不写任何数据」的验证：读接口契约 + 守卫行为（Host / 客户端头 / 未知路由）。
 * 会改数据的写接口故意不测，避免动到真实任务；那部分问题在审查报告里按代码结论记录。
 *
 * 用 node:http 而不是 fetch：fetch 把 host 当禁止请求头静默丢弃，
 * 那样「伪造 Host」这一项根本测不到真实行为。
 *
 * 用法：node test.mjs [baseUrl]
 */
import http from 'node:http'

const BASE = process.argv[2] ?? 'http://127.0.0.1:4610'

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

function req(path, headers = {}) {
  const url = new URL(`${BASE}${path}`)
  return new Promise((resolve, reject) => {
    const r = http.request(
      { hostname: url.hostname, port: url.port, path: url.pathname + url.search, method: 'GET', headers },
      (res) => {
        let buf = ''
        res.setEncoding('utf8')
        res.on('data', (c) => {
          buf += c
        })
        res.on('end', () => {
          let body
          try {
            body = JSON.parse(buf)
          } catch {
            body = undefined
          }
          resolve({ status: res.statusCode ?? 0, body, text: buf })
        })
      },
    )
    r.on('error', reject)
    r.end()
  })
}

console.log(`task-panel 自测 @ ${BASE}`)

/* 1. 列表接口 */
const list = await req('/task-panel/tasks')
check('GET /tasks 返回 200', list.status === 200, `status=${list.status}`)
check('GET /tasks 是 JSON', list.body !== undefined, list.text.slice(0, 120))
check('version === 2', list.body?.version === 2, `version=${list.body?.version}`)
check('tasks 是数组', Array.isArray(list.body?.tasks))
check('返回了真实数据路径', typeof list.body?.path === 'string', String(list.body?.path))

/* 2. 任务字段完整性（前端依赖这些字段名） */
const required = ['id', 'title', 'note', 'status', 'priority', 'order', 'createdAt', 'updatedAt', 'completedAt']
const bad = (list.body?.tasks ?? []).filter(
  (t) =>
    required.some((k) => !(k in t)) ||
    !['todo', 'doing', 'done'].includes(t.status) ||
    !Number.isInteger(t.priority) ||
    t.priority < 0 ||
    t.priority > 3,
)
check('每条任务字段齐全且取值合法', bad.length === 0, bad.length ? `异常 ${bad.length} 条，首条 id=${bad[0]?.id}` : '')

/* 3. Host 守卫：非本机 Host 必须 403 */
const spoof = await req('/task-panel/tasks', { host: 'evil.example.com' })
check('非 loopback Host 被拒（403）', spoof.status === 403, `status=${spoof.status}`)
check('拒绝理由是 forbidden-host', spoof.body?.reason === 'forbidden-host', String(spoof.body?.reason))

/* 3b. Host 守卫是「只看 Host 头」：伪造成本机即放行（安全边界记录项） */
const spoofOk = await req('/task-panel/tasks', { host: '127.0.0.1:4610' })
check('伪造 Host: 127.0.0.1 会被放行（仅头校验，未校验来源 IP）', spoofOk.status === 200, `status=${spoofOk.status}`)

/* 4. 写操作缺 x-dsh-client 头必须 400 且不改数据 */
const before = JSON.stringify(list.body?.tasks ?? [])
const noHeader = await req('/task-panel/tasks/clear?status=done')
check('写操作缺客户端头被拒（400）', noHeader.status === 400, `status=${noHeader.status}`)
const afterList = await req('/task-panel/tasks')
check('被拒的写操作没有改动数据', before === JSON.stringify(afterList.body?.tasks ?? []))

/* 5. 未知路由不应 5xx */
const missing = await req('/task-panel/tasks/nope')
check('未知路由不是 5xx', missing.status < 500, `status=${missing.status}`)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
