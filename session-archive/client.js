/**
 * 棋盘 —— Client 半。
 *
 * 三个入口：
 *   1. 会话标题右侧的棋盘图标（conversation.session.header.actions）—— 主入口。
 *   2. 侧边栏的「棋盘」面板入口。
 *   3. 面板里的存档列表：看正文、接档新建会话、删掉不要的。
 *
 * 真正的活都在 Host 半（/session-archive/*），这里只管展示和点按。
 */

window.__ModuleLoader__.load({
  id: '@local/session-archive',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'session-archive'

    const ROUTE_LIST = '/session-archive/list'
    const ROUTE_SAVE = '/session-archive/save'
    const ROUTE_DELETE = '/session-archive/delete'
    const ROUTE_RESUME = '/session-archive/resume'
    const ROUTE_SEEN = '/session-archive/seen'
    const ROUTE_UPDATE = '/session-archive/update'
    const ROUTE_JOB = '/session-archive/job'
    const ROUTE_TARGETS = '/session-archive/targets'

    const CSS = [
      '.sa-page{position:relative;box-sizing:border-box;height:100%;overflow:hidden;display:flex;flex-direction:column;' +
        'background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);' +
        'font-size:13px;line-height:20px;-webkit-font-smoothing:antialiased}',
      '.sa-shell{box-sizing:border-box;width:100%;max-width:820px;margin:0 auto;padding:0 26px;' +
        'display:flex;flex-direction:column;flex:1;min-height:0}',

      '.sa-head{flex:none;padding:24px 0 10px;display:flex;align-items:baseline;gap:10px}',
      '.sa-title{margin:0;font-size:20px;line-height:28px;font-weight:600;letter-spacing:-.01em}',
      '.sa-count{font-size:12px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}',
      '.sa-headRight{margin-left:auto;display:flex;align-items:center;gap:6px}',

      '.sa-btn{appearance:none;border:1px solid var(--dsw-alias-border-subtle,rgba(128,128,128,.22));' +
        'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);' +
        'border-radius:7px;padding:4px 10px;font-size:12px;line-height:18px;cursor:pointer;' +
        'transition:background .15s ease,border-color .15s ease;white-space:nowrap}',
      '.sa-btn:hover{background:var(--dsw-alias-bg-layer-3)}',
      '.sa-btn:disabled{opacity:.5;cursor:default}',
      '.sa-btn.primary{background:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary,#2563eb));' +
        'border-color:transparent;color:#fff}',
      '.sa-btn.primary:hover{filter:brightness(1.06)}',
      '.sa-btn.danger:hover{border-color:var(--dsw-alias-state-error-primary,#ef4444);' +
        'color:var(--dsw-alias-state-error-primary,#ef4444)}',

      '.sa-list{flex:1;min-height:0;overflow-y:auto;padding-bottom:24px}',
      '.sa-empty{padding:48px 0;text-align:center;color:var(--dsw-alias-label-secondary);font-size:13px}',
      '.sa-emptyHint{margin-top:6px;font-size:12px;opacity:.75}',

      '.sa-item{border-bottom:1px solid var(--dsw-alias-border-subtle,rgba(128,128,128,.16));padding:14px 0}',
      '.sa-item:last-child{border-bottom:none}',
      '.sa-itemTop{display:flex;align-items:baseline;gap:8px;min-width:0}',
      '.sa-itemTitle{font-weight:600;font-size:13.5px;overflow:hidden;text-overflow:ellipsis;' +
        'white-space:nowrap;min-width:0}',
      '.sa-itemTime{margin-left:auto;flex:none;font-size:11.5px;' +
        'color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}',
      '.sa-meta{margin-top:4px;font-size:11.5px;color:var(--dsw-alias-label-secondary);' +
        'display:flex;flex-wrap:wrap;gap:10px}',
      '.sa-meta code{font-size:11px;background:var(--dsw-alias-bg-layer-2);border-radius:4px;padding:0 4px}',
      '.sa-actions{margin-top:8px;display:flex;align-items:center;gap:6px}',
      '.sa-brief{margin-top:10px;padding:10px 12px;border-radius:8px;' +
        'background:var(--dsw-alias-bg-layer-2);max-height:340px;overflow:auto;' +
        'font-size:12px;line-height:19px;white-space:pre-wrap;word-break:break-word;' +
        'font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace)}',

      '.sa-toast{position:absolute;left:50%;bottom:18px;transform:translateX(-50%);' +
        'max-width:calc(100% - 52px);display:flex;align-items:center;gap:10px;' +
        'padding:8px 14px;border-radius:9px;font-size:12.5px;' +
        'background:var(--dsw-alias-bg-layer-4,rgba(32,32,36,.94));color:var(--dsw-alias-label-primary);' +
        'box-shadow:0 8px 26px rgba(0,0,0,.22)}',
      '.sa-toastBtn{appearance:none;border:none;background:none;padding:0;cursor:pointer;' +
        'color:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary,#2563eb));' +
        'font-size:12.5px;font-weight:600}',

      /* 会话标题右侧那颗存档按钮：只有一颗围棋图标，不带文字 */
      '.sa-titleBtn{display:inline-flex;align-items:center;justify-content:center;' +
        'width:24px;height:24px;padding:0;margin-left:2px;border-radius:6px;' +
        'border:1px solid transparent;background:transparent;' +
        'color:var(--dsw-alias-label-secondary,currentColor);' +
        'line-height:1;cursor:pointer;flex:none;' +
        'transition:background .12s ease,color .12s ease,border-color .12s ease}',
      '.sa-titleBtn:hover{background:var(--dsw-alias-bg-layer-3,rgba(128,128,128,.2));' +
        'color:var(--dsw-alias-label-primary);' +
        'border-color:var(--dsw-alias-border-subtle,rgba(128,128,128,.22))}',
      '.sa-titleBtn:disabled{opacity:.4;cursor:default}',
      '.sa-titleBtn.saved{color:var(--dsw-alias-state-success-primary,#16a34a)}',
      '.sa-titleBtn.busy svg{animation:sa-spin 1.1s linear infinite}',
      '@keyframes sa-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}',
      '.sa-badge{font-size:11px;line-height:16px;padding:0 5px;border-radius:4px;' +
        'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}',
      '.sa-edit{margin-top:10px;display:flex;flex-direction:column;gap:8px}',
      '.sa-editArea{width:100%;box-sizing:border-box;min-height:320px;resize:vertical;' +
        'padding:10px 12px;border-radius:8px;' +
        'border:1px solid var(--dsw-alias-border-subtle,rgba(128,128,128,.22));' +
        'background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);' +
        'font-size:12px;line-height:19px;' +
        'font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace)}',
      '.sa-editRow{display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
      '.sa-pick .sa-editRow{margin-top:2px}',
      '.sa-btn{flex:none}',
      '.sa-pick{margin-top:10px;display:flex;flex-direction:column;gap:8px;' +
        'padding:10px 12px;border-radius:8px;background:var(--dsw-alias-bg-layer-2)}',
      '.sa-pickRow{display:flex;align-items:center;gap:8px;font-size:12px}',
      '.sa-pickRow > span{flex:none;min-width:52px;color:var(--dsw-alias-label-secondary)}',
      '.sa-select{flex:1;min-width:0;padding:3px 6px;border-radius:6px;font-size:12px;' +
        'border:1px solid var(--dsw-alias-border-subtle,rgba(128,128,128,.22));' +
        'background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}',
    ].join('')

    /** 由 apply 里的 ctx.inject 填上；接档成功后用它把界面切到新会话。 */
    let uiWorkspace

    /** 不依赖任何 Host 服务的轻提示：点完按钮/菜单立刻看得见结果。 */
    function showFlash(message) {
      try {
        const el = document.createElement('div')
        el.textContent = message
        el.style.cssText = [
          'position:fixed',
          'right:18px',
          'bottom:18px',
          'z-index:99999',
          'padding:9px 14px',
          'border-radius:9px',
          'font-size:12.5px',
          'line-height:18px',
          'background:rgba(32,32,36,.94)',
          'color:#fff',
          'box-shadow:0 8px 26px rgba(0,0,0,.28)',
          'opacity:0',
          'transform:translateY(6px)',
          'transition:opacity .18s ease,transform .18s ease',
          'pointer-events:none',
          'max-width:320px',
        ].join(';')
        document.body.appendChild(el)
        requestAnimationFrame(() => {
          el.style.opacity = '1'
          el.style.transform = 'translateY(0)'
        })
        setTimeout(() => {
          el.style.opacity = '0'
          el.style.transform = 'translateY(6px)'
          setTimeout(() => el.remove(), 220)
        }, 2400)
      } catch {
        /* 提示画不出来不影响存档本身 */
      }
    }

    /* ── Host 接口 ─────────────────────────────────────────── */

    async function api(path) {
      const response = await fetch(path, {
        headers: { 'x-dsh-client': '1' },
        cache: 'no-store',
      })
      let body
      try {
        body = await response.json()
      } catch {
        throw new Error(`接口没有返回 JSON（HTTP ${response.status}）`)
      }
      if (!response.ok || body?.ok !== true) {
        throw new Error(body?.reason ?? `HTTP ${response.status}`)
      }
      return body
    }

    const REASON_TEXT = {
      'missing-session': '没拿到会话 id',
      'missing-id': '没拿到存档 id',
      'empty-session': '这条会话还是空的，没有可存档的内容',
      'read-failed': '读不到这条会话的内容',
      'not-found': '这条存档已经不在了',
      'create-failed': '没能新建会话',
      'session-query-unavailable': '会话读取服务不可用',
      'session-controller-unavailable': '会话控制服务不可用',
    }

    function reasonText(error) {
      const reason = String(error?.message ?? '')
      return REASON_TEXT[reason] ?? (reason === '' ? '未知原因' : reason)
    }

    function timeText(ms) {
      const value = Number(ms)
      if (!Number.isFinite(value) || value <= 0) return ''
      const d = new Date(value)
      const pad = (n) => String(n).padStart(2, '0')
      const sameYear = d.getFullYear() === new Date().getFullYear()
      const date = `${sameYear ? '' : `${d.getFullYear()}-`}${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
      return `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }

    /** 尽力把界面切到新会话；拿不到入口就返回 false，交给用户自己点。 */
    function focusSession(ui, sessionId) {
      for (const key of ['openSession', 'selectSession', 'focusSession', 'setActiveSession', 'showSession']) {
        const fn = ui?.[key]
        if (typeof fn === 'function') {
          try {
            fn.call(ui, sessionId)
            return true
          } catch {
            /* 换下一个 */
          }
        }
      }
      return false
    }

    /** 存档一条会话，成功就给提示并广播给面板。 */
    /** 存档一条会话：Host 那边是后台任务，这里轮询到它出结果。 */
    async function archiveSession(sessionId) {
      showFlash('正在整理这条会话：要读完整个过程，再跑一遍审查，可能要几分钟…')

      const start = await api(`${ROUTE_SAVE}?session=${encodeURIComponent(sessionId)}`)
      const jobId = String(start?.jobId ?? '')
      if (jobId === '') throw new Error('没有拿到任务号')

      const startedAt = Date.now()
      let lastNoticeAt = 0
      // 和 Host 侧的上限对齐，多给 5 分钟余量。
      while (Date.now() - startedAt < 35 * 60 * 1000) {
        await new Promise((resolve) => setTimeout(resolve, 3000))

        // 一分钟报一次进度，否则用户不知道是在跑还是卡死了。
        const elapsed = Date.now() - startedAt
        if (elapsed - lastNoticeAt >= 60 * 1000) {
          lastNoticeAt = elapsed
          showFlash(`还在整理… 已等 ${Math.round(elapsed / 60000)} 分钟（会话越长越久，别关页面）`)
        }

        const job = await api(`${ROUTE_JOB}?id=${encodeURIComponent(jobId)}`)

        if (job.state === 'done') {
          const mode = job.archive?.briefMode
          const tail =
            job.archived === true
              ? '，这条会话已归档'
              : mode === 'extract'
                ? '（模型没写成，退回提取了，会话给你留着）'
                : ''
          showFlash(`已存档「${job.archive?.title ?? '当前会话'}」${tail}`)
          window.dispatchEvent(
            new CustomEvent('session-archive:changed', {
              detail: { kind: 'saved', archive: job.archive },
            }),
          )
          return job
        }

        if (job.state === 'failed') throw new Error(job.error || '整理失败')
      }

      throw new Error('等太久了，任务可能还在跑，过一会儿到棋盘看看')
    }

    /** 围棋棋盘：三横三竖 + 两颗棋子。标题按钮和侧边栏入口共用同一个形状。 */
    function GoBoardGlyph(size) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.1,
          strokeLinecap: 'round',
        },
        h('path', { d: 'M4 2.6v10.8M8 2.6v10.8M12 2.6v10.8' }),
        h('path', { d: 'M2.6 4h10.8M2.6 8h10.8M2.6 12h10.8' }),
        h('circle', { cx: 4, cy: 4, r: 1.9, fill: 'currentColor', stroke: 'none' }),
        h('circle', { cx: 12, cy: 12, r: 1.9, fill: 'currentColor', stroke: 'none' }),
      )
    }

    /** 内置预设没有 name 字段，中文名要在这里补；自定义预设自带 name。 */
    const PRESET_LABELS = {
      standard: '标准模式',
      ptc: 'PTC 模式',
      minimal: '极简模式',
      cordis: '创造模式',
      dispatcher: '调度台',
      distiller: '要求精炼',
    }

    function presetLabel(preset) {
      const name = String(preset?.name ?? '').trim()
      if (name !== '') return name
      const id = String(preset?.id ?? '')
      return PRESET_LABELS[id] ?? id
    }

    /* ── 主入口：会话标题右侧 ─────────────────────────────── */

    /**
     * 挂在 conversation.session.header.actions 上。
     * DSH 的会话标题栏为每一行声明了这个 list seat，scope 是 session，
     * props 直接带 sessionId（官方 AgentPresetLabel 就是这么用的）。
     */
    function ArchiveTitleButton(props) {
      const sessionId = String(props?.sessionId ?? '')
      const [status, setStatus] = React.useState('idle')

      // 上报一次，Host 的 /status 能看出标题栏这颗到底渲染了没有。
      React.useEffect(() => {
        api(`${ROUTE_SEEN}?rows=1&note=header`).catch(() => {})
      }, [])

      const run = React.useCallback(
        (event) => {
          event.preventDefault()
          event.stopPropagation()
          if (status === 'busy' || sessionId === '') return
          setStatus('busy')
          archiveSession(sessionId)
            .then(() => {
              setStatus('done')
              setTimeout(() => setStatus('idle'), 2200)
            })
            .catch((error) => {
              setStatus('idle')
              window.alert(`存档失败：${reasonText(error)}`)
            })
        },
        [sessionId, status],
      )

      if (sessionId === '') return null

      return h(
        'button',
        {
          type: 'button',
          className: status === 'done' ? 'sa-titleBtn saved' : status === 'busy' ? 'sa-titleBtn busy' : 'sa-titleBtn',
          title:
            status === 'done' ? '已存档' : status === 'busy' ? '正在精炼…' : '把这个会话精炼成存档',
          'aria-label': '存档此会话',
          disabled: status === 'busy',
          onClick: run,
        },
        GoBoardGlyph(14),
      )
    }

    /* ── 存档面板 ─────────────────────────────────────────── */

    function ArchivePage() {
      const [items, setItems] = React.useState([])
      const [loading, setLoading] = React.useState(true)
      const [error, setError] = React.useState('')
      const [expanded, setExpanded] = React.useState('')
      const [busyId, setBusyId] = React.useState('')
      const [editingId, setEditingId] = React.useState('')
      const [draft, setDraft] = React.useState('')
      const [saving, setSaving] = React.useState(false)
      const [targets, setTargets] = React.useState(null)
      const [picking, setPicking] = React.useState('')
      const [pickWorkspace, setPickWorkspace] = React.useState('')
      const [pickPreset, setPickPreset] = React.useState('')
      const [toast, setToast] = React.useState(null)

      const load = React.useCallback(async () => {
        setLoading(true)
        setError('')
        try {
          const result = await api(ROUTE_LIST)
          const list = Array.isArray(result?.archives) ? result.archives : []
          list.sort((a, b) => Number(b?.savedAt ?? 0) - Number(a?.savedAt ?? 0))
          setItems(list)
        } catch (err) {
          setError(reasonText(err))
        } finally {
          setLoading(false)
        }
      }, [])

      React.useEffect(() => {
        load()
      }, [load])

      // 标题栏上存了档，面板开着的时候要立刻看到。
      React.useEffect(() => {
        const onChange = () => load()
        window.addEventListener('session-archive:changed', onChange)
        return () => window.removeEventListener('session-archive:changed', onChange)
      }, [load])

      React.useEffect(() => {
        if (toast === null) return undefined
        const timer = setTimeout(() => setToast(null), 6000)
        return () => clearTimeout(timer)
      }, [toast])

      /** 第一步：展开选择题，让用户挑工作区和预设。 */
      const beginResume = React.useCallback(
        async (item) => {
          if (picking === item.id) {
            setPicking('')
            return
          }
          setPicking(item.id)
          setPickWorkspace('')
          setPickPreset('')
          if (targets === null) {
            try {
              const value = await api(ROUTE_TARGETS)
              setTargets({
                workspaces: Array.isArray(value.workspaces) ? value.workspaces : [],
                presets: Array.isArray(value.presets) ? value.presets : [],
              })
            } catch {
              setTargets({ workspaces: [], presets: [] })
            }
          }
        },
        [picking, targets],
      )

      /** 第二步：按选好的目标新建会话并投递交接书。 */
      const confirmResume = React.useCallback(
        async (item) => {
          if (busyId !== '') return
          setBusyId(item.id)
          try {
            const params = new URLSearchParams({ id: item.id })
            if (pickWorkspace !== '') params.set('workspace', pickWorkspace)
            if (pickPreset !== '') params.set('preset', pickPreset)
            const result = await api(`${ROUTE_RESUME}?${params.toString()}`)
            const sessionId = String(result?.sessionId ?? '')
            setPicking('')
            if (result?.promptFailed === true) {
              setToast({ message: `已新建会话，但存档没发进去。手动粘贴：${item.title}` })
            } else if (sessionId !== '') {
              setToast({ message: `已在「${item.title}」上接档，新会话已带着背景发出去了` })
              focusSession(uiWorkspace, sessionId)
            } else {
              setToast({ message: '接档完成，但没拿到新会话 id' })
            }
          } catch (err) {
            setToast({ message: `接档失败：${reasonText(err)}` })
          } finally {
            setBusyId('')
          }
        },
        [busyId, pickPreset, pickWorkspace],
      )

      const remove = React.useCallback(
        async (item) => {
          if (busyId !== '') return
          if (!window.confirm(`删除存档「${item.title}」？删了就找不回来了。`)) return
          setBusyId(item.id)
          try {
            await api(`${ROUTE_DELETE}?id=${encodeURIComponent(item.id)}`)
            setItems((prev) => prev.filter((row) => row?.id !== item.id))
          } catch (err) {
            setToast({ message: `删除失败：${reasonText(err)}` })
          } finally {
            setBusyId('')
          }
        },
        [busyId],
      )

      /** 把改过的正文发回 Host 落盘。 */
      const saveEdit = React.useCallback(
        async (item) => {
          if (saving) return
          setSaving(true)
          try {
            const response = await fetch(ROUTE_UPDATE, {
              method: 'POST',
              headers: { 'x-dsh-client': '1', 'content-type': 'application/json' },
              cache: 'no-store',
              body: JSON.stringify({ id: item.id, brief: draft }),
            })
            let body
            try {
              body = await response.json()
            } catch {
              throw new Error(`HTTP ${response.status}`)
            }
            if (!response.ok || body?.ok !== true) throw new Error(body?.reason ?? `HTTP ${response.status}`)
            setItems((prev) =>
              prev.map((row) => (row?.id === item.id ? { ...row, brief: draft, briefMode: 'edited' } : row)),
            )
            setEditingId('')
            setDraft('')
            setToast({ message: '已保存' })
          } catch (error) {
            setToast({ message: `保存失败：${reasonText(error)}` })
          } finally {
            setSaving(false)
          }
        },
        [draft, saving],
      )

      const renderItem = (item) => {
        const stats = item?.stats ?? {}
        const open = expanded === item.id
        const busy = busyId === item.id
        const editing = editingId === item.id
        return h(
          'div',
          { className: 'sa-item', key: item.id },
          h(
            'div',
            { className: 'sa-itemTop' },
            h('span', { className: 'sa-itemTitle', title: String(item.title ?? '') }, item.title || '未命名会话'),
            h('span', { className: 'sa-itemTime' }, timeText(item.savedAt)),
          ),
          h(
            'div',
            { className: 'sa-meta' },
            h('span', { className: 'sa-badge' },
              item.briefMode === 'model' ? 'AI 整理' : item.briefMode === 'edited' ? '已编辑' : '结构化提取'),
            h('span', null, `我说过 ${Number(stats.user ?? 0)} 轮`),
            h('span', null, `助手 ${Number(stats.assistant ?? 0)} 轮`),
            h('span', null, `事件 ${Number(stats.calls ?? 0)} 条`),
            String(item.cwd ?? '') !== '' ? h('code', null, String(item.cwd)) : null,
          ),
          h(
            'div',
            { className: 'sa-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'sa-btn primary',
                disabled: busy,
                onClick: () => beginResume(item),
              },
              busy ? '接档中…' : picking === item.id ? '收起' : '接档新建会话',
            ),
            h(
              'button',
              { type: 'button', className: 'sa-btn', onClick: () => setExpanded(open ? '' : item.id) },
              open ? '收起正文' : '看正文',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'sa-btn',
                disabled: busy,
                onClick: () => {
                  if (editing) {
                    setEditingId('')
                    setDraft('')
                  } else {
                    setEditingId(item.id)
                    setDraft(String(item.brief ?? ''))
                    setExpanded('')
                  }
                },
              },
              editing ? '取消编辑' : '编辑',
            ),
            h(
              'button',
              { type: 'button', className: 'sa-btn danger', disabled: busy, onClick: () => remove(item) },
              '删除',
            ),
          ),
          picking === item.id
            ? h(
                'div',
                { className: 'sa-pick' },
                h(
                  'label',
                  { className: 'sa-pickRow' },
                  h('span', null, '工作区'),
                  h(
                    'select',
                    {
                      className: 'sa-select',
                      value: pickWorkspace,
                      onChange: (event) => setPickWorkspace(event.target.value),
                    },
                    h('option', { value: '' }, '沿用原工作区'),
                    ...(targets?.workspaces ?? []).map((workspace) =>
                      h('option', { key: workspace.id, value: workspace.id }, workspace.name),
                    ),
                  ),
                ),
                h(
                  'label',
                  { className: 'sa-pickRow' },
                  h('span', null, '预设'),
                  h(
                    'select',
                    {
                      className: 'sa-select',
                      value: pickPreset,
                      onChange: (event) => setPickPreset(event.target.value),
                    },
                    h(
                      'option',
                      { value: '' },
                      item.agentPreset
                        ? `沿用原会话（${presetLabel({ id: item.agentPreset })})`
                        : '不指定（用 DSH 当前默认）',
                    ),
                    ...[...(targets?.presets ?? [])]
                      .sort((a, b) => Number(a?.order ?? 999) - Number(b?.order ?? 999))
                      .map((preset) =>
                        h('option', { key: preset.id, value: preset.id }, presetLabel(preset)),
                      ),
                  ),
                ),
                targets === null
                  ? h('div', { className: 'sa-meta' }, '正在读取工作区列表…')
                  : null,
                h(
                  'div',
                  { className: 'sa-editRow' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'sa-btn primary',
                      disabled: busy,
                      onClick: () => confirmResume(item),
                    },
                    busy ? '接档中…' : '确认接档',
                  ),
                  h(
                    'button',
                    { type: 'button', className: 'sa-btn', onClick: () => setPicking('') },
                    '取消',
                  ),
                ),
              )
            : null,
          editing
            ? h(
                'div',
                { className: 'sa-edit' },
                h('textarea', {
                  className: 'sa-editArea',
                  value: draft,
                  spellCheck: false,
                  onChange: (event) => setDraft(event.target.value),
                }),
                h(
                  'div',
                  { className: 'sa-editRow' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'sa-btn primary',
                      disabled: saving,
                      onClick: () => saveEdit(item),
                    },
                    saving ? '保存中…' : '保存',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'sa-btn',
                      onClick: () => {
                        setEditingId('')
                        setDraft('')
                      },
                    },
                    '放弃',
                  ),
                ),
              )
            : open
              ? h('div', { className: 'sa-brief' }, String(item.brief ?? ''))
              : null,
        )
      }

      return h(
        'div',
        { className: 'sa-page' },
        h(
          'div',
          { className: 'sa-shell' },
          h(
            'div',
            { className: 'sa-head' },
            h('h1', { className: 'sa-title' }, '棋盘'),
            h('span', { className: 'sa-count' }, items.length > 0 ? `${items.length} 条` : ''),
            h(
              'div',
              { className: 'sa-headRight' },
              h('button', { type: 'button', className: 'sa-btn', disabled: loading, onClick: load },
                loading ? '读取中…' : '刷新'),
            ),
          ),
          h(
            'div',
            { className: 'sa-list' },
            loading && items.length === 0
              ? h('div', { className: 'sa-empty' }, '读取中…')
              : error !== ''
                ? h(
                    'div',
                    { className: 'sa-empty' },
                    `读不到存档：${error}`,
                    h('div', { className: 'sa-emptyHint' }, '确认 Host 半已挂载（reactor 里能看到 session-archive）'),
                  )
                : items.length === 0
                  ? h(
                      'div',
                      { className: 'sa-empty' },
                      '还没有存档',
                      h('div', { className: 'sa-emptyHint' }, '在会话标题右边点那颗棋盘图标，就会出现在这里'),
                    )
                  : items.map(renderItem),
          ),
        ),
        toast !== null
          ? h(
              'div',
              { className: 'sa-toast' },
              h('span', null, toast.message),
              toast.action
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'sa-toastBtn',
                      onClick: () => {
                        const action = toast.action
                        setToast(null)
                        action.run()
                      },
                    },
                    toast.action.label,
                  )
                : null,
            )
          : null,
      )
    }

    function IconArchive() {
      return GoBoardGlyph(15)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.sessionArchive = ''
          tag.textContent = CSS
          document.head.appendChild(tag)
          return () => {
            tag.remove()
          }
        }, 'session-archive: styles')

        // 某个 slot 在当前版本不存在时，只是那处不出现，不该拖垮整体。
        const safely = (label, run) => {
          try {
            run()
          } catch (error) {
            console.warn(`[session-archive] ${label} 注册失败：`, error)
          }
        }

        // 主入口：会话标题右侧，紧挨标题。
        safely('标题栏存档按钮', () =>
          ctx.slots.inject('conversation.session.header.actions', () =>
            ctx.slots.register(
              {
                name: 'conversation.session.header.actions',
                id: 'session-archive',
                order: 20,
              },
              ArchiveTitleButton,
            ),
          ),
        )

        // 侧边栏面板入口。
        safely('侧边栏入口', () =>
          ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register(
              {
                name: 'sidebar.panellist',
                id: PANEL_ID,
                order: 42,
                label: () => '棋盘',
              },
              IconArchive,
            ),
          ),
        )

        // 面板本体。
        safely('存档面板', () =>
          ctx.slots.inject('main', () =>
            ctx.slots.register({ name: 'main', key: PANEL_ID }, ArchivePage),
          ),
        )

        // 接档后切到新会话用。拿不到就不切，不影响接档本身。
        safely('uiWorkspace', () => {
          ctx.inject(['uiWorkspace'], (scope) => {
            uiWorkspace = scope.get('uiWorkspace')
          })
        })
      },
    }
  },
})
