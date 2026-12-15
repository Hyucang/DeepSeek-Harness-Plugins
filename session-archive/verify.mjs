/**
 * 交接书核验：拿会话原文当尺子，量存档里那几句「必须对得上」的话。
 *
 *   node verify.mjs            # 核所有已存档的会话
 *   node verify.mjs <sessionId>
 *
 * 只查硬事实，不评价文笔。硬事实错了，接手的人会做错事；文笔差只是难读。
 */
import { readFileSync, readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const ARCHIVE_DIR = join(homedir(), '.dsh', 'session-archive')
const SESSION_ROOT = join(homedir(), '.dsh', 'sessions')
const TAIL_BYTES = 4 * 1024 * 1024
const MAGIC = [0x28, 0xb5, 0x2f, 0xfd]

function findSessionFile(id) {
  for (const dir of readdirSync(SESSION_ROOT)) {
    const path = join(SESSION_ROOT, dir, id, 'session.v4.jsonl.zstd')
    try { statSync(path); return path } catch { /* 下一个 */ }
  }
  return ''
}

/** 只读文件尾部若干 MB，从第一个帧头开始解——尾部核对用不着整条会话。 */
function readTailEvents(path) {
  const size = statSync(path).size
  const start = Math.max(0, size - TAIL_BYTES)
  const buf = Buffer.alloc(size - start)
  const fd = openSync(path, 'r')
  readSync(fd, buf, 0, buf.length, start)
  closeSync(fd)
  const cuts = []
  for (let i = 0; i + 4 <= buf.length; i += 1) {
    if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) cuts.push(i)
  }
  let text = ''
  for (let k = 0; k < cuts.length; k += 1) {
    const seg = buf.subarray(cuts[k], k + 1 < cuts.length ? cuts[k + 1] : buf.length)
    try { text += zstdDecompressSync(seg).toString('utf8') } catch { /* 半帧，跳过 */ }
  }
  const events = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try { events.push(JSON.parse(line)) } catch { /* 断行，跳过 */ }
  }
  return events
}

const textOf = (c) => (Array.isArray(c) ? c.filter((p) => p?.type === 'text').map((p) => p.text).join('\n').trim() : '')
const messageOf = (d) => {
  const inner = d?.message && typeof d.message === 'object' ? d.message : null
  return { role: String((inner ? inner.role : d?.role) ?? ''), text: textOf(inner ? inner.content : d?.content) }
}
const strip = (t) => {
  const raw = String(t ?? '')
  if (/automatically generated checkpoint/i.test(raw)) return ''
  return raw
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<compacted-summary>[\s\S]*?<\/compacted-summary>/gi, '')
    .trim()
}

function tailOf(events, limit = 3) {
  let end = events.length
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i]
    if (!e || String(e.type ?? '') !== 'user/message') continue
    if (strip(messageOf(e.data).text).includes('项目交接整理')) { end = i; break }
  }
  const users = []
  for (let i = end - 1; i >= 0 && users.length < limit; i -= 1) {
    const e = events[i]
    if (!e || String(e.type ?? '') !== 'user/message') continue
    const { role, text } = messageOf(e.data)
    if (role !== '' && role !== 'user') continue
    const kind = String(e.data?.source?.kind ?? '')
    if (kind !== '' && kind !== 'user') continue
    const clean = strip(text).replace(/\s+/g, ' ')
    if (clean === '' || /^Time sampled/i.test(clean)) continue
    if (/^Current runtime context/i.test(clean)) continue
    if (/^[（(]?\s*(empty message|空消息|无内容)\s*[)）]?$/i.test(clean)) continue
    if (!/[\p{L}\p{N}]/u.test(clean)) continue
    if (clean.includes('项目交接整理')) continue
    users.push(clean)
  }
  return users.reverse()
}

/** 取某一节的正文，用来做「这句话出现在对的地方了吗」。 */
function section(md, keyword) {
  const m = md.match(new RegExp(`##[^\\n]*${keyword}[\\s\\S]*?(?=\\n##\\s|$)`))
  return m ? m[0] : ''
}

/** 比对用的指纹：去掉标点空白和图片占位符，取前 8 个字。 */
const fingerprint = (s) =>
  s
    .replace(/[［【\[]\s*(图|image)\s*#?\d+\s*[］】\]]/gi, '')
    .replace(/[\s\p{P}\p{S}]/gu, '')
    .slice(0, 8)

const archives = JSON.parse(readFileSync(join(ARCHIVE_DIR, 'archives.json'), 'utf8'))
const list = Array.isArray(archives) ? archives : archives.archives ?? []
const only = process.argv[2] ?? ''
const rows = []
let bad = 0

for (const a of list) {
  if (only && a.sessionId !== only) continue
  const md = a.brief ?? ''
  const issues = []
  const tail = (() => {
    const path = findSessionFile(a.sessionId)
    if (path === '') return null
    try { return tailOf(readTailEvents(path)) } catch (error) {
      if (process.env.DEBUG_TAIL) console.error('读尾部失败', a.sessionId, error.message)
      return null
    }
  })()

  if (process.env.DEBUG_TAIL) console.error('[debug]', a.sessionId.slice(7, 15), JSON.stringify(tail?.map((t) => t.slice(0, 30))))

  if ((a.briefCheck?.missing ?? []).length > 0) issues.push(`缺节 ${a.briefCheck.missing.length}`)
  if (!/20\d{2}\s*[-/年]\s*\d{1,2}/.test(md)) issues.push('无日期')
  if (/project-handoff|\.dsh[\\/]skills[\\/]/.test(section(md, '关键文件'))) issues.push('关键文件混入脚手架')
  // 「关键文件」里的绝对路径存在性这里不查：模板占位（planN.json / {货号}.txt）、
  // 已归档的会话目录、别处的历史路径都会命中，13 条里能报出 8 条噪声，不值得。
  // 真要核路径，挑几条手工看比全量自动更准。

  if (tail && tail.length > 0) {
    // 数组是从旧到新排的，要看的是最后一条。
    const last = tail[tail.length - 1]
    const fp = fingerprint(last)
    // 正文同样去标点再比：指纹无标点，正文带逗号就永远比不中。
    const flat = md.replace(/[\s\p{P}\p{S}]/gu, '')
    if (fp.length >= 4 && !flat.includes(fp)) issues.push(`最近一条用户消息没进正文（「${last.slice(0, 14)}」）`)
    if (/[？?]$/.test(last) && !section(md, '下一步').replace(/[\s\p{P}\p{S}]/gu, '').includes(fp)) {
      issues.push('最后一条是提问，但下一步里没有它')
    }
  }

  if (issues.length > 0) bad += 1
  rows.push({
    会话: a.sessionId.replace(/^session-/, '').slice(0, 8),
    字数: md.length,
    节: a.briefCheck?.sections ?? 0,
    体检: (a.briefCheck?.warnings ?? []).length,
    结论: issues.length === 0 ? '过' : issues.join('；'),
  })
}

console.log('')
for (const r of rows) {
  console.log(`${r.会话}  ${String(r.字数).padStart(6)} 字  ${r.节}/9 节  体检${r.体检}  ${r.结论}`)
}
console.log(`\n${rows.length} 条，${bad} 条有待核项\n`)
process.exitCode = bad > 0 ? 1 : 0
