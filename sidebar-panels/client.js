/**
 * Browser half of the sidebar-panels bundle.
 *
 * The shipped sidebar projects its global panel list with
 * `ctx.slots.entriesOfSlot('sidebar.panellist')`, then sorts by each entry's
 * `order`. This module wraps that one projection so the same rows render in the
 * user's saved order, and rows the user tucked away are left out of the list.
 * Everything else (the shell, glyphs, the More menu, selection) stays with the
 * shipped sidebar plugin.
 */
window.__ModuleLoader__.load({
  id: '@local/sidebar-panels',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Dictionary namespace owned by this plugin. */
    const NS = 'sidebarPanels'
    /** Browser-local preference key. */
    const STORAGE_KEY = 'dsh.sidebarPanels.v1'
    /** Hidden registration used only to make the sidebar re-project its list. */
    const REFRESH_ID = '__dsh_sidebar_panels_refresh__'
    /** Slot that owns the global panel entries. */
    const SLOT = 'sidebar.panellist'
    /** Slot that owns the rows of the panel list's More menu. */
    const MORE_SLOT = 'sidebar.panellist.actions'

    /** Simplified Chinese copy (the key-set source of truth). */
    const zh = {
      nav: '侧边栏面板',
      heading: '侧边栏面板',
      intro: '拖动调整顺序；关掉开关的面板会从侧边栏收起，放进底部的「更多」菜单。',
      show: '显示在侧边栏',
      more: '已收进「更多」',
      open: '打开',
      up: '上移',
      down: '下移',
      reset: '恢复默认顺序',
      keepOne: '至少要保留一个面板在侧边栏。',
      unsupported: '当前界面版本无法接管面板列表，排序暂时不会生效。',
      empty: '暂时没有可调整的面板。',
    }

    /** English copy. */
    const en = {
      nav: 'Sidebar panels',
      heading: 'Sidebar panels',
      intro: 'Drag to reorder. Panels you switch off leave the sidebar and move under More.',
      show: 'Shown in the sidebar',
      more: 'Moved under More',
      open: 'Open',
      up: 'Move up',
      down: 'Move down',
      reset: 'Reset to default order',
      keepOne: 'Keep at least one panel in the sidebar.',
      unsupported: 'This interface version cannot take over the panel list, so the order is not applied.',
      empty: 'There are no panels to arrange yet.',
    }

    /** Styles owned by this plugin. */
    const CSS = [
      '.sbp-section{max-width:760px;display:flex;flex-direction:column;gap:12px;color:var(--dsw-alias-label-primary)}',
      '.sbp-heading{margin:0;font-size:18px;font-weight:600;line-height:26px}',
      '.sbp-intro{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);opacity:.6}',
      '.sbp-note{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);opacity:.6}',
      '.sbp-warning{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-warn-primary)}',
      '.sbp-list{display:flex;flex-direction:column;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;overflow:hidden;background:var(--dsw-alias-bg-layer-1)}',
      '.sbp-row{display:flex;align-items:center;gap:8px;padding:7px 10px;border-bottom:.5px solid var(--dsw-alias-border-l1)}',
      '.sbp-row:last-child{border-bottom:0}',
      '.sbp-row[data-dragging=true]{opacity:.45}',
      '.sbp-row[data-hidden=true] .sbp-label{opacity:.5}',
      '.sbp-handle{cursor:grab;user-select:none;font-size:12px;line-height:1;letter-spacing:1px;color:var(--dsw-alias-label-primary);opacity:.4}',
      '.sbp-label{flex:1;min-width:0;font-size:13px;line-height:20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.sbp-btn{border:0;background:transparent;color:var(--dsw-alias-label-primary);opacity:.55;cursor:pointer;border-radius:6px;padding:2px 6px;font:inherit;font-size:12px;line-height:18px}',
      '.sbp-btn:hover:not(:disabled){opacity:.95;background:var(--dsw-alias-bg-layer-2)}',
      '.sbp-btn:disabled{opacity:.2;cursor:default}',
      '.sbp-switch{position:relative;width:30px;height:18px;flex:none;border:0;border-radius:9px;padding:0;cursor:pointer;background:var(--dsw-alias-border-l2);transition:background .15s ease}',
      '.sbp-switch[data-on=true]{background:var(--dsw-alias-brand-primary)}',
      '.sbp-knob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;transition:transform .15s ease}',
      '.sbp-switch[data-on=true] .sbp-knob{transform:translateX(12px)}',
      '.sbp-actions{display:flex;align-items:center;gap:8px}',
      '.sbp-more-item{display:flex;align-items:center;gap:8px;width:100%;border:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;padding:7px 10px;border-radius:6px;cursor:pointer}',
      '.sbp-more-item:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.sbp-more-glyph{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;flex:none;opacity:.8}',
      '.sbp-more-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    ].join('')

    /** Runtime handles, assigned by apply(). */
    let ctxRef = null
    let alive = false
    let pokeDispose = null
    let moreController = null
    let restorePatch = null
    let patchApplied = false
    const configListeners = new Set()

    /** Saved preference: every panel id in display order, plus the hidden ids. */
    let config = { order: [], hidden: [] }

    /** Read the saved preference, tolerating missing or malformed storage. */
    function loadConfig() {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        if (raw === null) return { order: [], hidden: [] }
        const data = JSON.parse(raw)
        const order = data && Array.isArray(data.order)
          ? data.order.filter((id) => typeof id === 'string')
          : []
        const hidden = data && Array.isArray(data.hidden)
          ? data.hidden.filter((id) => typeof id === 'string')
          : []
        return { order, hidden }
      } catch (error) {
        return { order: [], hidden: [] }
      }
    }

    /** Subscribe to preference changes (used by both views). */
    function subscribeConfig(listener) {
      configListeners.add(listener)
      return () => {
        configListeners.delete(listener)
      }
    }

    /** Resolve a list label that may be a locale-following thunk. */
    function resolveLabel(label) {
      if (typeof label === 'string') return label
      if (typeof label === 'function') {
        try {
          const value = label()
          return typeof value === 'string' ? value : undefined
        } catch (error) {
          return undefined
        }
      }
      return undefined
    }

    /** Every panel currently registered into the list slot, in registration order. */
    function readPanelRows() {
      const ctx = ctxRef
      if (ctx === null) return []
      let entries = []
      try {
        entries = ctx.slots.entries(SLOT)
      } catch (error) {
        return []
      }
      const seen = new Set()
      const rows = []
      for (const entry of entries) {
        const id = entry && entry.options ? entry.options.id : undefined
        if (typeof id !== 'string' || id === REFRESH_ID || seen.has(id)) continue
        seen.add(id)
        rows.push({ id, label: resolveLabel(entry.options.label) || id, entry })
      }
      return rows
    }

    /** Full id order: saved order first, then panels this plugin has not seen yet. */
    function orderedIds(rows) {
      const present = new Set()
      for (const row of rows) present.add(row.id)
      const out = []
      for (const id of config.order) {
        if (present.has(id) && out.indexOf(id) === -1) out.push(id)
      }
      for (const row of rows) {
        if (out.indexOf(row.id) === -1) out.push(row.id)
      }
      return out
    }

    /** Reorder rows to the saved order. */
    function orderRows(rows) {
      const byId = new Map()
      for (const row of rows) byId.set(row.id, row)
      const ordered = []
      for (const id of orderedIds(rows)) {
        const row = byId.get(id)
        if (row !== undefined) ordered.push(row)
      }
      return ordered
    }

    /**
     * Project the raw list entries: drop panels the user tucked away, then hand
     * the shipped sidebar explicit `order` values so its own sort reproduces the
     * user's order. Entries are shallow copies; the registry is never mutated.
     */
    function projectPanels(entries) {
      const hidden = new Set(config.hidden)
      const rank = new Map()
      config.order.forEach((id, index) => {
        if (!rank.has(id)) rank.set(id, index)
      })
      const candidates = []
      for (const entry of entries) {
        const id = entry && entry.options ? entry.options.id : undefined
        if (typeof id !== 'string' || id === REFRESH_ID) continue
        if (hidden.has(id)) continue
        candidates.push({ entry, id })
      }
      const unknownRank = rank.size
      candidates.sort((left, right) => {
        const a = rank.has(left.id) ? rank.get(left.id) : unknownRank
        const b = rank.has(right.id) ? rank.get(right.id) : unknownRank
        return a - b
      })
      return candidates.map((candidate, index) => ({
        ...candidate.entry,
        options: { ...candidate.entry.options, order: index },
      }))
    }

    /** Which panels are tucked away right now. */
    function hiddenCount() {
      const rows = readPanelRows()
      let count = 0
      for (const row of rows) {
        if (config.hidden.indexOf(row.id) !== -1) count += 1
      }
      return count
    }

    /** Ask the shipped sidebar to re-project its panel list. */
    function poke() {
      const ctx = ctxRef
      if (!alive || ctx === null) return
      // Without the projection this registration would surface as a blank panel
      // row, so it only runs while the patch is in place.
      if (!patchApplied) return
      try {
        if (pokeDispose !== null) {
          pokeDispose()
          pokeDispose = null
        }
        pokeDispose = ctx.slots.register({
          name: SLOT,
          id: REFRESH_ID,
          label: '',
          priority: -1000,
        }, function RefreshEntry() {
          return null
        })
      } catch (error) {
        pokeDispose = null
      }
    }

    /** Register the More-menu rows only while something is tucked away. */
    function syncMoreRegistration() {
      const ctx = ctxRef
      if (!alive || ctx === null) return
      // Nothing is really tucked away unless the projection removes it.
      if (!patchApplied) return
      if (hiddenCount() > 0) {
        if (moreController === null) {
          try {
            moreController = ctx.slots.inject(MORE_SLOT, () => ctx.slots.register({
              name: MORE_SLOT,
              id: 'sidebar-panels.hidden',
              order: 0,
            }, SidebarMoreRows))
          } catch (error) {
            moreController = null
          }
        }
      } else if (moreController !== null) {
        moreController()
        moreController = null
      }
    }

    /** Persist a new preference and republish it to both views and the sidebar. */
    function saveConfig(next) {
      config = {
        order: next.order.slice(),
        hidden: next.hidden.slice(),
      }
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config))
      } catch (error) {
        /* Storage is best effort; the in-memory preference still applies. */
      }
      for (const listener of Array.from(configListeners)) {
        try {
          listener()
        } catch (error) {
          /* A broken subscriber must not block the others. */
        }
      }
      syncMoreRegistration()
      poke()
    }

    /**
     * Wrap the slot service's projection for the panel list only. Every other
     * slot key delegates to the original method untouched.
     */
    function installPatch() {
      try {
        const ctx = ctxRef
        if (ctx === null) return false
        const slots = ctx.slots
        if (slots === undefined || slots === null) return false
        let target = slots
        let guard = 0
        while (target !== null && guard < 30 && !Object.prototype.hasOwnProperty.call(target, 'entriesOfSlot')) {
          target = Object.getPrototypeOf(target)
          guard += 1
        }
        if (target === null || typeof target.entriesOfSlot !== 'function') return false
        if (target.entriesOfSlot.__dshSidebarPanelsPatched === true) {
          patchApplied = true
          return true
        }
        const original = target.entriesOfSlot
        const patched = function entriesOfSlot(key) {
          const entries = original.call(this, key)
          if (key !== SLOT) return entries
          try {
            return projectPanels(entries)
          } catch (error) {
            return entries
          }
        }
        patched.__dshSidebarPanelsPatched = true
        patched.__dshSidebarPanelsOriginal = original
        target.entriesOfSlot = patched
        restorePatch = function restorePatch() {
          if (target.entriesOfSlot === patched) target.entriesOfSlot = original
          restorePatch = null
        }
        patchApplied = true
        return true
      } catch (error) {
        patchApplied = false
        return false
      }
    }

    /** Install this plugin's stylesheet once; removed with the plugin. */
    function installStyles() {
      if (typeof document === 'undefined') return () => {}
      const tag = document.createElement('style')
      tag.dataset.plugin = '@local/sidebar-panels'
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => {
        tag.remove()
      }
    }

    /** Re-render whenever the panel entries, the locale, or the preference change. */
    function useLiveRows() {
      const [, force] = React.useState(0)
      React.useEffect(() => {
        const bump = () => force((value) => value + 1)
        const offSlot = ctxRef.slots.subscribe(SLOT, bump)
        const offLocale = ctxRef.locale.subscribe(bump)
        const offConfig = subscribeConfig(bump)
        return () => {
          offSlot()
          offLocale()
          offConfig()
        }
      }, [])
      return orderRows(readPanelRows())
    }

    /** Tiny render boundary so one broken glyph never blanks the whole menu. */
    class GlyphBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }

      static getDerivedStateFromError() {
        return { failed: true }
      }

      render() {
        return this.state.failed ? this.props.fallback : this.props.children
      }
    }

    /** Neutral glyph used when a panel exposes no icon or its icon fails. */
    function FallbackGlyph() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true',
        style: { display: 'block', opacity: 0.55 },
      }, h('circle', { cx: 8, cy: 8, r: 4, fill: 'currentColor' }))
    }

    /** Reuse the panel's own registered glyph. */
    function PanelGlyph({ entry }) {
      const fallback = h(FallbackGlyph)
      if (entry === undefined || entry.component === undefined || entry.component === null) {
        return fallback
      }
      try {
        return h(GlyphBoundary, { fallback }, h(entry.component, { size: 16, active: false }))
      } catch (error) {
        return fallback
      }
    }

    /** Rows of the panel list's More menu: the panels tucked away, still reachable. */
    function SidebarMoreRows(props) {
      const rows = useLiveRows()
      const hidden = new Set(config.hidden)
      const tucked = rows.filter((row) => hidden.has(row.id))
      if (tucked.length === 0) return null
      const dismiss = props && typeof props.onDismiss === 'function' ? props.onDismiss : null
      return h(React.Fragment, null, tucked.map((row) => h('button', {
        key: row.id,
        type: 'button',
        role: 'menuitem',
        className: 'sbp-more-item',
        onClick: () => {
          try {
            ctxRef.layout.selectPanel(row.id)
          } catch (error) {
            /* The panel's main view is gone; leave the menu without selecting. */
          }
          if (dismiss !== null) dismiss()
        },
      }, h('span', { className: 'sbp-more-glyph' }, h(PanelGlyph, { entry: row.entry })),
        h('span', { className: 'sbp-more-label' }, row.label))))
    }

    /** Settings page: drag order, toggle sidebar visibility, reset. */
    function SettingsSection(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key
      const rows = useLiveRows()
      const [notice, setNotice] = React.useState('')
      const [dragId, setDragId] = React.useState(null)
      const ids = orderedIds(rows)
      const hidden = new Set(config.hidden)

      function move(id, delta) {
        const list = ids.slice()
        const index = list.indexOf(id)
        const next = index + delta
        if (index < 0 || next < 0 || next >= list.length) return
        list.splice(index, 1)
        list.splice(next, 0, id)
        setNotice('')
        saveConfig({ order: list, hidden: Array.from(hidden) })
      }

      function dropOn(sourceId, targetId) {
        if (sourceId === targetId) return
        const list = ids.filter((id) => id !== sourceId)
        const at = list.indexOf(targetId)
        if (at < 0) return
        list.splice(at, 0, sourceId)
        setNotice('')
        saveConfig({ order: list, hidden: Array.from(hidden) })
      }

      function toggle(id) {
        const nextHidden = new Set(config.hidden.filter((value) => ids.indexOf(value) !== -1))
        if (nextHidden.has(id)) {
          nextHidden.delete(id)
        } else {
          const visible = ids.filter((value) => !nextHidden.has(value))
          if (visible.length <= 1) {
            setNotice(t('keepOne'))
            return
          }
          nextHidden.add(id)
        }
        setNotice('')
        saveConfig({ order: ids.slice(), hidden: Array.from(nextHidden) })
      }

      function open(id) {
        try {
          ctxRef.layout.selectPanel(id)
        } catch (error) {
          /* Not selectable right now. */
        }
      }

      function reset() {
        setNotice('')
        saveConfig({ order: [], hidden: [] })
      }

      return h('div', { className: 'sbp-section' },
        h('h2', { className: 'sbp-heading' }, t('heading')),
        h('p', { className: 'sbp-intro' }, t('intro')),
        patchApplied ? null : h('p', { className: 'sbp-warning' }, t('unsupported')),
        rows.length === 0
          ? h('p', { className: 'sbp-note' }, t('empty'))
          : h('div', { className: 'sbp-list' }, rows.map((row, index) => h('div', {
            key: row.id,
            className: 'sbp-row',
            draggable: true,
            'data-dragging': dragId === row.id ? 'true' : undefined,
            'data-hidden': hidden.has(row.id) ? 'true' : undefined,
            onDragStart: (event) => {
              setDragId(row.id)
              try {
                event.dataTransfer.setData('text/plain', row.id)
                event.dataTransfer.effectAllowed = 'move'
              } catch (error) {
                /* Older browsers may not expose dataTransfer here. */
              }
            },
            onDragOver: (event) => {
              if (dragId === null) return
              event.preventDefault()
              try {
                event.dataTransfer.dropEffect = 'move'
              } catch (error) {
                /* Ignore. */
              }
            },
            onDrop: (event) => {
              event.preventDefault()
              if (dragId !== null) dropOn(dragId, row.id)
              setDragId(null)
            },
            onDragEnd: () => {
              setDragId(null)
            },
          },
          h('span', { className: 'sbp-handle', 'aria-hidden': 'true' }, '⠿'),
          h('span', { className: 'sbp-label' }, row.label),
          h('button', {
            type: 'button',
            className: 'sbp-btn',
            disabled: index === 0,
            title: t('up'),
            'aria-label': t('up'),
            onClick: () => move(row.id, -1),
          }, '↑'),
          h('button', {
            type: 'button',
            className: 'sbp-btn',
            disabled: index === rows.length - 1,
            title: t('down'),
            'aria-label': t('down'),
            onClick: () => move(row.id, 1),
          }, '↓'),
          h('button', {
            type: 'button',
            className: 'sbp-btn',
            onClick: () => open(row.id),
          }, t('open')),
          h('button', {
            type: 'button',
            role: 'switch',
            className: 'sbp-switch',
            'aria-checked': hidden.has(row.id) ? 'false' : 'true',
            'aria-label': row.label,
            'data-on': hidden.has(row.id) ? 'false' : 'true',
            title: hidden.has(row.id) ? t('more') : t('show'),
            onClick: () => toggle(row.id),
          }, h('span', { className: 'sbp-knob' }))))),
        h('div', { className: 'sbp-actions' },
          h('button', { type: 'button', className: 'sbp-btn', onClick: reset }, t('reset'))),
        notice === '' ? null : h('p', { className: 'sbp-note' }, notice))
    }

    /** Client plugin body. */
    function apply(ctx) {
      ctxRef = ctx
      alive = true
      config = loadConfig()

      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'sidebar-panels: dictionaries')
      ctx.effect(installStyles, 'sidebar-panels: styles')
      installPatch()
      ctx.effect(() => () => {
        if (restorePatch !== null) restorePatch()
      }, 'sidebar-panels: restore the slot projection')

      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'sidebar-panels',
        order: 25,
        label: () => t('nav'),
        locale: NS,
      }, SettingsSection))

      ctx.effect(() => ctx.slots.subscribe(SLOT, () => {
        queueMicrotask(() => {
          try {
            syncMoreRegistration()
          } catch (error) {
            /* Keep the registration subscription alive even if one sync fails. */
          }
        })
      }), 'sidebar-panels: follow panel registrations')

      ctx.slots.inject(SLOT, () => {
        poke()
        return () => {}
      })

      syncMoreRegistration()

      ctx.effect(() => () => {
        alive = false
        if (moreController !== null) {
          moreController()
          moreController = null
        }
        if (pokeDispose !== null) {
          pokeDispose()
          pokeDispose = null
        }
      }, 'sidebar-panels: teardown')
    }

    return { inject: ['slots', 'layout', 'locale'], apply }
  },
})
