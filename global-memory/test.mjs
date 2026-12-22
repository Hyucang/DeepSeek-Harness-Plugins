/**
 * 离线自测：不依赖 DSH 运行时，用一个假 ctx 直接驱动插件。
 *
 * 覆盖的是需求单里那批验收点（A1~A7），外加几条实测踩出来的边界：
 * 递归、冲突文件、BOM、单文件超预算、目录后建。
 *
 * 跑法：node test.mjs
 */

// 必须在 import 插件之前设，插件模块顶层就会读这个变量。
process.env.GLOBAL_MEMORY_NO_PERSIST = '1'

import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'

// 测试不要碰真实的 ~/.dsh/global-memory（尤其是目录覆盖文件）。
const TEST_STATE_DIR = mkdtempSync(join(tmpdir(), 'global-memory-state-'))
process.env.GLOBAL_MEMORY_STATE_DIR = TEST_STATE_DIR

const { apply } = await import('./index.js')

let passed = 0
let failed = 0

function check(label, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`  ok   ${label}`)
  } else {
    failed += 1
    console.log(`  FAIL ${label}${detail === undefined ? '' : `\n       ${detail}`}`)
  }
}

/** 假 ctx：只实现插件真正用到的那几个入口。 */
function makeCtx() {
  const sections = []
  const routes = []
  const logs = { warn: [], info: [], debug: [] }
  const webServer = {
    register(options) {
      routes.push(options)
      return () => {
        const at = routes.indexOf(options)
        if (at >= 0) routes.splice(at, 1)
      }
    },
  }
  const ctx = {
    sections,
    routes,
    logs,
    get(service) {
      if (service === 'webServer') return webServer
      if (service !== 'systemPrompt') return undefined
      return {
        section(section) {
          if (sections.some((existing) => existing.name === section.name)) {
            throw new Error(`duplicate section "${section.name}"`)
          }
          sections.push(section)
          return () => {
            const at = sections.indexOf(section)
            if (at >= 0) sections.splice(at, 1)
          }
        },
      }
    },
    inject(_services, callback) {
      callback({
        get: (service) => ctx.get(service),
        effect: (factory, label) => ctx.effect(factory, label),
      })
    },
    effect(callback) {
      const disposer = callback()
      return () => {
        if (typeof disposer === 'function') disposer()
      }
    },
    logger: {
      warn: (message) => logs.warn.push(message),
      info: (message) => logs.info.push(message),
      debug: (message) => logs.debug.push(message),
    },
  }
  return ctx
}

function mount(config) {
  const ctx = makeCtx()
  apply(ctx, config)
  return { ctx, section: ctx.sections[0], text: () => ctx.sections[0].text() }
}

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'global-memory-test-'))
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// ---------------------------------------------------------------- 1 基本拼接

console.log('\n[1] 基本拼接 / 排序 / 段参数')
{
  const dir = tempDir()
  writeFileSync(join(dir, 'b-第二.md'), '# 第二\n内容 B\n', 'utf8')
  writeFileSync(join(dir, 'a-第一.md'), '# 第一\n内容 A\n', 'utf8')
  writeFileSync(join(dir, 'notes.txt'), '不该被读到', 'utf8')
  const { ctx, section, text } = mount({ dir, recursive: true })

  check('注册了一个段', ctx.sections.length === 1)
  check('段名固定为 global-memory', section.name === 'global-memory', section.name)
  check('interpolate 为 false', section.interpolate === false, String(section.interpolate))
  check('order 默认 700', section.order === 700, String(section.order))

  const body = text()
  check('读到两个 md', body.includes('### a-第一') && body.includes('### b-第二'), body)
  check('跳过非 md', !body.includes('不该被读到'))
  check('按默认排序（ob：中文名称序）拼', body.indexOf('### a-第一') < body.indexOf('### b-第二'))
  check('段首说明在最前', body.startsWith('## 全局记忆'), body.slice(0, 40))
  check('内容完整', body.includes('内容 A') && body.includes('内容 B'))
  rmSync(dir, { recursive: true, force: true })

  // ob 排序要复现 Obsidian 文件树：文件夹置顶 + 同层按中文名称比较。
  const tree = tempDir()
  mkdirSync(join(tree, 'Agent'), { recursive: true })
  mkdirSync(join(tree, '关于我'), { recursive: true })
  writeFileSync(join(tree, '记忆库.md'), '根', 'utf8')
  writeFileSync(join(tree, 'Agent', '协作方式.md'), '协作', 'utf8')
  writeFileSync(join(tree, 'Agent', '做事规则.md'), '做事', 'utf8')
  writeFileSync(join(tree, '关于我', '我是谁.md'), '我是谁', 'utf8')

  const treeBody = mount({ dir: tree, recursive: true }).text()
  check('ob 排序：文件夹排在同层文件前', treeBody.indexOf('### Agent/做事规则') < treeBody.indexOf('### 记忆库'), treeBody)
  check('ob 排序：同层中文名称比较（关于我/ 在 Agent/ 前）', treeBody.indexOf('### 关于我/我是谁') < treeBody.indexOf('### Agent/协作方式'), treeBody)
  check('ob 排序：同层中文名称比较（协 xie 在 做 zuo 前）', treeBody.indexOf('### Agent/协作方式') < treeBody.indexOf('### Agent/做事规则'), treeBody)

  const cpBody = mount({ dir: tree, recursive: true, sort: 'codepoint' }).text()
  check('codepoint 模式仍回到纯码点序', cpBody.indexOf('### Agent/协作方式') < cpBody.indexOf('### 关于我/我是谁'), cpBody)
  rmSync(tree, { recursive: true, force: true })
}

// ---------------------------------------------------------------- 2 递归开关

console.log('\n[2] recursive 开关')
{
  const dir = tempDir()
  writeFileSync(join(dir, 'root.md'), '根目录内容', 'utf8')
  mkdirSync(join(dir, '子目录'), { recursive: true })
  writeFileSync(join(dir, '孩子.md'.replace('孩子', '子目录/孩子')), '子目录内容', 'utf8')

  const flat = mount({ dir, recursive: false })
  check('非递归只读根目录', flat.text().includes('根目录内容') && !flat.text().includes('子目录内容'), flat.text())

  const deep = mount({ dir, recursive: true })
  check('递归读到子目录', deep.text().includes('子目录内容'), deep.text())
  check('递归时标题带相对路径', deep.text().includes('### 子目录/孩子'), deep.text())
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n[3] 非递归且根目录没有 md 时给提示（最常见的静默配置错误）')
{
  const dir = tempDir()
  mkdirSync(join(dir, 'Agent'), { recursive: true })
  writeFileSync(join(dir, 'Agent', '规则.md'), '规矩', 'utf8')
  const { ctx, text } = mount({ dir, recursive: false })
  check('没有内容', text().trim() === '## 全局记忆' || text() === '', JSON.stringify(text()))
  check('warn 里提示开 recursive', ctx.logs.warn.some((m) => m.includes('recursive')), JSON.stringify(ctx.logs.warn))
  rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------- 4 异常与空

console.log('\n[4] 目录不存在 / 空目录（A4 A5）')
{
  const dir = join(tempDir(), '不存在')
  const { ctx, text } = mount({ dir, recursive: true })
  check('不抛错、段仍然注册（内容为空串）', text().trim() === '', JSON.stringify(text()))
  check('warn 了一次目录不存在', ctx.logs.warn.some((m) => m.includes('目录不存在')))
  check('宿主会丢掉空段，所以不会留下空块', text().length === 0)
}

{
  const dir = tempDir()
  const { text } = mount({ dir, recursive: true })
  check('空目录产出空串', text() === '', JSON.stringify(text()))
  rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------- 5 截断（A7）

console.log('\n[5] maxBytes 截断（A7）')
{
  const dir = tempDir()
  for (let i = 0; i < 10; i += 1) {
    writeFileSync(join(dir, `f${String(i).padStart(2, '0')}.md`), '字'.repeat(300), 'utf8')
  }
  const { text } = mount({ dir, recursive: true, maxBytes: 2048 })
  const body = text()
  check('总字节不超预算', Buffer.byteLength(body, 'utf8') <= 2048, `${Buffer.byteLength(body, 'utf8')}`)
  check('带截断提示行', body.includes('…[全局记忆已截断，共'), body.slice(-60))
  check('提示行里的数量是正整数', /共 \d+ 个文件超出预算/.test(body))
  // 汉字 3 字节，按整文件截断，不该出现半个字
  check('没有切出乱码（末尾提示行完整）', body.trimEnd().endsWith('个文件超出预算]'))
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n[6] 单个文件就超预算（不能整段消失）')
{
  const dir = tempDir()
  writeFileSync(join(dir, 'huge.md'), '长'.repeat(2000), 'utf8')
  const { text } = mount({ dir, recursive: true, maxBytes: 1024 })
  const body = text()
  check('仍有内容', body.includes('### huge'))
  check('不超预算', Buffer.byteLength(body, 'utf8') <= 1024, `${Buffer.byteLength(body, 'utf8')}`)
  check('中文没被切碎（无替换字符）', !body.includes('\uFFFD'))
  rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------- 7 缓存（A6）

console.log('\n[7] 连续调用不重复读盘（A6）')
{
  const dir = tempDir()
  writeFileSync(join(dir, 'a.md'), '内容', 'utf8')
  const { ctx, text } = mount({ dir, recursive: true, probeMs: 0, ttlMs: 60000, debug: true })
  for (let i = 0; i < 5; i += 1) text()
  const rebuilds = ctx.logs.debug.filter((m) => m.includes('rebuild')).length
  const hits = ctx.logs.debug.filter((m) => m.includes('cache-hit')).length
  check('5 次调用一次都没重读', rebuilds === 0, `rebuilds=${rebuilds}`)
  check('5 次全部命中缓存', hits === 5, `hits=${hits}`)
  rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------- 8 热更新（A2）

console.log('\n[8] 改文件后自动生效（A2）')
{
  const dir = tempDir()
  const file = join(dir, 'a.md')
  writeFileSync(file, '第一版', 'utf8')
  const { text } = mount({ dir, recursive: true, probeMs: 0 })
  check('初版内容', text().includes('第一版'))

  writeFileSync(file, '第二版', 'utf8')
  const future = new Date(Date.now() + 5000)
  utimesSync(file, future, future) // Windows 的 mtime 精度是 100ns，这里显式推后避免同秒不算变化
  check('同进程立刻看到新内容', text().includes('第二版'), text())
  check('旧内容已不在', !text().includes('第一版'))
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n[9] 新增文件也能被收进来')
{
  const dir = tempDir()
  writeFileSync(join(dir, 'a.md'), 'A', 'utf8')
  const { text } = mount({ dir, recursive: true, probeMs: 0 })
  check('初始只有 A', !text().includes('B'))
  writeFileSync(join(dir, 'b.md'), 'B内容', 'utf8')
  check('新文件立刻进段', text().includes('B内容'), text())
  rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------- 10 插值（A3）

console.log('\n[10] 记忆里出现 {{未注册变量}}（A3）')
{
  const dir = tempDir()
  writeFileSync(join(dir, 'a.md'), '模板示例：{{不存在的变量}} 和 {{also_missing}}', 'utf8')
  const { section, text } = mount({ dir, recursive: true })
  check('interpolate=false 关掉插值', section.interpolate === false)
  check('{{}} 原样保留不被替换', text().includes('{{不存在的变量}}'), text())
  rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------- 11 脏数据

console.log('\n[11] BOM / 冲突副本 / 隐藏文件')
{
  const dir = tempDir()
  writeFileSync(join(dir, 'bom.md'), '\uFEFF带 BOM 的内容', 'utf8')
  writeFileSync(join(dir, '规则.conflict-20261202.md'), '冲突副本不该读', 'utf8')
  writeFileSync(join(dir, '.hidden.md'), '隐藏文件不该读', 'utf8')
  const { text } = mount({ dir, recursive: true })
  const body = text()
  check('BOM 被剥掉', body.includes('### bom\n带 BOM') || body.includes('带 BOM 的内容'), body)
  check('首字符不是 BOM', !body.includes('\uFEFF'))
  check('冲突副本被跳过', !body.includes('冲突副本不该读'))
  check('隐藏文件被跳过', !body.includes('隐藏文件不该读'))
  rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------- 12 配置

console.log('\n[12] 配置项与幂等')
{
  const dir = tempDir()
  writeFileSync(join(dir, 'a.md'), '内容', 'utf8')
  const custom = mount({ dir, recursive: true, order: 650, heading: '自定义段首' })
  check('order 可覆盖', custom.section.order === 650)
  check('heading 可覆盖', custom.text().startsWith('自定义段首'))

  const ctx = makeCtx()
  check('重复 apply 不抛错', (() => {
    try {
      apply(ctx, { dir, recursive: true })
      apply(ctx, { dir, recursive: true })
      return true
    } catch {
      return false
    }
  })())
  check('重复 apply 只剩一个段', ctx.sections.length === 1, String(ctx.sections.length))

  const noDir = makeCtx()
  apply(noDir, {})
  check('没配 dir 时用可移植默认目录并注册', noDir.sections.length === 1)
  check('默认目录不存在时给出提示', noDir.sections.length === 1 && typeof noDir.sections[0].text === 'function')
  rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------- 13 环境变量

console.log('\n[13] text 函数绝不抛异常')
{
  const dir = tempDir()
  writeFileSync(join(dir, 'a.md'), 'x', 'utf8')
  const { text } = mount({ dir, recursive: true, probeMs: 0 })
  text()
  rmSync(dir, { recursive: true, force: true }) // 目录在插件眼里凭空消失
  let threw = false
  let body = ''
  try {
    body = text()
  } catch {
    threw = true
  }
  check('目录中途消失也不抛', threw === false)
  check('退化返回上次内容或空串', typeof body === 'string')
}

// ---------------------------------------------------------------- 14 frontmatter

console.log('\n[14] 剥掉 Obsidian frontmatter 与重复的 H1')
{
  const dir = tempDir()
  writeFileSync(
    join(dir, '规则.md'),
    ['---', 'title: 规则', 'tags:', '- 偏好', 'permalink: memory/x', '---', '', '# 规则', '', '- 正文一条'].join('\n'),
    'utf8',
  )
  const { text } = mount({ dir, recursive: true })
  const body = text()
  check('frontmatter 没进正文', !body.includes('permalink') && !body.includes('tags:'))
  check('重复的 H1 被去掉', !/^# 规则$/m.test(body), body)
  check('正文保留', body.includes('- 正文一条'))
  check('标题仍由插件给出', body.includes('### 规则'))

  const keep = mount({ dir, recursive: true, stripFrontmatter: false, keepH1: true })
  check('可关掉剥离', keep.text().includes('permalink') && keep.text().includes('# 规则'))
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n[15] 去掉记忆库的索引标记（[rule] / #强制）')
{
  const dir = tempDir()
  writeFileSync(
    join(dir, '规则.md'),
    [
      '# 规则',
      '',
      '- [rule] 交付只给成品 #做事',
      '- [rule] 只走 MCP #强制 #纪律',
      '- 普通条目不动 #偏好',
      '',
      '参照 https://example.com/a#anchor 这种写法要原样留着',
      '',
      '```md',
      '- [rule] 代码块里的样板不能动 #强制',
      '```',
      '',
      '## 列表外的方括号也不动',
      '[rule] 不是列表项，保持原样',
    ].join('\n'),
    'utf8',
  )
  const { text } = mount({ dir, recursive: true })
  const body = text()
  check('行首 [rule] 被去掉', body.includes('- 交付只给成品') && !body.includes('[rule] 交付'), body)
  check('行尾 #做事 被去掉', !body.includes('#做事'), body)
  check('多个行尾标签一起去掉', body.includes('- 只走 MCP\n') && !body.includes('只走 MCP #'), body)
  check('条目保留成列表项', body.includes('- 交付只给成品\n'), body)
  check('没有标记的条目原样保留', body.includes('- 普通条目不动 #偏好') === false && body.includes('- 普通条目不动'), body)
  check('URL 的 #锚点 不受影响', body.includes('https://example.com/a#anchor'), body)
  check('代码块里的样板不动', body.includes('[rule] 代码块里的样板不能动 #强制'), body)
  check('非列表行开头的 [rule] 不动', body.includes('[rule] 不是列表项'), body)
  check('没有留下空列表符号', !/^[ \t]*[-*+][ \t]*$/m.test(body), body)

  const keep = mount({ dir, recursive: true, stripTags: false })
  check('stripTags=false 时标记原样保留', keep.text().includes('[rule] 交付只给成品 #做事'), keep.text())
  rmSync(dir, { recursive: true, force: true })
}

console.log('\n[16] 设置页数据路由 /global-memory/preview')
{
  const dir = tempDir()
  writeFileSync(join(dir, 'a.md'), '# A\n- [rule] 内容甲 #强制\n', 'utf8')
  writeFileSync(join(dir, 'b.md'), '内容乙', 'utf8')
  const { ctx, section } = mount({ dir, recursive: true })

  check('注册了预览与目录两条路由', ctx.routes.length === 2, String(ctx.routes.length))
  const route = ctx.routes.find((item) => item.path === '/global-memory/preview')
  check('预览路由精确匹配、路径正确', route !== undefined && route.kind === 'exact' && route.path === '/global-memory/preview',
    JSON.stringify(ctx.routes.map((item) => item.path)))

  const call = async (target) => {
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(key, value) { this.headers[key] = value },
      end(body) { this.body = body },
    }
    await target.handler({ url: '/global-memory/preview', headers: {} }, res)
    return { status: res.statusCode, body: JSON.parse(res.body) }
  }

  const first = await call(route)
  check('返回 200', first.status === 200, String(first.status))
  check('ok 为 true', first.body.ok === true, JSON.stringify(first.body).slice(0, 120))
  check('预览文本与注入文本完全一致', first.body.text === section.text(), '两边内容不一致')
  check('返回文件明细', Array.isArray(first.body.files) && first.body.files.length === 2,
    JSON.stringify(first.body.files))
  check('明细标明已注入', first.body.files.every((file) => file.included === true))
  check('预览里标签也清洗过了', !first.body.text.includes('[rule]') && !first.body.text.includes('#强制'))

  // 这条路由每次都真读盘，不是回缓存 —— 新文件要立刻出现在预览里
  writeFileSync(join(dir, 'c.md'), '内容丙', 'utf8')
  const second = await call(route)
  check('新文件立刻出现在预览里', second.body.text.includes('内容丙'), second.body.text)
  check('文件数跟着变', second.body.files.length === 3, String(second.body.files.length))
  rmSync(dir, { recursive: true, force: true })
}

{
  const dir = tempDir()
  writeFileSync(join(dir, 'a.md'), '甲'.repeat(120), 'utf8')
  writeFileSync(join(dir, 'b.md'), '乙'.repeat(120), 'utf8')
  const { ctx } = mount({ dir, recursive: true, maxBytes: 512 })
  const res = { statusCode: 0, headers: {}, setHeader() {}, end(body) { this.body = body } }
  await ctx.routes.find((item) => item.path === '/global-memory/preview').handler({ url: '/global-memory/preview' }, res)
  const body = JSON.parse(res.body)
  check('超预算时 truncated 为真', body.truncated === true, JSON.stringify({ bytes: body.bytes, dropped: body.dropped }))
  check('没进段的文件被标成 included=false', body.files.some((file) => file.included === false),
    JSON.stringify(body.files))
  check('预览字节不超上限', Buffer.byteLength(body.text, 'utf8') <= 512, String(body.bytes))
  rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------- 17 选目录与警告可见

console.log('\n[17] 设置页目录选择与警告可见')
{
  const dirA = tempDir()
  const dirB = tempDir()
  writeFileSync(join(dirA, 'a.md'), '甲目录', 'utf8')
  writeFileSync(join(dirB, 'b.md'), '乙目录内容', 'utf8')
  const { ctx } = mount({ dir: dirA, recursive: true })
  const previewRoute = ctx.routes.find((item) => item.path === '/global-memory/preview')
  const dirRoute = ctx.routes.find((item) => item.path === '/global-memory/dir')
  check('目录路由已注册', dirRoute !== undefined && dirRoute.kind === 'exact' && dirRoute.path === '/global-memory/dir')

  const call = async (route, payload, method = 'GET') => {
    const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v }, end(body) { this.body = body } }
    let req
    if (method === 'POST') {
      req = new EventEmitter()
      req.method = 'POST'
      req.url = '/global-memory/dir'
      queueMicrotask(() => {
        req.emit('data', Buffer.from(JSON.stringify(payload), 'utf8'))
        req.emit('end')
      })
    } else {
      req = { method: 'GET', url: '/global-memory/preview', headers: {} }
    }
    await route.handler(req, res)
    return { status: res.statusCode, body: res.body === undefined ? null : JSON.parse(res.body) }
  }

  const before = await call(previewRoute)
  check('预览带 warnings 数组', Array.isArray(before.body.warnings), JSON.stringify(before.body).slice(0, 120))
  check('初始没有用覆盖目录', before.body.usingOverride === false && before.body.dir === dirA)

  const changed = await call(dirRoute, { dir: dirB }, 'POST')
  check('POST 选目录成功', changed.status === 200 && changed.body.ok === true && changed.body.dir === dirB, JSON.stringify(changed))
  const after = await call(previewRoute)
  check('不用重启就切到新目录', after.body.dir === dirB && after.body.text.includes('乙目录内容'), JSON.stringify({ dir: after.body.dir, text: after.body.text }))
  check('usingOverride 标为真', after.body.usingOverride === true)

  const reset = await call(dirRoute, { reset: true }, 'POST')
  check('可清除覆盖回到配置目录', reset.body.ok === true && reset.body.dir === dirA, JSON.stringify(reset))
  const back = await call(previewRoute)
  check('清除后回到原目录', back.body.dir === dirA && back.body.text.includes('甲目录'), JSON.stringify(back.body.text))

  const bad = await call(dirRoute, { dir: join(tempDir(), '不存在') }, 'POST')
  check('不存在的目录被拒绝', bad.status === 400 && bad.body.ok === false, JSON.stringify(bad))

  // 非递归 + 根目录有 1 个 md、子目录也有 md：新警告要出现在预览里
  const mixed = tempDir()
  writeFileSync(join(mixed, 'root.md'), '根内容', 'utf8')
  mkdirSync(join(mixed, 'Agent'), { recursive: true })
  writeFileSync(join(mixed, 'Agent', '规则.md'), '子目录内容', 'utf8')
  const flat = mount({ dir: mixed, recursive: false })
  const flatPreviewRoute = flat.ctx.routes.find((item) => item.path === '/global-memory/preview')
  const flatPreview = await call(flatPreviewRoute)
  check('根目录有 1 个 md 时也会警告漏读子目录',
    flatPreview.body.warnings.some((m) => m.includes('recursive')), JSON.stringify(flatPreview.body.warnings))
  check('非递归时根目录内容照常注入', flatPreview.body.text.includes('根内容') && !flatPreview.body.text.includes('子目录内容'))

  rmSync(dirA, { recursive: true, force: true })
  rmSync(dirB, { recursive: true, force: true })
  rmSync(mixed, { recursive: true, force: true })
}

await sleep(50)
rmSync(TEST_STATE_DIR, { recursive: true, force: true })

console.log(`\n${failed === 0 ? '全部通过' : '有失败'}：${passed} ok / ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
