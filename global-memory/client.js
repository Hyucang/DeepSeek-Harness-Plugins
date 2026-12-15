/**
 * 全局记忆 —— 浏览器半侧：在「设置」页加一节「全局记忆」，实时显示此刻会注入什么。
 *
 * 数据全部来自宿主侧注册的 GET 路由 `/global-memory/preview`：
 * 那里用和注入完全相同的清洗、拼接、截断函数重算一遍，所以这里看到的
 * 就是模型每步真正收到的那段文本，不是另做的一份预览。
 *
 * 页面只读：不改配置、不写记忆。刷新靠轮询（默认 2 秒），停掉轮询就不发请求。
 */

window.__ModuleLoader__.load({
  id: '@local/global-memory',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    /** 设置页里的文案命名空间。 */
    const NS = 'settings.globalMemory'
    /** 宿主侧的数据路由，只支持 GET。 */
    const PREVIEW_ROUTE = '/global-memory/preview'
    /** 轮询间隔。记忆文件改动是秒级生效，2 秒足够，也不必更勤。 */
    const POLL_MS = 2000

    const zh = {
      title: '全局记忆',
      description: '这里显示的就是模型每一步真正收到的那段文本。改完记忆文件，下面会自动跟着变。',
      refresh: '刷新',
      refreshing: '刷新中…',
      autoRefresh: '自动刷新',
      autoRefreshHint: '每 2 秒拉一次，改成只看一次就关掉。',
      empty: '记忆目录里没有可注入的内容。',
      missing: '记忆目录不存在（插件没找到文件，注入为空）。',
      failed: '读取失败：',
      files: '个文件',
      injected: '已注入',
      dropped: '超出预算',
      partial: '只进了前段',
      truncated: '有 {n} 个文件超出预算，没进提示词',
      bytes: '字节',
      limit: '上限',
      updated: '更新于',
      order: '段位置',
      dir: '目录',
      content: '注入内容',
      loading: '正在读取…',
      chars: '字',
      hint: '标题「### 相对路径」是插件加的；frontmatter、正文首个 H1、[rule] 与 #标签 已经被去掉。',
    }

    const en = {
      title: 'Global memory',
      description: 'This is the exact text the model receives every step. Edit a memory file and it updates on its own.',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      autoRefresh: 'Auto refresh',
      autoRefreshHint: 'Pulls once every 2 seconds; turn off to look without polling.',
      empty: 'The memory folder has nothing to inject.',
      missing: 'The memory folder does not exist (injecting an empty section).',
      failed: 'Read failed: ',
      files: 'files',
      injected: 'injected',
      dropped: 'over budget',
      partial: 'first part only',
      truncated: '{n} file(s) did not fit and were left out',
      bytes: 'bytes',
      limit: 'limit',
      updated: 'updated',
      order: 'order',
      dir: 'folder',
      content: 'Injected text',
      loading: 'Reading…',
      chars: 'chars',
      hint: 'The "### relative/path" headings are added by the plugin; frontmatter, the first H1, [rule] markers and #tags are already stripped.',
    }

    const hintStyle = { fontSize: 12, opacity: 0.62, lineHeight: '18px' }
    const labelStyle = { fontSize: 13, fontWeight: 500, lineHeight: '20px' }
    const boxStyle = { border: '1px solid rgba(128,128,128,.28)', borderRadius: 8, padding: '10px 12px' }

    function formatBytes(value) {
      const n = Number(value) || 0
      return n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`
    }

    function formatClock(iso) {
      if (typeof iso !== 'string' || iso === '') return '—'
      const at = new Date(iso)
      if (Number.isNaN(at.getTime())) return '—'
      return at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    }

    function Chip({ children }) {
      return h('span', {
        style: {
          display: 'inline-block',
          padding: '2px 8px',
          borderRadius: 999,
          border: '1px solid rgba(128,128,128,.35)',
          fontSize: 12,
          lineHeight: '18px',
        },
      }, children)
    }

    function GlobalMemoryPanel(props) {
      const t = props.t
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const [auto, setAuto] = useState(true)

      const load = useCallback(async () => {
        setBusy(true)
        try {
          const response = await fetch(PREVIEW_ROUTE, {
            headers: { accept: 'application/json' },
            cache: 'no-store',
            credentials: 'same-origin',
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const body = await response.json()
          if (body && body.ok === false) throw new Error(String(body.reason || 'unknown'))
          setData(body)
          setError('')
        } catch (failure) {
          setError(String((failure && failure.message) || failure))
        } finally {
          setBusy(false)
        }
      }, [])

      useEffect(() => {
        load()
      }, [load])

      useEffect(() => {
        if (!auto) return undefined
        const timer = setInterval(load, POLL_MS)
        return () => clearInterval(timer)
      }, [auto, load])

      const files = (data && Array.isArray(data.files)) ? data.files : []
      const maxBytes = data ? data.maxBytes : 0
      const used = data ? data.bytes : 0
      const percent = maxBytes > 0 ? Math.min(100, Math.round((used / maxBytes) * 100)) : 0
      const text = data && typeof data.text === 'string' ? data.text : ''

      const header = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' } },
          h('div', { style: { fontSize: 15, fontWeight: 600, lineHeight: '22px' } }, t('title')),
          h('span', { style: hintStyle }, data ? `${files.length} ${t('files')} · ${formatBytes(used)} / ${formatBytes(maxBytes)}` : t('loading'))),
        h('div', { style: hintStyle }, t('description')))

      const actions = h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
        h('button', {
          type: 'button',
          onClick: load,
          disabled: busy,
          style: {
            padding: '4px 12px',
            borderRadius: 6,
            border: '1px solid rgba(128,128,128,.4)',
            background: 'transparent',
            color: 'inherit',
            fontSize: 12,
            lineHeight: '18px',
            cursor: busy ? 'default' : 'pointer',
            opacity: busy ? 0.6 : 1,
          },
        }, busy ? t('refreshing') : t('refresh')),
        h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': auto ? 'true' : 'false',
          onClick: () => setAuto((value) => !value),
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 10px 4px 4px',
            borderRadius: 999,
            border: '1px solid rgba(128,128,128,.4)',
            background: 'transparent',
            color: 'inherit',
            fontSize: 12,
            lineHeight: '18px',
            cursor: 'pointer',
          },
        },
        h('span', {
          style: {
            width: 26,
            height: 16,
            borderRadius: 999,
            background: auto ? 'rgba(64,150,255,.75)' : 'rgba(128,128,128,.35)',
            position: 'relative',
            display: 'inline-block',
          },
        }, h('span', {
          style: {
            position: 'absolute',
            top: 2,
            left: auto ? 12 : 2,
            width: 12,
            height: 12,
            borderRadius: 999,
            background: '#fff',
          },
        })),
        t('autoRefresh')),
        h('span', { style: hintStyle }, t('autoRefreshHint')))

      const stats = h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
        h(Chip, null, `${used} ${t('bytes')} · ${percent}%`),
        h(Chip, null, `${t('limit')} ${maxBytes} B`),
        h(Chip, null, `${t('updated')} ${formatClock(data && data.at)}`),
        data && data.truncated
          ? h('span', {
            style: {
              fontSize: 12,
              lineHeight: '18px',
              padding: '2px 8px',
              borderRadius: 999,
              border: '1px solid rgba(230,150,60,.6)',
              color: 'rgb(214,138,45)',
            },
          }, String(t('truncated')).replace('{n}', String(data.dropped)))
          : null)

      const fileList = files.length === 0
        ? h('div', { style: hintStyle }, data && data.missing ? t('missing') : t('empty'))
        : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          files.map((file) => h('div', {
            key: file.rel,
            style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' },
          },
          h('span', {
            style: {
              width: 6,
              height: 6,
              borderRadius: 999,
              flex: '0 0 auto',
              background: file.included ? 'rgba(70,170,110,.9)' : 'rgba(200,120,60,.9)',
            },
          }),
          h('span', { style: { ...labelStyle, fontWeight: 400 } }, file.rel),
          h('span', { style: hintStyle }, formatBytes(file.bytes)),
          h('span', { style: { ...hintStyle, opacity: 0.75 } },
            file.included ? (file.partial ? t('partial') : t('injected')) : t('dropped')))))

      const body = text === ''
        ? h('div', {
          style: { ...boxStyle, ...hintStyle },
        }, data && data.missing ? t('missing') : t('empty'))
        : h('pre', {
          style: {
            ...boxStyle,
            margin: 0,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            fontSize: 12,
            lineHeight: '18px',
            maxHeight: '58vh',
            overflow: 'auto',
          },
        }, text)

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, padding: '4px 2px 8px' } },
        header,
        actions,
        stats,
        error !== '' ? h('div', {
          style: {
            ...boxStyle,
            borderColor: 'rgba(220,110,90,.5)',
            color: 'rgb(214,100,80)',
            fontSize: 12,
            lineHeight: '18px',
          },
        }, `${t('failed')}${error}`) : null,
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('div', { style: labelStyle }, t('content')),
          body),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          h('div', { style: labelStyle }, data ? `${t('dir')}：${data.dir}` : t('dir')),
          fileList,
          h('div', { style: hintStyle }, t('hint'))))
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'global-memory: dictionaries')
      const t = ctx.locale.bind(NS)

      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'global-memory',
        order: 65,
        label: () => t('title'),
        locale: NS,
        inject: () => ({ t }),
      }, GlobalMemoryPanel))
    }

    return { inject: ['slots', 'locale'], apply }
  },
})
