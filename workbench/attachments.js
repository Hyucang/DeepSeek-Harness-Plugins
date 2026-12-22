/**
 * 一次派发期间暂存的图片。
 *
 * 面板把图片的 base64 交给 Host，Host 把它们放进这里并给调度台一张「清单」（img-1、img-2…）。
 * 调度台只需要在 dispatch_to_session / dispatch_items 里写 attachments: ['img-1']，
 * 真正的字节从这里取，不用让模型复述 base64。
 *
 * 并行派发时用 token 隔离：每次派发有自己的那一份，img-1 不会互相覆盖。
 * token 从 Host 传进工具会话：bindSession(sessionId, token)，工具侧用 tokenForSession 取。
 */

const KIB = 1024

/** token → items */
const pool = new Map()
/** 调度会话 id → token */
const sessionTokens = new Map()

function describeBytes(length) {
  const bytes = Number(length) || 0
  if (bytes >= KIB * KIB) return (bytes / (KIB * KIB)).toFixed(1) + ' MB'
  return Math.max(1, Math.round(bytes / KIB)) + ' KB'
}

/** 收下这一轮的图片，返回 { token, manifest }。 */
export function beginAttachments(list) {
  const items = []
  for (const entry of Array.isArray(list) ? list : []) {
    if (!entry || typeof entry !== 'object') continue
    const mediaType = typeof entry.mediaType === 'string' ? entry.mediaType : ''
    const data = typeof entry.data === 'string' ? entry.data : ''
    if (!mediaType.startsWith('image/') || data === '') continue
    items.push({
      id: 'img-' + (items.length + 1),
      mediaType,
      data,
      name: typeof entry.name === 'string' && entry.name !== '' ? entry.name : '',
    })
  }
  const token = String(Date.now()) + '-' + Math.random().toString(16).slice(2, 8)
  pool.set(token, items)
  return {
    token,
    manifest: items.map((item) => ({
      id: item.id,
      mediaType: item.mediaType,
      name: item.name,
      bytes: describeBytes(item.data.length * 0.75),
    })),
  }
}

/** 把 token 绑到这条调度会话上，工具侧按会话 id 取回。 */
export function bindSession(sessionId, token) {
  if (typeof sessionId !== 'string' || sessionId === '') return
  if (typeof token !== 'string' || token === '') return
  sessionTokens.set(sessionId, token)
}

/** 工具侧：这条会话这一轮用的是哪份图片。 */
export function tokenForSession(sessionId) {
  return sessionTokens.get(sessionId)
}

/** 这一轮结束，图片和绑定一起丢掉。 */
export function endAttachments(token, sessionId) {
  if (typeof token === 'string' && token !== '') pool.delete(token)
  if (typeof sessionId === 'string' && sessionId !== '') sessionTokens.delete(sessionId)
}

/** 按清单 id 取出真正的图片内容块：永远按用户贴图的先后顺序，模型写反了也不会乱。 */
export function resolveAttachments(ids, token) {
  if (!Array.isArray(ids) || ids.length === 0) return []
  const items = pool.get(token) || []
  const wanted = new Set(ids.map((id) => String(id || '').trim()).filter((id) => id !== ''))
  if (wanted.size === 0) return []
  const parts = []
  for (const item of items) {
    if (!wanted.has(item.id)) continue
    parts.push({
      type: 'image',
      mediaType: item.mediaType,
      data: item.data,
      name: item.id + (item.name !== '' ? '-' + item.name : ''),
    })
  }
  return parts
}
