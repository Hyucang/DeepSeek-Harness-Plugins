// 素材架 —— 浏览器半边：工具栏按钮 + 浮层目录浏览器。
// 选中的文件或文件夹按官方 @ 引用语法插入草稿，模型据此读取。
window.__ModuleLoader__.load({
  id: '@local/media-shelf',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    // 按钮与浮层分处两个 slot，用一个极小的模块级 store 连接。
    const store = { open: false, anchor: null, listeners: new Set() }
    const emit = () => { for (const fn of store.listeners) fn() }
    const subscribe = (fn) => { store.listeners.add(fn); return () => { store.listeners.delete(fn) } }
    const getOpen = () => store.open
    const openShelf = (anchor) => { store.anchor = anchor ?? null; store.open = true; emit() }
    const closeShelf = () => { if (!store.open) return; store.open = false; emit() }

    // apply 里注入的 Client 服务，供 slot 组件使用（slot props 不含它）。
    const services = { uiWorkspace: undefined, sessions: undefined }
    const DEFAULT_ROOT_KEY = 'media-shelf:default-root'

    const readDefaultRoot = () => {
      try {
        const value = window.localStorage.getItem(DEFAULT_ROOT_KEY)
        return typeof value === 'string' && value !== '' ? value : null
      } catch {
        return null
      }
    }
    const writeDefaultRoot = (value) => {
      try {
        if (value === null) window.localStorage.removeItem(DEFAULT_ROOT_KEY)
        else window.localStorage.setItem(DEFAULT_ROOT_KEY, value)
      } catch {
        // 隐私模式等场景忽略
      }
    }

    /** 文件引用：保持原样路径。文件夹引用：转正斜杠并以 / 结尾（官方 grammar 只认 /）。 */
    const mentionOf = (path, isDir) => {
      if (isDir !== true) return /\s/u.test(path) ? `@"${path}"` : `@${path}`
      const normalized = `${path.replace(/\\/gu, '/').replace(/\/+$/u, '')}/`
      return /\s/u.test(normalized) ? `@"${normalized}"` : `@${normalized}`
    }

    const zh = {
      button: '素材',
      title: '素材架',
      open: '打开素材架',
      search: '搜索整个素材文件夹…',
      up: '上一层',
      pick: '设为默认文件夹',
      pickAgain: '修改默认文件夹',
      reset: '恢复默认',
      insert: '插入',
      loading: '正在读取…',
      empty: '这个文件夹是空的',
      noMatch: '没有匹配的文件',
      hint: '点文件插入引用 · 点目录进入 · 右侧「插入」引用该目录',
      error: '读取失败',
    }
    const en = {
      button: 'Shelf',
      title: 'Media Shelf',
      open: 'Open media shelf',
      search: 'Search the whole shelf…',
      up: 'Up',
      pick: 'Set default folder',
      pickAgain: 'Change default folder',
      reset: 'Reset default',
      insert: 'Insert',
      loading: 'Loading…',
      empty: 'This folder is empty',
      noMatch: 'No matching files',
      hint: 'Click a file to insert a reference · click a folder to enter · use Insert to reference the folder',
      error: 'Could not read folder',
    }

    /** 没有注入 t 时退回中文，避免出现英文键名。 */
    const translator = (props) => {
      if (typeof props.t === 'function') return props.t
      return (key) => zh[key] ?? key
    }

    const svgProps = (size) => ({
      width: size,
      height: size,
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': true,
      style: { flex: 'none' },
    })

    function FolderIcon({ size = 14 }) {
      return h('svg', { ...svgProps(size), stroke: 'currentColor', strokeWidth: 1.4, strokeLinejoin: 'round' },
        h('path', { d: 'M1.8 4.2a1 1 0 0 1 1-1h3.1l1.2 1.4h6.1a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z' }))
    }

    function ChevronIcon({ size = 12, open = false }) {
      return h('svg', {
        ...svgProps(size),
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        style: { flex: 'none', transition: 'transform .12s', transform: open ? 'rotate(180deg)' : 'none' },
      }, h('path', { d: 'M4 6.5 8 10l4-3.5' }))
    }

    // 样式在插件激活时注入一次，按钮和面板都要用到（原来只写在面板里，导致按钮素颜）。
    const STYLE_TEXT = `
      .mshelf-trigger{height:28px;display:inline-flex;align-items:center;gap:4px;padding:0 4px 0 8px;border:0;outline:none;
        border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,#aaa);
        font-size:13px;font-weight:400;line-height:20px;cursor:pointer;max-width:220px}
      .mshelf-trigger:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14))}
      .mshelf-trigger:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary))}
      .mshelf-trigger-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
      .mshelf-panel{position:absolute;bottom:calc(100% + 8px);left:0;z-index:100;width:320px;max-width:min(320px,calc(100vw - 32px));
        max-height:min(520px,60vh);display:flex;flex-direction:column;box-sizing:border-box;padding:4px;
        border-radius:var(--dsw-radius-lg,12px);border:0;
        background:var(--dsw-specific-menu,#f2f2f2);
        backdrop-filter:var(--dsw-menu-backdrop-filter,blur(20px) saturate(1.6));
        -webkit-backdrop-filter:var(--dsw-menu-backdrop-filter,blur(20px) saturate(1.6));
        box-shadow:var(--dsw-elevation-prominent,0 16px 40px rgba(0,0,0,.18));
        color:var(--dsw-alias-label-primary,#eee);font-size:13px;overflow:hidden}
      .mshelf-top{display:flex;align-items:center;gap:6px;padding:4px 4px 6px}
      .mshelf-search{flex:1;min-width:0;height:28px;box-sizing:border-box;border-radius:var(--dsw-radius-sm,6px);
        border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.3));
        background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.12));
        color:var(--dsw-alias-label-primary,#eee);padding:0 8px;font-size:12px;outline:none}
      .mshelf-search::placeholder{color:var(--dsw-alias-label-tertiary,#888)}
      .mshelf-search:focus{border-color:var(--dsw-alias-brand-primary,#4c8dff)}
      .mshelf-action{height:28px;display:inline-flex;align-items:center;gap:4px;border:0;background:transparent;
        color:var(--dsw-alias-label-secondary,#aaa);border-radius:var(--dsw-radius-sm,6px);cursor:pointer;
        padding:0 8px;font-size:12px;white-space:nowrap}
      .mshelf-action:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14))}
      .mshelf-path{display:flex;align-items:center;gap:6px;padding:2px 8px 6px;min-width:0}
      .mshelf-path-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
        color:var(--dsw-alias-label-tertiary,#888);font-size:11px}
      .mshelf-body{overflow:auto;min-height:0;padding:2px 0}
      .mshelf-row{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;border:0;background:transparent;
        color:var(--dsw-alias-label-primary,#eee);text-align:left;padding:6px 8px;border-radius:var(--dsw-radius-md,8px);
        cursor:pointer;font-size:13px;line-height:20px}
      .mshelf-row.is-hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14))}
      .mshelf-row-icon{width:16px;height:16px;flex:none;display:inline-flex;align-items:center;justify-content:center;
        color:var(--dsw-alias-label-tertiary,#888)}
      .mshelf-file-dot{width:5px;height:5px;border-radius:50%;background:currentColor;display:block}
      .mshelf-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .mshelf-kind{font-size:11px;color:var(--dsw-alias-label-tertiary,#888);flex:none}
      .mshelf-insert{flex:none;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#888);cursor:pointer;
        font-size:11px;padding:2px 6px;border-radius:var(--dsw-radius-sm,6px);opacity:0;transition:opacity .1s}
      .mshelf-row.is-hover .mshelf-insert,.mshelf-insert:focus-visible{opacity:1}
      .mshelf-insert:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.2));color:var(--dsw-alias-label-primary,#eee)}
      .mshelf-foot{padding:6px 8px 4px;color:var(--dsw-alias-label-tertiary,#888);font-size:11px;line-height:16px}
      .mshelf-empty{padding:18px 8px;color:var(--dsw-alias-label-tertiary,#888);text-align:center;font-size:12px}
    `

    function Trigger(props) {
      const ref = React.useRef(null)
      const t = translator(props)
      const open = React.useSyncExternalStore(subscribe, getOpen)
      return h('button', {
        ref,
        type: 'button',
        title: t('title'),
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        className: 'mshelf-trigger',
        onMouseDown: (event) => {
          event.preventDefault()
          if (open) closeShelf()
          else openShelf(ref.current)
        },
      },
      h(FolderIcon, { size: 14 }),
      h('span', { className: 'mshelf-trigger-label' }, t('button')),
      h(ChevronIcon, { size: 12, open }))
    }

    function Shelf(props) {
      const open = React.useSyncExternalStore(subscribe, getOpen)
      const t = translator(props)
      const inputActions = props.inputActions
      const inputState = typeof props.useInput === 'function' ? props.useInput((state) => state) : undefined
      const [view, setView] = React.useState({ path: '', parent: null, roots: [], entries: [], loading: false, error: null })
      const [query, setQuery] = React.useState('')
      const [hovered, setHovered] = React.useState(null)
      const [savedRoot, setSavedRoot] = React.useState(null)
      const panelRef = React.useRef(null)
      const searchRef = React.useRef(null)
      const searchRootRef = React.useRef('')
      const [searchState, setSearchState] = React.useState({ entries: [], loading: false, truncated: false, error: null })
      const needle = query.trim().toLowerCase()

      const load = React.useCallback(async (path) => {
        setView((prev) => ({ ...prev, loading: true, error: null }))
        setQuery('')
        try {
          const queryString = path === '' || path == null ? '' : `?path=${encodeURIComponent(path)}`
          const response = await fetch(`/media-shelf/list${queryString}`, { headers: { accept: 'application/json' } })
          const data = await response.json()
          if (data.error) {
            setView((prev) => ({ ...prev, loading: false, error: data.message || data.error }))
            return
          }
          setView({
            path: data.path ?? '',
            parent: data.parent ?? null,
            roots: Array.isArray(data.roots) ? data.roots : [],
            entries: Array.isArray(data.entries) ? data.entries : [],
            loading: false,
            error: null,
          })
        } catch (error) {
          setView((prev) => ({ ...prev, loading: false, error: String(error?.message ?? error) }))
        }
      }, [])

      React.useEffect(() => {
        if (!open) return
        const saved = readDefaultRoot()
        setSavedRoot(saved)
        searchRootRef.current = saved ?? ''
        load(saved ?? '')
      }, [open, load])

      React.useEffect(() => {
        if (!open || needle === '') {
          setSearchState({ entries: [], loading: false, truncated: false, error: null })
          return undefined
        }
        setSearchState((prev) => ({ ...prev, loading: true, error: null }))
        let cancelled = false
        const timer = setTimeout(async () => {
          try {
            const response = await fetch(`/media-shelf/search?root=${encodeURIComponent(searchRootRef.current)}&q=${encodeURIComponent(needle)}`)
            const data = await response.json()
            if (cancelled) return
            if (data.error) {
              setSearchState({ entries: [], loading: false, truncated: false, error: data.message || data.error })
              return
            }
            setSearchState({
              entries: Array.isArray(data.entries) ? data.entries : [],
              loading: false,
              truncated: data.truncated === true,
              error: null,
            })
          } catch (error) {
            if (cancelled) return
            setSearchState({ entries: [], loading: false, truncated: false, error: String(error?.message ?? error) })
          }
        }, 220)
        return () => { cancelled = true; clearTimeout(timer) }
      }, [needle, open])

      React.useEffect(() => {
        if (!open) return
        const timer = setTimeout(() => searchRef.current?.focus(), 30)
        return () => clearTimeout(timer)
      }, [open])

      React.useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => { if (event.key === 'Escape') { event.preventDefault(); closeShelf() } }
        const onPointer = (event) => {
          if (panelRef.current !== null && event.target instanceof Node && panelRef.current.contains(event.target)) return
          if (store.anchor instanceof Node && event.target instanceof Node && store.anchor.contains(event.target)) return
          closeShelf()
        }
        window.addEventListener('keydown', onKey, true)
        document.addEventListener('pointerdown', onPointer, true)
        return () => {
          window.removeEventListener('keydown', onKey, true)
          document.removeEventListener('pointerdown', onPointer, true)
        }
      }, [open])

      if (!open) return null

      /** 插入引用：优先走官方的 chip 插入事件，失败再退回纯文本。 */
      const insertMention = (path, isDir, label) => {
        if (inputActions === undefined) return
        const mention = mentionOf(path, isDir)
        const reference = {
          source: 'reference',
          ref: mention,
          label: typeof label === 'string' && label !== '' ? label : path,
          appearance: isDir === true ? 'folder' : 'file',
          clipboardText: mention,
        }
        // 1) 官方 chip 路径：先抓当前选区，再走会话级 insert-reference 事件。
        try {
          const sessions = services.sessions
          const sessionId = props.sessionId
          const actx = sessions !== undefined && typeof sessions.scope === 'function' && sessionId !== undefined
            ? sessions.scope(sessionId)
            : undefined
          if (actx !== undefined && typeof actx.bail === 'function' && typeof inputActions.captureInsertion === 'function') {
            const span = inputActions.captureInsertion()
            if (actx.bail(actx, 'slash/input-insert-reference', { reference, span }) === true) return
          }
        } catch {
          // 掉到纯文本
        }
        // 2) 纯文本兜底。
        const token = ` ${mention} `
        if (typeof inputActions.insertText === 'function' && typeof inputActions.captureInsertion === 'function') {
          try {
            if (inputActions.insertText(token, inputActions.captureInsertion()) !== false) return
          } catch {
            // 落到 setDraft 兜底
          }
        }
        if (typeof inputActions.setDraft === 'function') {
          const current = typeof inputState?.draft === 'string' ? inputState.draft : ''
          const spacer = current === '' || current.endsWith(' ') ? '' : ' '
          inputActions.setDraft(`${current}${spacer}${mention} `)
        }
      }

      const pickDirectory = async () => {
        const workspace = services.uiWorkspace
        if (workspace === undefined || typeof workspace.pickDirectory !== 'function') return
        try {
          const chosen = await workspace.pickDirectory()
          if (typeof chosen !== 'string' || chosen === '') return
          // 用户要的是「默认文件夹」：选完写进 localStorage，下次打开就回到这里。
          writeDefaultRoot(chosen)
          setSavedRoot(chosen)
          load(chosen)
        } catch (error) {
          setView((prev) => ({ ...prev, error: String(error?.message ?? error) }))
        }
      }

      const resetDefault = () => {
        writeDefaultRoot(null)
        setSavedRoot(null)
        load('')
      }

      const searching = needle !== ''
      const list = searching ? searchState.entries : view.entries

      const parentLabel = (entry) => {
        const rel = typeof entry.relative === 'string' ? entry.relative : ''
        if (rel === '') return ''
        const cut = rel.length - entry.name.length
        return cut > 1 ? rel.slice(0, cut - 1) : ''
      }

      const rows = list.map((entry) => h('div', {
        key: entry.path,
        className: `mshelf-row${hovered === entry.path ? ' is-hover' : ''}`,
        role: 'button',
        tabIndex: 0,
        title: entry.path,
        onMouseEnter: () => setHovered(entry.path),
        onMouseLeave: () => setHovered((current) => (current === entry.path ? null : current)),
        onMouseDown: (event) => {
          if (event.target instanceof Element && event.target.closest('.mshelf-insert') !== null) return
          event.preventDefault()
          if (entry.dir) { load(entry.path); setHovered(null) }
          else { insertMention(entry.path, false, entry.name); closeShelf() }
        },
        onKeyDown: (event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          if (entry.dir) { load(entry.path); setHovered(null) }
          else { insertMention(entry.path, false, entry.name); closeShelf() }
        },
      },
      h('span', { className: 'mshelf-row-icon', 'aria-hidden': true },
        entry.dir ? h(FolderIcon, { size: 14 }) : h('span', { className: 'mshelf-file-dot' })),
      h('span', { className: 'mshelf-name' }, entry.name),
      searching
        ? h('span', { className: 'mshelf-kind' }, parentLabel(entry))
        : (entry.dir ? null : h('span', { className: 'mshelf-kind' }, 'file')),
      entry.dir
        ? h('button', {
          type: 'button',
          className: 'mshelf-insert',
          title: `${t('insert')} @${entry.path}`,
          onMouseDown: (event) => {
            event.preventDefault()
            event.stopPropagation()
            insertMention(entry.path, true, entry.name)
            closeShelf()
          },
        }, t('insert'))
        : null))

      const busy = searching ? searchState.loading : view.loading
      const failure = searching ? searchState.error : view.error
      const body = busy
        ? h('div', { className: 'mshelf-empty' }, t('loading'))
        : failure !== null && failure !== undefined
          ? h('div', { className: 'mshelf-empty' }, `${t('error')}：${failure}`)
          : rows.length === 0
            ? h('div', { className: 'mshelf-empty' }, searching ? t('noMatch') : t('empty'))
            : rows

      return h('div', {
        ref: panelRef,
        className: 'mshelf-panel',
        role: 'dialog',
        'aria-label': t('title'),
      },
      h('div', { className: 'mshelf-top' },
        h('input', {
          ref: searchRef,
          className: 'mshelf-search',
          type: 'search',
          placeholder: t('search'),
          value: query,
          onChange: (event) => setQuery(event.currentTarget.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter' && list.length > 0) {
              event.preventDefault()
              const first = list[0]
              if (first.dir) { load(first.path); setHovered(null) }
              else { insertMention(first.path, false, first.name); closeShelf() }
            }
          },
        }),
        h('button', {
          type: 'button',
          className: 'mshelf-action',
          title: savedRoot === null ? t('pick') : t('pickAgain'),
          onMouseDown: (event) => { event.preventDefault(); pickDirectory() },
        }, h(FolderIcon, { size: 14 }), savedRoot === null ? t('pick') : t('pickAgain'))),
      h('div', { className: 'mshelf-path' },
        h('span', { className: 'mshelf-path-text' }, view.path || t('title')),
        savedRoot === null ? null : h('button', {
          type: 'button',
          className: 'mshelf-action',
          title: t('reset'),
          onMouseDown: (event) => { event.preventDefault(); resetDefault() },
        }, t('reset')),
        view.parent === null ? null : h('button', {
          type: 'button',
          className: 'mshelf-action',
          onMouseDown: (event) => { event.preventDefault(); load(view.parent) },
        }, t('up'))),
      h('div', { className: 'mshelf-body' }, body),
      h('div', { className: 'mshelf-foot' }, t('hint')))
    }

    return {
      inject: ['slots', 'locale', 'uiWorkspace', 'sessions', 'shortcuts'],
      apply(ctx) {
        services.uiWorkspace = ctx.uiWorkspace
        services.sessions = ctx.sessions
        const t = ctx.locale.bind('mediaShelf')
        ctx.effect(() => {
          const existing = document.querySelector('style[data-media-shelf]')
          if (existing !== null) return () => {}
          const tag = document.createElement('style')
          tag.dataset.mediaShelf = ''
          tag.textContent = STYLE_TEXT
          document.head.appendChild(tag)
          return () => { tag.remove() }
        }, 'media-shelf: styles')
        ctx.effect(() => ctx.locale.register('mediaShelf', { zh, en }), 'media-shelf: copy')
        ctx.effect(() => ctx.shortcuts.register({
          id: 'media-shelf.open',
          label: () => t('open'),
          aliases: ['open media shelf', '素材架'],
          defaults: {
            'desktop:macos': { code: 'KeyM', modifiers: ['primary', 'shift'] },
            'desktop:windows': { code: 'KeyM', modifiers: ['primary', 'shift'] },
            'desktop:linux': { code: 'KeyM', modifiers: ['primary', 'shift'] },
            'web:macos': { code: 'KeyM', modifiers: ['primary', 'shift'] },
            'web:windows': { code: 'KeyM', modifiers: ['primary', 'shift'] },
          },
          regions: ['page', 'editable'],
          modals: [],
          resolve: () => ({
            status: 'handled',
            run: () => {
              if (store.open) closeShelf()
              else openShelf(null)
            },
          }),
        }), 'media-shelf: shortcut')
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'media-shelf-trigger',
          order: 40,
          locale: 'mediaShelf',
        }, Trigger))
        ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
          name: 'conversation.input.overlay',
          id: 'media-shelf-panel',
          order: 20,
          locale: 'mediaShelf',
        }, Shelf))
      },
    }
  },
})
