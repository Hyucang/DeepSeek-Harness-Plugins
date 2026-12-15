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
      enabled: '启用自定义模板',
      enabledHint: '关掉后压缩照旧进行，只是指令换回官方的。',
      language: '语言',
      languageHint: '选「官方英文」等于不接管。',
      langZh: '中文模板',
      langEn: '官方英文',
      template: '模板',
      templateHint: '切换模板会立刻换成那份正文；要点「编辑」才能改，改完点「保存」。',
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
    }

    const en = {
      title: 'Compaction template',
      description: 'Compaction writes with the selected custom template; turn it off to use the official English one.',
      enabled: 'Use a custom template',
      enabledHint: 'Off keeps compaction running with the official instruction.',
      language: 'Language',
      languageHint: '"Official English" means this plugin does not take over.',
      langZh: 'Chinese template',
      langEn: 'Official English',
      template: 'Template',
      templateHint: 'Switching loads that template text; press Edit to change it, then Save.',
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
      const [openDigest, setOpenDigest] = React.useState(-1)
      const [editing, setEditing] = React.useState(false)
      const dirtyRef = React.useRef(false)

      const revision = snap.revision
      const status = snap.status

      // 宿主值变化时同步草稿；但用户正在改（dirty）时不能拿宿主值覆盖他。
      React.useEffect(() => {
        if (dirtyRef.current) return
        const value = snap.value !== null && typeof snap.value === 'object' ? snap.value : {}
        setDraft({ ...DEFAULTS, ...value })
        setNote(null)
      }, [revision, status])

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
      const changed = Object.keys(DEFAULTS).filter(key => JSON.stringify(draft[key]) !== JSON.stringify(accepted[key]))
      const disabled = !snap.writable || busy

      const templates = Array.isArray(draft.templates) ? draft.templates : []
      const active = templates.find(item => item.id === draft.activeTemplate) ?? templates[0]

      // 「这个模板被哪个预设用」：宿主侧把各预设的登记表同步进 instances，这里按当前选中的模板过滤。
      const presetRows = Array.isArray(accepted.instances) ? accepted.instances : []
      const activeId = active === undefined ? '' : active.id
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
        .filter(item => item !== null && typeof item === 'object' && item.templateId === activeId)
        .map(presetLabel)
        .filter(name => typeof name === 'string' && name.length > 0)))
      const usedByHint = usedByNames.length > 0
        ? `${t('usedBy')}${usedByNames.join('、')}`
        : (presetRows.length === 0 ? t('usedByUnknown') : t('usedByNone'))

      /**
       * 改一个字段（只改草稿，不动宿主）。
       * @param {string} key - 字段名。
       * @param {unknown} next - 新值。
       */
      const edit = (key, next) => {
        dirtyRef.current = true
        setDraft({ ...draft, [key]: next })
        setNote(null)
      }

      /**
       * 改当前模板的一个字段。
       * @param {'name'|'text'} key - 模板字段。
       * @param {string} next - 新值。
       */
      const editActive = (key, next) => {
        if (active === undefined) return
        edit('templates', templates.map(item => (item.id === active.id ? { ...item, [key]: next } : item)))
      }

      /** 新建一份空模板并切过去。 */
      const createTemplate = () => {
        const id = `t${Date.now().toString(36)}`
        const next = [...templates, { id, name: `新模板 ${templates.length + 1}`, text: '' }]
        dirtyRef.current = true
        setDraft({ ...draft, templates: next, activeTemplate: id })
        setNote(null)
      }

      /** 删掉当前模板（至少留一个）。 */
      const removeTemplate = () => {
        if (templates.length <= 1 || active === undefined) return
        const next = templates.filter(item => item.id !== active.id)
        dirtyRef.current = true
        setDraft({ ...draft, templates: next, activeTemplate: next[0].id })
        setNote(null)
      }

      /** 退出编辑态，把模板改动退回宿主已接受的值。 */
      const cancelTemplate = () => {
        const next = { ...draft, templates: accepted.templates ?? [], activeTemplate: accepted.activeTemplate ?? '' }
        setEditing(false)
        setDraft(next)
        dirtyRef.current = Object.keys(DEFAULTS).some(key => JSON.stringify(next[key]) !== JSON.stringify(accepted[key]))
        setNote(null)
      }

      /** 只提交模板相关的改动，然后退出编辑态。 */
      const saveTemplate = () => {
        const keys = ['templates', 'activeTemplate']
          .filter(key => JSON.stringify(draft[key]) !== JSON.stringify(accepted[key]))
        if (keys.length === 0) {
          setEditing(false)
          return
        }
        setBusy(true)
        const ops = keys.map(key => ({ op: 'set', path: [key], value: draft[key] }))
        Promise.resolve(form.mutate(ops)).then((ok) => {
          setBusy(false)
          if (ok) {
            const rest = Object.keys(DEFAULTS)
              .filter(key => !keys.includes(key) && JSON.stringify(draft[key]) !== JSON.stringify(accepted[key]))
            dirtyRef.current = rest.length > 0
            setEditing(false)
            setNote(t('saved'))
          } else {
            setNote(t('writeFailed'))
          }
        }).catch(() => {
          setBusy(false)
          setNote(t('writeFailed'))
        })
      }

      /** 提交全部改动。 */
      const save = () => {
        if (changed.length === 0) return
        setBusy(true)
        const ops = changed.map(key => ({ op: 'set', path: [key], value: draft[key] }))
        // 不传 revision：纪要同步会推动 revision，用最新的一份更稳。
        Promise.resolve(form.mutate(ops)).then((ok) => {
          setBusy(false)
          dirtyRef.current = false
          setEditing(false)
          setNote(ok ? t('saved') : t('writeFailed'))
        }).catch(() => {
          setBusy(false)
          setNote(t('writeFailed'))
        })
      }

      /** 把草稿恢复成默认值，仍需点保存才写回。 */
      const reset = () => {
        dirtyRef.current = false
        setDraft({ ...DEFAULTS, templates: accepted.templates ?? [] })
        setNote(t('dirty'))
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 16, padding: '4px 0' } },
        h('div', { style: hintStyle }, t('description')),

        h(Row, { hint: t('enabledHint') },
          h(Check, {
            checked: draft.enabled !== false,
            disabled,
            text: t('enabled'),
            onChange: next => { edit('enabled', next) },
          })),

        h('div', { style: rowStyle },
          h('div', { style: { ...fieldStyle, alignItems: 'center' } },
            h('span', { style: labelStyle }, t('template')),
            h('select', {
              value: active === undefined ? '' : active.id,
              disabled: disabled || editing,
              style: { ...inputStyle, flex: '0 0 220px', cursor: disabled ? 'default' : 'pointer' },
              onChange: event => { edit('activeTemplate', event.target.value) },
            }, templates.map(item => h('option', { key: item.id, value: item.id }, item.name))),
            editing
              ? h('button', { type: 'button', style: smallButtonStyle, disabled, onClick: saveTemplate }, t('save'))
              : h('button', { type: 'button', style: smallButtonStyle, disabled, onClick: () => { setEditing(true) } }, t('edit')),
            editing
              ? h('button', { type: 'button', style: smallButtonStyle, disabled, onClick: cancelTemplate }, t('cancel'))
              : h('button', { type: 'button', style: smallButtonStyle, disabled, onClick: createTemplate }, t('newTemplate')),
            h('button', {
              type: 'button',
              style: smallButtonStyle,
              disabled: disabled || !editing || templates.length <= 1,
              onClick: removeTemplate,
            }, t('deleteTemplate'))),
          h('div', { style: hintStyle }, t('templateHint')),
          h('div', { style: hintStyle }, usedByHint)),

        h('div', { style: rowStyle },
          h('div', { style: labelStyle }, t('textLabel')),
          editing
            ? h('textarea', {
              style: textareaStyle,
              value: active === undefined || typeof active.text !== 'string' ? '' : active.text,
              disabled: disabled || active === undefined,
              spellCheck: false,
              onChange: event => { editActive('text', event.target.value) },
            })
            : h('pre', { style: previewStyle },
              active === undefined || typeof active.text !== 'string' ? '' : active.text),
          h('div', { style: hintStyle }, t('textHint'))),

        h(Row, { hint: t('templateFileHint') },
          h('input', {
            type: 'text',
            style: inputStyle,
            value: typeof draft.templateFile === 'string' ? draft.templateFile : '',
            disabled,
            placeholder: 'templates/compact-zh.md',
            onChange: event => { edit('templateFile', event.target.value) },
          })),

        h(Row, { hint: t('collectHint') },
          h(Check, {
            checked: draft.collect !== false,
            disabled,
            text: t('collect'),
            onChange: next => { edit('collect', next) },
          })),

        h(Row, { hint: t('fallbackHint') },
          h(Check, {
            checked: draft.fallbackToOfficial !== false,
            disabled,
            text: t('fallback'),
            onChange: next => { edit('fallbackToOfficial', next) },
          })),

        h(Row, { hint: t('logHint') },
          h(Check, {
            checked: draft.log !== false,
            disabled,
            text: t('log'),
            onChange: next => { edit('log', next) },
          })),

        h(Row, { hint: t('verboseHint') },
          h(Check, {
            checked: draft.verbose !== false,
            disabled,
            text: t('verbose'),
            onChange: next => { edit('verbose', next) },
          })),

        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
          h('button', {
            type: 'button',
            style: buttonStyle,
            disabled: disabled || changed.length === 0,
            onClick: save,
          }, busy ? t('saving') : t('save')),
          h('button', { type: 'button', style: buttonStyle, disabled, onClick: reset }, t('reset')),
          h('span', { style: hintStyle },
            note !== null ? note : (changed.length > 0 ? t('dirty') : ''))),

        h('div', { style: { borderTop: '1px solid rgba(128,128,128,.25)', paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 8 } },
          h('div', { style: labelStyle }, t('recent')),
          collected.length === 0
            ? h('div', { style: hintStyle }, t('recentEmpty'))
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              collected.map((item, index) => {
                const head = h('div', {
                  key: 'head',
                  style: { ...fieldStyle, cursor: 'pointer' },
                  onClick: () => { setOpenDigest(openDigest === index ? -1 : index) },
                },
                h('span', { style: { ...labelStyle, flex: '1 1 auto' } },
                  `${formatTime(item.time)} · ${String(item.session ?? '').slice(-8) || '会话'}`),
                h('span', { style: hintStyle }, `${String(item.chars ?? 0)} ${t('chars')}`))
                const body = openDigest === index
                  ? h('pre', {
                    key: 'body',
                    style: {
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                      fontSize: 12,
                      lineHeight: '18px',
                      margin: '8px 0 0',
                      maxHeight: 320,
                      overflow: 'auto',
                    },
                  }, String(item.text ?? ''))
                  : null
                return h('div', {
                  key: `${item.time}-${String(index)}`,
                  style: { border: '1px solid rgba(128,128,128,.28)', borderRadius: 8, padding: '8px 10px' },
                }, head, body)
              }))))
    }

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
      const t = ctx.locale.bind(NS)
      const form = ctx.configForms.get(FORM_NS)
      const injectProps = () => ({ form, t })

      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'compaction-zh',
        order: 60,
        label: () => t('title'),
        locale: NS,
        inject: injectProps,
      }, CompactionCard))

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
