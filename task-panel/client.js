/**
 * 任务面板 —— Client half。
 *
 * 设计取向（参考 Things 3 / Todoist 的清单视图）：
 *  · 一列到底，不做三栏看板；分组靠留白和一条细线隔开，不用卡片边框
 *  · 每行只有「勾选框 + 标题 + 一行灰色次要信息」，其余操作悬浮才出现
 *  · 细节收进展开层：点标题就地展开成一张纸，改标题、备注、状态、优先级
 *  · 输入即过滤：顶部搜索框；键盘 / 聚焦搜索，N 聚焦新建
 *  · 拖拽排序、跨分组拖拽改状态、删除可撤销
 *
 * 数据来自 Host 接口 /task-panel/tasks*。
 */
window.__ModuleLoader__.load({
  id: '@local/task-panel',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'task-panel'

    const STATUS = {
      doing: { label: '进行中', empty: '没有正在进行的事' },
      todo: { label: '待办', empty: '待办是空的' },
      done: { label: '已完成', empty: '还没有完成的任务' },
    }
    const GROUP_ORDER = ['doing', 'todo', 'done']
    const PRIORITY = [
      { value: 1, label: '低', color: '#60a5fa' },
      { value: 2, label: '中', color: '#f59e0b' },
      { value: 3, label: '高', color: '#ef4444' },
    ]
    const FILTERS = [
      { id: 'all', label: '全部' },
      { id: 'todo', label: '待办' },
      { id: 'doing', label: '进行中' },
      { id: 'done', label: '已完成' },
    ]

    const CSS = [
      '.tp-page{position:relative;box-sizing:border-box;height:100%;overflow:hidden;display:flex;flex-direction:column;' +
      'background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);' +
      'font-size:13px;line-height:20px;-webkit-font-smoothing:antialiased}',
      '.tp-shell{box-sizing:border-box;width:100%;max-width:780px;margin:0 auto;padding:0 26px;' +
      'display:flex;flex-direction:column;flex:1;min-height:0}',

      /* 顶部 */
      '.tp-head{flex:none;padding:24px 0 12px}',
      '.tp-titleRow{display:flex;align-items:baseline;gap:10px;min-width:0}',
      '.tp-title{margin:0;font-size:20px;line-height:28px;font-weight:600;letter-spacing:-.01em}',
      '.tp-progressText{font-size:12px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}',
      '.tp-bar{margin-top:12px;height:3px;border-radius:2px;overflow:hidden;background:var(--dsw-alias-bg-layer-3)}',
      '.tp-barFill{height:100%;border-radius:2px;background:var(--dsw-alias-brand-primary,' +
      'var(--dsw-alias-state-business-primary,#2563eb));transition:width .28s cubic-bezier(.4,0,.2,1)}',
      '.tp-toolbar{display:flex;align-items:center;gap:10px;margin-top:16px}',
      '.tp-tabs{display:flex;gap:2px;padding:2px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);flex:none}',
      '.tp-tab{border:0;background:0 0;font:inherit;font-size:12px;line-height:18px;padding:3px 10px;' +
      'border-radius:6px;color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap;' +
      'transition:background .12s ease,color .12s ease}',
      '.tp-tab:hover{color:var(--dsw-alias-label-primary)}',
      '.tp-tab[data-on=true]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600}',
      '.tp-search{margin-left:auto;flex:0 1 220px;min-width:120px;position:relative;display:flex;align-items:center}',
      '.tp-searchIcon{position:absolute;left:8px;display:inline-flex;color:var(--dsw-alias-label-secondary);' +
      'opacity:.7;pointer-events:none}',
      '.tp-searchInput{width:100%;height:28px;padding:0 8px 0 28px;border-radius:8px;font:inherit;font-size:12px;' +
      'border:1px solid transparent;background:var(--dsw-alias-bg-layer-2);' +
      'color:var(--dsw-alias-label-primary);outline:none;transition:border-color .12s ease,background .12s ease}',
      '.tp-searchInput::placeholder{color:var(--dsw-alias-label-secondary);opacity:.7}',
      '.tp-searchInput:focus{border-color:var(--dsw-alias-brand-primary,var(--dsw-alias-border-l2));' +
      'background:var(--dsw-alias-bg-layer-1)}',

      /* 新建 */
      '.tp-add{flex:none;display:flex;align-items:center;gap:9px;height:42px;padding:0 12px;' +
      'margin:14px 0 2px;border-radius:10px;background:var(--dsw-alias-bg-layer-1);' +
      'border:1px solid var(--dsw-alias-border-l2);transition:border-color .14s ease,box-shadow .14s ease}',
      '.tp-add:focus-within{border-color:var(--dsw-alias-brand-primary,var(--dsw-alias-border-l2));' +
      'box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary,#2563eb) 14%,transparent)}',
      '.tp-addIcon{display:inline-flex;color:var(--dsw-alias-label-secondary);flex:none;opacity:.8}',
      '.tp-addInput{flex:1;min-width:0;border:0;background:0 0;outline:none;font:inherit;font-size:13px;' +
      'color:var(--dsw-alias-label-primary);padding:0}',
      '.tp-addInput::placeholder{color:var(--dsw-alias-label-secondary);opacity:.75}',
      '.tp-addHint{flex:none;font-size:11px;color:var(--dsw-alias-label-secondary);opacity:.55}',

      /* 列表 */
      '.tp-list{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:2px 0 24px}',
      '.tp-group{padding-top:16px}',
      '.tp-groupHead{display:flex;align-items:center;gap:8px;padding:0 2px 6px}',
      '.tp-groupName{font-size:11.5px;line-height:16px;font-weight:600;letter-spacing:.02em;' +
      'color:var(--dsw-alias-label-secondary)}',
      '.tp-count{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);opacity:.7;' +
      'font-variant-numeric:tabular-nums}',
      '.tp-groupAction{margin-left:auto;border:0;background:0 0;font:inherit;font-size:11px;' +
      'line-height:16px;color:var(--dsw-alias-label-secondary);cursor:pointer;padding:2px 6px;' +
      'border-radius:5px;opacity:.75;transition:background .12s ease,opacity .12s ease}',
      '.tp-groupAction:hover{opacity:1;background:var(--dsw-alias-bg-layer-2)}',
      '.tp-rule{height:1px;background:var(--dsw-alias-border-l1);margin:0 2px 2px}',
      '.tp-groupNote{padding:8px 4px 4px;font-size:12px;color:var(--dsw-alias-label-secondary);opacity:.65}',

      /* 行 */
      '.tp-row{display:flex;align-items:flex-start;gap:10px;padding:8px 8px 8px 2px;border-radius:9px;' +
      'position:relative;transition:background .12s ease}',
      '.tp-row:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.tp-row[data-drag=true]{opacity:.4}',
      '.tp-row[data-drop=before]{box-shadow:inset 0 2px 0 0 var(--dsw-alias-brand-primary,#2563eb)}',
      '.tp-row[data-drop=after]{box-shadow:inset 0 -2px 0 0 var(--dsw-alias-brand-primary,#2563eb)}',
      '.tp-grip{flex:none;width:12px;height:24px;display:inline-flex;align-items:center;justify-content:center;' +
      'cursor:grab;color:var(--dsw-alias-label-secondary);opacity:0;transition:opacity .12s ease;' +
      'border-radius:4px;margin-top:0}',
      '.tp-row:hover .tp-grip{opacity:.4}',
      '.tp-grip:hover{opacity:.8!important}',
      '.tp-grip:active{cursor:grabbing}',

      /* 勾选框 */
      '.tp-check{flex:none;width:18px;height:18px;margin-top:1px;padding:0;border-radius:50%;' +
      'border:1.5px solid var(--dsw-alias-border-l2);background:0 0;color:transparent;display:inline-flex;' +
      'align-items:center;justify-content:center;cursor:pointer;transition:border-color .14s ease,' +
      'background .14s ease,color .14s ease,transform .1s ease}',
      '.tp-check:hover{border-color:var(--dsw-alias-brand-primary,#2563eb)}',
      '.tp-check:active{transform:scale(.9)}',
      '.tp-check[data-on=true]{background:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary,#2563eb));' +
      'border-color:transparent;color:#fff}',
      '.tp-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}',
      '.tp-taskTitle{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);word-break:break-word;' +
      'cursor:text;transition:color .14s ease,opacity .14s ease}',
      '.tp-row[data-done=true] .tp-taskTitle{color:var(--dsw-alias-label-secondary);opacity:.62;' +
      'text-decoration:line-through;text-decoration-thickness:1px}',
      '.tp-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11px;line-height:16px;' +
      'color:var(--dsw-alias-label-secondary)}',
      '.tp-pri{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}',
      '.tp-priDot{width:6px;height:6px;border-radius:50%;flex:none}',
      '.tp-noteTag{display:inline-flex;align-items:center;gap:3px;min-width:0;max-width:100%;' +
      'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.85}',
      '.tp-time{white-space:nowrap;opacity:.8}',

      /* 行内操作 */
      '.tp-actions{flex:none;display:flex;align-items:center;gap:1px;opacity:0;transition:opacity .12s ease}',
      '.tp-row:hover .tp-actions,.tp-row:focus-within .tp-actions{opacity:1}',
      '.tp-iconBtn{width:26px;height:26px;padding:0;border:0;border-radius:6px;background:0 0;display:inline-flex;' +
      'align-items:center;justify-content:center;color:var(--dsw-alias-label-secondary);cursor:pointer;' +
      'transition:background .12s ease,color .12s ease}',
      '.tp-iconBtn:hover{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary)}',
      '.tp-iconBtn[data-danger=true]:hover{color:var(--dsw-alias-state-error-primary)}',

      /* 展开编辑 */
      '.tp-editor{margin:2px 0 8px 28px;padding:14px 14px 12px;border-radius:12px;' +
      'background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);' +
      'box-shadow:0 10px 28px #00000014}',
      '.tp-editorTitle{width:100%;border:0;background:0 0;outline:none;font:inherit;font-size:15px;' +
      'line-height:22px;font-weight:600;color:var(--dsw-alias-label-primary);padding:0}',
      '.tp-editorNote{box-sizing:border-box;width:100%;min-height:58px;margin-top:10px;padding:8px 9px;' +
      'border-radius:8px;border:1px solid transparent;background:var(--dsw-alias-bg-layer-2);' +
      'font:inherit;font-size:12.5px;line-height:19px;color:var(--dsw-alias-label-primary);' +
      'resize:vertical;outline:none;transition:border-color .12s ease}',
      '.tp-editorNote:focus{border-color:var(--dsw-alias-brand-primary,var(--dsw-alias-border-l2))}',
      '.tp-editorNote::placeholder{color:var(--dsw-alias-label-secondary);opacity:.7}',
      '.tp-editorRow{display:flex;align-items:center;gap:10px;margin-top:12px;flex-wrap:wrap}',
      '.tp-selectGroup{display:flex;gap:2px;padding:2px;border-radius:7px;background:var(--dsw-alias-bg-layer-2)}',
      '.tp-chip{border:0;background:0 0;font:inherit;font-size:11.5px;line-height:16px;padding:2px 9px;' +
      'border-radius:5px;color:var(--dsw-alias-label-secondary);cursor:pointer;display:inline-flex;' +
      'align-items:center;gap:5px;transition:background .12s ease,color .12s ease}',
      '.tp-chip:hover{color:var(--dsw-alias-label-primary)}',
      '.tp-chip[data-on=true]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600}',
      '.tp-editorFoot{display:flex;align-items:center;gap:8px;margin-top:12px}',
      '.tp-saveState{font-size:11px;color:var(--dsw-alias-label-secondary);opacity:.7}',
      '.tp-spacer{flex:1}',
      '.tp-linkBtn{border:0;background:0 0;font:inherit;font-size:11.5px;line-height:18px;padding:3px 7px;' +
      'border-radius:5px;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:background .12s,color .12s}',
      '.tp-linkBtn:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.tp-linkBtn[data-danger=true]:hover{color:var(--dsw-alias-state-error-primary)}',

      /* 空状态 */
      '.tp-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;' +
      'padding:72px 16px;text-align:center;color:var(--dsw-alias-label-secondary)}',
      '.tp-emptyGlyph{opacity:.22;margin-bottom:4px}',
      '.tp-emptyTitle{font-size:13.5px;color:var(--dsw-alias-label-primary);font-weight:500}',
      '.tp-emptyHint{font-size:12px;opacity:.8}',
      '.tp-loading{padding:40px 4px;font-size:12px;color:var(--dsw-alias-label-secondary);opacity:.7}',

      /* 提示条 */
      '.tp-toast{position:absolute;left:50%;bottom:20px;transform:translateX(-50%);z-index:8;' +
      'display:flex;align-items:center;gap:10px;padding:7px 10px 7px 14px;border-radius:999px;' +
      'background:var(--dsw-alias-bg-layer-3);border:1px solid var(--dsw-alias-border-l2);' +
      'box-shadow:0 10px 30px #0000002e;font-size:12px;color:var(--dsw-alias-label-primary);' +
      'animation:tp-rise .16s ease-out}',
      '.tp-toastBtn{border:0;background:0 0;font:inherit;font-size:12px;font-weight:600;cursor:pointer;' +
      'color:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary,#2563eb));' +
      'padding:2px 6px;border-radius:5px}',
      '.tp-toastBtn:hover{background:var(--dsw-alias-bg-layer-2)}',
      '@keyframes tp-rise{from{opacity:0;transform:translate(-50%,6px)}to{opacity:1;transform:translate(-50%,0)}}',
      '@media (prefers-reduced-motion:reduce){.tp-barFill,.tp-toast,.tp-check{transition:none;animation:none}}',
    ].join('')

    /* ────────────────────────────── 小工具 ────────────────────────────── */

    function svgIcon(props, ...children) {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, ...props,
      }, ...children)
    }

    const IconCheck = (props) => svgIcon({ width: 10, height: 10, viewBox: '0 0 12 12', strokeWidth: 2, ...props },
      h('path', { d: 'M2.5 6.4l2.4 2.4 4.6-5' }))
    const IconPlus = (props) => svgIcon({ ...props }, h('path', { d: 'M8 3.2v9.6M3.2 8h9.6' }))
    const IconSearch = (props) => svgIcon({ width: 13, height: 13, ...props },
      h('circle', { cx: 7, cy: 7, r: 4.4 }), h('path', { d: 'M10.3 10.3L13.4 13.4' }))
    const IconGrip = (props) => svgIcon({ width: 10, height: 10, viewBox: '0 0 10 10', stroke: 'none', fill: 'currentColor', ...props },
      h('circle', { cx: 3, cy: 2.5, r: 1 }), h('circle', { cx: 7, cy: 2.5, r: 1 }),
      h('circle', { cx: 3, cy: 5, r: 1 }), h('circle', { cx: 7, cy: 5, r: 1 }),
      h('circle', { cx: 3, cy: 7.5, r: 1 }), h('circle', { cx: 7, cy: 7.5, r: 1 }))
    const IconPlay = (props) => svgIcon({ ...props }, h('path', { d: 'M5.2 3.6l6.2 4.4-6.2 4.4z' }))
    const IconTrash = (props) => svgIcon({ ...props },
      h('path', { d: 'M3 4.6h10M6.2 4.6V3.2h3.6v1.4M4.4 4.6l.6 8.2h6l.6-8.2' }))
    const IconNote = (props) => svgIcon({ width: 11, height: 11, ...props },
      h('path', { d: 'M4 2.4h5.4L12 5v8.6H4z' }), h('path', { d: 'M9.2 2.6v2.8h2.8' }))
    const IconBack = (props) => svgIcon({ ...props }, h('path', { d: 'M6.5 3.5L3 8l3.5 4.5' }), h('path', { d: 'M3 8h7.5' }))
    const IconInbox = (props) => svgIcon({ width: 44, height: 44, viewBox: '0 0 48 48', strokeWidth: 1.2, ...props },
      h('rect', { x: 6, y: 9, width: 36, height: 30, rx: 8 }),
      h('path', { d: 'M6 28h9l3 5h12l3-5h9' }))

    function relTime(ms) {
      const value = Number(ms ?? 0)
      if (!Number.isFinite(value) || value <= 0) return ''
      const diff = Date.now() - value
      if (diff < 60e3) return '刚刚'
      if (diff < 3600e3) return `${Math.floor(diff / 60e3)} 分钟前`
      if (diff < 86400e3) return `${Math.floor(diff / 3600e3)} 小时前`
      if (diff < 7 * 86400e3) return `${Math.floor(diff / 86400e3)} 天前`
      const d = new Date(value)
      return `${d.getMonth() + 1} 月 ${d.getDate()} 日`
    }

    function priorityOf(value) {
      return PRIORITY.find((item) => item.value === Number(value)) ?? null
    }

    /** 所有写操作都要带 x-dsh-client 头，宿主用它挡住第三方页面。 */
    async function api(path, write = false) {
      const response = await fetch(`/task-panel${path}`, {
        cache: 'no-store',
        headers: write ? { 'x-dsh-client': '1' } : undefined,
      })
      const result = await response.json()
      if (!result?.ok) throw new Error(String(result?.reason ?? '请求失败'))
      return result
    }

    const sortByOrder = (tasks) => tasks.slice().sort((a, b) => a.order - b.order || b.createdAt - a.createdAt)

    /* ────────────────────────────── 单行 ────────────────────────────── */

    function TaskRow({ task, expanded, onToggle, onExpand, onStart, onDelete, onDragStart, dragging, drop, onDragOver, onDrop, onDragEnd }) {
      const priority = priorityOf(task.priority)
      const isDone = task.status === 'done'
      return h(
        'div',
        {
          className: 'tp-row',
          'data-task-id': task.id,
          'data-done': isDone ? 'true' : 'false',
          'data-drag': dragging ? 'true' : 'false',
          'data-drop': drop ?? undefined,
          draggable: true,
          onDragStart: (event) => onDragStart(event, task),
          onDragOver: (event) => onDragOver(event, task),
          onDrop: (event) => onDrop(event, task),
          onDragEnd,
        },
        h('span', { className: 'tp-grip', 'aria-hidden': 'true' }, h(IconGrip, null)),
        h('button', {
          type: 'button',
          className: 'tp-check',
          'data-on': isDone ? 'true' : 'false',
          'aria-label': isDone ? '标记为未完成' : '标记为完成',
          'aria-pressed': isDone,
          onClick: () => onToggle(task),
        }, isDone ? h(IconCheck, null) : null),
        h(
          'div',
          { className: 'tp-body' },
          h('span', { className: 'tp-taskTitle', onClick: () => onExpand(task), role: 'button', tabIndex: 0,
            onKeyDown: (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                onExpand(task)
              }
            } }, task.title),
          task.note !== '' || priority !== null || isDone
            ? h(
                'div',
                { className: 'tp-meta' },
                priority !== null
                  ? h('span', { className: 'tp-pri' },
                      h('span', { className: 'tp-priDot', style: { background: priority.color } }),
                      priority.label)
                  : null,
                task.note !== '' ? h('span', { className: 'tp-noteTag' }, h(IconNote, null), task.note) : null,
                h('span', { className: 'tp-time' },
                  isDone && task.completedAt > 0 ? `完成于 ${relTime(task.completedAt)}` : relTime(task.createdAt)),
              )
            : null,
        ),
        h(
          'div',
          { className: 'tp-actions' },
          task.status === 'todo'
            ? h('button', { type: 'button', className: 'tp-iconBtn', title: '开始做', 'aria-label': '开始做',
                onClick: () => onStart(task) }, h(IconPlay, null))
            : null,
          h('button', { type: 'button', className: 'tp-iconBtn', title: '删除', 'aria-label': '删除', 'data-danger': 'true',
            onClick: () => onDelete(task) }, h(IconTrash, null)),
        ),
      )
    }

    /* ────────────────────────────── 展开编辑 ────────────────────────────── */

    function TaskEditor({ task, onPatch, onDelete, onClose }) {
      const [title, setTitle] = React.useState(task.title)
      const [note, setNote] = React.useState(task.note)
      const [saveState, setSaveState] = React.useState('')

      React.useEffect(() => {
        setTitle(task.title)
        setNote(task.note)
      }, [task.id])

      const commitTitle = () => {
        const next = title.trim()
        if (next === '' || next === task.title) {
          if (next === '') setTitle(task.title)
          return
        }
        onPatch(task, { title: next })
        setSaveState('已保存')
      }

      const commitNote = () => {
        if (note === task.note) return
        onPatch(task, { note })
        setSaveState('已保存')
      }

      React.useEffect(() => {
        if (saveState === '') return undefined
        const timer = setTimeout(() => setSaveState(''), 1200)
        return () => clearTimeout(timer)
      }, [saveState])

      return h(
        'div',
        { className: 'tp-editor', onClick: (event) => event.stopPropagation() },
        h('input', {
          className: 'tp-editorTitle',
          value: title,
          autoFocus: true,
          placeholder: '任务标题',
          onChange: (event) => setTitle(event.target.value),
          onBlur: commitTitle,
          onKeyDown: (event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              commitTitle()
              event.currentTarget.blur()
            }
            if (event.key === 'Escape') onClose()
          },
        }),
        h('textarea', {
          className: 'tp-editorNote',
          value: note,
          placeholder: '备注（可选）',
          onChange: (event) => setNote(event.target.value),
          onBlur: commitNote,
          onKeyDown: (event) => {
            if (event.key === 'Escape') onClose()
          },
        }),
        h(
          'div',
          { className: 'tp-editorRow' },
          h('div', { className: 'tp-selectGroup' },
            FILTERS.filter((item) => item.id !== 'all').map((item) =>
              h('button', {
                key: item.id,
                type: 'button',
                className: 'tp-chip',
                'data-on': task.status === item.id ? 'true' : 'false',
                onClick: () => onPatch(task, { status: item.id }),
              }, item.label))),
          h('div', { className: 'tp-selectGroup' },
            h('button', { type: 'button', className: 'tp-chip', 'data-on': Number(task.priority) === 0 ? 'true' : 'false',
              onClick: () => onPatch(task, { priority: 0 }) }, '普通'),
            PRIORITY.map((item) =>
              h('button', {
                key: item.value,
                type: 'button',
                className: 'tp-chip',
                'data-on': Number(task.priority) === item.value ? 'true' : 'false',
                onClick: () => onPatch(task, { priority: item.value }),
              },
              h('span', { className: 'tp-priDot', style: { background: item.color } }),
              item.label))),
        ),
        h(
          'div',
          { className: 'tp-editorFoot' },
          h('span', { className: 'tp-saveState' }, saveState),
          h('span', { className: 'tp-spacer' }),
          h('button', { type: 'button', className: 'tp-linkBtn', 'data-danger': 'true', onClick: () => onDelete(task) }, '删除'),
          h('button', { type: 'button', className: 'tp-linkBtn', onClick: onClose }, '收起'),
        ),
      )
    }

    /* ────────────────────────────── 页面 ────────────────────────────── */

    function TaskPage() {
      const [tasks, setTasks] = React.useState(null)
      const [error, setError] = React.useState('')
      const [filter, setFilter] = React.useState('all')
      const [query, setQuery] = React.useState('')
      const [draft, setDraft] = React.useState('')
      const [expandedId, setExpandedId] = React.useState(null)
      const [dragId, setDragId] = React.useState(null)
      const [drop, setDrop] = React.useState(null)
      const [toast, setToast] = React.useState(null)
      const [busy, setBusy] = React.useState(false)

      const addRef = React.useRef(null)
      const searchRef = React.useRef(null)
      const toastTimer = React.useRef(null)

      const showToast = (message, action) => {
        if (toastTimer.current !== null) clearTimeout(toastTimer.current)
        setToast({ message, action })
        toastTimer.current = setTimeout(() => setToast(null), action ? 6000 : 2600)
      }

      const fail = (err) => {
        setError(String(err?.message ?? err))
        showToast(String(err?.message ?? err))
      }

      const applyTasks = (result) => setTasks(sortByOrder(result.tasks ?? []))

      /** 正常加载：成功即清掉上一次留下的错误提示。 */
      const load = React.useCallback(() => {
        api('/tasks')
          .then((result) => {
            applyTasks(result)
            setError('')
          })
          .catch(fail)
      }, [])

      /**
       * 失败回滚专用：只把数据拉回真实状态，不清错误提示 ——
       * 调用方紧接着就 fail()，这里清掉的话用户什么都看不到。
       */
      const reload = React.useCallback(() => {
        api('/tasks').then(applyTasks).catch(() => {})
      }, [])

      React.useEffect(() => {
        load()
        return () => {
          if (toastTimer.current !== null) clearTimeout(toastTimer.current)
        }
      }, [load])

      /* 键盘：/ 搜索，N 新建，Esc 收起 */
      React.useEffect(() => {
        const onKey = (event) => {
          const target = event.target
          const typing = target instanceof HTMLElement &&
            (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
          if (event.key === 'Escape') {
            if (expandedId !== null) closeEditor()
            if (typing && target === searchRef.current) {
              setQuery('')
              target.blur()
            }
            return
          }
          if (typing || event.metaKey || event.ctrlKey || event.altKey) return
          if (event.key === '/') {
            event.preventDefault()
            searchRef.current?.focus()
          } else if (event.key === 'n' || event.key === 'N') {
            event.preventDefault()
            addRef.current?.focus()
          }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [expandedId])

      /**
       * 收起编辑层。先把还聚焦在编辑层里的输入框 blur 掉（触发它自己的保存），
       * 再真正关闭，免得点空白处时丢掉刚改的标题或备注。
       */
      const closeEditor = () => {
        const active = document.activeElement
        if (active instanceof HTMLElement && active.closest('.tp-editor') !== null) active.blur()
        setExpandedId(null)
      }

      /** 点空白处收起；点在编辑层、行内按钮或标题上时，交给它们各自的处理。 */
      const onPageClick = (event) => {
        if (expandedId === null) return
        const node = event.target instanceof HTMLElement ? event.target : null
        if (node === null) return
        if (node.closest('.tp-editor') !== null) return
        const row = node.closest('.tp-row')
        if (row !== null) {
          if (node.closest('.tp-taskTitle, .tp-check, .tp-iconBtn, .tp-grip') !== null) return
          if (row.getAttribute('data-task-id') === expandedId) closeEditor()
          return
        }
        closeEditor()
      }

      const list = tasks ?? []
      const total = list.length
      const doneCount = list.filter((task) => task.status === 'done').length
      const percent = total === 0 ? 0 : Math.round((doneCount / total) * 100)

      const keyword = query.trim().toLowerCase()
      const matches = (task) => keyword === '' ||
        task.title.toLowerCase().includes(keyword) ||
        task.note.toLowerCase().includes(keyword)
      const visible = list.filter(matches)
      const groups = GROUP_ORDER
        .filter((status) => filter === 'all' || filter === status)
        .map((status) => ({
          status,
          items: visible.filter((task) => task.status === status),
        }))
        .filter((group) => group.items.length > 0 || (filter !== 'all' && keyword === ''))

      /* 乐观更新：先改本地，再写宿主，失败回滚 */
      const replaceTask = (id, patch) => {
        setTasks((prev) => (prev ?? []).map((task) => (task.id === id ? { ...task, ...patch } : task)))
      }

      const addTask = () => {
        const title = draft.trim()
        if (title === '' || busy) return
        setDraft('')
        setBusy(true)
        const tempId = `tmp-${Date.now()}`
        const now = Date.now()
        const optimistic = {
          id: tempId, title, note: '', status: 'todo', priority: 0,
          order: list.reduce((min, task) => Math.min(min, task.order), 0) - 1,
          createdAt: now, updatedAt: now, completedAt: 0,
        }
        setTasks((prev) => sortByOrder([optimistic, ...(prev ?? [])]))
        api(`/tasks/add?title=${encodeURIComponent(title)}`, true)
          .then((result) => {
            setTasks((prev) => sortByOrder((prev ?? []).map((task) => (task.id === tempId ? result.task : task))))
            setError('')
          })
          .catch((err) => {
            setTasks((prev) => (prev ?? []).filter((task) => task.id !== tempId))
            fail(err)
          })
          .finally(() => setBusy(false))
      }

      const patchTask = (task, patch) => {
        const now = Date.now()
        const next = { ...task, ...patch, updatedAt: now }
        if (patch.status !== undefined) {
          next.completedAt = patch.status === 'done' ? now : 0
          if (patch.status === 'done') {
            next.order = list.reduce((max, item) => Math.max(max, item.order), 0) + 1
          }
        }
        setTasks((prev) => sortByOrder((prev ?? []).map((item) => (item.id === task.id ? next : item))))

        const params = new URLSearchParams({ id: task.id })
        for (const key of ['title', 'note', 'status', 'priority', 'order']) {
          if (patch[key] !== undefined) params.set(key, String(patch[key]))
        }
        api(`/tasks/set?${params.toString()}`, true)
          .then(() => setError(''))
          .catch((err) => {
            reload()
            fail(err)
          })
      }

      const toggleTask = (task) => {
        const nextStatus = task.status === 'done' ? 'todo' : 'done'
        patchTask(task, { status: nextStatus })
      }

      const deleteTask = (task) => {
        const snapshot = { ...task }
        setTasks((prev) => (prev ?? []).filter((item) => item.id !== task.id))
        if (expandedId === task.id) setExpandedId(null)
        api(`/tasks/delete?id=${encodeURIComponent(task.id)}`, true)
          .then(() => setError(''))
          .catch((err) => {
            reload()
            fail(err)
          })
        showToast('已删除 1 个任务', {
          label: '撤销',
          run: () => {
            const params = new URLSearchParams({
              id: snapshot.id,
              title: snapshot.title,
              status: snapshot.status,
              priority: String(snapshot.priority ?? 0),
              createdAt: String(snapshot.createdAt ?? Date.now()),
            })
            if (snapshot.note !== '') params.set('note', snapshot.note)
            api(`/tasks/add?${params.toString()}`, true).then(load).catch(fail)
          },
        })
      }

      const clearDone = () => {
        const removed = list.filter((task) => task.status === 'done')
        if (removed.length === 0) return
        setTasks((prev) => (prev ?? []).filter((task) => task.status !== 'done'))
        api('/tasks/clear?status=done', true)
          .then(() => setError(''))
          .catch((err) => {
            reload()
            fail(err)
          })
        showToast(`已清除 ${removed.length} 个已完成`)
      }

      /* ── 拖拽：行内排序 + 跨分组改状态 ── */
      const onDragStart = (event, task) => {
        setDragId(task.id)
        try {
          event.dataTransfer.setData('text/plain', task.id)
          event.dataTransfer.effectAllowed = 'move'
        } catch {
          /* 老浏览器可能没有 dataTransfer */
        }
      }

      const onDragOver = (event, task) => {
        if (dragId === null || dragId === task.id) return
        event.preventDefault()
        const rect = event.currentTarget.getBoundingClientRect()
        const before = event.clientY < rect.top + rect.height / 2
        setDrop((prev) => (prev !== null && prev.id === task.id && prev.before === before ? prev : { id: task.id, before }))
      }

      const onDrop = (event, task) => {
        event.preventDefault()
        const movingId = dragId ?? event.dataTransfer.getData('text/plain')
        setDragId(null)
        setDrop(null)
        if (movingId === null || movingId === '' || movingId === task.id) return
        const moving = list.find((item) => item.id === movingId)
        if (moving === undefined) return

        const rest = list.filter((item) => item.id !== movingId)
        const at = rest.findIndex((item) => item.id === task.id)
        if (at < 0) return
        const insertAt = drop !== null && drop.id === task.id && drop.before === false ? at + 1 : at
        const moved = { ...moving, status: task.status, completedAt: task.status === 'done' ? (moving.completedAt || Date.now()) : 0 }
        rest.splice(insertAt, 0, moved)

        const reordered = rest.map((item, index) => ({ ...item, order: index }))
        setTasks(reordered)

        if (moved.status !== moving.status) {
          api(`/tasks/set?id=${encodeURIComponent(moved.id)}&status=${moved.status}`, true)
            .then(() => setError(''))
            .catch((err) => {
              reload()
              fail(err)
            })
        }
        const ids = reordered.map((item) => item.id).join(',')
        api(`/tasks/reorder?ids=${encodeURIComponent(ids)}`, true)
          .then(() => setError(''))
          .catch((err) => {
            reload()
            fail(err)
          })
      }

      const shownCount = visible.length
      const hasAny = total > 0

      return h(
        'div',
        { className: 'tp-page', onClick: onPageClick },
        h(
          'div',
          { className: 'tp-shell' },
          h(
            'div',
            { className: 'tp-head' },
            h('div', { className: 'tp-titleRow' },
              h('h1', { className: 'tp-title' }, '任务'),
              total > 0 ? h('span', { className: 'tp-progressText' }, `${doneCount} / ${total} 完成`) : null),
            total > 0 ? h('div', { className: 'tp-bar' }, h('div', { className: 'tp-barFill', style: { width: `${percent}%` } })) : null,
            h(
              'div',
              { className: 'tp-toolbar' },
              h('div', { className: 'tp-tabs' },
                FILTERS.map((item) =>
                  h('button', {
                    key: item.id,
                    type: 'button',
                    className: 'tp-tab',
                    'data-on': filter === item.id ? 'true' : 'false',
                    onClick: () => setFilter(item.id),
                  }, item.label))),
              h('div', { className: 'tp-search' },
                h('span', { className: 'tp-searchIcon' }, h(IconSearch, null)),
                h('input', {
                  ref: searchRef,
                  className: 'tp-searchInput',
                  placeholder: '搜索任务',
                  value: query,
                  onChange: (event) => setQuery(event.target.value),
                })),
            ),
            h(
              'div',
              { className: 'tp-add' },
              h('span', { className: 'tp-addIcon' }, h(IconPlus, null)),
              h('input', {
                ref: addRef,
                className: 'tp-addInput',
                placeholder: '添加任务…',
                value: draft,
                onChange: (event) => setDraft(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    addTask()
                  }
                },
              }),
              h('span', { className: 'tp-addHint' }, 'Enter'),
            ),
            error !== '' ? h('div', { className: 'tp-groupNote', style: { color: 'var(--dsw-alias-state-error-primary)' } }, error) : null,
          ),
          h(
            'div',
            { className: 'tp-list' },
            tasks === null
              ? h('div', { className: 'tp-loading' }, '载入中…')
              : !hasAny
                ? h('div', { className: 'tp-empty' },
                    h('span', { className: 'tp-emptyGlyph' }, h(IconInbox, null)),
                    h('span', { className: 'tp-emptyTitle' }, '还没有任务'),
                    h('span', { className: 'tp-emptyHint' }, '在上面输入框写一条，回车即保存'))
                : keyword !== '' && shownCount === 0
                  ? h('div', { className: 'tp-empty' }, h('span', { className: 'tp-emptyHint' }, `没有匹配「${query.trim()}」的任务`))
                  : groups.map((group) =>
                      h(
                        'div',
                        { className: 'tp-group', key: group.status },
                        h(
                          'div',
                          { className: 'tp-groupHead' },
                          h('span', { className: 'tp-groupName' }, STATUS[group.status].label),
                          h('span', { className: 'tp-count' }, String(group.items.length)),
                          group.status === 'done'
                            ? h('button', { type: 'button', className: 'tp-groupAction', onClick: clearDone }, '清除已完成')
                            : null,
                        ),
                        h('div', { className: 'tp-rule' }),
                        group.items.length === 0
                          ? h('div', { className: 'tp-groupNote' }, STATUS[group.status].empty)
                          : group.items.map((task) =>
                              h(React.Fragment, { key: task.id },
                                h(TaskRow, {
                                  task,
                                  expanded: expandedId === task.id,
                                  dragging: dragId === task.id,
                                  drop: drop !== null && drop.id === task.id ? (drop.before ? 'before' : 'after') : null,
                                  onToggle: toggleTask,
                                  onExpand: (item) => setExpandedId((prev) => (prev === item.id ? null : item.id)),
                                  onStart: (item) => patchTask(item, { status: 'doing' }),
                                  onDelete: deleteTask,
                                  onDragStart,
                                  onDragOver,
                                  onDrop,
                                  onDragEnd: () => {
                                    setDragId(null)
                                    setDrop(null)
                                  },
                                }),
                                expandedId === task.id
                                  ? h(TaskEditor, {
                                      task,
                                      onPatch: patchTask,
                                      onDelete: deleteTask,
                                      onClose: closeEditor,
                                    })
                                  : null),
                            ),
                      ),
                    ),
          ),
          toast !== null
            ? h('div', { className: 'tp-toast' },
                h('span', null, toast.message),
                toast.action !== undefined
                  ? h('button', {
                      type: 'button',
                      className: 'tp-toastBtn',
                      onClick: () => {
                        const action = toast.action
                        setToast(null)
                        action.run()
                      },
                    }, toast.action.label)
                  : null)
            : null,
        ),
      )
    }

    function IconTask() {
      return svgIcon({ width: 15, height: 15 },
        h('rect', { x: 2.4, y: 2.4, width: 11.2, height: 11.2, rx: 2 }),
        h('path', { d: 'M5 8.2l2 2 4-4.2' }))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.taskPanel = ''
          tag.textContent = CSS
          document.head.appendChild(tag)
          return () => {
            tag.remove()
          }
        }, 'task-panel: styles')

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 40, label: () => '任务面板' }, IconTask),
        )
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, TaskPage))
      },
    }
  },
})
