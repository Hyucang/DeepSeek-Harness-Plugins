/**
 * 一键重启 —— 最小自测。
 *
 * 只验证：路由挂上了、GET 被拒。**绝不发 POST**：
 * 那会真的写脚本并杀掉当前 DSH 进程。
 */
import assert from 'node:assert/strict'

const routes = new Map()
const scope = {
  get: (name) => (name === 'webServer' ? webServer : undefined),
  effect: (fn) => {
    const dispose = fn()
    return typeof dispose === 'function' ? dispose : () => {}
  },
}
const webServer = {
  register(entry) {
    routes.set(entry.path, entry.handler)
    return () => routes.delete(entry.path)
  },
}
const ctx = {
  inject: (_deps, callback) => callback(scope),
  get: () => undefined,
}

const mod = await import('./index.js')
assert.equal(mod.name, 'quick-restart')
mod.apply(ctx)

const handler = routes.get('/quick-restart/restart')
assert.equal(typeof handler, 'function', '重启路由要注册')

let status = 0
let body = ''
const res = {
  writeHead(code) {
    status = code
  },
  end(text) {
    body = text
  },
}
handler({ method: 'GET', headers: {} }, res)
assert.equal(status, 405, '非 POST 要拒绝')
assert.equal(JSON.parse(body).ok, false)

console.log('一键重启 host 自测通过')
