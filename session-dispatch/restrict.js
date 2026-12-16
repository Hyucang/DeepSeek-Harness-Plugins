/**
 * 把派发用的预设收紧到「只剩自己那四个工具」。
 *
 * `ctx.tools.restrict()` 只能点名 **全局** 工具（`view().restrictableNames` 不含本作用域
 * 自己注册的），而且限制只作用于从上层继承来的工具。所以这里反过来做：先算出全局
 * 有哪些工具，然后把这些全部 `deny` 掉——预设自己注册的四个不在全局里，自然留下。
 */
export const name = 'session-dispatch-restrict'
export const inject = ['tools']

const DEFAULT_KEEP = ['list_sessions', 'search_sessions', 'dispatch_to_session', 'dispatch_items', 'new_session']

function globalNames(tools) {
  /* 新版把枚举接口换成了 getAll()（旧的 definitions() 已删除）；
     两个都试，拿不到就返回空。 */
  let defs
  try {
    if (typeof tools.getAll === 'function') defs = tools.getAll()
    else if (typeof tools.definitions === 'function') defs = tools.definitions()
    else return []
  } catch {
    return []
  }
  if (defs === undefined || defs === null) return []
  const list = defs instanceof Map ? [...defs.values()] : (Array.isArray(defs) ? defs : [...defs])
  return list
    .map((item) => (item && typeof item.name === 'string' ? item.name : ''))
    .filter((name) => name !== '' && name !== 'run_code')
}

export function apply(ctx, config) {
  const tools = ctx.tools
  if (tools === undefined || typeof tools.restrict !== 'function') {
    console.warn('[session-dispatch] tools.restrict 不可用，派发预设维持原样')
    return
  }
  // 显式写了 keep: [] 就是「一个都不留」，不能退回默认值。
  const keep = new Set(
    Array.isArray(config && config.keep) ? config.keep.map(String) : DEFAULT_KEEP,
  )
  let applied = ''
  const mask = () => {
    const all = globalNames(tools)
    const deny = all.filter((name) => !keep.has(name))
    if (deny.length === 0) return
    const key = deny.slice().sort().join(',')
    if (key === applied) return
    applied = key
    try {
      tools.restrict({ deny })
      console.log('[session-dispatch] 已挡掉 ' + deny.length + ' 个全局工具：' + deny.join(', '))
    } catch (error) {
      applied = ''
      console.warn('[session-dispatch] 挡工具失败：', error && error.message ? error.message : error)
    }
  }
  mask()
  if (typeof ctx.on === 'function') {
    try {
      ctx.on('tools/change', mask)
    } catch {
      /* 老版本没有这个事件就算了 */
    }
  }
}
