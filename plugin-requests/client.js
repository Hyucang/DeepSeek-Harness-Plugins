/**
 * 插件需求箱 —— Client half。
 *
 * 侧边栏「插件需求箱」整页：
 *   - 首页按插件列出（中文名、图标与插件管理页一致），点进去看这个插件的记录；
 *   - 每条记录只有一个正文编辑区（普通正文字体）：点一下直接进入编辑，回车保存、Shift+回车换行；
 *   - 加图片会在光标处插入 ［图N］ 标记（和图片锚点一样），缩略图标「图N」，删图会重排；
 *   - 点空白处收起编辑；有未保存修改时弹窗问要不要保存；
 *   - 默认会话按插件各自设置；每条记录旁「发送」：有默认会话直接发，没有就弹出会话选择；
 *     也可以新建会话（内容带进新会话输入框）、发送成功后自动标「处理中」。
 */
window.__ModuleLoader__.load({
  id: '@local/plugin-requests',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo, useRef } = React

    const PANEL_ID = 'plugin-requests'
    const PANEL_TITLE = '插件需求箱'
    const NEW_PLUGIN_ID = '__new__'
    const NEW_PLUGIN_LABEL = '新想法'
    const KIND_OPTIONS = [
      { value: 'feature', label: '新功能' },
      { value: 'bug', label: '问题' },
      { value: 'improve', label: '优化' },
    ]
    const NEW_KIND_OPTIONS = [
      { value: 'new-plugin', label: '新插件' },
      { value: 'new-idea', label: '新想法' },
      { value: 'todo', label: '待办' },
    ]
    const KIND_LABEL = {
      feature: '新功能',
      bug: '问题',
      improve: '优化',
      'new-plugin': '新插件',
      'new-idea': '新想法',
      todo: '待办',
    }

    function kindOptionsFor(pluginId) {
      return pluginId === NEW_PLUGIN_ID ? NEW_KIND_OPTIONS : KIND_OPTIONS
    }

    function defaultKindFor(pluginId) {
      return pluginId === NEW_PLUGIN_ID ? 'new-idea' : 'feature'
    }

    function kindClassName(kind) {
      if (kind === 'bug') return 'pr-kindBug'
      if (kind === 'improve') return 'pr-kindImprove'
      if (kind === 'new-plugin') return 'pr-kindNewPlugin'
      if (kind === 'new-idea') return 'pr-kindNewIdea'
      if (kind === 'todo') return 'pr-kindTodo'
      return 'pr-kindFeature'
    }
    const STATUS_OPTIONS = [
      { value: 'todo', label: '待处理' },
      { value: 'doing', label: '处理中' },
      { value: 'done', label: '已完成' },
      { value: 'dropped', label: '不做' },
    ]
    const STATUS_LABEL = { todo: '待处理', doing: '处理中', done: '已完成', dropped: '不做' }
    const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
    const MAX_IMAGE_BYTES = 10 * 1024 * 1024
    const MAX_IMAGES = 12

    const services = { uiWorkspace: undefined }

    const CSS = `
.pr-page{box-sizing:border-box;height:100%;overflow:auto;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2937);font-size:13px;line-height:20px;-webkit-font-smoothing:antialiased}
.pr-shell{box-sizing:border-box;width:100%;max-width:820px;margin:0 auto;padding:26px 26px 64px}
.pr-head{display:flex;align-items:flex-start;gap:12px;justify-content:space-between;flex-wrap:wrap}
.pr-title{margin:0;font-size:20px;line-height:28px;font-weight:650;letter-spacing:-.01em}
.pr-sub{margin-top:2px;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);font-variant-numeric:tabular-nums}
.pr-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end}
.pr-btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.12));background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2937);font:inherit;font-size:12px;cursor:pointer;transition:background .12s ease,border-color .12s ease;white-space:nowrap}
.pr-btn:hover{background:var(--dsw-alias-bg-layer-2,#f3f4f6)}
.pr-btn[disabled]{opacity:.5;cursor:default}
.pr-btnPrimary{background:var(--dsw-alias-brand-primary,#2563eb);border-color:transparent;color:#fff;font-weight:600}
.pr-btnPrimary:hover{background:var(--dsw-alias-brand-primary,#2563eb);filter:brightness(1.05)}
.pr-btnDanger{color:#b91c1c;border-color:rgba(185,28,28,.25)}
.pr-btnDanger:hover{background:rgba(185,28,28,.06)}
.pr-btnSend{background:#e0f2fe;border-color:rgba(37,99,235,.25);color:#0369a1;font-weight:600}
.pr-btnSend:hover{background:#bae6fd}
.pr-miniBtn{display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 9px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.1));background:var(--dsw-alias-bg-layer-2,#f7f8fa);color:var(--dsw-alias-label-secondary,#4b5563);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.pr-miniBtn:hover{color:#2563eb;border-color:rgba(37,99,235,.3);background:#eff6ff}
.pr-search{width:100%;height:34px;margin-top:14px;padding:0 12px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.12));background:var(--dsw-alias-bg-layer-1,#fff);color:inherit;font:inherit;font-size:12px;outline:none;box-sizing:border-box}
.pr-search:focus{border-color:var(--dsw-alias-brand-primary,#2563eb);box-shadow:0 0 0 2px rgba(37,99,235,.12)}
.pr-error{margin-top:12px;padding:8px 12px;border-radius:8px;background:rgba(220,38,38,.08);color:#b91c1c;font-size:12px}
.pr-note{margin-top:12px;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280)}
.pr-loading{padding:30px 0;text-align:center;color:var(--dsw-alias-label-secondary,#6b7280);font-size:12px}
.pr-empty{padding:30px 0;text-align:center;color:var(--dsw-alias-label-secondary,#6b7280);font-size:13px}
.pr-groupList{margin-top:16px;display:flex;flex-direction:column;gap:6px}
.pr-group{display:flex;align-items:center;gap:12px;width:100%;text-align:left;padding:11px 14px;border-radius:11px;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.09));background:var(--dsw-alias-bg-layer-1,#fff);cursor:pointer;font:inherit;color:inherit;box-sizing:border-box;transition:background .12s ease,border-color .12s ease,box-shadow .12s ease}
.pr-group:hover{background:var(--dsw-alias-bg-layer-2,#f7f8fa);border-color:rgba(37,99,235,.28);box-shadow:0 2px 8px rgba(37,99,235,.07)}
.pr-groupIcon{flex:none;width:32px;height:32px;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#e0f2fe,#eef2ff);color:#2563eb;overflow:hidden}
.pr-groupIconImg{width:24px;height:24px;object-fit:contain;display:block;border-radius:5px}
.pr-groupMain{display:block;flex:1;min-width:0}
.pr-groupName{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13px;font-weight:600}
.pr-groupDesc{display:block;margin-top:1px;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pr-badge{display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:999px;font-size:11px;font-weight:600;line-height:18px}
.pr-badgeSelf{background:#e0f2fe;color:#0369a1}
.pr-badgeExt{background:#f3e8ff;color:#7e22ce}
.pr-count{flex:none;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);white-space:nowrap}
.pr-countHot{color:#b45309;font-weight:600}
.pr-chevron{flex:none;color:#9ca3af;display:inline-flex}
.pr-back{border:0;background:0;font:inherit;font-size:12px;color:var(--dsw-alias-label-secondary,#4b5563);cursor:pointer;padding:2px 8px 2px 0;display:inline-flex;align-items:center;gap:4px;margin-top:10px}
.pr-back:hover{color:#2563eb}
.pr-detailHead{margin-top:6px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pr-detailTitle{margin:0;font-size:18px;font-weight:650;line-height:26px}
.pr-detailDesc{margin-top:2px;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280)}
.pr-defaultRow{margin-top:8px;display:flex;align-items:center;gap:4px;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280);flex-wrap:wrap}
.pr-defaultBtn{border:0;background:0;padding:0;font:inherit;font-size:12px;color:#2563eb;cursor:pointer;text-decoration:underline dotted;text-underline-offset:2px}
.pr-addBox{margin-top:14px;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.1));background:var(--dsw-alias-bg-layer-1,#fff);border-radius:11px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;transition:border-color .12s ease,box-shadow .12s ease}
.pr-addBox:focus-within{border-color:rgba(37,99,235,.55);box-shadow:0 0 0 3px rgba(37,99,235,.08)}
.pr-addTop{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pr-select{height:26px;padding:0 7px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.12));background:var(--dsw-alias-bg-layer-2,#f7f8fa);color:inherit;font:inherit;font-size:12px;outline:none;cursor:pointer}
.pr-editArea{display:block;width:100%;box-sizing:border-box;min-height:52px;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.12));background:var(--dsw-alias-bg-layer-2,#f7f8fa);color:inherit;font:inherit;font-size:13px;font-weight:400;line-height:20px;outline:none;resize:vertical;white-space:pre-wrap}
.pr-editArea:focus{border-color:var(--dsw-alias-brand-primary,#2563eb);background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 0 0 2px rgba(37,99,235,.1)}
.pr-editArea::placeholder{color:var(--dsw-alias-label-secondary,#9ca3af)}
.pr-addArea{min-height:44px}
.pr-rowBetween{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.pr-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary,#4b5563);cursor:pointer;user-select:none}
.pr-thumbs{display:flex;flex-wrap:wrap;gap:8px;margin-top:2px}
.pr-thumbWrap{position:relative;display:inline-flex}
.pr-thumb{width:64px;height:64px;object-fit:cover;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.12));background:var(--dsw-alias-bg-layer-2,#f7f8fa);display:block}
.pr-thumbLink{display:inline-flex;border-radius:8px}
.pr-thumbRemove{position:absolute;top:-6px;right:-6px;width:18px;height:18px;border-radius:999px;border:0;background:#475569;color:#fff;font-size:12px;line-height:16px;cursor:pointer;padding:0;display:inline-flex;align-items:center;justify-content:center}
.pr-thumbRemove:hover{background:#1f2937}
.pr-thumbNum{position:absolute;left:3px;bottom:3px;padding:0 5px;border-radius:5px;background:rgba(15,23,42,.66);color:#fff;font-size:10px;line-height:15px;pointer-events:none}
.pr-leaveText{margin-top:10px;font-size:13px;line-height:20px}
.pr-section{margin-top:18px}
.pr-sectionHead{display:flex;align-items:center;gap:8px;margin-bottom:4px}
.pr-sectionTitle{font-size:12px;font-weight:700;color:var(--dsw-alias-label-secondary,#6b7280);letter-spacing:.03em}
.pr-sectionCount{font-size:11px;color:var(--dsw-alias-label-secondary,#9ca3af);font-variant-numeric:tabular-nums}
.pr-rule{height:1px;flex:1;background:var(--dsw-alias-border-l2,rgba(15,23,42,.08))}
.pr-item{border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.09));background:var(--dsw-alias-bg-layer-1,#fff);border-radius:11px;padding:10px 12px;margin-top:7px;transition:border-color .12s ease,box-shadow .12s ease}
.pr-item:hover{border-color:rgba(37,99,235,.22);box-shadow:0 2px 8px rgba(37,99,235,.06)}
.pr-itemDone .pr-itemContent{color:var(--dsw-alias-label-secondary,#9ca3af);text-decoration:line-through}
.pr-itemMain{display:flex;align-items:flex-start;gap:9px;flex-wrap:wrap}
.pr-itemBody{flex:1 1 200px;min-width:0}
.pr-itemTitleRow{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.pr-id{font-size:11px;color:#9ca3af;flex:none}
.pr-kindBadge{display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:999px;font-size:11px;font-weight:600}
.pr-kindFeature{background:#e0f2fe;color:#0369a1}
.pr-kindBug{background:#fee2e2;color:#b91c1c}
.pr-kindImprove{background:#ede9fe;color:#6d28d9}
.pr-kindNewPlugin{background:#dcfce7;color:#166534}
.pr-kindNewIdea{background:#fef3c7;color:#b45309}
.pr-kindTodo{background:#e2e8f0;color:#334155}
.pr-star{color:#d97706}
.pr-itemContent{margin-top:4px;font-size:13px;font-weight:400;line-height:20px;white-space:pre-wrap;word-break:break-word;color:inherit}
.pr-itemMeta{margin-top:4px;font-size:11px;color:var(--dsw-alias-label-secondary,#9ca3af)}
.pr-itemTools{flex:none;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.pr-toggle{min-width:26px;height:24px;border-radius:7px;border:1px solid transparent;background:0;color:var(--dsw-alias-label-secondary,#6b7280);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;font:inherit;font-size:11px;padding:0 5px}
.pr-toggle:hover{background:var(--dsw-alias-bg-layer-2,#f3f4f6);color:#2563eb}
.pr-statusSelect{height:24px;padding:0 6px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.12));background:var(--dsw-alias-bg-layer-2,#f7f8fa);color:inherit;font:inherit;font-size:11px;cursor:pointer;outline:none}
.pr-editor{margin-top:10px;padding-top:10px;border-top:1px dashed var(--dsw-alias-border-l2,rgba(15,23,42,.12));display:flex;flex-direction:column;gap:8px}
.pr-editorActions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.pr-editorHint{font-size:11px;color:var(--dsw-alias-label-secondary,#9ca3af)}
.pr-spacer{flex:1}
.pr-modalMask{position:fixed;left:0;top:0;right:0;bottom:0;z-index:60;background:rgba(15,23,42,.28);display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}
.pr-modal{width:min(680px,100%);max-height:86vh;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,#fff);border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.1));border-radius:14px;box-shadow:0 18px 48px rgba(15,23,42,.18);padding:16px 18px;box-sizing:border-box}
.pr-modalNarrow{width:min(560px,100%)}
.pr-modalHead{display:flex;align-items:center;justify-content:space-between;gap:10px}
.pr-modalTitle{margin:0;font-size:15px;font-weight:650}
.pr-modalHint{margin-top:4px;font-size:12px;color:var(--dsw-alias-label-secondary,#6b7280)}
.pr-modalActions{display:flex;gap:8px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap}
.pr-sessionList{margin-top:12px;overflow:auto;display:flex;flex-direction:column;gap:12px}
.pr-sessionGroupName{font-size:12px;font-weight:700;color:var(--dsw-alias-label-secondary,#6b7280);margin-bottom:4px}
.pr-sessionRow{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(15,23,42,.09));background:var(--dsw-alias-bg-layer-1,#fff);margin-top:5px}
.pr-sessionMain{flex:1;min-width:0;display:flex;flex-direction:column}
.pr-sessionTitle{font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pr-sessionMeta{font-size:11px;color:var(--dsw-alias-label-secondary,#9ca3af);margin-top:2px}
.pr-sessionActions{flex:none;display:flex;gap:6px;align-items:center}
.pr-toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:70;padding:8px 14px;border-radius:999px;background:#1f2937;color:#fff;font-size:12px;box-shadow:0 6px 20px rgba(15,23,42,.25);white-space:nowrap}
.pr-toastErr{background:#b91c1c}
`

    function svgIcon(props, ...children) {
      return h(
        'svg',
        {
          width: 15,
          height: 15,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.9,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          ...props,
        },
        ...children,
      )
    }

    function pad2(value) {
      return String(value).padStart(2, '0')
    }

    function formatDate(ms) {
      const date = new Date(Number(ms) || 0)
      if (Number.isNaN(date.getTime())) return ''
      return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
    }

    function imageUrl(image) {
      return `/plugin-requests/image?file=${encodeURIComponent(image.file)}`
    }

    // 与「图片锚点」同一套标记写法：全角括号 ［图N］，正文里能看出第几张。
    const MARKER_RE = /［图(\d+)］/g
    const markerOf = (n) => `［图${n}］`

    function maxAnchorIndex(text) {
      const src = String(text ?? '')
      let max = 0
      MARKER_RE.lastIndex = 0
      let hit
      while ((hit = MARKER_RE.exec(src)) !== null) {
        const n = Number(hit[1])
        if (Number.isFinite(n) && n > max) max = n
      }
      return max
    }

    /** 删掉指定编号标记，剩下的按正文出现顺序重新编号成 1..k；order[新编号-1]=旧编号。 */
    function rewriteMarkers(text, removeNumber) {
      const src = String(text ?? '')
      let next = src
      const marker = markerOf(removeNumber)
      const at = next.indexOf(marker)
      if (at !== -1) next = next.slice(0, at) + next.slice(at + marker.length)
      const order = []
      next = next.replace(MARKER_RE, (_m, digits) => {
        order.push(Number(digits))
        return markerOf(order.length)
      })
      return { text: next, order }
    }

    function pluginDisplayName(pluginId, pluginMap) {
      if (pluginId === NEW_PLUGIN_ID) return NEW_PLUGIN_LABEL
      const plugin = pluginMap.get(pluginId)
      if (plugin === undefined) return pluginId
      return plugin.title || plugin.shortName || pluginId
    }

    function buildMessage(item, pluginMap) {
      const heading = `【插件需求箱 #${item.id}】${pluginDisplayName(item.pluginId, pluginMap)} · ${KIND_LABEL[item.kind] || item.kind}${item.important ? ' · 重要' : ''}`
      let text = `${heading}\n\n${item.content}`
      if (Array.isArray(item.images) && item.images.length > 0) {
        text += `\n\n（此需求带 ${item.images.length} 张图片，请到插件需求箱里查看）`
      }
      text += `\n\n先复述你对这条需求的理解，等我确认后再动手修改；修改完成后问我是否要提交；等我确认提交并完成后，把插件需求箱里的这条需求（#${item.id}）状态改成已完成。`
      return text
    }

    function groupSessions(sessions) {
      const map = new Map()
      for (const session of sessions) {
        const key = session.workspaceTitle || ''
        if (!map.has(key)) map.set(key, [])
        map.get(key).push(session)
      }
      return Array.from(map.entries()).map(([workspaceTitle, rows]) => ({ workspaceTitle, rows }))
    }

    async function readImageAsDataUrl(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result || ''))
        reader.onerror = () => reject(new Error('读图片失败'))
        reader.readAsDataURL(file)
      })
    }

    async function uploadImageFile(file) {
      if (!file || typeof file.type !== 'string' || !file.type.startsWith('image/')) {
        throw new Error('只能添加图片')
      }
      if (!IMAGE_TYPES.includes(file.type)) throw new Error('只支持 png / jpg / webp / gif 图片')
      if (file.size > MAX_IMAGE_BYTES) throw new Error('图片太大（最大 10MB）')
      const data = await readImageAsDataUrl(file)
      const res = await fetch('/plugin-requests/image', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dsh-client': '1' },
        body: JSON.stringify({ mediaType: file.type, data, name: file.name || '' }),
      })
      let body = null
      try {
        body = await res.json()
      } catch {
        body = null
      }
      if (!res.ok || body === null || body.ok !== true) {
        throw new Error((body && body.error) || `上传图片失败（${res.status}）`)
      }
      return body.image
    }

    function PanelIcon() {
      return svgIcon(
        { width: 15, height: 15 },
        h('path', { d: 'M4 13.5V6.5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7' }),
        h('path', { d: 'M4 13.5h4.2l1.3 2h5l1.3-2H20V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z' }),
      )
    }

    function ImageThumbs({ images }) {
      if (!Array.isArray(images) || images.length === 0) return null
      return h(
        'div',
        { className: 'pr-thumbs' },
        images.map((image, index) =>
          h(
            'a',
            {
              key: image.file,
              className: 'pr-thumbWrap pr-thumbLink',
              href: imageUrl(image),
              target: '_blank',
              rel: 'noreferrer',
              title: image.name || '图片',
              onClick: (e) => e.stopPropagation(),
            },
            h('img', { className: 'pr-thumb', src: imageUrl(image), alt: image.name || '' }),
            h('span', { className: 'pr-thumbNum' }, `图${index + 1}`),
          ),
        ),
      )
    }

    /**
     * 图片管理：上传后在光标处插入 ［图N］ 标记（和「图片锚点」一个写法），缩略图标「图N」；
     * 删图时同步移除标记，剩下的按正文出现顺序重新编号，图片数组跟着重排。
     */
    function useImageAnchors({ content, setContent, images, setImages, onNotify }) {
      const areaRef = useRef(null)
      const [uploading, setUploading] = useState(false)
      const latest = useRef({ content, images })
      latest.current = { content, images }

      const insertAtCaret = useCallback(
        (uploaded) => {
          const state = latest.current
          const allowed = Math.max(0, MAX_IMAGES - state.images.length)
          const picked = uploaded.slice(0, allowed)
          if (picked.length === 0) {
            if (onNotify) onNotify(`图片最多 ${MAX_IMAGES} 张`, true)
            return
          }
          const current = String(state.content ?? '')
          const el = areaRef.current
          let start = el && typeof el.selectionStart === 'number' ? el.selectionStart : current.length
          let end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : start
          start = Math.max(0, Math.min(start, current.length))
          end = Math.max(start, Math.min(end, current.length))
          const maxNumber = Math.max(maxAnchorIndex(current), state.images.length)
          const markers = picked.map((_, i) => markerOf(maxNumber + i + 1)).join('')
          setContent(current.slice(0, start) + markers + current.slice(end))
          setImages([...state.images, ...picked])
          const cursor = start + markers.length
          window.setTimeout(() => {
            const target = areaRef.current
            if (target && typeof target.focus === 'function') {
              target.focus()
              try {
                target.setSelectionRange(cursor, cursor)
              } catch {
                /* 忽略 */
              }
            }
          }, 0)
        },
        [onNotify, setContent, setImages],
      )

      const addFiles = useCallback(
        async (fileList) => {
          const files = Array.from(fileList || []).filter((file) => file && typeof file.type === 'string' && file.type.startsWith('image/'))
          if (files.length === 0) return
          setUploading(true)
          try {
            const uploaded = []
            for (const file of files) {
              try {
                uploaded.push(await uploadImageFile(file))
              } catch (err) {
                if (onNotify) onNotify(String((err && err.message) || err), true)
              }
            }
            if (uploaded.length > 0) insertAtCaret(uploaded)
          } finally {
            setUploading(false)
          }
        },
        [insertAtCaret, onNotify],
      )

      const removeImage = useCallback(
        (image) => {
          const state = latest.current
          const index = state.images.findIndex((row) => row.file === image.file)
          if (index < 0) return
          const rewritten = rewriteMarkers(String(state.content ?? ''), index + 1)
          const remaining = rewritten.order
            .map((oldNumber) => state.images[oldNumber - 1])
            .filter((row) => row !== undefined)
          setContent(rewritten.text)
          setImages(remaining)
        },
        [setContent, setImages],
      )

      return { areaRef, uploading, addFiles, removeImage }
    }

    function QuickAdd({ pluginId, disabled, onAdd, onNotify }) {
      const [kind, setKind] = useState(() => defaultKindFor(pluginId))
      const [content, setContent] = useState('')
      const [important, setImportant] = useState(false)
      const [images, setImages] = useState([])
      const [submitting, setSubmitting] = useState(false)
      const { areaRef, uploading, addFiles, removeImage } = useImageAnchors({
        content,
        setContent,
        images,
        setImages,
        onNotify,
      })

      useEffect(() => {
        setKind(defaultKindFor(pluginId))
      }, [pluginId])

      const submit = async () => {
        const text = content.trim()
        if (text === '' || submitting || disabled || uploading) return
        setSubmitting(true)
        try {
          const ok = await onAdd({ plugin: pluginId, kind, content: text, important, images })
          if (ok === true) {
            setContent('')
            setImportant(false)
            setImages([])
            setKind(defaultKindFor(pluginId))
          }
        } finally {
          setSubmitting(false)
        }
      }

      return h(
        'div',
        { className: 'pr-addBox' },
        h(
          'div',
          { className: 'pr-addTop' },
          h(
            'select',
            { className: 'pr-select', value: kind, onChange: (e) => setKind(e.target.value), 'aria-label': '类型' },
            kindOptionsFor(pluginId).map((option) => h('option', { key: option.value, value: option.value }, option.label)),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'pr-miniBtn',
              title: '标记重要',
              onClick: () => setImportant(!important),
            },
            important ? '★ 重要' : '☆ 重要',
          ),
        ),
        h('textarea', {
          ref: areaRef,
          className: 'pr-editArea pr-addArea',
          rows: 2,
          value: content,
          placeholder: '记一条想法或问题……回车保存，Shift+回车换行',
          onChange: (e) => setContent(e.target.value),
          onKeyDown: (e) => {
            if (e.key === 'Enter' && !e.shiftKey && !(e.nativeEvent && e.nativeEvent.isComposing)) {
              e.preventDefault()
              void submit()
            }
          },
          onPaste: (e) => {
            const files = e.clipboardData && e.clipboardData.files
            if (files && files.length > 0) {
              e.preventDefault()
              void addFiles(files)
            }
          },
        }),
        images.length > 0
          ? h(
              'div',
              { className: 'pr-thumbs' },
              images.map((image, index) =>
                h(
                  'span',
                  { key: image.file, className: 'pr-thumbWrap' },
                  h('img', { className: 'pr-thumb', src: imageUrl(image), alt: image.name || '' }),
                  h('span', { className: 'pr-thumbNum' }, `图${index + 1}`),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'pr-thumbRemove',
                      title: '移除这张图',
                      onClick: () => removeImage(image),
                    },
                    '×',
                  ),
                ),
              ),
            )
          : null,
        h(
          'div',
          { className: 'pr-rowBetween' },
          h(
            'label',
            { className: 'pr-miniBtn' },
            uploading ? '上传图片中…' : '＋ 添加图片',
            h('input', {
              type: 'file',
              accept: IMAGE_TYPES.join(','),
              multiple: true,
              style: { display: 'none' },
              disabled: uploading || submitting || disabled,
              onChange: (e) => {
                const files = e.target.files
                void addFiles(files)
                e.target.value = ''
              },
            }),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'pr-btn pr-btnPrimary',
              disabled: content.trim() === '' || submitting || disabled || uploading,
              onClick: () => { void submit() },
            },
            submitting ? '记录中…' : '记录',
          ),
        ),
      )
    }

    function ItemEditor({ item, busy, apiRef, onSave, onDelete, onNotify }) {
      const [content, setContent] = useState(item.content)
      const [kind, setKind] = useState(item.kind)
      const [important, setImportant] = useState(item.important)
      const [images, setImages] = useState(Array.isArray(item.images) ? item.images : [])
      const [saving, setSaving] = useState(false)
      const { areaRef, uploading, addFiles, removeImage } = useImageAnchors({
        content,
        setContent,
        images,
        setImages,
        onNotify,
      })

      useEffect(() => {
        setContent(item.content)
        setKind(item.kind)
        setImportant(item.important)
        setImages(Array.isArray(item.images) ? item.images : [])
        // 只在换到另一条记录时同步草稿，避免状态改一下就把没保存的编辑冲掉。
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [item.id])

      const itemImagesKey = (Array.isArray(item.images) ? item.images : []).map((row) => row.file).join('|')
      const draftImagesKey = images.map((row) => row.file).join('|')
      const dirty =
        content.trim() !== item.content
        || kind !== item.kind
        || important !== item.important
        || draftImagesKey !== itemImagesKey

      const save = async () => {
        const text = content.trim()
        if (text === '' || saving || busy || uploading) return false
        setSaving(true)
        try {
          const ok = await onSave(item.id, { content: text, kind, important, images })
          return ok === true
        } finally {
          setSaving(false)
        }
      }

      useEffect(() => {
        if (!apiRef) return
        apiRef.current = { dirty, save }
      })

      const rows = Math.min(12, Math.max(3, content.split('\n').length + 1))
      const baseKindOptions = kindOptionsFor(item.pluginId)
      const kindChoices =
        kind === item.kind && !baseKindOptions.some((option) => option.value === item.kind)
          ? [...baseKindOptions, { value: item.kind, label: KIND_LABEL[item.kind] || item.kind }]
          : baseKindOptions

      return h(
        'div',
        { className: 'pr-editor' },
        h('textarea', {
          ref: areaRef,
          className: 'pr-editArea',
          value: content,
          autoFocus: true,
          rows,
          onChange: (e) => setContent(e.target.value),
          onKeyDown: (e) => {
            if (e.key === 'Enter' && !e.shiftKey && !(e.nativeEvent && e.nativeEvent.isComposing)) {
              e.preventDefault()
              void save()
            }
          },
          onPaste: (e) => {
            const files = e.clipboardData && e.clipboardData.files
            if (files && files.length > 0) {
              e.preventDefault()
              void addFiles(files)
            }
          },
        }),
        images.length > 0
          ? h(
              'div',
              { className: 'pr-thumbs' },
              images.map((image, index) =>
                h(
                  'span',
                  { key: image.file, className: 'pr-thumbWrap' },
                  h('img', { className: 'pr-thumb', src: imageUrl(image), alt: image.name || '' }),
                  h('span', { className: 'pr-thumbNum' }, `图${index + 1}`),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'pr-thumbRemove',
                      title: '移除这张图',
                      onClick: () => removeImage(image),
                    },
                    '×',
                  ),
                ),
              ),
            )
          : null,
        h(
          'div',
          { className: 'pr-editorActions' },
          h(
            'label',
            { className: 'pr-miniBtn' },
            uploading ? '上传图片中…' : '＋ 添加图片',
            h('input', {
              type: 'file',
              accept: IMAGE_TYPES.join(','),
              multiple: true,
              style: { display: 'none' },
              disabled: uploading || saving || busy,
              onChange: (e) => {
                const files = e.target.files
                void addFiles(files)
                e.target.value = ''
              },
            }),
          ),
          h(
            'select',
            { className: 'pr-select', value: kind, onChange: (e) => setKind(e.target.value), 'aria-label': '类型' },
            kindChoices.map((option) => h('option', { key: option.value, value: option.value }, option.label)),
          ),
          h(
            'label',
            { className: 'pr-check' },
            h('input', {
              type: 'checkbox',
              checked: important,
              onChange: (e) => setImportant(e.target.checked),
            }),
            '重要',
          ),
          h('span', { className: 'pr-spacer' }),
          h(
            'button',
            {
              type: 'button',
              className: 'pr-btn pr-btnDanger',
              disabled: saving || busy,
              onClick: () => onDelete(item.id),
            },
            '删除',
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'pr-btn pr-btnPrimary',
              disabled: saving || busy || uploading || content.trim() === '',
              onClick: () => { void save() },
            },
            saving ? '保存中…' : '保存',
          ),
        ),
        h('div', { className: 'pr-editorHint' }, '回车保存 · Shift+回车换行 · 可直接粘贴图片（会在光标处插入 ［图N］ 标记）· 点空白处收起'),
      )
    }

    function ItemRow({ item, busy, expanded, defaultSession, apiRef, onToggle, onStatus, onSave, onDelete, onSend, onPick, onNotify }) {
      const done = item.status === 'done' || item.status === 'dropped'
      const kindClass = kindClassName(item.kind)

      return h(
        'div',
        { className: 'pr-item' + (done ? ' pr-itemDone' : '') },
        h(
          'div',
          { className: 'pr-itemMain' },
          h(
            'div',
            {
              className: 'pr-itemBody',
              style: expanded ? undefined : { cursor: 'pointer' },
              onClick: expanded ? undefined : () => onToggle(),
            },
            h(
              'div',
              { className: 'pr-itemTitleRow' },
              h('span', { className: 'pr-id' }, `#${item.id}`),
              h('span', { className: 'pr-kindBadge ' + kindClass }, KIND_LABEL[item.kind] || item.kind),
              item.important ? h('span', { className: 'pr-star', title: '重要' }, '★') : null,
            ),
            expanded ? null : h('div', { className: 'pr-itemContent' }, item.content),
            expanded ? null : h(ImageThumbs, { images: item.images }),
            expanded ? null : h('div', { className: 'pr-itemMeta' }, '创建于 ' + formatDate(item.createdAt)),
          ),
          h(
            'div',
            { className: 'pr-itemTools' },
            h(
              'select',
              {
                className: 'pr-statusSelect',
                value: item.status,
                title: '改状态',
                onChange: (e) => onStatus(item.id, e.target.value),
              },
              STATUS_OPTIONS.map((option) => h('option', { key: option.value, value: option.value }, option.label)),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'pr-btn pr-btnSend',
                disabled: busy,
                title: defaultSession
                  ? `发送到默认会话：${defaultSession.title || '未命名会话'}`
                  : '选择会话发送',
                onClick: () => onSend(item),
              },
              '发送',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'pr-toggle',
                title: defaultSession ? '换个会话 / 设为默认 / 新建会话' : '选择会话 / 设为默认 / 新建会话',
                disabled: busy,
                onClick: () => onPick(item),
              },
              '▾',
            ),
          ),
        ),
        expanded
          ? h(ItemEditor, {
              item,
              busy,
              apiRef,
              onSave,
              onDelete,
              onNotify,
            })
          : null,
      )
    }

    function RequestsPage() {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [selected, setSelected] = useState(null)
      const [search, setSearch] = useState('')
      const [busy, setBusy] = useState(false)
      const [expandedId, setExpandedId] = useState(null)
      const [leavePrompt, setLeavePrompt] = useState(null)
      const [toast, setToast] = useState(null)
      const [picker, setPicker] = useState(null) // { item, pluginId, sessions, loading, error }
      const editorApiRef = useRef(null)

      const reload = useCallback(async () => {
        try {
          const res = await fetch('/plugin-requests/state', { headers: { 'x-dsh-client': '1' } })
          const body = await res.json()
          if (body === null || body.ok !== true) throw new Error((body && body.error) || '读取失败')
          setData({
            plugins: Array.isArray(body.plugins) ? body.plugins : [],
            items: Array.isArray(body.items) ? body.items : [],
            defaultSessions: body.defaultSessions && typeof body.defaultSessions === 'object' ? body.defaultSessions : {},
          })
          setError('')
        } catch (err) {
          setError(String((err && err.message) || err))
        }
      }, [])

      useEffect(() => {
        void reload()
      }, [reload])

      useEffect(() => {
        if (toast === null) return undefined
        const timer = window.setTimeout(() => setToast(null), 2600)
        return () => window.clearTimeout(timer)
      }, [toast])

      const post = useCallback(async (route, body) => {
        const res = await fetch(`/plugin-requests/${route}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-dsh-client': '1' },
          body: JSON.stringify(body && typeof body === 'object' ? body : {}),
        })
        let payload = null
        try {
          payload = await res.json()
        } catch {
          payload = null
        }
        if (!res.ok || payload === null || payload.ok !== true) {
          throw new Error((payload && payload.error) || `请求失败（${res.status}）`)
        }
        return payload
      }, [])

      const mutate = useCallback(
        async (route, body, okText) => {
          if (busy) return false
          setBusy(true)
          try {
            await post(route, body)
            await reload()
            if (okText) setToast({ text: okText, err: false })
            return true
          } catch (err) {
            setToast({ text: String((err && err.message) || err), err: true })
            return false
          } finally {
            setBusy(false)
          }
        },
        [busy, post, reload],
      )

      const plugins = (data && data.plugins) || []
      const items = (data && data.items) || []
      const defaultSessions = (data && data.defaultSessions) || {}
      const pluginMap = useMemo(() => {
        const map = new Map()
        for (const plugin of plugins) map.set(plugin.id, plugin)
        return map
      }, [plugins])
      const todoTotal = items.filter((it) => it.status === 'todo').length
      const doingTotal = items.filter((it) => it.status === 'doing').length
      const keyword = search.trim().toLowerCase()
      const sessionLabel = (session) => (session && (session.title || '').trim() !== '' ? session.title : '未命名会话')
      const defaultFor = (pluginId) => (pluginId ? defaultSessions[pluginId] || null : null)

      const customIds = []
      for (const it of items) {
        if (it.pluginId !== NEW_PLUGIN_ID && !pluginMap.has(it.pluginId) && !customIds.includes(it.pluginId)) {
          customIds.push(it.pluginId)
        }
      }

      const openGroup = (id) => {
        setSelected(id)
        setSearch('')
        setExpandedId(null)
        setLeavePrompt(null)
        editorApiRef.current = null
      }
      const backToList = () => {
        if (expandedId !== null) {
          const api = editorApiRef.current
          if (api && api.dirty) {
            setLeavePrompt({ action: { type: 'back' } })
            return
          }
        }
        applyLeave({ type: 'back' })
      }

      const handleAdd = useCallback((payload) => mutate('add', payload, '已记下'), [mutate])
      const handleSave = useCallback(
        async (id, patch) => mutate('update', { id, ...patch }, '已保存'),
        [mutate],
      )
      const handleStatus = useCallback(
        (id, status) => {
          void mutate('update', { id, status }, `状态已改为「${STATUS_LABEL[status] || status}」`)
        },
        [mutate],
      )
      const handleDelete = useCallback(
        (id) => {
          const ok = window.confirm('确定删除这条记录？删除后不能恢复。')
          if (!ok) return
          void mutate('delete', { id }, '已删除').then((done) => {
            if (done) {
              editorApiRef.current = null
              setExpandedId(null)
            }
          })
        },
        [mutate],
      )
      const notify = useCallback((text, err) => setToast({ text, err: Boolean(err) }), [])

      const sendToSession = useCallback(
        async (item, session) => {
          const ok = await mutate('send', { id: item.id, sessionId: session.sessionId }, `已发送到「${sessionLabel(session)}」`)
          if (ok) setPicker(null)
          return ok
        },
        [mutate],
      )

      const openPicker = useCallback(async (item, pluginId) => {
        setPicker({ item, pluginId, sessions: null, loading: true, error: '' })
        try {
          const res = await fetch('/plugin-requests/sessions', { headers: { 'x-dsh-client': '1' } })
          const body = await res.json()
          if (!res.ok || body === null || body.ok !== true) {
            throw new Error((body && body.error) || `读取会话失败（${res.status}）`)
          }
          const sessions = Array.isArray(body.sessions) ? body.sessions : []
          setPicker((prev) => (prev === null ? prev : { ...prev, sessions, loading: false }))
        } catch (err) {
          setPicker((prev) => (prev === null ? prev : { ...prev, loading: false, error: String((err && err.message) || err) }))
        }
      }, [])

      const setDefault = async (session) => {
        if (picker === null) return
        const ok = await mutate(
          'default-session',
          {
            pluginId: picker.pluginId,
            sessionId: session.sessionId,
            title: session.title,
            workspaceTitle: session.workspaceTitle,
          },
          `已设为「${pluginDisplayName(picker.pluginId, pluginMap)}」的默认会话：${sessionLabel(session)}`,
        )
        if (ok) setPicker(null)
      }

      const clearDefault = async () => {
        if (picker === null) return
        const ok = await mutate('default-session', { pluginId: picker.pluginId, clear: true }, '已清除默认会话')
        if (ok) setPicker(null)
      }

      const sendToNewSession = useCallback(
        async (item) => {
          if (busy) return
          const ui = services.uiWorkspace
          if (!ui || typeof ui.startSession !== 'function') {
            setToast({ text: '当前界面不支持新建会话', err: true })
            return
          }
          setBusy(true)
          try {
            const text = buildMessage(item, pluginMap)
            ui.startSession(undefined, { prompt: text, whenDraftExists: 'append' })
            await post('update', { id: item.id, status: 'doing' })
            await reload()
            setPicker(null)
            setToast({ text: '已放进新建会话的输入框，选好工作区和预设后发送', err: false })
          } catch (err) {
            setToast({ text: String((err && err.message) || err), err: true })
          } finally {
            setBusy(false)
          }
        },
        [busy, pluginMap, post, reload],
      )

      const applyLeave = useCallback((action) => {
        setLeavePrompt(null)
        editorApiRef.current = null
        if (action && action.type === 'open') setExpandedId(action.id)
        else setExpandedId(null)
        if (action && action.type === 'back') {
          setSelected(null)
          setSearch('')
        }
      }, [])

      const requestCollapse = useCallback(() => {
        if (expandedId === null) return
        const api = editorApiRef.current
        if (api && api.dirty) {
          setLeavePrompt({ action: { type: 'collapse' } })
          return
        }
        applyLeave({ type: 'collapse' })
      }, [applyLeave, expandedId])

      const requestOpen = useCallback(
        (id) => {
          if (expandedId === id) return
          if (expandedId !== null) {
            const api = editorApiRef.current
            if (api && api.dirty) {
              setLeavePrompt({ action: { type: 'open', id } })
              return
            }
            editorApiRef.current = null
          }
          setExpandedId(id)
        },
        [expandedId],
      )

      const confirmSaveAndLeave = async () => {
        if (leavePrompt === null) return
        const action = leavePrompt.action
        const api = editorApiRef.current
        let ok = true
        if (api && typeof api.save === 'function') ok = await api.save()
        if (ok === false) {
          setLeavePrompt(null)
          return
        }
        applyLeave(action)
      }

      const selectedInfo =
        selected === null
          ? null
          : selected === NEW_PLUGIN_ID
            ? { title: NEW_PLUGIN_LABEL, desc: '还没开工的插件点子，也记在这里', selfMade: null }
            : pluginMap.has(selected)
              ? {
                  title: pluginMap.get(selected).title || pluginMap.get(selected).shortName || selected,
                  desc: pluginMap.get(selected).description || '',
                  selfMade: pluginMap.get(selected).selfMade,
                }
              : { title: selected, desc: '不在已安装插件清单里（可能是旧插件）', selfMade: null }

      const detailItems = selected === null ? [] : items.filter((it) => it.pluginId === selected)
      const visibleDetail =
        keyword === ''
          ? detailItems
          : detailItems.filter((it) => String(it.content || '').toLowerCase().includes(keyword))
      const sections = STATUS_OPTIONS.map((status) => ({
        value: status.value,
        label: status.label,
        rows: visibleDetail
          .filter((it) => it.status === status.value)
          .sort((a, b) => {
            if (a.important !== b.important) return a.important ? -1 : 1
            return b.createdAt - a.createdAt
          }),
      })).filter((section) => section.rows.length > 0)

      const header = h(
        'div',
        { className: 'pr-head' },
        h(
          'div',
          null,
          h('h1', { className: 'pr-title' }, PANEL_TITLE),
          h(
            'div',
            { className: 'pr-sub' },
            selectedInfo === null
              ? `已装插件 ${plugins.length} 个 · 待处理 ${todoTotal} 条 · 处理中 ${doingTotal} 条`
              : `当前：${selectedInfo.title} · 待处理 ${detailItems.filter((it) => it.status === 'todo').length} 条 · 处理中 ${detailItems.filter((it) => it.status === 'doing').length} 条 · 共 ${detailItems.length} 条`,
          ),
        ),
        h(
          'div',
          { className: 'pr-actions' },
          h('button', { type: 'button', className: 'pr-btn', onClick: () => { void reload() } }, '刷新'),
        ),
      )

      const searchBox = h('input', {
        className: 'pr-search',
        value: search,
        placeholder: selected === null ? '搜索插件' : '搜索这个插件的记录',
        onChange: (e) => setSearch(e.target.value),
      })

      const iconPlus = svgIcon({}, h('path', { d: 'M12 5v14M5 12h14' }))
      const iconBox = svgIcon(
        {},
        h('path', { d: 'M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z' }),
        h('path', { d: 'M4 7.5l8 4.5 8-4.5' }),
        h('path', { d: 'M12 12v9' }),
      )

      const buildGroup = (opts) => {
        const groupItems = items.filter((it) => it.pluginId === opts.id)
        const todo = groupItems.filter((it) => it.status === 'todo').length
        const doing = groupItems.filter((it) => it.status === 'doing').length
        const countText =
          doing > 0 && todo > 0
            ? `处理中 ${doing} 条 · 待处理 ${todo} 条`
            : doing > 0
              ? `处理中 ${doing} 条`
              : todo > 0
                ? `待处理 ${todo} 条`
                : `共 ${groupItems.length} 条`
        const hay = `${opts.id} ${opts.title} ${opts.desc || ''}`.toLowerCase()
        if (keyword !== '' && !hay.includes(keyword)) return null
        return h(
          'button',
          { key: opts.id, type: 'button', className: 'pr-group', onClick: () => openGroup(opts.id) },
          h('span', { className: 'pr-groupIcon' }, opts.icon),
          h(
            'span',
            { className: 'pr-groupMain' },
            h(
              'span',
              { className: 'pr-groupName' },
              opts.title,
              opts.selfMade === true ? h('span', { className: 'pr-badge pr-badgeSelf' }, '自制') : null,
              opts.selfMade === false ? h('span', { className: 'pr-badge pr-badgeExt' }, '外部') : null,
            ),
            opts.desc ? h('span', { className: 'pr-groupDesc' }, opts.desc) : null,
          ),
          h(
            'span',
            { className: 'pr-count' + (todo > 0 || doing > 0 ? ' pr-countHot' : '') },
            countText,
          ),
          h('span', { className: 'pr-chevron' }, svgIcon({}, h('path', { d: 'M9 6l6 6-6 6' }))),
        )
      }

      const groupNodes = []
      const newGroup = buildGroup({
        id: NEW_PLUGIN_ID,
        title: NEW_PLUGIN_LABEL,
        desc: '还没开工的插件点子，也记在这里',
        selfMade: null,
        icon: iconPlus,
      })
      if (newGroup) groupNodes.push(newGroup)
      for (const plugin of plugins) {
        const node = buildGroup({
          id: plugin.id,
          title: plugin.title || plugin.shortName || plugin.id,
          desc: plugin.description || '',
          selfMade: plugin.selfMade === true,
          icon: plugin.icon
            ? h('img', { className: 'pr-groupIconImg', src: plugin.icon, alt: '' })
            : iconBox,
        })
        if (node) groupNodes.push(node)
      }
      for (const id of customIds) {
        const node = buildGroup({ id, title: id, desc: '不在已安装插件清单里（可能是旧插件）', selfMade: null, icon: iconBox })
        if (node) groupNodes.push(node)
      }

      const listView = h(
        'div',
        null,
        searchBox,
        groupNodes.length > 0
          ? h('div', { className: 'pr-groupList' }, groupNodes)
          : h('div', { className: 'pr-empty' }, '没有匹配的插件'),
        plugins.length === 0 && customIds.length === 0
          ? h('div', { className: 'pr-note' }, '没有读到已安装插件清单；「新想法」不受影响，可以直接记。')
          : null,
      )

      const detailView =
        selected !== null
          ? h(
              'div',
              null,
              h(
                'button',
                { type: 'button', className: 'pr-back', onClick: backToList },
                svgIcon({}, h('path', { d: 'M15 6l-6 6 6 6' })),
                '返回全部插件',
              ),
              h(
                'div',
                { className: 'pr-detailHead' },
                h('h2', { className: 'pr-detailTitle' }, selectedInfo.title),
                selectedInfo.selfMade === true ? h('span', { className: 'pr-badge pr-badgeSelf' }, '自制') : null,
                selectedInfo.selfMade === false ? h('span', { className: 'pr-badge pr-badgeExt' }, '外部') : null,
              ),
              selectedInfo.desc ? h('div', { className: 'pr-detailDesc' }, selectedInfo.desc) : null,
              h(
                'div',
                { className: 'pr-defaultRow' },
                h('span', null, '默认会话：'),
                h(
                  'button',
                  { type: 'button', className: 'pr-defaultBtn', onClick: () => { void openPicker(null, selected) } },
                  defaultFor(selected) ? `${sessionLabel(defaultFor(selected))}（点击更换）` : '未设置（点击选择）',
                ),
              ),
              h(QuickAdd, { pluginId: selected, disabled: busy, onAdd: handleAdd, onNotify: notify }),
              searchBox,
              sections.length > 0
                ? sections.map((section) =>
                    h(
                      'div',
                      { className: 'pr-section', key: section.value },
                      h(
                        'div',
                        { className: 'pr-sectionHead' },
                        h('span', { className: 'pr-sectionTitle' }, section.label),
                        h('span', { className: 'pr-sectionCount' }, String(section.rows.length)),
                        h('span', { className: 'pr-rule' }),
                      ),
                      section.rows.map((item) =>
                        h(ItemRow, {
                          key: item.id,
                          item,
                          busy,
                          expanded: expandedId === item.id,
                          defaultSession: defaultFor(item.pluginId),
                          apiRef: editorApiRef,
                          onToggle: () => {
                            if (expandedId !== item.id) requestOpen(item.id)
                          },
                          onStatus: handleStatus,
                          onSave: handleSave,
                          onDelete: handleDelete,
                          onSend: (it) => {
                            const target = defaultFor(it.pluginId)
                            if (target) {
                              void sendToSession(it, target)
                            } else {
                              void openPicker(it, it.pluginId)
                            }
                          },
                          onPick: (it) => { void openPicker(it, it.pluginId) },
                          onNotify: notify,
                        }),
                      ),
                    ),
                  )
                : h(
                    'div',
                    { className: 'pr-empty' },
                    detailItems.length === 0 ? '还没有记录，上面输入框随手记一条。' : '没有匹配的记录',
                  ),
            )
          : null

      const pickerDefault = picker === null ? null : defaultFor(picker.pluginId)
      const pickerPluginName = picker === null ? '' : pluginDisplayName(picker.pluginId, pluginMap)

      const pickerModal =
        picker === null
          ? null
          : h(
              'div',
              {
                className: 'pr-modalMask',
                onMouseDown: (e) => {
                  if (e.target === e.currentTarget) setPicker(null)
                },
              },
              h(
                'div',
                { className: 'pr-modal pr-modalNarrow' },
                h(
                  'div',
                  { className: 'pr-modalHead' },
                  h('h3', { className: 'pr-modalTitle' }, picker.item ? '发送到会话' : `默认会话 · ${pickerPluginName}`),
                  h('button', { type: 'button', className: 'pr-toggle', onClick: () => setPicker(null) }, '✕'),
                ),
                h(
                  'div',
                  { className: 'pr-modalHint' },
                  picker.item
                    ? `#${picker.item.id} 发送后自动标成「处理中」；选一个会话直接发出。`
                    : `选一个会话作为「${pickerPluginName}」的默认发送目标；以后在这个插件里点「发送」就会直接发给它。`,
                ),
                picker.item
                  ? h(
                      'div',
                      { style: { marginTop: '10px' } },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'pr-btn pr-btnPrimary',
                          disabled: busy,
                          onClick: () => { void sendToNewSession(picker.item) },
                        },
                        '＋ 新建会话（把内容带进新会话输入框）',
                      ),
                    )
                  : null,
                picker.loading
                  ? h('div', { className: 'pr-loading' }, '正在读取会话…')
                  : picker.error !== ''
                    ? h('div', { className: 'pr-error' }, picker.error)
                    : h(
                        'div',
                        { className: 'pr-sessionList' },
                        (picker.sessions || []).length === 0
                          ? h('div', { className: 'pr-empty' }, '没有可发送的已有会话')
                          : groupSessions(picker.sessions || []).map((group) =>
                              h(
                                'div',
                                { key: group.workspaceTitle || '__none__', className: 'pr-sessionGroup' },
                                h('div', { className: 'pr-sessionGroupName' }, group.workspaceTitle || '未分组'),
                                group.rows.map((session) => {
                                  const isDefault = pickerDefault !== null && pickerDefault.sessionId === session.sessionId
                                  return h(
                                    'div',
                                    { key: session.sessionId, className: 'pr-sessionRow' },
                                    h(
                                      'div',
                                      { className: 'pr-sessionMain' },
                                      h(
                                        'span',
                                        { className: 'pr-sessionTitle' },
                                        sessionLabel(session),
                                        isDefault
                                          ? h('span', { className: 'pr-badge pr-badgeSelf', style: { marginLeft: '6px' } }, '默认')
                                          : null,
                                      ),
                                      h(
                                        'span',
                                        { className: 'pr-sessionMeta' },
                                        `${session.running ? '运行中 · ' : ''}${session.updatedAt > 0 ? '最近活动 ' + formatDate(session.updatedAt) : ''}`,
                                      ),
                                    ),
                                    h(
                                      'div',
                                      { className: 'pr-sessionActions' },
                                      isDefault
                                        ? null
                                        : h(
                                            'button',
                                            {
                                              type: 'button',
                                              className: 'pr-btn',
                                              disabled: busy,
                                              onClick: () => { void setDefault(session) },
                                            },
                                            '设为默认',
                                          ),
                                      picker.item
                                        ? h(
                                            'button',
                                            {
                                              type: 'button',
                                              className: 'pr-btn pr-btnPrimary',
                                              disabled: busy,
                                              onClick: () => { void sendToSession(picker.item, session) },
                                            },
                                            '发送',
                                          )
                                        : isDefault
                                          ? h(
                                              'button',
                                              {
                                                type: 'button',
                                                className: 'pr-btn pr-btnDanger',
                                                disabled: busy,
                                                onClick: () => { void clearDefault() },
                                              },
                                              '取消默认',
                                            )
                                          : null,
                                    ),
                                  )
                                }),
                              ),
                            ),
                      ),
              ),
            )

      const leaveModal =
        leavePrompt === null
          ? null
          : h(
              'div',
              {
                className: 'pr-modalMask',
                onMouseDown: (e) => {
                  if (e.target === e.currentTarget) setLeavePrompt(null)
                },
              },
              h(
                'div',
                { className: 'pr-modal pr-modalNarrow' },
                h(
                  'div',
                  { className: 'pr-modalHead' },
                  h('h3', { className: 'pr-modalTitle' }, '有未保存的修改'),
                  h('button', { type: 'button', className: 'pr-toggle', onClick: () => setLeavePrompt(null) }, '✕'),
                ),
                h('div', { className: 'pr-leaveText' }, '这条记录有还没保存的修改，要保存吗？'),
                h(
                  'div',
                  { className: 'pr-modalActions' },
                  h('button', { type: 'button', className: 'pr-btn', disabled: busy, onClick: () => setLeavePrompt(null) }, '取消'),
                  h(
                    'button',
                    { type: 'button', className: 'pr-btn pr-btnDanger', disabled: busy, onClick: () => applyLeave(leavePrompt.action) },
                    '不保存',
                  ),
                  h(
                    'button',
                    { type: 'button', className: 'pr-btn pr-btnPrimary', disabled: busy, onClick: () => { void confirmSaveAndLeave() } },
                    '保存',
                  ),
                ),
              ),
            )

      const toastView =
        toast === null
          ? null
          : h('div', { className: 'pr-toast' + (toast.err ? ' pr-toastErr' : '') }, toast.text)

      const handlePageMouseDown = (e) => {
        if (expandedId === null) return
        const target = e.target
        if (target && typeof target.closest === 'function') {
          if (target.closest('.pr-item, .pr-modalMask, .pr-addBox, button, select, textarea, input, a, label')) return
        }
        requestCollapse()
      }

      return h(
        'div',
        { className: 'pr-page', onMouseDown: handlePageMouseDown },
        h(
          'div',
          { className: 'pr-shell' },
          header,
          error !== '' ? h('div', { className: 'pr-error' }, error) : null,
          data === null
            ? error === ''
              ? h('div', { className: 'pr-loading' }, '正在读取…')
              : null
            : selected === null
              ? listView
              : detailView,
          pickerModal,
          leaveModal,
          toastView,
        ),
      )
    }

    return {
      inject: ['slots', 'uiWorkspace'],
      apply(ctx) {
        services.uiWorkspace = ctx.uiWorkspace
        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.pluginRequests = ''
          tag.textContent = CSS
          document.head.appendChild(tag)
          return () => {
            tag.remove()
          }
        }, 'plugin-requests: styles')

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 43, label: () => '插件需求箱' },
            PanelIcon,
          ),
        )
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, RequestsPage))
      },
    }
  },
})
