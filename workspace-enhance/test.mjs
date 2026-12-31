import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import zlib from 'node:zlib'
import {
  collectAttachmentHashes, cleanupDeletedSessionResidue, releaseLiveSessionAgent,
  normalizeModeState, workspaceModeOf, setWorkspaceModeState,
} from './index.js'

async function exists(p) {
  try { await stat(p); return true } catch { return false }
}
const compressText = (text) => typeof zlib.zstdCompressSync === 'function'
  ? zlib.zstdCompressSync(Buffer.from(text))
  : Buffer.from(text)
const root = await mkdtemp(join(tmpdir(), 'workspace-enhance-test-'))
process.env.DSH_HOME = root
try {
  const hashA = 'a'.repeat(64)
  const hashB = 'b'.repeat(64)
  const hashC = 'c'.repeat(64)
  const att = join(root, 'attachments', 'v1')
  const imageA = join(att, 'objects', hashA.slice(0, 2), hashA)
  const imageB = join(att, 'objects', hashB.slice(0, 2), hashB)
  const fileObj = join(att, 'file-objects', hashC.slice(0, 2), hashC)
  const fileAlias = join(att, 'files', hashC.slice(0, 2), hashC, 'report.txt')
  for (const file of [imageA, imageB, fileObj, fileAlias]) {
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, 'x')
  }
  const ids = ['session-root', 'child-1']
  for (const id of ids) {
    await mkdir(join(root, 'rewind-snapshots', id), { recursive: true })
    await writeFile(join(root, 'rewind-snapshots', id, 'meta.json'), '{}')
    await mkdir(join(root, 'storages', 'session_projcache', 'sessions'), { recursive: true })
    await writeFile(join(root, 'storages', 'session_projcache', 'sessions', id + '.json'), '{}')
  }
  const remainingLog = join(root, 'remaining.log')
  await writeFile(remainingLog, compressText(JSON.stringify({ type: 'user/message', attachmentId: 'sha256:' + hashB })))
  const ctx = { get: (name) => name === 'sessionPersistence'
    ? { async list() { return [{ header: { id: 'session-remaining' }, location: { path: remainingLog } }] } }
    : undefined }
  const result = await cleanupDeletedSessionResidue(ctx, ids, new Set([hashA, hashB, hashC]))
  assert.equal(await exists(imageA), false, '独有的图片附件应删除')
  assert.equal(await exists(imageB), true, '其他会话引用的图片附件必须保留')
  assert.equal(await exists(fileObj), false, '独有的文件对象应删除')
  assert.equal(await exists(join(att, 'files', hashC.slice(0, 2), hashC)), false, '独有的文件别名目录应删除')
  for (const id of ids) {
    assert.equal(await exists(join(root, 'rewind-snapshots', id)), false, '回退快照应删除')
    assert.equal(await exists(join(root, 'storages', 'session_projcache', 'sessions', id + '.json')), false, '投影缓存应删除')
  }
  assert.equal(result.attachmentsSkipped, false)

  const hashD = 'd'.repeat(64)
  const imageD = join(att, 'objects', hashD.slice(0, 2), hashD)
  await mkdir(join(imageD, '..'), { recursive: true })
  await writeFile(imageD, 'x')
  const brokenCtx = { get: (name) => name === 'sessionPersistence'
    ? { async list() { return [{ header: { id: 'session-x' }, location: { path: join(root, 'missing.log') } }] } }
    : undefined }
  const skipped = await cleanupDeletedSessionResidue(brokenCtx, ['session-r2'], new Set([hashD]))
  assert.equal(skipped.attachmentsSkipped, true, '读不到剩余日志时应跳过附件清理')
  assert.equal(await exists(imageD), true, '无法确认时不能删附件')

  const deletedLog = join(root, 'deleted.log')
  const hashE = 'e'.repeat(64)
  await writeFile(deletedLog, compressText('{"attachmentId":"sha256:' + hashE + '"}'))
  const beforeCtx = { get: (name) => name === 'sessionPersistence'
    ? { async list() { return [{ header: { id: 'session-del' }, location: { path: deletedLog } }] } }
    : undefined }
  const collected = await collectAttachmentHashes(beforeCtx, ['session-del'])
  assert.equal(collected.has(hashE), true, '删除前应能从原始日志收集附件哈希')

  // 释放点开看过的空闲会话：按生命周期顺序收尾，并从 live 表摘掉
  const calls = []
  const liveId = 'session-live'
  const liveAgent = {
    status: 'idle',
    cancel(cause, options) { calls.push(['cancel', cause, options]) },
    async whenIdle() { calls.push(['whenIdle']) },
    scope: { async dispose() { calls.push(['scope']) } },
    session: { data: { async close() { calls.push(['close']) } } },
  }
  const agentStore = new Map([[liveId, { agent: liveAgent }]])
  const sessionStore = new Map([[liveId, { detach() { calls.push(['detach-session']); sessionStore.delete(liveId) } }]])
  const fakeAgents = {
    store: agentStore,
    get: (id) => agentStore.get(id)?.agent,
    detachEntered(entry) {
      calls.push(['detach-agent'])
      for (const [key, value] of agentStore) if (value === entry) agentStore.delete(key)
    },
  }
  const fakeSessions = { store: sessionStore, get: (id) => sessionStore.get(id) }
  const fakeCtx = {
    get: (name) => (name === 'agents' ? fakeAgents : name === 'sessions' ? fakeSessions : undefined),
  }
  const released = await releaseLiveSessionAgent(fakeCtx, liveId)
  assert.equal(released.live, true)
  assert.equal(released.released, true)
  assert.deepEqual(calls.map((call) => call[0]), ['cancel', 'whenIdle', 'scope', 'close', 'detach-agent', 'detach-session'])
  assert.equal(fakeAgents.get(liveId), undefined)

  const cold = await releaseLiveSessionAgent(fakeCtx, 'session-never-opened')
  assert.deepEqual(cold, { live: false, released: false })

  calls.length = 0
  liveAgent.status = 'running'
  agentStore.set(liveId, { agent: liveAgent })
  const running = await releaseLiveSessionAgent(fakeCtx, liveId)
  assert.equal(running.released, false)
  assert.equal(running.reason, 'running')
  assert.equal(calls.length, 0, '运行中的会话不能偷偷释放')

  // 工作区文件夹模式：默认、切换、持久化数据结构
  const smallTask = 'E:\\DeepSeek工作区\\小任务'
  const otherRoot = 'D:\\shared-root'
  const initial = normalizeModeState({ isolated: ['w-a', 'w-a', ''], shared: ['w-a', 'w-b'] })
  assert.deepEqual(initial, { isolated: ['w-a'], shared: ['w-b'] })
  assert.equal(workspaceModeOf(initial, 'w-a', otherRoot, smallTask), 'isolated', '明确选过单独文件夹')
  assert.equal(workspaceModeOf(initial, 'w-b', smallTask, smallTask), 'shared', '明确选过共享文件夹覆盖默认')
  assert.equal(workspaceModeOf(initial, 'w-c', smallTask, smallTask), 'isolated', '小任务默认单独文件夹')
  assert.equal(workspaceModeOf(initial, 'w-c', otherRoot, smallTask), 'shared', '其他工作区默认共享文件夹')
  const switched = setWorkspaceModeState(initial, 'w-c', 'isolated')
  assert.equal(workspaceModeOf(switched, 'w-c', otherRoot, smallTask), 'isolated', '切到单独文件夹')
  const back = setWorkspaceModeState(switched, 'w-c', 'shared')
  assert.equal(workspaceModeOf(back, 'w-c', otherRoot, smallTask), 'shared', '切回共享文件夹')
  assert.equal(initial.isolated.includes('w-c'), false, '切换不改原状态')
  console.log('workspace-enhance tests passed')
} finally {
  await rm(root, { recursive: true, force: true })
}
