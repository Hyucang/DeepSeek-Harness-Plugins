/**
 * 压缩模板 —— 浏览器半侧：在「设置」页挂一节，并顺带在「插件」页详情里挂同一张表单。
 *
 * 两件事：
 *   1. 模板库：每个模板有名字和正文，界面里可新建、切换、改名、编辑；
 *   2. 压缩纪要：列出最近收集到的纪要（正文由宿主侧的 index.json 同步进来）。
 *
 * 快照必须走 ConfigForm 的正式接口：`getSnapshot()` 拿值、`subscribe()` 订阅变化。
 * 早期版本直接读 `form.state` —— 那个属性不存在，表单永远停在 unavailable。
 */

window.__ModuleLoader__.load({
  id: '@local/compaction-zh',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'settings.compactionZh'
    /** 配置表单的 namespace 是 profile 顶层条目的 id。 */
    const FORM_NS = 'compaction-zh'
    /** 组合包配置插槽的键是包名。 */
    const BUNDLE = '@local/compaction-zh'

    const zh = {
      title: '压缩模板',
      description: '压缩时改用你选中的自定义模板；关掉就完全走官方英文模板。',
      secBasic: '模板',
      secAdvanced: '其他设置',
      tabTemplates: '模板管理',
      tabCollected: '收集',
      tabSettings: '设置',
      templatesHint: '双击编辑全文；右键可设为默认或删除。',
      tplItemTitle: '双击编辑，右键设为默认或删除',
      digestItemTitle: '双击查看全文并编辑',
      collectedPageHint: '双击一条纪要可以查看全文并修改。',
      defaultTag: '默认',
      setDefault: '设为默认',
      editTemplate: '编辑模板',
      summaryDialogTitle: '压缩纪要',
      untitledTemplate: '未记录模板',
      groupUnit: ' 条',
      summaryLoading: '正在读取全文…',
      summarySaved: '已保存',
      summaryRouteMissing: '接口还没加载上（HTTP 404），请重启一次 DSH 再试。',
      cannotDeleteLast: '至少要留一个模板。',
      enabled: '启用自定义模板',
      enabledHint: '关掉后压缩照旧进行，只是指令换回官方的。',
      language: '语言',
      languageHint: '选「官方英文」等于不接管。',
      langZh: '中文模板',
      langEn: '官方英文',
      template: '默认模板',
      templateHint: '这里选的是默认模板（没单独指定模板的预设和会话都用它）；改正文要点「编辑」，改完点「保存」。',
      usedBy: '使用这个模板的预设：',
      usedByNone: '目前没有预设单独指定它；没指定模板的预设都用它。',
      usedByUnknown: '还没取到各预设用哪个模板，几秒后会自动刷新。',
      newTemplate: '新建模板',
      deleteTemplate: '删除',
      nameLabel: '模板名',
      textLabel: '模板正文',
      textHint: '点「编辑」进入修改，改完点「保存」。',
      edit: '编辑',
      cancel: '取消',
      templateFile: '改用外部模板文件',
      templateFileHint: '相对插件目录，或绝对路径。留空就用上面选中的模板。',
      collect: '收集压缩纪要',
      collectHint: '每次压缩后把纪要正文存到 ~/.dsh/compaction-zh/summaries/，最近 10 条列在下面。',
      recent: '最近的压缩纪要',
      recentEmpty: '还没有收集到纪要。下一次压缩（/compact 或自动触发）之后这里就会出现。',
      chars: '字',
      fallback: '失败回退官方',
      fallbackHint: '摘要报错、被截断或输出为空时，用官方模板再试一次。',
      log: '记用量',
      logHint: '每次压缩记一行到 ~/.dsh/compaction-zh/log.jsonl。',
      verbose: '启动诊断',
      verboseHint: '启动时把诊断行写进 ~/.dsh/compaction-zh/log.jsonl（哪条条目、有没有接管、用的哪个模板），排查时看它。',
      loading: '正在读取配置…',
      unavailable: '这个部署没有暴露本插件的配置，暂时改不了。',
      save: '保存',
      saving: '保存中…',
      saved: '已保存',
      reset: '恢复默认',
      writeFailed: '宿主没有接受这次修改，值保持原样。',
      dirty: '有未保存的修改',
      sessionChip: '压缩',
      sessionChipTitle: '当前会话的压缩设置（模板 / 触发线 / 保留线）',
      sessionTitle: '当前会话的压缩设置',
      sessionTemplate: '模板',
      sessionDefault: '默认',
      sessionThreshold: '触发线',
      sessionRetain: '保留线',
      sessionEffective: '当前生效',
      sessionRatioHint: '填 0 到 1 之间的小数，例如 0.8 / 0.16；留空 = 用默认。只影响当前会话，下次压缩生效。',
      sessionSave: '保存',
      sessionReset: '恢复默认',
      sessionSaved: '已保存，下次压缩生效',
      sessionResetDone: '已恢复默认，下次压缩生效',
    }

    const en = {
      title: 'Compaction template',
      description: 'Compaction writes with the selected custom template; turn it off to use the official English one.',
      secBasic: 'Template',
      secAdvanced: 'Other settings',
      tabTemplates: 'Templates',
      tabCollected: 'Collected',
      tabSettings: 'Settings',
      templatesHint: 'Double-click to edit the full text; right-click to set as default or delete.',
      tplItemTitle: 'Double-click to edit; right-click to set default or delete',
      digestItemTitle: 'Double-click to view and edit the full text',
      collectedPageHint: 'Double-click a digest to view and edit its full text.',
      defaultTag: 'Default',
      setDefault: 'Set as default',
      editTemplate: 'Edit template',
      summaryDialogTitle: 'Compaction digest',
      untitledTemplate: 'No template recorded',
      groupUnit: ' items',
      summaryLoading: 'Loading full text…',
      summarySaved: 'Saved',
      summaryRouteMissing: 'The host endpoint is not loaded yet (HTTP 404); restart DSH and try again.',
      cannotDeleteLast: 'Keep at least one template.',
      enabled: 'Use a custom template',
      enabledHint: 'Off keeps compaction running with the official instruction.',
      language: 'Language',
      languageHint: '"Official English" means this plugin does not take over.',
      langZh: 'Chinese template',
      langEn: 'Official English',
      template: 'Default template',
      templateHint: 'This is the default template (presets and sessions without their own choice use it); press Edit to change its text, then Save.',
      usedBy: 'Presets using this template: ',
      usedByNone: 'No preset pins this template; presets without their own choice use it.',
      usedByUnknown: 'No preset report yet; it refreshes within seconds.',
      newTemplate: 'New template',
      deleteTemplate: 'Delete',
      nameLabel: 'Template name',
      textLabel: 'Template text',
      textHint: 'Press Edit to change it, then Save.',
      edit: 'Edit',
      cancel: 'Cancel',
      templateFile: 'Use an external template file',
      templateFileHint: 'Relative to the plugin directory, or absolute. Empty uses the selected template.',
      collect: 'Collect compaction digests',
      collectHint: 'Each compaction saves its digest under ~/.dsh/compaction-zh/summaries/; the latest 10 are listed below.',
      recent: 'Recent compaction digests',
      recentEmpty: 'Nothing collected yet. It appears after the next compaction (/compact or automatic).',
      chars: 'chars',
      fallback: 'Fall back on failure',
      fallbackHint: 'On error, truncation, or empty output, retry once with the official template.',
      log: 'Record usage',
      logHint: 'One line per compaction in ~/.dsh/compaction-zh/log.jsonl.',
      verbose: 'Startup diagnostics',
      verboseHint: 'Writes diagnostic lines to ~/.dsh/compaction-zh/log.jsonl on startup (entry, takeover state, active template) for troubleshooting.',
      loading: 'Loading configuration…',
      unavailable: 'This deployment does not expose this plugin\'s configuration.',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved',
      reset: 'Reset to defaults',
      writeFailed: 'The host did not accept the change; values were left as they were.',
      dirty: 'Unsaved changes',
      sessionChip: 'Compact',
      sessionChipTitle: 'Compaction settings for this session (template / threshold / retain)',
      sessionTitle: 'Compaction settings for this session',
      sessionTemplate: 'Template',
      sessionDefault: 'Default',
      sessionThreshold: 'Threshold',
      sessionRetain: 'Retain',
      sessionEffective: 'Effective',
      sessionRatioHint: 'Decimals between 0 and 1, e.g. 0.8 / 0.16; empty = default. Applies to this session only, from the next compaction.',
      sessionSave: 'Save',
      sessionReset: 'Reset to default',
      sessionSaved: 'Saved; applies to the next compaction',
      sessionResetDone: 'Reset to default; applies to the next compaction',
    }

    /** 表单字段与默认值，和宿主侧 Config 对齐。 */
    const DEFAULTS = {
      enabled: true,
      language: 'zh',
      templates: [],
      activeTemplate: '',
      templateFile: '',
      fallbackToOfficial: true,
      log: true,
      verbose: true,
      collect: true,
    }

    const hintStyle = { fontSize: 12, opacity: 0.62, lineHeight: '18px', marginTop: 2 }
    const labelStyle = { fontSize: 13, fontWeight: 500, lineHeight: '20px' }
    const rowStyle = { display: 'flex', flexDirection: 'column', gap: 4 }
    const fieldStyle = { display: 'flex', alignItems: 'center', gap: 8, minHeight: 32 }
    const inputStyle = {
      flex: '1 1 auto',
      minWidth: 0,
      font: 'inherit',
      fontSize: 13,
      padding: '5px 8px',
      borderRadius: 6,
      border: '1px solid rgba(128,128,128,.38)',
      background: 'transparent',
      color: 'inherit',
      outline: 'none',
    }
    const textareaStyle = {
      ...inputStyle,
      boxSizing: 'border-box',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: 12,
      lineHeight: '18px',
      height: 280,
      minHeight: 280,
      padding: '8px 10px',
      // 和只读框保持同高：都固定 280，不在框内拖动改高度。
      resize: 'none',
      whiteSpace: 'pre-wrap',
    }
    const previewStyle = {
      ...textareaStyle,
      boxSizing: 'border-box',
      // 固定成和编辑框一样高，内容超出在框内滚动，不撑开整张表单。
      height: 280,
      minHeight: 280,
      resize: 'none',
      overflow: 'auto',
      margin: 0,
      background: 'rgba(128,128,128,.06)',
    }
    const buttonStyle = {
      font: 'inherit',
      fontSize: 13,
      padding: '5px 14px',
      borderRadius: 6,
      border: '1px solid rgba(128,128,128,.38)',
      background: 'transparent',
      color: 'inherit',
      cursor: 'pointer',
    }
    const smallButtonStyle = { ...buttonStyle, padding: '2px 10px', fontSize: 12 }

    /**
     * 把 ISO 时间按本机时区显示成 `YYYY-MM-DD HH:mm`。
     * @param {unknown} iso - 收集时记下的 UTC 时间。
     * @returns {string} 本地时间，解析不了就原样截断。
     */
    function formatTime(iso) {
      if (typeof iso !== 'string' || iso.length === 0) return ''
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return iso.slice(0, 19)
      const pad = value => String(value).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    /**
     * 一行「控件 + 说明」。
     * @param {{hint?: string, children: unknown}} props - 行内容。
     * @returns {unknown} 元素。
     */
    function Row(props) {
      return h('div', { style: rowStyle },
        h('div', { style: fieldStyle }, props.children),
        props.hint === undefined ? null : h('div', { style: hintStyle }, props.hint))
    }

    /**
     * 开关项。
     * @param {{checked: boolean, disabled: boolean, text: string, onChange: (next: boolean) => void}} props - 开关参数。
     * @returns {unknown} 元素。
     */
    function Check(props) {
      return h('label', { style: { ...fieldStyle, cursor: props.disabled ? 'default' : 'pointer' } },
        h('input', {
          type: 'checkbox',
          checked: props.checked,
          disabled: props.disabled,
          onChange: event => { props.onChange(event.target.checked) },
        }),
        h('span', { style: labelStyle }, props.text))
    }

    /**
     * 表单外壳：没拿到 form 时给一句说明，不调用任何 hook。
     * @param {{form?: object, t: (key: string) => string}} props - 注入的表单与字典。
     * @returns {unknown} 元素。
     */
    function CompactionCard(props) {
      if (props.form === undefined || props.form === null) {
        return h('div', { style: hintStyle }, props.t('unavailable'))
      }
      return h(CompactionForm, { form: props.form, t: props.t })
    }

    /**
     * 配置表单本体。
     * @param {{form: object, t: (key: string) => string}} props - 表单控制器与字典。
     * @returns {unknown} 元素。
     */
    function CompactionForm(props) {
      const form = props.form
      const t = props.t

      const [snap, setSnap] = React.useState(() => form.getSnapshot())
      React.useEffect(() => {
        setSnap(form.getSnapshot())
        return form.subscribe(() => { setSnap(form.getSnapshot()) })
      }, [form])

      const [draft, setDraft] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [note, setNote] = React.useState(null)
      const [page, setPage] = React.useState('templates')
      const [editingTemplate, setEditingTemplate] = React.useState(null)
      const [templateMenu, setTemplateMenu] = React.useState(null)
      const [summaryEdit, setSummaryEdit] = React.useState(null)
      const [summaryBusy, setSummaryBusy] = React.useState(false)
      const dirtyRef = React.useRef(false)
      const menuRef = React.useRef(null)

      const revision = snap.revision
      const status = snap.status

      // 宿主值变化时同步草稿；但用户正在改（dirty）时不能拿宿主值覆盖他。
      React.useEffect(() => {
        if (dirtyRef.current) return
        const value = snap.value !== null && typeof snap.value === 'object' ? snap.value : {}
        setDraft({ ...DEFAULTS, ...value })
        setNote(null)
      }, [revision, status])

      // 模板右键菜单：点菜单外面或按 Esc 收起。
      React.useEffect(() => {
        if (templateMenu === null) return undefined
        const closeIfOutside = (event) => {
          const el = menuRef.current
          if (el !== null && el !== undefined && !el.contains(event.target)) setTemplateMenu(null)
        }
        const onKey = (event) => { if (event.key === 'Escape') setTemplateMenu(null) }
        document.addEventListener('pointerdown', closeIfOutside, true)
        document.addEventListener('keydown', onKey, true)
        return () => {
          document.removeEventListener('pointerdown', closeIfOutside, true)
          document.removeEventListener('keydown', onKey, true)
        }
      }, [templateMenu])

      if (status === 'unavailable') {
        return h('div', null,
          h('div', { style: hintStyle }, t('unavailable')),
          h('div', { style: { ...hintStyle, marginTop: 6, opacity: 0.5 } },
            `namespace: ${FORM_NS} · status: ${String(status)}`))
      }
      if (status !== 'ready' || draft === null) {
        return h('div', { style: hintStyle }, t('loading'))
      }

      const accepted = { ...DEFAULTS, ...(snap.value !== null && typeof snap.value === 'object' ? snap.value : {}) }
      const collected = Array.isArray(accepted.collected) ? accepted.collected : []
      // 设置页只提交这几个开关/字段；模板与默认模板在「模板管理」页单独提交。
      const SETTING_KEYS = ['enabled', 'templateFile', 'collect', 'fallbackToOfficial', 'log', 'verbose']
      const changed = SETTING_KEYS.filter(key => JSON.stringify(draft[key]) !== JSON.stringify(accepted[key]))
      const disabled = !snap.writable || busy

      const acceptedTemplates = Array.isArray(accepted.templates) ? accepted.templates : []
      const defaultId = acceptedTemplates.some(item => item.id === accepted.activeTemplate)
        ? accepted.activeTemplate
        : (acceptedTemplates[0]?.id ?? '')

      // 「这个默认模板被哪个预设用」：宿主侧把各预设的登记表同步进 instances。
      const presetRows = Array.isArray(accepted.instances) ? accepted.instances : []
      /** 优先预设名，其次预设 id；实在没有才退回内部条目 id 的末段。 */
      const presetLabel = (item) => {
        const name = typeof item.presetName === 'string' ? item.presetName.trim() : ''
        if (name.length > 0) return name
        const id = typeof item.presetId === 'string' ? item.presetId.trim() : ''
        if (id.length > 0) return id
        const entry = typeof item.entryId === 'string' ? item.entryId : ''
        const tail = entry.split(':').filter(Boolean).at(-1) ?? entry
        return tail.length > 0 ? `未知预设（${tail}）` : '未知预设'
      }
      const usedByNames = Array.from(new Set(presetRows
        .filter(item => item !== null && typeof item === 'object' && item.templateId === defaultId)
        .map(presetLabel)
        .filter(name => typeof name === 'string' && name.length > 0)))
      const usedByHint = usedByNames.length > 0
        ? `${t('usedBy')}${usedByNames.join('、')}`
        : (presetRows.length === 0 ? t('usedByUnknown') : t('usedByNone'))

      /**
       * 改一个设置项（只改草稿，不动宿主）。
       * @param {string} key - 字段名。
       * @param {unknown} next - 新值。
       */
      const edit = (key, next) => {
        dirtyRef.current = true
        setDraft({ ...draft, [key]: next })
        setNote(null)
      }

      /** 提交设置页的改动。 */
      const save = () => {
        if (changed.length === 0) return
        setBusy(true)
        const ops = changed.map(key => ({ op: 'set', path: [key], value: draft[key] }))
        // 不传 revision：纪要同步会推动 revision，用最新的一份更稳。
        Promise.resolve(form.mutate(ops)).then((ok) => {
          setBusy(false)
          dirtyRef.current = false
          setNote(ok ? t('saved') : t('writeFailed'))
        }).catch(() => {
          setBusy(false)
          setNote(t('writeFailed'))
        })
      }

      /** 把设置项的草稿恢复成默认值，仍需点保存才写回。 */
      const reset = () => {
        dirtyRef.current = false
        setDraft({ ...DEFAULTS, templates: accepted.templates ?? [], activeTemplate: accepted.activeTemplate ?? '' })
        setNote(t('dirty'))
      }

      /** 模板管理写宿主：成功/失败给一句提示。 */
      const mutateTemplates = (ops, doneNote = t('saved'), onDone) => {
        setBusy(true)
        Promise.resolve(form.mutate(ops)).then((ok) => {
          setBusy(false)
          if (ok) { onDone?.(); setNote(doneNote) } else { setNote(t('writeFailed')) }
        }).catch(() => {
          setBusy(false)
          setNote(t('writeFailed'))
        })
      }

      /** 打开模板编辑框（双击或右键「编辑」）。 */
      const openTemplateEditor = (item, isNew = false) => {
        setTemplateMenu(null)
        setEditingTemplate({
          id: String(item.id ?? ''),
          name: String(item.name ?? ''),
          text: String(item.text ?? ''),
          isNew,
        })
      }

      /** 新建模板：先开编辑框，保存时才写回。 */
      const newTemplate = () => {
        const id = `t${Date.now().toString(36)}`
        setEditingTemplate({ id, name: `新模板 ${acceptedTemplates.length + 1}`, text: '', isNew: true })
      }

      /** 保存模板编辑框里的内容。 */
      const saveTemplateDialog = () => {
        if (editingTemplate === null || busy) return
        const name = String(editingTemplate.name ?? '').trim() || '未命名模板'
        const exists = acceptedTemplates.some(item => item.id === editingTemplate.id)
        const next = exists
          ? acceptedTemplates.map(item => (item.id === editingTemplate.id ? { ...item, name, text: String(editingTemplate.text ?? '') } : item))
          : [...acceptedTemplates, { id: editingTemplate.id, name, text: String(editingTemplate.text ?? '') }]
        mutateTemplates([{ op: 'set', path: ['templates'], value: next }], t('saved'), () => setEditingTemplate(null))
      }

      /** 右键菜单：设为默认。 */
      const setDefaultTemplate = (id) => {
        setTemplateMenu(null)
        mutateTemplates([{ op: 'set', path: ['activeTemplate'], value: id }])
      }

      /** 右键菜单：删除模板（至少留一个）。 */
      const deleteTemplate = (id) => {
        setTemplateMenu(null)
        if (acceptedTemplates.length <= 1) { setNote(t('cannotDeleteLast')); return }
        const next = acceptedTemplates.filter(item => item.id !== id)
        const ops = [{ op: 'set', path: ['templates'], value: next }]
        if (defaultId === id) ops.push({ op: 'set', path: ['activeTemplate'], value: next[0].id })
        mutateTemplates(ops)
      }

      /** 收集页：双击打开全文（从宿主读没截断的正文）。 */
      const openSummary = (time) => {
        setSummaryEdit({ time: String(time ?? ''), text: '', loading: true, error: '', saved: false })
        sessionApi('/compaction-zh/summary', { time: String(time ?? '') }).then((res) => {
          setSummaryEdit({ time: String(time ?? ''), text: String(res?.text ?? ''), loading: false, error: '', saved: false })
        }).catch((error) => {
          const message = error?.message !== undefined ? String(error.message) : String(error)
          setSummaryEdit({
            time: String(time ?? ''),
            text: '',
            loading: false,
            error: message === 'HTTP 404' ? t('summaryRouteMissing') : message,
            saved: false,
          })
        })
      }

      /** 收集页：把改过的全文分块写回宿主（GET 有长度限制，所以按 500 字一段）。 */
      const saveSummary = () => {
        if (summaryBusy || summaryEdit === null || summaryEdit.loading) return
        const text = String(summaryEdit.text ?? '')
        const chunkSize = 500
        const total = Math.max(1, Math.ceil(text.length / chunkSize))
        const parts = []
        for (let index = 0; index < total; index += 1) parts.push(text.slice(index * chunkSize, (index + 1) * chunkSize))
        setSummaryBusy(true)
        setSummaryEdit(prev => (prev === null ? prev : { ...prev, error: '' }))
        let chain = Promise.resolve()
        for (let index = 0; index < parts.length; index += 1) {
          chain = chain.then(() => sessionApi('/compaction-zh/summary/save', {
            time: summaryEdit.time,
            seq: index,
            total,
            text: parts[index],
          }, true))
        }
        chain.then(() => {
          setSummaryBusy(false)
          setSummaryEdit(prev => (prev === null ? prev : { ...prev, saved: true }))
        }).catch((error) => {
          setSummaryBusy(false)
          setSummaryEdit(prev => (prev === null ? prev : {
            ...prev,
            error: error?.message !== undefined ? String(error.message) : String(error),
          }))
        })
      }

      /** 一行开关（标题 + 说明）。 */
      const checkRow = (textKey, checked, onChange, hintKey) => h('div', { className: 'czh-checkRow' },
        h('label', { className: 'czh-check' },
          h('input', {
            type: 'checkbox',
            checked,
            disabled,
            onChange: event => { onChange(event.target.checked) },
          }),
          h('span', null, t(textKey))),
        h('div', { className: 'czh-checkHint' }, t(hintKey)))

      const tabButton = (key, text) => h('button', {
        key,
        type: 'button',
        className: 'czh-tab',
        'data-active': page === key ? 'true' : 'false',
        onClick: () => { setPage(key); setNote(null) },
      }, text)

      /* ── 模板管理页 ── */
      const templatesPage = h('div', { className: 'czh-section' },
        h('div', { className: 'czh-actionsBar' },
          h('button', { type: 'button', className: 'czh-btn', 'data-emph': 'true', disabled, onClick: newTemplate }, t('newTemplate')),
          h('span', { className: 'czh-note' }, t('templatesHint'))),
        h('div', { className: 'czh-card' },
          acceptedTemplates.length === 0
            ? h('div', { className: 'czh-note' }, t('recentEmpty'))
            : acceptedTemplates.map(item => h('div', {
              key: item.id,
              className: 'czh-tplItem',
              'data-default': item.id === defaultId ? 'true' : 'false',
              title: t('tplItemTitle'),
              onDoubleClick: () => openTemplateEditor(item),
              onContextMenu: event => {
                event.preventDefault()
                setTemplateMenu({ id: item.id, x: event.clientX, y: event.clientY })
              },
            },
            h('div', { className: 'czh-tplMain' },
              h('div', { className: 'czh-tplName' },
                item.name,
                item.id === defaultId ? h('span', { className: 'czh-tag' }, t('defaultTag')) : null),
              h('div', { className: 'czh-note' }, `${String(item.text ?? '').length} ${t('chars')}`)),
            item.id === defaultId ? h('div', { className: 'czh-tplUsed' }, usedByHint) : null))),
        templateMenu === null ? null : h('div', {
          ref: menuRef,
          className: 'czh-contextMenu',
          role: 'menu',
          style: {
            left: Math.max(8, Math.min(templateMenu.x, (typeof window === 'undefined' ? 800 : window.innerWidth) - 160)),
            top: Math.max(8, Math.min(templateMenu.y, (typeof window === 'undefined' ? 600 : window.innerHeight) - 130)),
          },
        },
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'czh-menuItem',
          disabled: busy || templateMenu.id === defaultId,
          onClick: () => setDefaultTemplate(templateMenu.id),
        }, t('setDefault')),
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'czh-menuItem',
          disabled: busy,
          onClick: () => {
            const hit = acceptedTemplates.find(item => item.id === templateMenu.id)
            if (hit !== undefined) openTemplateEditor(hit)
          },
        }, t('edit')),
        h('button', {
          type: 'button',
          role: 'menuitem',
          className: 'czh-menuItem',
          disabled: busy || acceptedTemplates.length <= 1,
          onClick: () => deleteTemplate(templateMenu.id),
        }, t('deleteTemplate'))))

      /* ── 收集页：按模板名分组（组内按时间新到旧），旧纪要没记模板归「未记录模板」 ── */
      const collectedGroups = (() => {
        const map = new Map()
        for (const item of collected) {
          const name = item !== null && typeof item === 'object'
            && typeof item.templateName === 'string' && item.templateName.trim().length > 0
            ? item.templateName.trim()
            : t('untitledTemplate')
          if (!map.has(name)) map.set(name, [])
          map.get(name).push(item)
        }
        return [...map.entries()].sort((left, right) => left[0].localeCompare(right[0], 'zh-Hans-CN'))
      })()

      const collectedGroupNodes = collectedGroups.map(([name, items]) => {
        const rows = items.map((item, index) => {
          const head = h('div', { className: 'czh-digestHead' },
            h('span', { className: 'czh-digestMeta' },
              `${formatTime(item.time)} · ${String(item.session ?? '').slice(-8) || '会话'}`),
            h('span', { className: 'czh-note' }, `${String(item.chars ?? 0)} ${t('chars')}`))
          return h('div', {
            key: `${item.time}-${String(index)}`,
            className: 'czh-digest',
            title: t('digestItemTitle'),
            onDoubleClick: () => openSummary(item.time),
          }, head)
        })
        return h('div', { key: name, className: 'czh-section' },
          h('div', { className: 'czh-sectionHead' }, `${name} · ${items.length}${t('groupUnit')}`),
          h('div', { className: 'czh-card' }, rows))
      })

      const collectedPage = h('div', { className: 'czh-section' },
        h('div', { className: 'czh-note' }, t('collectedPageHint')),
        collectedGroups.length === 0
          ? h('div', { className: 'czh-card' }, h('div', { className: 'czh-note' }, t('recentEmpty')))
          : collectedGroupNodes)

      /* ── 设置页 ── */
      const settingsPage = h('div', { className: 'czh-section' },
        h('div', { className: 'czh-card' },
          checkRow('enabled', draft.enabled !== false, next => edit('enabled', next), 'enabledHint'),
          h('div', { className: 'czh-divider' }),
          h('div', { className: 'czh-field' },
            h('div', { className: 'czh-fieldHead' }, h('span', { className: 'czh-label' }, t('templateFile'))),
            h('input', {
              type: 'text',
              className: 'czh-input',
              value: typeof draft.templateFile === 'string' ? draft.templateFile : '',
              disabled,
              placeholder: 'templates/compact-zh.md',
              onChange: event => { edit('templateFile', event.target.value) },
            }),
            h('div', { className: 'czh-note' }, t('templateFileHint'))),
          h('div', { className: 'czh-divider' }),
          checkRow('collect', draft.collect !== false, next => edit('collect', next), 'collectHint'),
          checkRow('fallback', draft.fallbackToOfficial !== false, next => edit('fallbackToOfficial', next), 'fallbackHint'),
          checkRow('log', draft.log !== false, next => edit('log', next), 'logHint'),
          checkRow('verbose', draft.verbose !== false, next => edit('verbose', next), 'verboseHint')),
        h('div', { className: 'czh-actionsBar' },
          h('button', {
            type: 'button',
            className: 'czh-btn',
            'data-emph': 'true',
            disabled: disabled || changed.length === 0,
            onClick: save,
          }, busy ? t('saving') : t('save')),
          h('button', { type: 'button', className: 'czh-btn', disabled, onClick: reset }, t('reset')),
          h('span', { className: 'czh-note' },
            note !== null ? note : (changed.length > 0 ? t('dirty') : ''))))

      /* ── 模板全文编辑框（双击打开的弹窗） ── */
      const templateDialog = editingTemplate === null ? null : h('div', {
        className: 'czh-overlay',
        onClick: event => { if (event.target === event.currentTarget && !busy) setEditingTemplate(null) },
      },
      h('div', { className: 'czh-dialog', role: 'dialog', 'aria-label': t('editTemplate') },
        h('div', { className: 'czh-dialogHead' },
          h('span', null, editingTemplate.isNew ? t('newTemplate') : t('editTemplate')),
          h('button', {
            type: 'button',
            className: 'czh-dialogClose',
            'aria-label': t('cancel'),
            disabled: busy,
            onClick: () => setEditingTemplate(null),
          }, '×')),
        h('div', { className: 'czh-dialogNameRow' },
          h('span', { className: 'czh-label' }, t('nameLabel')),
          h('input', {
            className: 'czh-input',
            value: editingTemplate.name,
            onChange: event => setEditingTemplate({ ...editingTemplate, name: event.target.value }),
          })),
        h('textarea', {
          className: 'czh-text',
          value: editingTemplate.text,
          spellCheck: false,
          placeholder: t('textLabel'),
          onChange: event => setEditingTemplate({ ...editingTemplate, text: event.target.value }),
        }),
        h('div', { className: 'czh-dialogActions' },
          h('button', { type: 'button', className: 'czh-btn', disabled: busy, onClick: () => setEditingTemplate(null) }, t('cancel')),
          h('button', { type: 'button', className: 'czh-btn', 'data-emph': 'true', disabled: busy, onClick: saveTemplateDialog }, busy ? t('saving') : t('save')))))

      /* ── 收集全文编辑框（双击打开的弹窗） ── */
      const summaryDialog = summaryEdit === null ? null : h('div', {
        className: 'czh-overlay',
        onClick: event => { if (event.target === event.currentTarget && !summaryBusy) setSummaryEdit(null) },
      },
      h('div', { className: 'czh-dialog', role: 'dialog', 'aria-label': t('summaryDialogTitle') },
        h('div', { className: 'czh-dialogHead' },
          h('span', null, `${t('summaryDialogTitle')} · ${formatTime(summaryEdit.time)}`),
          h('button', {
            type: 'button',
            className: 'czh-dialogClose',
            'aria-label': t('cancel'),
            disabled: summaryBusy,
            onClick: () => setSummaryEdit(null),
          }, '×')),
        summaryEdit.loading
          ? h('div', { className: 'czh-note' }, t('summaryLoading'))
          : h('textarea', {
            className: 'czh-text',
            value: summaryEdit.text,
            spellCheck: false,
            onChange: event => setSummaryEdit({ ...summaryEdit, text: event.target.value, saved: false }),
          }),
        summaryEdit.error === '' ? null : h('div', { className: 'czh-note', 'data-error': 'true' }, summaryEdit.error),
        summaryEdit.saved ? h('div', { className: 'czh-note' }, t('summarySaved')) : null,
        h('div', { className: 'czh-dialogActions' },
          h('button', { type: 'button', className: 'czh-btn', disabled: summaryBusy, onClick: () => setSummaryEdit(null) }, t('cancel')),
          h('button', {
            type: 'button',
            className: 'czh-btn',
            'data-emph': 'true',
            disabled: summaryBusy || summaryEdit.loading,
            onClick: saveSummary,
          }, summaryBusy ? t('saving') : t('save')))))

      return h('div', { className: 'czh-page' },
        h('div', { className: 'czh-pageHead' },
          h('h1', { className: 'czh-title' }, t('title')),
          h('div', { className: 'czh-sub' }, t('description'))),
        h('div', { className: 'czh-tabs', role: 'tablist' },
          tabButton('templates', t('tabTemplates')),
          tabButton('collected', t('tabCollected')),
          tabButton('settings', t('tabSettings'))),
        page === 'templates' ? templatesPage : page === 'collected' ? collectedPage : settingsPage,
        templateDialog,
        summaryDialog)
    }

    /* ───────────────────── 会话级压缩设置（输入框右侧） ───────────────────── */

    const SESSION_API = '/compaction-zh/session'
    const SESSION_SET_API = '/compaction-zh/session/set'

    /** 会话压缩浮层的样式（类名前缀 czh-；所有颜色只用 DSH 主题 token）。 */
    const SESSION_STYLE_TEXT = [
      '.czh-chipWrap{position:relative;display:inline-flex;align-items:center}',
      '.czh-chip{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 4px 0 8px;border:0;border-radius:var(--dsw-radius-sm);' +
        'background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;cursor:pointer;' +
        'white-space:nowrap;transition:background .12s ease,color .12s ease}',
      '.czh-chip:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.czh-chip:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary))}',
      '.czh-chip[data-open="true"]{color:var(--dsw-alias-label-primary)}',
      '.czh-chipArrow{display:inline-flex;transition:transform .15s ease}',
      '.czh-chip[data-open="true"] .czh-chipArrow{transform:rotate(180deg)}',
      '.czh-menu{position:fixed;z-index:60;width:260px;box-sizing:border-box;padding:4px;border:0;border-radius:var(--dsw-radius-lg);' +
        'background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);' +
        '-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter);box-shadow:var(--dsw-elevation-prominent);' +
        'color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}',
      '.czh-head{padding:6px 8px 4px;font-size:11px;font-weight:500;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.czh-row{display:flex;align-items:center;gap:8px;min-height:34px;padding:6px 8px;box-sizing:border-box}',
      '.czh-label{flex:none;width:44px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}',
      '.czh-control{flex:1;min-width:0;box-sizing:border-box;height:28px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1);' +
        'border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);' +
        'font:inherit;font-size:13px;line-height:20px;outline:none}',
      '.czh-control:focus{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary))}',
      '.czh-hint{padding:0 8px 4px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.czh-note{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.czh-actions{display:flex;justify-content:flex-end;gap:4px;padding:4px 8px}',
      '.czh-btn{display:inline-flex;align-items:center;justify-content:center;height:28px;padding:0 8px;border:0;' +
        'border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;' +
        'font-size:13px;line-height:20px;cursor:pointer;white-space:nowrap}',
      '.czh-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.czh-btn:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary))}',
      '.czh-btn[data-emph="true"]{color:var(--dsw-alias-brand-primary);font-weight:600}',
      '.czh-btn:disabled{opacity:.45;cursor:default;background:transparent}',

      // 侧边栏主面板的样式
      '.czh-page{display:flex;flex-direction:column;gap:16px}',
      '.czh-pageHead{display:flex;flex-direction:column;gap:4px}',
      '.czh-title{margin:0;font-size:20px;line-height:28px;font-weight:600;letter-spacing:-.01em;color:var(--dsw-alias-label-primary)}',
      '.czh-sub{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.czh-section{display:flex;flex-direction:column;gap:6px}',
      '.czh-sectionHead{font-size:13px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary);padding:0 2px}',
      '.czh-card{display:flex;flex-direction:column;gap:8px;padding:12px;border:1px solid var(--dsw-alias-border-l1);' +
        'border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1)}',
      '.czh-field{display:flex;flex-direction:column;gap:4px}',
      '.czh-fieldHead{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.czh-fieldHead .czh-label{width:auto}',
      '.czh-select,.czh-input{box-sizing:border-box;height:28px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1);' +
        'border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);' +
        'font:inherit;font-size:13px;line-height:20px;outline:none}',
      '.czh-select{min-width:180px;flex:0 1 220px;cursor:pointer}',
      '.czh-input{width:100%}',
      '.czh-select:focus,.czh-input:focus{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary))}',
      '.czh-text{box-sizing:border-box;width:100%;height:240px;min-height:240px;margin:0;padding:8px 10px;' +
        'border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);' +
        'color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;' +
        'line-height:18px;white-space:pre-wrap;overflow:auto;resize:none}',
      '.czh-text[data-readonly="true"]{background:var(--dsw-alias-bg-layer-2)}',
      '.czh-checkRow{display:flex;flex-direction:column;gap:2px}',
      '.czh-check{display:inline-flex;align-items:center;gap:8px;min-height:28px;font-size:13px;line-height:20px;' +
        'color:var(--dsw-alias-label-primary);cursor:pointer}',
      '.czh-check input{margin:0;accent-color:var(--dsw-alias-brand-primary)}',
      '.czh-checkHint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);padding-left:26px}',
      '.czh-fields{display:flex;flex-direction:column;gap:8px}',
      '.czh-actionsBar{display:flex;align-items:center;gap:8px}',
      '.czh-digest{display:flex;flex-direction:column;gap:4px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);' +
        'border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base)}',
      '.czh-digestHead{display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px;line-height:20px}',
      '.czh-digestMeta{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.czh-digestBody{white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;' +
        'font-size:12px;line-height:18px;margin:4px 0 0;max-height:320px;overflow:auto}',
      '.czh-body{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}',
      '.czh-tabs{display:flex;gap:4px;border-bottom:1px solid var(--dsw-alias-border-l1);padding-bottom:4px}',
      '.czh-tab{display:inline-flex;align-items:center;height:28px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);' +
        'background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;cursor:pointer}',
      '.czh-tab:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.czh-tab[data-active="true"]{color:var(--dsw-alias-brand-primary);font-weight:600;background:var(--dsw-alias-interactive-bg-hover)}',
      '.czh-tab:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary))}',
      '.czh-tplItem{display:flex;flex-direction:column;gap:4px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);' +
        'border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);cursor:default;user-select:none}',
      '.czh-tplItem:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.czh-tplItem[data-default="true"]{border-color:var(--dsw-alias-brand-primary)}',
      '.czh-tplMain{display:flex;flex-direction:column;gap:2px}',
      '.czh-tplName{display:flex;align-items:center;gap:6px;font-size:13px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.czh-tag{flex:none;padding:1px 6px;border-radius:var(--dsw-radius-sm);font-size:11px;line-height:16px;font-weight:500;' +
        'color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}',
      '.czh-tplUsed{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}',
      '.czh-contextMenu{position:fixed;z-index:70;min-width:140px;box-sizing:border-box;padding:4px;border:0;' +
        'border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);' +
        '-webkit-backdrop-filter:var(--dsw-menu-backdrop-filter);box-shadow:var(--dsw-elevation-prominent)}',
      '.czh-menuItem{display:flex;align-items:center;width:100%;min-height:34px;padding:6px 8px;box-sizing:border-box;border:0;' +
        'border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;' +
        'font-size:13px;line-height:20px;text-align:left;cursor:pointer}',
      '.czh-menuItem:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.czh-menuItem:disabled{opacity:.45;cursor:default}',
      '.czh-overlay{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.42)}',
      '.czh-dialog{width:min(880px,calc(100vw - 64px));height:min(80vh,780px);max-height:calc(100vh - 48px);display:flex;flex-direction:column;gap:8px;' +
        'box-sizing:border-box;padding:12px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);' +
        'background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-primary)}',
      '.czh-dialogHead{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:14px;line-height:22px;' +
        'font-weight:600;padding:0 2px}',
      '.czh-dialogClose{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;' +
        'border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;' +
        'font-size:18px;line-height:20px;cursor:pointer}',
      '.czh-dialogClose:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.czh-dialogClose:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary))}',
      '.czh-dialogNameRow{display:flex;align-items:center;gap:8px}',
      '.czh-dialogNameRow .czh-label{flex:none;width:auto}',
      '.czh-dialog .czh-text{flex:1 1 auto;height:auto;min-height:220px;width:100%;box-sizing:border-box;padding:10px 12px;' +
        'border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);' +
        'color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;' +
        'line-height:18px;white-space:pre-wrap;overflow:auto;resize:none;outline:none}',
      '.czh-dialog .czh-text:focus{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary))}',
      '.czh-dialogActions{display:flex;justify-content:flex-end;gap:8px;padding-top:4px}',
      '.czh-divider{height:1px;background:var(--dsw-alias-border-l1)}',
      '.czh-note[data-error="true"]{color:var(--dsw-alias-state-error-primary)}',
      '.czh-digest{cursor:default;user-select:none}',
    ].join('')

    /**
     * 调宿主给会话级设置开的接口（GET；写操作带 x-dsh-client 头）。
     * @param {string} path - 接口路径。
     * @param {object} params - 查询参数。
     * @param {boolean} [write] - 是否写操作。
     * @returns {Promise<object>} 响应体。
     */
    async function sessionApi(path, params, write = false) {
      const url = new URL(path, document.baseURI)
      for (const [key, value] of Object.entries(params ?? {})) {
        if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
      }
      const headers = { accept: 'application/json' }
      if (write) headers['x-dsh-client'] = '1'
      const response = await fetch(url, { method: 'GET', credentials: 'same-origin', headers })
      let body
      try { body = await response.json() } catch { body = undefined }
      if (!response.ok || (body !== undefined && body !== null && body.ok === false)) {
        throw new Error(body?.reason !== undefined ? String(body.reason) : `HTTP ${response.status}`)
      }
      return body
    }

    /** 0.8 → 0.8；用来填进输入框。 */
    function ratioText(value) {
      return typeof value === 'number' && Number.isFinite(value) ? String(Math.round(value * 10000) / 10000) : ''
    }

    /** 0.8 → 80%。 */
    function percentText(value) {
      return typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value * 1000) / 10}%` : ''
    }

    /** 输入框右侧的「压缩」按钮 + 浮层：当前会话的模板、触发线、保留线。 */
    function SessionChip(props) {
      const t = props.t
      const [open, setOpen] = React.useState(false)
      const [info, setInfo] = React.useState(null)
      const [draft, setDraft] = React.useState({ templateId: '', thresholdRatio: '', retainRatio: '' })
      const [busy, setBusy] = React.useState(false)
      const [note, setNote] = React.useState('')
      const [pos, setPos] = React.useState(null)
      const alive = React.useRef(true)
      const sessionId = typeof props.sessionId === 'string'
        ? props.sessionId
        : (props.session?.id !== undefined ? String(props.session.id) : '')
      /** 当前会话 id（每次渲染更新）：异步返回时用来丢弃别的会话的结果。 */
      const sessionRef = React.useRef(sessionId)
      sessionRef.current = sessionId
      /** 请求序号：只认最后一次请求的返回。 */
      const loadSeq = React.useRef(0)
      /** 还没等宿主加载完会话时的短重试定时器。 */
      const retryTimers = React.useRef(new Set())

      /** 把接口返回的信息同时写进状态和草稿。 */
      const applyInfo = (next, wanted) => {
        if (!alive.current || wanted !== sessionRef.current) return
        setInfo({ ...next, __for: wanted })
        const state = next?.session ?? {}
        const inherited = typeof next?.effective?.templateId === 'string' ? next.effective.templateId : ''
        setDraft({
          // 会话没单独选过时，下拉直接显示当前生效（跟预设/全局走）的那条。
          templateId: typeof state.templateId === 'string' ? state.templateId : inherited,
          thresholdRatio: ratioText(state.thresholdRatio),
          retainRatio: ratioText(state.retainRatio),
        })
      }

      const load = React.useCallback((attempt = 0) => {
        if (sessionId === '') return Promise.resolve()
        const seq = ++loadSeq.current
        const wanted = sessionId
        return sessionApi(SESSION_API, { id: wanted }).then((next) => {
          // 迟到的旧请求 / 已经被新请求顶掉的返回，一律丢弃。
          if (!alive.current || wanted !== sessionRef.current || seq !== loadSeq.current) return
          // 宿主那边会话还没加载完：别把「全局默认模板」当这个会话的结果显示；隔一下再问。
          if (next === null || typeof next !== 'object' || next.sessionFound === false) {
            if (attempt < 8) {
              const timer = setTimeout(() => {
                retryTimers.current.delete(timer)
                if (wanted === sessionRef.current) void load(attempt + 1)
              }, 250)
              retryTimers.current.add(timer)
            }
            return
          }
          applyInfo(next, wanted)
        }).catch(() => {})
      }, [sessionId])

      React.useEffect(() => {
        alive.current = true
        setInfo(null)
        setDraft({ templateId: '', thresholdRatio: '', retainRatio: '' })
        setNote('')
        void load()
        const onFocus = () => { if (document.visibilityState === 'visible') void load() }
        window.addEventListener('focus', onFocus)
        return () => {
          alive.current = false
          window.removeEventListener('focus', onFocus)
          for (const timer of retryTimers.current) clearTimeout(timer)
          retryTimers.current.clear()
        }
      }, [load])

      // 只认「就是这个会话」的数据；切换会话的瞬间不拿上个会话的模板冒充。
      const shown = info !== null && info.__for === sessionId ? info : null
      const effective = shown?.effective ?? {}
      const defaults = shown?.defaults ?? {}
      const templates = Array.isArray(shown?.templates) ? shown.templates : []
      const chipTemplate = typeof effective.templateName === 'string' && effective.templateName.length > 0
        ? effective.templateName
        : t('sessionChip')
      const hasRatios = typeof effective.thresholdRatio === 'number' && typeof effective.retainRatio === 'number'

      /** 浮层外面的点击 / Esc 都要能把浮层收起来。 */
      const wrapRef = React.useRef(null)
      /** 贴着按钮上方定位；拿不到按钮就用右下角兜底坐标。 */
      const updatePos = () => {
        const el = wrapRef.current
        const width = 260
        const viewport = typeof window === 'undefined' ? 800 : window.innerWidth
        const fallbackLeft = Math.max(8, viewport - width - 16)
        if (el === null || el === undefined) { setPos({ left: fallbackLeft, bottom: 96 }); return }
        const rect = el.getBoundingClientRect()
        setPos({
          left: Math.max(8, Math.min(rect.right - width, viewport - width - 8)),
          bottom: Math.max(8, window.innerHeight - rect.top + 6),
        })
      }
      React.useEffect(() => {
        if (!open) return undefined
        const closeIfOutside = (event) => {
          const el = wrapRef.current
          if (el !== null && el !== undefined && !el.contains(event.target)) setOpen(false)
        }
        const onKey = (event) => { if (event.key === 'Escape') setOpen(false) }
        document.addEventListener('pointerdown', closeIfOutside, true)
        document.addEventListener('keydown', onKey, true)
        window.addEventListener('resize', updatePos)
        window.addEventListener('scroll', updatePos, true)
        return () => {
          document.removeEventListener('pointerdown', closeIfOutside, true)
          document.removeEventListener('keydown', onKey, true)
          window.removeEventListener('resize', updatePos)
          window.removeEventListener('scroll', updatePos, true)
        }
      }, [open])

      /** 保存当前浮层里的值（留空 = 用默认）。 */
      const save = () => {
        if (busy || sessionId === '') return
        const parseRatio = (text, label, allowOne) => {
          const raw = String(text ?? '').trim()
          if (raw === '') return { value: '' }
          const value = Number(raw)
          if (!Number.isFinite(value) || value <= 0 || value > 1 || (!allowOne && value >= 1)) {
            return { error: `${label}要填 0 到 1 之间的小数${allowOne ? '（例如 0.8）' : '（例如 0.16）'}` }
          }
          return { value: raw }
        }
        const threshold = parseRatio(draft.thresholdRatio, t('sessionThreshold'), true)
        if (threshold.error !== undefined) { setNote(threshold.error); return }
        const retain = parseRatio(draft.retainRatio, t('sessionRetain'), false)
        if (retain.error !== undefined) { setNote(retain.error); return }
        const thresholdValue = threshold.value === ''
          ? (typeof defaults.thresholdRatio === 'number' ? defaults.thresholdRatio : 0.8)
          : Number(threshold.value)
        if (retain.value !== '' && Number(retain.value) >= thresholdValue) {
          setNote(`${t('sessionRetain')} ${retain.value} 必须小于${t('sessionThreshold')} ${thresholdValue}`)
          return
        }
        setBusy(true)
        setNote('')
        // 会话没单独选过模板、下拉又停在当前生效那条上：不额外写覆盖（保持「跟预设/全局走」）。
        const hadOverride = typeof shown?.session?.templateId === 'string' && shown.session.templateId.length > 0
        const inherited = typeof effective.templateId === 'string' ? effective.templateId : ''
        const templateIdToSend = !hadOverride && draft.templateId === inherited ? '' : draft.templateId
        sessionApi(SESSION_SET_API, {
          id: sessionId,
          templateId: templateIdToSend,
          thresholdRatio: threshold.value,
          retainRatio: retain.value,
        }, true).then((res) => {
          if (!alive.current || sessionId !== sessionRef.current) return
          setBusy(false)
          const state = res?.session ?? {}
          const effectiveAfter = res?.effective ?? {}
          setDraft({
            templateId: typeof state.templateId === 'string'
              ? state.templateId
              : (typeof effectiveAfter.templateId === 'string' ? effectiveAfter.templateId : ''),
            thresholdRatio: ratioText(state.thresholdRatio),
            retainRatio: ratioText(state.retainRatio),
          })
          setInfo(prev => ({
            ...(prev ?? {}),
            __for: sessionId,
            session: state,
            ...(res?.effective === undefined ? {} : { effective: res.effective }),
          }))
          setNote(t('sessionSaved'))
        }).catch((error) => {
          if (!alive.current) return
          setBusy(false)
          setNote(error?.message !== undefined ? String(error.message) : String(error))
        })
      }

      /** 清掉这个会话的全部覆盖。 */
      const resetSession = () => {
        if (busy || sessionId === '') return
        setBusy(true)
        setNote('')
        sessionApi(SESSION_SET_API, { id: sessionId, reset: 1 }, true).then((res) => {
          if (!alive.current || sessionId !== sessionRef.current) return
          setBusy(false)
          const effectiveAfter = res?.effective ?? {}
          setDraft({
            templateId: typeof effectiveAfter.templateId === 'string' ? effectiveAfter.templateId : '',
            thresholdRatio: '',
            retainRatio: '',
          })
          setInfo(prev => ({
            ...(prev ?? {}),
            __for: sessionId,
            session: { templateId: null, thresholdRatio: null, retainRatio: null },
            ...(res?.effective === undefined ? {} : { effective: res.effective }),
          }))
          setNote(t('sessionResetDone'))
        }).catch((error) => {
          if (!alive.current) return
          setBusy(false)
          setNote(error?.message !== undefined ? String(error.message) : String(error))
        })
      }

      if (sessionId === '') return null

      return h('div', { ref: wrapRef, className: 'czh-chipWrap' },
        h('button', {
          type: 'button',
          className: 'czh-chip',
          'data-open': open ? 'true' : 'false',
          title: t('sessionChipTitle'),
          'aria-label': t('sessionChipTitle'),
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          onClick: () => {
            const next = !open
            if (next) updatePos()
            setOpen(next)
            if (next) { setNote(''); void load() }
          },
        },
        h('span', null, chipTemplate),
        h('span', { className: 'czh-chipArrow' },
          h('svg', {
            width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
            strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
          }, h('path', { d: 'M6 9l6 6 6-6' })))),
        open
          ? h('div', {
            className: 'czh-menu',
            role: 'dialog',
            'aria-label': t('sessionTitle'),
            style: pos === null ? { right: 16, bottom: 96 } : { left: pos.left, bottom: pos.bottom },
          },
          h('div', { className: 'czh-head' }, t('sessionTitle')),
          hasRatios
            ? h('div', { className: 'czh-hint' }, `${t('sessionEffective')}：${chipTemplate} · ${percentText(effective.thresholdRatio)} / ${percentText(effective.retainRatio)}`)
            : null,
          h('div', { className: 'czh-row' },
            h('span', { className: 'czh-label' }, t('sessionTemplate')),
            h('select', {
              className: 'czh-control',
              value: draft.templateId,
              disabled: busy,
              onChange: event => { setDraft({ ...draft, templateId: event.target.value }); setNote('') },
            },
            ...templates.map(item => h('option', { key: item.id, value: item.id }, item.name)))),
          h('div', { className: 'czh-row' },
            h('span', { className: 'czh-label' }, t('sessionThreshold')),
            h('input', {
              type: 'text', inputMode: 'decimal', className: 'czh-control',
              value: draft.thresholdRatio, disabled: busy, placeholder: ratioText(defaults.thresholdRatio),
              onChange: event => { setDraft({ ...draft, thresholdRatio: event.target.value }); setNote('') },
            })),
          h('div', { className: 'czh-row' },
            h('span', { className: 'czh-label' }, t('sessionRetain')),
            h('input', {
              type: 'text', inputMode: 'decimal', className: 'czh-control',
              value: draft.retainRatio, disabled: busy, placeholder: ratioText(defaults.retainRatio),
              onChange: event => { setDraft({ ...draft, retainRatio: event.target.value }); setNote('') },
            })),
          h('div', { className: 'czh-hint' }, t('sessionRatioHint')),
          note === '' ? null : h('div', { className: 'czh-hint' }, note),
          h('div', { className: 'czh-actions' },
            h('button', { type: 'button', className: 'czh-btn', disabled: busy, onClick: resetSession }, t('sessionReset')),
            h('button', { type: 'button', className: 'czh-btn', 'data-emph': 'true', disabled: busy, onClick: save }, busy ? t('saving') : t('sessionSave'))))
          : null)
    }

    /** 侧边栏图标的简化版 SVG（收纳/压缩样式）。 */
    function PanelIcon() {
      return h('svg', {
        width: 16,
        height: 16,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('path', { d: 'M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4' }),
        h('path', { d: 'M8 12h8' }))
    }

    /** 侧边栏主面板：原来设置页里那张表单，整页显示。 */
    function CompactionPage(props) {
      return h('div', {
        style: {
          boxSizing: 'border-box',
          height: '100%',
          overflowY: 'auto',
          background: 'var(--dsw-alias-bg-base)',
          color: 'var(--dsw-alias-label-primary)',
        },
      }, h('div', { style: { maxWidth: 780, margin: '0 auto', padding: '20px 24px 48px' } },
        h(CompactionCard, { form: props.form, t: props.t })))
    }

    const PANEL_ID = 'compaction-zh'

    const inject = ['slots', 'locale', 'configForms']

    /**
     * 挂上配置页。
     *
     * 主入口是「设置」页的 `settings.section`；顺手再挂一份到插件页的
     * `plugins.bundle.config`，两个入口同一张表单、同一份值。
     *
     * 不用 `configForms.whileServed` 包住注册：宿主早期还没把 namespace
     * 收进 describe 时，它会让卡片永远不出现；`configForms.get` 对任意 id
     * 都安全，状态会自己从 loading 变 ready。
     * @param {object} ctx - 浏览器插件上下文。
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'compaction-zh: dictionaries')
      ctx.effect(() => {
        const tag = document.createElement('style')
        tag.dataset.compactionZh = ''
        tag.textContent = SESSION_STYLE_TEXT
        document.head.appendChild(tag)
        return () => { tag.remove() }
      }, 'compaction-zh: styles')
      const t = ctx.locale.bind(NS)
      const form = ctx.configForms.get(FORM_NS)
      const injectProps = () => ({ form, t })

      // 主入口：左侧边栏的「压缩模板」面板（设置在设置页里不再放入口）。
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 45,
        label: () => t('title'),
        locale: NS,
      }, PanelIcon))

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        inject: injectProps,
      }, CompactionPage))

      // 输入框右侧：当前会话的压缩设置（模板 + 触发线 + 保留线）。
      ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
        name: 'conversation.input.right',
        id: PANEL_ID,
        order: 88,
        inject: () => ({ t }),
      }, SessionChip))

      // 插件页里的配置入口（次要入口）。
      ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config',
        key: BUNDLE,
        order: 60,
        label: () => t('title'),
        locale: NS,
        inject: injectProps,
      }, CompactionCard))
    }

    return { apply, inject }
  },
})
