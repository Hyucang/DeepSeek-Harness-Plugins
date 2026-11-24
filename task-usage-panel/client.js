/**
 * 任务面板 + Token 统计 —— Client half。
 *
 * Token 统计放在同一屏里，不留页签：
 *   6 个小指标 → 每日柱状图 + Token 构成环图 + 模型占比环图 → 工具调用 / 24 小时分布 → 会话列表
 *
 * 数据来自 Host 接口：/task-usage/tasks、/task-usage/usage。
 */
window.__ModuleLoader__.load({
  id: '@local/task-usage-panel',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const TASK_PANEL_ID = 'task-panel'
    const USAGE_PANEL_ID = 'token-usage'

    /** 每日柱状图的三段口径。 */
    const SERIES = [
      { key: 'input', label: '未缓存输入', color: '#3b82f6' },
      { key: 'output', label: '输出', color: '#22c55e' },
      { key: 'cacheRead', label: '缓存读', color: '#8b5cf6' },
    ]

    /** 模型配色。 */
    const MODEL_COLORS = ['#3b82f6', '#8b5cf6', '#22c55e', '#f59e0b', '#ef4444', '#06b6d4', '#ec4899', '#84cc16']

    const STYLE_TEXT =
      /* 布局 */
      '.tu-root{box-sizing:border-box;height:100%;overflow:hidden;padding:8px 10px 6px;' +
      'color:var(--dsw-alias-label-primary);font-size:12px;line-height:16px;display:flex;' +
      'flex-direction:column;gap:6px}' +
      '.tu-topbar{display:flex;align-items:center;gap:8px;flex:none}' +
      '.tu-pageTitle{margin:0;font-size:13.5px;font-weight:600;line-height:18px;flex:none}' +
      '.tu-seg{display:flex;gap:1px;padding:1px;border-radius:6px;' +
      'background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2)}' +
      '.tu-segBtn{border:0;background:0 0;padding:2px 7px;border-radius:4px;font-size:10.5px;' +
      'line-height:14px;font-family:inherit;color:var(--dsw-alias-label-secondary);cursor:pointer;' +
      'white-space:nowrap}' +
      '.tu-segBtn:hover{color:var(--dsw-alias-label-primary)}' +
      '.tu-segBtn[data-on=true]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);' +
      'font-weight:600}' +
      /* 卡片 */
      '.tu-card{box-sizing:border-box;background:var(--dsw-alias-bg-layer-1);' +
      'border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:7px 9px;' +
      'display:flex;flex-direction:column;min-height:0;min-width:0;overflow:hidden}' +
      '.tu-cardTitle{display:flex;align-items:center;gap:5px;margin:0 0 4px;font-size:11px;' +
      'font-weight:600;flex:none;color:var(--dsw-alias-label-primary)}' +
      '.tu-cardIcon{display:inline-flex;color:var(--dsw-alias-label-secondary);flex:none}' +
      '.tu-cardTitleText{flex:none;white-space:nowrap}' +
      '.tu-cardTitleHint{flex:1;min-width:0;color:var(--dsw-alias-label-secondary);font-size:10px;' +
      'font-weight:400;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      /* KPI 一行六格 */
      '.tu-kpis{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:5px;flex:none}' +
      '.tu-kpi{box-sizing:border-box;padding:5px 8px;border-radius:8px;' +
      'background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);min-width:0}' +
      '.tu-kpiLabel{font-size:10px;font-weight:600;color:var(--dsw-alias-label-secondary);' +
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.tu-kpiValue{margin-top:1px;font-size:15px;line-height:19px;font-weight:600;' +
      'font-variant-numeric:tabular-nums;letter-spacing:-.2px;white-space:nowrap;overflow:hidden;' +
      'text-overflow:ellipsis}' +
      '.tu-kpiSub{font-size:9.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;' +
      'overflow:hidden;text-overflow:ellipsis}' +
      '.tu-dot{width:7px;height:7px;border-radius:2px;flex:none;display:inline-block}' +
      /* 两行网格 */
      '.tu-rowA{display:grid;grid-template-columns:minmax(0,2.3fr) minmax(0,1fr) minmax(0,1fr);gap:6px;' +
      'height:212px;flex:none;min-height:0}' +
      '.tu-rowB{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:6px;height:186px;' +
      'flex:none;min-height:0}' +
      '.tu-rowC{flex:1;min-height:0;display:flex}' +
      '.tu-rowC .tu-card{flex:1}' +
      /* 图表 */
      '.tu-chartWrap{position:relative;width:100%;min-height:0;flex:1;display:flex;align-items:center}' +
      '.tu-chart{display:block;width:100%;height:auto;overflow:visible}' +
      '.tu-gridLine{stroke:var(--dsw-alias-border-l2);stroke-width:1;shape-rendering:crispEdges}' +
      '.tu-axisText{fill:var(--dsw-alias-label-secondary);font-size:8.5px}' +
      '.tu-bar{transition:opacity .15s ease}' +
      '.tu-bar[data-dim=true]{opacity:.4}' +
      '.tu-barHit{fill:transparent;cursor:pointer}' +
      '.tu-tip{position:absolute;z-index:6;pointer-events:none;padding:5px 7px;border-radius:6px;' +
      'background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);' +
      'box-shadow:0 6px 18px #0000002e;font-size:10px;line-height:13px;min-width:110px}' +
      '.tu-tipHead{font-weight:600;margin-bottom:2px}' +
      '.tu-tipRow{display:flex;align-items:center;gap:8px;justify-content:space-between}' +
      '.tu-tipName{color:var(--dsw-alias-label-secondary);display:flex;align-items:center;gap:4px}' +
      '.tu-tipValue{font-variant-numeric:tabular-nums}' +
      '.tu-legend{display:flex;flex-wrap:wrap;gap:1px 10px;margin-top:3px;font-size:9.5px;' +
      'color:var(--dsw-alias-label-secondary);flex:none}' +
      '.tu-legendItem{display:flex;align-items:center;gap:4px}' +
      /* 环图 */
      '.tu-donutRow{display:flex;align-items:center;gap:10px;flex:1;min-height:0}' +
      '.tu-donut{position:relative;flex:none}' +
      '.tu-donutCenter{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;' +
      'justify-content:center;pointer-events:none;text-align:center}' +
      '.tu-donutValue{font-size:11.5px;font-weight:600;line-height:15px;font-variant-numeric:tabular-nums}' +
      '.tu-donutLabel{font-size:8.5px;color:var(--dsw-alias-label-secondary)}' +
      '.tu-legendGrid{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px;font-size:10px}' +
      '.tu-legendRow{display:flex;align-items:center;gap:4px;min-width:0}' +
      '.tu-legendName{flex:1;min-width:0;color:var(--dsw-alias-label-secondary);overflow:hidden;' +
      'text-overflow:ellipsis;white-space:nowrap}' +
      '.tu-legendPct{font-variant-numeric:tabular-nums;flex:none;width:34px;text-align:right;' +
      'color:var(--dsw-alias-label-primary);font-size:10px}' +
      /* 条形行 */
      '.tu-barRow{display:flex;align-items:center;gap:6px;padding:1px 0;font-size:10.5px;min-width:0}' +
      '.tu-barName{width:96px;flex:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.tu-barTrack{flex:1;height:5px;border-radius:3px;overflow:hidden;background:var(--dsw-alias-bg-layer-3)}' +
      '.tu-barFill{height:100%;border-radius:3px;display:block}' +
      '.tu-barValue{width:56px;flex:none;text-align:right;font-variant-numeric:tabular-nums}' +
      '.tu-shareText{width:36px;flex:none;text-align:right;color:var(--dsw-alias-label-secondary);' +
      'font-size:9.5px;font-variant-numeric:tabular-nums}' +
      /* 工具表 */
      '.tu-toolHead,.tu-toolRow{display:grid;grid-template-columns:84px 1fr 40px 52px 30px;align-items:center;' +
      'gap:6px;padding:1px 2px;font-size:10.5px}' +
      '.tu-toolHead{color:var(--dsw-alias-label-secondary);font-size:9.5px;position:sticky;top:0;' +
      'background:var(--dsw-alias-bg-layer-1);z-index:1;flex:none}' +
      '.tu-toolList{flex:1;min-height:0;overflow-y:auto}' +
      '.tu-toolRow{border-top:1px solid var(--dsw-alias-border-l2)}' +
      '.tu-toolName{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.tu-num{text-align:right;font-variant-numeric:tabular-nums}' +
      '.tu-fail{color:#dc2626}' +
      /* 会话列表 */
      '.tu-searchInput{width:100%;height:22px;padding:0 7px;border-radius:5px;font-size:10.5px;' +
      'border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);' +
      'color:var(--dsw-alias-label-primary);font-family:inherit;margin-bottom:4px;flex:none}' +
      '.tu-sessionList{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:0}' +
      '.tu-sessionRow{display:flex;align-items:center;gap:8px;padding:3px 6px;border-radius:5px;' +
      'cursor:pointer;border:1px solid transparent;min-width:0}' +
      '.tu-sessionRow:hover{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2)}' +
      '.tu-sessionTitle{flex:1;min-width:0;font-size:11px;overflow:hidden;text-overflow:ellipsis;' +
      'white-space:nowrap}' +
      '.tu-sessionMeta{flex:none;font-size:9.5px;color:var(--dsw-alias-label-secondary);width:148px;' +
      'overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.tu-sessionValue{flex:none;width:62px;text-align:right;font-variant-numeric:tabular-nums;font-size:11px}' +
      '.tu-sessionPct{flex:none;width:38px;text-align:right;font-size:9.5px;' +
      'color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}' +
      /* 弹窗 */
      '.tu-modalMask{position:fixed;inset:0;z-index:60;background:#00000052;display:flex;' +
      'align-items:center;justify-content:center;padding:24px}' +
      '.tu-modal{width:min(520px,100%);max-height:80vh;overflow-y:auto;border-radius:12px;' +
      'background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);' +
      'box-shadow:0 24px 60px #0000003d;padding:14px 16px}' +
      '.tu-modalHead{display:flex;align-items:flex-start;gap:8px;margin:0 0 10px}' +
      '.tu-modalTitle{margin:0;font-size:14px;font-weight:600;line-height:19px;word-break:break-word}' +
      '.tu-modalSub{margin:2px 0 0;color:var(--dsw-alias-label-secondary);font-size:10.5px;' +
      'word-break:break-all}' +
      '.tu-modalClose{margin-left:auto;border:0;background:0 0;font-size:17px;line-height:1;' +
      'cursor:pointer;color:var(--dsw-alias-label-secondary);padding:0 3px}' +
      '.tu-kv{display:grid;grid-template-columns:76px 1fr;gap:4px 10px;font-size:11.5px;margin:10px 0 0}' +
      '.tu-kvKey{color:var(--dsw-alias-label-secondary)}' +
      '.tu-kvVal{font-variant-numeric:tabular-nums;word-break:break-all}' +
      /* 任务面板 */
      '.tu-board{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;align-items:start;' +
      'flex:1;min-height:0;overflow:hidden}' +
      '.tu-col{border-radius:8px;border:1px solid var(--dsw-alias-border-l2);' +
      'background:var(--dsw-alias-bg-layer-2);padding:6px;min-height:0;display:flex;' +
      'flex-direction:column;overflow:hidden}' +
      '.tu-colHead{display:flex;align-items:center;gap:6px;padding:0 2px 5px;font-size:10.5px;' +
      'font-weight:600;color:var(--dsw-alias-label-secondary);flex:none}' +
      '.tu-tag{font-size:9.5px;line-height:14px;padding:0 5px;border-radius:4px;' +
      'background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);font-weight:400}' +
      '.tu-cardsCol{display:flex;flex-direction:column;gap:4px;overflow-y:auto;min-height:0}' +
      '.tu-mini{padding:6px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);' +
      'background:var(--dsw-alias-bg-layer-1)}' +
      '.tu-mini[data-done=true]{opacity:.6}' +
      '.tu-miniTitle2{font-size:11.5px;line-height:16px;word-break:break-word}' +
      '.tu-mini[data-done=true] .tu-miniTitle2{text-decoration:line-through}' +
      '.tu-miniMeta{margin-top:2px;color:var(--dsw-alias-label-secondary);font-size:9.5px}' +
      '.tu-miniActions{margin-top:4px;display:flex;gap:4px;flex-wrap:wrap}' +
      /* 杂项 */
      '.tu-empty{color:var(--dsw-alias-label-secondary);text-align:center;padding:8px 0;font-size:10.5px}' +
      '.tu-error{margin:0;color:var(--dsw-alias-state-error-primary);font-size:10.5px;flex:none}' +
      '.tu-btn{height:22px;padding:0 8px;border-radius:5px;font-size:10.5px;cursor:pointer;' +
      'white-space:nowrap;border:1px solid var(--dsw-alias-border-l2);' +
      'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:inherit}' +
      '.tu-btn:hover{background:var(--dsw-alias-bg-layer-3)}' +
      '.tu-btn[data-primary=true]{background:var(--dsw-alias-state-business-primary,#2563eb);' +
      'border-color:transparent;color:#fff}' +
      '.tu-btn:disabled{opacity:.5;cursor:default}' +
      '.tu-miniActions .tu-btn{height:19px;padding:0 6px;font-size:9.5px;border-radius:4px}' +
      '.tu-addRow{display:flex;gap:6px;flex:none;margin:0 0 4px}' +
      '.tu-input{flex:1;min-width:0;height:24px;padding:0 8px;border-radius:5px;font-size:11px;' +
      'border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);' +
      'color:var(--dsw-alias-label-primary);font-family:inherit}' +
      '.tu-foot{display:none}' +
      /* 会话内页签 */
      '.tu-tabRoot{box-sizing:border-box;height:100%;overflow:auto;padding:10px 12px 14px;display:flex;' +
      'flex-direction:column;gap:8px;color:var(--dsw-alias-label-primary);font-size:12px;line-height:16px}' +
      '.tu-kpis5{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;flex:none}' +
      '.tu-tabGrid{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:8px;flex:none;height:200px}';

    /* ───────────── 小工具 ───────────── */

    function fmtTokens(value) {
      const n = Number(value ?? 0)
      if (!Number.isFinite(n) || n <= 0) return '0'
      if (n >= 1e8) return `${(n / 1e8).toFixed(2)} 亿`
      if (n >= 1e4) return `${(n / 1e4).toFixed(1)} 万`
      return String(Math.round(n))
    }

    function fmtCompact(value) {
      const n = Number(value ?? 0)
      if (!Number.isFinite(n) || n <= 0) return '0'
      if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿`
      if (n >= 1e4) return `${(n / 1e4).toFixed(0)}万`
      return String(Math.round(n))
    }

    function fmtFull(value) {
      return Number(value ?? 0).toLocaleString()
    }

    function fmtTime(ms) {
      const n = Number(ms ?? 0)
      if (!Number.isFinite(n) || n <= 0) return '-'
      const d = new Date(n)
      const pad = (v) => String(v).padStart(2, '0')
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }

    function shortTime(ms) {
      const n = Number(ms ?? 0)
      if (!Number.isFinite(n) || n <= 0) return '-'
      const d = new Date(n)
      const pad = (v) => String(v).padStart(2, '0')
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }

    function fmtDuration(ms) {
      const n = Number(ms ?? 0)
      if (!Number.isFinite(n) || n <= 0) return '0'
      if (n >= 60000) return `${(n / 60000).toFixed(1)} 分`
      if (n >= 1000) return `${(n / 1000).toFixed(1)} 秒`
      return `${Math.round(n)} 毫秒`
    }

    function localDayKey(date) {
      const pad = (v) => String(v).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    }

    async function getJson(path, init) {
      const response = await fetch(path, { cache: 'no-store', ...init })
      const result = await response.json()
      if (!result?.ok) throw new Error(String(result?.reason ?? '请求失败'))
      return result
    }

    const svg = (props, ...children) => h('svg', props, ...children)

    function IconTask() {
      return svg(
        { viewBox: '0 0 16 16', width: 15, height: 15, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('rect', { x: 2.4, y: 2.4, width: 11.2, height: 11.2, rx: 2 }),
        h('path', { d: 'M5 8.2l2 2 4-4.2' }),
      )
    }

    function IconUsage() {
      return svg(
        { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M2.6 12.6V8.4' }),
        h('path', { d: 'M6.4 12.6V4.6' }),
        h('path', { d: 'M10.2 12.6V7' }),
        h('path', { d: 'M14 12.6V3' }),
      )
    }

    function IconChart() {
      return svg(
        { viewBox: '0 0 16 16', width: 11, height: 11, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M2.5 13.5h11' }),
        h('rect', { x: 3.4, y: 7.6, width: 2.4, height: 5 }),
        h('rect', { x: 6.9, y: 4.4, width: 2.4, height: 8.2 }),
        h('rect', { x: 10.4, y: 6.2, width: 2.4, height: 6.4 }),
      )
    }

    function IconPie() {
      return svg(
        { viewBox: '0 0 16 16', width: 11, height: 11, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('circle', { cx: 8, cy: 8, r: 5.6 }),
        h('path', { d: 'M8 8V2.4' }),
        h('path', { d: 'M8 8l4.8 3' }),
      )
    }

    function IconList() {
      return svg(
        { viewBox: '0 0 16 16', width: 11, height: 11, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M5.6 4.2h8M5.6 8h8M5.6 11.8h8' }),
        h('path', { d: 'M2.6 4.2h.01M2.6 8h.01M2.6 11.8h.01' }),
      )
    }

    function IconTool() {
      return svg(
        { viewBox: '0 0 16 16', width: 11, height: 11, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M10.6 2.6a2.8 2.8 0 0 0-3.4 3.7L3.2 10.3l2.5 2.5 4-4a2.8 2.8 0 0 0 3.7-3.4l-1.8 1.8-2.3-.6-.6-2.3z' }),
      )
    }

    function IconClock() {
      return svg(
        { viewBox: '0 0 16 16', width: 11, height: 11, 'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('circle', { cx: 8, cy: 8, r: 5.6 }),
        h('path', { d: 'M8 4.6V8l2.4 1.6' }),
      )
    }

    function CardTitle({ icon, text, hint }) {
      return h(
        'div',
        { className: 'tu-cardTitle' },
        icon !== undefined && icon !== null ? h('span', { className: 'tu-cardIcon' }, icon) : null,
        h('span', { className: 'tu-cardTitleText' }, text),
        hint !== undefined && hint !== null ? h('span', { className: 'tu-cardTitleHint' }, hint) : null,
      )
    }

    /* ────────────────────────── 任务面板 ────────────────────────── */

    const COLUMNS = [
      { id: 'doing', label: '进行中', empty: '没有正在做的' },
      { id: 'todo', label: '待办', empty: '待办是空的' },
      { id: 'done', label: '已完成', empty: '还没有完成的' },
    ]

    function TaskPage() {
      const [state, setState] = React.useState({ phase: 'loading', tasks: [], error: '', busy: false })
      const [draft, setDraft] = React.useState('')

      const load = React.useCallback(() => {
        getJson('/task-usage/tasks')
          .then((result) => setState((prev) => ({ ...prev, phase: 'ready', tasks: result.tasks ?? [], error: '' })))
          .catch((error) => setState((prev) => ({ ...prev, phase: 'error', error: String(error?.message ?? error) })))
      }, [])

      React.useEffect(() => {
        load()
      }, [load])

      const mutate = (path) => {
        setState((prev) => ({ ...prev, busy: true, error: '' }))
        getJson(path, { headers: { 'x-dsh-client': '1' } })
          .then(() => {
            setState((prev) => ({ ...prev, busy: false }))
            load()
          })
          .catch((error) => setState((prev) => ({ ...prev, busy: false, error: String(error?.message ?? error), phase: 'ready' })))
      }

      const add = () => {
        const title = draft.trim()
        if (title === '') return
        setDraft('')
        mutate(`/task-usage/tasks/add?title=${encodeURIComponent(title)}`)
      }

      const columns = COLUMNS.map((column) => ({ ...column, items: state.tasks.filter((task) => task.status === column.id) }))

      return h(
        'div',
        { className: 'tu-root' },
        h(
          'div',
          { className: 'tu-topbar' },
          h('h1', { className: 'tu-pageTitle' }, '任务面板'),
          h('button', { type: 'button', className: 'tu-btn', onClick: load, disabled: state.busy }, '刷新'),
        ),
        h(
          'div',
          { className: 'tu-addRow' },
          h('input', {
            className: 'tu-input',
            placeholder: '写一条任务，回车添加',
            value: draft,
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') add()
            },
          }),
          h('button', { type: 'button', className: 'tu-btn', 'data-primary': 'true', onClick: add, disabled: state.busy }, '添加'),
        ),
        state.error !== '' ? h('p', { className: 'tu-error' }, state.error) : null,
        h(
          'div',
          { className: 'tu-board' },
          columns.map((column) =>
            h(
              'div',
              { className: 'tu-col', key: column.id },
              h('div', { className: 'tu-colHead' }, column.label, h('span', { className: 'tu-tag' }, String(column.items.length))),
              column.items.length === 0
                ? h('div', { className: 'tu-empty' }, column.empty)
                : h(
                    'div',
                    { className: 'tu-cardsCol' },
                    column.items.map((task) =>
                      h(
                        'div',
                        { className: 'tu-mini', key: task.id, 'data-done': task.status === 'done' ? 'true' : 'false' },
                        h('div', { className: 'tu-miniTitle2' }, task.title),
                        h('div', { className: 'tu-miniMeta' }, shortTime(task.createdAt)),
                        h(
                          'div',
                          { className: 'tu-miniActions' },
                          task.status === 'todo'
                            ? h('button', { type: 'button', className: 'tu-btn', disabled: state.busy, onClick: () => mutate(`/task-usage/tasks/set?id=${encodeURIComponent(task.id)}&status=doing`) }, '开始')
                            : null,
                          task.status !== 'done'
                            ? h('button', { type: 'button', className: 'tu-btn', disabled: state.busy, onClick: () => mutate(`/task-usage/tasks/set?id=${encodeURIComponent(task.id)}&status=done`) }, '完成')
                            : h('button', { type: 'button', className: 'tu-btn', disabled: state.busy, onClick: () => mutate(`/task-usage/tasks/set?id=${encodeURIComponent(task.id)}&status=todo`) }, '重开'),
                          h('button', { type: 'button', className: 'tu-btn', disabled: state.busy, onClick: () => mutate(`/task-usage/tasks/delete?id=${encodeURIComponent(task.id)}`) }, '删除'),
                        ),
                      ),
                    ),
                  ),
            ),
          ),
        ),
      )
    }

    /* ────────────────────────── 环图 ────────────────────────── */

    function Donut({ parts, size = 74, stroke = 10, centerValue, centerLabel }) {
      const radius = (size - stroke) / 2
      const circumference = 2 * Math.PI * radius
      const total = parts.reduce((acc, part) => acc + Number(part.value ?? 0), 0)
      let offset = 0
      return h(
        'div',
        { className: 'tu-donut', style: { width: size, height: size } },
        svg(
          { width: size, height: size, viewBox: `0 0 ${size} ${size}`, 'aria-hidden': true },
          h('circle', { cx: size / 2, cy: size / 2, r: radius, fill: 'none', stroke: 'var(--dsw-alias-bg-layer-3)', strokeWidth: stroke }),
          total > 0
            ? parts.map((part) => {
                const value = Number(part.value ?? 0)
                if (value <= 0) return null
                const length = (value / total) * circumference
                const rotation = (offset / circumference) * 360 - 90
                offset += length
                return h('circle', {
                  key: part.key,
                  cx: size / 2,
                  cy: size / 2,
                  r: radius,
                  fill: 'none',
                  stroke: part.color,
                  strokeWidth: stroke,
                  strokeDasharray: `${Math.max(0, length - 1)} ${circumference}`,
                  transform: `rotate(${rotation} ${size / 2} ${size / 2})`,
                })
              })
            : null,
        ),
        h('div', { className: 'tu-donutCenter' }, h('span', { className: 'tu-donutValue' }, centerValue), h('span', { className: 'tu-donutLabel' }, centerLabel)),
      )
    }

    /* ────────────────────────── 通用堆叠柱状图 ────────────────────────── */

    function BarChart({ points, showLabels = true }) {
      const [hover, setHover] = React.useState(null)
      const W = 420
      const H = 120
      const pad = { top: 4, right: 3, bottom: 13, left: 26 }
      const plotW = W - pad.left - pad.right
      const plotH = H - pad.top - pad.bottom
      const peak = Math.max(1, ...points.map((point) => point.total))
      const step = points.length > 0 ? plotW / points.length : plotW
      const barW = Math.max(1.5, Math.min(16, step * 0.62))
      const ticks = 2
      const every = Math.max(1, Math.ceil(points.length / 6))
      const activeIndex = hover === null ? -1 : points.findIndex((point) => point.label === hover)
      const active = activeIndex >= 0 ? points[activeIndex] : null
      const tipLeft = activeIndex >= 0 ? ((pad.left + (activeIndex + 0.5) * step) / W) * 100 : 0

      return h(
        'div',
        { className: 'tu-chartWrap' },
        svg(
          { className: 'tu-chart', viewBox: `0 0 ${W} ${H}`, role: 'img' },
          Array.from({ length: ticks + 1 }, (_, index) => {
            const y = pad.top + plotH - (index / ticks) * plotH
            return h('line', { key: `g-${index}`, className: 'tu-gridLine', x1: pad.left, y1: y, x2: W - pad.right, y2: y })
          }),
          showLabels
            ? Array.from({ length: ticks + 1 }, (_, index) => {
                const y = pad.top + plotH - (index / ticks) * plotH
                return h('text', { key: `t-${index}`, className: 'tu-axisText', x: pad.left - 4, y: y + 3, textAnchor: 'end' }, fmtCompact((peak / ticks) * index))
              })
            : null,
          points.map((point, index) => {
            const x = pad.left + index * step + (step - barW) / 2
            let cursor = pad.top + plotH
            const dim = activeIndex >= 0 && activeIndex !== index
            const rects = point.parts.map((part) => {
              const height = (Number(part.value ?? 0) / peak) * plotH
              cursor -= height
              return height > 0
                ? h('rect', {
                    key: part.key,
                    className: 'tu-bar',
                    'data-dim': dim ? 'true' : 'false',
                    x,
                    y: cursor,
                    width: barW,
                    height: Math.max(0.5, height),
                    fill: part.color,
                    rx: 0.6,
                  })
                : null
            })
            return h(
              'g',
              { key: point.label, onMouseEnter: () => setHover(point.label), onMouseLeave: () => setHover(null) },
              rects,
              h('rect', { className: 'tu-barHit', x: pad.left + index * step, y: pad.top, width: step, height: plotH }),
              showLabels && (index % every === 0 || index === points.length - 1)
                ? h('text', { className: 'tu-axisText', x: pad.left + index * step + step / 2, y: H - 4, textAnchor: 'middle' }, point.label)
                : null,
            )
          }),
        ),
        active !== null
          ? h(
              'div',
              { className: 'tu-tip', style: { left: `min(max(${tipLeft}%, 4px), calc(100% - 118px))`, top: 0 } },
              h('div', { className: 'tu-tipHead' }, active.label),
              h('div', { className: 'tu-tipRow' }, h('span', { className: 'tu-tipName' }, '合计'), h('span', { className: 'tu-tipValue' }, fmtFull(active.total))),
              (active.tip ?? []).map((item) =>
                h(
                  'div',
                  { className: 'tu-tipRow', key: item.name },
                  h('span', { className: 'tu-tipName' }, item.color !== undefined ? h('span', { className: 'tu-dot', style: { background: item.color } }) : null, item.name),
                  h('span', { className: 'tu-tipValue' }, item.value),
                ),
              ),
            )
          : null,
      )
    }

    /* ────────────────────────── 会话弹窗 ────────────────────────── */

    function SessionModal({ session, onClose }) {
      React.useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') onClose()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onClose])

      const parts = [
        { key: 'input', label: '未缓存输入', color: SERIES[0].color, value: Number(session.uncachedInputTokens ?? 0) },
        { key: 'output', label: '输出', color: SERIES[1].color, value: Number(session.outputTokens ?? 0) },
        { key: 'cacheRead', label: '缓存读', color: SERIES[2].color, value: Number(session.cacheReadTokens ?? 0) },
      ]
      const total = Number(session.total ?? 0)

      return h(
        'div',
        { className: 'tu-modalMask', onClick: onClose, role: 'presentation' },
        h(
          'div',
          { className: 'tu-modal', onClick: (event) => event.stopPropagation(), role: 'dialog', 'aria-modal': 'true' },
          h(
            'div',
            { className: 'tu-modalHead' },
            h('div', { style: { minWidth: 0 } }, h('h2', { className: 'tu-modalTitle' }, session.title), h('p', { className: 'tu-modalSub' }, session.cwd || session.id)),
            h('button', { type: 'button', className: 'tu-modalClose', onClick: onClose, 'aria-label': '关闭' }, '×'),
          ),
          h(
            'div',
            { className: 'tu-donutRow' },
            h(Donut, { parts, size: 88, stroke: 12, centerValue: fmtTokens(total), centerLabel: '合计 tokens' }),
            h(
              'div',
              { className: 'tu-legendGrid', style: { fontSize: '11.5px' } },
              parts.map((part) =>
                h(
                  'div',
                  { className: 'tu-legendRow', key: part.key },
                  h('span', { className: 'tu-dot', style: { background: part.color } }),
                  h('span', { className: 'tu-legendName' }, part.label),
                  h('span', { className: 'tu-legendPct', style: { width: 'auto' } }, fmtFull(part.value)),
                  h('span', { className: 'tu-legendPct' }, total > 0 ? `${((part.value / total) * 100).toFixed(1)}%` : '0%'),
                ),
              ),
            ),
          ),
          h(
            'div',
            { className: 'tu-kv' },
            h('span', { className: 'tu-kvKey' }, '模型'),
            h('span', { className: 'tu-kvVal' }, session.model ?? '-'),
            h('span', { className: 'tu-kvKey' }, '轮次'),
            h('span', { className: 'tu-kvVal' }, String(session.turns ?? 0)),
            h('span', { className: 'tu-kvKey' }, '创建时间'),
            h('span', { className: 'tu-kvVal' }, fmtTime(session.createdAt)),
            h('span', { className: 'tu-kvKey' }, '占全部'),
            h('span', { className: 'tu-kvVal' }, `${(Number(session.share ?? 0) * 100).toFixed(2)}%`),
            h('span', { className: 'tu-kvKey' }, '会话 ID'),
            h('span', { className: 'tu-kvVal' }, session.id),
          ),
        ),
      )
    }

    /* ────────────────────────── Token 统计页 ────────────────────────── */

    const RANGES = [
      { id: '1d', label: '今天', days: 1 },
      { id: '7d', label: '7 天', days: 7 },
      { id: '30d', label: '30 天', days: 30 },
      { id: 'all', label: '全部', days: 0 },
    ]

    function buildSeries(daily, days) {
      const map = new Map(daily.map((item) => [item.date, item]))
      if (days === 0) return [...daily].sort((a, b) => (a.date < b.date ? -1 : 1))
      const out = []
      const today = new Date()
      for (let i = days - 1; i >= 0; i -= 1) {
        const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)
        const key = localDayKey(date)
        out.push(map.get(key) ?? { date: key, input: 0, output: 0, cacheRead: 0, total: 0, requests: 0 })
      }
      return out
    }

    function UsagePage() {
      const [state, setState] = React.useState({ phase: 'loading', data: null, error: '' })
      const [range, setRange] = React.useState('7d')
      const [filter, setFilter] = React.useState('')
      const [activeSession, setActiveSession] = React.useState(null)

      const load = React.useCallback(() => {
        setState((prev) => ({ ...prev, phase: 'loading' }))
        getJson('/task-usage/usage')
          .then((data) => setState({ phase: 'ready', data, error: '' }))
          .catch((error) => setState({ phase: 'error', data: null, error: String(error?.message ?? error) }))
      }, [])

      React.useEffect(() => {
        load()
      }, [load])

      const data = state.data
      const daily = data?.daily ?? []
      const rangeDef = RANGES.find((item) => item.id === range) ?? RANGES[1]
      const series = React.useMemo(() => buildSeries(daily, rangeDef.days), [daily, rangeDef.days])

      const scope = React.useMemo(
        () =>
          series.reduce(
            (acc, item) => {
              acc.input += Number(item.input ?? 0)
              acc.output += Number(item.output ?? 0)
              acc.cacheRead += Number(item.cacheRead ?? 0)
              acc.total += Number(item.total ?? 0)
              acc.requests += Number(item.requests ?? 0)
              return acc
            },
            { input: 0, output: 0, cacheRead: 0, total: 0, requests: 0 },
          ),
        [series],
      )

      const rows = data?.rows ?? []
      const keyword = filter.trim().toLowerCase()
      const visibleSessions = React.useMemo(() => {
        if (keyword === '') return rows
        return rows.filter(
          (row) =>
            String(row.title ?? '').toLowerCase().includes(keyword) ||
            String(row.model ?? '').toLowerCase().includes(keyword) ||
            String(row.cwd ?? '').toLowerCase().includes(keyword),
        )
      }, [rows, keyword])

      const cacheRate = scope.input + scope.cacheRead > 0 ? (scope.cacheRead / (scope.input + scope.cacheRead)) * 100 : 0
      const tools = data?.tools ?? []
      const toolTotal = tools.reduce((acc, item) => acc + item.count, 0)
      const toolFailed = tools.reduce((acc, item) => acc + item.failed, 0)
      const toolMs = tools.reduce((acc, item) => acc + item.ms, 0)
      const maxToolCount = Math.max(1, ...tools.map((item) => item.count))
      const hours = data?.hours ?? new Array(24).fill(0)
      const peakHour = hours.reduce((best, value, index) => (value > hours[best] ? index : best), 0)
      const models = (data?.models ?? []).slice(0, 8)
      const maxModel = Math.max(1, ...models.map((item) => item.tokens))
      const modelTotal = (data?.models ?? []).reduce((acc, item) => acc + item.tokens, 0)

      /* 每日柱状图 */
      const dailyPoints = series.map((item) => ({
        label: item.date.slice(5),
        total: item.total,
        parts: SERIES.map((serie) => ({ key: serie.key, color: serie.color, value: Number(item[serie.key] ?? 0) })),
        tip: [
          ...SERIES.map((serie) => ({ name: serie.label, value: fmtFull(item[serie.key]), color: serie.color })),
          { name: '请求数', value: String(item.requests ?? 0) },
        ],
      }))

      /* 模型占比环图：前 5 个 + 其它 */
      const topModels = models.slice(0, 5)
      const restTokens = modelTotal - topModels.reduce((acc, item) => acc + item.tokens, 0)
      const modelParts = [
        ...topModels.map((item, index) => ({ key: item.model, label: item.model, color: MODEL_COLORS[index % MODEL_COLORS.length], value: item.tokens })),
        ...(restTokens > 0 ? [{ key: '其他', label: '其他', color: '#94a3b8', value: restTokens }] : []),
      ]

      /* 24 小时分布 */
      const hourPoints = hours.map((value, index) => ({
        label: String(index),
        total: value,
        parts: [{ key: `h-${index}`, color: index === peakHour ? '#f59e0b' : '#60a5fa', value }],
        tip: [{ name: '用量', value: fmtFull(value), color: index === peakHour ? '#f59e0b' : '#60a5fa' }],
      }))

      const kpis = [
        { label: '总用量', value: fmtTokens(scope.total), sub: `${fmtFull(scope.total)} tokens` },
        { label: '请求数', value: String(scope.requests), sub: `${rangeDef.label} · ${data?.sessions ?? 0} 会话` },
        { label: '未缓存输入', value: fmtTokens(scope.input), sub: `输出 ${fmtTokens(scope.output)}` },
        { label: '缓存命中', value: `${cacheRate.toFixed(1)}%`, sub: `${fmtTokens(scope.cacheRead)} tokens` },
        { label: '工具调用', value: String(toolTotal), sub: `${tools.length} 种 · 失败 ${toolFailed}` },
        { label: '平均耗时', value: fmtDuration(toolTotal > 0 ? toolMs / toolTotal : 0), sub: `高峰 ${peakHour}:00` },
      ]

      const composition = SERIES.map((serie) => ({ key: serie.key, label: serie.label, color: serie.color, value: scope[serie.key] }))

      return h(
        'div',
        { className: 'tu-root' },
        h(
          'div',
          { className: 'tu-topbar' },
          h('h1', { className: 'tu-pageTitle' }, 'Token 统计'),
          h(
            'div',
            { className: 'tu-seg' },
            RANGES.map((item) =>
              h(
                'button',
                { key: item.id, type: 'button', className: 'tu-segBtn', 'data-on': range === item.id ? 'true' : 'false', onClick: () => setRange(item.id) },
                item.label,
              ),
            ),
          ),
          h('button', { type: 'button', className: 'tu-btn', style: { marginLeft: 'auto' }, onClick: load }, state.phase === 'loading' ? '…' : '刷新'),
        ),
        state.error !== '' ? h('p', { className: 'tu-error' }, state.error) : null,
        data === null
          ? h('p', { className: 'tu-empty' }, state.phase === 'loading' ? '首次汇总需要解压会话日志，稍等几秒…' : '没有数据')
          : h(
              React.Fragment,
              null,
              h(
                'div',
                { className: 'tu-kpis' },
                kpis.map((kpi) =>
                  h(
                    'div',
                    { className: 'tu-kpi', key: kpi.label },
                    h('div', { className: 'tu-kpiLabel' }, kpi.label),
                    h('div', { className: 'tu-kpiValue' }, kpi.value),
                    h('div', { className: 'tu-kpiSub' }, kpi.sub),
                  ),
                ),
              ),
              h(
                'div',
                { className: 'tu-rowA' },
                h(
                  'div',
                  { className: 'tu-card' },
                  h(CardTitle, { icon: h(IconChart, null), text: '每日用量', hint: `${rangeDef.label} · 合计 ${fmtTokens(scope.total)}` }),
                  h(BarChart, { points: dailyPoints }),
                  h(
                    'div',
                    { className: 'tu-legend' },
                    SERIES.map((serie) => h('span', { className: 'tu-legendItem', key: serie.key }, h('span', { className: 'tu-dot', style: { background: serie.color } }), serie.label)),
                  ),
                ),
                h(
                  'div',
                  { className: 'tu-card' },
                  h(CardTitle, { icon: h(IconPie, null), text: 'Token 构成' }),
                  h(
                    'div',
                    { className: 'tu-donutRow' },
                    h(Donut, { parts: composition, centerValue: fmtTokens(scope.total), centerLabel: '区间用量' }),
                    h(
                      'div',
                      { className: 'tu-legendGrid' },
                      composition.map((part) =>
                        h(
                          'div',
                          { className: 'tu-legendRow', key: part.key },
                          h('span', { className: 'tu-dot', style: { background: part.color } }),
                          h('span', { className: 'tu-legendName' }, part.label),
                          h('span', { className: 'tu-legendPct' }, scope.total > 0 ? `${((part.value / scope.total) * 100).toFixed(0)}%` : '0%'),
                        ),
                      ),
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: 'tu-card' },
                  h(CardTitle, { icon: h(IconPie, null), text: '模型占比' }),
                  h(
                    'div',
                    { className: 'tu-donutRow' },
                    h(Donut, {
                      parts: modelParts,
                      centerValue: String(data?.models?.length ?? 0),
                      centerLabel: '个模型',
                    }),
                    h(
                      'div',
                      { className: 'tu-legendGrid' },
                      modelParts.map((part) =>
                        h(
                          'div',
                          { className: 'tu-legendRow', key: part.key },
                          h('span', { className: 'tu-dot', style: { background: part.color } }),
                          h('span', { className: 'tu-legendName', title: part.label }, part.label),
                          h('span', { className: 'tu-legendPct' }, modelTotal > 0 ? `${((part.value / modelTotal) * 100).toFixed(0)}%` : '0%'),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
              h(
                'div',
                { className: 'tu-rowB' },
                h(
                  'div',
                  { className: 'tu-card' },
                  h(CardTitle, { icon: h(IconTool, null), text: '工具调用', hint: `${toolTotal} 次 · 失败 ${toolFailed}` }),
                  h(
                    'div',
                    { className: 'tu-toolHead' },
                    h('span', null, '工具'),
                    h('span', null, '占比'),
                    h('span', { className: 'tu-num' }, '次数'),
                    h('span', { className: 'tu-num' }, '平均'),
                    h('span', { className: 'tu-num' }, '失败'),
                  ),
                  h(
                    'div',
                    { className: 'tu-toolList' },
                    tools.length === 0
                      ? h('div', { className: 'tu-empty' }, '没有工具调用记录')
                      : tools.map((item) =>
                          h(
                            'div',
                            { className: 'tu-toolRow', key: item.name },
                            h('span', { className: 'tu-toolName', title: item.name }, item.name),
                            h('span', { className: 'tu-barTrack' }, h('span', { className: 'tu-barFill', style: { width: `${Math.max(1.5, (item.count / maxToolCount) * 100)}%`, background: '#3b82f6' } })),
                            h('span', { className: 'tu-num' }, String(item.count)),
                            h('span', { className: 'tu-num' }, fmtDuration(item.avgMs)),
                            h('span', { className: `tu-num${item.failed > 0 ? ' tu-fail' : ''}` }, String(item.failed)),
                          ),
                        ),
                  ),
                ),
                h(
                  'div',
                  { className: 'tu-card' },
                  h(CardTitle, { icon: h(IconClock, null), text: '24 小时分布', hint: `高峰 ${peakHour}:00` }),
                  h(BarChart, { points: hourPoints }),
                  h(
                    'div',
                    { className: 'tu-legend' },
                    h('span', { className: 'tu-legendItem' }, h('span', { className: 'tu-dot', style: { background: '#f59e0b' } }), '高峰'),
                    h('span', { className: 'tu-legendItem' }, h('span', { className: 'tu-dot', style: { background: '#60a5fa' } }), '其它'),
                  ),
                ),
              ),
              h(
                'div',
                { className: 'tu-rowC' },
                h(
                  'div',
                  { className: 'tu-card' },
                  h(CardTitle, { icon: h(IconList, null), text: '会话', hint: `${visibleSessions.length} 个 · 点击看明细` }),
                  h(
                    'div',
                    { style: { display: 'flex', gap: '8px', alignItems: 'center', flex: 'none', marginBottom: '3px' } },
                    h('input', {
                      className: 'tu-searchInput',
                      style: { marginBottom: 0 },
                      placeholder: '筛选会话名 / 模型 / 路径',
                      value: filter,
                      onChange: (event) => setFilter(event.target.value),
                    }),
                    h('span', { className: 'tu-cardTitleHint', style: { flex: 'none', width: 'auto' } }, visibleSessions.length > 0 && models.length > 0 ? `最多 ${fmtTokens(visibleSessions[0].total)} tokens` : ''),
                  ),
                  h(
                    'div',
                    { className: 'tu-sessionList' },
                    visibleSessions.length === 0
                      ? h('div', { className: 'tu-empty' }, '没有匹配的会话')
                      : visibleSessions.map((row) =>
                          h(
                            'div',
                            { className: 'tu-sessionRow', key: row.id, onClick: () => setActiveSession(row), role: 'button' },
                            h('span', { className: 'tu-sessionTitle', title: row.title }, row.title),
                            h('span', { className: 'tu-sessionMeta' }, `${shortTime(row.createdAt)} · ${row.model ?? '未知'} · ${row.turns ?? 0} 轮`),
                            h('span', { className: 'tu-sessionValue' }, fmtTokens(row.total)),
                            h('span', { className: 'tu-sessionPct' }, `${(Number(row.share ?? 0) * 100).toFixed(1)}%`),
                          ),
                        ),
                  ),
                ),
              ),
            ),
        activeSession !== null ? h(SessionModal, { session: activeSession, onClose: () => setActiveSession(null) }) : null,
      )
    }

    /* ────────────────────────── 会话内 Token 页签 ────────────────────────── */

    /**
     * 挂在对话页签条上的「Token」页签：只统计当前这个会话。
     * 会话 id 由宿主通过 props 注入（sessionId）。
     */
    function SessionUsageTab(props) {
      const sessionId = props?.sessionId ?? props?.session?.id ?? props?.id ?? ''
      const [state, setState] = React.useState({ phase: 'loading', data: null, error: '' })

      React.useEffect(() => {
        if (sessionId === '') {
          setState({ phase: 'ready', data: null, error: '' })
          return undefined
        }
        let alive = true
        setState((prev) => ({ ...prev, phase: 'loading' }))
        getJson(`/task-usage/session?id=${encodeURIComponent(sessionId)}`)
          .then((data) => {
            if (alive) setState({ phase: 'ready', data, error: '' })
          })
          .catch((error) => {
            if (alive) setState({ phase: 'error', data: null, error: String(error?.message ?? error) })
          })
        return () => {
          alive = false
        }
      }, [sessionId])

      const data = state.data
      const daily = data?.daily ?? []
      const totals = data?.totals ?? { input: 0, output: 0, cacheRead: 0, total: 0, requests: 0 }
      const cacheRate = totals.input + totals.cacheRead > 0 ? (totals.cacheRead / (totals.input + totals.cacheRead)) * 100 : 0
      const composition = SERIES.map((serie) => ({
        key: serie.key,
        label: serie.label,
        color: serie.color,
        value: serie.key === 'input' ? totals.input : serie.key === 'output' ? totals.output : totals.cacheRead,
      }))
      const tools = (data?.tools ?? []).slice(0, 8)
      const maxTool = Math.max(1, ...tools.map((item) => item.count))
      const points = daily.map((item) => ({
        label: item.date.slice(5),
        total: item.total,
        parts: SERIES.map((serie) => ({ key: serie.key, color: serie.color, value: Number(item[serie.key] ?? 0) })),
        tip: [
          ...SERIES.map((serie) => ({ name: serie.label, value: fmtFull(item[serie.key]), color: serie.color })),
          { name: '请求数', value: String(item.requests ?? 0) },
        ],
      }))

      const kpis = [
        { label: '本会话合计', value: fmtTokens(totals.total), sub: `${fmtFull(totals.total)} tokens` },
        { label: '请求数', value: String(totals.requests), sub: `${data?.turns ?? 0} 轮对话` },
        { label: '未缓存输入', value: fmtTokens(totals.input), sub: `输出 ${fmtTokens(totals.output)}` },
        { label: '缓存读', value: fmtTokens(totals.cacheRead), sub: `缓存率 ${cacheRate.toFixed(1)}%` },
        { label: '工具调用', value: String((data?.tools ?? []).reduce((acc, item) => acc + item.count, 0)), sub: `${(data?.tools ?? []).length} 种` },
      ]

      if (state.phase === 'loading' && data === null) {
        return h('div', { className: 'tu-tabRoot' }, h('p', { className: 'tu-empty' }, '统计中…'))
      }
      if (state.error !== '') {
        return h('div', { className: 'tu-tabRoot' }, h('p', { className: 'tu-error' }, state.error))
      }
      if (data === null) {
        return h('div', { className: 'tu-tabRoot' }, h('p', { className: 'tu-empty' }, '这个会话还没有可统计的用量'))
      }

      return h(
        'div',
        { className: 'tu-tabRoot' },
        h(
          'div',
          { className: 'tu-topbar' },
          h('h2', { className: 'tu-pageTitle' }, '本会话 Token'),
          h('span', { className: 'tu-cardTitleHint', style: { flex: 1 } }, data.title ?? data.id),
        ),
        h(
          'div',
          { className: 'tu-kpis5' },
          kpis.map((kpi) =>
            h(
              'div',
              { className: 'tu-kpi', key: kpi.label },
              h('div', { className: 'tu-kpiLabel' }, kpi.label),
              h('div', { className: 'tu-kpiValue' }, kpi.value),
              h('div', { className: 'tu-kpiSub' }, kpi.sub),
            ),
          ),
        ),
        h(
          'div',
          { className: 'tu-tabGrid' },
          h(
            'div',
            { className: 'tu-card' },
            h(CardTitle, { icon: h(IconChart, null), text: '本会话每日用量', hint: data.found ? `${daily.length} 天` : '无日志' }),
            points.length === 0
              ? h('div', { className: 'tu-empty' }, '没有日志明细')
              : h(BarChart, { points }),
            h(
              'div',
              { className: 'tu-legend' },
              SERIES.map((serie) => h('span', { className: 'tu-legendItem', key: serie.key }, h('span', { className: 'tu-dot', style: { background: serie.color } }), serie.label)),
            ),
          ),
          h(
            'div',
            { className: 'tu-card' },
            h(CardTitle, { icon: h(IconPie, null), text: '构成' }),
            h(
              'div',
              { className: 'tu-donutRow' },
              h(Donut, { parts: composition, centerValue: fmtTokens(totals.total), centerLabel: '合计' }),
              h(
                'div',
                { className: 'tu-legendGrid' },
                composition.map((part) =>
                  h(
                    'div',
                    { className: 'tu-legendRow', key: part.key },
                    h('span', { className: 'tu-dot', style: { background: part.color } }),
                    h('span', { className: 'tu-legendName' }, part.label),
                    h('span', { className: 'tu-legendPct' }, totals.total > 0 ? `${((part.value / totals.total) * 100).toFixed(0)}%` : '0%'),
                  ),
                ),
              ),
            ),
          ),
        ),
        tools.length > 0
          ? h(
              'div',
              { className: 'tu-card', style: { flex: 'none' } },
              h(CardTitle, { icon: h(IconTool, null), text: '本会话工具调用' }),
              h(
                'div',
                { style: { maxHeight: '150px', overflowY: 'auto' } },
                tools.map((item) =>
                  h(
                    'div',
                    { className: 'tu-barRow', key: item.name },
                    h('span', { className: 'tu-barName', title: item.name }, item.name),
                    h('span', { className: 'tu-barTrack' }, h('span', { className: 'tu-barFill', style: { width: `${Math.max(1.5, (item.count / maxTool) * 100)}%`, background: '#3b82f6' } })),
                    h('span', { className: 'tu-shareText' }, fmtDuration(item.avgMs)),
                    h('span', { className: 'tu-barValue' }, `${item.count} 次`),
                  ),
                ),
              ),
            )
          : null,
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.taskUsage = ''
          tag.textContent = STYLE_TEXT
          document.head.appendChild(tag)
          return () => {
            tag.remove()
          }
        }, 'task-usage: styles')

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({ name: 'sidebar.panellist', id: TASK_PANEL_ID, order: 40, label: () => '任务面板' }, IconTask),
        )
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({ name: 'sidebar.panellist', id: USAGE_PANEL_ID, order: 41, label: () => 'Token 统计' }, IconUsage),
        )
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: TASK_PANEL_ID }, TaskPage))
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: USAGE_PANEL_ID }, UsagePage))

        /* 对话页签条上的「Token」页签：查看当前这个会话的用量。 */
        ctx.slots.inject('conversation.view', () =>
          ctx.slots.register(
            { name: 'conversation.view', id: 'session-token', order: 21, label: () => 'Token' },
            SessionUsageTab,
          ),
        )
      },
    }
  },
})
