/**
 * 三头六臂 · 启动/卡顿计时。
 *
 * 只做一件事：把时间线追加到 ~/.dsh/three-head-six-arms/timing.log，
 * 供排查「启动慢、切会话慢」用。超过 200KB 就截断重来，不会无限长。
 *
 * 每行：ISO 时间 | 进程运行秒数 | 来源 | 事件 | 附加数据
 */
import { appendFileSync, existsSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const DIR = join(homedir(), '.dsh', 'three-head-six-arms')
const FILE = join(DIR, 'timing.log')
const MAX_BYTES = 200 * 1024

function trimIfNeeded() {
  try {
    if (existsSync(FILE) && statSync(FILE).size > MAX_BYTES) writeFileSync(FILE, '', 'utf8')
  } catch {
    /* 日志而已，失败不打扰 */
  }
}

/**
 * @param {string} source host / client
 * @param {string} event 事件名
 * @param {Record<string, unknown>} [data]
 */
export function logTiming(source, event, data) {
  try {
    trimIfNeeded()
    const line = [
      new Date().toISOString(),
      `uptime=${process.uptime().toFixed(2)}s`,
      source,
      event,
      data === undefined ? '' : JSON.stringify(data),
    ].join(' | ')
    appendFileSync(FILE, `${line}\n`, 'utf8')
  } catch {
    /* 忽略 */
  }
}

/**
 * 事件循环卡顿探针：每 250ms 对一次表，实际延迟超过阈值就记一条。
 * 用来判断「慢」是主进程被堵住，还是别的原因。
 */
export function startLagProbe(durationMs = 20_000, thresholdMs = 80) {
  const started = Date.now()
  let expected = started + 250
  const timer = setInterval(() => {
    const now = Date.now()
    const lag = now - expected
    if (lag > thresholdMs) logTiming('host', 'loop-lag', { lagMs: lag, atMs: now - started })
    expected += 250
    if (now - started > durationMs) {
      clearInterval(timer)
      logTiming('host', 'lag-probe-end', { atMs: now - started })
    }
  }, 250)
  if (typeof timer.unref === 'function') timer.unref()
  return () => clearInterval(timer)
}
