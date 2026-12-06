/**
 * 三头六臂 · 工具分类 —— 用户自定义分组（可建子分类、可排序、可批量归位）。
 *
 * 分组是「扁平数组 + parent 指向」：最多两层，parent 只能是顶层分组。
 * 没手动分过的工具按老规则自动归类；手动归过的一直跟着走；分到已删除分组的落到「未分类」。
 * 数据存在 ~/.dsh/tool-manager/categories.json，换机复制这个文件即可。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const FILE_VERSION = 1
const UNCLASSIFIED = 'unclassified'
const MAX_GROUPS = 60
const MAX_NAME_LENGTH = 40

const DEFAULT_GROUPS = [
  { id: 'official', name: '官方内置' },
  { id: 'mcp', name: 'MCP' },
  { id: 'plugin', name: '插件' },
]

function cleanName(value) {
  if (typeof value !== 'string') return ''
  return value.replaceAll(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH)
}

function newId() {
  return `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

/**
 * 打开分类表。
 * @param {string} file 数据文件路径
 * @param {{ autoCategory: (name: string) => string }} options 没手动分时的自动分类
 */
export function createCategories(file, { autoCategory }) {
  let groups = DEFAULT_GROUPS.map((group) => ({ ...group }))
  let assign = {}

  const load = () => {
    try {
      if (!existsSync(file)) return
      const parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
      if (parsed?.version !== FILE_VERSION) return
      if (!Array.isArray(parsed.groups)) return
      const loaded = []
      const seen = new Set()
      for (const raw of parsed.groups) {
        if (raw === null || typeof raw !== 'object') continue
        const name = cleanName(raw.name)
        if (name === '' || seen.has(name)) continue
        const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : newId()
        if (loaded.some((group) => group.id === id)) continue
        const parent = typeof raw.parent === 'string' && raw.parent !== '' ? raw.parent : undefined
        loaded.push({ id, name, ...parent === undefined ? {} : { parent } })
        seen.add(name)
      }
      if (loaded.length === 0) return
      // 父分组必须存在，而且只能是顶层；不合规的升到顶层。
      for (const group of loaded) {
        if (group.parent === undefined) continue
        const parent = loaded.find((entry) => entry.id === group.parent)
        if (parent === undefined || parent.parent !== undefined || parent.id === group.id) delete group.parent
      }
      groups = loaded
      assign = {}
      for (const [name, group] of Object.entries(parsed.assign ?? {})) {
        if (typeof name === 'string' && name !== '' && typeof group === 'string' && group !== '') {
          assign[name] = group
        }
      }
    } catch {
      /* 文件坏了就用默认三组，不能挡住插件加载 */
    }
  }

  const save = () => {
    try {
      const payload = JSON.stringify({
        version: FILE_VERSION,
        groups,
        assign,
      }, null, 2)
      mkdirSync(dirname(file), { recursive: true })
      const temporary = `${file}.${process.pid}.tmp`
      writeFileSync(temporary, payload, 'utf8')
      renameSync(temporary, file)
    } catch {
      /* 写不进去就先用内存里的 */
    }
  }

  const fail = (message) => {
    throw new Error(message)
  }

  const nameTaken = (name, exceptId) => groups.some((group) => group.name === name && group.id !== exceptId)

  const parentOf = (id) => {
    const group = groups.find((entry) => entry.id === id)
    if (group === undefined) fail('分类不存在')
    return group.parent
  }

  const validParent = (parent) => {
    if (parent === undefined || parent === null || parent === '') return undefined
    const target = groups.find((entry) => entry.id === parent)
    if (target === undefined) fail('父分类不存在')
    if (target.parent !== undefined) fail('最多两层：子分类下不能再建子分类')
    return target.id
  }

  const create = ({ name, parent }) => {
    const clean = cleanName(name)
    if (clean === '') fail('分类名不能为空')
    if (clean === '未分类') fail('「未分类」是保留名')
    if (nameTaken(clean)) fail('已有同名分类')
    if (groups.length >= MAX_GROUPS) fail(`最多 ${MAX_GROUPS} 个分类`)
    const group = { id: newId(), name: clean }
    const parentId = validParent(parent)
    if (parentId !== undefined) group.parent = parentId
    groups.push(group)
    save()
    return group
  }

  const rename = ({ id, name }) => {
    const clean = cleanName(name)
    if (clean === '') fail('分类名不能为空')
    if (clean === '未分类') fail('「未分类」是保留名')
    const group = groups.find((entry) => entry.id === id)
    if (group === undefined) fail('分类不存在')
    if (nameTaken(clean, id)) fail('已有同名分类')
    group.name = clean
    save()
  }

  const remove = ({ id }) => {
    const group = groups.find((entry) => entry.id === id)
    if (group === undefined) fail('分类不存在')
    const doomed = new Set([id, ...groups.filter((entry) => entry.parent === id).map((entry) => entry.id)])
    groups = groups.filter((entry) => !doomed.has(entry.id))
    for (const [tool, groupId] of Object.entries(assign)) {
      if (doomed.has(groupId)) assign[tool] = UNCLASSIFIED
    }
    save()
  }

  const reorder = ({ ids }) => {
    if (!Array.isArray(ids)) fail('排序参数不对')
    const wanted = ids.filter((id) => typeof id === 'string' && groups.some((entry) => entry.id === id))
    const seen = new Set()
    const ordered = []
    for (const id of wanted) {
      if (seen.has(id)) continue
      seen.add(id)
      ordered.push(groups.find((entry) => entry.id === id))
    }
    for (const group of groups) if (!seen.has(group.id)) ordered.push(group)
    // 子分类跟在自己的父分类后面。
    const arranged = []
    for (const group of ordered) {
      if (group.parent !== undefined) continue
      arranged.push(group)
      for (const child of ordered) if (child.parent === group.id) arranged.push(child)
    }
    for (const group of ordered) if (!arranged.includes(group)) arranged.push(group)
    groups = arranged
    save()
  }

  const assignTools = ({ names, group }) => {
    if (!Array.isArray(names)) fail('要给出工具名')
    const target = group === UNCLASSIFIED ? UNCLASSIFIED : validGroupForAssign(group)
    for (const name of names) {
      if (typeof name !== 'string' || name === '') continue
      if (target === UNCLASSIFIED) assign[name] = UNCLASSIFIED
      else if (target === undefined) delete assign[name]
      else assign[name] = target
    }
    save()
  }

  const validGroupForAssign = (group) => {
    if (typeof group !== 'string' || group === '') fail('要给出目标分类')
    if (!groups.some((entry) => entry.id === group)) fail('分类不存在')
    return group
  }

  const view = () => ({
    groups: groups.map((group) => ({ ...group })),
    unclassified: UNCLASSIFIED,
    assign: { ...assign },
  })

  /** 工具最终落在哪个分组：手动优先，其次自动。 */
  const groupFor = (name) => {
    const manual = assign[name]
    if (manual !== undefined) {
      if (manual === UNCLASSIFIED) return UNCLASSIFIED
      if (groups.some((entry) => entry.id === manual)) return manual
      return UNCLASSIFIED
    }
    const auto = autoCategory(name)
    return groups.some((entry) => entry.id === auto) ? auto : UNCLASSIFIED
  }

  const has = (id) => groups.some((entry) => entry.id === id)

  load()
  return { view, groupFor, create, rename, remove, reorder, assign: assignTools, has, UNCLASSIFIED }
}
