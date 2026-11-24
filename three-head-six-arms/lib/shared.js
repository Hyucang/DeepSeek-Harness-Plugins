/**
 * 三头六臂 —— Host 半共用的小工具。
 *
 * 三块（MCP / 技能 / 工具）共用一个 HTTP 约定：
 *   · 读用 GET，写用 POST + application/json；
 *   · 响应统一 { ok, ... } / { ok: false, reason }；
 *   · 路由都挂在 /six-arms/* 下面。
 */
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** 一次写请求的请求体只有几十字节；超出上限直接拒绝。 */
const MAX_BODY_BYTES = 8 * 1024

export function sendJson(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
    ...extraHeaders,
  })
  res.end(text)
}

/** 取一个服务：不存在或未注入时返回 undefined，不抛错。 */
export function serviceOf(scope, name) {
  if (scope === undefined || scope === null) return undefined
  try {
    const direct = scope[name]
    if (direct !== undefined && direct !== null) return direct
  } catch {
    /* 落到 get() */
  }
  try {
    return typeof scope.get === 'function' ? scope.get(name) : undefined
  } catch {
    return undefined
  }
}

export function errorMessage(error) {
  try {
    return String(error && error.message !== undefined ? error.message : error)
  } catch {
    return '[unrenderable]'
  }
}

/** 读 JSON 请求体；不合法就带状态码抛出。 */
export async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) {
      throw Object.assign(new Error('请求体过大'), { status: 413 })
    }
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw Object.assign(new Error('请求体不是合法 JSON'), { status: 400 })
  }
}

/**
 * 只接受 POST + application/json 的处理器外壳。
 * GET 不该改状态；浏览器里的跨站页面也没法在不触发预检的情况下发出这种请求。
 * @returns true 表示已经处理（或已回错），调用方直接返回。
 */
export function requireJsonPost(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, reason: 'method-not-allowed' }, { allow: 'POST' })
    return true
  }
  if (!/^application\/json\b/i.test(String(req.headers?.['content-type'] ?? ''))) {
    sendJson(res, 415, { ok: false, reason: 'unsupported-media-type' })
    return true
  }
  return false
}

/** 读请求里的查询参数（没有就返回空表）。 */
export function queryOf(req) {
  try {
    return new URL(req.url ?? '/', 'http://localhost').searchParams
  } catch {
    return new URLSearchParams()
  }
}

/** 原子写：先写临时文件再改名，避免半截 JSON。 */
export async function writeJsonAtomic(path, data) {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}`
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  await rename(tmp, path)
}

/** `disabled` / `hidden` 这类开关既收布尔也收 1/0、'1'/'0'。 */
export function readFlag(value) {
  if (value === true || value === 1) return true
  if (typeof value === 'string') return value === '1' || value.toLowerCase() === 'true'
  return false
}
