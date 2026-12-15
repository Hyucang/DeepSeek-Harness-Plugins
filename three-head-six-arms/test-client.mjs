/**
 * 三头六臂 —— Client 半区冒烟测试。
 *
 * 这里没有浏览器，也没有真实 React（宿主是把 React 注进模块加载器的），
 * 所以用一个极简 React 打桩：createElement + 几个 hooks，再自己把
 * 元素树走一遍变成文本。目的只有一个——确认 client.js 能加载、
 * apply() 能跑、两个入口的首屏都不会炸（全局页没被会话面板弄坏）。
 *
 * 真正的点击、拖动、浮层定位要装进 Desktop 里验。
 */
import assert from 'node:assert/strict'

let loaded = null
const styleTags = []

globalThis.window = {
  __ModuleLoader__: {
    load(spec) {
      loaded = spec
    },
  },
  localStorage: { getItem: (key) => (key === 'dsh.sixArms.tab' ? 'tools' : null), setItem: () => {} },
}
globalThis.document = {
  createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
  querySelector: () => null,
  head: { appendChild: (tag) => styleTags.push(tag) },
  body: {},
  addEventListener: () => {},
  removeEventListener: () => {},
}

/* ─────────────────────────── 极简 React ─────────────────────────── */

const FRAGMENT = Symbol('Fragment')

function createElement(type, props, ...children) {
  const merged = { ...(props ?? {}) }
  merged.children = children.length <= 1 ? children[0] : children
  return { type, props: merged }
}

const React = {
  Fragment: FRAGMENT,
  createElement,
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useRef: (value) => ({ current: value }),
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
  memo: (component) => component,
}

function render(node) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(render).join('')
  if (typeof node.type === 'function') return render(node.type(node.props))
  if (node.type === FRAGMENT) return render(node.props.children)
  return render(node.props.children)
}

/** 收集树里出现过的 className，用来确认走的是哪套样式。 */
function classNamesOf(node, into = []) {
  if (node === null || node === undefined || typeof node !== 'object') return into
  if (Array.isArray(node)) {
    for (const item of node) classNamesOf(item, into)
    return into
  }
  if (typeof node.type === 'function') {
    classNamesOf(node.type(node.props), into)
    return into
  }
  if (typeof node.props?.className === 'string') into.push(node.props.className)
  classNamesOf(node.props?.children, into)
  return into
}

/* ─────────────────────────── 加载 ─────────────────────────── */

await import('./client.js')
assert.ok(loaded !== null, 'client.js 没有调用 __ModuleLoader__.load')
assert.equal(loaded.id, '@local/three-head-six-arms')

const mod = loaded.factory((name) => (name === 'react' ? React : undefined))
assert.equal(typeof mod.apply, 'function')

const registered = new Map()
const ctx = {
  effect: (fn) => {
    const dispose = fn()
    return typeof dispose === 'function' ? dispose : () => {}
  },
  slots: {
    inject: (_name, callback) => callback(),
    register: (spec, component) => {
      registered.set(`${spec.name}:${spec.id ?? spec.key ?? ''}`, component)
      return () => {}
    },
  },
}
mod.apply(ctx)

const slots = [...registered.keys()]
assert.ok(slots.includes('sidebar.panellist:three-head-six-arms'), '侧边栏入口还在')
assert.ok(slots.includes('main:three-head-six-arms'), '整页入口还在')
assert.ok(slots.includes('conversation.input.right:three-head-six-arms-session'), '输入框入口已注册')

// 全局页：加了会话面板以后不能炸。
const ConsolePage = registered.get('main:three-head-six-arms')
const pageHtml = render(React.createElement(ConsolePage))
assert.ok(pageHtml.includes('三头六臂'), '整页标题还在')
assert.ok(pageHtml.includes('MCP'), '整页页签还在')
assert.ok(pageHtml.includes('按次数') && pageHtml.includes('按名称'), '工具页排序文案要翻成中文')
assert.ok(!pageHtml.includes('sortUses') && !pageHtml.includes('sortName'), '不能把字典键名漏到界面上')

// 会话入口：按钮上写着三头六臂，且不再显示百分比。
const SessionChip = registered.get('conversation.input.right:three-head-six-arms-session')
const chipTree = React.createElement(SessionChip, { sessionId: 's1' })
const chipHtml = render(chipTree)
assert.ok(!chipHtml.includes('三头六臂'), '此版本入口只留图标')
assert.ok(classNamesOf(chipTree).some((name) => name.includes('sa-chip')), '走的是会话入口样式')
assert.ok(!chipHtml.includes('%'), '入口不再显示百分比')

// 会话面板：状态存储没打开时不应该渲染任何东西。
assert.ok(!classNamesOf(chipTree).some((name) => name.includes('sa-backdrop')), '默认不展开面板')

/* ────────────── 点开面板：用假接口喂一份目录，确认能渲染出来 ────────────── */

const payload = {
  ok: true,
  session: 's1',
  live: true,
  policy: { offTools: [], offMcp: [], offSkills: [] },
  catalog: {
    mcp: [{ server: 'demo', title: 'Demo 服务器', count: 1, enabled: true, globalHidden: false, forced: false, status: 'connected', transport: 'stdio', url: 'http://127.0.0.1:1234/mcp', command: null, args: [] }],
    tools: [
      { name: 'alpha', kind: 'builtin', label: '甲工具', description: '', enabled: true, globalHidden: false, serverHidden: false, forced: false },
      { name: 'mcp__demo__ping', kind: 'mcp', server: 'demo', enabled: false, globalHidden: false, serverHidden: true, forced: false, label: '', description: '' },
    ],
    skills: [
      { name: 'demo-skill', group: 'official', label: '演示技能', description: '', enabled: true, globalHidden: false, forced: false },
    ],
  },
}
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => payload })

/** 在元素树里找第一个满足条件的节点。 */
function findElement(node, match) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findElement(item, match)
      if (found !== null) return found
    }
    return null
  }
  if (typeof node.type === 'function') return findElement(node.type(node.props), match)
  if (match(node)) return node
  return findElement(node.props?.children, match)
}

const chipButton = findElement(chipTree, (node) => node.type === 'button' && typeof node.props?.onClick === 'function')
assert.ok(chipButton !== null, '输入框按钮要可点')
chipButton.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 20))

const opened = React.createElement(SessionChip, { sessionId: 's1' })
const openedHtml = render(opened)
const openedClasses = classNamesOf(opened)
assert.ok(openedClasses.some((name) => name.includes('sa-card')), '面板要挂出来')
assert.ok(openedHtml.includes('三头六臂'), '面板标题')
assert.ok(!openedHtml.includes('压缩阈值'), '不再显示压缩阈值滑杆')
assert.ok(openedHtml.includes('demo'), 'MCP 服务器行')
assert.ok(openedClasses.some((name) => name.includes('sa-dot')), 'MCP 行要有绿点/黄点状态')
assert.ok(openedHtml.includes('已连接'), '状态文字要跟主入口一致')
assert.ok(openedHtml.includes('127.0.0.1:1234'), '地址要显示在行下面')
assert.ok(openedClasses.filter((name) => name.includes('sa-switch')).length >= 2, '分组头要有总开关')
assert.ok(openedClasses.some((name) => name.includes('sa-fold')), '分组头要有折叠三角')

// 折起来：标题还在，行消失。
const foldButton = findElement(opened, (node) => node.type === 'button' && String(node.props?.className ?? '').includes('sa-fold'))
assert.ok(foldButton !== null, '折叠按钮可点')
foldButton.props.onClick()
const foldedHtml = render(React.createElement(SessionChip, { sessionId: 's1' }))
assert.ok(foldedHtml.includes('MCP 服务器'), '折起来后分组标题还在')
assert.ok(!foldedHtml.includes('Demo 服务器'), '折起来后行收起来了')

console.log('三头六臂 client 冒烟测试通过')
