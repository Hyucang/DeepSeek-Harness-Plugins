/**
 * 三头六臂 · 历史用量扫描 —— 读会话日志里每一次 tool/call。
 *
 * 会话日志是「多帧 zstd」：每个事件帧单独压缩，帧头是固定的 zstd 魔数。
 * Node 自带的解压只吃第一帧，所以这里按魔数切开、逐帧解，拼回整份 JSONL 再数。
 * 只统计 tool/call 事件（模型发起一次算一次），失败与否都算。
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const MAGIC = [0x28, 0xb5, 0x2f, 0xfd]
/** 一帧解不开时往后多带几帧再试（防止帧里恰好出现魔数）。 */
const MAX_FRAME_SPAN = 4

function frameOffsets(buffer) {
  const offsets = []
  for (let index = 0; index + 4 <= buffer.length; index += 1) {
    if (
      buffer[index] === MAGIC[0]
      && buffer[index + 1] === MAGIC[1]
      && buffer[index + 2] === MAGIC[2]
      && buffer[index + 3] === MAGIC[3]
    ) {
      offsets.push(index)
    }
  }
  return offsets
}

/** 把多帧 zstd 拼回一段文本。 */
function decodeFrames(buffer) {
  const offsets = frameOffsets(buffer)
  const parts = []
  for (let index = 0; index < offsets.length; index += 1) {
    let decoded
    for (let span = 1; span <= MAX_FRAME_SPAN && decoded === undefined; span += 1) {
      const start = offsets[index]
      const end = index + span < offsets.length ? offsets[index + span] : buffer.length
      try {
        // 一段里带进了下一帧也没关系：解压只消费第一帧，后面的字节会被忽略。
        decoded = zstdDecompressSync(buffer.subarray(start, end)).toString('utf8')
      } catch {
        /* 切短了：往后多带一帧再试 */
      }
    }
    if (decoded !== undefined) parts.push(decoded)
  }
  return parts.join('')
}

/**
 * 一个日志文件里的工具调用次数。
 * @param {Buffer} buffer 日志文件内容
 * @returns {Map<string, number>} 工具名 → 次数
 */
export function countToolCalls(buffer) {
  const counts = new Map()
  for (const line of decodeFrames(buffer).split('\n')) {
    if (line === '') continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (event?.type !== 'tool/call') continue
    const name = event?.data?.name
    if (typeof name !== 'string' || name === '') continue
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return counts
}

async function listLogFiles(root) {
  const found = []
  const walk = async (dir) => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile() && entry.name.endsWith('.zstd')) found.push(path)
    }
  }
  await walk(root)
  return found
}

/**
 * 扫描若干会话库目录，把新出现或内容变过的日志逐个交给 onFile。
 * @param {object} options
 * @param {string[]} options.dirs 会话库目录（不存在就跳过）
 * @param {Map<string, {size: number, mtimeMs: number}>} [options.known] 已扫过的文件
 * @param {{aborted: boolean, addEventListener: Function}} [options.signal] 取消信号
 * @param {(path: string, entry: {size: number, mtimeMs: number, counts: Map<string, number>}) => void} options.onFile
 * @param {() => void} [options.onProgress] 每处理一个文件回调一次
 */
export async function scanSessionFiles({ dirs, known, signal, onFile, onProgress }) {
  for (const root of dirs) {
    const files = await listLogFiles(root)
    for (const path of files) {
      if (signal?.aborted === true) return
      onProgress?.()
      let info
      try {
        info = await stat(path)
      } catch {
        continue
      }
      const cached = known?.get(path)
      if (cached !== undefined && cached.size === info.size && cached.mtimeMs === info.mtimeMs) continue
      let buffer
      try {
        buffer = await readFile(path)
      } catch {
        continue
      }
      let counts
      try {
        counts = countToolCalls(buffer)
      } catch {
        continue
      }
      onFile(path, { size: info.size, mtimeMs: info.mtimeMs, counts })
      // 让出事件循环，别把宿主卡住。
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
}
