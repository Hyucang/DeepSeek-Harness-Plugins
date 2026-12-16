/**
 * pwsh 描述改写：给每个 agent 作用域注册一个同名的 pwsh 影子，
 * 只替换 description，其余（execute / parameters / 门条件）原样继承。
 *
 * 目的：模型“挑工具”那一刻读的是工具描述，而不是人格。
 * 所以“读写文件用 read/edit”这条约束放在这里，比放 persona 命中率高。
 *
 * 说明：保留官方原描述（随版本更新自动带上新说明），只在末尾追加
 * “读写文件用 read/edit 等专用工具”的引导句，不再整段替换官方文案。
 *
 * 安全策略：全程 try/catch，失败只 warn，绝不让宿主或预设崩掉。
 */

export const name = 'pwsh-desc'
export const inject = ['tools']

/** 插件自己追加的引导句；官方描述原样保留在前面。 */
const GUIDE = [
  'For reading or editing file contents use the dedicated tools instead: read, edit, glob, grep.',
  'Using this tool to read or rewrite file contents costs an extra round trip and loses line numbers.',
].join(' ')

export function apply(ctx) {
  const log = (msg) => {
    try { ctx.logger?.warn?.(`[pwsh-desc] ${msg}`) } catch { /* ignore */ }
  }

  ctx.effect(() => ctx.on('agent/created', ({ agent }) => {
    try {
      const original = ctx.tools.get('pwsh', agent)
      if (original === undefined) {
        log('pwsh 尚未注册，跳过（该 agent 可能没挂 pwsh）')
        return
      }
      const base = typeof original.description === 'string' ? original.description.trim() : ''
      if (base.includes(GUIDE)) return
      const description = base === '' ? GUIDE : `${base} ${GUIDE}`
      agent.ctx.tools.register({ ...original, description })
    } catch (error) {
      log(`注册影子失败：${String(error?.message ?? error)}`)
    }
  }), 'pwsh-desc: agent/created')
}
