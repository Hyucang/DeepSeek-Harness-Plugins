// 离线自测：假 ctx 驱动 apply，验证影子注册只换 description
import { apply } from './index.js'

let handler
const registered = []
const warnings = []

const fakeAgent = { ctx: { tools: { register: (def) => { registered.push(def); return () => {} } } } }
const original = {
  name: 'pwsh',
  description: 'Run a PowerShell command.',
  parameters: { type: 'object', properties: {} },
  execute: async () => 'ok',
}

const ctx = {
  effect: (fn) => { fn(); return () => {} },
  on: (event, fn) => { if (event === 'agent/created') handler = fn; return () => {} },
  tools: { get: (name, agent) => (name === 'pwsh' && agent === fakeAgent ? original : undefined) },
  logger: { warn: (m) => warnings.push(m) },
}

apply(ctx)
if (typeof handler !== 'function') { console.error('FAIL: 没有注册 agent/created'); process.exit(1) }

handler({ agent: fakeAgent })
if (registered.length !== 1) { console.error('FAIL: 没有注册影子', registered.length); process.exit(1) }
const shadow = registered[0]
if (shadow.name !== 'pwsh') { console.error('FAIL: 名字变了'); process.exit(1) }
if (shadow.description === original.description) { console.error('FAIL: 描述没换'); process.exit(1) }
if (shadow.execute !== original.execute) { console.error('FAIL: execute 没继承'); process.exit(1) }
if (shadow.parameters !== original.parameters) { console.error('FAIL: parameters 没继承'); process.exit(1) }

// 第二次创建 agent（pwsh 不存在时不应崩）
const agent2 = { ctx: { tools: { register: () => { throw new Error('不该注册') } } } }
handler({ agent: agent2 })
if (!warnings.length) { console.error('FAIL: 缺 pwsh 时应 warn'); process.exit(1) }

// 重复创建同一 agent 且描述已一致时不再注册
handler({ agent: fakeAgent })
if (registered.length !== 2) { console.error('FAIL: 重复注册了'); process.exit(1) }

console.log('PASS 影子注册正确，缺工具时安全跳过')
console.log('新描述:', shadow.description)
