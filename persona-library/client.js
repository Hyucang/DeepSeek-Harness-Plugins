/**
 * 人格库 —— Client 半。
 *
 * 两处入口：
 *   1. 输入框工具栏右侧（紧挨模型选择）：显示当前会话用的人格，点开选择切换；
 *   2. 左侧栏「人格库」+ 整页：列出、新建、编辑、删除、设为默认。
 *
 * 数据来自 Host 的 GET 接口 /persona-library/*。画面全部走主题 token，样式在
 * apply 时注入一次、卸载时移除。
 */
window.__ModuleLoader__.load({
  id: '@local/persona-library',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'persona-library'
    const NS = 'personaLibrary'
    const CHANGED_EVENT = 'persona-library:changed'

    const zh = {
      nav: '人格库',
      chipTitle: '人格库（只改当前会话）',
      chipAria: '切换当前会话的人格',
      menuHead: '当前会话的人格',
      defaultTag: '默认',
      currentTag: '当前',
      loading: '读取中…',
      pageTitle: '人格库',
      pageHint: '这里管所有预设共用的人格正文；改完下一次组装提示词生效。',
      path: '文件：{path}',
      newPersona: '新建人格',
      edit: '编辑',
      setDefault: '设为默认',
      defaultMark: '默认',
      presetDefaultMark: '预设默认',
      countPrefix: '前缀 {n} 字',
      countSuffix: '后缀 {n} 字',
      delete: '删除',
      confirmDelete: '删除人格「{name}」？正在用它或选中它的会话会回落到默认人格。',
      name: '名称',
      namePlaceholder: '例如：严谨审稿人',
      prefix: '前缀正文',
      prefixHint: '放在系统提示词靠前的位置；支持 {{model}} 这类模板变量。',
      suffix: '后缀正文',
      suffixHint: '放在提示词末尾；留空就不加后缀。',
      complete: '仅保留前缀',
      completeHint: '打开后，前缀成为唯一的系统提示词段落（其余段落都不带）。',
      save: '保存',
      cancel: '取消',
      saving: '保存中…',
      saved: '已保存，下一次组装生效。',
      deleted: '已删除。',
      defaultSet: '已设为默认。',
      errorPrefix: '操作失败：',
      empty: '人格库是空的',
      personasCount: '共 {n} 套人格',
      noPrefix: '（前缀空）',
      noSuffix: '（后缀空）',
      switchFailed: '切换失败：',
      rowHint: '双击编辑，右键可设为默认或删除',
      dialogEdit: '编辑人格',
      dialogNew: '新建人格',
    }
    const en = {
      nav: 'Persona Library',
      chipTitle: 'Persona library (this session only)',
      chipAria: 'Switch this session persona',
      menuHead: 'Persona for this session',
      defaultTag: 'Default',
      currentTag: 'Current',
      loading: 'Loading…',
      pageTitle: 'Persona Library',
      pageHint: 'Shared persona texts for every preset; changes apply on the next prompt assembly.',
      path: 'File: {path}',
      newPersona: 'New persona',
      edit: 'Edit',
      setDefault: 'Set default',
      defaultMark: 'Default',
      presetDefaultMark: 'Preset default',
      countPrefix: 'Prefix {n} chars',
      countSuffix: 'Suffix {n} chars',
      delete: 'Delete',
      confirmDelete: 'Delete persona "{name}"? Sessions using it fall back to the default persona.',
      name: 'Name',
      namePlaceholder: 'e.g. Strict reviewer',
      prefix: 'Prefix text',
      prefixHint: 'Placed near the top of the system prompt; supports {{model}} variables.',
      suffix: 'Suffix text',
      suffixHint: 'Placed at the end of the prompt; leave empty for none.',
      complete: 'Prefix only',
      completeHint: 'When on, the prefix becomes the sole system prompt section.',
      save: 'Save',
      cancel: 'Cancel',
      saving: 'Saving…',
      saved: 'Saved; applies on the next assembly.',
      deleted: 'Deleted.',
      defaultSet: 'Set as default.',
      errorPrefix: 'Failed: ',
      empty: 'The persona library is empty',
      personasCount: '{n} persona(s)',
      noPrefix: '(empty prefix)',
      noSuffix: '(empty suffix)',
      switchFailed: 'Switch failed: ',
      rowHint: 'Double-click to edit; right-click for default or delete',
      dialogEdit: 'Edit persona',
      dialogNew: 'New persona',
    }

    let runtime = { t: (key) => key }

    function interpolate(text, params) {
      if (params === undefined || params === null) return text
      return text.replace(/\{([a-z][a-z0-9_]*)\}/giu, (match, key) =>
        Object.hasOwn(params, key) ? String(params[key]) : match)
    }

    function fallbackTranslate(key, params) {
      const value = Object.hasOwn(zh, key) ? zh[key] : key
      return interpolate(value, params)
    }

    function makeTranslate(ctx) {
      try {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'persona-library: dictionaries')
        const bound = ctx.locale.bind(NS)
        return (key, params) => {
          let value
          try {
            value = bound(key, params)
          } catch {
            value = undefined
          }
          if (typeof value !== 'string' || value.length === 0) return fallbackTranslate(key, params)
          return interpolate(value, params)
        }
      } catch {
        return fallbackTranslate
      }
    }

    const API = {
      library: '/persona-library/library',
      save: '/persona-library/save',
      remove: '/persona-library/delete',
      setDefault: '/persona-library/default',
      session: '/persona-library/session',
      select: '/persona-library/select',
    }

    async function apiGet(path, params, write = false) {
      const url = new URL(path, document.baseURI)
      for (const [key, value] of Object.entries(params ?? {})) {
        if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
      }
      const headers = { accept: 'application/json' }
      if (write) headers['x-dsh-client'] = '1'
      const response = await fetch(url, { method: 'GET', credentials: 'same-origin', headers })
      let body
      try {
        body = await response.json()
      } catch {
        body = undefined
      }
      if (!response.ok || (body !== undefined && body !== null && body.ok === false)) {
        throw new Error(body?.reason !== undefined ? String(body.reason) : `HTTP ${response.status}`)
      }
      return body
    }

    function emitChanged() {
      try {
        window.dispatchEvent(new CustomEvent(CHANGED_EVENT))
      } catch {
        /* 忽略 */
      }
    }

    const CSS = [
      '.pl-chipWrap{position:relative;display:inline-flex;align-items:center}',
      '.pl-chip{box-sizing:border-box;display:inline-flex;align-items:center;gap:4px;height:28px;' +
        'padding:0 4px 0 8px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;' +
        'color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;cursor:pointer;white-space:nowrap;' +
        'transition:background .12s ease,color .12s ease}',
      '.pl-chip:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.pl-chip:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary))}',
      '.pl-chip[data-open="true"]{color:var(--dsw-alias-label-primary)}',
      '.pl-chipName{max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.pl-chipArrow{display:inline-flex;transition:transform .15s ease}',
      '.pl-chip[data-open="true"] .pl-chipArrow{transform:rotate(180deg)}',
      '.pl-icon{display:inline-flex;flex:none}',

      '.pl-menu{position:absolute;bottom:calc(100% + 6px);right:0;z-index:60;min-width:200px;max-width:280px;' +
        'max-height:320px;overflow-y:auto;box-sizing:border-box;padding:4px;border:0;border-radius:var(--dsw-radius-lg);' +
        'background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);' +
        '-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter);box-shadow:var(--dsw-elevation-prominent)}',
      '.pl-menuHead{padding:6px 8px 4px;font-size:11px;font-weight:500;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.pl-item{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;min-height:34px;' +
        'padding:6px 8px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);' +
        'font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}',
      '.pl-item:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.pl-item:disabled{opacity:.45;cursor:default}',
      '.pl-item:disabled:hover{background:transparent}',
      '.pl-item:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary))}',
      '.pl-itemName{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.pl-item[data-current="true"] .pl-itemName{font-weight:600;color:var(--dsw-alias-brand-primary)}',
      '.pl-tag{flex:none;padding:1px 6px;border-radius:var(--dsw-radius-sm);font-size:11px;line-height:16px;' +
        'color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-layer-2)}',
      '.pl-menuNote{padding:6px 8px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.pl-ctxMenu{position:fixed;z-index:80;min-width:160px;max-width:260px;box-sizing:border-box;padding:4px;border:0;' +
        'border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);' +
        '-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter);box-shadow:var(--dsw-elevation-prominent)}',
      '.pl-ctxHead{padding:6px 8px 4px;font-size:11px;font-weight:500;line-height:16px;color:var(--dsw-alias-label-tertiary);' +
        'overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',

      '.pl-page{box-sizing:border-box;height:100%;overflow-y:auto;background:var(--dsw-alias-bg-base);' +
        'color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;-webkit-font-smoothing:antialiased}',
      '.pl-shell{box-sizing:border-box;max-width:780px;margin:0 auto;padding:24px 26px 48px;display:flex;flex-direction:column;gap:16px}',
      '.pl-head{display:flex;flex-direction:column;gap:4px}',
      '.pl-title{margin:0;font-size:20px;line-height:28px;font-weight:600;letter-spacing:-.01em}',
      '.pl-hint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);word-break:break-all}',
      '.pl-sectionHead{display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.pl-sectionTitle{font-size:13px;line-height:20px;font-weight:600}',
      '.pl-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:28px;padding:0 8px;border:0;' +
        'border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;' +
        'font-size:13px;line-height:20px;cursor:pointer;white-space:nowrap;transition:background .12s ease,color .12s ease}',
      '.pl-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.pl-btn:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary))}',
      '.pl-btn:disabled{opacity:.45;cursor:default;background:transparent}',
      '.pl-btn[data-emph="true"]{color:var(--dsw-alias-brand-primary);font-weight:600}',

      '.pl-list{display:flex;flex-direction:column;gap:8px}',
      '.pl-persona{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border-radius:var(--dsw-radius-md);' +
        'background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);cursor:default;transition:background .12s ease}',
      '.pl-persona:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.pl-persona:focus-visible{outline:none;border-color:var(--dsw-alias-brand-primary)}',
      '.pl-personaMain{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}',
      '.pl-personaName{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-weight:600;font-size:13px;line-height:20px}',
      '.pl-personaMeta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.pl-personaActions{display:flex;align-items:center;gap:2px;flex:none;flex-wrap:wrap;justify-content:flex-end}',

      '.pl-overlay{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.42)}',
      '.pl-dialog{width:min(860px,calc(100vw - 64px));height:min(90vh,900px);max-height:calc(100vh - 32px);box-sizing:border-box;' +
        'display:flex;flex-direction:column;gap:0;padding:0;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);' +
        'background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-primary);overflow:hidden}',
      '.pl-dialogHead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex:none;padding:14px 18px 12px;' +
        'font-size:15px;line-height:22px;font-weight:600;border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.pl-dialogClose{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;' +
        'border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;' +
        'font-size:18px;line-height:20px;cursor:pointer}',
      '.pl-dialogClose:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.pl-dialogClose:focus-visible{outline:none;box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary)}',
      '.pl-dialogClose:disabled{opacity:.45;cursor:default;background:transparent}',
      '.pl-dialogBody{flex:1 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:14px;padding:16px 18px}',
      '.pl-dialogActions{display:flex;justify-content:flex-end;gap:8px;flex:none;padding:12px 18px;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.pl-dialog .pl-area{min-height:130px}',
      '.pl-field{display:flex;flex-direction:column;gap:5px}',
      '.pl-label{font-size:12px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-secondary)}',
      '.pl-input,.pl-area{box-sizing:border-box;width:100%;border:1px solid var(--dsw-alias-border-l1);' +
        'border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);' +
        'font:inherit;font-size:13px;line-height:20px;padding:7px 10px;outline:none;' +
        'transition:border-color .12s ease,box-shadow .12s ease}',
      '.pl-input:focus,.pl-area:focus{border-color:var(--dsw-alias-brand-primary);box-shadow:none}',
      '.pl-area{min-height:120px;resize:vertical;white-space:pre-wrap}',
      '.pl-dialog .pl-areaPrefix{min-height:280px}',
      '.pl-check{display:flex;align-items:flex-start;gap:8px;padding:2px 0;cursor:pointer}',
      '.pl-check input{width:15px;height:15px;margin:2px 0 0;flex:none;accent-color:var(--dsw-alias-brand-primary)}',
      '.pl-checkText{display:flex;flex-direction:column;gap:1px;min-width:0}',
      '.pl-note{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.pl-note[data-kind="error"]{color:var(--dsw-alias-label-primary);font-weight:600}',
      '.pl-empty{padding:16px 12px;text-align:center;font-size:12px;color:var(--dsw-alias-label-tertiary)}',
      '.pl-sessions{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border-radius:var(--dsw-radius-md);' +
        'background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1)}',
      '.pl-sessionRow{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;line-height:18px}',
      '.pl-sessionId{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}',
    ].join('')

    function IconPeople(props) {
      const size = props?.size ?? 14
      return h('svg', {
        className: 'pl-icon',
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('circle', { cx: 9, cy: 8, r: 3 }),
        h('path', { d: 'M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5' }),
        h('circle', { cx: 17, cy: 9, r: 2.2 }),
        h('path', { d: 'M15.5 14.2c2.6.2 4.5 2 4.5 4.8' }))
    }

    function IconArrow() {
      return h('svg', {
        width: 12,
        height: 12,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      }, h('path', { d: 'M6 9l6 6 6-6' }))
    }

    /* ───────────────────── 输入框入口 ───────────────────── */

    function PersonaChip(props) {
      const sessionId = typeof props.sessionId === 'string'
        ? props.sessionId
        : (props.session?.id !== undefined ? String(props.session.id) : '')
      const t = runtime.t
      const [info, setInfo] = React.useState(null)
      const [open, setOpen] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const wrapRef = React.useRef(null)
      const aliveRef = React.useRef(true)

      const load = React.useCallback(() => {
        if (sessionId === '') return Promise.resolve()
        return apiGet(API.session, { id: sessionId })
          .then((data) => {
            if (!aliveRef.current) return
            setInfo(data)
          })
          .catch((cause) => {
            if (!aliveRef.current) return
            setError(cause?.message !== undefined ? String(cause.message) : String(cause))
          })
      }, [sessionId])

      React.useEffect(() => {
        aliveRef.current = true
        if (sessionId === '') return undefined
        void load()
        const timer = window.setInterval(() => { void load() }, 4000)
        const onFocus = () => { void load() }
        const onChanged = () => { void load() }
        window.addEventListener('focus', onFocus)
        window.addEventListener(CHANGED_EVENT, onChanged)
        return () => {
          aliveRef.current = false
          window.clearInterval(timer)
          window.removeEventListener('focus', onFocus)
          window.removeEventListener(CHANGED_EVENT, onChanged)
        }
      }, [sessionId, load])

      React.useEffect(() => {
        if (!open) return undefined
        const onPointer = (event) => {
          const node = wrapRef.current
          if (node !== null && event.target instanceof Node && !node.contains(event.target)) setOpen(false)
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', onPointer, true)
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('pointerdown', onPointer, true)
          document.removeEventListener('keydown', onKey)
        }
      }, [open])

      if (sessionId === '') return null

      const personas = Array.isArray(info?.personas) ? info.personas : []
      const currentId = info?.personaId ?? ''
      const displayName = info?.personaName !== undefined && info.personaName !== '' ? info.personaName : t('loading')

      const switchTo = (persona) => {
        if (busy) return
        setBusy(true)
        setError('')
        apiGet(API.select, { id: sessionId, persona: persona.id }, true)
          .then(() => {
            if (!aliveRef.current) return
            setInfo((prev) => prev === null
              ? prev
              : { ...prev, personaId: persona.id, personaName: persona.name, selectedId: persona.id, fellBack: false })
            setOpen(false)
            emitChanged()
          })
          .catch((cause) => {
            if (!aliveRef.current) return
            setError(`${t('switchFailed')}${cause?.message !== undefined ? String(cause.message) : String(cause)}`)
          })
          .finally(() => {
            if (aliveRef.current) setBusy(false)
          })
      }

      return h('div', { className: 'pl-chipWrap', ref: wrapRef },
        h('button', {
          type: 'button',
          className: 'pl-chip',
          'data-open': open ? 'true' : 'false',
          title: t('chipTitle'),
          'aria-label': t('chipAria'),
          'aria-haspopup': 'menu',
          'aria-expanded': open ? 'true' : 'false',
          onClick: () => {
            const next = !open
            setOpen(next)
            if (next) {
              setError('')
              void load()
            }
          },
        },
        h(IconPeople, { size: 14 }),
        h('span', { className: 'pl-chipName' }, displayName),
        h('span', { className: 'pl-chipArrow' }, h(IconArrow))),
        open
          ? h('div', { className: 'pl-menu', role: 'menu', 'aria-label': t('menuHead') },
              h('div', { className: 'pl-menuHead' }, t('menuHead')),
              personas.length === 0
                ? h('div', { className: 'pl-menuNote' }, t('empty'))
                : personas.map((persona) => h('button', {
                    key: persona.id,
                    type: 'button',
                    role: 'menuitemradio',
                    className: 'pl-item',
                    'data-current': persona.id === currentId ? 'true' : 'false',
                    'aria-checked': persona.id === currentId ? 'true' : 'false',
                    disabled: busy,
                    onClick: () => switchTo(persona),
                  },
                  h('span', { className: 'pl-itemName' }, persona.name),
                  persona.id === info?.defaultId ? h('span', { className: 'pl-tag' }, t('defaultTag')) : null,
                  persona.id === currentId ? h('span', { className: 'pl-tag' }, t('currentTag')) : null)),
              error !== '' ? h('div', { className: 'pl-menuNote' }, error) : null)
          : null)
    }

    /* ───────────────────── 侧边栏整页 ───────────────────── */

    function emptyEditor() {
      return { id: '', name: '', prefix: '', suffix: '', complete: false, includeRuntimeContext: true, fresh: true }
    }

    function PersonaPage() {
      const t = runtime.t
      const [data, setData] = React.useState(null)
      const [editing, setEditing] = React.useState(null)
      const [menu, setMenu] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [note, setNote] = React.useState({ text: '', error: false })
      const aliveRef = React.useRef(true)
      const menuRef = React.useRef(null)

      const loadAll = React.useCallback(() => {
        return apiGet(API.library).then((lib) => {
          if (!aliveRef.current) return
          setData(lib)
        }).catch((cause) => {
          if (!aliveRef.current) return
          setNote({ text: `${t('errorPrefix')}${cause?.message !== undefined ? String(cause.message) : String(cause)}`, error: true })
        })
      }, [t])

      React.useEffect(() => {
        aliveRef.current = true
        void loadAll()
        const onChanged = () => { void loadAll() }
        const onFocus = () => { void loadAll() }
        window.addEventListener(CHANGED_EVENT, onChanged)
        window.addEventListener('focus', onFocus)
        return () => {
          aliveRef.current = false
          window.removeEventListener(CHANGED_EVENT, onChanged)
          window.removeEventListener('focus', onFocus)
        }
      }, [loadAll])

      const library = data?.library ?? null
      const personas = Array.isArray(library?.personas) ? library.personas : []
      const libraryDefault = data?.libraryDefault ?? ''
      const presetDefault = data?.presetDefault ?? ''

      React.useEffect(() => {
        if (menu === null) return undefined
        const onPointer = (event) => {
          const node = menuRef.current
          if (node !== null && event.target instanceof Node && !node.contains(event.target)) setMenu(null)
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setMenu(null)
        }
        const onScroll = () => setMenu(null)
        document.addEventListener('pointerdown', onPointer, true)
        document.addEventListener('keydown', onKey)
        window.addEventListener('resize', onScroll)
        window.addEventListener('scroll', onScroll, true)
        return () => {
          document.removeEventListener('pointerdown', onPointer, true)
          document.removeEventListener('keydown', onKey)
          window.removeEventListener('resize', onScroll)
          window.removeEventListener('scroll', onScroll, true)
        }
      }, [menu])

      React.useEffect(() => {
        if (editing === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape' && !busy) setEditing(null)
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [editing, busy])

      const beginEdit = (persona) => {
        setMenu(null)
        setNote({ text: '', error: false })
        setEditing({
          id: persona.id,
          name: persona.name,
          prefix: persona.prefix,
          suffix: persona.suffix,
          complete: persona.complete === true,
          includeRuntimeContext: persona.includeRuntimeContext !== false,
          fresh: false,
        })
      }

      const updateField = (key, value) => {
        setEditing(prev => prev === null ? prev : { ...prev, [key]: value })
      }

      const save = () => {
        if (editing === null || busy) return
        const name = editing.name.trim()
        if (name === '') {
          setNote({ text: `${t('errorPrefix')}${t('name')}`, error: true })
          return
        }
        setBusy(true)
        setNote({ text: '', error: false })
        const params = {
          name,
          prefix: editing.prefix,
          suffix: editing.suffix,
          complete: editing.complete ? '1' : '0',
        }
        if (editing.fresh !== true && editing.id !== '') params.id = editing.id
        apiGet(API.save, params, true)
          .then(() => {
            if (!aliveRef.current) return
            setEditing(null)
            setNote({ text: t('saved'), error: false })
            emitChanged()
            return loadAll()
          })
          .catch((cause) => {
            if (!aliveRef.current) return
            setNote({ text: `${t('errorPrefix')}${cause?.message !== undefined ? String(cause.message) : String(cause)}`, error: true })
          })
          .finally(() => {
            if (aliveRef.current) setBusy(false)
          })
      }

      const openMenu = (event, persona) => {
        event.preventDefault()
        const width = 190
        const height = 150
        const x = Math.max(4, Math.min(event.clientX, window.innerWidth - width - 4))
        const y = Math.max(4, Math.min(event.clientY, window.innerHeight - height - 4))
        setMenu({ x, y, personaId: persona.id })
      }

      const remove = (persona) => {
        setMenu(null)
        if (busy) return
        if (typeof window.confirm === 'function' && !window.confirm(t('confirmDelete', { name: persona.name }))) return
        setBusy(true)
        setNote({ text: '', error: false })
        apiGet(API.remove, { id: persona.id }, true)
          .then(() => {
            if (!aliveRef.current) return
            if (editing !== null && editing.id === persona.id) setEditing(null)
            setNote({ text: t('deleted'), error: false })
            emitChanged()
            return loadAll()
          })
          .catch((cause) => {
            if (!aliveRef.current) return
            setNote({ text: `${t('errorPrefix')}${cause?.message !== undefined ? String(cause.message) : String(cause)}`, error: true })
          })
          .finally(() => {
            if (aliveRef.current) setBusy(false)
          })
      }

      const makeDefault = (persona) => {
        setMenu(null)
        if (busy) return
        setBusy(true)
        setNote({ text: '', error: false })
        apiGet(API.setDefault, { id: persona.id }, true)
          .then(() => {
            if (!aliveRef.current) return
            setNote({ text: t('defaultSet'), error: false })
            emitChanged()
            return loadAll()
          })
          .catch((cause) => {
            if (!aliveRef.current) return
            setNote({ text: `${t('errorPrefix')}${cause?.message !== undefined ? String(cause.message) : String(cause)}`, error: true })
          })
          .finally(() => {
            if (aliveRef.current) setBusy(false)
          })
      }

      const head = h('div', { className: 'pl-head' },
        h('h1', { className: 'pl-title' }, t('pageTitle')),
        h('div', { className: 'pl-hint' }, t('pageHint')),
        typeof data?.path === 'string' && data.path !== ''
          ? h('div', { className: 'pl-hint' }, t('path', { path: data.path }))
          : null)

      const noteLine = note.text !== ''
        ? h('div', { className: 'pl-note', 'data-kind': note.error ? 'error' : 'ok', role: 'status' }, note.text)
        : null

      const sectionHead = h('div', { className: 'pl-sectionHead' },
        h('div', { className: 'pl-sectionTitle' }, t('personasCount', { n: personas.length })),
        h('button', {
          type: 'button',
          className: 'pl-btn',
          onClick: () => {
            setNote({ text: '', error: false })
            setEditing(emptyEditor())
          },
        }, t('newPersona')))

      const rows = personas.length === 0
        ? h('div', { className: 'pl-empty' }, t('empty'))
        : h('div', { className: 'pl-list' }, personas.map((persona) => {
            const isLibraryDefault = persona.id === libraryDefault
            const isPresetDefault = persona.id === data?.defaultPersona && (presetDefault !== '' || !isLibraryDefault)
            return h('div', {
              key: persona.id,
              className: 'pl-persona',
              title: t('rowHint'),
              tabIndex: 0,
              onDoubleClick: () => beginEdit(persona),
              onContextMenu: (event) => openMenu(event, persona),
              onKeyDown: (event) => {
                if (event.key === 'Enter' || event.key === 'F2') {
                  event.preventDefault()
                  beginEdit(persona)
                }
              },
            },
            h('div', { className: 'pl-personaMain' },
              h('div', { className: 'pl-personaName' },
                h('span', null, persona.name),
                isLibraryDefault ? h('span', { className: 'pl-tag' }, t('defaultMark')) : null,
                presetDefault !== '' && isPresetDefault ? h('span', { className: 'pl-tag' }, t('presetDefaultMark')) : null),
              h('div', { className: 'pl-personaMeta' },
                `${t('countPrefix', { n: persona.prefix.length })} · ${t('countSuffix', { n: persona.suffix.length })}`),
              persona.complete === true
                ? h('div', { className: 'pl-personaMeta' }, t('complete'))
                : null))
          }))

      const editor = editing === null
        ? null
        : h('div', {
            className: 'pl-overlay',
            onClick: (event) => {
              if (event.target === event.currentTarget && !busy) setEditing(null)
            },
          },
          h('div', { className: 'pl-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': editing.fresh === true ? t('dialogNew') : t('dialogEdit') },
            h('div', { className: 'pl-dialogHead' },
              h('span', null, editing.fresh === true ? t('dialogNew') : t('dialogEdit')),
              h('button', {
                type: 'button',
                className: 'pl-dialogClose',
                'aria-label': t('cancel'),
                disabled: busy,
                onClick: () => setEditing(null),
              }, '×')),
            h('div', { className: 'pl-dialogBody' },
              note.text !== '' ? noteLine : null,
              h('div', { className: 'pl-field' },
                h('label', { className: 'pl-label', htmlFor: 'pl-name' }, t('name')),
                h('input', {
                  id: 'pl-name',
                  className: 'pl-input',
                  type: 'text',
                  autoFocus: true,
                  spellCheck: false,
                  autoCorrect: 'off',
                  value: editing.name,
                  placeholder: t('namePlaceholder'),
                  onChange: (event) => updateField('name', event.target.value),
                })),
              h('div', { className: 'pl-field' },
                h('label', { className: 'pl-label', htmlFor: 'pl-prefix' }, t('prefix')),
                h('textarea', {
                  id: 'pl-prefix',
                  className: 'pl-area pl-areaPrefix',
                  spellCheck: false,
                  autoCorrect: 'off',
                  value: editing.prefix,
                  onChange: (event) => updateField('prefix', event.target.value),
                }),
                h('div', { className: 'pl-hint' }, t('prefixHint'))),
              h('div', { className: 'pl-field' },
                h('label', { className: 'pl-label', htmlFor: 'pl-suffix' }, t('suffix')),
                h('textarea', {
                  id: 'pl-suffix',
                  className: 'pl-area',
                  spellCheck: false,
                  autoCorrect: 'off',
                  value: editing.suffix,
                  onChange: (event) => updateField('suffix', event.target.value),
                }),
                h('div', { className: 'pl-hint' }, t('suffixHint'))),
              h('label', { className: 'pl-check' },
                h('input', {
                  type: 'checkbox',
                  checked: editing.complete === true,
                  onChange: (event) => updateField('complete', event.target.checked),
                }),
                h('span', { className: 'pl-checkText' },
                  h('span', { className: 'pl-label' }, t('complete')),
                  h('span', { className: 'pl-hint' }, t('completeHint'))))),
            h('div', { className: 'pl-dialogActions' },
              h('button', { type: 'button', className: 'pl-btn', disabled: busy, onClick: () => setEditing(null) }, t('cancel')),
              h('button', { type: 'button', className: 'pl-btn', 'data-emph': 'true', disabled: busy, onClick: save },
                busy ? t('saving') : t('save')))))

      const menuPersona = menu === null ? undefined : personas.find(persona => persona.id === menu.personaId)
      const menuView = menu !== null && menuPersona !== undefined
        ? h('div', {
            className: 'pl-ctxMenu',
            ref: menuRef,
            role: 'menu',
            style: { left: `${menu.x}px`, top: `${menu.y}px` },
            onContextMenu: (event) => event.preventDefault(),
          },
          h('div', { className: 'pl-ctxHead' }, menuPersona.name),
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'pl-item',
            onClick: () => beginEdit(menuPersona),
          }, t('edit')),
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'pl-item',
            disabled: busy || menuPersona.id === libraryDefault,
            onClick: () => makeDefault(menuPersona),
          }, t('setDefault')),
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'pl-item',
            disabled: busy || personas.length <= 1,
            onClick: () => remove(menuPersona),
          }, t('delete')))
        : null

      return h(React.Fragment, null,
        h('div', { className: 'pl-page' },
          h('div', { className: 'pl-shell' },
            head,
            noteLine,
            sectionHead,
            rows)),
        editor,
        menuView)
    }

    function PanelIcon() {
      return h(IconPeople, { size: 16 })
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        runtime.t = makeTranslate(ctx)

        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.personaLibrary = ''
          tag.textContent = CSS
          document.head.appendChild(tag)
          return () => {
            tag.remove()
          }
        }, 'persona-library: styles')

        ctx.slots.inject('conversation.input.right', () =>
          ctx.slots.register({
            name: 'conversation.input.right',
            id: 'persona-library',
            order: 91,
          }, PersonaChip))

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 42,
            label: () => runtime.t('nav'),
          }, PanelIcon))

        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID }, PersonaPage))
      },
    }
  },
})
