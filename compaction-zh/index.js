/**
 * 自动压缩模板（compaction-zh）—— 换掉 DSH 压缩摘要的指令文本，其他一律不动。
 *
 * 做法：等 `compaction` 服务就绪后，给运行中的引擎实例替换 `summarize` 方法。
 * 官方 `BasicCompactionEngine.summarize()` 是唯一留出的子类钩子，而它的实现
 * 把指令文本写死在自己内部（不接受参数），所以"只改模板"必须自带一次
 * `ctx.llm.stream()` 调用。这里不去继承类、也不 import 任何官方运行时包：
 *
 *   - 引擎注册为 cordis 服务 `compaction`，实例方法可以被替换；
 *   - 引擎自己的 `regionDependencies()` 是 `this.summarize(...)` 动态取值，
 *     所以改实例属性即可生效，区间事务、缩短校验、事件落库全都还是官方的；
 *   - 请求本身只用 `ctx.llm.stream()` 这个公开服务，chunk 协议自己收，
 *     因此升级官方包不会因为导出结构变化而崩，最多是 chunk 字段变了 ——
 *     那种情况会报错并回退官方模板，不会让压缩卡死。
 *
 * 配置全部声明成 `.volatile()`：改完在设置界面直接生效，不用重启 DSH。
 * 因此这里不缓存配置，每次压缩时现读。
 *
 * 失败一律回退官方 `summarize`（可用 fallbackToOfficial 关掉）。
 */

import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import z from '@deepseek-ai/schemastery'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_TEMPLATE_FILE = join(HERE, 'templates', 'compact-zh.md')

/**
 * 模块加载时读到的模板正文，用作 `template` 字段的默认值。
 *
 * 为什么默认值不是空串：设置页的「模板正文」要把现有内容显示出来，界面只能
 * 从 settings 的 schema 默认值里取，读不到磁盘。默认值等于文件内容，界面一
 * 打开就是当前模板；用户改了就落成覆盖值，覆盖值优先。
 * 反过来，只要用户没改过（快照仍等于这里的内容），`readTemplate()` 会继续
 * 按 mtime 读文件 —— 直接编辑 templates/compact-zh.md 依然立即生效。
 */
const TEMPLATE_AT_LOAD = (() => {
  try {
    return readFileSync(DEFAULT_TEMPLATE_FILE, 'utf8')
  } catch {
    return ''
  }
})()
const LOG_DIR = process.env.COMPACTION_ZH_DIR !== undefined && process.env.COMPACTION_ZH_DIR.length > 0
  ? resolve(process.env.COMPACTION_ZH_DIR)
  : join(homedir(), '.dsh', 'compaction-zh')
const LOG_FILE = join(LOG_DIR, 'log.jsonl')
const LOG_MAX_BYTES = 256 * 1024

/** 纪要收集目录：一条纪要一个 md，另有一份 index.json 给界面读。 */
const SUMMARY_DIR = join(LOG_DIR, 'summaries')
const SUMMARY_INDEX = join(SUMMARY_DIR, 'index.json')
/** 界面里最多列多少条纪要、每条正文最多留多少字（settings 文档要控体积）。 */
const COLLECT_MAX = 10
const COLLECT_TEXT_MAX = 4000

/** 自带模板的名字与 id：设置页里显示成「记忆索引」。 */
const DEFAULT_TEMPLATE_ID = 'general'
const DEFAULT_TEMPLATE_NAME = '记忆索引'

/** 自己这个补丁挂在引擎实例上的标记，防止热重载叠两层。 */
const PATCH_FLAG = '__compactionZhPatch'

/**
 * 设置界面读写的那份配置所在的 namespace —— 等于 profile 顶层插件条目的 id。
 *
 * 为什么需要它：压缩引擎在 agent-preset 里被隔离（`isolate.compaction`），
 * 所以真正接管压缩的实例必须挂在 preset 内部；而设置表单只服务 profile
 * 顶层条目。两个实例共用同一份配置，preset 内的实例从宿主 `settings`
 * 服务的 describe 结果里读顶层条目那份值。
 */
const SHARED_NS = 'compaction-zh'

/** 会话级压缩设置：只追加的会话日志事件 / 折叠它的投影。 */
const SESSION_EVENT_TYPE = 'plugin:compaction-zh/session'
const SESSION_PROJECTION_KEY = 'compaction-zh-session'
/** 官方默认值（compaction-basic 的 config.ts），界面显示「默认」时用。 */
const OFFICIAL_THRESHOLD_RATIO = 0.9
const OFFICIAL_RETAIN_RATIO = 0.16

/**
 * 插件配置。全部 volatile —— 设置界面里改完立即生效，写入落在 profile 的 patch 层。
 * 非 volatile 的字段不会出现在设置表单里（宿主只投影 volatile 字段）。
 */
export const Config = z.object({
  enabled: z.boolean().default(true).volatile(),
  /** 'zh' 用中文模板；'en' 表示完全不接管，直接走官方实现。 */
  language: z.string().default('zh').volatile(),
  /**
   * 模板库：每个模板有 id / 名字 / 正文。默认一条「记忆索引」，
   * 正文取插件自带 templates/compact-zh.md 的内容；其他模板走界面「新建模板」。
   */
  templates: z.array(z.object({
    id: z.string().default(''),
    name: z.string().default(''),
    text: z.string().default(''),
  })).default([{ id: DEFAULT_TEMPLATE_ID, name: DEFAULT_TEMPLATE_NAME, text: TEMPLATE_AT_LOAD }]).volatile(),
  /**
   * 当前使用哪个模板（templates 里的 id）。
   *
   * 默认是空串 = 「没指定」，不是「用 general」：预设条目靠这个区别来判断
   * 自己要不要覆盖共享配置里的选择（见 mergeConfig）。空串时归一化会取
   * templates 里的第一条，所以行为跟以前一样。
   */
  activeTemplate: z.string().default('').volatile(),
  /** 兼容旧配置：没有 templates 时，这段文字当成唯一模板的正文。 */
  template: z.string().default('').volatile(),
  /** 每次压缩后把纪要正文收集起来（写文件，并同步到界面列表）。 */
  collect: z.boolean().default(true).volatile(),
  /** 收集到的最近几条纪要，由插件自己写，界面只读。templateId/templateName = 产出它的模板。 */
  collected: z.array(z.object({
    time: z.string().default(''),
    session: z.string().default(''),
    model: z.string().default(''),
    chars: z.number().default(0),
    text: z.string().default(''),
    templateId: z.string().default(''),
    templateName: z.string().default(''),
  })).default([]).volatile(),
  /**
   * 各预设当前用哪条模板，由插件自己写，界面只读（用来显示「这个模板被哪个预设用」）。
   * 压缩实例在预设内、写不进这条 namespace，所以先落到 instances.json，再由顶层实例同步过来。
   */
  instances: z.array(z.object({
    presetId: z.string().default(''),
    presetName: z.string().default(''),
    entryId: z.string().default(''),
    templateId: z.string().default(''),
    templateName: z.string().default(''),
    source: z.string().default(''),
    time: z.string().default(''),
  })).default([]).volatile(),
  /** 模板文件：相对插件目录，或绝对路径。留空用 templates/compact-zh.md。 */
  templateFile: z.string().default('').volatile(),
  /** 额外追加的节，插在「规则：」之前，不破坏主结构。 */
  extraSections: z.array(z.object({
    title: z.string().default(''),
    hint: z.string().default(''),
  })).default([]).volatile(),
  /** 摘要失败（报错/截断/输出为空）时，回退官方英文模板再试一次。 */
  fallbackToOfficial: z.boolean().default(true).volatile(),
  /** 是否把每次压缩的用量记到 ~/.dsh/compaction-zh/log.jsonl。 */
  log: z.boolean().default(true).volatile(),
  /** 启动时把诊断行写进 log.jsonl（entryId、namespace、是否接管、用的模板），排查用。 */
  verbose: z.boolean().default(true).volatile(),
})

const DEFAULTS = {
  enabled: true,
  language: 'zh',
  templates: [{ id: DEFAULT_TEMPLATE_ID, name: DEFAULT_TEMPLATE_NAME, text: TEMPLATE_AT_LOAD }],
  activeTemplate: DEFAULT_TEMPLATE_ID,
  template: '',
  templateFile: '',
  extraSections: [],
  fallbackToOfficial: true,
  log: true,
  verbose: true,
  collect: true,
  collected: [],
  instances: [],
}

/**
 * 读一个可能是 volatile 包装的字段。
 * @param {unknown} value - 配置里拿到的值，可能带 `get()`。
 * @param {unknown} fallback - 拿不到时用什么。
 * @returns {unknown} 实际值。
 */
function readValue(value, fallback) {
  if (value === undefined || value === null) return fallback
  if (typeof value === 'object' && typeof value.get === 'function') {
    const inner = value.get()
    return inner === undefined ? fallback : inner
  }
  return value
}

/**
 * 合并用户配置（兼容 volatile 包装与普通对象）。
 * @param {Record<string, unknown>} [raw] - cordis 传进来的配置原样。
 * @returns {typeof DEFAULTS} 归一化后的配置。
 */
function normalize(raw = {}) {
  const cfg = { ...DEFAULTS }
  if (raw === null || typeof raw !== 'object') return cfg

  const enabled = readValue(raw.enabled, DEFAULTS.enabled)
  if (typeof enabled === 'boolean') cfg.enabled = enabled

  const language = readValue(raw.language, DEFAULTS.language)
  if (typeof language === 'string' && language.length > 0) cfg.language = language

  const template = readValue(raw.template, DEFAULTS.template)
  if (typeof template === 'string') cfg.template = template

  // 模板库。旧配置里只有一段 template 文本时，把它当成唯一模板。
  const rawTemplates = readValue(raw.templates, undefined)
  if (Array.isArray(rawTemplates) && rawTemplates.length > 0) {
    cfg.templates = rawTemplates
      .filter(item => item !== null && typeof item === 'object')
      .map((item, index) => ({
        id: typeof item.id === 'string' && item.id.length > 0 ? item.id : `t${index}`,
        name: typeof item.name === 'string' && item.name.trim().length > 0 ? item.name.trim() : `模板 ${index + 1}`,
        text: typeof item.text === 'string' ? item.text : '',
      }))
  } else if (template.trim().length > 0) {
    cfg.templates = [{ id: DEFAULT_TEMPLATE_ID, name: DEFAULT_TEMPLATE_NAME, text: template }]
  }

  const activeTemplate = readValue(raw.activeTemplate, DEFAULTS.activeTemplate)
  if (typeof activeTemplate === 'string' && activeTemplate.length > 0) cfg.activeTemplate = activeTemplate
  else if (cfg.templates.length > 0) cfg.activeTemplate = cfg.templates[0].id

  const collect = readValue(raw.collect, DEFAULTS.collect)
  if (typeof collect === 'boolean') cfg.collect = collect

  const collected = readValue(raw.collected, DEFAULTS.collected)
  if (Array.isArray(collected)) {
    cfg.collected = collected
      .filter(item => item !== null && typeof item === 'object')
      .map(item => ({
        time: typeof item.time === 'string' ? item.time : '',
        session: typeof item.session === 'string' ? item.session : '',
        model: typeof item.model === 'string' ? item.model : '',
        chars: typeof item.chars === 'number' ? item.chars : 0,
        text: typeof item.text === 'string' ? item.text : '',
        templateId: typeof item.templateId === 'string' ? item.templateId : '',
        templateName: typeof item.templateName === 'string' ? item.templateName : '',
      }))
  }

  const templateFile = readValue(raw.templateFile, DEFAULTS.templateFile)
  if (typeof templateFile === 'string') cfg.templateFile = templateFile

  // 预设登记表：插件自己写的，这里只做形状过滤，压缩不用它。
  const instances = readValue(raw.instances, DEFAULTS.instances)
  if (Array.isArray(instances)) {
    cfg.instances = instances.filter(item => item !== null && typeof item === 'object')
  }

  for (const key of ['fallbackToOfficial', 'log', 'verbose']) {
    const value = readValue(raw[key], DEFAULTS[key])
    if (typeof value === 'boolean') cfg[key] = value
  }

  const sections = readValue(raw.extraSections, DEFAULTS.extraSections)
  if (Array.isArray(sections)) {
    cfg.extraSections = sections
      .filter(item => item !== null && typeof item === 'object')
      .map(item => ({
        title: typeof item.title === 'string' ? item.title.trim() : '',
        hint: typeof item.hint === 'string' ? item.hint.trim() : '',
      }))
      .filter(item => item.title.length > 0)
  }
  return cfg
}

/**
 * 允许预设条目自己指定的两个字段：用哪条模板、模板库本身。
 *
 * 只有这两个字段有「预设优先」的待遇，其余开关项仍然只听共享配置一份，
 * 免得同一个开关在两个地方各说一套。
 */
const OWNER_KEYS = ['activeTemplate', 'templates']

/**
 * 条目自己写了这个字段吗。
 *
 * 空串、空数组一律算「没写」：schema 默认值就是空，设置页清空一项也得到空值。
 * @param {Record<string, unknown> | null | undefined} raw - 条目自己的 config 原样。
 * @param {string} key - 字段名。
 * @returns {unknown} 显式写的值，没写时 undefined。
 */
function ownValue(raw, key) {
  if (raw === null || typeof raw !== 'object') return undefined
  const value = readValue(raw[key], undefined)
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') return value.trim().length > 0 ? value : undefined
  if (Array.isArray(value)) return value.length > 0 ? value : undefined
  return value
}

/**
 * 这份模板库是不是配置校验自动补上的默认值（就是插件自带那份）。
 *
 * 为什么需要这个判断：预设条目没写 templates 时，schema 也会给它补上一条
 * 「记忆索引」，内容等于 templates/compact-zh.md。若把这份当成「预设自己写的」，
 * 顶层模板库里改过的正文就会被它盖掉 —— 所以内容一致一律当没写。
 * @param {unknown} value - 预设条目里的 templates。
 * @returns {boolean} 是默认值时 true。
 */
function isDefaultTemplates(value) {
  if (!Array.isArray(value) || value.length !== 1) return false
  const item = value[0]
  if (item === null || typeof item !== 'object') return false
  return item.id === DEFAULT_TEMPLATE_ID
    && item.name === DEFAULT_TEMPLATE_NAME
    && typeof item.text === 'string'
    && item.text === TEMPLATE_AT_LOAD
}

/**
 * 合并条目自己的配置与共享配置（profile 顶层那份，设置界面写的就是它）。
 *
 * 默认共享优先 —— 开关、日志、回退这些只该有一处说了算。例外是「用哪份模板」：
 * activeTemplate 和 templates 允许预设条目自己写，这样每个预设能各用一条模板，
 * 而模板正文仍然只在顶层的模板库里维护一份。
 *
 * @param {Record<string, unknown>} own - 本条目自己的 config。
 * @param {Record<string, unknown> | null} shared - 顶层命名空间里那份值，读不到是 null。
 * @returns {Record<string, unknown>} 交给 normalize 的配置。
 */
function mergeConfig(own, shared) {
  if (shared === null || shared === undefined) return own
  if (own === null || typeof own !== 'object') return shared
  const merged = { ...own, ...shared }
  for (const key of OWNER_KEYS) {
    const value = ownValue(own, key)
    if (value === undefined) continue
    if (key === 'templates' && isDefaultTemplates(value)) continue
    merged[key] = value
  }
  return merged
}

/**
 * 从宿主 `settings` 服务读出设置界面存下的那份配置。
 *
 * 只有 profile 顶层条目会进 describe 列表，preset 内的实例借此拿到同一份值。
 * 任何一步拿不到都返回 null，退回条目自己的 config —— 读不到界面配置时
 * 压缩照跑，只是用默认模板。
 *
 * @param {object} ctx - cordis 插件上下文。
 * @returns {Record<string, unknown> | null} 界面配置原值，或 null。
 */
function sharedConfig(ctx) {
  try {
    const settings = typeof ctx.get === 'function' ? ctx.get('settings') : undefined
    if (settings === undefined || settings === null || typeof settings.describe !== 'function') return null
    const rows = settings.describe()
    if (!Array.isArray(rows)) return null
    const row = rows.find(candidate => candidate !== null && typeof candidate === 'object' && candidate.ns === SHARED_NS)
    if (row === undefined || row.value === null || typeof row.value !== 'object') return null
    return row.value
  } catch {
    return null
  }
}

/**
 * 读模板正文：内联优先，其次文件。文件按修改时间缓存，改完不用重启。
 * @param {typeof DEFAULTS} cfg - 归一化配置。
 * @returns {string} 模板正文。
 */
function readTemplate(cfg) {
  const active = activeTemplateOf(cfg)
  if (active !== undefined) {
    const text = typeof active.text === 'string' ? active.text : ''
    // 只有「和加载时的文件内容不一样」才算用户改过；否则继续跟文件走 mtime。
    if (text.trim().length > 0 && text.trim() !== TEMPLATE_AT_LOAD.trim()) return text
  }
  const file = cfg.templateFile.trim().length > 0
    ? (isAbsolute(cfg.templateFile) ? cfg.templateFile : resolve(HERE, cfg.templateFile))
    : DEFAULT_TEMPLATE_FILE
  const mtime = statSync(file).mtimeMs
  const cache = readTemplate.cache
  if (cache !== undefined && cache.file === file && cache.mtime === mtime) return cache.text
  const text = readFileSync(file, 'utf8')
  if (text.trim().length === 0) throw new Error(`模板文件是空的: ${file}`)
  readTemplate.cache = { file, mtime, text }
  return text
}

/**
 * 取当前模板。找不到就用列表里第一个。
 * @param {typeof DEFAULTS} cfg - 归一化配置。
 * @returns {{id: string, name: string, text: string}|undefined} 当前模板。
 */
function activeTemplateOf(cfg) {
  const list = Array.isArray(cfg.templates) ? cfg.templates : []
  if (list.length === 0) return undefined
  return list.find(item => item.id === cfg.activeTemplate) ?? list[0]
}

/**
 * 定下这次用哪条模板，并说清它从哪儿来。
 *
 * 指向不存在的 id 时回落列表第一条，不抛错 —— 抛错会拖垮整个预设。
 * @param {typeof DEFAULTS} cfg - 归一化配置。
 * @param {boolean} fromPreset - activeTemplate 是不是预设条目自己写的。
 * @returns {{template: {id: string, name: string, text: string}|undefined, source: 'preset'|'shared', missing: string}} 结果。
 */
function pickTemplate(cfg, fromPreset) {
  const list = Array.isArray(cfg.templates) ? cfg.templates : []
  const wanted = typeof cfg.activeTemplate === 'string' ? cfg.activeTemplate : ''
  const hit = list.find(item => item.id === wanted)
  return {
    template: hit ?? list[0],
    source: fromPreset ? 'preset' : 'shared',
    missing: hit === undefined && wanted.length > 0 ? wanted : '',
  }
}

/**
 * 会话级覆盖：只有三样东西，null 表示这一项没设（用上一级）。
 * @returns {{templateId: string|null, thresholdRatio: number|null, retainRatio: number|null}} 全空状态。
 */
function defaultSessionState() {
  return { templateId: null, thresholdRatio: null, retainRatio: null }
}

/**
 * 折叠一条会话日志事件成会话级覆盖。
 * 只认本插件的事件；字段缺省 = 保持，null / 空串 = 清掉。
 * @param {object} state - 之前的状态。
 * @param {object} event - 会话日志事件。
 * @returns {object} 新状态（没变时原样返回）。
 */
export function applySessionEvent(state, event) {
  const base = state !== null && typeof state === 'object' ? state : defaultSessionState()
  if (event === null || typeof event !== 'object' || event.type !== SESSION_EVENT_TYPE) return base
  const data = event.data !== null && typeof event.data === 'object' ? event.data : {}
  const next = { ...defaultSessionState(), ...base }
  let changed = false
  for (const key of ['templateId', 'thresholdRatio', 'retainRatio']) {
    if (!Object.prototype.hasOwnProperty.call(data, key)) continue
    const value = data[key]
    if (value === null || value === undefined || value === '') {
      if (next[key] !== null) { next[key] = null; changed = true }
    } else if (next[key] !== value) {
      next[key] = value
      changed = true
    }
  }
  return changed ? next : base
}

/**
 * 注册到 sessionProjections 的投影定义：重启恢复、fork 继承都靠折叠它。
 * @returns {object} 投影定义。
 */
export function sessionProjectionDefinition() {
  return {
    key: SESSION_PROJECTION_KEY,
    stateVersion: 1,
    stateSchema: {
      parse(value) {
        if (value === null || typeof value !== 'object') throw new Error('invalid compaction-zh session state')
        return {
          templateId: typeof value.templateId === 'string' && value.templateId.length > 0 ? value.templateId : null,
          thresholdRatio: typeof value.thresholdRatio === 'number' ? value.thresholdRatio : null,
          retainRatio: typeof value.retainRatio === 'number' ? value.retainRatio : null,
        }
      },
    },
    init: () => defaultSessionState(),
    apply: (state, event) => applySessionEvent(state, event),
  }
}

/** 整个进程只注册一次投影；多个实例共用同一个 handle。 */
let sessionProjectionHandle
let sessionProjectionPromise

/**
 * 确保会话投影已注册（失败只记一行日志，会话覆盖会退化成不可用，不影响压缩）。
 * @param {object} ctx - 插件上下文。
 * @returns {Promise<object|undefined>} 投影 handle。
 */
function ensureSessionProjection(ctx) {
  if (sessionProjectionHandle !== undefined) return Promise.resolve(sessionProjectionHandle)
  if (sessionProjectionPromise !== undefined) return sessionProjectionPromise
  sessionProjectionPromise = new Promise((resolve) => {
    let finished = false
    const finish = (value) => { if (!finished) { finished = true; resolve(value) } }
    const fail = (error) => {
      const message = error instanceof Error ? error.message : String(error)
      record({ time: new Date().toISOString(), mode: 'session-projection-failed', reason: message })
      sessionProjectionPromise = undefined
      finish(undefined)
    }
    try {
      // 必须经 inject 声明依赖再取服务：直接 ctx.get 在隔离的预设上下文里拿不到。
      ctx.inject(['sessionProjections'], (scope) => {
        try {
          const projections = typeof scope.get === 'function' ? scope.get('sessionProjections') : undefined
          if (projections === undefined || projections === null || typeof projections.register !== 'function') {
            finish(undefined)
            return
          }
          Promise.resolve(projections.register(sessionProjectionDefinition())).then((handle) => {
            sessionProjectionHandle = handle
            finish(handle)
          }).catch(fail)
        } catch (error) {
          fail(error)
        }
      })
    } catch (error) {
      fail(error)
    }
  })
  return sessionProjectionPromise
}

/** 测试用：注入一个假投影 handle（stateOf(session)）；传 undefined 清掉。 */
export function __setSessionProjectionForTest(handle) {
  sessionProjectionHandle = handle
  sessionProjectionPromise = handle === undefined ? undefined : Promise.resolve(handle)
}

/**
 * 读某个会话的覆盖值。读不到投影时当作「全没设」。
 * @param {object} session - 会话对象。
 * @returns {{templateId: string|null, thresholdRatio: number|null, retainRatio: number|null}} 覆盖值。
 */
function sessionStateOf(session) {
  const empty = defaultSessionState()
  if (session === null || session === undefined) return empty
  const handle = sessionProjectionHandle
  if (handle === undefined || handle === null || typeof handle.stateOf !== 'function') return empty
  try {
    const state = handle.stateOf(session)
    if (state === null || typeof state !== 'object') return empty
    return {
      templateId: typeof state.templateId === 'string' && state.templateId.length > 0 ? state.templateId : null,
      thresholdRatio: typeof state.thresholdRatio === 'number' && Number.isFinite(state.thresholdRatio) ? state.thresholdRatio : null,
      retainRatio: typeof state.retainRatio === 'number' && Number.isFinite(state.retainRatio) ? state.retainRatio : null,
    }
  } catch {
    return empty
  }
}

/**
 * 算出这个会话的触发线 / 保留线，并给出要临时套在引擎上的配置副本。
 *
 * 两条线不合法一律忽略（回落到引擎当前配置 / 官方默认），绝不抛错；
 * 会话设了保留线而引擎原来用 retainTokens 时，副本改成 retainRatio 并删掉 retainTokens（两者互斥）。
 *
 * @param {object} baseConfig - 引擎当前配置。
 * @param {{thresholdRatio: number|null, retainRatio: number|null}} state - 会话覆盖值。
 * @returns {{next: object|null, warnings: string[], thresholdRatio: number, retainRatio: number}} 结果。
 */
function pressureOverride(baseConfig, state) {
  const base = baseConfig !== null && typeof baseConfig === 'object' ? baseConfig : {}
  const warnings = []
  const baseThreshold = typeof base.thresholdRatio === 'number' && base.thresholdRatio > 0 && base.thresholdRatio <= 1
    ? base.thresholdRatio
    : OFFICIAL_THRESHOLD_RATIO
  const baseRetain = typeof base.retainRatio === 'number' && base.retainRatio > 0 && base.retainRatio < 1
    ? base.retainRatio
    : OFFICIAL_RETAIN_RATIO

  let threshold = baseThreshold
  let sessionThreshold = false
  if (state?.thresholdRatio !== null && state?.thresholdRatio !== undefined) {
    const value = state.thresholdRatio
    if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1) {
      threshold = value
      sessionThreshold = true
    } else {
      warnings.push(`会话的触发线 ${String(value)} 不合法（要 0 < 值 <= 1），已忽略`)
    }
  }

  let retain = baseRetain
  let sessionRetain = false
  if (state?.retainRatio !== null && state?.retainRatio !== undefined) {
    const value = state.retainRatio
    if (!(typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1)) {
      warnings.push(`会话的保留线 ${String(value)} 不合法（要 0 < 值 < 1），已忽略`)
    } else if (value >= threshold) {
      warnings.push(`会话的保留线 ${value} 不小于触发线 ${threshold}，已忽略`)
    } else {
      retain = value
      sessionRetain = true
    }
  }

  // 会话只调低了触发线，而现有的保留线反而比它高：放弃触发线覆盖。
  if (sessionThreshold && !sessionRetain && retain >= threshold) {
    warnings.push(`会话的触发线 ${threshold} 不大于现有保留线 ${retain}，已忽略`)
    threshold = baseThreshold
    sessionThreshold = false
  }

  let next = null
  if (sessionThreshold) next = { ...base, thresholdRatio: threshold }
  if (sessionRetain) {
    const current = next ?? base
    if (current.retainTail === true) {
      next = { ...current, retainRatio: retain }
      delete next.retainTokens
    } else {
      // 0.4 默认的保留形式是「在检查点里引用最近对话」，由 quoteRatio / quoteTokens 控制；
      // 会话保留线要落到这两个字段上，并拿掉绝对上限，否则 32K 会把比例卡死。
      next = { ...current, retainRatio: retain, quoteRatio: retain, quoteTokens: Number.MAX_SAFE_INTEGER }
      delete next.retainTokens
    }
  }
  return { next, warnings, thresholdRatio: threshold, retainRatio: retain }
}

/**
 * 收集一次压缩纪要：写一份 md，并更新 index.json 给界面读。
 * 任何失败都只是少一条纪要，绝不打断压缩。
 * @param {{session: string, model: string, text: string, templateId?: string, templateName?: string}} details - 这一条纪要的信息。
 */
function recordSummary(details) {
  try {
    const text = typeof details.text === 'string' ? details.text : ''
    if (text.trim().length === 0) return
    mkdirSync(SUMMARY_DIR, { recursive: true })
    const stamp = new Date().toISOString()
    const short = String(details.session ?? '').replace(/[^A-Za-z0-9]/g, '').slice(-8) || 'session'
    const file = join(SUMMARY_DIR, `${stamp.replace(/[:.]/g, '-')}-${short}.md`)
    const templateId = typeof details.templateId === 'string' ? details.templateId : ''
    const templateName = typeof details.templateName === 'string' ? details.templateName : ''
    const header = [
      `# 压缩纪要 ${stamp}`,
      '',
      `- 会话：${details.session ?? '未知'}`,
      `- 模型：${details.model ?? '未知'}`,
      `- 模板：${templateName.length > 0 ? templateName : '未记录'}`,
      `- 摘要字数：${text.length}`,
      '',
      '---',
      '',
      '',
    ].join('\n')
    writeFileSync(file, header + text, 'utf8')

    let index = []
    try {
      index = JSON.parse(readFileSync(SUMMARY_INDEX, 'utf8'))
    } catch {
      index = []
    }
    if (!Array.isArray(index)) index = []
    index.unshift({
      time: stamp,
      session: String(details.session ?? ''),
      model: String(details.model ?? ''),
      chars: text.length,
      text: text.slice(0, COLLECT_TEXT_MAX),
      templateId,
      templateName,
    })
    writeFileSync(SUMMARY_INDEX, JSON.stringify(index.slice(0, COLLECT_MAX)), 'utf8')
  } catch {
    // 收集失败不影响压缩。
  }
}

/** 本插件在 profile 里登记用的包名（预设行的 name 就是这个）。 */
const PLUGIN_NAME = '@local/compaction-zh'

/**
 * 递归找出条目树里本插件的行：group 行的 config 是子行数组，要钻进去。
 * @param {unknown} rows - 行数组。
 * @param {object[]} [out] - 收集结果。
 * @returns {object[]} 本插件的行。
 */
function findPluginRows(rows, out = []) {
  if (!Array.isArray(rows)) return out
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue
    if (row.name === PLUGIN_NAME) out.push(row)
    findPluginRows(row.config, out)
  }
  return out
}

/**
 * 从 profile 里各预设条目读出「这个预设用哪条模板」，给界面显示。
 *
 * 为什么不问运行中的实例：压缩引擎在预设内被隔离，那整棵子树共用同一个作用域，
 * 宿主的 `composedPreset()` 在那里问不到预设 id（实测 presetId 恒为 null）。
 * 而预设的 plugins 是静态声明，宿主 `configEditor.entries()` 能直接读到，
 * 既能拿到预设自己的中文名，也不依赖实例启动顺序。
 *
 * @param {object} ctx - 插件上下文（要 `configEditor` 服务）。
 * @param {Array<{id: string, name: string}>} sharedTemplates - 共享模板库，用来补模板名。
 * @param {string} sharedActive - 共享配置里当前选中的模板 id。
 * @returns {object[]} 界面用的登记行。
 */
function declaredInstances(ctx, sharedTemplates, sharedActive) {
  const out = []
  try {
    const editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined
    if (editor === null || editor === undefined || typeof editor.entries !== 'function') return out
    const entries = editor.entries()
    if (!Array.isArray(entries)) return out
    const nameOf = (list, id) => {
      const hit = Array.isArray(list) ? list.find(item => item !== null && typeof item === 'object' && item.id === id) : undefined
      return hit !== undefined && typeof hit.name === 'string' ? hit.name : id
    }
    for (const entry of entries) {
      const config = entry?.options?.config
      if (config === null || typeof config !== 'object' || Array.isArray(config)) continue
      const rows = findPluginRows(config.plugins)
      if (rows.length === 0) continue
      const presetId = typeof config.id === 'string' && config.id.length > 0
        ? config.id
        : String(entry?.options?.id ?? '')
      const presetName = typeof config.name === 'string' && config.name.trim().length > 0
        ? config.name.trim()
        : presetId
      for (const row of rows) {
        const own = row.config !== null && typeof row.config === 'object' && !Array.isArray(row.config) ? row.config : {}
        const ownActive = typeof own.activeTemplate === 'string' && own.activeTemplate.trim().length > 0
          ? own.activeTemplate.trim()
          : ''
        const templateId = ownActive.length > 0 ? ownActive : sharedActive
        const ownTemplates = Array.isArray(own.templates) ? own.templates : sharedTemplates
        out.push({
          presetId,
          presetName,
          entryId: typeof row.id === 'string' ? row.id : '',
          templateId,
          templateName: nameOf(ownTemplates, templateId),
          source: ownActive.length > 0 ? 'preset' : 'shared',
          time: '',
        })
      }
    }
  } catch {
    // 读不到就当作没有，界面会提示还没收到信息。
  }
  return out
}

/** 同步间隔（毫秒）：默认 5 秒；测试调小它，避免等 5 秒。 */
let syncIntervalMs = 5000

/** 测试用：调小/恢复同步间隔。 */
export function __setSyncIntervalForTest(ms) {
  syncIntervalMs = typeof ms === 'number' && ms > 0 ? ms : 5000
}

/**
 * 顶层实例把纪要列表和「各预设用哪条模板」推给设置界面。
 *
 * 为什么是顶层做：压缩发生在预设内，预设内的 settings 是隔离的一份，写不进
 * profile 顶层那条 namespace；顶层实例跟界面用的是同一份。
 * 只在内容真的变了才写，避免每 5 秒抢一次设置存储的写锁（抢不到会报 lock 超时）。
 * @param {object} ctx - 插件上下文（读服务用）。
 * @param {object} settings - 设置服务（写用；顶层这条跟界面同源）。
 * @returns {ReturnType<typeof setInterval>} 定时器，调用方负责清。
 */
function syncToSettings(ctx, settings) {
  /** 写失败后 30 秒内不再试：启动那几秒宿主也在写 profile，连着撞写锁只会刷日志。 */
  let nextTryAt = 0
  /** 上次成功推上去的内容：设置值偶发还没刷新时，靠它避免重复写。 */
  let lastSentCollected = ''
  let lastSentInstances = ''

  /** 一次 tick 里收集到的改动合并成一次写入；成功才记 lastSent。 */
  const pushOnce = (patch) => {
    if (Object.keys(patch).length === 0) return
    Promise.resolve(settings.update(SHARED_NS, patch)).then(() => {
      if (patch.collected !== undefined) lastSentCollected = JSON.stringify(patch.collected)
      if (patch.instances !== undefined) lastSentInstances = JSON.stringify(patch.instances)
    }).catch((error) => {
      const message = error instanceof Error ? error.message : String(error)
      nextTryAt = Date.now() + 30000
      record({ time: new Date().toISOString(), mode: 'settings-sync-failed', reason: message })
    })
  }

  const tick = () => {
    if (Date.now() < nextTryAt) return
    const shared = sharedConfig(ctx) ?? {}
    const patch = {}

    // 纪要：和设置里已有的那份比，一样就不写。
    try {
      const entries = JSON.parse(readFileSync(SUMMARY_INDEX, 'utf8'))
      if (Array.isArray(entries)) {
        const slim = entries.slice(0, COLLECT_MAX).map(item => ({
          time: typeof item.time === 'string' ? item.time : '',
          session: typeof item.session === 'string' ? item.session : '',
          model: typeof item.model === 'string' ? item.model : '',
          chars: typeof item.chars === 'number' ? item.chars : 0,
          text: typeof item.text === 'string' ? item.text : '',
          templateId: typeof item.templateId === 'string' ? item.templateId : '',
          templateName: typeof item.templateName === 'string' ? item.templateName : '',
        }))
        const serialized = JSON.stringify(slim)
        const stored = JSON.stringify(Array.isArray(shared.collected) ? shared.collected : [])
        if (serialized !== stored && serialized !== lastSentCollected) patch.collected = slim
      }
    } catch {
      // 还没有纪要文件，不动设置里的旧值。
    }

    // 各预设用哪条模板：同样只在和设置里不一样时才写。
    try {
      const sharedTemplates = Array.isArray(shared.templates) ? shared.templates : []
      // activeTemplate 可能是空串（表示「没指定」），此时实际用的是模板库第一条 ——
      // 必须换成真实的 id，否则界面拿它跟下拉里选中那条对不上。
      const sharedRaw = typeof shared.activeTemplate === 'string' ? shared.activeTemplate.trim() : ''
      const sharedActive = sharedRaw.length > 0
        ? sharedRaw
        : (typeof sharedTemplates[0]?.id === 'string' ? sharedTemplates[0].id : '')
      const rows = declaredInstances(ctx, sharedTemplates, sharedActive)
      const serialized = JSON.stringify(rows)
      const stored = JSON.stringify(Array.isArray(shared.instances) ? shared.instances : [])
      if (serialized !== stored && serialized !== lastSentInstances) patch.instances = rows
    } catch {
      // 读不到预设声明就保持上次的结果。
    }

    pushOnce(patch)
  }

  // 启动时先不 tick：宿主启动那几秒自己也在写 profile，立刻写设置会撞写锁超时；
  // 第一次推送留到 5 秒后，而且内容没变就不写。
  const timer = setInterval(tick, syncIntervalMs)
  timer.unref?.()
  return timer
}

/* ───────────────────── 会话级设置的读写接口 ───────────────────── */

let routesRegistered = false
let appendPluginRecordImpl = null
let appendModulePromise = null

/**
 * 取官方 appendPluginRecord：外部插件写会话日志必须走它 —— 它写的事件带
 * `ignorable: true`，不认识的插件事件只有带这个标记才会被保留；裸追加未知事件
 * 会让整条会话在下次启动时被拒载（storage-contract 的硬规则）。
 *
 * 官方这个函数在 `@deepseek-ai/dsh-session-store`（不是 dsh-session）。
 * @returns {Promise<Function|null>} 函数，拿不到是 null。
 */
async function loadAppendPluginRecord() {
  if (typeof appendPluginRecordImpl === 'function') return appendPluginRecordImpl
  if (appendModulePromise !== null) return appendModulePromise
  appendModulePromise = (async () => {
    const candidates = []
    const resources = typeof process.resourcesPath === 'string' ? process.resourcesPath : ''
    if (resources !== '') {
      candidates.push(pathToFileURL(join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-session-store', 'lib', 'index.js')).href)
      candidates.push(pathToFileURL(join(resources, 'app.asar.unpacked', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-session-store', 'lib', 'index.js')).href)
    }
    candidates.push('@deepseek-ai/dsh-session-store')
    for (const spec of candidates) {
      try {
        const mod = await import(spec)
        if (mod !== null && mod !== undefined && typeof mod.appendPluginRecord === 'function') {
          appendPluginRecordImpl = mod.appendPluginRecord
          return appendPluginRecordImpl
        }
      } catch {
        // 试下一个候选。
      }
    }
    appendModulePromise = null
    return null
  })()
  return appendModulePromise
}

/** 测试用：注入假的 appendPluginRecord；传 null 清掉让加载器重新找。 */
export function __setAppendPluginRecordForTest(fn) {
  appendPluginRecordImpl = typeof fn === 'function' ? fn : null
  appendModulePromise = null
}

/**
 * 往会话日志追加一条会话级设置事件。
 *
 * 只认官方 appendPluginRecord：拿不到或它抛错时绝不裸追加（裸追加会让会话下次
 * 启动被判坏），直接返回失败结果给路由回 503。
 * @param {object} ctx - 插件上下文。
 * @param {object} session - 会话对象。
 * @param {object} data - 事件数据。
 * @returns {Promise<{ok: boolean, seq?: number, status?: number, reason?: string}>} 结果。
 */
export async function appendSessionEvent(ctx, session, data) {
  const sessionId = String(session?.id ?? '')
  let appendFn = null
  try {
    appendFn = await loadAppendPluginRecord()
  } catch {
    appendFn = null
  }
  if (typeof appendFn !== 'function') {
    const reason = '无法写入会话日志：找不到 appendPluginRecord（dsh-session-store）'
    ctx.logger?.warn?.(`[compaction-zh] ${reason}`)
    record({ time: new Date().toISOString(), mode: 'session-set-failed', sessionId, reason })
    return { ok: false, status: 503, reason }
  }
  try {
    const seq = appendFn(session, SESSION_EVENT_TYPE, data)
    return { ok: true, seq }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const reason = `无法写入会话日志：${message}`
    ctx.logger?.warn?.(`[compaction-zh] ${reason}`)
    record({ time: new Date().toISOString(), mode: 'session-set-failed', sessionId, reason })
    return { ok: false, status: 503, reason }
  }
}

/**
 * 给浏览器半侧用的会话接口：读当前会话的覆盖值 / 写一条覆盖事件。
 *
 * 写操作走 GET + x-dsh-client 头（宿主 webServer 只收 GET/HEAD），跟人格库插件同一个做法。
 * @param {object} ctx - 插件上下文。
 */
function registerSessionRoutes(ctx) {
  if (routesRegistered) return
  try {
    // 必须经 inject 声明依赖再取服务（直接 ctx.get 拿不到 webServer，实测 routes-unavailable）。
    ctx.inject(['webServer'], (scope) => {
      const webServer = typeof scope.get === 'function' ? scope.get('webServer') : undefined
      if (webServer === undefined || webServer === null || typeof webServer.register !== 'function') {
        record({ time: new Date().toISOString(), mode: 'routes-unavailable', reason: 'webServer 不可用' })
        return
      }
      registerRoutesWith(ctx, webServer)
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    record({ time: new Date().toISOString(), mode: 'routes-failed', reason: message })
  }
}

/** 正在分块接收的纪要编辑：time -> { total, parts }。 */
const summarySaves = new Map()

/** 读 index.json（拿的是最新一份）。 */
function readSummaryIndex() {
  try {
    const index = JSON.parse(readFileSync(SUMMARY_INDEX, 'utf8'))
    return Array.isArray(index) ? index : []
  } catch {
    return []
  }
}

/**
 * 按时间找到一条纪要的文件路径与正文（去掉头部的元信息）。
 * @param {string} time - index 里那条纪要的 time。
 * @returns {{error?: string, status?: number, entry?: object, file?: string, body?: string}} 结果。
 */
export function readSummaryBody(time) {
  const index = readSummaryIndex()
  const entry = index.find(item => item !== null && typeof item === 'object' && item.time === time)
  if (entry === undefined) return { error: '找不到这条纪要', status: 404 }
  const short = String(entry.session ?? '').replace(/[^A-Za-z0-9]/g, '').slice(-8) || 'session'
  let file = join(SUMMARY_DIR, `${String(time).replace(/[:.]/g, '-')}-${short}.md`)
  let content = ''
  try { content = readFileSync(file, 'utf8') } catch {
    // 文件名对不上时按时间戳前缀扫目录兜底。
    try {
      const prefix = `${String(time).replace(/[:.]/g, '-')}-`
      const hit = readdirSync(SUMMARY_DIR).find(name => name.startsWith(prefix))
      if (hit !== undefined) {
        file = join(SUMMARY_DIR, hit)
        content = readFileSync(file, 'utf8')
      }
    } catch { content = '' }
  }
  if (content === '') return { error: '找不到这条纪要的文件', status: 404 }
  const marker = '\n---\n\n'
  const at = content.indexOf(marker)
  return { entry, file, body: at >= 0 ? content.slice(at + marker.length) : content }
}

/**
 * 把改过的纪要正文写回 md 文件和 index.json。
 * @param {string} time - 纪要的 time。
 * @param {string} text - 新正文。
 * @returns {{error?: string, status?: number}} 结果。
 */
export function writeSummaryBody(time, text) {
  const found = readSummaryBody(time)
  if (found.error !== undefined) return found
  const entry = found.entry
  const header = [
    `# 压缩纪要 ${time}`,
    '',
    `- 会话：${entry.session ?? '未知'}`,
    `- 模型：${entry.model ?? '未知'}`,
    `- 模板：${typeof entry.templateName === 'string' && entry.templateName.length > 0 ? entry.templateName : '未记录'}`,
    `- 摘要字数：${text.length}`,
    '',
    '---',
    '',
    '',
  ].join('\n')
  try {
    writeFileSync(found.file, header + text, 'utf8')
    const next = readSummaryIndex().map(item => (item !== null && typeof item === 'object' && item.time === time
      ? { ...item, chars: text.length, text: text.slice(0, COLLECT_TEXT_MAX) }
      : item))
    writeFileSync(SUMMARY_INDEX, JSON.stringify(next), 'utf8')
    return {}
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), status: 500 }
  }
}

/** 真正把会话接口挂上 webServer（webServer 已就绪时调用）。 */
function registerRoutesWith(ctx, webServer) {
  if (routesRegistered) return
  const sendJson = (res, status, body) => {
    const text = JSON.stringify(body)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(text),
    })
    res.end(text)
  }
  const isLoopback = (host) => /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(host ?? '').trim())
  const guard = (req, res, write = false) => {
    if (!isLoopback(req.headers?.host)) { sendJson(res, 403, { ok: false, reason: 'forbidden-host' }); return false }
    if (write && req.headers?.['x-dsh-client'] !== '1') { sendJson(res, 400, { ok: false, reason: 'missing-client-header' }); return false }
    return true
  }
  const wrap = handler => async (req, res) => {
    try { await handler(req, res) } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      record({ time: new Date().toISOString(), mode: 'session-route-failed', reason: message })
      if (!res.headersSent) sendJson(res, 500, { ok: false, reason: message })
    }
  }
  const paramsOf = (req) => { try { return new URL(req.url ?? '/', 'http://localhost').searchParams } catch { return new URLSearchParams() } }
  const findSession = (id) => {
    try {
      const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
      if (sessions === undefined || sessions === null || typeof sessions.get !== 'function') return undefined
      const sid = String(id ?? '').trim()
      if (sid.length === 0) return undefined
      return sessions.get(sid) ?? sessions.get(sid.startsWith('session-') ? sid : `session-${sid}`)
    } catch { return undefined }
  }
  const sharedInfo = () => {
    const shared = sharedConfig(ctx) ?? {}
    const templates = Array.isArray(shared.templates) ? shared.templates : []
    const raw = typeof shared.activeTemplate === 'string' ? shared.activeTemplate.trim() : ''
    const active = raw.length > 0 ? raw : (typeof templates[0]?.id === 'string' ? templates[0].id : '')
    return { templates, active }
  }
  const describeSession = (session) => {
    const { templates, active } = sharedInfo()
    const rows = declaredInstances(ctx, templates, active)
    let presetId = ''
    try {
      const presets = typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined
      if (presets !== null && presets !== undefined && typeof presets.presetForSession === 'function') presetId = presets.presetForSession(session) ?? ''
    } catch { presetId = '' }
    const presetRow = rows.find(item => item.presetId === presetId)
    const state = sessionStateOf(session)
    let templateId = presetRow !== undefined ? presetRow.templateId : active
    let templateSource = presetRow !== undefined && presetRow.source === 'preset' ? 'preset' : 'shared'
    if (state.templateId !== null && templates.some(item => item.id === state.templateId)) {
      templateId = state.templateId
      templateSource = 'session'
    }
    const template = templates.find(item => item.id === templateId)
    const pressure = pressureOverride({ thresholdRatio: OFFICIAL_THRESHOLD_RATIO, retainRatio: OFFICIAL_RETAIN_RATIO }, state)
    return {
      ok: true,
      sessionFound: session !== undefined,
      sessionId: session?.id === undefined ? null : String(session.id),
      templates: templates.map(item => ({ id: item.id, name: item.name })),
      session: state,
      effective: {
        templateId,
        templateName: template === undefined ? templateId : template.name,
        templateSource,
        thresholdRatio: pressure.thresholdRatio,
        retainRatio: pressure.retainRatio,
      },
      defaults: {
        templateId: active,
        templateName: templates.find(item => item.id === active)?.name ?? active,
        thresholdRatio: OFFICIAL_THRESHOLD_RATIO,
        retainRatio: OFFICIAL_RETAIN_RATIO,
      },
    }
  }

  const disposers = []
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/compaction-zh/session',
    handler: wrap(async (req, res) => {
      if (!guard(req, res)) return
      const id = paramsOf(req).get('id') ?? ''
      const session = findSession(id)
      sendJson(res, 200, describeSession(session))
    }),
  }))
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/compaction-zh/session/set',
    handler: wrap(async (req, res) => {
      if (!guard(req, res, true)) return
      const params = paramsOf(req)
      const session = findSession(params.get('id') ?? '')
      if (session === undefined) { sendJson(res, 404, { ok: false, reason: '会话不存在或尚未加载' }); return }
      const before = sessionStateOf(session)
      const data = {}
      if (params.get('reset') === '1') {
        data.templateId = null
        data.thresholdRatio = null
        data.retainRatio = null
      } else {
        if (params.has('templateId')) {
          const raw = String(params.get('templateId') ?? '').trim()
          if (raw === '') data.templateId = null
          else {
            const { templates } = sharedInfo()
            if (!templates.some(item => item.id === raw)) { sendJson(res, 400, { ok: false, reason: `模板不存在：${raw}` }); return }
            data.templateId = raw
          }
        }
        if (params.has('thresholdRatio')) {
          const raw = String(params.get('thresholdRatio') ?? '').trim()
          if (raw === '') data.thresholdRatio = null
          else {
            const value = Number(raw)
            if (!Number.isFinite(value) || value <= 0 || value > 1) { sendJson(res, 400, { ok: false, reason: '触发线要填 0 到 1 之间的小数（例如 0.8）' }); return }
            data.thresholdRatio = value
          }
        }
        if (params.has('retainRatio')) {
          const raw = String(params.get('retainRatio') ?? '').trim()
          if (raw === '') data.retainRatio = null
          else {
            const value = Number(raw)
            if (!Number.isFinite(value) || value <= 0 || value >= 1) { sendJson(res, 400, { ok: false, reason: '保留线要填 0 到 1 之间的小数（例如 0.16）' }); return }
            data.retainRatio = value
          }
        }
      }
      // 落盘前按「合并后的结果」校验一次：保留线必须小于触发线。
      const after = applySessionEvent(before, { type: SESSION_EVENT_TYPE, data })
      const threshold = after.thresholdRatio ?? OFFICIAL_THRESHOLD_RATIO
      const retain = after.retainRatio ?? OFFICIAL_RETAIN_RATIO
      if (after.retainRatio !== null && after.retainRatio >= threshold) {
        sendJson(res, 400, { ok: false, reason: `保留线 ${after.retainRatio} 必须小于触发线 ${threshold}` })
        return
      }
      if (after.retainRatio === null && after.thresholdRatio !== null && after.thresholdRatio <= retain) {
        sendJson(res, 400, { ok: false, reason: `触发线 ${threshold} 必须大于保留线 ${retain}` })
        return
      }
      const appended = await appendSessionEvent(ctx, session, data)
      if (!appended.ok) {
        sendJson(res, appended.status ?? 503, { ok: false, reason: appended.reason })
        return
      }
      record({ time: new Date().toISOString(), mode: 'session-set', sessionId: String(session.id ?? ''), data, seq: appended.seq ?? null })
      sendJson(res, 200, { ok: true, session: after, effective: describeSession(session).effective })
    }),
  }))
  // 收集页：读一条纪要的全文（index 里只存了前 4000 字，全文在 md 文件里）。
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/compaction-zh/summary',
    handler: wrap(async (req, res) => {
      if (!guard(req, res)) return
      const time = paramsOf(req).get('time') ?? ''
      const found = readSummaryBody(time)
      if (found.error !== undefined) { sendJson(res, found.status ?? 404, { ok: false, reason: found.error }); return }
      sendJson(res, 200, {
        ok: true,
        time,
        session: found.entry.session ?? '',
        model: found.entry.model ?? '',
        text: found.body,
      })
    }),
  }))
  // 收集页：把改过的全文写回。GET 有长度限制，所以正文按 500 字一段分块发过来。
  disposers.push(webServer.register({
    kind: 'exact',
    path: '/compaction-zh/summary/save',
    handler: wrap(async (req, res) => {
      if (!guard(req, res, true)) return
      const params = paramsOf(req)
      const time = params.get('time') ?? ''
      const seq = Number(params.get('seq'))
      const total = Number(params.get('total'))
      const text = params.get('text') ?? ''
      if (!Number.isInteger(seq) || !Number.isInteger(total) || total < 1 || seq < 0 || seq >= total) {
        sendJson(res, 400, { ok: false, reason: '分块参数不合法' })
        return
      }
      let bag = summarySaves.get(time)
      if (bag === undefined || bag.total !== total || bag.parts.length !== seq) {
        if (seq !== 0) { sendJson(res, 400, { ok: false, reason: '分块顺序不对，请重新保存' }); return }
        bag = { total, parts: [] }
        summarySaves.set(time, bag)
      }
      bag.parts.push(text)
      if (bag.parts.length >= total) {
        summarySaves.delete(time)
        const joined = bag.parts.join('')
        const written = writeSummaryBody(time, joined)
        if (written.error !== undefined) { sendJson(res, written.status ?? 400, { ok: false, reason: written.error }); return }
        record({ time: new Date().toISOString(), mode: 'summary-edited', summaryTime: time, chars: joined.length })
        sendJson(res, 200, { ok: true, done: true, chars: joined.length })
        return
      }
      sendJson(res, 200, { ok: true, done: false })
    }),
  }))
  routesRegistered = true
  const dispose = () => {
    routesRegistered = false
    for (const off of disposers) { try { off?.() } catch { /* 忽略 */ } }
  }
  try { ctx.effect(() => dispose, 'compaction-zh: session routes') } catch { /* 忽略 */ }
}

/**
 * 组装最终指令：模板正文 + 追加节。
 * @param {string} template - 模板正文。
 * @param {Array<{title: string, hint: string}>} sections - 追加节。
 * @returns {string} 要发给模型的指令文本。
 */
function buildInstruction(template, sections) {
  if (sections.length === 0) return template
  const extra = sections
    .map(section => `## ${section.title}\n- [${section.hint.length > 0 ? section.hint : '按实际情况填写'}]`)
    .join('\n\n')
  // 插在「规则：」之前，保持规则段永远是最后一块；找不到就接在末尾。
  const anchor = template.lastIndexOf('\n规则：')
  if (anchor < 0) return `${template.trimEnd()}\n\n${extra}\n`
  return `${template.slice(0, anchor).trimEnd()}\n\n${extra}\n${template.slice(anchor)}`
}

/**
 * 复刻官方的目标模型解析顺序：显式配置 → 最近一次路由的请求头 → AgentOptions。
 * @param {object} engine - 压缩引擎实例（读它的 config）。
 * @param {object} agent - 当前 agent。
 * @returns {{provider: string, model: string} | undefined} 摘要调用用的模型。
 */
function resolveTarget(engine, agent) {
  const config = engine?.config ?? {}
  if (
    typeof config.summarizationProvider === 'string' && config.summarizationProvider.length > 0
    && typeof config.summarizationModel === 'string' && config.summarizationModel.length > 0
  ) {
    return { provider: config.summarizationProvider, model: config.summarizationModel }
  }
  let header
  try {
    header = agent?.session?.requestHeader?.()?.config
  } catch {
    header = undefined
  }
  if (header !== undefined && typeof header.provider === 'string' && header.provider.length > 0
    && typeof header.model === 'string' && header.model.length > 0) {
    return { provider: header.provider, model: header.model }
  }
  const options = agent?.options
  if (options !== undefined && typeof options.provider === 'string' && options.provider.length > 0
    && typeof options.model === 'string' && options.model.length > 0) {
    return { provider: options.provider, model: options.model }
  }
  return undefined
}

/**
 * 读摘要输出上限。引擎已把 headroom 折算进这个值，拿不到就交给适配器默认。
 * @param {object} engine - 压缩引擎实例。
 * @returns {number | undefined} 正整数或 undefined。
 */
function resolveMaxTokens(engine) {
  const value = engine?.config?.maxTokens
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/**
 * 收一次流：只保留文本块，顺带记下用量和终止原因。
 * @param {AsyncIterable<object>} stream - `ctx.llm.stream()` 的返回。
 * @returns {Promise<{text: string, usage?: object, finish?: object}>} 文本与调用元数据。
 */
async function collect(stream) {
  /** @type {Map<number, {type: string, text: string}>} */
  const blocks = new Map()
  let usage
  let finish
  for await (const chunk of stream) {
    if (chunk === null || typeof chunk !== 'object') continue
    switch (chunk.type) {
      case 'block-start':
        blocks.set(chunk.index, { type: chunk.blockType, text: '' })
        break
      case 'text-delta': {
        const slot = blocks.get(chunk.index) ?? { type: 'text', text: '' }
        slot.text += chunk.text
        blocks.set(chunk.index, slot)
        break
      }
      case 'block-end': {
        const block = chunk.block
        if (block !== null && typeof block === 'object' && block.type === 'text') {
          blocks.set(chunk.index, { type: 'text', text: block.text })
        } else if (block !== null && typeof block === 'object' && typeof block.type === 'string') {
          blocks.set(chunk.index, { type: block.type, text: '' })
        }
        break
      }
      case 'usage':
        usage = chunk.usage
        break
      case 'finish':
        finish = chunk.reason
        break
      default:
        break
    }
  }
  const text = [...blocks.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, slot]) => slot.type === 'text')
    .map(([, slot]) => slot.text)
    .join('')
  return { text, usage, finish }
}

/**
 * 把终止原因翻译成错误；与官方一致：错误、取消、截断都算失败。
 * @param {object | undefined} finish - StreamChunk 的 finish.reason。
 * @returns {Error | undefined} 需要抛出的错误。
 */
function finishError(finish) {
  if (finish === undefined) return undefined
  const kind = finish.kind
  if (kind === 'error' || kind === 'aborted') {
    const detail = finish.failure
    const message = detail === undefined
      ? '摘要请求失败（适配器未给出原因）'
      : (typeof detail.message === 'string' ? detail.message : JSON.stringify(detail))
    const error = new Error(`摘要请求失败: ${message}`)
    if (detail !== undefined && typeof detail.code === 'string') error.code = detail.code
    return error
  }
  if (kind === 'max-tokens') {
    const error = new Error('摘要被 token 上限截断，输出不完整')
    error.code = 'MAX_TOKENS'
    return error
  }
  return undefined
}

/** 追加一行统计，写不进去也不影响压缩。 */
function record(entry) {
  try {
    mkdirSync(LOG_DIR, { recursive: true })
    try {
      if (statSync(LOG_FILE).size > LOG_MAX_BYTES) {
        // 超限就轮换一份，只留上一份，不做多份归档。
        renameSync(LOG_FILE, LOG_FILE.replace(/\.jsonl$/, '.1.jsonl'))
        writeFileSync(LOG_FILE, '')
      }
    } catch {
      // 文件还不存在，正常。
    }
    appendFileSync(LOG_FILE, `${JSON.stringify(entry)}\n`)
  } catch {
    // 统计失败不影响主流程。
  }
}

/**
 * 用自定义模板发一次摘要请求。
 * @param {object} ctx - 插件上下文（要 `llm` 服务）。
 * @param {object} engine - 压缩引擎实例。
 * @param {typeof DEFAULTS} cfg - 归一化配置。
 * @param {object} input - 官方 replay 出来的 { messages, tools }。
 * @param {object} agent - 当前 agent。
 * @param {AbortSignal} [signal] - 取消信号，必须透传。
 * @param {object} [resolved] - resolveCompression 的结果（来源、会话覆盖值、告警）。
 * @returns {Promise<object>} 官方 SummaryResult 形状。
 */
async function summarizeWithTemplate(ctx, engine, cfg, input, agent, signal, llmOf, resolved) {
  if (signal?.aborted) throw new Error('摘要被取消')

  const target = resolveTarget(engine, agent)
  if (target === undefined) {
    throw new Error('没有可用的 provider/model：请先路由一次请求，或在压缩配置里指定 summarization 模型')
  }

  const instruction = buildInstruction(readTemplate(cfg), cfg.extraSections)
  const messages = [
    ...input.messages,
    { role: 'user', content: [{ type: 'text', text: instruction }] },
  ]

  let toolHistory
  try {
    toolHistory = agent?.session?.toolHistory?.()
  } catch {
    toolHistory = undefined
  }
  const maxTokens = resolveMaxTokens(engine)
  const sessionId = agent?.session?.id
  const options = {
    provider: target.provider,
    model: target.model,
    messages,
    purpose: 'compaction',
    ...(toolHistory === undefined ? {} : { toolHistory }),
    ...(input.tools === undefined ? {} : { tools: [...input.tools] }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(signal === undefined ? {} : { signal }),
  }

  // 必须走声明过的作用域 / ctx.get：预设内的上下文没声明 llm，直接读 ctx.llm 会抛
  // 「cannot get property "llm" without inject」，压缩就只能回退官方模板。
  const llm = typeof llmOf === 'function' ? llmOf() : undefined
  if (llm === null || llm === undefined || typeof llm.stream !== 'function') {
    throw new Error('拿不到 llm 服务，没法发摘要请求')
  }

  const { text, usage, finish } = await collect(llm.stream(options))
  const error = finishError(finish)
  if (error !== undefined) throw error
  if (text.trim().length === 0) throw new Error('摘要没有产出任何文本')

  if (cfg.log) {
    const pressure = pressureOverride(engine.config, resolved?.state ?? defaultSessionState())
    record({
      time: new Date().toISOString(),
      mode: 'template',
      provider: target.provider,
      model: target.model,
      promptChars: instruction.length,
      summaryChars: text.length,
      usage,
      sessionId: sessionId === undefined ? null : String(sessionId),
      templateSource: resolved?.source ?? null,
      thresholdRatio: pressure.thresholdRatio,
      retainRatio: pressure.retainRatio,
    })
  }

  // 收集这一份纪要：写 md + 更新 index.json，供设置界面里查看。带上实际用的模板名，收集页按模板分组。
  if (cfg.collect) {
    const usedTemplate = activeTemplateOf(cfg)
    recordSummary({
      session: String(sessionId ?? ''),
      model: `${target.provider}/${target.model}`,
      text,
      templateId: usedTemplate === undefined ? '' : usedTemplate.id,
      templateName: usedTemplate === undefined ? '' : usedTemplate.name,
    })
  }

  const blocks = [{ type: 'text', text }]
  return {
    summary: blocks,
    rawOutput: blocks,
    llmStreamCall: true,
    provider: target.provider,
    model: target.model,
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(usage === undefined ? {} : { usage }),
  }
}

/**
 * 给引擎实例换上自定义 summarize。
 * @param {object} ctx - 插件上下文。
 * @param {object} engine - `compaction` 服务实例。
 * @param {() => typeof DEFAULTS} readConfig - 每次调用现读配置（volatile 会变）。
 * @returns {() => void} 还原函数。
 */
function patch(ctx, engine, resolve, llmOf) {
  const previous = engine[PATCH_FLAG]
  if (previous !== undefined) previous.restore()

  const origin = engine.summarize
  if (typeof origin !== 'function') {
    throw new Error('compaction 服务没有 summarize 方法，官方接口可能已变')
  }

  const patched = async function summarize(input, agent, signal) {
    const resolved = resolve(agent)
    const cfg = resolved.cfg
    // 开关做成运行时判断：关掉或切成 en 时立刻回到官方行为，不用卸载补丁。
    if (!cfg.enabled || cfg.language !== 'zh') {
      return await origin.call(engine, input, agent, signal)
    }
    for (const line of resolved.warnings) ctx.logger?.warn?.(`[compaction-zh] ${line}`)
    try {
      return await summarizeWithTemplate(ctx, engine, cfg, input, agent, signal, llmOf, resolved)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // 取消要原样透传，不能拿它去触发一次重试。
      if (signal?.aborted) throw error
      if (!cfg.fallbackToOfficial) throw error
      ctx.logger?.warn?.(`[compaction-zh] 自定义模板失败（${message}），回退官方模板`)
      if (cfg.log) {
        record({
          time: new Date().toISOString(),
          mode: 'fallback',
          reason: message,
          sessionId: agent?.session?.id === undefined ? null : String(agent.session.id),
        })
      }
      return await origin.call(engine, input, agent, signal)
    }
  }

  // 会话级的触发线 / 保留线：官方两条检查（每步前、切模型前）都经过 compactPressure，
  // 只包它这一层就够。引擎 config 是冻结对象不能原地改 —— 临时换上新副本，finally 还原。
  const originPressure = engine.compactPressure
  const hasPressure = typeof originPressure === 'function'
  if (hasPressure) {
    engine.compactPressure = async function compactPressure(agent, header, signal, requireBelowThreshold) {
      const state = sessionStateOf(agent?.session)
      const plan = pressureOverride(engine.config, state)
      if (plan.next === null) {
        return await originPressure.call(engine, agent, header, signal, requireBelowThreshold)
      }
      const base = engine.config
      engine.config = plan.next
      try {
        return await originPressure.call(engine, agent, header, signal, requireBelowThreshold)
      } finally {
        engine.config = base
      }
    }
  }

  engine.summarize = patched
  const restore = () => {
    // 无条件还原到最初拿到的官方方法：即使中间又被挂过一层（热重载），
    // dispose 的语义也是"回到官方"，而不是"回到上一次补丁"。
    engine.summarize = origin
    if (hasPressure) engine.compactPressure = originPressure
    delete engine[PATCH_FLAG]
  }
  engine[PATCH_FLAG] = { restore }
  return restore
}

/**
 * 插件主体。
 * @param {object} ctx - cordis 插件上下文。
 * @param {Record<string, unknown>} [config] - 插件配置（volatile 字段是包装对象）。
 * @returns {{status: string, dispose?: () => void}} 状态句柄。
 */
export function apply(ctx, config = {}) {
  // 这个插件既挂在 profile 顶层（配置页宿主），也挂在预设里（compaction 在预设内被隔离）。
  //
  // 两条纪律，缺一条都会让整个预设起不来、会话一打开就被宿主回滚销毁：
  //
  // 1. 绝不能 return 对象。cordis 的 fiber 把插件返回值当 effect 处理：
  //    函数 = disposer，null/undefined = 无，thenable/iterable 另有分支，
  //    其余一律 `throw new TypeError('Invalid effect')`。这个错抛在 apply
  //    **返回之后**的框架层，apply 里的 try/catch 包不住，所以只靠兜底仍然坏。
  //    状态只写日志，不通过返回值传。
  // 2. 预设里必须让官方 compaction-basic 继续存在（它才是 compaction 服务的
  //    注册者），本插件只旁挂在它后面换 summarize。详见 install.mjs。
  try {
    start(ctx, config)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const stack = error instanceof Error ? error.stack ?? '' : ''
    ctx.logger?.warn?.(`[compaction-zh] 启动失败，压缩继续走官方实现：${message}`)
    record({ time: new Date().toISOString(), mode: 'start-failed', reason: message, stack })
  }
}

function start(ctx, config) {
  // 界面上的值是准的：设置表单只写 profile 顶层条目，preset 里这份只是壳。
  // 例外：预设条目自己写了 activeTemplate / templates 时，这两项以预设为准，
  // 这样每个预设可以各用一条模板，正文仍然只在顶层模板库里维护一份。
  const entryId = String(ctx.fiber?.entry?.id ?? '')
  // 顶层那条（设置表单的宿主）自己写的 activeTemplate 就等于「共享值」，不算预设。
  const isSettingsHost = entryId.includes(SHARED_NS) && !entryId.includes('preset')
  const ownActive = ownValue(config, 'activeTemplate')
  const fromPreset = ownActive !== undefined && !isSettingsHost
  const readConfig = () => normalize(mergeConfig(config, sharedConfig(ctx)))
  const initial = readConfig()
  const picked = pickTemplate(initial, fromPreset)
  const activeTemplate = picked.template

  // 预设内的上下文没有声明 llm：直接读 `ctx.llm` 会抛
  // 「cannot get property "llm" without inject」（2026-12-11 实测，压缩当场回退官方）。
  // 所以这里正规声明一次依赖，把带 llm 的作用域留下；ctx.get 只当备用读法。
  let llmScope
  try {
    ctx.inject(['llm'], (scope) => { llmScope = scope })
  } catch {
    llmScope = undefined
  }
  /** 取 llm 服务：优先用声明过的那个作用域。 */
  const llmOf = () => {
    try {
      const scoped = llmScope?.llm
      if (scoped !== null && scoped !== undefined) return scoped
    } catch {
      // 落到下面的 ctx.get。
    }
    try {
      return typeof ctx.get === 'function' ? ctx.get('llm') : ctx.llm
    } catch {
      return undefined
    }
  }

  // 预设指定了一个不存在的模板 id：回落列表第一条，告警但绝不抛错。
  if (picked.missing.length > 0 && activeTemplate !== undefined) {
    const message = `指定的模板 ${picked.missing} 不存在，已回落到 ${activeTemplate.name}`
    ctx.logger?.warn?.(`[compaction-zh] ${message}`)
    record({
      time: new Date().toISOString(),
      mode: 'template-fallback',
      entryId: entryId.length > 0 ? entryId : null,
      missing: picked.missing,
      fellBackTo: activeTemplate.id,
      reason: message,
    })
  }

  // 会话级覆盖：投影负责把会话日志折成「这个会话选了哪条模板 / 两条线」。
  void ensureSessionProjection(ctx)

  /**
   * 每次压缩现读配置：会话覆盖（模板）→ 预设 → 全局；两条线在 compactPressure 里另算。
   * @param {object} agent - 当前 agent。
   * @returns {{cfg: object, source: string, warnings: string[], state: object}} 结果。
   */
  const resolveCompression = (agent) => {
    const cfg = readConfig()
    const state = sessionStateOf(agent?.session)
    const warnings = []
    let source = fromPreset ? 'preset' : 'shared'
    if (state.templateId !== null) {
      const templates = Array.isArray(cfg.templates) ? cfg.templates : []
      if (templates.some(item => item.id === state.templateId)) {
        cfg.activeTemplate = state.templateId
        source = 'session'
      } else {
        warnings.push(`会话指定的模板 ${state.templateId} 不存在，已回落到${fromPreset ? '预设' : '全局'}模板`)
      }
    }
    return { cfg, source, warnings, state }
  }

  // 顶层实例提供会话级设置的读写接口（界面用）。
  if (isSettingsHost) {
    try {
      void registerSessionRoutes(ctx)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      record({ time: new Date().toISOString(), mode: 'routes-failed', reason: message })
    }
  }

  // 让宿主用本插件自己的配置表单，而不是按 schema 自动生成页面。
  // 预设里的 settings 跟顶层不是同一套 namespace，这里失败只影响表单，不影响压缩；
  // 而且 effect 体是延后执行的，外层 try 抓不到里面的错，所以里面再兜一层。
  ctx.inject(['settings'], (child) => {
    try {
      child.effect(() => {
        try {
          child.settings.configure({ auto: false }, ctx.fiber)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.logger?.warn?.(`[compaction-zh] 配置表单接管失败（不影响压缩）：${message}`)
        }
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      ctx.logger?.warn?.(`[compaction-zh] 配置表单注册失败（不影响压缩）：${message}`)
    }

    // 启动诊断：这一层究竟是哪条 profile 条目、宿主把哪些 namespace 交给界面、
    // 其中有没有本插件那份共享配置、用的是哪个模板。界面不显示配置表单、
    // 或者压缩没生效时，第一个要看的证据就是这一行。
    // 由「启动诊断」开关控制；关掉只影响这两行，不影响模板用量记录。
    try {
      const entryId = ctx.fiber?.entry?.id ?? null
      const rows = typeof child.settings.describe === 'function' ? child.settings.describe() : []
      if (initial.verbose) {
        record({
          time: new Date().toISOString(),
          mode: 'boot',
          entryId,
          nsCount: Array.isArray(rows) ? rows.length : -1,
          hasShared: Array.isArray(rows) && rows.some(row => row?.ns === SHARED_NS),
          hasOwn: Array.isArray(rows) && entryId !== null && rows.some(row => row?.ns === entryId),
          template: activeTemplate === undefined ? null : activeTemplate.name,
          templateId: activeTemplate === undefined ? null : activeTemplate.id,
          templateSource: picked.source,
          templateChars: activeTemplate !== undefined && typeof activeTemplate.text === 'string'
            ? activeTemplate.text.length
            : 0,
          enabled: initial.enabled && initial.language === 'zh',
          collect: initial.collect,
          usageLog: initial.log,
        })
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      record({ time: new Date().toISOString(), mode: 'boot-failed', reason: message })
    }

    // 顶层实例负责把纪要文件同步进设置界面：压缩发生在预设内，那里是隔离的
    // 一份 settings，写不进 profile 顶层这条 namespace，只有顶层跟界面同源。
    try {
      const entryId = String(ctx.fiber?.entry?.id ?? '')
      if (entryId.includes(SHARED_NS) && !entryId.includes('preset')) {
        child.effect(() => {
          const timer = syncToSettings(ctx, child.settings)
          return () => { clearInterval(timer) }
        }, 'compaction-zh: sync settings')
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      record({ time: new Date().toISOString(), mode: 'collect-sync-setup-failed', reason: message })
    }
  })

  ctx.inject(['compaction'], (scope) => {
    const engine = scope.get('compaction')
    try {
      const restore = patch(ctx, engine, resolveCompression, llmOf)
      scope.effect(() => () => { restore() }, 'compaction-zh: restore summarize')
      // 落一行 ready：只有真正拿到 compaction 引擎（也就是挂在预设组内）才会走到这里，
      // 顶层那份拿不到服务、不落这行。排查「预设里到底有没有接管」看它就够。
      if (initial.verbose) {
        record({
          time: new Date().toISOString(),
          mode: 'ready',
          hasEngine: typeof engine?.summarize === 'function',
          enabled: initial.enabled && initial.language === 'zh',
          template: activeTemplate === undefined ? null : activeTemplate.name,
          templateId: activeTemplate === undefined ? null : activeTemplate.id,
          templateSource: picked.source,
          fallbackToOfficial: initial.fallbackToOfficial,
          extraSections: initial.extraSections.map(section => section.title).filter(title => title.length > 0),
        })
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      ctx.logger?.warn?.(`[compaction-zh] 接管失败，压缩继续走官方实现：${message}`)
      record({ time: new Date().toISOString(), mode: 'patch-failed', reason: message })
    }
  })

  // 不返回任何值：返回普通对象会被 cordis 判成 Invalid effect，见 apply 的注释。
  return undefined
}
