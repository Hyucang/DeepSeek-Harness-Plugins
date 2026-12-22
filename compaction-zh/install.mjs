/**
 * 挂载 / 卸载：把压缩摘要换成中文模板版，并在「插件」页里加一张配置页。
 *
 *   node install.mjs                # 挂载到 desktop profile
 *   node install.mjs --uninstall    # 还原成官方
 *   node install.mjs --profile web  # 指定别的 profile
 *   node install.mjs --dry-run      # 只看会改什么
 *
 * 动三处，改之前都留 .bak：
 *   1. profile 的 cordis.patch.yml —— 在每个预设的 compaction-basic 后面
 *      紧跟一条本插件（**官方那条保持不动**，服务由它注册）；
 *   2. profile 的 cordis.patch.yml —— 清理历史遗留的顶层 insert 条目
 *      （顶层那条现在由插件自带的 patch 提供，只负责配置页）；
 *   3. profile 的 package.json —— link 依赖 + 组合包清单。
 *
 * 为什么预设内外各一条：compaction 服务在 agent-preset 里被隔离
 * （isolate.compaction），接管压缩的实例必须挂在预设内部；而设置表单只服务
 * profile 顶层条目。两个实例共用顶层条目那一份配置。
 *
 * 为什么是「旁挂」而不是「替换」：`compaction` 服务由官方引擎实例在构造时
 * super(ctx, 'compaction') 注册。替换掉官方那条，组内就没人提供服务，
 * 预设 setup 会失败，会话一打开就被回滚销毁。详见下面第 1 步的注释。
 */

import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const uninstall = args.includes('--uninstall')
const dryRun = args.includes('--dry-run')
const profileIndex = args.indexOf('--profile')
const profileName = profileIndex >= 0 && args[profileIndex + 1] !== undefined ? args[profileIndex + 1] : 'desktop'

const dshHome = String(process.env.DSH_HOME || '').trim() || join(homedir(), '.dsh')
const profileDir = join(dshHome, 'profiles', profileName)
const patchFile = join(profileDir, 'cordis.patch.yml')
const pkgFile = join(profileDir, 'package.json')
const PLUGIN = '@local/compaction-zh'
const OFFICIAL = '@deepseek-ai/dsh-compaction-basic'
/** 顶层条目 id：配置页宿主，也是 settings 里的 namespace。 */
const TOP_ID = 'compaction-zh'
/** 预设内的旁挂条目 id：换个名字，免得和顶层那条抢同一个 settings namespace。 */
const SIDE_ID = 'compaction-zh-preset'
const MARK_OPEN = '# >>> compaction-zh'
const MARK_CLOSE = '# <<< compaction-zh'

/** 备份目录：默认放 DSH 数据目录下的 backups/compaction-zh，不写死盘符；可用 COMPACTION_ZH_BACKUP_DIR 覆盖。 */
const BACKUP_DIR = String(process.env.COMPACTION_ZH_BACKUP_DIR || '').trim()
  || join(dshHome, 'backups', 'compaction-zh')

/** 时间戳后缀，备份不覆盖旧备份。 */
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)

/**
 * 备份一份再写。备份统一放到 DSH 数据目录下的 backups/compaction-zh，不再堆在 DSH 的配置目录里。
 * @param {string} file - 目标文件。
 */
function backup(file) {
  mkdirSync(BACKUP_DIR, { recursive: true })
  const suffix = uninstall ? 'uninstall' : 'compaction-zh'
  copyFileSync(file, join(BACKUP_DIR, `${basename(file)}.bak-${suffix}-${stamp}`))
}

if (!existsSync(patchFile) || !existsSync(pkgFile)) {
  console.error(`找不到 profile：${profileDir}`)
  console.error('用 --profile <名字> 指定，例如 --profile web')
  process.exit(1)
}

// ── 1. 预设里挂：官方 compaction-basic 原样保留，紧跟一条本插件 ──────────
//
// 为什么不能把 compaction-basic 的 name 换成插件：
//   `CompactionEngine extends Service`，构造函数里 `super(ctx, 'compaction')`
//   —— `compaction` 这个服务是官方那个实例注册的。把这一行换掉，组内就没人
//   提供 compaction 服务，command-compact、tool-result-pruner 和主循环全部
//   注入失败，整个预设 setup 失败。DSH 对 setup 失败的收尾是
//   emit session/disposed，于是会话一打开就从侧栏消失、标题回落成 session id。
//   正确做法是「旁挂」：官方那条不动，本插件排在它后面，inject 到官方引擎后
//   只替换 summarize 一个方法，服务提供者不变。
const originalPatch = readFileSync(patchFile, 'utf8')
let patchText = originalPatch
let repaired = 0
let added = 0

// 1a. 纠正历史坏挂法：name 曾被换成插件的，换回官方。
const badName = new RegExp(
  `(-\\s*id:\\s*compaction-basic\\s*\\r?\\n\\s*name:\\s*)['"]${PLUGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`,
  'g',
)
repaired = patchText.match(badName)?.length ?? 0
if (repaired > 0) patchText = patchText.replace(badName, `$1'${OFFICIAL}'`)

// 1b. 在每个 compaction-basic 条目后面补一条旁挂条目（已有就跳过）。
const lines = patchText.split(/\r?\n/)
const rebuilt = []
let foundBasic = 0
for (let i = 0; i < lines.length; i += 1) {
  const line = lines[i]
  rebuilt.push(line)
  const head = /^([ \t]*)- id: compaction-basic[ \t]*$/.exec(line)
  if (head === null) continue
  foundBasic += 1
  const indent = head[1]
  let cursor = i + 1
  // 本条的 name 行跟着原样输出
  if (cursor < lines.length && /^[ \t]*name:/.test(lines[cursor])) {
    rebuilt.push(lines[cursor])
    cursor += 1
  }
  const already = new RegExp(`^${indent}- id: ${SIDE_ID}\\b`)
  if (cursor < lines.length && already.test(lines[cursor])) {
    i = cursor - 1
    continue
  }
  rebuilt.push(`${indent}- id: ${SIDE_ID}`)
  rebuilt.push(`${indent}  name: '${PLUGIN}'`)
  added += 1
  i = cursor - 1
}
if (foundBasic === 0) {
  console.error('预设里找不到 compaction-basic 条目，无法挂载。')
  console.error('可能官方改过预设结构，请手动检查 cordis.patch.yml 里的 compaction 段。')
  process.exit(1)
}
patchText = rebuilt.join('\n')

// 1c. 卸载：把旁挂条目摘掉，官方那条保持原样。
if (uninstall) {
  const drop = new RegExp(`^[ \\t]*- id: ${SIDE_ID}[ \\t]*\\r?\\n[ \\t]*name:[^\\n]*\\r?\\n?`, 'gm')
  const dropped = patchText.match(drop)?.length ?? 0
  patchText = patchText.replace(drop, '')
  console.log(`旁挂条目已摘除 ${dropped} 处`)
} else {
  const notes = []
  if (repaired > 0) notes.push(`纠正 ${repaired} 处被替换的官方 name`)
  if (added > 0) notes.push(`新增旁挂 ${added} 处`)
  console.log(notes.length > 0 ? notes.join('，') : '预设里已经是旁挂状态，跳过。')
}

// ── 2. 顶层条目：配置页 + settings namespace 的宿主 ─────────────────────
//
// 关键在 `insert:`：profile 补丁里直接写 `- id: xxx / name: ...` 是「按 id
// 覆盖一条已经组合出来的条目」，那条记录不存在时会被静默丢掉，不会新增；
// 要真正往列表里加一条，必须写进 `insert:` 子列表（组合包自带补丁就是这么写的）。
// 之前写成裸条目，重启后日志里连 include:compaction-zh 都没有，entryId 仍是
// 预设里的那条，settings.describe() 自然也没有 compaction-zh 这个 namespace。
const topPattern = new RegExp(`^${MARK_OPEN}[\\s\\S]*?^${MARK_CLOSE}\\r?\\n?`, 'm')
const topBlock = [
  MARK_OPEN,
  '- insert:',
  `    - id: ${TOP_ID}`,
  `      name: '${PLUGIN}'`,
  MARK_CLOSE,
  '',
].join('\n')

let topBase = patchText.replace(topPattern, '').replace(/\s*$/, '')
topBase = topBase.length > 0 ? `${topBase}\n\n` : ''
if (uninstall) {
  patchText = topBase
  console.log('已移除顶层配置页宿主条目')
} else {
  patchText = `${topBase}${topBlock}`
  console.log('已在 profile 顶层插入配置页宿主条目（insert 形式）')
}

if (patchText !== originalPatch) {
  if (dryRun) {
    console.log('（dry-run）cordis.patch.yml 未写入')
  } else {
    backup(patchFile)
    writeFileSync(patchFile, patchText, 'utf8')
    console.log('cordis.patch.yml 已更新')
  }
}

// ── 3. package.json：link 依赖 + 组合包清单 ─────────────────────────────
const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
pkg.dependencies ??= {}
const linkPath = `link:${HERE.replace(/\\/g, '/')}`
let pkgChanged = false

if (uninstall) {
  if (pkg.dependencies[PLUGIN] !== undefined) {
    delete pkg.dependencies[PLUGIN]
    pkgChanged = true
    console.log(`依赖已移除：${PLUGIN}`)
  }
} else if (pkg.dependencies[PLUGIN] !== linkPath) {
  pkg.dependencies[PLUGIN] = linkPath
  pkgChanged = true
  console.log(`依赖已写入：${PLUGIN} → ${linkPath}`)
}

// 组合包清单决定它是否出现在「插件」页的已安装列表里。
pkg.dsh ??= {}
pkg.dsh.profile ??= {}
const bundles = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : []
const listed = bundles.includes(PLUGIN)

if (uninstall && listed) {
  pkg.dsh.profile.bundles = bundles.filter(name => name !== PLUGIN)
  pkgChanged = true
  console.log('已从组合包清单移除')
} else if (!uninstall && !listed) {
  pkg.dsh.profile.bundles = [...bundles, PLUGIN]
  pkgChanged = true
  console.log('已加入组合包清单')
}

if (pkgChanged) {
  if (dryRun) {
    console.log('（dry-run）package.json 未写入')
  } else {
    backup(pkgFile)
    writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
    console.log('package.json 已更新')
  }
}

// ── 4. 建立软链 ─────────────────────────────────────────────────────────
if (dryRun) {
  console.log('（dry-run）跳过 pnpm install')
} else {
  try {
    execFileSync('pnpm', ['install', '--offline'], {
      cwd: profileDir,
      encoding: 'utf8',
      stdio: 'pipe',
      shell: process.platform === 'win32',
    })
    console.log('依赖已链接（pnpm install --offline 成功）')
  } catch (error) {
    console.log('没能自动跑 pnpm install，请在该 profile 目录手动执行一次：')
    console.log(`  cd "${profileDir}" && pnpm install`)
    const stderr = error !== null && typeof error === 'object' && typeof error.stderr === 'string'
      ? error.stderr.trim().split('\n').slice(-4).join('\n')
      : ''
    if (stderr.length > 0) console.log(stderr)
  }
}

console.log('')
if (uninstall) {
  console.log('已还原官方压缩。重载 DSH 后生效。')
} else {
  console.log('挂载完成。重载 DSH 后：')
  console.log('  · 设置 → 压缩模板（或「插件」→ 已安装插件 → 压缩模板）里改开关与模板文件；')
  console.log('  · 压缩摘要会走中文模板。')
  console.log(`模板文件：${join(resolve(HERE), 'templates', 'compact-zh.md')}`)
  console.log('改完模板不用重新挂载，下次压缩自动生效。')
}
