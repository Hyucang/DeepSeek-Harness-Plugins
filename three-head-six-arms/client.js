/**
 * 三头六臂 —— Client half。
 *
 * 一个侧边栏入口，一个页面，三个页签：
 *   · MCP 管理：列配置里的服务器；开关 = 从会话里拿掉（连接保留），另有「停用」真正卸载；
 *   · 技能管理：官方内置 / 第三方分组，关掉的不再进模型目录，仍可 /名字 调用；
 *   · 工具管理：内置与 MCP 工具目录，关掉的不进上下文，仍可按名字调用。
 *
 * 三块共用一个外壳、一套样式、一份 locale（命名空间 threeHeadsSixArms）；
 * 技能页与工具页的正文沿用原插件（工具页自带 toolManager 字典，技能页目前仍是中文）。
 */
window.__ModuleLoader__.load({
  id: '@local/three-head-six-arms',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /** 只有面板真的显示着才轮询：切到别的面板/窗口隐藏时不再发请求。 */
    function panelVisible(className) {
      if (typeof document === 'undefined') return false;
      if (document.visibilityState === 'hidden') return false;
      const el = document.querySelector(`.${className}`);
      if (el === null) return false;
      return el.offsetParent !== null || el.getClientRects().length > 0;
    }

    const PANEL_ID = 'three-head-six-arms';

    /** 工具三分类：官方内置 / MCP / 插件（顺序即展示顺序）。 */
    const TOOL_CATEGORIES = [
      { id: 'official', label: '官方内置' },
      { id: 'mcp', label: 'MCP' },
      { id: 'plugin', label: '插件' },
    ];

    /** 宿主已经给了 category；老数据退回按名字/类型判断。 */
    function toolCategoryOf(entry) {
      if (entry !== null && entry !== undefined && typeof entry.category === 'string') return entry.category;
      if (entry !== null && entry !== undefined && entry.kind === 'mcp') return 'mcp';
      return 'plugin';
    }

    /** 参数类型的中文说法；英文界面由字典里的 type_* 覆盖。 */

    /* ───────────────────── 统一页面外壳（MCP / 技能 / 工具共用） ───────────────────── */

    const UI_CSS = [
      '.ui-page{height:100%;overflow:auto;box-sizing:border-box;padding:0 0 36px;color:var(--dsw-alias-label-primary)}',
      '.ui-head{position:sticky;top:0;z-index:6;display:flex;align-items:flex-start;gap:16px;padding:18px 28px 12px;background:var(--dsw-alias-bg-base);border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.ui-headText{min-width:0;flex:1}',
      '.ui-title{margin:0;font-size:15px;line-height:23px;font-weight:600;letter-spacing:.01em}',
      '.ui-sub{margin:4px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.ui-actions{display:flex;align-items:center;gap:4px;flex:none}',
      '.ui-iconBtn{width:30px;height:30px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;padding:0}',
      '.ui-iconBtn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.ui-iconBtn[data-on="true"]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.ui-iconBtn:disabled{opacity:.5;cursor:default}',
      '.ui-searchRow{padding:12px 28px 0}',
      '.ui-search{width:100%;height:32px;padding:0 12px;border-radius:8px;border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;outline:none;box-sizing:border-box}',
      '.ui-search:focus{border-color:var(--dsw-alias-brand-primary)}',
      '.ui-body{padding:6px 28px 0}',
      '.ui-empty{padding:16px 2px;font-size:12.5px;color:var(--dsw-alias-label-secondary)}',
      '.ui-count{font-size:11.5px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}',
      '.ui-toolbar{display:flex;align-items:center;gap:10px;margin:12px 0 2px}',
      '.ui-toolbar>.ui-actions{margin-left:4px;padding-left:10px;border-left:1px solid var(--dsw-alias-border-l1)}',
      '.ui-tabs{display:flex;gap:2px;padding:2px;border-radius:8px;background:var(--dsw-alias-bg-layer-2)}',
      '.ui-tab{border:0;background:0 0;font:inherit;font-size:12px;line-height:18px;padding:3px 10px;border-radius:6px;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.ui-tab[data-on="true"]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600}',
      // 三个页面统一：容器去内边距，标题与说明由外壳提供
      '.ui-page .sm-page,.ui-page .tm-page,.ui-page .mcp-page{padding:0;max-width:none;height:auto;overflow:visible;background:transparent}',
      '.ui-page .tm-header,.ui-page .sm-shell>header,.ui-page .mcp-head{display:none}',
      '.ui-page .sm-shell{max-width:none;padding:0}',
      '.ui-page .sm-toolbar,.ui-page .tm-search{display:none}',
      // 统一列表节奏
      '.ui-page .mcp-list{list-style:none;margin:8px 0 0;padding:0;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.ui-page .mcp-card{border-bottom:1px solid var(--dsw-alias-border-l1);padding:12px 2px}',
      '.ui-page .sm-row,.ui-page .tm-row{padding:10px 2px}',
      '.ui-page .tm-block,.ui-page .sm-section{margin-top:14px;border:0;border-radius:0;background:transparent;overflow:visible}',
      '.ui-page .tm-body,.ui-page .six-groupBody{border:0}',
      '.ui-page .sm-note{padding:10px 0}',
      // 三个页面统一的头部排版（沿用各自 DOM，只统一观感）
      '.six-page .mcp-head,.six-page .tm-header,.six-page .sm-shell>header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:18px 28px 12px;margin:0;border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.six-page .sm-title,.six-page .tm-title,.six-page .mcp-title{margin:0;font-size:16px;line-height:24px;font-weight:600;letter-spacing:.01em}',
      '.six-page .ui-toolbar{margin:14px 28px 2px}',
      '.six-page .ui-tab{font-size:12px;padding:4px 12px}',
      '.six-page .sm-lede,.six-page .tm-subtitle,.six-page .mcp-sub{margin:4px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.six-page .sm-eyebrow{display:none}',
      '.six-page .sm-page,.six-page .tm-page,.six-page .mcp-page{display:block;width:100%;padding:0 0 32px;max-width:960px;margin:0 auto;height:auto;overflow:auto;overflow-x:hidden;box-sizing:border-box}',
      '.six-page .sm-shell{max-width:none;width:100%;padding:0}',
      '.six-page .sm-stats,.six-page .sm-toolbar,.six-page .sm-note{margin-left:28px;margin-right:28px}',
      '.six-page .mcp-list,.six-page .mcp-note,.six-page .mcp-notice{margin-left:28px;margin-right:28px}',
      '.six-page .tm-block,.six-page .sm-section{margin-left:28px;margin-right:28px}',
      '.six-page .sm-error{margin-left:28px;margin-right:28px}',
    ].join('')

    function UiIconRefresh(props) {
      const busy = props !== null && props !== undefined && props.busy === true
      return h('svg', {
        width: 15,
        height: 15,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        style: busy ? { animation: 'ui-spin .9s linear infinite' } : undefined,
        'aria-hidden': 'true',
      },
      h('path', { d: 'M13.2 7.2a5.3 5.3 0 1 0-.6 3.4' }),
      h('path', { d: 'M13.4 3.2v4.1H9.3' }))
    }

    function UiIconSearch() {
      return h('svg', {
        width: 15,
        height: 15,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        'aria-hidden': 'true',
      },
      h('circle', { cx: 7, cy: 7, r: 4.4 }),
      h('path', { d: 'M10.3 10.3L13.6 13.6' }))
    }

    /**
     * 三个页面共用的右上角操作区：搜索（图标，点开展开输入框）+ 刷新（图标）。
     * 搜索词由页面自己持有；这里只负责展开/收起的交互。
     */
    function UiActions(props) {
      const query = typeof props.query === 'string' ? props.query : ''
      const onQuery = typeof props.onQuery === 'function' ? props.onQuery : () => {}
      const [searching, setSearching] = React.useState(query !== '')
      return h('div', { className: 'ui-actions' },
        h('button', {
          type: 'button',
          className: 'ui-iconBtn',
          'data-on': searching ? 'true' : 'false',
          title: searching ? '关闭搜索' : '搜索',
          'aria-label': '搜索',
          onClick: () => {
            const next = !searching
            setSearching(next)
            if (!next) onQuery('')
          },
        }, UiIconSearch()),
        h('button', {
          type: 'button',
          className: 'ui-iconBtn',
          title: '刷新',
          'aria-label': '刷新',
          disabled: props.refreshing === true,
          onClick: () => {
            if (typeof props.onRefresh === 'function') props.onRefresh()
          },
        }, h(UiIconRefresh, { busy: props.refreshing === true })),
        searching
          ? h('input', {
            className: 'ui-search ui-searchInline',
            type: 'search',
            autoFocus: true,
            placeholder: props.searchPlaceholder ?? '搜索…',
            value: query,
            onChange: (event) => onQuery(event.target.value),
          })
          : null)
    }

    /**
     * 三个页面共用：标题 / 说明 / 右上角操作区 / 内容。
     */
    function PageChrome(props) {
      const query = typeof props.query === 'string' ? props.query : ''
      const refreshing = props.refreshing === true
      return h('div', { className: 'ui-page' },
        h('header', { className: 'ui-head' },
          h('div', { className: 'ui-headText' },
            h('h1', { className: 'ui-title' }, props.title),
            props.subtitle === undefined || props.subtitle === ''
              ? null
              : h('p', { className: 'ui-sub' }, props.subtitle)),
          h(UiActions, {
            query,
            onQuery: props.onQuery,
            onRefresh: props.onRefresh,
            refreshing,
            searchPlaceholder: props.searchPlaceholder,
          })),
        h('div', { className: 'ui-body' }, props.children))
    }

    function matchesQuery(query, ...fields) {
      const needle = String(query ?? '').trim().toLowerCase()
      if (needle === '') return true
      return fields.some((field) => String(field ?? '').toLowerCase().includes(needle))
    }

    /** 客户端打点：只写一行时间线，失败也不影响任何功能。 */
    function timingBeacon(event) {
      try {
        const t = typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? Math.round(performance.now())
          : '';
        const visibility = typeof document !== 'undefined' && document.visibilityState ? document.visibilityState : '';
        const url = `/six-arms/timing?event=${encodeURIComponent(event)}&t=${t}&v=${encodeURIComponent(visibility)}`;
        if (typeof fetch === 'function') fetch(url, { cache: 'no-store', keepalive: true }).catch(() => {});
      } catch {
        /* 打点失败就算了 */
      }
    }

    timingBeacon('client-module-load');
    /** 外壳自己的字典。 */
    const NS = 'threeHeadsSixArms';
    /** 记住上次停在哪个页签。 */
    const TAB_KEY = 'dsh.sixArms.tab';

    /** 极简占位符替换（{name}），不依赖宿主 locale。 */
    function fill(template, params) {
      if (params === undefined || params === null) return String(template);
      return String(template).replace(/\{([a-z][a-z0-9_]*)\}/giu, (match, key) =>
        Object.hasOwn(params, key) ? String(params[key]) : match);
    }

    const zh = {
      nav: '三头六臂',
      title: '三头六臂',
      subtitle: '一个页面管三件事：MCP 服务器、技能、工具。关掉的东西不再进会话上下文，但都还能按名字调用。',
      tabMcp: 'MCP',
      tabSkills: '技能',
      tabTools: '工具',
      mcpTitle: 'MCP 管理',
      mcpSubtitle: '开关 = 把这台服务器的工具从会话里拿掉（连接保留，仍可按名字调用）；「停用」才真正卸载它。',
      refresh: '刷新',
      refreshing: '正在刷新…',
      loading: '正在读取…',
      loadFailed: '读取失败：{reason}',
      empty: '没有配置任何 MCP 服务器。',
      badgeDisabled: '已停用',
      badgeHidden: '会话中已隐藏',
      statusConnected: '已连接 · {count} 个工具',
      statusOffline: '未连接',
      statusDisabled: '已停用',
      statusHidden: '已从会话拿掉 · 仍可按名字调用',
      address: '地址',
      command: '命令',
      args: '参数',
      hide: '从会话拿掉',
      show: '放回会话',
      enabledLabel: '会话中可见',
      disableServer: '停用服务器',
      enableServer: '启用服务器',
      noticeHidden: '「{name}」已从会话拿掉：工具不再进上下文，连接还在。',
      noticeShown: '「{name}」已放回会话。',
      noticeEnabled: '「{name}」已启用。',
      noticeDisabled: '「{name}」已停用，连接已断开。',
      noticeRestart: '「{name}」已保存，重启应用后生效。',
      noticeOverridden: '「{name}」被更高优先级的配置覆盖。',
      noticeUnclear: '「{name}」已保存，宿主没有说明生效方式。',
      toggleFailed: '操作失败：{reason}',
      readOnly: '这个条目由更高优先级的配置管理，不能在这里操作。',
      configPath: '配置文件：{path}',
      uses: '{count} 次',
      neverUsed: '未用过',
      returns: '返回',
      sortBy: '排序',
      sortName: '按名称',
      sortUses: '按次数',
      params: '参数',
      paramName: '名称',
      paramType: '类型',
      paramRequired: '必填',
      paramDescription: '说明',
      type_string: '文本',
      type_number: '数字',
      type_integer: '整数',
      type_boolean: '开关',
      type_array: '数组',
      type_object: '对象',
      type_enum: '选项',
      type_any: '任意',
    };

    const en = {
      nav: 'Three Heads Six Arms',
      title: 'Three Heads Six Arms',
      subtitle: 'One page for three things: MCP servers, skills, and tools. Anything switched off leaves the session context but stays callable by name.',
      tabMcp: 'MCP',
      tabSkills: 'Skills',
      tabTools: 'Tools',
      mcpTitle: 'MCP servers',
      mcpSubtitle: 'The switch takes this server’s tools out of the session (connection kept, still callable by name); “Stop server” really unloads it.',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      loading: 'Loading…',
      loadFailed: 'Could not read: {reason}',
      empty: 'This profile configures no MCP servers.',
      badgeDisabled: 'stopped',
      badgeHidden: 'hidden from sessions',
      statusConnected: 'Connected · {count} tools',
      statusOffline: 'Not connected',
      statusDisabled: 'Stopped',
      statusHidden: 'Out of the session · still callable by name',
      address: 'Address',
      command: 'Command',
      args: 'Args',
      hide: 'Take out of session',
      show: 'Put back in session',
      enabledLabel: 'Visible in sessions',
      disableServer: 'Stop server',
      enableServer: 'Start server',
      noticeHidden: '{name} is out of the session: its tools left the context, the connection stays.',
      noticeShown: '{name} is back in the session.',
      noticeEnabled: '{name} is on.',
      noticeDisabled: '{name} is off and disconnected.',
      noticeRestart: '{name} is saved; it takes effect after a restart.',
      noticeOverridden: '{name} is overridden by a higher-priority layer.',
      noticeUnclear: '{name} is saved; the Host did not say how it was applied.',
      toggleFailed: 'That did not work: {reason}',
      readOnly: 'A higher-priority layer manages this entry.',
      configPath: 'Config file: {path}',
      uses: '{count}×',
      neverUsed: 'never used',
      returns: 'Returns',
      sortBy: 'Sort',
      sortName: 'Name',
      sortUses: 'Uses',
      params: 'Parameters',
      paramName: 'Name',
      paramType: 'Type',
      paramRequired: 'Required',
      paramDescription: 'Description',
      type_string: 'text',
      type_number: 'number',
      type_integer: 'integer',
      type_boolean: 'switch',
      type_array: 'array',
      type_object: 'object',
      type_enum: 'choice',
      type_any: 'any',
    };

    /** 外壳 + MCP 页的样式；技能页与工具页各自带样式。 */
    const CSS = [
      '.six-page{box-sizing:border-box;height:100%;display:flex;flex-direction:column;min-height:0;' +
      'background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}',
      '.six-head{flex:none;display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:16px 28px 0;max-width:1120px;' +
      'width:100%;margin:0 auto;box-sizing:border-box}',
      '.six-brand{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;letter-spacing:.01em}',
      '.six-brandMark{display:inline-flex;color:var(--dsw-alias-brand-primary)}',
      '.six-tabs{display:flex;gap:2px;padding:2px;border-radius:9px;background:var(--dsw-alias-bg-layer-2)}',
      '.six-tab{border:0;background:0 0;font:inherit;font-size:12px;line-height:18px;padding:4px 12px;' +
      'border-radius:7px;color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap;' +
      'transition:background .12s ease,color .12s ease}',
      '.six-tab:hover{color:var(--dsw-alias-label-primary)}',
      '.six-tab[data-on=true]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600}',
      '.six-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}',

      '.mcp-page{box-sizing:border-box;height:100%;overflow:auto;padding:24px 36px 48px;' +
      'color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}',
      '.mcp-head{max-width:760px;margin:0 auto 18px;display:flex;align-items:flex-start;gap:16px}',
      '.mcp-headText{flex:1;min-width:0}',
      '.mcp-title{margin:0;font-size:20px;font-weight:500;line-height:28px}',
      '.mcp-sub{margin:4px 0 0;color:var(--dsw-alias-label-secondary);font-size:13px}',
      '.mcp-refresh{flex:none;margin-top:2px;border:.5px solid var(--dsw-alias-border-l3);background:transparent;' +
      'color:inherit;font:inherit;font-size:12px;line-height:20px;padding:2px 10px;border-radius:7px;cursor:pointer}',
      '.mcp-refresh:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}',
      '.mcp-refresh:disabled{opacity:.5;cursor:default}',
      '.mcp-notice{max-width:760px;margin:0 auto 14px;padding:8px 12px;border-radius:8px;' +
      'font-size:12.5px;background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-label-secondary)}',
      '.mcp-notice[data-kind=info]{background:var(--dsw-alias-bg-layer-2)}',
      '.mcp-notice[data-kind=error]{background:var(--dsw-alias-state-error-tertiary);' +
      'color:var(--dsw-alias-state-error-primary)}',
      '.mcp-list{max-width:760px;margin:0 auto;display:flex;flex-direction:column;gap:10px;padding:0;list-style:none}',
      '.mcp-card{border:.5px solid var(--dsw-alias-border-l3);border-radius:12px;padding:12px 16px;' +
      'background:var(--dsw-alias-bg-layer-1)}',
      '.mcp-card[data-off=true]{opacity:.55}',
      '.mcp-cardHead{display:flex;align-items:center;gap:10px;flex-wrap:wrap}',
      '.mcp-name{font-size:14px;font-weight:500}',
      '.mcp-badge{font-size:11px;line-height:18px;padding:0 7px;border-radius:6px;' +
      'background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary)}',
      '.mcp-badge[data-tone=hidden]{color:var(--dsw-alias-state-warn-primary);' +
      'background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 10%,transparent)}',
      '.mcp-spacer{flex:1}',
      '.mcp-actions{display:flex;align-items:center;gap:8px;flex:none}',
      '.mcp-secondary{border:.5px solid var(--dsw-alias-border-l3);background:transparent;color:inherit;' +
      'font:inherit;font-size:11.5px;line-height:20px;padding:1px 9px;border-radius:7px;cursor:pointer;white-space:nowrap}',
      '.mcp-secondary:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}',
      '.mcp-secondary:disabled{opacity:.45;cursor:default}',
      '.mcp-status{display:flex;align-items:center;gap:6px;margin:8px 0 0;font-size:12px;' +
      'color:var(--dsw-alias-label-secondary)}',
      '.mcp-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dsw-alias-border-l4)}',
      '.mcp-status[data-status=connected] .mcp-dot{background:var(--dsw-alias-state-success-primary,#16a34a)}',
      '.mcp-status[data-status=offline] .mcp-dot{background:var(--dsw-alias-state-warn-primary,#d97706)}',
      '.mcp-status[data-status=hidden] .mcp-dot{background:var(--dsw-alias-label-tertiary)}',
      '.mcp-status[data-status=disabled] .mcp-dot{background:var(--dsw-alias-border-l4)}',
      '.mcp-rows{margin:8px 0 0;display:grid;grid-template-columns:auto 1fr;gap:4px 12px;font-size:12.5px}',
      '.mcp-key{color:var(--dsw-alias-label-tertiary)}',
      '.mcp-val{overflow-wrap:anywhere;font-family:var(--dsw-font-mono,ui-monospace);font-size:12px}',
      '.mcp-note{max-width:760px;margin:18px auto 0;color:var(--dsw-alias-label-tertiary);font-size:12px}',
      '.mcp-error{max-width:760px;margin:0 auto;color:var(--dsw-alias-state-error-primary)}',
      '.mcp-switch{width:34px;height:20px;border-radius:10px;border:0;padding:0;position:relative;' +
      'cursor:pointer;background:var(--dsw-alias-border-l4,rgba(0,0,0,.18));flex:none;transition:background .15s}',
      '.mcp-switch[data-on=true]{background:var(--dsw-alias-state-business-primary,#0f766e)}',
      '.mcp-switch:disabled{opacity:.5;cursor:default}',
      '.mcp-switch::after{content:"";width:16px;height:16px;border-radius:50%;background:#fff;' +
      'position:absolute;top:2px;left:2px;transition:left .15s}',
      '.mcp-switch[data-on=true]::after{left:16px}',

      /* 技能页 / 工具页共用的分组头 */
      '.six-groupHead{display:flex;align-items:center;gap:8px;padding:9px 12px;border-radius:10px;' +
      'background:var(--dsw-alias-bg-layer-2);min-width:0}',
      '.six-groupHead[data-level=top]{background:transparent;border-radius:0;padding:18px 2px 8px;' +
      'border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.six-groupHead[data-level=sub]{margin-top:2px}',
      '.six-caret{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;' +
      'border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;' +
      'padding:0;flex:none;transition:transform .15s ease,background .12s ease}',
      '.six-caret:hover{background:var(--dsw-alias-bg-layer-3)}',
      '.six-caret[data-open=true]{transform:rotate(90deg)}',
      '.six-groupTitle{border:0;background:transparent;color:inherit;font:inherit;font-size:13px;font-weight:600;' +
      'cursor:pointer;padding:0;flex:none;text-align:left}',
      '.six-groupHead[data-level=sub] .six-groupTitle{font-weight:500;font-size:12.5px}',
      '.six-groupHint{font-size:11.5px;color:var(--dsw-alias-label-tertiary);overflow:hidden;' +
      'text-overflow:ellipsis;white-space:nowrap;min-width:0}',
      '.six-groupCount{margin-left:auto;font-size:11.5px;color:var(--dsw-alias-label-secondary);' +
      'font-variant-numeric:tabular-nums;flex:none}',
      '.six-groupBody{display:flex;flex-direction:column;padding:6px 0 2px}',
      '.six-switch{position:relative;flex:none;width:34px;height:20px;border-radius:10px;border:0;padding:0;' +
      'cursor:pointer;background:var(--dsw-alias-border-l4,rgba(0,0,0,.18));transition:background .15s}',
      '.six-switch[data-on=true]{background:var(--dsw-alias-state-business-primary,#0f766e)}',
      '.six-switch[data-mixed=true]{background:var(--dsw-alias-state-warn-primary,#d97706)}',
      '.six-switch:disabled{opacity:.45;cursor:default}',
      '.six-switchKnob{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;' +
      'background:#fff;transition:left .15s}',
      '.six-switch[data-on=true] .six-switchKnob{left:16px}',
      '.six-switch[data-mixed=true] .six-switchKnob{left:9px}',
      '.sm-section{margin-top:12px}',
      '.tm-block{margin-top:16px}',

      /* ── 控制台皮肤：覆盖两页原有样式，统一成一张“状态表” ── */
      '.six-page .six-head{flex-direction:column;align-items:flex-start;gap:14px;padding:20px 26px 0;' +
      'max-width:960px;margin:0 auto;box-sizing:border-box}',
      '.six-page .six-brand{font-size:18px;font-weight:650;letter-spacing:.01em;padding:0}',
      // 分段按钮：照插件管理页的 SegmentedTabs —— 一块白底滑块在选项之间平移。
      '.six-page .six-tabs{position:relative;display:grid;grid-auto-flow:column;grid-auto-columns:96px;' +
      'padding:4px;gap:0;border-radius:10px;width:fit-content;' +
      'background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-layer-2))}',
      '.six-page .six-tabInd{position:absolute;top:4px;bottom:4px;left:4px;border-radius:8px;' +
      'background:var(--dsw-alias-bg-layer-3);box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3);' +
      'transition:transform 180ms ease;pointer-events:none}',
      '.six-page .six-tab{position:relative;z-index:1;height:32px;padding:0 18px;border-radius:8px;font-size:13px;' +
      'line-height:20px;background:transparent;border:0;color:var(--dsw-alias-label-secondary);' +
      'transition:color 180ms ease}',
      '.six-page .six-tab[data-on=true]{background:transparent;color:var(--dsw-alias-label-primary);font-weight:600}',
      '.six-page .six-tab:hover{color:var(--dsw-alias-label-primary)}',

      '.six-page .sm-page,.six-page .tm-page{padding:20px 26px 48px;max-width:960px;margin:0 auto;box-sizing:border-box}',
      '.six-page .sm-shell{max-width:none;width:100%;padding:0}',
      '.six-page .sm-eyebrow{display:none}',
      '.six-page .sm-title,.six-page .tm-title{margin:0;font-size:17px;line-height:24px;font-weight:600;' +
      'letter-spacing:-.01em}',
      '.six-page .tm-title{margin-bottom:2px}',
      '.six-page .sm-lede,.six-page .tm-subtitle{margin:5px 0 0;max-width:66ch;font-size:12px;line-height:18px}',
      '.six-page .sm-stats{margin-top:16px;padding:10px 0}',
      '.six-page .sm-statValue{font-size:15px;line-height:22px}',
      '.six-page .sm-statLabel{font-size:11px}',
      '.six-page .sm-toolbar{gap:12px;margin-top:14px}',
      '.six-page .sm-tabs{background:transparent;padding:0;gap:14px}',
      '.six-page .sm-tab{background:transparent;padding:2px 0 6px;border-radius:0;font-size:12px;' +
      'color:var(--dsw-alias-label-secondary);position:relative}',
      '.six-page .sm-tab[data-on=true]{background:transparent;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.six-page .sm-tab[data-on=true]::after{content:"";position:absolute;left:0;right:0;bottom:0;' +
      'height:2px;background:var(--dsw-alias-brand-primary)}',
      '.six-page .sm-searchInput,.six-page .tm-search{background:var(--dsw-alias-bg-layer-2);' +
      'border:1px solid transparent;border-radius:8px}',
      '.six-page .sm-searchInput:focus,.six-page .tm-search:focus{border-color:var(--dsw-alias-border-l2)}',

      /* 分组：一条横线 + 左侧导轨，而不是一堆卡片 */
      '.six-page .six-groupHead{padding:0;background:transparent;border-radius:0}',
      '.six-page .six-groupHead[data-level=top]{padding:18px 0 9px;border-bottom:1px solid var(--dsw-alias-border-l2)}',
      '.six-page .six-groupHead[data-level=sub]{padding:9px 0 7px}',
      '.six-page .six-caret{width:18px;height:18px;border-radius:4px}',
      '.six-page .six-groupTitle{font-size:13px;letter-spacing:-.005em}',
      '.six-page .six-groupHead[data-level=sub] .six-groupTitle{font-size:12.5px;font-weight:500;' +
      'color:var(--dsw-alias-label-primary)}',
      '.six-page .six-groupCount{font-family:var(--dsw-font-mono,ui-monospace);font-size:11px;letter-spacing:.02em}',
      '.six-page .six-groupBody{border-left:2px solid var(--dsw-alias-border-l1);margin:2px 0 0 8px;' +
      'padding:2px 0 6px 14px}',
      '.six-page .sm-section>.six-groupBody,.six-page .tm-block>.six-groupBody{border-left:0;margin-left:0;' +
      'padding-left:0}',

      /* 行：LED + 等宽名字 + 一行中文说明 */
      '.six-page .sm-row,.six-page .tm-row{display:flex;align-items:center;gap:11px;padding:9px 0;' +
      'border:0;border-bottom:1px solid var(--dsw-alias-border-l1);background:transparent;border-radius:0}',
      '.six-page .sm-row:last-child,.six-page .tm-row:last-child{border-bottom:0}',
      '.six-page .sm-main,.six-page .tm-row-main{flex:1;min-width:0}',
      '.six-page .sm-nameLine,.six-page .tm-row-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap;' +
      'row-gap:4px}',
      '.six-page .sm-name,.six-page .tm-name{font-family:var(--dsw-font-mono,ui-monospace);font-size:12.5px;' +
      'font-weight:500;letter-spacing:-.01em}',
      '.six-page .sm-desc,.six-page .tm-desc{margin:2px 0 0;font-size:12px;line-height:17px;' +
      'color:var(--dsw-alias-label-secondary);-webkit-line-clamp:1}',
      '.six-page .sm-row[data-off=true] .sm-desc,.six-page .tm-row-off .tm-desc{opacity:.7}',
      '.six-led{width:6px;height:6px;border-radius:50%;flex:none;align-self:flex-start;margin-top:6px;' +
      'background:var(--dsw-alias-border-l4);box-shadow:0 0 0 2px transparent}',
      '.six-led[data-on=true]{background:var(--dsw-alias-state-success-primary,#16a34a)}',
      '.six-page .sm-badge,.six-page .tm-tag{font-size:10.5px;line-height:16px;padding:0 6px;border-radius:5px;' +
      'background:var(--dsw-alias-bg-layer-2);border:0;color:var(--dsw-alias-label-tertiary)}',

      /* 技能目录工具条 */
      '.six-page .sm-master{display:flex;align-items:center;gap:14px;margin-top:16px;padding:10px 14px;' +
      'border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}',
      '.six-page .sm-masterText{display:flex;flex-direction:column;gap:2px;min-width:0}',
      '.six-page .sm-masterTitle{font-size:12.5px;font-weight:600}',
      '.six-page .sm-masterHint{font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-secondary)}',
      '.six-page .sm-master .six-switch{margin-left:auto}',
      '.six-page .tm-body{border:0;border-radius:0;background:transparent;margin-top:0}',

      /* MCP 页也走同一张表：不分卡片，一条服务器一行；宽度跟工具页对齐 */
      '.six-page .mcp-head,.six-page .mcp-list,.six-page .mcp-note,.six-page .mcp-notice{max-width:none}',
      '.six-page .mcp-list{margin:0;gap:0;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.six-page .mcp-card{border:0;border-bottom:1px solid var(--dsw-alias-border-l1);border-radius:0;' +
      'padding:14px 0;background:transparent}',
      '.six-page .mcp-card[data-off=true]{opacity:.62}',
      '.six-page .mcp-name{font-family:var(--dsw-font-mono,ui-monospace);font-size:12.5px;font-weight:600;' +
      'letter-spacing:-.01em}',
      '.six-page .mcp-status{margin-top:4px;font-size:12px}',
      '.six-page .mcp-rows{margin-top:6px;gap:2px 10px;font-size:12px}',
      '.six-page .mcp-key{font-size:11px}',
      '.six-page .mcp-badge{font-size:10.5px;line-height:16px;border-radius:5px;' +
      'background:var(--dsw-alias-bg-layer-2)}',
      '.six-page .mcp-secondary{border:0;background:var(--dsw-alias-bg-layer-2);font-size:11.5px;' +
      'line-height:22px;padding:0 10px;border-radius:7px}',
      '.six-page .mcp-secondary:hover:not(:disabled){background:var(--dsw-alias-bg-layer-3)}',
      '.six-page .mcp-note{margin:16px 0 0}',
    ].join('');

    /** 侧边栏入口 / 品牌标记：三头六臂。 */
    function PanelIcon(props) {
      const size = props?.size ?? 16;
      // 徽章环：圆环 + 三处短刻 + 中心点。
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          'aria-hidden': true,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        },
        h('circle', { cx: 12, cy: 12, r: 8.4 }),
        h('path', { d: 'M12 3.2v2.6M19.6 16.4l-2.3-1.3M4.4 16.4l2.3-1.3' }),
        h('circle', { cx: 12, cy: 12, r: 1.7, fill: 'currentColor', stroke: 'none' }),
      );
    }

    /* ─────────────────────── 共用：折叠 + 组开关 ─────────────────────── */

    /** 记住一组折叠状态：按 storageKey 存 JSON 数组。 */
    function useCollapsed(storageKey) {
      const [state, setState] = React.useState(() => {
        try {
          const raw = window.localStorage.getItem(storageKey);
          const parsed = raw === null ? [] : JSON.parse(raw);
          return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : []);
        } catch {
          return new Set();
        }
      });
      const toggle = (id) => {
        setState((prev) => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          try {
            window.localStorage.setItem(storageKey, JSON.stringify([...next]));
          } catch {
            /* 忽略：没有 localStorage 就只是不记忆 */
          }
          return next;
        });
      };
      return [state, toggle];
    }

    /** 组内「已开 / 总数」。 */
    function groupCounts(items) {
      const total = items.length;
      let enabled = 0;
      for (const item of items) if (item.enabled) enabled += 1;
      return { total, enabled };
    }

    /**
     * 分组头：折叠箭头 + 标题 + 计数 + 组开关。
     * 组开关是批量动作：点一下把整组设成同一状态（不是另存一份组状态），
     * 所以不会出现「组显示关着、里面却开着」的矛盾。
     */
    function GroupHead(props) {
      const { title, hint, items, open, onOpen, onAll, busy, level } = props;
      const { total, enabled } = groupCounts(items);
      const all = total > 0 && enabled === total;
      const mixed = enabled > 0 && enabled < total;
      const caret = h(
        'svg',
        {
          viewBox: '0 0 12 12', width: 10, height: 10, 'aria-hidden': true, fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        },
        h('path', { d: 'M4.2 2.4 7.8 6l-3.6 3.6' }),
      );
      return h(
        'div',
        { className: 'six-groupHead', 'data-level': level ?? 'sub' },
        h(
          'button',
          {
            type: 'button',
            className: 'six-caret',
            'data-open': open ? 'true' : 'false',
            'aria-expanded': open ? 'true' : 'false',
            'aria-label': title,
            onClick: onOpen,
          },
          caret,
        ),
        h('button', { type: 'button', className: 'six-groupTitle', onClick: onOpen }, title),
        hint === undefined || hint === null || hint === '' ? null : h('span', { className: 'six-groupHint' }, hint),
        h('span', { className: 'six-groupCount' }, `${enabled}/${total}`),
        onAll === undefined
          ? null
          : h(
            'button',
            {
              type: 'button',
              className: 'six-switch',
              role: 'switch',
              'data-on': all ? 'true' : 'false',
              'data-mixed': mixed ? 'true' : 'false',
              'aria-checked': mixed ? 'mixed' : all ? 'true' : 'false',
              'aria-label': title,
              title: all ? '全部关掉' : '全部打开',
              disabled: busy === true || total === 0,
              onClick: () => onAll(!all),
            },
            h('span', { className: 'six-switchKnob' }),
          ),
      );
    }

    /** 技能归属：按名字前缀分小类（第三方里用）；不认识的一律归「其他」。 */
    const SKILL_OWNERS = [
      { id: 'chatcut', label: 'ChatCut' },
      { id: 'lark', label: '飞书 Lark' },
      { id: 'office', label: 'Office' },
      { id: 'bailian', label: '百炼' },
    ];
    const SKILL_OWNER_IDS = [...SKILL_OWNERS.map((owner) => owner.id), 'other'];

    function ownerOfSkill(item) {
      const head = String(item === null || item === undefined ? '' : item.name).split('-')[0].toLowerCase();
      return SKILL_OWNERS.some((owner) => owner.id === head) ? head : 'other';
    }

    function ownerLabel(id) {
      const hit = SKILL_OWNERS.find((owner) => owner.id === id);
      return hit === undefined ? '其他' : hit.label;
    }

    /** 把第三方技能按归属分桶，已知归属在前、「其他」次之、「已移除」最后。 */
    function bucketByOwner(items) {
      const buckets = new Map();
      for (const item of items) {
        const id = ownerOfSkill(item);
        if (!buckets.has(id)) buckets.set(id, []);
        buckets.get(id).push(item);
      }
      return [...buckets.entries()].sort((left, right) => {
        const byOrder = SKILL_OWNER_IDS.indexOf(left[0]) - SKILL_OWNER_IDS.indexOf(right[0]);
        return byOrder !== 0 ? byOrder : right[1].length - left[1].length;
      });
    }

    /* ─────────────────────────── MCP 页 ─────────────────────────── */

    function McpPane({ t }) {
      const [state, setState] = React.useState({
        phase: 'loading',
        servers: [],
        configPath: '',
        error: '',
        busy: '',
        notice: null,
      });
      const [query, setQuery] = React.useState('');
      const [filter, setFilter] = React.useState('all');

      const load = React.useCallback((quiet) => {
        setState((prev) => ({ ...prev, ...(quiet === true ? {} : { phase: prev.phase === 'ready' ? 'ready' : 'loading' }) }));
        fetch('/six-arms/mcp/list', { cache: 'no-store' })
          .then((response) => response.json())
          .then((result) => {
            if (result?.ok) {
              setState((prev) => ({
                ...prev,
                phase: 'ready',
                servers: Array.isArray(result.servers) ? result.servers : [],
                configPath: typeof result.configPath === 'string' ? result.configPath : '',
                error: '',
              }));
            } else {
              setState((prev) => ({ ...prev, phase: 'error', error: String(result?.reason ?? '') }));
            }
          })
          .catch((error) => {
            setState((prev) => ({ ...prev, phase: 'error', error: String(error?.message ?? error) }));
          });
      }, []);

      React.useEffect(() => {
        load();
        // MCP 服务器可能被增删/改配置：静默轮询，打开着就能看到变化。
        const timer = setInterval(() => {
          if (!panelVisible('mcp-page')) return;
          load(true);
        }, 8000);
        return () => clearInterval(timer);
      }, [load]);

      const post = (path, body) =>
        fetch(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify(body),
        }).then((response) => response.json());

      const toggleHidden = (server) => {
        const next = !server.hidden;
        setState((prev) => ({ ...prev, busy: server.id, notice: null }));
        post('/six-arms/mcp/hidden', { server: server.id, hidden: next })
          .then((result) => {
            if (!result?.ok) {
              setState((prev) => ({
                ...prev,
                busy: '',
                notice: { kind: 'error', text: t('toggleFailed', { reason: String(result?.reason ?? '') }) },
              }));
              return;
            }
            setState((prev) => ({
              ...prev,
              busy: '',
              notice: { kind: 'info', text: t(next ? 'noticeHidden' : 'noticeShown', { name: server.name }) },
            }));
            load(true);
          })
          .catch((error) => {
            setState((prev) => ({
              ...prev,
              busy: '',
              notice: { kind: 'error', text: t('toggleFailed', { reason: String(error?.message ?? error) }) },
            }));
          });
      };

      const setEnabled = (server, enabled) => {
        const action = enabled ? 'noticeEnabled' : 'noticeDisabled';
        setState((prev) => ({ ...prev, busy: server.id, notice: null }));
        post('/six-arms/mcp/enable', { server: server.id, enabled })
          .then((result) => {
            if (!result?.ok) {
              setState((prev) => ({
                ...prev,
                busy: '',
                notice: { kind: 'error', text: t('toggleFailed', { reason: String(result?.reason ?? '') }) },
              }));
              return;
            }
            const application = result.result?.application;
            const key = application === 'applied' ? action
              : application === 'restart-required' ? 'noticeRestart'
                : application === 'overridden' ? 'noticeOverridden' : 'noticeUnclear';
            setState((prev) => ({
              ...prev,
              busy: '',
              notice: { kind: application === 'applied' ? 'info' : 'warn', text: t(key, { name: server.name }) },
            }));
            load(true);
          })
          .catch((error) => {
            setState((prev) => ({
              ...prev,
              busy: '',
              notice: { kind: 'error', text: t('toggleFailed', { reason: String(error?.message ?? error) }) },
            }));
          });
      };

      const statusOf = (server) => {
        if (server.hidden) return { key: 'statusHidden', tone: 'hidden' };
        if (server.status === 'connected') return { key: 'statusConnected', tone: 'connected' };
        if (server.status === 'offline') return { key: 'statusOffline', tone: 'offline' };
        return { key: 'statusDisabled', tone: 'disabled' };
      };

      const visibleServers = state.servers
        .filter((server) => filter === 'all' || server.status === filter)
        .filter((server) => matchesQuery(
          query,
          server.name,
          server.transport,
          server.address,
          server.command,
          Array.isArray(server.args) ? server.args.join(' ') : '',
        ));
      const cards = visibleServers.map((server) => {
        const status = statusOf(server);
        const busy = state.busy === server.id;
        return h(
          'li',
          { className: 'mcp-card', key: server.id, 'data-off': server.disabled ? 'true' : 'false' },
          h(
            'div',
            { className: 'mcp-cardHead' },
            h('span', { className: 'mcp-name' }, server.name),
            h('span', { className: 'mcp-badge' }, server.transport),
            server.disabled ? h('span', { className: 'mcp-badge' }, t('badgeDisabled')) : null,
            server.hidden ? h('span', { className: 'mcp-badge', 'data-tone': 'hidden' }, t('badgeHidden')) : null,
            h('span', { className: 'mcp-spacer' }),
            h(
              'div',
              { className: 'mcp-actions' },
              h('button', {
                type: 'button',
                className: 'mcp-switch',
                'data-on': server.hidden ? 'false' : 'true',
                'aria-label': t(server.hidden ? 'show' : 'hide'),
                title: t(server.hidden ? 'show' : 'hide'),
                disabled: busy || server.disabled || server.writable === false,
                onClick: () => toggleHidden(server),
              }),
              h('button', {
                type: 'button',
                className: 'mcp-secondary',
                disabled: busy || server.writable === false,
                onClick: () => setEnabled(server, server.disabled === true),
              }, t(server.disabled ? 'enableServer' : 'disableServer')),
            ),
          ),
          h(
            'p',
            { className: 'mcp-status', 'data-status': status.tone },
            h('span', { className: 'mcp-dot' }),
            h('span', null, t(status.key, { count: server.toolCount ?? 0 })),
            server.hidden || server.status !== 'connected' ? null : null,
          ),
          server.writable === false ? h('p', { className: 'mcp-sub' }, t('readOnly')) : null,
          h(
            'div',
            { className: 'mcp-rows' },
            server.url !== null && server.url !== undefined
              ? [h('span', { className: 'mcp-key', key: 'k' }, t('address')), h('span', { className: 'mcp-val', key: 'v' }, server.url)]
              : null,
            server.command !== null && server.command !== undefined
              ? [h('span', { className: 'mcp-key', key: 'k' }, t('command')), h('span', { className: 'mcp-val', key: 'v' }, server.command)]
              : null,
            Array.isArray(server.args) && server.args.length > 0
              ? [h('span', { className: 'mcp-key', key: 'k' }, t('args')), h('span', { className: 'mcp-val', key: 'v' }, server.args.join(' '))]
              : null,
          ),
        );
      });

      return h(
        'div',
        { className: 'mcp-page' },
        h(
          'div',
          { className: 'mcp-head' },
          h(
            'div',
            { className: 'mcp-headText' },
            h('h1', { className: 'mcp-title' }, t('mcpTitle')),
            h('p', { className: 'mcp-sub' }, t('mcpSubtitle')),
          ),
        ),
        h('div', { className: 'ui-toolbar' },
          h('div', { className: 'ui-tabs', role: 'tablist' },
            [['all', '全部'], ['connected', '已连接'], ['offline', '未连接'], ['disabled', '已停用']].map(([id, label]) => {
              const count = id === 'all'
                ? state.servers.length
                : state.servers.filter((server) => server.status === id).length
              return h('button', {
                key: id,
                type: 'button',
                role: 'tab',
                className: 'ui-tab',
                'data-on': filter === id ? 'true' : 'false',
                'aria-selected': filter === id ? 'true' : 'false',
                onClick: () => setFilter(id),
              }, `${label} ${count}`)
            })),
          h(UiActions, {
            query,
            onQuery: setQuery,
            onRefresh: () => load(true),
            refreshing: state.phase === 'loading',
            searchPlaceholder: '搜索服务器名 / 地址 / 命令',
          })),
        state.notice !== null
          ? h('div', { className: 'mcp-notice', 'data-kind': state.notice.kind }, state.notice.text)
          : null,
        state.phase === 'loading' ? h('p', { className: 'mcp-sub' }, t('loading')) : null,
        state.phase === 'error' ? h('p', { className: 'mcp-error' }, t('loadFailed', { reason: state.error })) : null,
        state.phase === 'ready' && state.servers.length === 0 ? h('p', { className: 'mcp-sub' }, t('empty')) : null,
        state.phase === 'ready' && state.servers.length > 0 && visibleServers.length === 0
          ? h('p', { className: 'mcp-sub' }, '没有匹配的服务器')
          : null,
        state.phase === 'ready' && visibleServers.length > 0 ? h('ul', { className: 'mcp-list' }, cards) : null,
        state.configPath !== '' ? h('p', { className: 'mcp-note' }, t('configPath', { path: state.configPath })) : null,
      );
    }

    /* ───────────────────── 技能页（自 skill-manager 原样搬入） ───────────────────── */
    const SkillsPane = (() => {

    const PANEL_ID = 'skill-manager'

    const GROUPS = [
      { id: 'official', label: '官方内置', hint: '随 DeepSeek Harness 或它自带的预设发布' },
      { id: 'thirdparty', label: '第三方', hint: '你安装的、插件带的，或项目目录里的技能' },
    ]

    const FILTERS = [
      { id: 'all', label: '全部' },
      { id: 'on', label: '已开启' },
      { id: 'off', label: '已关闭' },
    ]

    const SOURCE_LABELS = {
      bundled: '内置包',
      'user-dsh': '~/.dsh',
      'user-agents': '~/.agents',
      'project-dsh': '项目 .dsh',
      'project-agents': '项目 .agents',
      custom: '自定义目录',
      runtime: '插件',
    }

    const CSS = [
      '.sm-page{box-sizing:border-box;height:100%;overflow-y:auto;overflow-x:hidden;' +
      'background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);' +
      'font-size:13px;line-height:20px;-webkit-font-smoothing:antialiased}',
      '.sm-shell{box-sizing:border-box;width:100%;max-width:840px;margin:0 auto;padding:30px 30px 72px}',

      /* 头部 */
      '.sm-eyebrow{margin:0;font-size:10.5px;line-height:16px;font-weight:600;letter-spacing:.12em;' +
      'text-transform:uppercase;color:var(--dsw-alias-label-secondary);opacity:.75}',
      '.sm-title{margin:4px 0 0;font-size:22px;line-height:30px;font-weight:600;letter-spacing:-.015em}',
      '.sm-lede{margin:7px 0 0;max-width:62ch;font-size:12.5px;line-height:19px;' +
      'color:var(--dsw-alias-label-secondary)}',
      '.sm-lede code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;' +
      'padding:1px 5px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);' +
      'color:var(--dsw-alias-label-primary)}',

      /* 数字 */
      '.sm-stats{display:flex;align-items:flex-start;margin:20px 0 0;padding:13px 0;' +
      'border-top:1px solid var(--dsw-alias-border-l1);border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.sm-stat{display:flex;flex-direction:column;gap:1px;padding-right:26px;margin-right:26px;' +
      'border-right:1px solid var(--dsw-alias-border-l1)}',
      '.sm-stat:last-child{border-right:0;margin-right:0;padding-right:0}',
      '.sm-statValue{font-size:17px;line-height:24px;font-weight:600;font-variant-numeric:tabular-nums;' +
      'letter-spacing:-.01em}',
      '.sm-statLabel{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}',
      '.sm-statValue[data-tone=off]{color:var(--dsw-alias-state-warn-primary)}',

      /* 工具条 */
      '.sm-toolbar{display:flex;align-items:center;gap:10px;margin-top:18px}',
      '.sm-tabs{display:flex;gap:2px;padding:2px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);flex:none}',
      '.sm-tab{border:0;background:0 0;font:inherit;font-size:12px;line-height:18px;padding:3px 10px;' +
      'border-radius:6px;color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap;' +
      'transition:background .12s ease,color .12s ease}',
      '.sm-tab:hover{color:var(--dsw-alias-label-primary)}',
      '.sm-tab[data-on=true]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600}',
      '.sm-search{margin-left:auto;flex:0 1 230px;min-width:130px;position:relative;display:flex;align-items:center}',
      '.sm-searchIcon{position:absolute;left:8px;display:inline-flex;color:var(--dsw-alias-label-secondary);' +
      'opacity:.7;pointer-events:none}',
      '.sm-searchInput{width:100%;height:28px;padding:0 8px 0 28px;border-radius:8px;font:inherit;font-size:12px;' +
      'border:1px solid transparent;background:var(--dsw-alias-bg-layer-2);' +
      'color:var(--dsw-alias-label-primary);outline:none;transition:border-color .12s ease,background .12s ease}',
      '.sm-searchInput::placeholder{color:var(--dsw-alias-label-secondary);opacity:.7}',
      '.sm-searchInput:focus{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-1)}',
      '.sm-refresh{flex:none;display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;' +
      'border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:0 0;font:inherit;' +
      'font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer}' +
      '.sm-refresh:hover:not(:disabled){color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2);' +
      'background:var(--dsw-alias-bg-layer-2)}',
      '.sm-refresh:disabled{opacity:.55;cursor:default}',
      '.sm-refreshIcon{display:inline-flex}',
      '.sm-refresh[data-spin=true] .sm-refreshIcon{animation:sm-spin .9s linear infinite}',
      '@keyframes sm-spin{to{transform:rotate(360deg)}}',

      /* 分组 */
      '.sm-group{margin-top:28px}',
      '.sm-groupHead{display:flex;align-items:baseline;gap:8px;padding-bottom:7px;' +
      'border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.sm-groupTitle{margin:0;font-size:12px;line-height:18px;font-weight:600;letter-spacing:.02em}',
      '.sm-count{font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;' +
      'color:var(--dsw-alias-label-secondary);padding:0 5px;border-radius:999px;' +
      'background:var(--dsw-alias-bg-layer-2)}',
      '.sm-groupHint{margin-left:2px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);opacity:.8}',

      /* 行 */
      '.sm-row{display:flex;align-items:flex-start;gap:16px;padding:12px 6px 13px;' +
      'border-bottom:1px solid var(--dsw-alias-border-l1);border-radius:2px;' +
      'transition:background .12s ease}',
      '.sm-row:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.sm-main{flex:1;min-width:0}',
      '.sm-nameLine{display:flex;align-items:center;gap:7px;flex-wrap:wrap}',
      '.sm-name{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px;' +
      'line-height:18px;font-weight:600;letter-spacing:-.01em;word-break:break-all}',
      '.sm-row[data-off=true] .sm-name{color:var(--dsw-alias-label-secondary)}',
      '.sm-badge{font-size:10px;line-height:15px;padding:0 6px;border-radius:999px;flex:none;' +
      'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);' +
      'border:1px solid var(--dsw-alias-border-l1);white-space:nowrap}',
      '.sm-badge[data-tone=manual]{color:var(--dsw-alias-state-warn-primary);' +
      'border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 34%,transparent);' +
      'background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 8%,transparent)}',
      '.sm-badge[data-tone=missing]{color:var(--dsw-alias-state-error-primary);' +
      'border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 34%,transparent);' +
      'background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}',
      '.sm-badge[data-tone=src]{opacity:.9}',
      '.sm-desc{margin:4px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);' +
      'display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;' +
      'word-break:break-word}',
      '.sm-desc[data-open=true]{-webkit-line-clamp:unset;display:block}',
      '.sm-desc[data-missing=true]{opacity:.85}',

      /* 开关 */
      '.sm-switch{position:relative;flex:none;width:34px;height:20px;margin-top:1px;padding:0;' +
      'border:1px solid var(--dsw-alias-border-l2);border-radius:999px;cursor:pointer;' +
      'background:var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-layer-2));' +
      'transition:background .16s ease,border-color .16s ease}',
      '.sm-switch::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;' +
      'border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.28);' +
      'transition:transform .16s cubic-bezier(.4,0,.2,1)}',
      '.sm-switch[data-on=true]{background:var(--dsw-alias-brand-primary);border-color:transparent}',
      '.sm-switch[data-on=true]::after{transform:translateX(14px)}',
      '.sm-switch[disabled]{opacity:.5;cursor:default}',
      '.sm-switch:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);' +
      'outline-offset:2px}',

      /* 提示 */
      '.sm-note{margin:22px 0 0;font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary);opacity:.9}',
      '.sm-note code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10.5px}',
      '.sm-empty{padding:34px 0;text-align:center;font-size:12.5px;color:var(--dsw-alias-label-secondary)}',
      '.sm-error{margin-top:16px;padding:10px 12px;border-radius:8px;font-size:12px;' +
      'color:var(--dsw-alias-state-error-primary);' +
      'background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 7%,transparent);' +
      'border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 22%,transparent)}',

      /* 骨架 */
      '.sm-skel{margin-top:26px;display:flex;flex-direction:column;gap:10px}',
      '.sm-skelRow{height:34px;border-radius:7px;background:linear-gradient(90deg,' +
      'var(--dsw-alias-bg-layer-2) 0%,var(--dsw-alias-bg-layer-1) 50%,var(--dsw-alias-bg-layer-2) 100%);' +
      'background-size:200% 100%;animation:sm-shimmer 1.25s ease-in-out infinite}',
      '@keyframes sm-shimmer{0%{background-position:120% 0}100%{background-position:-40% 0}}',

      /* 轻提示 */
      '.sm-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:60;' +
      'max-width:min(420px,86vw);padding:8px 13px;border-radius:9px;font-size:12px;line-height:18px;' +
      'background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);' +
      'border:1px solid var(--dsw-alias-border-l2);box-shadow:0 8px 26px rgba(0,0,0,.18)}',
      '.sm-toast[data-tone=error]{color:var(--dsw-alias-state-error-primary)}',
    ].join('')

    /* ──────────────────────────── 小工具 ──────────────────────────── */

    function svgIcon(props, ...children) {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, ...props,
      }, ...children)
    }

    const IconSearch = (props) => svgIcon({ width: 13, height: 13, ...props },
      h('circle', { cx: 7, cy: 7, r: 4.4 }), h('path', { d: 'M10.3 10.3L13.4 13.4' }))
    const IconRefresh = (props) => svgIcon({ width: 12, height: 12, ...props },
      h('path', { d: 'M13 8a5 5 0 1 1-1.6-3.7' }), h('path', { d: 'M13.2 2.4v3.4h-3.4' }))
    const IconStack = (props) => svgIcon({ width: 15, height: 15, ...props },
      h('path', { d: 'M8 2.2l5.6 3-5.6 3-5.6-3z' }),
      h('path', { d: 'M2.4 8.4L8 11.4l5.6-3' }),
      h('path', { d: 'M2.4 11.4L8 14.4l5.6-3' }))

    function sourceLabel(source) {
      return SOURCE_LABELS[source] ?? (source === '' ? '未知来源' : source)
    }

    function withItems(data, items) {
      const enabled = items.filter((item) => item.enabled).length
      return {
        ...data,
        items,
        stats: { ...data.stats, total: items.length, enabled, disabled: items.length - enabled },
      }
    }

    /* ──────────────────────────── 单行 ──────────────────────────── */

    function SkillRow({ item, expanded, pending, onToggle, onExpand }) {
      const manual = !item.enabled && !item.missing
      return h(
        'div',
        {
          className: 'sm-row',
          'data-off': item.enabled ? 'false' : 'true',
          'data-missing': item.missing ? 'true' : 'false',
          title: item.path !== '' ? item.path : undefined,
        },
        h('div', { className: 'sm-main' },
          h('div', { className: 'sm-nameLine' },
            h('span', { className: 'six-led', 'data-on': item.enabled ? 'true' : 'false' }),
            h('span', { className: 'sm-name' }, item.name),
            item.missing
              ? h('span', { className: 'sm-badge', 'data-tone': 'missing' }, '未找到')
              : null,
            manual ? h('span', { className: 'sm-badge', 'data-tone': 'manual' }, '仅手动') : null,
            h('span', { className: 'sm-badge', 'data-tone': 'src' }, item.missing ? '已移除' : sourceLabel(item.source))),
          item.label !== undefined && item.label !== ''
            ? h('p', {
                className: 'sm-desc',
                'data-open': expanded ? 'true' : 'false',
                onClick: () => onExpand(item.name),
              }, item.label)
            : item.description !== ''
              ? h('p', {
                  className: 'sm-desc',
                  'data-open': expanded ? 'true' : 'false',
                  onClick: () => onExpand(item.name),
                }, item.description)
              : h('p', {
                  className: 'sm-desc',
                  'data-missing': item.missing ? 'true' : 'false',
                }, item.missing
                  ? '目录里已经找不到这个技能了；打开开关可以清掉这条记录。'
                  : '这个技能没有填写描述。')),
        h('button', {
          type: 'button',
          role: 'switch',
          className: 'sm-switch',
          'data-on': item.enabled ? 'true' : 'false',
          'aria-checked': item.enabled ? 'true' : 'false',
          'aria-label': `${item.enabled ? '关闭' : '开启'} ${item.name}`,
          'aria-busy': pending ? 'true' : 'false',
          disabled: pending,
          onClick: () => onToggle(item),
        }),
      )
    }

    /* ──────────────────────────── 页面 ──────────────────────────── */

    function SkillPage() {
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState('')
      const [loading, setLoading] = React.useState(true)
      const [filter, setFilter] = React.useState('all')
      const [query, setQuery] = React.useState('')
      const [expandedName, setExpandedName] = React.useState(null)
      const [pending, setPending] = React.useState(() => new Set())
      const [toast, setToast] = React.useState(null)
      const [collapsed, toggleCollapsed] = useCollapsed('dsh.sixArms.skills.collapsed')
      const [busyGroup, setBusyGroup] = React.useState('')
      /** 上一次的目录快照：轮询时内容没变就不重渲染。 */
      const lastPayload = React.useRef('')

      const searchRef = React.useRef(null)
      const toastTimer = React.useRef(null)

      const showToast = (message, tone) => {
        if (toastTimer.current !== null) clearTimeout(toastTimer.current)
        setToast({ message, tone })
        toastTimer.current = setTimeout(() => setToast(null), tone === 'error' ? 4200 : 2000)
      }

      const load = React.useCallback((quiet) => {
        if (quiet !== true) setLoading(true)
        fetch('/six-arms/skills', { cache: 'no-store' })
          .then((response) => response.json())
          .then((result) => {
            if (!result?.ok) throw new Error(String(result?.reason ?? '读取技能失败'))
            // 内容没变就不重渲染，避免每次轮询都刷一遍长列表。
            const text = JSON.stringify(result)
            if (text !== lastPayload.current) {
              lastPayload.current = text
              setData(result)
            }
            setError('')
          })
          .catch((err) => setError(String(err?.message ?? err)))
          .finally(() => {
            if (quiet !== true) setLoading(false)
          })
      }, [])

      React.useEffect(() => {
        load()
        // 技能目录会变（装/删/改名）：静默轮询，改完自动出现在面板里。
        const timer = setInterval(() => {
          if (!panelVisible('sm-page')) return;
          load(true);
        }, 5000)
        return () => {
          clearInterval(timer)
          if (toastTimer.current !== null) clearTimeout(toastTimer.current)
        }
      }, [load])

      /* 键盘：/ 聚焦搜索，Esc 清空并收起 */
      React.useEffect(() => {
        const onKey = (event) => {
          const target = event.target
          const typing = target instanceof HTMLElement &&
            (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
          if (event.key === 'Escape') {
            if (typing && target === searchRef.current) {
              setQuery('')
              target.blur()
            } else if (expandedName !== null) {
              setExpandedName(null)
            }
            return
          }
          if (typing || event.metaKey || event.ctrlKey || event.altKey) return
          if (event.key === '/') {
            event.preventDefault()
            searchRef.current?.focus()
          }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [expandedName])

      const toggle = (item) => {
        if (pending.has(item.name)) return
        const enabled = !item.enabled
        setPending((prev) => new Set(prev).add(item.name))
        setData((prev) => {
          if (prev === null) return prev
          return withItems(prev, prev.items.map((entry) =>
            entry.name === item.name ? { ...entry, enabled, missing: false } : entry))
        })
        fetch('/six-arms/skills/toggle', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({ name: item.name, enabled }),
        })
          .then((response) => response.json())
          .then((result) => {
            if (!result?.ok) {
              throw new Error(result?.reason === 'skill-not-found'
                ? '找不到这个技能的正文，没能关闭'
                : String(result?.reason ?? '切换失败'))
            }
            setData(result)
            setError('')
            showToast(enabled ? `已开启 ${item.name}` : `已关闭 ${item.name}，仅可手动 /${item.name} 调用`)
          })
          .catch((err) => {
            load()
            showToast(String(err?.message ?? err), 'error')
          })
          .finally(() => {
            setPending((prev) => {
              const next = new Set(prev)
              next.delete(item.name)
              return next
            })
          })
      }

      /** 整组一次开关：乐观更新 + 一次请求 + 只重装一轮影子。 */
      const toggleGroup = (key, items, enabled) => {
        if (busyGroup !== '') return
        const names = items.map((item) => item.name)
        if (names.length === 0) return
        const wanted = new Set(names)
        setBusyGroup(key)
        setData((prev) => {
          if (prev === null) return prev
          return withItems(prev, prev.items.map((entry) =>
            wanted.has(entry.name) ? { ...entry, enabled, missing: false } : entry))
        })
        fetch('/six-arms/skills/toggle', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({ names, enabled }),
        })
          .then((response) => response.json())
          .then((result) => {
            if (!result?.ok) {
              throw new Error(result?.reason === 'skill-not-found'
                ? '有一项找不到正文，整组没有改动'
                : String(result?.reason ?? '切换失败'))
            }
            setData(result)
            setError('')
            showToast(`${enabled ? '已开启' : '已关闭'} ${names.length} 个技能`)
          })
          .catch((err) => {
            load()
            showToast(String(err?.message ?? err), 'error')
          })
          .finally(() => setBusyGroup(''))
      }

      const keyword = query.trim().toLowerCase()
      const items = data === null ? [] : data.items
      const visible = items.filter((item) => {
        if (filter === 'on' && !item.enabled) return false
        if (filter === 'off' && item.enabled) return false
        if (keyword === '') return true
        return item.name.toLowerCase().includes(keyword) ||
          item.description.toLowerCase().includes(keyword)
      })

      const stats = data === null ? null : data.stats

      return h(
        'div',
        { className: 'sm-page' },
        h('div', { className: 'sm-shell' },
          h('header', null,
            h('div', { className: 'ui-headText' },
              h('h1', { className: 'sm-title' }, '技能管理'),
              h('p', { className: 'sm-lede' },
                '关掉的技能不会出现在任何会话的可用技能清单里，模型也就不会主动触发；技能文件不会改动，你随时可以用 ',
                h('code', null, '/名字'),
                ' 手动调用它。'))),

          h('div', { className: 'ui-toolbar' },
            h('div', { className: 'ui-tabs', role: 'tablist' },
              FILTERS.map((entry) => {
                const count = stats === null
                  ? null
                  : entry.id === 'on'
                    ? stats.enabled
                    : entry.id === 'off'
                      ? stats.disabled
                      : stats.total
                return h('button', {
                  key: entry.id,
                  type: 'button',
                  role: 'tab',
                  className: 'ui-tab',
                  'data-on': filter === entry.id ? 'true' : 'false',
                  'aria-selected': filter === entry.id ? 'true' : 'false',
                  onClick: () => setFilter(entry.id),
                }, count === null ? entry.label : `${entry.label} ${count}`)
              })),
            h(UiActions, {
              query,
              onQuery: setQuery,
              onRefresh: load,
              refreshing: loading,
              searchPlaceholder: '搜索名字或描述',
            })),

          error !== ''
            ? h('div', { className: 'sm-error' }, `读取失败：${error}`)
            : null,

          data === null
            ? (loading ? h('div', { className: 'sm-skel' },
                [0, 1, 2, 3, 4, 5].map((index) =>
                  h('div', { key: index, className: 'sm-skelRow' }))) : null)
            : visible.length === 0
              ? h('div', { className: 'sm-empty' },
                  keyword !== ''
                    ? `没有匹配「${query.trim()}」的技能`
                    : filter === 'off'
                      ? '还没有关掉任何技能'
                      : filter === 'on'
                        ? '所有技能都关掉了'
                        : '没有发现任何技能')
              : (() => {
                  const rowOf = (item) => h(SkillRow, {
                    key: item.name,
                    item,
                    expanded: expandedName === item.name,
                    pending: pending.has(item.name),
                    onToggle: toggle,
                    onExpand: (name) => setExpandedName((prev) => (prev === name ? null : name)),
                  })
                  const rows = (items) => items.map(rowOf)
                  // 搜索时自动展开命中项，不让人还要手点一下。
                  const openOf = (id) => keyword !== '' || !collapsed.has(id)
                  // 面板里只剩私有集技能，都是第三方：不再套一层「第三方」标题，直接按来源分组。
                  const buckets = bucketByOwner(visible)
                  const sections = buckets.map(([id, items]) =>
                    h('section', { key: id, className: 'sm-section' },
                      h(GroupHead, {
                        title: ownerLabel(id),
                        hint: undefined,
                        items,
                        level: 'top',
                        open: openOf(id),
                        onOpen: () => toggleCollapsed(id),
                        onAll: (next) => toggleGroup(id, items, next),
                        busy: busyGroup === id,
                      }),
                      openOf(id) ? h('div', { className: 'six-groupBody' }, rows(items)) : null))
                  return sections
                  return sections
                })(),

          h('p', { className: 'sm-note' },
            stats !== null && stats.disabled > 0
              ? `已应用到 ${stats.applied} 个运行中的会话；新会话会自动应用。`
              : '关闭后会自动应用到之后的所有会话。',
            ' 状态保存在 ',
            h('code', null, '~/.dsh/skill-manager/state.json'),
            '。已经加载进会话历史的正文不会被撤回。'),

          toast !== null
            ? h('div', { className: 'sm-toast', 'data-tone': toast.tone ?? 'info', role: 'status' }, toast.message)
            : null,
        ),
      )
    }

    function installStyles() {
      if (document.querySelector('style[data-plugin-css="skill-manager"]') !== null) return undefined
      const tag = document.createElement('style')
      tag.dataset.plugin = '@local/skill-manager'
      tag.dataset.pluginCss = 'skill-manager'
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => {
        try {
          tag.remove()
        } catch {
          /* 忽略 */
        }
      }
    }

    function apply(ctx) {
      ctx.effect(installStyles, 'skill-manager: styles')

      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 45,
          label: () => '技能管理',
        }, IconStack))

      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, SkillPage))
    }
      return { Page: SkillPage, installStyles };
    })();

    /* ───────────────────── 工具页（自 tool-manager 原样搬入） ───────────────────── */
    const ToolsPane = (() => {

    const NS = 'toolManager'
    const zh = {
      tab: '工具',
      title: '工具管理',
      subtitle: '关闭后，该工具的定义不再进入任何会话的上下文，模型不会主动使用它；它仍按名字保留，可在你明确要求时调用。开关对所有会话与子 Agent 生效。',
      search: '搜索工具或描述',
      builtin: '内置工具',
      builtinHint: '官方与插件提供',
      mcpHint: '{count} 台服务器 · 按服务器分',
      mcp: 'MCP 工具',
      skills: '技能',
      skillMaster: '技能目录',
      skillHint: '关闭后，整个技能列表与技能加载工具都会从上下文中消失；单个技能请到技能面板管理。',
      skillCount: '{count} 个技能',
      enabled: '已启用',
      disabled: '已隐藏',
      loading: '正在读取工具目录…',
      empty: '没有匹配的工具。',
      error: '读取失败',
      retry: '重试',
      off: '已关闭',
      on: '已启用',
      skillTag: '技能 {name}',
      unavailable: '当前组合没有可管理的内置或 MCP 工具。',
      uses: '{count} 次',
      neverUsed: '未用过',
      returns: '返回',
      sortBy: '排序',
      sortName: '按名称',
      sortUses: '按次数',
      params: '参数',
      paramName: '名称',
      paramType: '类型',
      paramRequired: '必填',
      paramDescription: '说明',
      type_string: '文本',
      type_number: '数字',
      type_integer: '整数',
      type_boolean: '开关',
      type_array: '数组',
      type_object: '对象',
      type_enum: '选项',
      type_any: '任意',
    }
    const en = {
      tab: 'Tools',
      title: 'Tool manager',
      subtitle: 'When a tool is off, its definition leaves every session context so the model will not reach for it; it stays registered and can still be called by name when you ask for it. Switches apply to every session and subagent.',
      search: 'Search tools or descriptions',
      builtin: 'Built-in tools',
      builtinHint: 'Official and plugin-provided',
      mcpHint: '{count} servers · grouped by server',
      mcp: 'MCP tools',
      skills: 'Skills',
      skillMaster: 'Skill catalog',
      skillHint: 'Off hides the whole skill catalog and the skill loader tool; manage individual skills in the skills panel.',
      skillCount: '{count} skills',
      enabled: 'Enabled',
      disabled: 'Hidden',
      loading: 'Reading the tool catalog…',
      empty: 'No matching tools.',
      error: 'Could not load',
      retry: 'Retry',
      off: 'Off',
      on: 'On',
      skillTag: 'skill {name}',
      unavailable: 'This composition has no built-in or MCP tools to manage.',
      uses: '{count}×',
      neverUsed: 'never used',
      returns: 'Returns',
      sortBy: 'Sort',
      sortName: 'Name',
      sortUses: 'Uses',
      params: 'Parameters',
      paramName: 'Name',
      paramType: 'Type',
      paramRequired: 'Required',
      paramDescription: 'Description',
      type_string: 'text',
      type_number: 'number',
      type_integer: 'integer',
      type_boolean: 'switch',
      type_array: 'array',
      type_object: 'object',
      type_enum: 'choice',
      type_any: 'any',
    }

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
        ctx.locale.register(NS, { zh, en })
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

    const STATE_URL = '/six-arms/tools'
    const TOGGLE_URL = 'api/tool-manager/toggle'

    async function readState() {
      const response = await fetch(new URL(STATE_URL, document.baseURI), {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = await response.json()
      if (!data || data.ok !== true) throw new Error(data?.error ?? 'invalid response')
      return data
    }

    async function writeToggle(kind, name, enabled) {
      const response = await fetch('/six-arms/tools/toggle', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ kind, name, enabled }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = await response.json()
      if (!data || data.ok !== true) throw new Error(data?.error ?? 'invalid response')
      return data
    }

    function Switch({ checked, disabled, label, onToggle, t }) {
      return h('button', {
        type: 'button',
        className: 'tm-switch' + (checked ? ' tm-switch-on' : ''),
        role: 'switch',
        'aria-checked': checked ? 'true' : 'false',
        'aria-label': label,
        title: checked ? t('enabled') : t('disabled'),
        disabled,
        onClick: onToggle,
      }, h('span', { className: 'tm-switch-knob' }))
    }

    function Row({ entry, pending, onToggle, t, selectable, selected, onSelect, onSaveDetail }) {
      const [open, setOpen] = React.useState(false)
      const [editing, setEditing] = React.useState(false)
      const [draft, setDraft] = React.useState('')
      const tags = entry.tags ?? []
      const detail = typeof entry.detail === 'string' && entry.detail.trim() !== ''
        ? entry.detail
        : String(entry.description ?? '')
      const summary = entry.label || entry.description || '\u2014'
      const uses = typeof entry.usage?.all === 'number' ? entry.usage.all : 0
      return h('div', { className: 'tm-row' + (entry.enabled ? '' : ' tm-row-off') + (selected ? ' tm-row-picked' : '') },
        selectable
          ? h('input', {
            type: 'checkbox',
            className: 'tm-check',
            checked: selected === true,
            'aria-label': entry.name,
            onChange: onSelect,
          })
          : null,
        h('span', { className: 'six-led', 'data-on': entry.enabled ? 'true' : 'false' }),
        h('div', { className: 'tm-row-main' },
          h('div', { className: 'tm-row-title' },
            h('code', { className: 'tm-name' }, entry.name),
            entry.server === undefined ? null : h('span', { className: 'tm-tag' }, entry.server),
            entry.hiddenByServer === true ? h('span', { className: 'tm-tag tm-tag-muted' }, '服务器已关') : null,
            tags.map((tag) => h('span', { key: tag, className: 'tm-tag' }, t('skillTag', { name: tag }))),
            entry.enabled ? null : h('span', { className: 'tm-tag tm-tag-muted' }, t('off')),
            uses === 0
              ? h('span', { className: 'tm-tag tm-tag-muted', title: '装了但还没被调用过' }, t('neverUsed'))
              : h('span', { className: 'tm-tag tm-uses' }, t('uses', { count: uses })),
            entry.note === true ? h('span', { className: 'tm-tag' }, '我的备注') : null,
            h('button', {
              type: 'button',
              className: 'tm-more',
              'aria-expanded': open ? 'true' : 'false',
              onClick: () => setOpen((prev) => !prev),
            }, open ? '收起说明' : '详细说明'),
          ),
          h('p', { className: 'tm-desc' }, summary),
          open && editing
            ? h('div', { className: 'tm-edit' },
              h('textarea', {
                className: 'tm-edit-box',
                value: draft,
                placeholder: '写这条工具的说明或你自己的备注…',
                onChange: (event) => setDraft(event.target.value),
              }),
              h('div', { className: 'tm-edit-actions' },
                h('button', {
                  type: 'button',
                  className: 'tm-mini tm-mini-primary',
                  onClick: () => {
                    setEditing(false)
                    onSaveDetail(entry.name, draft)
                  },
                }, '保存'),
                h('button', { type: 'button', className: 'tm-mini', onClick: () => setEditing(false) }, '取消'),
                h('button', {
                  type: 'button',
                  className: 'tm-mini',
                  onClick: () => {
                    setEditing(false)
                    onSaveDetail(entry.name, '')
                  },
                }, '恢复默认')))
            : open
              ? h('pre', {
                className: 'tm-detail',
                title: '双击编辑',
                onDoubleClick: () => {
                  setDraft(detail)
                  setEditing(true)
                },
              }, detail)
              : null,
          open && entry.returns !== undefined
            ? h('p', { className: 'tm-returns' }, `${t('returns')}: ${entry.returns}`)
            : null,
        ),
        h(Switch, {
          checked: entry.enabled,
          disabled: pending || entry.hiddenByServer === true,
          label: entry.name,
          t,
          onToggle: () => onToggle(entry.name, !entry.enabled),
        }),
      )
    }

    function Section({ title, meta, children }) {
      return h('section', { className: 'tm-section' },
        h('div', { className: 'tm-section-head' },
          h('h3', null, title),
          meta === undefined ? null : h('span', { className: 'tm-section-meta' }, meta),
        ),
        h('div', { className: 'tm-rows' }, children),
      )
    }

    /** 分类管理：新建 / 改名 / 删除 / 拖动排序（最多两层）。 */
    function CategoryManager({ groups, error, onAction }) {
      const [name, setName] = React.useState('')
      const [parent, setParent] = React.useState('')
      const [dragId, setDragId] = React.useState('')
      const [draft, setDraft] = React.useState({})
      const tops = groups.filter((group) => group.parent === undefined)
      const childrenOf = (id) => groups.filter((group) => group.parent === id)
      const patchDraft = (id, value) => setDraft((current) => ({ ...current, [id]: value }))

      const dropOn = (targetId) => {
        if (dragId === '' || dragId === targetId) return
        const ids = groups.map((group) => group.id)
        const from = ids.indexOf(dragId)
        const to = ids.indexOf(targetId)
        if (from === -1 || to === -1) return
        ids.splice(from, 1)
        ids.splice(to, 0, dragId)
        setDragId('')
        onAction({ action: 'order', ids })
      }

      const rowOf = (group, depth) => h('div', {
        key: group.id,
        className: 'tm-cat-row',
        draggable: true,
        onDragStart: () => setDragId(group.id),
        onDragOver: (event) => event.preventDefault(),
        onDrop: () => dropOn(group.id),
        style: depth > 0 ? { paddingLeft: '22px' } : undefined,
      },
      h('span', { className: 'tm-cat-drag', title: '拖动排序' }, '⠿'),
      h('input', {
        className: 'tm-cat-name',
        value: draft[group.id] ?? group.name,
        'aria-label': group.name,
        onChange: (event) => patchDraft(group.id, event.target.value),
        onBlur: () => {
          const next = (draft[group.id] ?? group.name).trim()
          if (next !== '' && next !== group.name) onAction({ action: 'rename', id: group.id, name: next })
          else patchDraft(group.id, group.name)
        },
      }),
      h('button', {
        type: 'button',
        className: 'tm-cat-del',
        title: '删除分类',
        onClick: () => {
          if (!window.confirm(`删掉分类「${group.name}」？里面的工具会落到「未分类」。`)) return
          onAction({ action: 'delete', id: group.id })
        },
      }, '删除'))

      return h('div', { className: 'tm-cat-panel' },
        h('div', { className: 'tm-cat-title' }, '分类管理'),
        h('div', { className: 'tm-cat-hint' }, '拖动 ⠿ 调顺序；改完名字点一下别处保存；子分类最多一层。'),
        ...tops.map((group) => [rowOf(group, 0), ...childrenOf(group.id).map((child) => rowOf(child, 1))]),
        h('div', { className: 'tm-cat-add' },
          h('input', {
            className: 'tm-cat-name',
            placeholder: '新分类名',
            value: name,
            onChange: (event) => setName(event.target.value),
          }),
          h('select', {
            className: 'tm-select',
            value: parent,
            onChange: (event) => setParent(event.target.value),
          },
          h('option', { value: '' }, '顶层'),
          ...tops.map((group) => h('option', { key: group.id, value: group.id }, `放在「${group.name}」下`))),
          h('button', {
            type: 'button',
            className: 'tm-mini tm-mini-primary',
            onClick: () => {
              if (name.trim() === '') return
              onAction({ action: 'create', name, parent: parent === '' ? undefined : parent })
              setName('')
            },
          }, '添加')),
        error !== '' ? h('div', { className: 'tm-batch-error' }, error) : null)
    }

    function ToolManager(props) {
      const t = typeof props?.t === 'function' ? props.t : fallbackTranslate
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState('')
      const [loading, setLoading] = React.useState(true)
      const [query, setQuery] = React.useState('')
      const [filter, setFilter] = React.useState('all')
      const [pending, setPending] = React.useState({})
      const [collapsed, toggleCollapsed] = useCollapsed('dsh.sixArms.tools.collapsed')
      const [busyGroup, setBusyGroup] = React.useState('')
      const [sort, setSort] = React.useState('name')
      const [batch, setBatch] = React.useState(false)
      const [selected, setSelected] = React.useState(() => new Set())
      const [batchTarget, setBatchTarget] = React.useState('')
      const [manage, setManage] = React.useState(false)
      const [catError, setCatError] = React.useState('')

      /** 整组一次开关：一次请求改完全组（宿主只写一次盘、只重装一轮影子）。 */
      const toggleGroup = async (key, names, enabled) => {
        if (busyGroup !== '' || names.length === 0) return
        setBusyGroup(key)
        setError('')
        try {
          const response = await fetch('/six-arms/tools/toggle', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ names, enabled }),
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const next = await response.json()
          if (next?.ok !== true) throw new Error(next?.error ?? 'invalid response')
          setData(next)
        } catch (cause) {
          setError(String(cause?.message ?? cause))
        } finally {
          setBusyGroup('')
        }
      }

      const load = React.useCallback(async () => {
        setLoading(true)
        setError('')
        try {
          setData(await readState())
        } catch (cause) {
          setError(String(cause?.message ?? cause))
        } finally {
          setLoading(false)
        }
      }, [])

      React.useEffect(() => {
        void load();
        // 工具表会变（插件增删、MCP 重连）：静默轮询。
        const timer = setInterval(() => {
          if (!panelVisible('tm-page')) return;
          void load();
        }, 8000);
        return () => clearInterval(timer);
      }, [load])

      const toggle = React.useCallback(async (kind, name, enabled) => {
        const key = `${kind}:${name}`
        setPending((current) => ({ ...current, [key]: true }))
        setError('')
        try {
          setData(await writeToggle(kind, name, enabled))
        } catch (cause) {
          setError(String(cause?.message ?? cause))
        } finally {
          setPending((current) => {
            const next = { ...current }
            delete next[key]
            return next
          })
        }
      }, [])

      const filtered = React.useMemo(() => {
        const map = new Map()
        if (!data) return { map, total: 0 }
        const needle = query.trim().toLowerCase()
        const matches = (entry) => needle.length === 0
          || entry.name.toLowerCase().includes(needle)
          || (entry.label ?? '').toLowerCase().includes(needle)
          || (entry.description ?? '').toLowerCase().includes(needle)
          || (entry.server ?? '').toLowerCase().includes(needle)
        let total = 0
        for (const entry of data.tools ?? []) {
          if (!matches(entry)) continue
          if (filter === 'on' && entry.enabled !== true) continue
          if (filter === 'off' && entry.enabled === true) continue
          const category = entry.group ?? toolCategoryOf(entry)
          const group = map.get(category) ?? []
          group.push(entry)
          map.set(category, group)
          total += 1
        }
        if (sort === 'uses') {
          for (const group of map.values()) {
            group.sort((left, right) => (right.usage?.all ?? 0) - (left.usage?.all ?? 0) || left.name.localeCompare(right.name))
          }
        }
        return { map, total }
      }, [data, query, filter, sort])

      const skillPending = pending['skill:skill'] === true

      // 折叠是「按分组记」的；搜索或按状态筛选时临时全展开，命中项不用再手点。
      const openOf = (id) => query.trim() !== '' || filter !== 'all' || !collapsed.has(id)
      // 组开关与计数按“整组”算，不按搜索结果算：搜索只是过滤显示的行。
      const allTools = data === null ? [] : (data.tools ?? [])
      const categoryAll = new Map()
      for (const entry of allTools) {
        const category = entry.group ?? toolCategoryOf(entry)
        const list = categoryAll.get(category) ?? []
        list.push(entry)
        categoryAll.set(category, list)
      }

      /* 分类：宿主的自定义分组；没拿到时退回默认三组。 */
      const groupList = Array.isArray(data?.categories?.groups)
        ? data.categories.groups
        : TOOL_CATEGORIES.map((category) => ({ id: category.id, name: category.label }))
      const groupById = new Map(groupList.map((group) => [group.id, group]))
      const topGroups = groupList.filter((group) => group.parent === undefined)
      const childrenOf = (id) => groupList.filter((group) => group.parent === id)
      const groupNameOf = (id) => (id === 'unclassified' ? '未分类' : (groupById.get(id)?.name ?? id))
      const toolsOfGroup = (id) => allTools.filter((entry) => (entry.group ?? toolCategoryOf(entry)) === id)

      const categoryAction = async (body) => {
        setCatError('')
        try {
          const response = await fetch('/six-arms/tools/categories', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify(body),
          })
          const next = await response.json()
          if (next?.ok !== true) throw new Error(next?.error ?? '操作失败')
          await load()
        } catch (cause) {
          setCatError(String(cause?.message ?? cause))
        }
      }

      const saveDetail = async (name, text) => {
        setCatError('')
        try {
          const response = await fetch('/six-arms/tools/note', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ name, text }),
          })
          const next = await response.json()
          if (next?.ok !== true) throw new Error(next?.error ?? '保存失败')
          await load()
        } catch (cause) {
          setCatError(String(cause?.message ?? cause))
        }
      }

      const toggleSelect = (name) => {
        setSelected((current) => {
          const next = new Set(current)
          if (next.has(name)) next.delete(name)
          else next.add(name)
          return next
        })
      }

      const selectAllVisible = () => {
        const next = new Set()
        for (const list of filtered.map.values()) for (const entry of list) next.add(entry.name)
        setSelected(next)
      }

      const moveSelected = async () => {
        if (batchTarget === '' || selected.size === 0) return
        await categoryAction({ action: 'assign', names: [...selected], group: batchTarget })
        setSelected(new Set())
        setBatchTarget('')
      }

      const renderRows = (entries) => entries.map((entry) => h(Row, {
        key: entry.name,
        entry,
        t,
        selectable: batch,
        selected: selected.has(entry.name),
        onSelect: () => toggleSelect(entry.name),
        onSaveDetail: (name, text) => { void saveDetail(name, text) },
        pending: pending[`tool:${entry.name}`] === true,
        onToggle: (name, enabled) => toggle('tool', name, enabled),
      }))

      return h('div', { className: 'tm-page' },
        h('style', null, TM_CSS),
        h('header', { className: 'tm-header' },
          h('div', null,
            h('h2', { className: 'tm-title' }, t('title')),
            h('p', { className: 'tm-subtitle' }, t('subtitle')),
          ),
        ),

        error.length > 0
          ? h('div', { className: 'tm-error', role: 'alert' },
            h('span', null, `${t('error')}: ${error}`),
            h('button', { type: 'button', className: 'tm-retry', onClick: () => { void load() } }, t('retry')),
          )
          : null,

        loading && data === null
          ? h('p', { className: 'tm-loading' }, t('loading'))
          : null,

        h('div', { className: 'ui-toolbar' },
          h('div', { className: 'ui-tabs', role: 'tablist' },
            [['all', '全部'], ['on', '已开启'], ['off', '已关闭']].map(([id, label]) => {
              const counts = {
                all: allTools.length,
                on: allTools.filter((entry) => entry.enabled).length,
                off: allTools.filter((entry) => !entry.enabled).length,
              }
              return h('button', {
                key: id,
                type: 'button',
                role: 'tab',
                className: 'ui-tab',
                'data-on': filter === id ? 'true' : 'false',
                'aria-selected': filter === id ? 'true' : 'false',
                onClick: () => setFilter(id),
              }, `${label} ${counts[id]}`)
            })),
          h('div', { className: 'ui-tabs', role: 'tablist', 'aria-label': t('sortBy') },
            [['name', t('sortName')], ['uses', t('sortUses')]].map(([id, label]) => h('button', {
              key: id,
              type: 'button',
              role: 'tab',
              className: 'ui-tab',
              'data-on': sort === id ? 'true' : 'false',
              'aria-selected': sort === id ? 'true' : 'false',
              onClick: () => setSort(id),
            }, label))),
          h('div', { className: 'ui-tabs' },
            h('button', {
              type: 'button',
              className: 'ui-tab',
              'data-on': manage ? 'true' : 'false',
              onClick: () => setManage((value) => !value),
            }, '分类管理'),
            h('button', {
              type: 'button',
              className: 'ui-tab',
              'data-on': batch ? 'true' : 'false',
              onClick: () => {
                setBatch((value) => !value)
                setSelected(new Set())
              },
            }, '批量管理')),
          h(UiActions, {
            query,
            onQuery: setQuery,
            onRefresh: () => { void load() },
            refreshing: loading,
            searchPlaceholder: t('search'),
          })),

        batch
          ? h('div', { className: 'tm-batch' },
            h('span', { className: 'tm-batch-count' }, `已选 ${selected.size} 个`),
            h('button', { type: 'button', className: 'tm-mini', onClick: selectAllVisible }, '全选当前'),
            h('button', { type: 'button', className: 'tm-mini', onClick: () => setSelected(new Set()) }, '清空'),
            h('select', {
              className: 'tm-select',
              value: batchTarget,
              onChange: (event) => setBatchTarget(event.target.value),
            },
            h('option', { value: '' }, '移动到…'),
            ...groupList.map((group) => h('option', { key: group.id, value: group.id }, `${group.parent === undefined ? '' : '　'}${group.name}`)),
            h('option', { value: 'unclassified' }, '未分类')),
            h('button', {
              type: 'button',
              className: 'tm-mini tm-mini-primary',
              disabled: batchTarget === '' || selected.size === 0,
              onClick: () => { void moveSelected() },
            }, '应用'),
            catError !== '' ? h('span', { className: 'tm-batch-error' }, catError) : null)
          : null,

        manage
          ? h(CategoryManager, {
            groups: groupList,
            error: catError,
            onAction: (body) => { void categoryAction(body) },
          })
          : null,

        ...(manage ? [] : (() => {
          const blocks = []
          for (const group of topGroups) {
            const own = toolsOfGroup(group.id)
            const rows = filtered.map.get(group.id) ?? []
            const children = childrenOf(group.id).map((child) => ({
              group: child,
              own: toolsOfGroup(child.id),
              rows: filtered.map.get(child.id) ?? [],
            }))
            const total = own.length + children.reduce((sum, child) => sum + child.own.length, 0)
            if (data === null || total === 0) continue
            blocks.push(h('section', { key: group.id, className: 'tm-block' },
              h(GroupHead, {
                title: group.name,
                hint: `${own.filter((entry) => entry.enabled).length}/${own.length}`,
                items: own,
                level: 'top',
                open: openOf(group.id),
                onOpen: () => toggleCollapsed(group.id),
                onAll: (next) => { void toggleGroup(group.id, own.map((entry) => entry.name), next) },
                busy: busyGroup === group.id,
              }),
              openOf(group.id)
                ? h('div', { className: 'six-groupBody tm-body' },
                  rows.length > 0 ? renderRows(rows) : null,
                  children.map((child) => h('div', { key: child.group.id, className: 'tm-subblock' },
                    h(GroupHead, {
                      title: child.group.name,
                      hint: `${child.own.filter((entry) => entry.enabled).length}/${child.own.length}`,
                      items: child.own,
                      level: 'sub',
                      open: openOf(child.group.id),
                      onOpen: () => toggleCollapsed(child.group.id),
                      onAll: (next) => { void toggleGroup(child.group.id, child.own.map((entry) => entry.name), next) },
                      busy: busyGroup === child.group.id,
                    }),
                    openOf(child.group.id) ? renderRows(child.rows) : null)))
                : null))
          }
          const loose = toolsOfGroup('unclassified')
          if (data !== null && loose.length > 0) {
            blocks.push(h('section', { key: 'unclassified', className: 'tm-block' },
              h(GroupHead, {
                title: '未分类',
                hint: `${loose.filter((entry) => entry.enabled).length}/${loose.length}`,
                items: loose,
                level: 'top',
                open: openOf('unclassified'),
                onOpen: () => toggleCollapsed('unclassified'),
                onAll: (next) => { void toggleGroup('unclassified', loose.map((entry) => entry.name), next) },
                busy: busyGroup === 'unclassified',
              }),
              openOf('unclassified')
                ? h('div', { className: 'six-groupBody tm-body' }, renderRows(filtered.map.get('unclassified') ?? []))
                : null))
          }
          return blocks
        })()),

        data !== null && filtered.total === 0 && (data.tools ?? []).length > 0
          ? h('p', { className: 'tm-loading' }, t('empty'))
          : null,
        data !== null && (data.tools ?? []).length === 0
          ? h('p', { className: 'tm-loading' }, t('unavailable'))
          : null,
      )
    }

    const TM_CSS = `
.tm-page { height: 100%; overflow: auto; padding: 28px 32px 48px; color: var(--dsw-alias-label-primary); }
.tm-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 24px; margin-bottom: 20px; }
.tm-title { margin: 0 0 6px; font-size: 18px; font-weight: 600; }
.tm-subtitle { margin: 0; max-width: 720px; font-size: 12.5px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
.tm-search { flex: 0 0 260px; height: 32px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; outline: none; }
.tm-search:focus { border-color: var(--dsw-alias-brand-primary); }
.tm-section { margin-top: 18px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
.tm-section-head { display: flex; align-items: baseline; justify-content: space-between; padding: 12px 16px; border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); }
.tm-section-head h3 { margin: 0; font-size: 13px; font-weight: 600; }
.tm-section-meta { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.tm-server { border-bottom: 1px solid var(--dsw-alias-border-l1); }
.tm-block { margin-top: 16px; }
.tm-body { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; overflow: hidden; background: var(--dsw-alias-bg-layer-1); margin-top: 6px; }
.tm-server:last-child { border-bottom: none; }
.tm-server-head { padding: 8px 16px; background: var(--dsw-alias-bg-layer-2); font-size: 12px; color: var(--dsw-alias-label-secondary); }
.tm-server-name { font-weight: 600; letter-spacing: 0.02em; }
.tm-row { display: flex; align-items: center; gap: 16px; padding: 12px 16px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.tm-row:last-child { border-bottom: none; }
.tm-row-off .tm-name { color: var(--dsw-alias-label-secondary); }
.tm-row-main { min-width: 0; flex: 1; }
.tm-row-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.tm-name { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; }
.tm-desc { margin: 4px 0 0; font-size: 12.5px; line-height: 1.5; color: var(--dsw-alias-label-secondary); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.tm-tag { font-size: 11px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); }
.tm-tag-muted { border-color: var(--dsw-alias-border-l1); color: var(--dsw-alias-state-idle-primary); }
.tm-switch { position: relative; flex: 0 0 auto; width: 36px; height: 20px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); cursor: pointer; padding: 0; transition: background 120ms ease, border-color 120ms ease; }
.tm-switch:disabled { opacity: 0.55; cursor: default; }
.tm-switch-on { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }
.tm-switch-knob { position: absolute; top: 1px; left: 1px; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-bg-base); transition: transform 120ms ease; }
.tm-switch-on .tm-switch-knob { transform: translateX(16px); }
.tm-error { display: flex; align-items: center; gap: 12px; margin: 12px 0; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); font-size: 12.5px; }
.tm-retry { margin-left: auto; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; border-radius: 6px; padding: 4px 10px; font: inherit; font-size: 12px; cursor: pointer; }
.tm-loading { color: var(--dsw-alias-label-secondary); font-size: 13px; }
.tm-more { margin-left: 8px; border: 0; background: transparent; color: var(--dsw-alias-brand-primary); font: inherit; font-size: 11.5px; padding: 0; cursor: pointer; }
.tm-more:hover { text-decoration: underline; }
.tm-detail { margin: 6px 0 0; padding: 8px 10px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2); font: inherit; font-size: 12px; line-height: 1.65; color: var(--dsw-alias-label-secondary); white-space: pre-wrap; word-break: break-word; max-height: 260px; overflow: auto; }
.tm-uses { color: var(--dsw-alias-label-primary); }
.tm-returns { margin: 6px 0 0; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.tm-check { width: 15px; height: 15px; flex: none; accent-color: var(--dsw-alias-brand-primary); }
.tm-row-picked { background: var(--dsw-alias-bg-layer-1); }
.tm-batch { display: flex; align-items: center; gap: 8px; margin: 12px 0 0; padding: 8px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); font-size: 12px; flex-wrap: wrap; }
.tm-batch-count { color: var(--dsw-alias-label-secondary); }
.tm-batch-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.tm-select { height: 26px; padding: 0 6px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-base); color: inherit; font: inherit; font-size: 12px; }
.tm-mini { height: 26px; padding: 0 10px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: inherit; font: inherit; font-size: 12px; cursor: pointer; }
.tm-mini:disabled { opacity: .5; cursor: default; }
.tm-mini-primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-base); }
.tm-subblock { border-top: 1px solid var(--dsw-alias-border-l1); padding-left: 18px; }
.tm-cat-panel { margin-top: 12px; padding: 12px 14px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); }
.tm-cat-title { font-size: 13px; font-weight: 600; margin-bottom: 4px; }
.tm-cat-hint { font-size: 11.5px; color: var(--dsw-alias-label-secondary); margin-bottom: 8px; }
.tm-cat-row { display: flex; align-items: center; gap: 8px; padding: 4px 0; }
.tm-cat-drag { cursor: grab; color: var(--dsw-alias-label-secondary); user-select: none; }
.tm-cat-name { flex: 1; min-width: 0; height: 26px; padding: 0 8px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base); color: inherit; font: inherit; font-size: 12px; }
.tm-cat-del { height: 26px; padding: 0 8px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-state-error-primary); font: inherit; font-size: 11.5px; cursor: pointer; }
.tm-cat-add { display: flex; gap: 8px; align-items: center; margin-top: 10px; }
.tm-edit { margin-top: 6px; }
.tm-edit-box { width: 100%; min-height: 120px; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-base); color: inherit; font: inherit; font-size: 12px; line-height: 1.6; resize: vertical; box-sizing: border-box; }
.tm-edit-actions { display: flex; gap: 8px; margin-top: 6px; }
`
      return { Page: ToolManager, zh, en };
    })();

/* ─────────────────────── 会话入口（输入框） ─────────────────────── */

    /**
     * 输入框里的「三头六臂」按钮 + 只作用于当前会话的面板。
     *
     * 面板长得和左侧栏全局页一套（同样的开关、同样的分组），差别只有：
     * 数据从 /six-arms/session/* 来，改的是这一条会话的策略。
     */

    const SESSION_CSS = [
      '.sa-chip{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 8px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1;cursor:pointer;white-space:nowrap}',
      '.sa-chip:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.sa-chip[data-armed="true"]{color:var(--dsw-alias-brand-primary)}',
      '.sa-chip[data-open="true"]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.sa-backdrop{position:fixed;inset:0;z-index:400;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,.28);padding:24px}',
      '.sa-card{width:min(560px,100%);max-height:min(82vh,760px);display:flex;flex-direction:column;border-radius:14px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);box-shadow:0 18px 48px rgba(15,23,42,.18);overflow:hidden}',
      '.sa-head{display:flex;align-items:flex-start;gap:12px;padding:16px 18px 8px;flex:none}',
      '.sa-head h3{margin:0;font-size:15px;line-height:22px;font-weight:600;display:flex;align-items:center;gap:8px}',
      '.sa-intro{margin:4px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.sa-head>button:first-of-type{margin-left:auto}',
      '.sa-searchRow{padding:0 18px 8px}',
      '.sa-searchInput{width:100%;height:30px;padding:0 10px;border-radius:8px;border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;outline:none;box-sizing:border-box}',
      '.sa-searchInput:focus{border-color:var(--dsw-alias-brand-primary)}',
      '.sa-iconBtn{width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:14px;cursor:pointer;padding:0}',
      '.sa-iconBtn:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.sa-iconBtn[data-on="true"]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.sa-x{margin-left:auto;flex:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:16px;line-height:1;padding:4px 6px;border-radius:6px;cursor:pointer}',
      '.sa-x:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.sa-tabs{display:flex;gap:2px;padding:2px;margin:2px 18px 0;border-radius:9px;background:var(--dsw-alias-bg-layer-2);align-self:flex-start;flex:none}',
      '.sa-tab{border:0;background:0 0;font:inherit;font-size:12px;line-height:18px;padding:4px 12px;border-radius:7px;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.sa-tab[data-on="true"]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600;box-shadow:0 1px 2px rgba(15,23,42,.08)}',
      '.sa-body{overflow:auto;padding:12px 18px;display:flex;flex-direction:column;gap:12px;min-height:0;flex:1 1 auto}',
      '.sa-hint{margin:0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}',
      '.sa-block{border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;overflow:hidden;background:var(--dsw-alias-bg-layer-1);flex:none}',
      '.sa-block-head{display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--dsw-alias-bg-layer-2);font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.sa-fold{flex:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:1;padding:2px 4px;border-radius:4px;cursor:pointer}',
      '.sa-fold:hover{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary)}',
      '.sa-block-title{font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.sa-count{font-variant-numeric:tabular-nums}',
      '.sa-rows{display:flex;flex-direction:column;flex:none}',
      '.sa-row{display:flex;align-items:center;gap:12px;padding:8px 12px;border-bottom:.5px solid var(--dsw-alias-border-l1);flex:0 0 auto}',
      '.sa-row:last-child{border-bottom:0}',
      '.sa-row:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.sa-row-off .sa-name{color:var(--dsw-alias-label-secondary)}',
      '.sa-row-main{min-width:0;flex:1}',
      '.sa-row-title{display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
      '.sa-name{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.sa-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dsw-alias-border-l4)}',
      '.sa-dot[data-tone="connected"]{background:var(--dsw-alias-state-success-primary,#16a34a)}',
      '.sa-dot[data-tone="offline"]{background:var(--dsw-alias-state-warn-primary,#d97706)}',
      '.sa-dot[data-tone="hidden"]{background:var(--dsw-alias-label-tertiary)}',
      '.sa-dot[data-tone="disabled"]{background:var(--dsw-alias-border-l4)}',
      '.sa-desc{margin:2px 0 0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
      '.sa-more-line{margin-top:4px}',
      '.sa-more{border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:11px;line-height:16px;padding:0;cursor:pointer}',
      '.sa-more:hover{text-decoration:underline}',
      '.sa-detail{margin:6px 0 0;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);font:inherit;font-size:11.5px;line-height:1.65;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word;max-height:240px;overflow:auto}',
      '.sa-tag{font-size:10px;line-height:16px;padding:0 6px;border-radius:999px;border:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}',
      '.sa-switch{position:relative;flex:0 0 auto;width:34px;height:19px;border-radius:999px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);cursor:pointer;padding:0;transition:background 120ms ease,border-color 120ms ease}',
      '.sa-switch:disabled{opacity:.5;cursor:default}',
      '.sa-switch[data-on="true"]{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}',
      '.sa-knob{position:absolute;top:1px;left:1px;width:15px;height:15px;border-radius:50%;background:var(--dsw-alias-bg-base);transition:transform 120ms ease}',
      '.sa-switch[data-on="true"] .sa-knob{transform:translateX(15px)}',
      '.sa-foot{display:flex;align-items:center;gap:8px;padding:8px 18px 12px;border-top:.5px solid var(--dsw-alias-border-l1);flex:none}',
      '.sa-status{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.sa-status[data-error="true"]{color:var(--dsw-alias-state-error-primary)}',
      '.sa-empty{padding:10px 12px;font-size:12px;color:var(--dsw-alias-label-secondary)}',
      '.sa-toolbar{display:flex;align-items:center;gap:8px;padding:6px 12px;border-bottom:.5px solid var(--dsw-alias-border-l1);flex:none;flex-wrap:wrap}',
      '.sa-seg{display:inline-flex;padding:1px;border-radius:7px;background:var(--dsw-alias-bg-layer-2)}',
      '.sa-seg-btn{border:0;background:0 0;font:inherit;font-size:11px;line-height:16px;padding:2px 8px;border-radius:6px;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.sa-seg-btn[data-on="true"]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600}',
      '.sa-tag-uses{color:var(--dsw-alias-label-primary)}',
      '.sa-tag-zero{color:var(--dsw-alias-state-warn-primary)}',
      '.sa-subblock{padding-left:12px;border-left:2px solid var(--dsw-alias-border-l1);margin-left:8px}',
    ].join('');

    /** 输入框容器会裁切 fixed 元素，面板挂到 document.body。 */
    let sessionPortal = null;
    try {
      const reactDom = require('react-dom');
      if (reactDom !== null && reactDom !== undefined && typeof reactDom.createPortal === 'function') {
        sessionPortal = reactDom.createPortal.bind(reactDom);
      }
    } catch {
      sessionPortal = null;
    }

    const SESSION_TABS = [
      { id: 'mcp', label: 'MCP' },
      { id: 'skills', label: '技能' },
      { id: 'tools', label: '工具' },
    ];

    /** 按钮和浮层跨槽位，共用这份模块级状态。 */
    const sessionListeners = new Set();
    const sessionStore = { open: false, session: '', data: null, busy: false, note: '', noteError: false };

    function sessionEmit() {
      for (const listener of Array.from(sessionListeners)) {
        try {
          listener();
        } catch {
          /* 一个坏订阅不能拖垮其他 */
        }
      }
    }

    function sessionPatch(next) {
      Object.assign(sessionStore, next);
      sessionEmit();
    }

    function sessionSnapshot() {
      return {
        open: sessionStore.open,
        session: sessionStore.session,
        data: sessionStore.data,
        busy: sessionStore.busy,
        note: sessionStore.note,
        noteError: sessionStore.noteError,
      };
    }

    function useSessionStore() {
      const [snapshot, setSnapshot] = React.useState(sessionSnapshot);
      React.useEffect(() => {
        let alive = true;
        const listener = () => {
          if (alive) setSnapshot(sessionSnapshot());
        };
        sessionListeners.add(listener);
        setSnapshot(sessionSnapshot());
        return () => {
          alive = false;
          sessionListeners.delete(listener);
        };
      }, []);
      return snapshot;
    }

    async function sessionReadState(sessionId, withCatalog = true) {
      const suffix = withCatalog ? '' : '&catalog=0';
      const response = await fetch(`/six-arms/session/state?session=${encodeURIComponent(sessionId)}${suffix}`, {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
        cache: 'no-store',
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || body === null || body.ok !== true) {
        throw new Error(body && typeof body.reason === 'string' ? body.reason : `HTTP ${response.status}`);
      }
      return body;
    }

    async function sessionWritePolicy(sessionId, patch) {
      const response = await fetch('/six-arms/session/policy', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ session: sessionId, patch }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || body === null || body.ok !== true) {
        throw new Error(body && typeof body.reason === 'string' ? body.reason : `HTTP ${response.status}`);
      }
      return body;
    }

    /** 轻量响应（只带策略）合进旧数据；带目录的整份替换。 */
    function applySessionPayload(payload) {
      const previous = sessionStore.data;
      if (payload !== null && payload !== undefined && payload.catalog === undefined
        && previous !== null && previous !== undefined) {
        sessionPatch({
          data: {
            ...previous,
            policy: payload.policy ?? previous.policy,
            live: payload.live ?? previous.live,
          },
        });
        return;
      }
      sessionPatch({ data: payload });
    }

    async function sessionLoad(sessionId, quiet, withCatalog = true) {
      if (typeof sessionId !== 'string' || sessionId === '') return;
      if (!quiet) sessionPatch({ busy: true, note: '', noteError: false });
      try {
        const payload = await sessionReadState(sessionId, withCatalog);
        sessionPatch({ session: sessionId });
        applySessionPayload(payload);
      } catch (error) {
        sessionPatch({ note: `读取失败：${error && error.message ? error.message : error}`, noteError: true });
      } finally {
        sessionPatch({ busy: false });
      }
    }

    function sessionSave(patch) {
      const sessionId = sessionStore.session;
      if (sessionId === '') return;
      sessionPatch({ busy: true, note: '', noteError: false });
      sessionWritePolicy(sessionId, patch)
        .then((payload) => {
          applySessionPayload(payload);
          sessionPatch({ busy: false, note: '已保存' });
        })
        .catch((error) => sessionPatch({
          busy: false,
          note: `操作失败：${error && error.message ? error.message : error}`,
          noteError: true,
        }));
    }

    /** 列表里切换一项：不在表里就加进去，在就拿出来。 */
    function toggleList(list, name) {
      const next = Array.isArray(list) ? list.slice() : [];
      const at = next.indexOf(name);
      if (at === -1) next.push(name);
      else next.splice(at, 1);
      return next;
    }

    function SessionSwitch({ enabled, disabled, label, onToggle }) {
      return h('button', {
        type: 'button',
        className: 'sa-switch',
        'data-on': enabled ? 'true' : 'false',
        role: 'switch',
        'aria-checked': enabled ? 'true' : 'false',
        'aria-label': label,
        disabled,
        onClick: onToggle,
      }, h('span', { className: 'sa-knob' }));
    }

    function SessionRow({ name, note, description, detail, uses, tags, tone, enabled, busy, onToggle }) {
      const list = Array.isArray(tags) ? tags.filter((tag) => typeof tag === 'string' && tag !== '') : [];
      const [open, setOpen] = React.useState(false);
      const full = typeof detail === 'string' ? detail.trim() : '';
      const count = typeof uses === 'number' ? uses : null;
      return h('div', { className: 'sa-row' + (enabled ? '' : ' sa-row-off') },
        h('div', { className: 'sa-row-main' },
          h('div', { className: 'sa-row-title' },
            tone === undefined || tone === '' ? null : h('span', { className: 'sa-dot', 'data-tone': tone }),
            h('code', { className: 'sa-name' }, name),
            note === undefined || note === '' ? null : h('span', { className: 'sa-tag' }, note),
            count === 0 ? h('span', { className: 'sa-tag sa-tag-zero', title: '装了但还没被调用过' }, '未用') : null,
            count !== null && count > 0 ? h('span', { className: 'sa-tag sa-tag-uses' }, `${count} 次`) : null,
            list.map((tag) => h('span', { key: tag, className: 'sa-tag' }, tag))),
          description === undefined || description === '' ? null : h('p', { className: 'sa-desc' }, description),
          full === '' ? null : h('div', { className: 'sa-more-line' },
            h('button', {
              type: 'button',
              className: 'sa-more',
              'aria-expanded': open ? 'true' : 'false',
              onClick: () => setOpen((prev) => !prev),
            }, open ? '收起说明' : '详细说明')),
          open && full !== '' ? h('pre', { className: 'sa-detail' }, full) : null),
        h(SessionSwitch, { enabled, disabled: busy, label: name, onToggle }));
    }

    /** 一组里能动的行。 */
    function groupRows(rows) {
      return Array.isArray(rows) ? rows.filter((row) => row !== null && row !== undefined) : [];
    }

    /** 全开 → 全关，否则 → 全开，和全局页的组开关一致。 */
    function groupAllOff(rows) {
      const list = groupRows(rows);
      return list.length > 0 && list.every((row) => row.enabled === false);
    }

    /**
     * 算一组行的下一步：
     *   打开 → 记进 on*（覆盖全局关闭），并从 off* 里拿掉；
     *   关闭 → 从 on* 里拿掉；本来就不受全局影响的行再记进 off*。
     */
    function groupNext(policy, field, rows, enable) {
      const off = new Set(policy[`off${field}`] ?? []);
      const on = new Set(policy[`on${field}`] ?? []);
      for (const row of groupRows(rows)) {
        if (enable) {
          off.delete(row.name);
          if (row.globalHidden || row.serverHidden) on.add(row.name);
        } else {
          on.delete(row.name);
          if (!row.globalHidden && !row.serverHidden) off.add(row.name);
        }
      }
      return {
        [`off${field}`]: [...off].sort(),
        [`on${field}`]: [...on].sort(),
      };
    }

    /** 单个开关 = 只含一行的那一组。 */
    function rowNext(policy, field, row) {
      return groupNext(policy, field, [row], !row.enabled);
    }

    /** 哪些分组被收起来了（模块级：面板关掉再打开还记得）。 */
    const foldedGroups = new Set();

    /** 分组头：折叠三角 + 标题 + 已开/总数 + 可选说明 + 组开关。 */
    function SessionGroupHead({ groupKey, label, rows, hint, busy, onToggleGroup }) {
      const enabled = rows.filter((row) => row.enabled).length;
      const allOff = groupAllOff(rows);
      const folded = foldedGroups.has(groupKey);
      const hasHint = hint !== undefined && hint !== '';
      return h('div', { className: 'sa-block-head' },
        h('button', {
          type: 'button',
          className: 'sa-fold',
          'aria-expanded': folded ? 'false' : 'true',
          title: folded ? '展开' : '收起',
          onClick: () => {
            if (folded) foldedGroups.delete(groupKey);
            else foldedGroups.add(groupKey);
            sessionEmit();
          },
        }, folded ? '▸' : '▾'),
        h('span', { className: 'sa-block-title' }, label),
        h('span', { className: 'sa-count' }, `${enabled}/${rows.length}`),
        hasHint ? h('span', { className: 'sa-hint', style: { marginLeft: 'auto' } }, hint) : null,
        h('span', { style: hasHint ? undefined : { marginLeft: 'auto' } }, h(SessionSwitch, {
          enabled: !allOff,
          disabled: busy,
          label: `整组：${label}`,
          onToggle: () => onToggleGroup(!allOff),
        })));
    }

    /** 会话面板里一台服务器的状态点颜色，口径跟主入口 MCP 页一致。 */
    function mcpTone(server) {
      if (server.disabled) return 'disabled';
      if (server.globalHidden) return 'hidden';
      if (server.status === 'connected') return 'connected';
      if (server.status === 'offline') return 'offline';
      return '';
    }

    /** 地址或启动命令，给行下面那行小字用。 */
    function mcpAddress(server) {
      if (typeof server.url === 'string' && server.url !== '') return server.url;
      if (typeof server.command === 'string' && server.command !== '') {
        return [server.command, ...(Array.isArray(server.args) ? server.args : [])].join(' ');
      }
      return '';
    }

    function SessionMcpList({ data, busy, query }) {
      const servers = ((data.catalog ?? {}).mcp ?? [])
        .map((server) => ({ ...server, name: server.server }))
        .filter((server) => matchesQuery(
          query,
          server.server,
          server.title,
          server.transport,
          mcpAddress(server),
        ));
      if (servers.length === 0) return h('div', { className: 'sa-empty' }, '没有配置 MCP 服务器。');
      return h('div', { className: 'sa-block' },
        h(SessionGroupHead, {
          groupKey: 'mcp:servers',
          label: 'MCP 服务器',
          rows: servers,
          hint: '关掉 = 这个会话看不到它的工具',
          busy,
          onToggleGroup: (enable) => sessionSave(groupNext(data.policy, 'Mcp', servers, enable)),
        }),
        foldedGroups.has('mcp:servers')
          ? null
          : h('div', { className: 'sa-rows' }, servers.map((server) => {
            const tags = [];
            if (server.forced) tags.push('仅本会话');
            if (server.disabled) tags.push('已停用');
            else if (server.globalHidden) tags.push('全局已关');
            else if (server.status === 'connected') tags.push('已连接');
            else if (server.status === 'offline') tags.push('未连接');
            if (server.transport !== undefined && server.transport !== '') tags.push(server.transport);
            const address = mcpAddress(server);
            return h(SessionRow, {
              key: server.server,
              name: server.server,
              note: `${server.count} 个工具`,
              description: address,
              tone: mcpTone(server),
              tags,
              enabled: server.enabled,
              busy: busy || server.disabled === true,
              onToggle: () => sessionSave(rowNext(data.policy, 'Mcp', server)),
            });
          })));
    }

    function SessionSkillList({ data, busy, query }) {
      const items = ((data.catalog ?? {}).skills ?? [])
        .filter((item) => matchesQuery(query, item.name, item.label, item.description));
      if (items.length === 0) return h('div', { className: 'sa-empty' }, '没有可控制的技能。');
      // 和全局技能页同一套分组：按名字前缀分来源，每组一个总开关。
      return bucketByOwner(items).map(([id, rows]) => {
        const groupKey = `skills:${id}`;
        return h('div', { key: id, className: 'sa-block' },
          h(SessionGroupHead, {
            groupKey,
            label: ownerLabel(id),
            rows,
            busy,
            onToggleGroup: (enable) => sessionSave(groupNext(data.policy, 'Skills', rows, enable)),
          }),
          foldedGroups.has(groupKey)
            ? null
            : h('div', { className: 'sa-rows' }, rows.map((row) => h(SessionRow, {
              key: row.name,
              name: row.name,
              description: row.label || row.description || '',
              tags: row.forced ? ['仅本会话'] : (row.globalHidden ? ['全局已关'] : []),
              enabled: row.enabled,
              busy,
              onToggle: () => sessionSave(rowNext(data.policy, 'Skills', row)),
            }))));
      });
    }

    function SessionToolList({ data, busy, query }) {
      const [mode, setMode] = React.useState('session');
      const [sort, setSort] = React.useState('name');
      const usesOf = (tool) => {
        const usage = tool.usage ?? {};
        const value = mode === 'session' ? usage.session : mode === 'workspace' ? usage.workspace : usage.all;
        return typeof value === 'number' ? value : 0;
      };
      const tools = ((data.catalog ?? {}).tools ?? [])
        .filter((tool) => matchesQuery(query, tool.name, tool.label, tool.description, tool.server))
        .sort((left, right) => (sort === 'uses' ? usesOf(right) - usesOf(left) : 0) || left.name.localeCompare(right.name));
      const controls = h('div', { key: 'controls', className: 'sa-toolbar' },
        h('div', { className: 'sa-seg', role: 'tablist', 'aria-label': '统计口径' },
          [['session', '本会话'], ['workspace', '本工作区'], ['all', '全部']].map(([id, label]) => h('button', {
            key: id,
            type: 'button',
            role: 'tab',
            className: 'sa-seg-btn',
            'data-on': mode === id ? 'true' : 'false',
            'aria-selected': mode === id ? 'true' : 'false',
            onClick: () => setMode(id),
          }, label))),
        h('div', { className: 'sa-seg', role: 'tablist', 'aria-label': '排序' },
          [['name', '按名称'], ['uses', '按次数']].map(([id, label]) => h('button', {
            key: id,
            type: 'button',
            role: 'tab',
            className: 'sa-seg-btn',
            'data-on': sort === id ? 'true' : 'false',
            'aria-selected': sort === id ? 'true' : 'false',
            onClick: () => setSort(id),
          }, label))));
      if (tools.length === 0) return [controls, h('div', { key: 'empty', className: 'sa-empty' }, '没有可控制的工具。')];
      const categories = data.catalog?.categories;
      const groups = Array.isArray(categories?.groups)
        ? categories.groups
        : TOOL_CATEGORIES.map((category) => ({ id: category.id, name: category.label }));
      const groupOf = (tool) => tool.group ?? toolCategoryOf(tool);
      const byGroup = new Map();
      for (const tool of tools) {
        const key = groupOf(tool);
        const list = byGroup.get(key) ?? [];
        list.push(tool);
        byGroup.set(key, list);
      }
      const tops = groups.filter((group) => group.parent === undefined);
      const childrenOf = (id) => groups.filter((group) => group.parent === id);
      const rowOf = (tool) => h(SessionRow, {
        key: tool.name,
        name: tool.name,
        description: tool.label || tool.description || '',
        detail: tool.detail ?? tool.description ?? '',
        uses: usesOf(tool),
        tags: tool.forced
          ? ['仅本会话']
          : tool.globalHidden ? ['全局已关'] : (tool.serverHidden ? ['服务器已关'] : []),
        enabled: tool.enabled,
        busy,
        onToggle: () => sessionSave(rowNext(data.policy, 'Tools', tool)),
      });
      const blockOf = (group, rows, depth) => {
        if (rows.length === 0) return null;
        const groupKey = `tools:${group.id}`;
        return h('div', { key: groupKey, className: 'sa-block' + (depth > 0 ? ' sa-subblock' : '') },
          h(SessionGroupHead, {
            groupKey,
            label: group.name,
            rows,
            busy,
            onToggleGroup: (enable) => sessionSave(groupNext(data.policy, 'Tools', rows, enable)),
          }),
          foldedGroups.has(groupKey)
            ? null
            : h('div', { className: 'sa-rows' }, rows.map(rowOf)));
      };
      const loose = byGroup.get('unclassified') ?? [];
      return [controls, ...tops.map((group) => {
        const own = byGroup.get(group.id) ?? [];
        const childBlocks = childrenOf(group.id)
          .map((child) => blockOf(child, byGroup.get(child.id) ?? [], 1))
          .filter((block) => block !== null);
        if (own.length === 0 && childBlocks.length === 0) return null;
        const groupKey = `tools:${group.id}`;
        return h('div', { key: group.id, className: 'sa-block' },
          h(SessionGroupHead, {
            groupKey,
            label: group.name,
            rows: own,
            busy,
            onToggleGroup: (enable) => sessionSave(groupNext(data.policy, 'Tools', own, enable)),
          }),
          foldedGroups.has(groupKey)
            ? null
            : h('div', null,
              own.length > 0 ? h('div', { className: 'sa-rows' }, own.map(rowOf)) : null,
              childBlocks.length > 0 ? childBlocks : null));
      }), loose.length > 0 ? blockOf({ id: 'unclassified', name: '未分类' }, loose, 0) : null];
    }

    function SessionPanel() {
      const snapshot = useSessionStore();
      const [tab, setTab] = React.useState('mcp');
      const [query, setQuery] = React.useState('');
      const [searching, setSearching] = React.useState(false);
      const data = snapshot.data;

      React.useEffect(() => {
        if (!snapshot.open) return undefined;
        const onKey = (event) => {
          if (event.key !== 'Escape') return;
          timingBeacon('panel-close-escape');
          sessionPatch({ open: false });
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [snapshot.open]);

      // 面板开着时静默刷新：技能/工具/MCP 变了，这里也跟得上。
      React.useEffect(() => {
        if (!snapshot.open) return undefined;
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          if (sessionStore.session === '') return;
          void sessionLoad(sessionStore.session, true);
        }, 5000);
        return () => clearInterval(timer);
      }, [snapshot.open]);

      if (!snapshot.open) return null;

      const policy = (data && data.policy) ?? { offTools: [], offMcp: [], offSkills: [] };

      return h('div', {
        className: 'sa-backdrop',
        role: 'presentation',
        // 用 click 而不是 mousedown：这样从面板里按下去、在外面松开也不会误关。
        onClick: (event) => {
          if (event.target !== event.currentTarget) return;
          timingBeacon('panel-close-backdrop');
          sessionPatch({ open: false });
        },
      }, h('div', {
        className: 'sa-card',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '三头六臂',
      },
      h('div', { className: 'sa-head' },
        h('div', null,
          h('h3', null,
            h('span', { className: 'six-brandMark' }, h(PanelIcon, { size: 15 })),
            '三头六臂'),
          h('p', { className: 'sa-intro' }, '只作用于当前会话。关掉的工具、MCP、技能不再进这个会话的上下文，但仍可按名字调用。')),
        h('button', {
          type: 'button',
          className: 'sa-iconBtn',
          'data-on': searching ? 'true' : 'false',
          'aria-label': '搜索',
          title: searching ? '关闭搜索' : '搜索',
          onClick: () => {
            const next = !searching;
            setSearching(next);
            if (!next) setQuery('');
          },
        }, h(UiIconSearch)),
        h('button', {
          type: 'button',
          className: 'sa-iconBtn',
          'aria-label': '关闭',
          title: '关闭',
          onClick: () => sessionPatch({ open: false }),
        }, '✕')),
      searching
        ? h('div', { className: 'sa-searchRow' },
          h('input', {
            className: 'sa-searchInput',
            type: 'search',
            autoFocus: true,
            placeholder: '搜索名称或描述…',
            value: query,
            onChange: (event) => setQuery(event.target.value),
          }))
        : null,
      h('div', { className: 'sa-tabs', role: 'tablist' }, SESSION_TABS.map((entry) => h('button', {
        key: entry.id,
        type: 'button',
        role: 'tab',
        className: 'sa-tab',
        'data-on': tab === entry.id ? 'true' : 'false',
        'aria-selected': tab === entry.id ? 'true' : 'false',
        onClick: () => setTab(entry.id),
      }, entry.label))),
      h('div', { className: 'sa-body' },
        data === null
          ? h('div', { className: 'sa-empty' }, snapshot.busy ? '正在读取…' : (snapshot.note || '没有可控制的对象'))
          : data.catalog === undefined
            ? h('div', { className: 'sa-empty' }, '正在读取目录…')
            : tab === 'mcp'
              ? h(SessionMcpList, { data, busy: snapshot.busy, query })
              : tab === 'skills'
                ? h(SessionSkillList, { data, busy: snapshot.busy, query })
                : h(SessionToolList, { data, busy: snapshot.busy, query })),
      h('div', { className: 'sa-foot' },
        h('span', {
          className: 'sa-status',
          'data-error': snapshot.noteError ? 'true' : 'false',
        }, snapshot.note !== ''
          ? snapshot.note
          : (data !== null && data.live === false
            ? '会话不在线，改动会在下次打开时生效'
            : '改动立即生效')))));
    }

    /** 输入框工具行里的按钮。 */
    function SessionChip(props) {
      const snapshot = useSessionStore();
      // 槽位可能不传 sessionId，退一层从 session 对象上取。
      const sessionId = typeof props.sessionId === 'string'
        ? props.sessionId
        : (props.session !== null && props.session !== undefined && typeof props.session.id === 'string' ? props.session.id : '');
      const seen = React.useRef('');

      React.useEffect(() => {
        if (sessionId === '' || seen.current === sessionId) return;
        seen.current = sessionId;
        // 只是切到这条会话：先拿策略和窗口，不拉整份目录（那是打开面板才需要的）。
        void sessionLoad(sessionId, true, false);
      }, [sessionId]);

      const mine = snapshot.session === sessionId ? snapshot.data : null;
      const armed = mine !== null && (
        mine.policy.offTools.length > 0
        || mine.policy.offMcp.length > 0
        || mine.policy.offSkills.length > 0);
      const open = snapshot.open && snapshot.session === sessionId;

      const onClick = React.useCallback(() => {
        const opening = !(sessionStore.open && sessionStore.session === sessionId);
        timingBeacon(opening ? 'panel-open' : 'panel-close-chip');
        sessionPatch({ open: opening, session: sessionId });
        if (opening) void sessionLoad(sessionId, false);
      }, [sessionId]);

      return h(React.Fragment, null,
        h('button', {
          type: 'button',
          className: 'sa-chip',
          'data-armed': armed ? 'true' : 'false',
          'data-open': open ? 'true' : 'false',
          title: '三头六臂（只改当前会话）',
          'aria-label': '三头六臂（只改当前会话）',
          onClick,
        },
        h('span', { 'aria-hidden': 'true', style: { display: 'inline-flex' } }, h(PanelIcon, { size: 16 }))),
        open
          ? (sessionPortal !== null
            ? sessionPortal(h(SessionPanel, { ...props, sessionId }), document.body)
            : h(SessionPanel, { ...props, sessionId }))
          : null);
    }

/* ─────────────────────────── 外壳 ─────────────────────────── */

    /** 三个页签的顺序与标签键。 */
    const TABS = [
      { id: 'mcp', key: 'tabMcp' },
      { id: 'skills', key: 'tabSkills' },
      { id: 'tools', key: 'tabTools' },
    ];

    /** 上次停在哪个页签（记住，下次进来还是它）。 */
    function readTab() {
      try {
        const saved = window.localStorage.getItem(TAB_KEY);
        if (saved === 'mcp' || saved === 'skills' || saved === 'tools') return saved;
      } catch {
        /* 忽略：没有 localStorage 就默认第一个 */
      }
      return 'mcp';
    }

    /** 由 apply() 填好；组件只读这里，避免把 ctx 传进渲染树。 */
    let runtime = {
      t: (key) => key,
      tTools: (key) => key,
      subscribe: () => () => {},
    };

    function ConsolePage() {
      const [tab, setTab] = React.useState(readTab);
      const [, forceRender] = React.useState(0);
      const t = runtime.t;

      // 语言切换后重画：t() 读当前语言，组件需要一次重渲染。
      React.useEffect(() => runtime.subscribe(() => forceRender((value) => value + 1)), []);

      const pick = (id) => {
        setTab(id);
        try {
          window.localStorage.setItem(TAB_KEY, id);
        } catch {
          /* 忽略 */
        }
      };

      const pane =
        tab === 'skills'
          ? h(SkillsPane.Page)
          : tab === 'tools'
            ? h(ToolsPane.Page, { t: runtime.tTools })
            : h(McpPane, { t });

      return h(
        'div',
        { className: 'six-page' },
        h(
          'div',
          { className: 'six-head' },
          h(
            'div',
            { className: 'six-brand' },
            h('span', { className: 'six-brandMark' }, h(PanelIcon, { size: 22 })),
            t('title'),
          ),
          h(
            'div',
            { className: 'six-tabs', role: 'tablist' },
            h('span', {
              className: 'six-tabInd',
              'aria-hidden': 'true',
              style: {
                width: `calc((100% - 8px) / ${TABS.length})`,
                transform: `translateX(${Math.max(0, TABS.findIndex((item) => item.id === tab)) * 100}%)`,
              },
            }),
            TABS.map((entry) =>
              h(
                'button',
                {
                  key: entry.id,
                  type: 'button',
                  role: 'tab',
                  className: 'six-tab',
                  'data-on': tab === entry.id ? 'true' : 'false',
                  'aria-selected': tab === entry.id ? 'true' : 'false',
                  onClick: () => pick(entry.id),
                },
                t(entry.key),
              ),
            ),
          ),
        ),
        h('div', { className: 'six-body' }, pane),
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // 界面只讲中文：不跟随宿主语言，英文词典保留但不再使用。
        const t = (key, params) => fill(zh[key] ?? key, params);
        const tTools = (key, params) => fill(ToolsPane.zh[key] ?? key, params);
        runtime = { t, tTools, subscribe: () => () => {} };

        ctx.effect(() => {
          const tag = document.createElement('style');
          tag.dataset.sixArms = '';
          tag.textContent = CSS + UI_CSS;
          document.head.appendChild(tag);
          return () => {
            tag.remove();
          };
        }, '三头六臂: 外壳样式');

        ctx.effect(() => SkillsPane.installStyles(), '三头六臂: 技能页样式');

        ctx.effect(() => {
          const tag = document.createElement('style');
          tag.dataset.sixArmsSession = '';
          tag.textContent = SESSION_CSS;
          document.head.appendChild(tag);
          return () => {
            tag.remove();
          };
        }, '三头六臂: 会话面板样式');

        // 输入框工具行里的会话入口（紧挨模型选择）。
        ctx.slots.inject('conversation.input.right', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.right',
              id: 'three-head-six-arms-session',
              order: 90,
            },
            SessionChip,
          ),
        );

        timingBeacon('client-applied');

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 45,
              label: () => t('nav'),
            },
            PanelIcon,
          ),
        );

        ctx.slots.inject('main', () =>
          ctx.slots.register(
            {
              name: 'main',
              key: PANEL_ID,
            },
            ConsolePage,
          ),
        );
      },
    };
  },
});
