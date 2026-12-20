/**
 * Workbench — 浏览器半。
 *
 * 一个整页总览面板（侧边栏 id `workbench`）：
 *   - 顶部：标题、运行统计、其它面板的入口（侧边栏里的同一批入口）；
 *   - 筛选：默认「正在运行」，其余是各个工作区；
 *   - 列表：运行中 / 等待你回复 / 某个工作区下的全部会话。
 * 会话不再需要手动添加：工作区一栏就是它下面的所有会话。
 *
 * 数据来源：
 *   - 框架根作用域标准钩子 `useSessions` / `useSessionStatus` / `useWorkspaces`；
 *   - Host 半的只读接口 `/workbench/activity`（本回合第几步、在跑哪个工具、回合开始时间），
 *     只在面板打开且有运行中会话时轮询。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-workbench',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useMemo, useRef, useState } = React;

    const PANEL_ID = 'workbench';
    const NS = 'workbench';
    const ACTIVITY_ROUTE = '/workbench/activity';
    const POLL_MS = 1200;
    const EMPTY_IDS = [];
    const EMPTY_ROWS = {};

    const ZH = {
      noDispatcher: '派发接口没起来，盘心暂时派不出去',
      crashed: '盘裂了',
      panel: '八卦盘',
      shortcutShow: '回到八卦盘',
      running: '正在运行',
      waiting: '等待你回复',
      workspace: '工作区',
      wsHint: '左键在这里新开一条会话，右键是它的菜单',
      actRunning: '执行中',
      actWaiting: '等待你回复',
      actIdle: '空闲',
      stepShort: '{n} 步',
      statusConversation: '会话',
      timeNow: '刚刚',
      timeMinute: '{n} 分钟前',
      timeHour: '{n} 小时前',
      timeDay: '{n} 天前',
      errorData: '当前页面没有提供会话数据，工作台无法渲染。',
      back: '返回八卦盘',
      diskError: '盘组件没有加载成功，刷新一次试试。',
      idleLabel: '待命',
      seatCount: '{n} 个会话',
      dispatchTitle: '派发',
      dispatchPlaceholder: '说一件事，派给对应的会话…',
      dispatchKeyHint: '回车派发，Shift+回车换行；图片可直接粘贴或拖入',
      confirmTitle: '派给谁',
      confirmSend: '确认派出',
      presetPill: '模式',
      presetAuto: '跟随默认',
      presetHint: '只对本次新建的会话生效；派给已有会话时忽略',
      permissionPill: '权限',
      permissionAuto: '跟随默认',
      permissionHint: '只对本次新建的会话生效；派给已有会话时忽略',
      imgPick: '图片',
      imgDrop: '松手就贴上',
      imgType: '这个格式看不了，只收 PNG / JPG / WebP / GIF。',
      imgBig: '这张太大了，换小一点的。',
      imgMany: '最多贴 8 张。',
      imgTotal: '图总共太大了，删掉一两张再发。',
      imgRemove: '移掉这张',
      imgOpen: '看原图',
      imgPreview: '原图',
      imgClosePreview: '关闭原图',
      modelPill: '模型',
      modelAuto: '跟随默认',
      modelHint: '只对本次新建的会话生效；派给已有会话时忽略',
      effortPill: '思考',
      effortAuto: '跟随默认',
      effortHint: '只对本次新建的会话生效；不选就用模型自己的默认',
      menuEmpty: '这一项拿不到候选',
      send: '发送',
      sending: '正在发送…',
      cancel: '取消',
      close: '收起',
      /* 太极两半与两枚鱼眼 */
      actDispatch: '派发',
      actRefine: '精炼',
      actRules: '派发规矩',
      actLog: '派发记录',
      refineTitle: '精炼',
      refinePlaceholder: '写一条规矩，精炼后进「派发规矩」…',
      refineHint: '回车精炼 · Shift+回车换行',
      refineGo: '精炼',
      refining: '精炼中…',
      refineOk: '已精炼进「派发规矩」',
      refineFail: '精炼失败',
      rulesTitle: '派发规矩',
      rulesEmpty: '还没有派发规矩 —— 点太极黑半边写一条',
      rulesEdit: '编辑',
      rulesSave: '保存',
      rulesSaving: '保存中…',
      rulesCancel: '取消',
      rulesSaved: '已保存，下次派发就用它（不用再精炼）',
      rulesHint: '派发时按这一份走 · 改完直接生效',
      logTitle: '派发记录',
      logEmpty: '还没有派发记录',
    };

    const EN = {
      noDispatcher: 'The dispatch route is not up, so the centre cannot dispatch right now',
      crashed: 'The disk broke',
      panel: 'Bagua Disk',
      shortcutShow: 'Back to the Bagua disk',
      running: 'Running',
      waiting: 'Waiting for you',
      workspace: 'Workspace',
      wsHint: 'Left click starts a session here; right click opens its menu',
      actRunning: 'Working',
      actWaiting: 'Waiting for you',
      actIdle: 'Idle',
      stepShort: '{n} steps',
      statusConversation: 'Conversation',
      timeNow: 'just now',
      timeMinute: '{n} min ago',
      timeHour: '{n} h ago',
      timeDay: '{n} d ago',
      errorData: 'This page does not expose session data, so the workbench cannot render.',
      back: 'Back to the disk',
      diskError: 'The disk did not load. Try reloading.',
      idleLabel: 'Standby',
      seatCount: '{n} sessions',
      dispatchTitle: 'Dispatch',
      dispatchPlaceholder: 'Say one thing and it routes it…',
      dispatchKeyHint: 'Enter to dispatch, Shift+Enter for a new line; paste or drop images',
      confirmTitle: 'Where should it go',
      confirmSend: 'Send it',
      presetPill: 'Preset',
      presetAuto: 'Follow default',
      presetHint: 'New sessions only; ignored when sending to an existing session',
      permissionPill: 'Access',
      permissionAuto: 'Follow default',
      permissionHint: 'New sessions only; ignored when sending to an existing session',
      imgPick: 'Image',
      imgDrop: 'Drop to attach',
      imgType: 'That format is not readable — PNG / JPG / WebP / GIF only.',
      imgBig: 'That image is too large.',
      imgMany: 'Up to 8 images.',
      imgTotal: 'Images are too large in total; remove one or two.',
      imgRemove: 'Remove this image',
      imgOpen: 'View original',
      imgPreview: 'Original',
      imgClosePreview: 'Close preview',
      modelPill: 'Model',
      modelAuto: 'Follow default',
      modelHint: 'New sessions only; ignored when sending to an existing session',
      effortPill: 'Thinking',
      effortAuto: 'Follow default',
      effortHint: 'New sessions only; the model default applies when unset',
      menuEmpty: 'No choices available',
      send: 'Dispatch',
      sending: 'Dispatching…',
      cancel: 'Cancel',
      close: 'Close',
      actDispatch: 'Dispatch',
      actRefine: 'Tighten',
      actRules: 'Route sheet',
      actLog: 'History',
      refineTitle: 'Tighten',
      refinePlaceholder: 'One rule, tightened into the route sheet…',
      refineHint: 'Enter to tighten · Shift+Enter for a new line',
      refineGo: 'Tighten',
      refining: 'Tightening…',
      refineOk: 'Tightened into the route sheet',
      refineFail: 'Tightening failed',
      rulesTitle: 'Route sheet',
      rulesEmpty: 'No route sheet yet — click the dark half of the taiji',
      rulesEdit: 'Edit',
      rulesSave: 'Save',
      rulesSaving: 'Saving…',
      rulesCancel: 'Cancel',
      rulesSaved: 'Saved — the next dispatch uses it (no re-tightening)',
      rulesHint: 'This is what dispatch follows · edits apply at once',
      logTitle: 'History',
      logEmpty: 'No dispatch yet',
    };

    // ------------------------------------------------------------------ helpers

    function interpolate(text, values) {
      return String(text).replace(/\{(\w+)\}/g, (match, key) =>
        Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match,
      );
    }

    function basename(path) {
      if (typeof path !== 'string' || path === '') return '';
      const parts = path.split(/[\\/]+/).filter(Boolean);
      return parts.length > 0 ? parts[parts.length - 1] : path;
    }

    function displayTitle(row) {
      if (!row) return '';
      if (typeof row.displayTitle === 'string' && row.displayTitle !== '') return row.displayTitle;
      if (typeof row.title === 'string' && row.title !== '') return row.title;
      return String(row.id || '').slice(0, 8);
    }

    function pad2(n) {
      return n < 10 ? '0' + n : String(n);
    }

    function formatAgo(ms, t) {
      const seconds = Math.floor(Math.max(0, ms) / 1000);
      if (seconds < 45) return t('timeNow');
      const minutes = Math.floor(seconds / 60);
      if (minutes < 60) return interpolate(t('timeMinute'), { n: minutes });
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return interpolate(t('timeHour'), { n: hours });
      return interpolate(t('timeDay'), { n: Math.floor(hours / 24) });
    }

    function statusOf(statuses, id) {
      if (!statuses || typeof statuses.get !== 'function') return undefined;
      return statuses.get(id);
    }

    /* 子代理在跑，父会话也算运行中 —— 与侧边栏同口径：
       数父会话 subagentCatalog 里仍在跑的直系子代理；子代理自己的状态优先，
       还没进状态表时退回会话行上的 running。 */
    function runningSubagentCount(id, projections, byId, statuses) {
      const snap = projections && typeof projections === 'object' ? projections[id] : undefined;
      const catalog = snap && snap.values && Array.isArray(snap.values.subagentCatalog)
        ? snap.values.subagentCatalog
        : null;
      if (!catalog) return 0;
      let count = 0;
      for (const child of catalog) {
        const childId = child && child.id;
        if (childId === undefined || childId === null) continue;
        const childStatus = statusOf(statuses, childId);
        const running = childStatus && childStatus.running !== undefined
          ? childStatus.running
          : (byId && byId[childId] ? byId[childId].running : undefined);
        if (running === true) count += 1;
      }
      return count;
    }

    function isLive(row, statuses, projections, byId) {
      if (!row) return false;
      if (row.running) return true;
      const status = statusOf(statuses, row.id);
      if (status && status.running) return true;
      return runningSubagentCount(row.id, projections, byId, statuses) > 0;
    }

    function isWaiting(row, statuses) {
      const status = statusOf(statuses, row.id);
      return Boolean(status && status.pendingInteraction);
    }

    // ------------------------------------------------------------------ artwork

    /** 太极 mark, used for the sidebar seat, the status bar and the launcher. */
    /** 八卦图标：外圈一圈（盘），八向各三爻 —— 是「八卦」，不是单独一卦。 */
    function Glyph({ size = 16 }) {
      const marks = [];
      for (let i = 0; i < 8; i += 1) {
        const a = ((-90 + i * 45) * Math.PI) / 180;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        for (let k = 0; k < 3; k += 1) {
          const r = 4.35 + k * 1.12;
          const cx = 8 + cos * r;
          const cy = 8 + sin * r;
          marks.push(h('line', {
            key: i + '-' + k,
            x1: cx + sin * 1.15,
            y1: cy - cos * 1.15,
            x2: cx - sin * 1.15,
            y2: cy + cos * 1.15,
            stroke: 'currentColor',
            strokeWidth: 1.05,
            strokeLinecap: 'round',
          }));
        }
      }
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 16 16',
          fill: 'none',
          'aria-hidden': true,
          focusable: false,
          style: { display: 'block' },
        },
        h('circle', { cx: 8, cy: 8, r: 7.15, stroke: 'currentColor', strokeWidth: 1.05, opacity: 0.55 }),
        marks,
        h('circle', { cx: 8, cy: 8, r: 1.5, fill: 'currentColor', opacity: 0.9 }),
      );
    }
    function SidebarIcon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 16;
      return h(Glyph, { size });
    }


    /* ── 时辰：钟点换成盘上的说法 ──
       一日十二辰，子时自二十三时起；一辰分初、正两半。
       写「午初」而不是「11:06」，因为盘上本来没有分钟这件事。 */
    const SHICHEN = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
    function shichen(date) {
      const minutes = date.getHours() * 60 + date.getMinutes();
      const shifted = (minutes + 60) % 1440;          /* 23:00 起算，子时在最前 */
      const index = Math.floor(shifted / 120) % 12;
      return SHICHEN[index] + (shifted % 120 < 60 ? '初' : '正');
    }

    /* ── 干支纪年与节气：只作盘面上的年号，不参与任何判断 ── */
    const STEMS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
    const BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
    function ganzhiYear(year) {
      const n = ((year - 4) % 60 + 60) % 60;
      return STEMS[n % 10] + BRANCHES[n % 12];
    }
    const SOLAR_TERMS = [
      [1, 6, '小寒'], [1, 20, '大寒'], [2, 4, '立春'], [2, 19, '雨水'],
      [3, 6, '惊蛰'], [3, 21, '春分'], [4, 5, '清明'], [4, 20, '谷雨'],
      [5, 6, '立夏'], [5, 21, '小满'], [6, 6, '芒种'], [6, 21, '夏至'],
      [7, 7, '小暑'], [7, 23, '大暑'], [8, 8, '立秋'], [8, 23, '处暑'],
      [9, 8, '白露'], [9, 23, '秋分'], [10, 8, '寒露'], [10, 23, '霜降'],
      [11, 7, '立冬'], [11, 22, '小雪'], [12, 7, '大雪'], [12, 22, '冬至'],
    ];
    function solarTerm(date) {
      const md = (date.getMonth() + 1) * 100 + date.getDate();
      let name = '冬至';                               /* 元旦到小寒之间仍属冬至 */
      for (const [month, day, label] of SOLAR_TERMS) {
        if (month * 100 + day <= md) name = label; else break;
      }
      return name;
    }

    function BarClock() {
      const now = useNow(30000);
      const full = pad2(now.getHours()) + ':' + pad2(now.getMinutes());
      return h('span', { className: 'dsh-wb-bar-clock', title: full }, shichen(now));
    }

    /** 每 ms 走一格的「现在」，只给状态栏用。 */
    function useNow(ms) {
      const [now, setNow] = useState(() => new Date());
      useEffect(() => {
        const timer = window.setInterval(() => setNow(new Date()), ms);
        return () => window.clearInterval(timer);
      }, [ms]);
      return now;
    }

    /**
     * Frame-wide status bar. The sidebar collapses, and those pages have no header
     * seat of their own, so the bottom row is the one structural place that is
     * always on screen and can never overlap a page: it is a real layout row, not
     * an overlay. Three zones: where you are, the way back to the workbench, and
     * the live session counters.
     */
    function FrameStatusBar(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key;
      const open = typeof props.open === 'function' ? props.open : () => {};
      const usePanelInfo = props.usePanelInfo;
      const useSessions = props.useSessions;
      const useSessionStatus = props.useSessionStatus;
      const activePanelId = typeof usePanelInfo === 'function'
        ? usePanelInfo((info) => (info ? info.activePanelId : undefined))
        : undefined;
      const ids = typeof useSessions === 'function' ? useSessions((state) => state.ids) : EMPTY_IDS;
      const byId = typeof useSessions === 'function' ? useSessions((state) => state.byId) : EMPTY_ROWS;
      const projections = typeof useSessions === 'function' ? useSessions((state) => state.projectionsBySession) : undefined;
      const statuses = typeof useSessionStatus === 'function' ? useSessionStatus((snapshot) => snapshot) : undefined;

      /* 归档的会话仍留在会话列表里（归档只往 archivedSessionIds 记一笔，
         不动列表），所以这里必须自己剔掉 —— 与侧栏「隐藏已归档」同口径。
         不剔的话侧栏只剩两条，状态栏却报三十，数字对不上。 */
      const useWorkspaces = props.useWorkspaces;
      const workspaceState = typeof useWorkspaces === 'function' ? useWorkspaces((snapshot) => snapshot) : null;
      const archivedIds = useMemo(() => {
        const raw = workspaceState && workspaceState.archivedSessionIds;
        return new Set((Array.isArray(raw) ? raw : []).map(String));
      }, [workspaceState]);

      const dispatcherId = useDispatcherId();
      let total = 0;
      let live = 0;
      let waiting = 0;
      for (const id of ids) {
        const row = byId[id];
        if (!row || row.origin === 'subagent') continue;
        /* 与盘同一口径：空白会话、调度台那条、已归档的都不算 */
        if (row.blank === true) continue;
        if (dispatcherId !== '' && row.id === dispatcherId) continue;
        if (archivedIds.has(String(row.id))) continue;
        total += 1;
        const status = statusOf(statuses, id);
        if (status && status.pendingInteraction) waiting += 1;
        else if (row.running || (status && status.running) || runningSubagentCount(row.id, projections, byId, statuses) > 0) live += 1;
      }

      const panels = typeof props.listPanels === 'function' ? props.listPanels() : [];
      const now = useNow(60000);
      const labelFor = (id) => {
        if (!id) return t('statusConversation');
        if (id === PANEL_ID) return t('panel');
        const found = panels.find((item) => item.id === id);
        return found && found.label ? found.label : id;
      };

      const onWorkbench = activePanelId === PANEL_ID;
      return h('div', { className: 'dsh-wb-bar' },
        /* 左区不再报「当前在哪一页」：那一页自己写着名字。
           这里放年号与节气，与盘上的历法同气。 */
        h('div', { className: 'dsh-wb-bar-zone is-start' },
          h('span', { className: 'dsh-wb-bar-term', title: labelFor(activePanelId) },
            ganzhiYear(now.getFullYear()) + ' · ' + solarTerm(now)),
        ),
        h('button', {
          type: 'button',
          className: 'dsh-wb-bar-home',
          'aria-current': onWorkbench ? 'page' : undefined,
          title: onWorkbench ? t('panel') : t('back'),
          'aria-label': onWorkbench ? t('panel') : t('back'),
          onClick: (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!onWorkbench) open();
          },
        },
          h(Glyph, { size: 14 }),
          h('span', { className: 'dsh-wb-bar-home-label' }, t('panel')),
        ),
        h('div', { className: 'dsh-wb-bar-zone is-end' },
          h('span', { className: 'dsh-wb-bar-stat' },
            h('i', { className: 'dsh-wb-bar-dot is-total', 'aria-hidden': true }),
            h('b', null, pad2(total)),
          ),
          h('span', { className: 'dsh-wb-bar-sep', 'aria-hidden': true }),
          h('span', { className: 'dsh-wb-bar-stat' },
            h('i', { className: 'dsh-wb-bar-dot is-live' }),
            h('b', null, pad2(live)),
          ),
          h('span', { className: 'dsh-wb-bar-sep', 'aria-hidden': true }),
          h('span', { className: 'dsh-wb-bar-stat' },
            h('i', { className: 'dsh-wb-bar-dot is-wait' }),
            h('b', null, pad2(waiting)),
          ),
          h('span', { className: 'dsh-wb-bar-sep', 'aria-hidden': true }),
          h(BarClock, null),
        ),
      );
    }

    // ---------------------------------------------------------- host activity

    function sameActivity(left, right) {
      const leftKeys = Object.keys(left);
      const rightKeys = Object.keys(right);
      if (leftKeys.length !== rightKeys.length) return false;
      for (const key of rightKeys) {
        const a = left[key];
        const b = right[key];
        if (!a || !b) return false;
        if (a.phase !== b.phase || a.step !== b.step || a.tools !== b.tools || a.tool !== b.tool || a.turnStart !== b.turnStart) {
          return false;
        }
      }
      return true;
    }

    /** Read the Host's read-only execution snapshot; polls only while it matters. */
    function useActivity(active) {
      const [state, setState] = useState({ map: {}, degraded: false });

      useEffect(() => {
        if (!active) return undefined;
        let cancelled = false;
        const markDegraded = () => {
          if (cancelled) return;
          setState((current) => (current.degraded ? current : { ...current, degraded: true }));
        };
        const load = async () => {
          try {
            const response = await window.fetch(ACTIVITY_ROUTE, {
              headers: { 'x-dsh-client': '1' },
              cache: 'no-store',
            });
            if (!response.ok) {
              markDegraded();
              return;
            }
            const data = await response.json();
            if (cancelled || !data || !Array.isArray(data.sessions)) return;
            const next = {};
            for (const item of data.sessions) {
              if (item && typeof item.id === 'string') next[item.id] = item;
            }
            setState((current) =>
              !current.degraded && sameActivity(current.map, next) ? current : { map: next, degraded: false },
            );
          } catch (error) {
            /* 接口不可用时标记降级：卡片退回纯状态显示，不展示可能过期的步骤 */
            markDegraded();
          }
        };
        void load();
        const timer = window.setInterval(() => {
          if (document.hidden) return;
          void load();
        }, POLL_MS);
        return () => {
          cancelled = true;
          window.clearInterval(timer);
        };
      }, [active]);

      return state;
    }

    // -------------------------------------------------------------- bagua disk

    const DISK_URL = '/workbench/disk.js';
    /** 盘脚本的版本号：每次改盘都改这里，浏览器就不会拿旧缓存。 */
    const DISK_REV = '2026-12-03a01';
    let diskApiPromise = null;

    /** Load the plain browser script once; it registers `window.DshDisk`. */
    function loadDisk() {
      const present = typeof window !== 'undefined' ? window.DshDisk : undefined;
      if (present && typeof present.mountDisk === 'function') return Promise.resolve(present);
      if (diskApiPromise !== null) return diskApiPromise;
      diskApiPromise = new Promise((resolve, reject) => {
        if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
          reject(new Error('no document'));
          return;
        }
        const script = document.createElement('script');
        script.src = DISK_URL + '?v=' + DISK_REV;
        script.async = true;
        script.onload = () => {
          /* 代码已经进 window 了，标签留着没用 —— 顺手摘掉 */
          try { if (script.parentNode) script.parentNode.removeChild(script); } catch (error) {}
          const api = typeof window !== 'undefined' ? window.DshDisk : undefined;
          if (api && typeof api.mountDisk === 'function') resolve(api);
          else reject(new Error('DshDisk missing after load'));
        };
        script.onerror = () => reject(new Error('disk.js failed to load'));
        document.head.appendChild(script);
      }).catch((error) => {
        /* 失败不许缓存成定局：下次挂载还能再拉一次 */
        diskApiPromise = null;
        throw error;
      });
      return diskApiPromise;
    }

    /** 调度台会话 id：全页只取一次，盘与状态栏共用。 */
    let dispatcherIdPromise = null;
    function fetchDispatcherId() {
      if (dispatcherIdPromise === null) {
        dispatcherIdPromise = fetch('/dispatcher/session', { headers: { accept: 'application/json' } })
          .then((response) => (response.ok ? response.json() : undefined))
          .then((body) => (body && body.ok === true && typeof body.sessionId === 'string' ? body.sessionId : ''))
          .catch(() => { dispatcherIdPromise = null; return ''; });
      }
      return dispatcherIdPromise;
    }

    function useDispatcherId() {
      const [id, setId] = useState('');
      useEffect(() => {
        let alive = true;
        fetchDispatcherId().then((value) => {
          if (alive && value !== '') setId(value);
        });
        return () => {
          alive = false;
        };
      }, []);
      return id;
    }

    /** 固定路径 → 四象（朱雀=小任务、青龙=插件、白虎=JJ，其余归玄武）。 */
    const QUAD_PATHS = [
      { q: 'zhu', re: /[\\/]小任务$/ },
      { q: 'qing', re: /[\\/]插件$/ },
      { q: 'su', re: /[\\/]JJ$/i },
    ];

    function quadOfWorkspace(workspace) {
      const path = String((workspace && workspace.path) || '').replace(/[\\/]+$/, '');
      for (const rule of QUAD_PATHS) {
        if (rule.re.test(path)) return rule.q;
      }
      return 'xuan';
    }

    /**
     * The disk owns its shadow DOM, geometry and animations; this wrapper only mounts it
     * once, feeds it new rows, and destroys it on unmount.
     */

    /**
     * The disk owns its shadow DOM, geometry and animations; this wrapper only mounts it
     * once, feeds it rows, and forwards the interaction callbacks it emits.
     */
    /* ── 自动切回的来处 ──
       只在「停手自动切回」那一下写；自己点八卦盘不写。
       形如 { kind: 'session', id } 或 { kind: 'panel', id }，盘负责把它画出来。 */
    /* 「开 DSH 设置」的实现在 apply 里（要拿 ctx），可盘挂在 apply 之外，
       故留一个持有点，挂载时由 apply 填进来。 */
    let openHostSettings = () => false;

    let ORIGIN = null;
    const originWatchers = new Set();
    function setOrigin(value) {
      ORIGIN = value;
      for (const fn of originWatchers) {
        try { fn(ORIGIN); } catch (error) { /* 单个订阅者出错不影响别人 */ }
      }
    }

    function DiskBoard(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key;
      const hostRef = useRef(null);
      const handleRef = useRef(null);
      const latest = useRef(props);
      const [failed, setFailed] = useState(false);
      latest.current = props;

      useEffect(() => {
        let alive = true;
        let mountCleanup = null;
        const host = hostRef.current;
        if (!host) return undefined;
        loadDisk().then((api) => {
          if (!alive || !hostRef.current) return;
          const opts = latest.current;
          try {
            handleRef.current = api.mountDisk(host, {
              sessions: opts.rows,
              searchRows: opts.searchRows,
              tools: opts.tools,
              labels: opts.labels,
              workspaces: opts.workspaces,
              onHover: (payload, point) => {
                if (typeof latest.current.onHover === 'function') latest.current.onHover(payload, point);
              },
              onLeave: () => {
                if (typeof latest.current.onLeave === 'function') latest.current.onLeave();
              },
              onPick: (payload, point) => {
                if (typeof latest.current.onPick === 'function') latest.current.onPick(payload, point);
              },
              onMenu: (payload, point) => {
                if (typeof latest.current.onMenu === 'function') latest.current.onMenu(payload, point);
              },
              /* 右旁注（制器 · 二十八宿）就是 DSH 设置的入口 */
              onOpenSettings: () => { openHostSettings(); },
            });
            if (typeof opts.onHandle === 'function') opts.onHandle(handleRef.current, opts);
            /* 盘刚挂上：把「来处」交给它，之后来处变了再同步 */
            const applyOrigin = (value) => {
              const live = handleRef.current;
              if (live && typeof live.markOrigin === 'function') {
                try { live.markOrigin(value); } catch (error) {}
              }
            };
            applyOrigin(ORIGIN);
            originWatchers.add(applyOrigin);
            mountCleanup = () => { originWatchers.delete(applyOrigin); };
          } catch (error) {
            console.error('workbench: could not mount the disk', error);
            setFailed(true);
          }
        }).catch((error) => {
          console.error('workbench: could not load the disk', error);
          if (alive) setFailed(true);
        });
        return () => {
          alive = false;
          if (typeof mountCleanup === 'function') { mountCleanup(); mountCleanup = null; }
          const handle = handleRef.current;
          handleRef.current = null;
          if (handle && typeof handle.destroy === 'function') {
            try {
              handle.destroy();
            } catch (error) {
              /* 卸载期忽略 */
            }
          }
        };
      }, []);

      useEffect(() => {
        const handle = handleRef.current;
        if (!handle || typeof handle.update !== 'function') return;
        const payload = { sessions: props.rows, searchRows: props.searchRows, tools: props.tools, labels: props.labels };
        const raf = typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
        const cancel = typeof cancelAnimationFrame === 'function'
          ? cancelAnimationFrame : clearTimeout;
        /* 盘是整张 SVG 重建的。状态轮询一秒好几次，每次都跟着重建，
           主线程就会一直被占着 —— 界面看着就是卡住。
           同一帧里无论来了几次更新，只画一次；窗口不在前台时干脆不画。 */
        const frame = raf(() => {
          const live = handleRef.current;
          if (!live || typeof live.update !== 'function') return;
          if (typeof document !== 'undefined' && document.hidden) return;
          try {
            live.update(payload);
          } catch (error) {
            console.error('workbench: could not update the disk', error);
          }
        });
        return () => cancel(frame);
      }, [props.rows, props.searchRows, props.tools, props.labels]);

      return h('div', { className: 'dsh-wb-disk' },
        h('div', { className: 'dsh-wb-disk-host', ref: hostRef }),
        failed ? h('p', { className: 'dsh-wb-disk-error', role: 'status' }, t('diskError')) : null,
      );
    }
    // -------------------------------------------------------------------- panel

    /**
     * 调度台对话框：只有一句话要写。
     * 发出去 = 投给那条唯一的调度会话，界面不跳走。
     */
    const IMAGE_LIMITS_FALLBACK = {
      types: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
      maxBytes: 10 * 1024 * 1024,
      maxCount: 8,
      maxTotal: 24 * 1024 * 1024,
    };
    let imageLimitsPromise = null;

    /** 上限以服务端为准：同一个 attachments 服务，内置输入框也是照它校验的。 */
    function useImageLimits() {
      const [limits, setLimits] = useState(IMAGE_LIMITS_FALLBACK);
      useEffect(() => {
        let alive = true;
        if (imageLimitsPromise === null) {
          imageLimitsPromise = fetch('/dispatcher/state', { headers: { accept: 'application/json' } })
            .then((response) => response.json())
            .then((body) => {
              const raw = (body && body.imageLimits) || {};
              const types = Array.isArray(body && body.imageTypes) && body.imageTypes.length
                ? body.imageTypes
                : IMAGE_LIMITS_FALLBACK.types;
              return {
                types,
                maxBytes: Number(raw.maxImageBytes) > 0 ? Number(raw.maxImageBytes) : IMAGE_LIMITS_FALLBACK.maxBytes,
                maxCount: Number(raw.maxImagesPerMessage) > 0 ? Number(raw.maxImagesPerMessage) : IMAGE_LIMITS_FALLBACK.maxCount,
                maxTotal: Number(raw.maxMessageImageBytes) > 0 ? Number(raw.maxMessageImageBytes) : IMAGE_LIMITS_FALLBACK.maxTotal,
              };
            })
            .catch(() => {
              imageLimitsPromise = null;
              return IMAGE_LIMITS_FALLBACK;
            });
        }
        imageLimitsPromise.then((value) => {
          if (alive) setLimits(value);
        });
        return () => {
          alive = false;
        };
      }, []);
      return limits;
    }

    /* 名字一律照官方界面写（宿主 locale 里的 presetStandardName / permission 标签），
       对不上的（模型型号、自己建的档位）原样留着。
       官方：标准模式 / PTC 模式 / 极简模式 / 创造模式；
             仅可查看 / 工作区内修改 / 完全权限 / 自动审查（带 EXP）。 */
    const TERMS_ZH = {
      standard: '标准模式', minimal: '极简模式', ptc: 'PTC 模式', cordis: '创造模式',
      dispatcher: '调度台', distiller: '要求精炼', default: '默认',
      auto: '自动审查', custom: '自定义', manual: '手动', ask: '每次询问',
      'read-only': '仅可查看', readonly: '仅可查看', plan: '只做计划',
      'workspace-write': '工作区内修改', workspacewrite: '工作区内修改',
      'danger-full-access': '完全权限', dangerfullaccess: '完全权限', fullaccess: '完全权限',
      bypass: '跳过确认', 'bypass-permissions': '跳过确认', bypasspermissions: '跳过确认',
      'full-access': '完全权限', accept: '自动接受', askeach: '每次询问',
      none: '不思考', low: '低', medium: '中', high: '高', max: '最高', xhigh: '很高',
      off: '关', on: '开',
    };
    function zhTerm(id, name) {
      const key = String(id || '').trim().toLowerCase();
      if (TERMS_ZH[key] !== undefined) return TERMS_ZH[key];
      const text = String(name || '').trim();
      if (text === '') return key;
      const lowered = text.toLowerCase();
      if (TERMS_ZH[lowered] !== undefined) return TERMS_ZH[lowered];
      const squeezed = lowered.replace(/[\s_-]+/g, '');
      if (TERMS_ZH[squeezed] !== undefined) return TERMS_ZH[squeezed];
      return text;
    }

    function DispatcherDialog(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key;
      /* 上一回派发失败时留下的原文与原因：框被叫回来时，字还在 */
      const restore = props.restore || null;
      const [text, setText] = useState(restore && typeof restore.text === 'string' ? restore.text : '');
      const [shots, setShots] = useState(restore && Array.isArray(restore.shots) ? restore.shots : []);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(restore && restore.error ? String(restore.error) : '');
      const [over, setOver] = useState(false);
      /* 两个只对「新建会话」生效的选择：预设（标准/创造…）与权限档位。
         派给已有会话时后端一律不读，所以这里不必管目标是不是旧的。 */
      const [options, setOptions] = useState({ presets: [], permissions: [], models: [], why: [] });
      /* 上一回选的三样（模式 / 权限 / 模型）存着：派发框是常用入口，
         每次重开都从「跟随默认」开始，等于每回都要再点一遍。 */
      const [savedPicks] = useState(() => {
        try { return JSON.parse(window.localStorage.getItem('dsh-wb-dispatch-picks-v1') || 'null'); }
        catch { return null; }
      });
      const keepPick = (key) => (savedPicks && typeof savedPicks[key] === 'string' ? savedPicks[key] : '');
      const [preset, setPreset] = useState(keepPick('preset'));
      const [permission, setPermission] = useState(keepPick('permission'));
      /* 模型用「在 options.models 里的下标」记：选项 value 是字符串，下标最不容易出歧义 */
      const [modelIndex, setModelIndex] = useState('');
      const [effort, setEffort] = useState(keepPick('effort'));
      const [zoom, setZoom] = useState('');
      /* 自绘下拉：kind 表示哪一枚开着，pos 是它贴在屏幕上的位置。
         原生 select 的弹出层归系统画，深浅色、圆角、高亮都改不动 —— 干脆自己画。 */
      const [menu, setMenu] = useState('');
      const [menuPos, setMenuPos] = useState(null);
      const areaRef = useRef(null);
      const fileRef = useRef(null);
      const menuRef = useRef('');
      menuRef.current = menu;
      const limits = useImageLimits();

      useEffect(() => {
        let alive = true;
        fetch('/dispatcher/options', { headers: { 'x-dsh-client': '1' }, cache: 'no-store' })
          .then((response) => (response.ok ? response.json() : null))
          .then((body) => {
            if (!alive || !body || body.ok !== true) return;
            const models = Array.isArray(body.models) ? body.models : [];
            setOptions({
              presets: Array.isArray(body.presets) ? body.presets : [],
              permissions: Array.isArray(body.permissions) ? body.permissions : [],
              models,
              /* 空表时宿主给的原因码，挂在下拉的悬停提示上，便于当场看清是哪一步没拿到 */
              why: Array.isArray(body.why) ? body.why : [],
            });
            /* 上次选的模型按 provider+model 找回来：下标会随列表变，名字不会 */
            const last = savedPicks && savedPicks.model;
            if (last && typeof last.provider === 'string' && typeof last.model === 'string') {
              const at = models.findIndex((one) => one && one.provider === last.provider && one.model === last.model);
              if (at >= 0) setModelIndex(String(at));
            }
          })
          .catch(() => {
            /* 拿不到就只留「默认」——派发本身不受影响 */
          });
        return () => { alive = false; };
      }, []);

      useEffect(() => {
        if (areaRef.current && typeof areaRef.current.focus === 'function') areaRef.current.focus();
        fitArea();
      }, []);
      /* 选了就记住：下次打开派发框还原上一次的三个胶囊 */
      useEffect(() => {
        const picked = modelIndex === '' ? null : (options.models[Number(modelIndex)] || null);
        try {
          window.localStorage.setItem('dsh-wb-dispatch-picks-v1', JSON.stringify({
            preset,
            permission,
            model: picked ? { provider: picked.provider, model: picked.model } : null,
            effort,
          }));
        } catch {
          /* 存不了就算了，不影响派发 */
        }
      }, [preset, permission, modelIndex, effort, options.models]);
      /* onClose 走 ref：依赖写成 [props] 会让这个监听每次渲染都拆挂一遍 */
      const closeRef = useRef(props.onClose);
      closeRef.current = props.onClose;
      useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape') return;
          /* 先收下拉，再收整张框：一下 Esc 不该把写着的话一起关掉 */
          if (menuRef.current !== '') { setMenu(''); return; }
          const close = closeRef.current;
          if (typeof close === 'function') close();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, []);

      /* 调度台如今是面板，没有常驻会话 —— 只要它在，就能发。 */
      const ready = true;
      /* 空表时把原因码挂到悬停提示上：看得见是哪一步没拿到，不用翻宿主日志 */
      const whyOf = (prefix) => options.why.filter((one) => String(one).indexOf(prefix) === 0).join(' ');
      /* 选中的模型（含它的思考强度候选）。按 provider 分组成 optgroup，和官方那栏一样。 */
      const pickedModel = modelIndex === '' ? null : (options.models[Number(modelIndex)] || null);
      const modelGroups = (() => {
        const order = [];
        const grouped = new Map();
        options.models.forEach((one, index) => {
          const key = one.group || one.provider || t('modelPill');
          if (!grouped.has(key)) {
            grouped.set(key, []);
            order.push(key);
          }
          grouped.get(key).push({ index: String(index), name: one.name || one.model });
        });
        return order.map((name) => ({ name, items: grouped.get(name) }));
      })();
      /* 输入框跟着字长高，封顶四成屏高 */
      const fitArea = () => {
        const area = areaRef.current;
        if (!area) return;
        area.style.height = 'auto';
        const cap = Math.round((window.innerHeight || 800) * 0.4);
        area.style.height = Math.min(area.scrollHeight, cap) + 'px';
      };

      /* ── 自绘下拉 ──
         菜单挂在遮罩层里（position: fixed），位置按被点的胶囊算：
         下面放得下就往下开，放不下往上翻，两边都按 6px 留白。 */
      const menuRows = (kind) => {
        const rows = [];
        if (kind === 'preset') {
          rows.push({ id: '', label: t('presetAuto'), muted: true });
          options.presets.forEach((one) => rows.push({ id: one.id, label: zhTerm(one.id, one.name) }));
          return rows;
        }
        if (kind === 'permission') {
          rows.push({ id: '', label: t('permissionAuto'), muted: true });
          options.permissions.forEach((one) => rows.push({
            id: one.id,
            label: zhTerm(one.id, one.name),
            /* 官方的「自动审查」挂 EXP 小标 */
            badge: String(one.id).toLowerCase() === 'auto' ? 'EXP' : '',
          }));
          return rows;
        }
        if (kind === 'effort') {
          rows.push({ id: '', label: t('effortAuto'), muted: true });
          (pickedModel ? pickedModel.efforts : []).forEach((one) => rows.push({ id: one.id, label: zhTerm(one.id, one.name) }));
          return rows;
        }
        if (kind === 'model') {
          rows.push({ id: '', label: t('modelAuto'), muted: true });
          modelGroups.forEach((group) => {
            rows.push({ id: null, label: group.name, group: true });
            group.items.forEach((item) => rows.push({ id: item.index, label: item.name }));
          });
          return rows;
        }
        return rows;
      };
      const currentOf = (kind) => (kind === 'preset' ? preset
        : kind === 'permission' ? permission
          : kind === 'model' ? modelIndex : effort);
      /* 候选拿不到时，菜单里写一行原因码 —— 比一个空壳有用 */
      const rowsFor = (kind) => {
        const rows = menuRows(kind);
        const usable = rows.some((row) => row.group !== true && row.muted !== true);
        if (!usable && kind !== 'effort') {
          const prefix = kind === 'preset' ? 'presets' : kind === 'permission' ? 'permissions' : 'models';
          rows.push({ note: whyOf(prefix) || t('menuEmpty') });
        }
        return rows;
      };
      const openMenu = (kind, anchor) => {
        if (menu === kind) { setMenu(''); return; }
        const rect = anchor.getBoundingClientRect();
        const width = kind === 'model' ? 264 : 208;
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
        const below = window.innerHeight - rect.bottom - 12;
        const above = rect.top - 12;
        const up = below < 240 && above > below;
        setMenuPos(up
          ? { left, width, bottom: window.innerHeight - rect.top + 6, maxHeight: Math.max(120, above - 6) }
          : { left, width, top: rect.bottom + 6, maxHeight: Math.max(120, below - 6) });
        setMenu(kind);
      };
      const choose = (kind, id) => {
        if (kind === 'preset') setPreset(id);
        else if (kind === 'permission') setPermission(id);
        else if (kind === 'model') { setModelIndex(id); setEffort(''); }
        else setEffort(id);
        setMenu('');
      };
      /* 胶囊上写什么：没选就写「模式 / 权限 / 模型 / 思考」，选了就写选中的那个 */
      const pillLabel = (kind) => {
        if (kind === 'preset') {
          if (preset === '') return t('presetPill');
          const one = options.presets.find((item) => item.id === preset);
          return zhTerm(preset, one ? one.name : '');
        }
        if (kind === 'permission') {
          if (permission === '') return t('permissionPill');
          const one = options.permissions.find((item) => item.id === permission);
          return zhTerm(permission, one ? one.name : '');
        }
        if (kind === 'model') {
          if (modelIndex === '') return t('modelPill');
          const one = options.models[Number(modelIndex)];
          return one ? (one.name || one.model) : t('modelPill');
        }
        if (effort === '') return t('effortPill');
        const one = pickedModel ? pickedModel.efforts.find((item) => item.id === effort) : null;
        return zhTerm(effort, one ? one.name : '');
      };

      const bytesOf = (data) => Math.floor((data.length * 3) / 4);
      const held = shots.reduce((sum, shot) => sum + shot.bytes, 0);

      /* 三条路进同一处：粘贴、拖入、选文件。
         和内置输入框一样，先按服务端上限过一遍，不合格的根本不放进来。 */
      const takeFiles = (list) => {
        const files = Array.prototype.slice.call(list || []).filter(
          (file) => file && typeof file.type === 'string' && file.type.indexOf('image/') === 0,
        );
        if (files.length === 0) return;
        let budget = held;
        let room = limits.maxCount - shots.length;
        for (const file of files) {
          if (room <= 0) { setError(t('imgMany')); break; }
          const mediaType = String(file.type).toLowerCase();
          if (limits.types.indexOf(mediaType) < 0) { setError(t('imgType')); continue; }
          if (file.size > limits.maxBytes) { setError(t('imgBig')); continue; }
          if (budget + file.size > limits.maxTotal) { setError(t('imgTotal')); break; }
          budget += file.size;
          room -= 1;
          const reader = new FileReader();
          reader.onload = () => {
            const url = String(reader.result || '');
            const cut = url.indexOf(',');
            if (cut < 0) return;
            const data = url.slice(cut + 1);
            setShots((prev) => {
              if (prev.length >= limits.maxCount) return prev;
              return prev.concat([{
                key: mediaType + '-' + data.length + '-' + prev.length + '-' + Math.random().toString(36).slice(2, 6),
                mediaType,
                name: file.name || 'image',
                data,
                url,
                bytes: bytesOf(data),
              }]);
            });
            setError('');
          };
          reader.onerror = () => setError(t('imgType'));
          reader.readAsDataURL(file);
        }
      };

      const dropShot = (key) => setShots((prev) => prev.filter((shot) => shot.key !== key));

      const submit = async () => {
        const value = text.trim();
        if (busy || !ready || (value === '' && shots.length === 0)) return;
        setBusy(true);
        setError('');
        const order = {
          text: value,
          images: shots.map((shot) => ({ mediaType: shot.mediaType, data: shot.data, name: shot.name })),
          /* 派完删不删：盘设置那一格说了算。说「保留」时这一次不删，
             派完仍是「保留」—— 它现在是一条设置，不再是一次性的开关。 */
          keep: props.dropAfter === false,
          /* 只在本次新建会话时生效；派给已有会话，后端直接忽略 */
          preset: preset,
          permission: permission,
          model: pickedModel === null
            ? null
            : { provider: pickedModel.provider, model: pickedModel.model, effort: effort },
        };
        if (typeof props.onDispatchStart === 'function') props.onDispatchStart();
        /* 框立刻收起、盘上开扫：发给调度台要等它那边有空，框杵在眼前
           会让人以为没发出去。真失败再把它叫回来，连同原文和原因。 */
        if (typeof props.onClose === 'function') props.onClose();
        try {
          const response = await fetch('/dispatcher/send', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-dsh-client': '1' },
            body: JSON.stringify(order),
          });
          const body = await response.json().catch(() => ({}));
          if (!response.ok || body.ok !== true) throw new Error(body.error || body.reason || ('HTTP ' + response.status));
          /* 命中多个候选：一个字都还没投，先把清单拿回来让人点。
             这条不是失败，所以不红闪、也不把原文塞回去。 */
          if (body.needConfirm === true) {
            if (typeof props.onNeedConfirm === 'function') {
              props.onNeedConfirm({
                planId: String(body.planId || ''),
                plan: Array.isArray(body.plan) ? body.plan : [],
                text: order.text,
              });
            }
            return;
          }
          /* 真派给了哪几条会话：盘上要拿它演「找到了」 */
          const targets = Array.isArray(body.targets) ? body.targets : [];
          if (typeof props.onDispatchEnd === 'function') props.onDispatchEnd(true, targets);
        } catch (cause) {
          const raw = String(cause && cause.message ? cause.message : cause);
          /* 路由不在（调度台没装/没开）不是「派发失败」，别红闪，只提示 */
          const missing = /404|Failed to fetch|NetworkError/i.test(raw);
          const message = missing ? t('noDispatcher') : raw;
          if (missing) {
            if (typeof props.onMissing === 'function') props.onMissing(message);
            return;
          }
          if (typeof props.onDispatchEnd === 'function') props.onDispatchEnd(false);
          if (typeof props.onRestore === 'function') {
            props.onRestore(order.text, shots, message);
          } else {
            /* 叫不回来（没人接手）时至少别把原因吞掉 */
            setError(message);
            setBusy(false);
          }
        }
      };

      return h('div', {
        className: over ? 'dsh-wb-mask is-over' : 'dsh-wb-mask',
        onClick: (event) => {
          if (event.target !== event.currentTarget) return;
          /* 开着下拉时，点空白只收下拉；再点一次才收框 */
          if (menu !== '') { setMenu(''); return; }
          props.onClose();
        },
        onDragOver: (event) => {
          event.preventDefault();
          if (!over) setOver(true);
        },
        onDragLeave: (event) => {
          if (event.target === event.currentTarget) setOver(false);
        },
        onDrop: (event) => {
          event.preventDefault();
          setOver(false);
          takeFiles(event.dataTransfer && event.dataTransfer.files);
        },
      },
        h('div', { className: 'dsh-wb-dlg is-composer', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('dispatchTitle') },
          /* 一张卡：上面写字，下面一排胶囊控件 —— 和官方新建会话的输入框一个形状。
             没有标题、没有「取消」按钮：点空白处或按 Esc 就收起来。 */
          h('div', { className: 'dsh-wb-cz' },
            h('textarea', {
              ref: areaRef,
              className: 'dsh-wb-cz-text',
              rows: 4,
              title: t('dispatchKeyHint'),
              placeholder: over ? t('imgDrop') : t('dispatchPlaceholder'),
              value: text,
              onMouseDown: () => { if (menu !== '') setMenu(''); },
              onChange: (event) => { setText(event.target.value); fitArea(); },
              onPaste: (event) => {
                const items = event.clipboardData && event.clipboardData.items;
                if (!items) return;
                const files = [];
                for (let i = 0; i < items.length; i += 1) {
                  const item = items[i];
                  if (item && item.kind === 'file' && String(item.type).indexOf('image/') === 0) {
                    const file = item.getAsFile();
                    if (file) files.push(file);
                  }
                }
                if (files.length > 0) {
                  event.preventDefault();
                  takeFiles(files);
                }
              },
              onKeyDown: (event) => {
                /* 回车即发；要换行就 Shift+回车。输入法在选字时的回车不算。 */
                if (event.key === 'Enter' && !event.shiftKey
                    && !(event.nativeEvent && event.nativeEvent.isComposing)) {
                  event.preventDefault();
                  void submit();
                }
              },
            }),
            shots.length === 0 ? null : h('div', { className: 'dsh-wb-cz-shots' },
              shots.map((shot) => h('div', { key: shot.key, className: 'dsh-wb-cz-shot' },
                h('img', {
                  src: shot.url,
                  alt: shot.name,
                  title: t('imgOpen'),
                  onClick: () => setZoom(shot.url),
                }),
                h('button', {
                  type: 'button',
                  title: t('imgRemove'),
                  'aria-label': t('imgRemove'),
                  onClick: () => dropShot(shot.key),
                }, '×'),
              )),
              h('span', { className: 'dsh-wb-cz-count' }, shots.length + ' / ' + limits.maxCount),
            ),
            h('div', { className: 'dsh-wb-cz-bar' },
              h('button', {
                type: 'button',
                className: 'dsh-wb-cz-ib',
                title: t('imgPick'),
                'aria-label': t('imgPick'),
                onClick: () => {
                  if (fileRef.current && typeof fileRef.current.click === 'function') fileRef.current.click();
                },
              }, h('svg', {
                width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none',
                stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round',
              }, h('path', { d: 'M12 5v14M5 12h14' }))),
              h('input', {
                ref: fileRef,
                type: 'file',
                accept: limits.types.join(','),
                multiple: true,
                style: { display: 'none' },
                onChange: (event) => {
                  takeFiles(event.target.files);
                  event.target.value = '';
                },
              }),
              /* 下面这几样都只对新建会话生效：默认「不改」，选了才带上。 */
              h('button', {
                type: 'button',
                className: 'dsh-wb-cz-pill' + (preset === '' ? '' : ' is-set'),
                title: t('presetHint'),
                onClick: (event) => openMenu('preset', event.currentTarget),
              },
                h('svg', {
                  className: 'dsh-wb-cz-ic', width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none',
                  stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
                }, h('path', { d: 'M12 3.2l8.2 4.4-8.2 4.4L3.8 7.6zM3.8 12.4l8.2 4.4 8.2-4.4M3.8 16.8l8.2 4.4 8.2-4.4' })),
                h('span', { className: 'dsh-wb-cz-pv' }, pillLabel('preset')),
                h('svg', {
                  className: 'dsh-wb-cz-caret', width: 10, height: 10, viewBox: '0 0 24 24', fill: 'none',
                  stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round', strokeLinejoin: 'round',
                }, h('path', { d: 'M6 9.5l6 6 6-6' })),
              ),
              h('button', {
                type: 'button',
                className: 'dsh-wb-cz-pill' + (permission === '' ? '' : ' is-set'),
                title: t('permissionHint'),
                onClick: (event) => openMenu('permission', event.currentTarget),
              },
                h('svg', {
                  className: 'dsh-wb-cz-ic', width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none',
                  stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
                }, h('path', { d: 'M12 3.5l7 2.6v5.4c0 4.2-2.9 7.1-7 8.5-4.1-1.4-7-4.3-7-8.5V6.1l7-2.6z' })),
                h('span', { className: 'dsh-wb-cz-pv' }, pillLabel('permission')),
                h('svg', {
                  className: 'dsh-wb-cz-caret', width: 10, height: 10, viewBox: '0 0 24 24', fill: 'none',
                  stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round', strokeLinejoin: 'round',
                }, h('path', { d: 'M6 9.5l6 6 6-6' })),
              ),
              h('button', {
                type: 'button',
                className: 'dsh-wb-cz-pill is-model' + (modelIndex === '' ? '' : ' is-set'),
                title: t('modelHint'),
                onClick: (event) => openMenu('model', event.currentTarget),
              },
                h('svg', {
                  className: 'dsh-wb-cz-ic', width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none',
                  stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
                }, h('path', { d: 'M9 3.5v2M15 3.5v2M9 18.5v2M15 18.5v2M3.5 9h2M3.5 15h2M18.5 9h2M18.5 15h2M7 7h10v10H7z' })),
                h('span', { className: 'dsh-wb-cz-pv' }, pillLabel('model')),
                h('svg', {
                  className: 'dsh-wb-cz-caret', width: 10, height: 10, viewBox: '0 0 24 24', fill: 'none',
                  stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round', strokeLinejoin: 'round',
                }, h('path', { d: 'M6 9.5l6 6 6-6' })),
              ),
              pickedModel !== null && pickedModel.efforts.length > 0 ? h('button', {
                type: 'button',
                className: 'dsh-wb-cz-pill' + (effort === '' ? '' : ' is-set'),
                title: t('effortHint'),
                onClick: (event) => openMenu('effort', event.currentTarget),
              },
                h('svg', {
                  className: 'dsh-wb-cz-ic', width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none',
                  stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
                }, h('path', { d: 'M12 3.6l1.9 4.9 4.9 1.9-4.9 1.9L12 17.2l-1.9-4.9L5.2 10.4l4.9-1.9zM18.5 16.2l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z' })),
                h('span', { className: 'dsh-wb-cz-pv' }, pillLabel('effort')),
                h('svg', {
                  className: 'dsh-wb-cz-caret', width: 10, height: 10, viewBox: '0 0 24 24', fill: 'none',
                  stroke: 'currentColor', strokeWidth: 2.6, strokeLinecap: 'round', strokeLinejoin: 'round',
                }, h('path', { d: 'M6 9.5l6 6 6-6' })),
              ) : null,
              h('button', {
                type: 'button',
                className: 'dsh-wb-cz-send',
                title: busy ? t('sending') : t('send'),
                'aria-label': busy ? t('sending') : t('send'),
                onClick: () => void submit(),
                disabled: busy || !ready || (text.trim() === '' && shots.length === 0),
              }, busy ? h('span', { className: 'dsh-wb-cz-spin' }) : h('svg', {
                width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none',
                stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round',
              }, h('path', { d: 'M12 19V5M5 12l7-7 7 7' }))),
            ),
          ),
          error === '' ? null : h('p', { className: 'dsh-wb-dlg-error' }, error),
        ),
        /* 下拉菜单：固定在屏幕上，位置由被点的胶囊算出来（见 openMenu） */
        menu === '' || menuPos === null ? null : h('div', {
          className: 'dsh-wb-menu',
          style: Object.assign({
            left: menuPos.left + 'px',
            width: menuPos.width + 'px',
            maxHeight: menuPos.maxHeight + 'px',
          }, menuPos.bottom !== undefined
            ? { bottom: menuPos.bottom + 'px' }
            : { top: menuPos.top + 'px' }),
          onClick: (event) => event.stopPropagation(),
        },
          rowsFor(menu).map((row, index) => {
            if (row.note !== undefined) {
              return h('div', { key: 'n-' + index, className: 'dsh-wb-menu-note' }, String(row.note));
            }
            if (row.group === true) {
              return h('div', { key: 'g-' + index, className: 'dsh-wb-menu-group' }, row.label);
            }
            const on = String(currentOf(menu)) === String(row.id);
            return h('button', {
              key: 'i-' + index,
              type: 'button',
              className: 'dsh-wb-menu-item' + (on ? ' is-on' : '') + (row.muted ? ' is-muted' : ''),
              onClick: () => choose(menu, row.id),
            },
              h('span', { className: 'dsh-wb-menu-label' }, row.label),
              row.badge ? h('span', { className: 'dsh-wb-menu-badge' }, row.badge) : null,
              on ? h('svg', {
                className: 'dsh-wb-menu-check', width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none',
                stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round',
              }, h('path', { d: 'M5 12.6l4.4 4.4L19 7.6' })) : null,
            );
          }),
        ),
        zoom === '' ? null : h('div', {
          className: 'dsh-wb-zoom',
          onClick: () => setZoom(''),
          title: t('imgClosePreview'),
        }, h('img', { src: zoom, alt: t('imgPreview') })),
      );
    }

    /* ── 派发后删除 ──
       开关在设置盘（点太极那一格）。存的是 dispatchDrop（true ＝ 删），
       派发接口收的是 keep（true ＝ 留）—— 两者相反，只在这儿翻一次。 */
    function dispatchDropNow() {
      try {
        const raw = window.localStorage.getItem('dsh-wb-settings-v1');
        if (!raw) return true;
        const saved = JSON.parse(raw);
        return !(saved && saved.dispatchDrop === false);
      } catch (error) {
        return true;
      }
    }

    /** 一张纸：遮罩、标题、右上收起。规矩、记录、精炼都用它。 */
    function Modal(props) {
      const closeRef = useRef(props.onClose);
      closeRef.current = props.onClose;
      useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape') return;
          if (typeof closeRef.current === 'function') closeRef.current();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, []);
      return h('div', {
        className: 'dsh-wb-mask',
        onClick: (event) => {
          if (event.target === event.currentTarget && typeof props.onClose === 'function') props.onClose();
        },
      },
        h('div', {
          className: 'dsh-wb-dlg' + (props.wide ? ' is-wide' : ''),
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': props.title,
        },
          h('div', { className: 'dsh-wb-dlg-head' },
            h('span', { className: 'dsh-wb-dlg-title' }, props.title),
            h('button', {
              type: 'button',
              className: 'dsh-wb-dlg-x',
              onClick: props.onClose,
              'aria-label': props.closeLabel || 'close',
            }, '×'),
          ),
          props.children,
        ),
      );
    }

    /** 有歧义的那一单：命中多个候选时不猜，把清单摆出来让人点。
        一个字都还没投 —— 这一步只是把「打算怎么派」摊开。 */
    function ConfirmSheet(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key;
      const plan = Array.isArray(props.plan) ? props.plan : [];
      /* 候选默认选第一个：多数时候第一条就是对的，人只需扫一眼；
         要换再点。全都要手动选反而慢。 */
      const [picks, setPicks] = useState(() => {
        const init = {};
        for (const one of plan) {
          if (one && one.kind === 'ask' && Array.isArray(one.candidates) && one.candidates.length > 0) {
            init[String(one.index)] = String(one.candidates[0].sessionId || '');
          }
        }
        return init;
      });
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');

      const closeRef = useRef(props.onClose);
      closeRef.current = props.onClose;
      useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape') return;
          const close = closeRef.current;
          if (typeof close === 'function') close();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, []);

      const labelOf = (row) => {
        if (!row) return '';
        const title = row.title === '' || row.title === undefined ? '(无标题)' : row.title;
        return row.workspace ? row.workspace + '/' + title : title;
      };

      const submit = async () => {
        if (busy) return;
        setBusy(true);
        setError('');
        /* 和直接派那条路一样：盘上重新起手（扫描、停太极），
           刚才挂起时停掉的那一套在这里接回来。 */
        if (typeof props.onStart === 'function') props.onStart();
        const list = Object.keys(picks).map((index) => ({ index: Number(index), sessionId: picks[index] }));
        try {
          const response = await fetch('/dispatcher/confirm', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-dsh-client': '1' },
            body: JSON.stringify({ planId: props.planId, picks: list }),
          });
          const body = await response.json().catch(() => ({}));
          if (!response.ok || body.ok !== true) throw new Error(body.error || body.reason || ('HTTP ' + response.status));
          const targets = Array.isArray(body.targets) ? body.targets : [];
          if (typeof props.onDone === 'function') props.onDone(true, targets);
        } catch (cause) {
          setError(String(cause && cause.message ? cause.message : cause));
          setBusy(false);
        }
      };

      return h('div', {
        className: 'dsh-wb-mask',
        onClick: (event) => {
          if (event.target === event.currentTarget) props.onClose();
        },
      },
        h('div', { className: 'dsh-wb-dlg', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('confirmTitle') },
          h('div', { className: 'dsh-wb-dlg-head' },
            h('span', { className: 'dsh-wb-dlg-title' }, t('confirmTitle')),
            h('button', { type: 'button', className: 'dsh-wb-dlg-x', onClick: props.onClose, 'aria-label': 'close' }, '×'),
          ),
          h('div', { style: { maxHeight: '48vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px' } },
            plan.map((one, index) => h('div', {
              key: index,
              style: { display: 'flex', flexDirection: 'column', gap: '6px' },
            },
              h('div', { style: { fontSize: '13px', lineHeight: 1.5, opacity: 0.82, wordBreak: 'break-word' } }, one.text),
              one.kind === 'ask'
                ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
                    (one.candidates || []).map((row) => {
                      const id = String(row.sessionId || '');
                      const on = picks[String(one.index)] === id;
                      return h('button', {
                        key: id,
                        type: 'button',
                        className: 'dsh-wb-dlg-btn' + (on ? ' is-primary' : ''),
                        style: { fontSize: '12px' },
                        onClick: () => setPicks((prev) => {
                          const next = {};
                          for (const key of Object.keys(prev)) next[key] = prev[key];
                          next[String(one.index)] = id;
                          return next;
                        }),
                      }, labelOf(row));
                    }),
                  )
                : h('div', { style: { fontSize: '12px', opacity: 0.62 } },
                    one.kind === 'row' && one.target
                      ? '→ ' + labelOf(one.target)
                      : '→ 交给调度台判断'),
            )),
          ),
          error === '' ? null : h('p', { className: 'dsh-wb-dlg-error' }, error),
          h('div', { className: 'dsh-wb-dlg-actions' },
            h('button', { type: 'button', className: 'dsh-wb-dlg-btn', onClick: props.onClose, disabled: busy }, t('cancel')),
            h('button', {
              type: 'button',
              className: 'dsh-wb-dlg-btn is-primary',
              onClick: () => void submit(),
              disabled: busy,
            }, busy ? '…' : t('confirmSend')),
          ),
        ),
      );
    }

    /** 黑半边：写一条规矩，让 distiller 压成要点，覆盖「派发规矩」。
        与派发同一条规矩：发出去就把纸收起来；真失败再把它叫回来，字还在。 */
    function RefineDialog(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key;
      const restore = props.restore || null;
      const [text, setText] = useState(restore && typeof restore.text === 'string' ? restore.text : '');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(restore && restore.error ? String(restore.error) : '');
      const areaRef = useRef(null);
      const aliveRef = useRef(true);
      useEffect(() => {
        aliveRef.current = true;
        if (areaRef.current && typeof areaRef.current.focus === 'function') areaRef.current.focus();
        return () => { aliveRef.current = false; };
      }, []);
      const submit = async () => {
        const value = text.trim();
        if (value === '' || busy) return;
        setBusy(true);
        setError('');
        if (typeof props.onBusy === 'function') props.onBusy(true);
        /* 框立刻收起、太极外圈开始闪：精炼要等模型，框杵在眼前像没发出去 */
        if (typeof props.onClose === 'function') props.onClose();
        try {
          const response = await fetch('/dispatcher/rule', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-dsh-client': '1' },
            body: JSON.stringify({ text: value }),
          });
          const body = await response.json().catch(() => ({}));
          if (!response.ok || body.ok !== true) throw new Error(body.error || body.reason || ('HTTP ' + response.status));
          if (typeof props.onDone === 'function') props.onDone(true);
        } catch (cause) {
          const message = String(cause && cause.message ? cause.message : cause);
          if (typeof props.onRestore === 'function') {
            props.onRestore(value, message);
          } else if (aliveRef.current) {
            setError(t('refineFail') + '：' + message);
            setBusy(false);
          }
        } finally {
          if (typeof props.onBusy === 'function') props.onBusy(false);
        }
      };
      /* 和派发框同一张脸：同样的宽、同样的圆角与配色，底栏只留一个提交键。
         精炼没有模式/权限/模型这些选项，就不放。 */
      const closeRef = useRef(props.onClose);
      closeRef.current = props.onClose;
      useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape') return;
          if (typeof closeRef.current === 'function') closeRef.current();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, []);
      const fitArea = () => {
        const area = areaRef.current;
        if (!area) return;
        area.style.height = 'auto';
        const cap = Math.round((window.innerHeight || 800) * 0.42);
        area.style.height = Math.min(area.scrollHeight, cap) + 'px';
      };
      return h('div', {
        className: 'dsh-wb-mask',
        onClick: (event) => {
          if (event.target === event.currentTarget) props.onClose();
        },
      },
        h('div', { className: 'dsh-wb-dlg is-composer', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('refineTitle') },
          h('div', { className: 'dsh-wb-cz' },
            h('textarea', {
              ref: areaRef,
              className: 'dsh-wb-cz-text',
              rows: 4,
              placeholder: t('refinePlaceholder'),
              value: text,
              onChange: (event) => { setText(event.target.value); fitArea(); },
              onKeyDown: (event) => {
                /* 回车就是精炼；要换行用 Shift+回车 */
                if (event.key === 'Enter' && !event.shiftKey
                    && !(event.nativeEvent && event.nativeEvent.isComposing)) {
                  event.preventDefault();
                  void submit();
                }
              },
            }),
            h('div', { className: 'dsh-wb-cz-bar' },
              h('span', { className: 'dsh-wb-cz-hint' }, t('refineHint')),
              h('button', {
                type: 'button',
                className: 'dsh-wb-cz-send',
                title: busy ? t('refining') : t('refineGo'),
                'aria-label': busy ? t('refining') : t('refineGo'),
                onClick: () => void submit(),
                disabled: busy || text.trim() === '',
              }, busy ? h('span', { className: 'dsh-wb-cz-spin' }) : h('svg', {
                width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none',
                stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round',
              }, h('path', { d: 'M12 19V5M5 12l7-7 7 7' }))),
            ),
          ),
          error === '' ? null : h('p', { className: 'dsh-wb-dlg-error' }, error),
        ),
      );
    }

    /** 黑半边的白点：派发规矩。看是原文，点编辑改成自己的话 —— 存下去就生效，不再过模型。 */
    function RulesSheet(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key;
      const [text, setText] = useState('');
      const [saved, setSaved] = useState('');
      const [loading, setLoading] = useState(true);
      const [editing, setEditing] = useState(false);
      const [busy, setBusy] = useState(false);
      const [note, setNote] = useState(null);
      const areaRef = useRef(null);
      useEffect(() => {
        let alive = true;
        fetch('/dispatcher/state', { headers: { accept: 'application/json' } })
          .then((response) => response.json())
          .then((body) => {
            if (!alive || !body || body.ok !== true) return;
            const compact = body.compact && typeof body.compact.text === 'string' ? body.compact.text : '';
            const value = compact !== '' ? compact : (typeof body.rules === 'string' ? body.rules : '');
            setText(value);
            setSaved(value);
            setLoading(false);
          })
          .catch(() => { if (alive) setLoading(false); });
        return () => { alive = false; };
      }, []);
      useEffect(() => {
        if (editing && areaRef.current && typeof areaRef.current.focus === 'function') areaRef.current.focus();
      }, [editing]);
      const save = async () => {
        const value = text.trim();
        if (value === '' || busy) return;
        setBusy(true);
        setNote(null);
        try {
          const response = await fetch('/dispatcher/compact', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-dsh-client': '1' },
            body: JSON.stringify({ text: value }),
          });
          const body = await response.json().catch(() => ({}));
          if (!response.ok || body.ok !== true) throw new Error(body.error || body.reason || ('HTTP ' + response.status));
          setText(value);
          setSaved(value);
          setEditing(false);
          setNote({ kind: 'ok', text: t('rulesSaved') });
        } catch (cause) {
          setNote({ kind: 'err', text: String(cause && cause.message ? cause.message : cause) });
        } finally {
          setBusy(false);
        }
      };
      return h(Modal, { title: t('rulesTitle'), onClose: props.onClose, closeLabel: t('close'), wide: true },
        loading
          ? h('p', { className: 'dsh-wb-dlg-note' }, '…')
          : (text.trim() === '' && !editing
            ? h('p', { className: 'dsh-wb-dlg-note' }, t('rulesEmpty'))
            : (editing
              ? h('textarea', {
                ref: areaRef,
                className: 'dsh-wb-dlg-text dsh-wb-sheet-text is-tall',
                value: text,
                spellCheck: false,
                onChange: (event) => setText(event.target.value),
              })
              : h('div', { className: 'dsh-wb-sheet-body' }, text))),
        h('p', { className: 'dsh-wb-dlg-hint' }, t('rulesHint')),
        note === null ? null : h('p', {
          className: note.kind === 'err' ? 'dsh-wb-dlg-error' : 'dsh-wb-dlg-note',
        }, note.text),
        h('div', { className: 'dsh-wb-dlg-actions' },
          editing
            ? h('button', {
              type: 'button',
              className: 'dsh-wb-dlg-btn',
              disabled: busy,
              onClick: () => { setText(saved); setEditing(false); setNote(null); },
            }, t('rulesCancel'))
            : null,
          h('button', {
            type: 'button',
            className: 'dsh-wb-dlg-btn' + (editing ? ' is-primary' : ''),
            disabled: busy || (editing && text.trim() === ''),
            onClick: editing ? () => void save() : () => { setEditing(true); setNote(null); },
          }, editing ? (busy ? t('rulesSaving') : t('rulesSave')) : t('rulesEdit')),
        ),
      );
    }

    /** 白半边的墨点：派发记录。数据库不存正文，只有一来一回两行。 */
    function LogSheet(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key;
      const [log, setLog] = useState([]);
      const [loading, setLoading] = useState(true);
      useEffect(() => {
        let alive = true;
        fetch('/dispatcher/state', { headers: { accept: 'application/json' } })
          .then((response) => response.json())
          .then((body) => {
            if (!alive || !body || body.ok !== true) return;
            setLog(Array.isArray(body.log) ? body.log : []);
            setLoading(false);
          })
          .catch(() => { if (alive) setLoading(false); });
        return () => { alive = false; };
      }, []);
      const pairs = [];
      let current = null;
      for (const entry of log) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.role === 'user') {
          if (current !== null) pairs.push(current);
          current = { at: entry.at, said: String(entry.text || ''), reply: '' };
        } else if (entry.role === 'assistant' && current !== null) {
          current.reply = String(entry.text || '');
          pairs.push(current);
          current = null;
        }
      }
      if (current !== null) pairs.push(current);
      pairs.reverse();
      const stamp = (at) => {
        if (!Number.isFinite(at) || at <= 0) return '';
        const date = new Date(at);
        return pad2(date.getHours()) + ':' + pad2(date.getMinutes());
      };
      return h(Modal, { title: t('logTitle'), onClose: props.onClose, closeLabel: t('close'), wide: true },
        loading
          ? h('p', { className: 'dsh-wb-dlg-note' }, '…')
          : (pairs.length === 0
            ? h('p', { className: 'dsh-wb-dlg-note' }, t('logEmpty'))
            : h('div', { className: 'dsh-wb-log' }, pairs.map((item, index) => h('div', {
              className: 'dsh-wb-log-item',
              key: String(item.at || index) + '-' + index,
            },
              h('div', { className: 'dsh-wb-log-top' },
                h('span', { className: 'dsh-wb-log-t' }, stamp(item.at)),
                h('span', { className: 'dsh-wb-log-said' }, item.said),
              ),
              h('div', { className: 'dsh-wb-log-reply' }, item.reply || '…'),
            )))),
      );
    }


    /** 盘设置里给工作区换了象：以本地那份为准，盖过按路径分出来的象。
        写成函数声明，靠提升落地 —— 若写成组件里的 const，用到它的 useMemo
        会先跑，撞上暂时性死区，整个界面直接白掉。 */
    function quadOverrideOf(ws){
      if (!ws || !ws.name) return '';
      try {
        const raw = window.localStorage.getItem('dsh-wb-settings-v1');
        if (!raw) return '';
        const saved = JSON.parse(raw);
        const map = (saved && saved.quad) || {};
        const v = map[ws.name];
        return (v === 'qing' || v === 'zhu' || v === 'su' || v === 'xuan') ? v : '';
      } catch (error) {
        return '';
      }
    }

    /* 槽位外面那层 SlotErrorBoundary 会把出错的面板直接换成空白，还一个字都不说。
       自己先兜一层：出错就在原位写出来，同时寄一份给宿主日志（POST /workbench/log），
       下次再白屏，翻一眼 _idle.jsonl 就知道是哪一行。 */
    class PanelBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }

      static getDerivedStateFromError(error) {
        return { error };
      }

      componentDidCatch(error, info) {
        const message = String(error && error.message ? error.message : error);
        const stack = String((error && error.stack) || '').slice(0, 1500);
        const componentStack = String((info && info.componentStack) || '').slice(0, 900);
        console.error('workbench: panel crashed:', message, stack);
        try {
          fetch('/workbench/log', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            keepalive: true,
            body: JSON.stringify({ at: Date.now(), kind: 'crash', message, stack, componentStack }),
          }).catch(() => {});
        } catch (postError) {
          /* 记日志失败也不能再抛 */
        }
      }

      render() {
        const error = this.state.error;
        if (error === null || error === undefined) return this.props.children;
        const message = String(error && error.message ? error.message : error);
        return h('div', { className: 'dsh-wb dsh-wb-crash' },
          h('div', { className: 'dsh-wb-crash-body' },
            h('p', { className: 'dsh-wb-crash-title' }, (() => {
              const t = typeof this.props.t === 'function' ? this.props.t : null;
              const said = t ? t('crashed') : '';
              return said && said !== 'crashed' ? said : '盘裂了';
            })()),
            h('p', { className: 'dsh-wb-crash-text' }, message),
          ),
        );
      }
    }

    function WorkbenchRoot(props) {
      return h(PanelBoundary, { t: props.t }, h(WorkbenchPanel, props));
    }

    /* 外层只管一件事：宿主那套 hook 在不在。它自己一个 hook 都不调，
       所以「不在」时提前 return 也不会撞上 hook 条数对不上。 */
    function WorkbenchPanel(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key;
      if (typeof props.useSessions !== 'function' || typeof props.useSessionStatus !== 'function') {
        return h('div', { className: 'dsh-wb' },
          h('div', { className: 'dsh-wb-body' },
            h('p', { className: 'dsh-wb-error' }, t('errorData')),
          ),
        );
      }
      return h(WorkbenchLive, props);
    }

    function WorkbenchLive(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key;
      const useSessions = props.useSessions;
      const useSessionStatus = props.useSessionStatus;
      const useWorkspaces = props.useWorkspaces;

      const ids = useSessions((state) => state.ids);
      const byId = useSessions((state) => state.byId);
      const projections = useSessions((state) => state.projectionsBySession);
      const statuses = useSessionStatus((snapshot) => snapshot);
      const workspaceState = typeof useWorkspaces === 'function' ? useWorkspaces((snapshot) => snapshot) : null;

      /** 调度台那条会话不落席位：它是中心的太极入口。 */
      const dispatcherId = useDispatcherId();

      /* 文案里的「几分钟前」得自己走：半分钟一拨，不做秒级重排。
         它下面那些 useMemo 的依赖里点了它的名，所以必须住在它们之前 ——
         写在后头就是暂时性死区，整块面板当场崩。 */
      const [slowTick, setSlowTick] = useState(0);
      useEffect(() => {
        const timer = setInterval(() => setSlowTick((n) => n + 1), 30000);
        return () => clearInterval(timer);
      }, []);

      /* 挂上了就留一行：白屏时先看日志有没有这一段，能分清「没渲染」还是「渲染完又炸了」。 */
      useEffect(() => {
        try {
          fetch('/workbench/log', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            keepalive: true,
            body: JSON.stringify({ at: Date.now(), kind: 'mount' }),
          }).catch(() => {});
        } catch (error) {
          /* 记不上就算了 */
        }
      }, []);


      /** 归档的会话还留在 items 里，但已经不在侧边栏了 —— 盘上也不该有。
          它若不剔掉，就会占着一个深灰席位，点开还是空的。 */
      const archivedIds = useMemo(() => {
        const raw = workspaceState && workspaceState.archivedSessionIds;
        return new Set((Array.isArray(raw) ? raw : []).map(String));
      }, [workspaceState]);

      const rows = useMemo(() => {
        const out = [];
        for (const id of ids) {
          const row = byId[id];
          if (!row || row.origin === 'subagent') continue;
          if (dispatcherId !== '' && row.id === dispatcherId) continue;
          /* 还没说过话的新会话（空白会话）不占席：点开它就是输入框，不是对话 */
          if (row.blank === true) continue;
          if (archivedIds.has(String(row.id))) continue;
          out.push(row);
        }
        return out;
      }, [ids, byId, dispatcherId, archivedIds]);

      /** 工作区列表 + 各自所属的四象（朱雀=小任务、青龙=插件、白虎=JJ、其余归玄武）。 */
      const workspaces = useMemo(() => {
        const items = workspaceState && Array.isArray(workspaceState.items) ? workspaceState.items : [];
        return items.map((item) => {
          const name = (typeof item.title === 'string' && item.title !== '' ? item.title : basename(item.path)) || t('workspace');
          return {
            id: typeof item.workspaceId === 'string' ? item.workspaceId : item.id,
            name,
            path: item.path || '',
            quadrant: quadOfWorkspace({ path: item.path || '', name }),
            sessionIds: Array.isArray(item.sessionIds) ? item.sessionIds : [],
          };
        });
      }, [workspaceState, t]);

      /** 置顶集合：宿主本来就记着（侧边栏那支也用它），盘只借来看一眼。
          最近置顶的排在前，故用 Set 就够，不必在乎次序。 */
      const pinnedIds = useMemo(() => {
        const raw = workspaceState && workspaceState.pinned;
        const list = Array.isArray(raw) ? raw
          : (workspaceState && Array.isArray(workspaceState.pinnedSessionIds) ? workspaceState.pinnedSessionIds : []);
        return new Set(list.map(String));
      }, [workspaceState]);

      /** 调度台那一摊子不算「活儿」：它如今是面板，留下的旧会话不该再占重卦。
          认工作区（路径或名字），不认会话标题 —— 标题是给人看的，随时会改。 */
      const isDispatchBench = (ws) => Boolean(ws
        && (/(^|[\\/])session-dispatch([\\/]|$)/i.test(ws.path || '')
            || /调度台/.test(ws.name || '')));
      const workspaceBySession = useMemo(() => {
        const map = new Map();
        for (const ws of workspaces) {
          for (const sessionId of ws.sessionIds) map.set(sessionId, ws);
        }
        return map;
      }, [workspaces]);

      const visibleRows = useMemo(
        () => rows.filter((row) => !isDispatchBench(workspaceBySession.get(row.id))),
        [rows, workspaceBySession],
      );

      const rankOf = useCallback((row) => {
        if (isWaiting(row, statuses)) return 0;
        if (isLive(row, statuses, projections, byId)) return 1;
        return 2;
      }, [statuses, projections, byId]);

      /* 未读：不再自己算，直接用宿主发的那一个标记。
         侧边栏那个小绿点读的就是「这条会话跑完了、而你没在看它」，宿主已经把结果
         算好放在 status.completionUnread 里；盘跟着它走，两边就不会再对不上。 */
      const isDoneUnread = useCallback((row) => {
        const status = statusOf(statuses, row && row.id);
        return Boolean(status && status.completionUnread === true);
      }, [statuses]);

      const hasRunning = useMemo(
        () => rows.some((row) => isLive(row, statuses, projections, byId) || isWaiting(row, statuses)),
        [rows, statuses, projections, byId],
      );
      const activityState = useActivity(hasRunning);
      const activity = activityState.map;
      const degraded = activityState.degraded;

      /** 盘上最多 64 席：等待 → 运行 → 最近活跃。 */
      const diskSessions = useMemo(() => {
        const mapped = visibleRows.map((row) => {
          const rank = rankOf(row);
          const status = rank === 0 ? 'waiting' : rank === 1 ? 'running' : 'done';
          const act = activity[row.id];
          let meta = '';
          /* 盘里不显示秒表：文案每秒变一次会让整盘重绘，机关就跟着回零 */
          if (rank === 1 && act && !degraded) {
            const step = Number.isFinite(act.step) ? act.step : 0;
            meta = step > 0 ? interpolate(t('stepShort'), { n: step }) : '';
          }
          if (meta === '') meta = formatAgo(Date.now() - (row.updatedAt || Date.now()), t);
          const unread = rank === 2 && isDoneUnread(row) ? 1 : 0;
          const ws = workspaceBySession.get(row.id);
          const sx = quadOverrideOf(ws) || (ws ? ws.quadrant : 'xuan');
          const pin = (pinnedIds.has(String(row.id)) || row.pinned === true || row.pin === true) ? 1 : 0;
          return { id: row.id, status, task: displayTitle(row), meta, unread, sx, pin, rank, at: row.updatedAt || row.createdAt || row.lastActivity || 0, ws: (ws && ws.name) || '' };
        });
        mapped.sort((left, right) => left.rank - right.rank || right.at - left.at);
        /* at（最近跑完的时间）必须跟着走：经卦位满了要挤掉最早的那条，
           少了它，八条全按 0 比，挤谁全看遍历顺序 —— 就是「刚跑过的被挤了」。 */
        return mapped.slice(0, 64).map(({ id, status, task, meta, unread, sx, pin, ws, at }) => ({ id, status, task, meta, unread, sx, pin, ws, at }));
      }, [visibleRows, activity, rankOf, degraded, t, isDoneUnread, workspaceBySession, pinnedIds, slowTick]);

      /* 搜会话要「全部」：盘上只摆得下 64 席，搜索不能跟着截断。
         每条带上所属工作区与它在侧边栏里的次序，弹窗里按工作区分组用。 */
      const searchRows = useMemo(
        () => {
          const order = new Map(workspaces.map((one, index) => [one.id, index]));
          return visibleRows.map((row) => {
            const ws = workspaceBySession.get(row.id);
            return {
              id: String(row.id),
              title: displayTitle(row),
              ws: ws ? ws.name : '',
              wsId: ws ? ws.id : '',
              wsOrder: ws && order.has(ws.id) ? order.get(ws.id) : 999,
            };
          });
        },
        [visibleRows, workspaceBySession, workspaces],
      );

      /** 面板入口：先全部挂到朱雀七宿（调度台走太极，不占宿位）。 */
      const panelList = useMemo(
        () => (typeof props.listPanels === 'function' ? props.listPanels() : []),
        [props],
      );
      const entries = useMemo(
        () => panelList.filter((item) => item.id !== 'dispatcher'),
        [panelList],
      );

      /* 功能入口挂在二十八宿上（一宿一个，共 28 个宿位）：
         取侧边栏入口的前 28 个，第一次落位由盘里的宿位记忆固定。 */
      const tools = useMemo(
        () => entries.slice(0, 28).map((item) => ({ kind: '', name: item.label, id: item.id })),
        [entries],
      );

      const labels = useMemo(() => ({
        top: t('panel'),
        left: t('waiting'),
        right: t('running'),
        bottom: t('idleLabel'),
      }), [t]);

      const [tip, setTip] = useState(null);
      /* 现在开着哪一张纸：dispatch / confirm / refine / rules / log，一次只开一张 */
      const [sheet, setSheet] = useState(null);
      /* 派发失败时把框叫回来要用的东西：原文、图、原因 */
      const [dialogRestore, setDialogRestore] = useState(null);
      /* 有歧义的那一单：planId + 清单，等人点完再真派 */
      const [confirmPlan, setConfirmPlan] = useState(null);
      /* 精炼失败时同理：原文与原因 */
      const [refineRestore, setRefineRestore] = useState(null);
      const diskHandle = useRef(null);



      const openSession = useCallback((id) => {
        try {
          if (typeof props.openSession === 'function') props.openSession(id);
        } catch (error) {
          console.error('workbench: could not open the session', error);
        }
      }, [props]);

      const openPanel = useCallback((id) => {
        try {
          if (typeof props.openPanel === 'function') return props.openPanel(id) !== false;
        } catch (error) {
          console.error('workbench: could not open the panel', error);
        }
        return false;
      }, [props]);

      const wsOfQuadrant = useCallback((qid) => {
        const list = workspaces.filter((ws) => (quadOverrideOf(ws) || ws.quadrant) === qid);
        if (list.length <= 1) return list.length === 1 ? list[0] : null;
        const explicit = list.filter((ws) => quadOverrideOf(ws) === qid);
        const pool = explicit.length > 0 ? explicit : list;
        return pool.slice().sort((left, right) =>
          (right.sessionIds || []).length - (left.sessionIds || []).length)[0];
      }, [workspaces]);

      const onHover = useCallback((payload, point) => {
        if (payload.kind === 'taiji') {
          const act = typeof payload.act === 'string' ? payload.act : '';
          const label = act === 'refine' ? t('actRefine')
            : act === 'rules' ? t('actRules')
              : act === 'log' ? t('actLog') : t('actDispatch');
          setTip({ kind: 'entry', x: point.x, y: point.y, title: label });
          return;
        }
        if (payload.kind === 'session') {
          const row = byId[payload.id];
          if (!row) { setTip(null); return; }
          setTip({
            kind: 'session',
            x: point.x,
            y: point.y,
            title: displayTitle(row),
            workspace: (workspaceBySession.get(payload.id) || {}).name || basename(row.cwd) || '',
            status: isWaiting(row, statuses) ? t('actWaiting') : isLive(row, statuses, projections, byId) ? t('actRunning') : t('actIdle'),
          });
          return;
        }
        if (payload.kind === 'entry') {
          setTip({ kind: 'entry', x: point.x, y: point.y, title: payload.name });
          return;
        }
        if (payload.kind === 'trigram') {
          const members = visibleRows.filter((row) => payload.ids.indexOf(row.id) >= 0);
          if (members.length === 0) { setTip(null); return; }
          /* 经卦上显示的是「这一位在跑的那条会话」，不是卦名 */
          members.sort((left, right) => rankOf(left) - rankOf(right) || (right.updatedAt || 0) - (left.updatedAt || 0));
          const head = members[0];
          setTip({
            kind: 'trigram',
            x: point.x,
            y: point.y,
            title: displayTitle(head),
            workspace: (workspaceBySession.get(head.id) || {}).name || basename(head.cwd) || '',
            status: isWaiting(head, statuses) ? t('actWaiting') : isLive(head, statuses, projections, byId) ? t('actRunning') : t('actIdle'),
            count: members.length,
            names: members.slice(1, 3).map((row) => displayTitle(row)),
          });
          return;
        }
        if (payload.kind === 'workspace') {
          const ws = wsOfQuadrant(payload.id);
          if (!ws) { setTip(null); return; }
          setTip({ kind: 'workspace', x: point.x, y: point.y, title: ws.name, hint: t('wsHint') });
          return;
        }
        setTip(null);
      }, [byId, workspaceBySession, statuses, projections, visibleRows, t, wsOfQuadrant]);

      const onLeave = useCallback(() => setTip(null), []);

      /** 四象上放的是工作区：从这一象找到落在那一条上的工作区。
          一象上若挤了不止一个（默认按路径分的那几个），先认设置里明确归到这一象的，
          再退而认会话最多的那个 —— 别让左键开到一个没人用的目录里去。 */

      const onPick = useCallback((payload) => {
        if (payload.kind === 'taiji') {
          /* 太极就是入口本身：
               白半边 → 派发（在这儿说一句，发出去，人不离盘）
               黑半边 → 精炼（写一条规矩，压成要点进「派发规矩」）
               黑半边的白点 → 派发规矩   白半边的墨点 → 派发记录
             上弦那一下由盘自己点出来（两枚鱼眼不转），这里只管开纸。 */
          const act = typeof payload.act === 'string' && payload.act !== '' ? payload.act : 'dispatch';
          if (act === 'rules' || act === 'log' || act === 'refine') {
            setDialogRestore(null);
            if (act === 'refine') setRefineRestore(null);
            setSheet(act);
            return;
          }
          /* 框照开：路由稍晚起来时也照开，真派不出去发的时候再说 ——
             404 走 onMissing，只提示一句，不红闪、不当失败。 */
          setDialogRestore(null);
          setSheet('dispatch');
          return;
        }
        if (payload.kind === 'workspace') {
          /* 四象 = 工作区：左键就在它下面新开一条会话 */
          const ws = wsOfQuadrant(payload.id);
          if (ws && typeof props.startSession === 'function') props.startSession(ws.id);
          return;
        }
        if (payload.kind === 'session') {
          /* 盘上留下的 id 万一已经不在册（删了、归档了），不开一个空白页出来 */
          if (byId[payload.id]) openSession(payload.id);
          return;
        }
        if (payload.kind === 'entry') { openPanel(payload.id); return; }
        if (payload.kind === 'trigram') {
          const members = visibleRows.filter((row) => payload.ids.indexOf(row.id) >= 0);
          members.sort((left, right) => rankOf(left) - rankOf(right) || (right.updatedAt || 0) - (left.updatedAt || 0));
          if (members.length > 0) openSession(members[0].id);
        }
      }, [byId, visibleRows, rankOf, openSession, openPanel, wsOfQuadrant, props]);

      /* 发送的那一刻：框先收起来，盘上开扫。
         扫描一直转到调度台那边真派完为止。 */
      const onDispatchStart = useCallback(() => {
        const handle = diskHandle.current;
        if (!handle) return;
        if (typeof handle.workStart === 'function') handle.workStart('dispatch');
        if (typeof handle.scanStart === 'function') handle.scanStart();
      }, []);
      /* 派不出去：把框叫回来，字还在，原因也写在里面 */
      const onDispatchFail = useCallback((text, shots, message) => {
        setDialogRestore({ text, shots, error: message });
        setSheet('dispatch');
      }, []);
      const onDispatchEnd = useCallback((ok, targets) => {
        const handle = diskHandle.current;
        if (!handle) return;
        /* 找到了：先让那几条各自演（与扫描收手同时，衔接得上）。
           hold —— 「赴位」那几位先按旧样画，整段落定才翻运行蓝；
           「在位」的那几位则立刻翻（它本来就在席上，没什么「还没到」）。 */
        const canSpot = typeof handle.spot === 'function';
        const hasTargets = ok && Array.isArray(targets) && targets.length > 0;
        if (hasTargets && canSpot) handle.spot(targets, { hold: true });
        /* 有目标的时候，扫描和太极都不在这儿收：交给盘去收 ——
           等落点有着落、真要开演了才收。结果回来到开演之间那几百毫秒，
           扫描继续扫，看着像「还在找」，比干等着强。 */
        if (!hasTargets || !canSpot) {
          if (typeof handle.scanStop === 'function') handle.scanStop();
          if (typeof handle.workStop === 'function') handle.workStop();
        }
        /* 派不成：太极外圈红闪几下，别让人以为它还在转 */
        if (!ok && typeof handle.failFlash === 'function') handle.failFlash(2400);
      }, []);
      /* 精炼成功：框已经收起，用盘上那枚小提示说一句「进去了」 */
      const onRefineDone = useCallback((ok) => {
        if (!ok) return;
        setTip({ kind: 'entry', x: 480, y: 380, title: t('refineOk') });
        setTimeout(() => setTip(null), 2400);
      }, [t]);
      /* 精炼：只让太极外圈闪琥珀色那口气 —— 不推开，没有东西离开盘心 */
      const onRefineBusy = useCallback((on) => {
        const handle = diskHandle.current;
        if (!handle) return;
        if (on) {
          if (typeof handle.workStart === 'function') handle.workStart('refine');
          if (typeof handle.refineStart === 'function') handle.refineStart();
        } else {
          if (typeof handle.refineStop === 'function') handle.refineStop();
          if (typeof handle.workStop === 'function') handle.workStop();
        }
      }, []);

      const onMenu = useCallback((payload, point) => {
        if (payload.kind === 'workspace') {
          /* 右键：不另写一套，直接开宿主那份工作区菜单
             （重命名 / 在文件夹显示 / 删除工作区） */
          const ws = wsOfQuadrant(payload.id);
          if (ws && typeof props.openWorkspaceMenu === 'function') props.openWorkspaceMenu(ws, point);
          return;
        }
        if (typeof props.onMenu !== 'function') return;
        if (payload.kind === 'session') {
          const row = byId[payload.id];
          if (row) props.onMenu(row, point);
          return;
        }
        if (payload.kind === 'trigram') {
          const members = visibleRows.filter((row) => payload.ids.indexOf(row.id) >= 0);
          members.sort((left, right) => rankOf(left) - rankOf(right) || (right.updatedAt || 0) - (left.updatedAt || 0));
          if (members.length > 0) props.onMenu(members[0], point);
        }
      }, [byId, visibleRows, rankOf, props, wsOfQuadrant]);

      /* 靠右、靠下时把浮层翻到另一侧，再整体收进视口 —— 和设置里那块浮层同一个做法 */
      const tipStyle = (() => {
        if (tip === null) return null;
        const w = 280, h = 96, gap = 14;
        const vw = typeof window !== 'undefined' ? (window.innerWidth || 1280) : 1280;
        const vh = typeof window !== 'undefined' ? (window.innerHeight || 800) : 800;
        let left = tip.x + gap;
        let top = tip.y + 16;
        if (left + w > vw - 8) left = Math.max(8, tip.x - w - gap);
        if (top + h > vh - 8) top = Math.max(8, tip.y - h - 16);
        return { left: left + 'px', top: top + 'px' };
      })();
      const tipNode = tip === null ? null : h('div', {
        className: 'dsh-wb-tip',
        style: tipStyle,
      },
        h('div', { className: 'dsh-wb-tip-title' }, tip.title),
        tip.kind === 'session' || (tip.kind === 'trigram' && tip.workspace !== '')
          ? h('div', { className: 'dsh-wb-tip-row' }, tip.workspace, h('span', { className: 'dsh-wb-tip-sep' }), tip.status)
          : null,
        tip.kind === 'trigram' && tip.count > 1
          ? h('div', { className: 'dsh-wb-tip-row' }, interpolate(t('seatCount'), { n: tip.count }))
          : null,
        tip.kind === 'trigram' && tip.names.length > 0
          ? h('div', { className: 'dsh-wb-tip-list' }, tip.names.join(' · '))
          : null,

        tip.kind === 'workspace'
          ? h('div', { className: 'dsh-wb-tip-row' }, tip.hint)
          : null,
      );

      return h('div', { className: 'dsh-wb' },
        h('div', { className: 'dsh-wb-body' },
          h(DiskBoard, {
            rows: diskSessions,
            searchRows,
            tools,
            labels,
            workspaces: workspaces.map((ws) => ({ name: ws.name, quadrant: quadOverrideOf(ws) || ws.quadrant })),
            onHover,
            onLeave,
            onPick,
            onMenu,
            onHandle: (handle) => { diskHandle.current = handle; },
            t,
          }),
        ),
        tipNode,
        sheet === 'dispatch'
          ? h(DispatcherDialog, {
              t,
              restore: dialogRestore,
              dropAfter: dispatchDropNow(),
              onClose: () => { setSheet(null); setDialogRestore(null); },
              onDispatchStart,
              onDispatchEnd,
              onRestore: onDispatchFail,
              onNeedConfirm: (next) => {
                /* 挂起期间盘不转：这一单还一个字都没投，扫描没有理由继续扫。
                   点「确认派出」时 onStart 会把它接回来。 */
                const handle = diskHandle.current;
                if (handle && typeof handle.scanStop === 'function') handle.scanStop();
                if (handle && typeof handle.workStop === 'function') handle.workStop();
                setConfirmPlan(next);
                setSheet('confirm');
              },
              onMissing: (message) => {
                setSheet(null);
                setDialogRestore(null);
                if (typeof onDispatchEnd === 'function') onDispatchEnd(false);
                setTip({ kind: 'entry', x: 480, y: 380, title: message });
              },
            })
          : null,
        sheet === 'confirm' && confirmPlan !== null
          ? h(ConfirmSheet, {
              t,
              planId: confirmPlan.planId,
              plan: confirmPlan.plan,
              onStart: onDispatchStart,
              onClose: () => { setSheet(null); setConfirmPlan(null); },
              /* 点完「确认派出」就照常演「找到了」：和直接派完那条路一样 */
              onDone: (ok, targets) => {
                setSheet(null);
                setConfirmPlan(null);
                const canSpot = diskHandle.current && typeof diskHandle.current.spot === 'function';
                const hasTargets = ok && Array.isArray(targets) && targets.length > 0;
                if (hasTargets && canSpot) diskHandle.current.spot(targets, { hold: true });
                if (!hasTargets || !canSpot) {
                  if (diskHandle.current && typeof diskHandle.current.scanStop === 'function') diskHandle.current.scanStop();
                  if (diskHandle.current && typeof diskHandle.current.workStop === 'function') diskHandle.current.workStop();
                }
              },
            })
          : null,
        sheet === 'refine'
          ? h(RefineDialog, {
              t,
              restore: refineRestore,
              onBusy: onRefineBusy,
              onDone: onRefineDone,
              onRestore: (text, message) => {
                setRefineRestore({ text, error: message });
                setSheet('refine');
              },
              onClose: () => { setSheet(null); setRefineRestore(null); },
            })
          : null,
        sheet === 'rules'
          ? h(RulesSheet, { t, onClose: () => setSheet(null) })
          : null,
        sheet === 'log'
          ? h(LogSheet, { t, onClose: () => setSheet(null) })
          : null,
      );
    }
    // -------------------------------------------------------------------- style

    const CSS = `
.dsh-wb {
  --wb-mono: ui-monospace, SFMono-Regular, "JetBrains Mono", "Cascadia Code", Consolas, monospace;
  --wb-line: color-mix(in oklab, var(--dsw-alias-border-l1) 88%, transparent);
  position: relative;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  overflow: hidden;
}
.dsh-wb * { box-sizing: border-box; }

/* ---- bagua disk seat ---- */
.dsh-wb-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: calc(10px + var(--dsh-frame-top-clearance, 0px)) 12px 10px;
  box-sizing: border-box;
}
.dsh-wb-disk { position: relative; flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; width: 100%; }
.dsh-wb-disk-host { flex: 1; min-width: 0; min-height: 420px; height: 100%; }

/* 派活对话框 */
/* 派活输入框：一张大卡，上面写字，下面一排胶囊控件，右下圆形发送。
   留白比上一版松一倍：字 14px / 行高 22，输入区起高 108px。 */
.dsh-wb-dlg.is-composer {
  width: min(640px, 100%);
  padding: 18px 18px 14px;
  gap: 8px;
  border-radius: 20px;
}
.dsh-wb-cz { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.dsh-wb-cz-text {
  width: 100%; min-height: 120px; max-height: 42vh;
  padding: 0 2px; margin: 0;
  border: 0; outline: none; resize: none;
  background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 14px; line-height: 22px;
  overflow-y: auto;
}
.dsh-wb-cz-text::placeholder { color: color-mix(in oklab, var(--dsw-alias-label-secondary) 76%, transparent); }
.dsh-wb-cz-shots { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.dsh-wb-cz-shot { position: relative; width: 60px; height: 60px; border-radius: 11px; overflow: hidden;
  border: 1px solid var(--wb-line); background: var(--dsw-alias-bg-layer-1, transparent); }
.dsh-wb-cz-shot img { display: block; width: 100%; height: 100%; object-fit: cover; cursor: zoom-in;
  transition: transform .2s ease; }
.dsh-wb-cz-shot:hover img { transform: scale(1.05); }
.dsh-wb-cz-shot button { position: absolute; top: 3px; right: 3px; display: flex; align-items: center;
  justify-content: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%;
  background: color-mix(in oklab, var(--dsw-alias-label-primary) 58%, transparent);
  color: var(--dsw-alias-bg-base); font-size: 11px; line-height: 1; cursor: pointer;
  opacity: 0; transition: opacity .16s ease; }
.dsh-wb-cz-shot:hover button, .dsh-wb-cz-shot button:focus-visible { opacity: 1; }
.dsh-wb-cz-count { color: var(--dsw-alias-label-secondary); font-size: 11.5px; font-variant-numeric: tabular-nums; }

/* 底栏：加号、四枚胶囊、发送 */
.dsh-wb-cz-bar { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dsh-wb-cz-ib {
  flex: 0 0 auto;
  display: inline-flex; align-items: center; justify-content: center;
  width: 30px; height: 30px; padding: 0;
  border: 0; border-radius: 50%;
  background: color-mix(in oklab, var(--dsw-alias-label-primary) 7%, transparent);
  color: var(--dsw-alias-label-secondary);
  cursor: pointer; transition: background .16s ease, color .16s ease;
}
.dsh-wb-cz-ib:hover {
  background: color-mix(in oklab, var(--dsw-alias-label-primary) 13%, transparent);
  color: var(--dsw-alias-label-primary);
}
.dsh-wb-cz-pill {
  flex: 0 1 auto; min-width: 0;
  display: inline-flex; align-items: center; gap: 6px;
  height: 30px; padding: 0 8px 0 0;
  border: 0; border-radius: 10px;
  background: color-mix(in oklab, var(--dsw-alias-label-primary) 7%, transparent);
  color: var(--dsw-alias-label-secondary);
  font: inherit; cursor: pointer;
  transition: background .16s ease, color .16s ease;
}
.dsh-wb-cz-pill:hover {
  background: color-mix(in oklab, var(--dsw-alias-label-primary) 13%, transparent);
  color: var(--dsw-alias-label-primary);
}
.dsh-wb-cz-pill.is-set {
  color: var(--dsw-alias-brand-primary, #6E97F0);
  background: color-mix(in oklab, var(--dsw-alias-brand-primary, #6E97F0) 12%, transparent);
}
.dsh-wb-cz-ic {
  flex: 0 0 auto; margin-left: 9px;
  color: color-mix(in oklab, var(--dsw-alias-label-primary) 60%, transparent);
}
.dsh-wb-cz-pill.is-set .dsh-wb-cz-ic { color: inherit; }
.dsh-wb-cz-pv {
  min-width: 0; max-width: 150px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: 13px;
}
.dsh-wb-cz-pill.is-model .dsh-wb-cz-pv { max-width: 176px; }
.dsh-wb-cz-caret { flex: 0 0 auto; opacity: .62; }
.dsh-wb-cz-hint {
  flex: 1 1 auto; min-width: 0; padding-left: 2px;
  color: var(--dsw-alias-label-secondary); font-size: 12px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* 自绘下拉：圆角、hover、选中打勾，全在自家样式里 */
.dsh-wb-menu {
  position: fixed; z-index: 3; overflow-y: auto;
  padding: 5px; border-radius: 12px;
  border: 1px solid var(--wb-line);
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-base));
  -webkit-backdrop-filter: blur(20px) saturate(1.3);
  backdrop-filter: blur(20px) saturate(1.3);
  box-shadow: 0 16px 40px rgba(18, 22, 36, .18), 0 2px 6px rgba(18, 22, 36, .06);
  animation: wb-menu-in .12s ease-out;
}
@keyframes wb-menu-in {
  from { opacity: 0; transform: translateY(3px); }
  to { opacity: 1; transform: none; }
}
.dsh-wb-menu-item {
  display: flex; align-items: center; gap: 6px; width: 100%;
  height: 30px; padding: 0 8px;
  border: 0; border-radius: 8px; background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit; font-size: 13px; text-align: left; cursor: pointer;
}
.dsh-wb-menu-item:hover {
  background: color-mix(in oklab, var(--dsw-alias-label-primary) 7%, transparent);
}
.dsh-wb-menu-item.is-muted { color: var(--dsw-alias-label-secondary); }
.dsh-wb-menu-item.is-on { color: var(--dsw-alias-brand-primary, #6E97F0); font-weight: 500; }
.dsh-wb-menu-label {
  flex: 1 1 auto; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dsh-wb-menu-check { flex: 0 0 auto; color: var(--dsw-alias-brand-primary, #6E97F0); }
.dsh-wb-menu-badge {
  flex: 0 0 auto; height: 16px; line-height: 16px; padding: 0 5px;
  border-radius: 5px; font-size: 10px; letter-spacing: .02em;
  color: var(--dsw-alias-label-secondary);
  background: color-mix(in oklab, var(--dsw-alias-label-primary) 9%, transparent);
}
.dsh-wb-menu-group {
  padding: 7px 8px 3px;
  font-size: 11px; color: var(--dsw-alias-label-secondary);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dsh-wb-menu-note {
  padding: 8px; font-size: 11.5px; line-height: 17px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-wb-cz-send {
  flex: 0 0 auto; margin-left: auto;
  display: inline-flex; align-items: center; justify-content: center;
  width: 34px; height: 34px; padding: 0;
  border: 0; border-radius: 50%;
  background: var(--dsw-alias-brand-primary, #6E97F0);
  color: #fff; cursor: pointer;
  box-shadow: 0 4px 12px color-mix(in oklab, var(--dsw-alias-brand-primary, #6E97F0) 30%, transparent);
  transition: transform .16s ease, box-shadow .16s ease, background .16s ease, color .16s ease;
}
.dsh-wb-cz-send:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 7px 18px color-mix(in oklab, var(--dsw-alias-brand-primary, #6E97F0) 38%, transparent);
}
.dsh-wb-cz-send:active:not(:disabled) { transform: translateY(0); }
.dsh-wb-cz-send:disabled {
  background: color-mix(in oklab, var(--dsw-alias-label-primary) 10%, transparent);
  color: var(--dsw-alias-label-secondary);
  box-shadow: none; cursor: default;
}
.dsh-wb-cz-spin {
  width: 13px; height: 13px; border-radius: 50%;
  border: 2px solid color-mix(in oklab, currentColor 28%, transparent);
  border-top-color: currentColor;
  animation: wb-cz-spin .8s linear infinite;
}
@keyframes wb-cz-spin { to { transform: rotate(360deg); } }
/* 原图预览：铺满遮罩，点一下回输入框 */
.dsh-wb-zoom {
  position: fixed; inset: 0; z-index: 4;
  display: flex; align-items: center; justify-content: center;
  padding: 32px; background: color-mix(in oklab, #000 68%, transparent);
  cursor: zoom-out; backdrop-filter: blur(2px);
}
.dsh-wb-zoom img { max-width: 100%; max-height: 100%; border-radius: 12px; box-shadow: var(--dsw-elevation-prominent); }
.dsh-wb-mask.is-over .dsh-wb-dlg.is-composer {
  outline: 2px dashed var(--dsw-alias-brand-primary, #6E97F0);
  outline-offset: 3px;
}
.dsh-wb-mask {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: color-mix(in oklab, var(--dsw-alias-label-primary) 26%, transparent);
}
.dsh-wb-dlg {
  width: min(460px, 100%);
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  border-radius: var(--dsw-radius-lg, 12px);
  /* 与宿主菜单/弹窗同一套：菜单色 + 背景滤镜 + elevation，且无描边 */
  border: 0;
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-base));
  -webkit-backdrop-filter: blur(18px) saturate(1.35);
  backdrop-filter: blur(18px) saturate(1.35);
  box-shadow: var(--dsw-elevation-prominent);
}
.dsh-wb-dlg-title { font-size: 14px; font-weight: 500; }
.dsh-wb-dlg-text{
  width: 100%;
  box-sizing: border-box;
  border-radius: 8px;
  border: 1px solid var(--wb-line);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  padding: 7px 9px;
}
.dsh-wb-dlg-text { resize: vertical; min-height: 84px; line-height: 20px; }
.dsh-wb-dlg-text:focus-visible{ outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.dsh-wb-dlg-error { margin: 0; font-size: 12px; color: var(--dsw-alias-state-error-primary); }
.dsh-wb-dlg-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 2px; }
.dsh-wb-dlg-btn {
  height: 30px;
  padding: 0 14px;
  border-radius: 7px;
  border: 1px solid var(--wb-line);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.dsh-wb-dlg-btn:hover { border-color: var(--dsw-alias-border-l2); }
.dsh-wb-dlg-btn.is-primary {
  border-color: color-mix(in oklab, var(--dsw-alias-brand-primary) 45%, transparent);
  background: color-mix(in oklab, var(--dsw-alias-brand-primary) 12%, transparent);
  color: var(--dsw-alias-brand-primary);
}
.dsh-wb-dlg-btn:disabled { opacity: 0.5; cursor: default; }
.dsh-wb-dlg-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }

/* 派发规矩 / 派发记录 / 精炼：同一张纸，宽一些，正文自己滚 */
.dsh-wb-dlg.is-wide { width: min(620px, 100%); }
.dsh-wb-dlg-head { display: flex; align-items: center; gap: 10px; }
.dsh-wb-dlg-head .dsh-wb-dlg-title { flex: 1 1 auto; min-width: 0; }
.dsh-wb-dlg-x {
  flex: 0 0 auto; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 6px;
  background: transparent; color: var(--dsw-alias-label-secondary);
  font-size: 15px; line-height: 1; cursor: pointer;
}
.dsh-wb-dlg-x:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-border-l1); }
.dsh-wb-dlg-note { margin: 0; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dsh-wb-dlg-hint { margin: -4px 0 0; font-size: 11.5px; color: var(--dsw-alias-label-secondary); opacity: .82; }
.dsh-wb-sheet-text { font-family: var(--wb-mono); font-size: 12.5px; line-height: 1.85; min-height: 184px; }
.dsh-wb-sheet-text.is-tall { min-height: 340px; }
.dsh-wb-sheet-body {
  max-height: 56vh; overflow: auto; padding: 12px 14px; border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--wb-line);
  font-family: var(--wb-mono); font-size: 12.5px; line-height: 1.85;
  white-space: pre-wrap; word-break: break-word;
}
.dsh-wb-log { display: flex; flex-direction: column; max-height: 56vh; overflow: auto; margin: 0 -4px; }
.dsh-wb-log-item { display: flex; flex-direction: column; gap: 3px; padding: 10px 4px; border-bottom: 1px solid var(--wb-line); }
.dsh-wb-log-item:last-child { border-bottom: 0; }
.dsh-wb-log-top { display: flex; align-items: baseline; gap: 8px; }
.dsh-wb-log-t { flex: 0 0 auto; font-size: 11px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.dsh-wb-log-said { flex: 1 1 auto; min-width: 0; font-size: 13px; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.dsh-wb-log-reply { font-size: 12px; line-height: 1.55; color: var(--dsw-alias-label-secondary); white-space: pre-line; overflow-wrap: anywhere; }

/* 悬停浮层 */
.dsh-wb-tip {
  position: fixed;
  z-index: 60;
  max-width: 280px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--wb-line);
  background: color-mix(in oklab, var(--dsw-alias-bg-base) 92%, transparent);
  /* 半透明必须配滤镜，否则底下的字会透上来 */
  -webkit-backdrop-filter: blur(10px) saturate(1.2);
  backdrop-filter: blur(10px) saturate(1.2);
  box-shadow: 0 8px 24px color-mix(in oklab, var(--dsw-alias-label-primary) 12%, transparent);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 17px;
  pointer-events: none;
}
.dsh-wb-tip-title { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-wb-tip-row { display: flex; align-items: center; gap: 6px; margin-top: 3px; color: var(--dsw-alias-label-secondary); }
.dsh-wb-tip-sep { width: 1px; height: 9px; background: var(--wb-line); }
.dsh-wb-tip-list { margin-top: 2px; color: var(--dsw-alias-label-secondary); opacity: 0.9; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-wb-disk-error {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 8px;
  margin: 0;
  text-align: center;
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary);
}
.dsh-wb-error { margin: 12px 0 0; color: var(--dsw-alias-state-error-primary); }
.dsh-wb-crash { align-items: center; justify-content: center; }
.dsh-wb-crash-body {
  max-width: 720px;
  padding: 18px 20px;
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));
  border: 1px solid var(--wb-line);
  box-shadow: var(--dsw-elevation-prominent);
}
.dsh-wb-crash-title { margin: 0 0 8px; font-size: 14px; font-weight: 600; color: var(--dsw-alias-state-error-primary); }
.dsh-wb-crash-text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font: 12px/1.6 ui-monospace, Consolas, monospace;
  color: var(--dsw-alias-label-secondary);
}

/* ---- frame status bar ---- */
/* 主题里没有「运行蓝」这一档。这个蓝是盘自己的语义色（运行中），
   只在这一处定义，别处一律 var(--dsh-wb-live)。 */
.dsh-wb-bar { --dsh-wb-live: #6E97F0;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 12px;
  box-sizing: border-box;
  height: 30px;
  padding: 0 10px;
  border-top: 1px solid color-mix(in oklab, var(--dsw-alias-border-l1) 75%, transparent);
  background: color-mix(in oklab, var(--dsw-alias-bg-layer-1) 45%, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 1;
}
.dsh-wb-bar-zone { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }
.dsh-wb-bar-zone.is-start { justify-self: start; }
.dsh-wb-bar-zone.is-end { justify-self: end; }
.dsh-wb-bar-home {
  justify-self: center;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-width: 120px;
  height: 24px;
  padding: 0 18px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
}
.dsh-wb-bar-home:hover {
  background: var(--dsw-alias-bg-layer-2);
  border-color: color-mix(in oklab, var(--dsw-alias-border-l1) 70%, transparent);
  color: var(--dsw-alias-label-primary);
}
.dsh-wb-bar-home:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.dsh-wb-bar-home[aria-current='page'] { color: var(--dsw-alias-brand-primary); cursor: default; }
.dsh-wb-bar-home-label { white-space: nowrap; }
.dsh-wb-bar-stat { display: inline-flex; align-items: center; gap: 5px; }
.dsh-wb-bar-stat b {
  font-family: var(--wb-mono);
  font-variant-numeric: tabular-nums;
  font-weight: 500;
  font-size: 10.5px;
  letter-spacing: 0.05em;
  color: var(--dsw-alias-label-primary);
}
.dsh-wb-bar-sep { width: 1px; height: 9px; background: color-mix(in oklab, var(--dsw-alias-border-l1) 80%, transparent); }
.dsh-wb-bar-dot { width: 5px; height: 5px; border-radius: 1px; transform: rotate(45deg); background: currentColor; opacity: 0.55; }
.dsh-wb-bar-dot.is-live { background: var(--dsh-wb-live); opacity: 1; }
.dsh-wb-bar-dot.is-total { background: var(--dsw-alias-label-primary); opacity: 0.7; }
.dsh-wb-bar-dot.is-wait { background: var(--dsw-alias-state-warn-primary); opacity: 1; }
.dsh-wb-bar-term {
  font-family: var(--wb-mono);
  font-size: 10.5px;
  letter-spacing: 0.08em;
  color: var(--dsw-alias-label-secondary);
}
/* 回盘叠化：旧页淡出并失焦，新页从虚到实。
   只作用在浏览器自己拍的快照上（View Transition），与面板挂没挂上无关。
   时长与模糊半径由 client.js 写在根节点的自定义属性上，这里只读。 */
html[data-wb-dissolve='on']::view-transition-old(root) {
  animation: wb-dissolve-out var(--wb-dissolve-ms, 1800ms) ease-in-out both;
}
html[data-wb-dissolve='on']::view-transition-new(root) {
  animation: wb-dissolve-in var(--wb-dissolve-ms, 1800ms) ease-in-out both;
}
@keyframes wb-dissolve-out {
  from { opacity: 1; filter: blur(0px); }
  to   { opacity: 0; filter: blur(var(--wb-dissolve-blur, 5px)); }
}
@keyframes wb-dissolve-in {
  from { opacity: 0; filter: blur(var(--wb-dissolve-blur, 5px)); }
  to   { opacity: 1; filter: blur(0px); }
}
/* 旧的纸浸遮罩：面板一卸载就挂不上（hasEl:false），已由 View Transition 取代 */
.dsh-wb-ink {
  position: fixed;
  inset: 0;
  z-index: 2147482000;
  pointer-events: none;
}
.dsh-wb-bar-clock {
  font-family: var(--wb-mono);
  font-variant-numeric: tabular-nums;
  font-size: 10.5px;
  letter-spacing: 0.06em;
}
/* 窄了先撤「年号节气」，再窄就只留计数 —— 一行说明是这条底栏的底线。
   （原来每条 @media 前面多了一行没带上花括号的残句，解析器把整块吞了。） */
@media (max-width: 780px){
  .dsh-wb-bar-zone.is-start { display: none; }
}
@media (max-width: 620px){
  .dsh-wb-bar-stat, .dsh-wb-bar-sep, .dsh-wb-bar-clock { display: none; }
}
`;

    // -------------------------------------------------------------------- apply

    function dictFor(localeId) {
      return String(localeId || '').toLowerCase().indexOf('zh') === 0 ? ZH : EN;
    }

    function apply(ctx) {
      const localeId = (() => {
        try {
          const snapshot = ctx.locale.getLocale();
          const value = snapshot && (snapshot.id || snapshot.active || snapshot.locale);
          return value ? String(value) : 'zh';
        } catch (error) {
          return 'zh';
        }
      })();

      ctx.effect(() => {
        const disposeZh = ctx.locale.register(NS, 'zh', ZH);
        const disposeEn = ctx.locale.register(NS, 'en', EN);
        return () => {
          disposeZh();
          disposeEn();
        };
      }, 'workbench: locale');

      const t = ctx.locale.bind(NS);
      const translate = (key) => {
        try {
          const value = t(key);
          if (typeof value === 'string' && value !== '') return value;
        } catch (error) {
          /* 回退到本地字典 */
        }
        const dict = dictFor(localeId);
        return dict[key] !== undefined ? dict[key] : key;
      };

      ctx.effect(() => {
        const style = document.createElement('style');
        style.id = 'dsh-workbench-style';
        style.dataset.workbench = '';
        style.textContent = CSS;
        document.head.appendChild(style);
        return () => style.remove();
      }, 'workbench: styles');

      /* 回盘这件事不能再靠猜。每一次判断都写一行给宿主，出问题时看一眼就知道卡在哪。 */
      const reportIdle = (entry) => {
        try {
          fetch('/workbench/log', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(entry),
            keepalive: true,
          }).catch(() => {});
        } catch (error) {
          /* 记日志失败不影响回盘 */
        }
      };

      /* ── 侧栏掉行观察器（只读）───────────────────────────────
         会话文件完好、也没被归档，却从侧栏消失，只可能是三种之一：
         被归档、被从列表里摘掉（byId 没了）、被当成空白会话藏起来。
         这里把「掉了哪一条、掉的那一刻它长什么样」写一行给宿主，
         事后直接对账，不用猜。不订阅任何写入，不改任何状态。 */
      ctx.effect(() => {
        const pick = (key) => {
          try {
            return ctx.get(key);
          } catch (error) {
            return undefined;
          }
        };
        const sessions = pick('sessions');
        const list = sessions && sessions.list;
        if (!list || typeof list.getSnapshot !== 'function') return undefined;
        const ui = pick('uiWorkspace');

        const archivedSet = () => {
          try {
            const snap = ui && ui.workspaces && ui.workspaces.list
              ? ui.workspaces.list.getSnapshot()
              : null;
            return new Set((snap && snap.archivedSessionIds) || []);
          } catch (error) {
            return new Set();
          }
        };
        const currentId = () => {
          try {
            const one = ui && ui.selection ? ui.selection.getSnapshot() : null;
            return one && typeof one.sessionId === 'string' ? one.sessionId : '';
          } catch (error) {
            return '';
          }
        };

        let prevIds = null;
        let prevDom = -1;

        /* 订阅在插件隔离里收不到后续变更（实测只触发了一次），所以改成轮询。
           除了列表本身，同时数一下侧栏真实画出来的会话行（data-row-key="session:…"），
           两边对不上就说明是「界面的锅」而不是列表的锅。 */
        /* 面板一卸载观察器就没了，而「点侧栏会话」正好会让面板卸载 ——
           所以除了在场时轮询，还把上一次的名单落进 localStorage；下次挂载
           先跟它对账，面板关着的那段时间掉的行也跑不掉。 */
        const SIDE_KEY = 'dsh-wb-side-v1';
        const readSaved = () => {
          try {
            const raw = window.localStorage.getItem(SIDE_KEY);
            if (!raw) return null;
            const one = JSON.parse(raw);
            return one && Array.isArray(one.ids) ? one : null;
          } catch (error) {
            return null;
          }
        };
        const writeSaved = (ids, rows, arch) => {
          try {
            window.localStorage.setItem(SIDE_KEY, JSON.stringify({
              at: Date.now(),
              ids,
              rows,
              arch,
            }));
          } catch (error) {
            /* 存不下就算了，只影响跨挂载对比 */
          }
        };
        const shapeOf = (row) => (row === undefined || row === null ? null : {
          title: String(row.displayTitle || row.title || '').slice(0, 40),
          cwd: String(row.cwd || '').slice(0, 90),
          blank: row.blank === true,
          origin: String(row.origin || ''),
          running: row.running === true,
        });

        /* 挂载即对账：上一次记的名单里，有哪些这次没了 */
        const reconcileSaved = (snap, arch) => {
          const saved = readSaved();
          if (saved === null) return;
          const now = new Set(Array.isArray(snap && snap.ids) ? snap.ids : Object.keys((snap && snap.byId) || {}));
          /* 列表还没加载完就别下结论，也不覆盖旧基准 */
          if (now.size === 0) return;
          const archived = archivedSet();
          const gone = saved.ids.filter((id) => !now.has(id));
          const stillThere = gone.filter((id) => !archived.has(id));
          if (stillThere.length > 0) {
            reportIdle({
              kind: 'side',
              note: 'gone-while-closed',
              since: saved.at,
              before: saved.ids.length,
              after: now.size,
              archBefore: saved.arch,
              arch,
              rows: stillThere.slice(0, 8).map((id) => ({
                id,
                row: (saved.rows && saved.rows[id]) || null,
                archived: archived.has(id),
              })),
            });
          }
        };

        const sample = () => {
          const snap = typeof list.getSnapshot === 'function' ? list.getSnapshot() : null;
          const ids = Array.isArray(snap && snap.ids) ? snap.ids : Object.keys((snap && snap.byId) || {});
          const next = new Set(ids);
          const dom = document.querySelectorAll('[data-row-key^="session:"]').length;
          const wsSnap = (() => {
            try {
              return ui && ui.workspaces ? ui.workspaces.list.getSnapshot() : null;
            } catch (error) {
              return null;
            }
          })();
          const ws = wsSnap && Array.isArray(wsSnap.items) ? wsSnap.items.length : -1;
          const arch = wsSnap && Array.isArray(wsSnap.archivedSessionIds)
            ? wsSnap.archivedSessionIds.length
            : -1;

          if (prevIds === null) {
            /* 第一次采样：先跟上次挂载记下的名单对账，再立新基准 */
            reconcileSaved(snap, arch);
            reportIdle({
              kind: 'side', note: 'baseline',
              count: next.size, dom, ws, arch, cur: currentId(),
            });
            prevIds = next;
            prevDom = dom;
            if (next.size === 0) return;
            const savedNow = {};
            const byId0 = (snap && snap.byId) || {};
            ids.forEach((id) => {
              const shaped = shapeOf(byId0[id]);
              if (shaped !== null) savedNow[id] = shaped;
            });
            writeSaved(ids, savedNow, arch);
            return;
          }

          const gone = [];
          prevIds.forEach((id) => {
            if (!next.has(id)) gone.push(id);
          });
          const moved = gone.length > 0 || next.size !== prevIds.size || dom !== prevDom;
          if (moved) {
            const byId = (snap && snap.byId) || {};
            const archived = archivedSet();
            const cur = currentId();
            const rows = gone.slice(0, 8).map((id) => ({
              id,
              row: shapeOf(byId[id]),
              archived: archived.has(id),
              current: id === cur,
            }));
            reportIdle({
              kind: 'side',
              note: gone.length > 0 ? 'gone' : 'count',
              before: prevIds.size,
              after: next.size,
              dom,
              ws,
              arch,
              cur,
              rows,
            });
            const savedNow = {};
            ids.forEach((id) => {
              const shaped = shapeOf(byId[id]);
              if (shaped !== null) savedNow[id] = shaped;
            });
            writeSaved(ids, savedNow, arch);
          }
          prevIds = next;
          prevDom = dom;
        };

        const timer = setInterval(() => {
          try {
            sample();
          } catch (error) {
            /* 一次采样失败不影响下一次 */
          }
        }, 400);

        /* 宿主主动说「这条没了」是另一条线索：它走的是 api-session/removed，
           客户端收到就把它从列表里摘掉。和上面「行变少」对上，就能分清是
           宿主发的还是界面自己丢的。 */
        let offRemoved = null;
        let offAdded = null;
        try {
          const remote = ctx.remote && typeof ctx.remote.$on === 'function'
            ? ctx.remote
            : (typeof ctx.get === 'function' ? ctx.get('remote') : undefined);
          if (remote && typeof remote.$on === 'function') {
            offRemoved = remote.$on('api-session/removed', (sessionId) => {
              reportIdle({ kind: 'side', note: 'host-removed', id: String(sessionId || '') });
            });
            /* 回来的那条：是宿主推回来的，还是 refresh 拉回来的，看这里 */
            offAdded = remote.$on('api-session/added', (summary) => {
              const id = String((summary && (summary.sessionId || summary.id)) || '');
              if (id === '') return;
              reportIdle({
                kind: 'side',
                note: 'host-added',
                id,
                title: String((summary && summary.title) || '').slice(0, 40),
                blank: summary && summary.blank === true,
              });
            });
          }
        } catch (error) {
          /* 订阅不上就只靠行数变化 */
        }

        return () => {
          try {
            clearInterval(timer);
          } catch (error) {
            /* 忽略 */
          }
          try {
            if (typeof offRemoved === 'function') offRemoved();
          } catch (error) {
            /* 忽略 */
          }
          try {
            if (typeof offAdded === 'function') offAdded();
          } catch (error) {
            /* 忽略 */
          }
        };
      }, 'workbench: sidebar watch');

      /* 布局自己的账本：比翻 DOM 可靠 */
      const activePanelFromStore = () => {
        try {
          const info = ctx.layout.panelInfo;
          if (info && typeof info.getSnapshot === 'function') {
            const snapshot = info.getSnapshot();
            if (snapshot && typeof snapshot === 'object' && 'activePanelId' in snapshot) {
              /* 宿主约定：null 就是「正在看一条会话」，不是「不知道」 */
              return { known: true, id: snapshot.activePanelId };
            }
          }
        } catch (error) {
          /* 没有这个字段就退回 DOM 判断 */
        }
        return { known: false, id: null };
      };
      /**
       * 点侧栏入口时，命中这个入口就先让出主位。
       *
       * 必须走捕获相：宿主的 onClick 在冒泡里，等它跑完面板已经挂上了，
       * 那时再动宿主状态就是「面板执行期出错」，槽位的 SlotErrorBoundary 会
       * 把这块面板永久换成空白（见 run.mjs 第十节）。
       */
      const releaseOnEntryClick = (label) => {
        const handler = (event) => {
          const target = event.target;
          if (!target || typeof target.closest !== 'function') return;
          const row = target.closest('button, [role="button"], [role="tab"], a');
          if (!row) return;
          const text = (row.getAttribute('aria-label') || row.textContent || '').trim();
          if (!text.includes(label)) return;
          releaseMainSession();
        };
        document.addEventListener('click', handler, true);
        return () => document.removeEventListener('click', handler, true);
      };

      const openWorkbench = () => {
        /* 先离开会话，再露盘：顺序反了，宿主会认为你还看着那条会话。 */
        releaseMainSession();
        try {
          ctx.layout.selectPanel(PANEL_ID);
        } catch (error) {
          console.error('workbench: could not select the panel', error);
        }
      };

      /* 快捷键：在哪儿按都能回八卦盘（默认 Alt+↑）。
         与素材架（media-shelf）同一种写法：exports.inject 里带 shortcuts，
         apply 里直接 ctx.shortcuts.register；注册成败各记一行到 _idle.jsonl。 */
      ctx.effect(() => {
        const note = (body) => {
          try {
            fetch('/workbench/log', {
              method: 'POST', headers: { 'content-type': 'application/json' }, keepalive: true,
              body: JSON.stringify({ kind: 'shortcut', ...body }),
            }).catch(() => {});
          } catch (error) { /* 写日志失败不影响 */ }
        };
        try {
          const off = ctx.shortcuts.register({
            id: 'workbench.open',
            label: () => translate('shortcutShow'),
            aliases: ['八卦盘', 'workbench', '回八卦盘'],
            /* 桌面版 Windows / macOS 的默认用 Alt+↑；桌面 Linux 和网页版的检查把
               方向键列为保留键，改用 Ctrl+Shift+G 兜底（要 Alt+↑ 可直接在设置里改）。 */
            defaults: {
              'desktop:macos': { code: 'ArrowUp', modifiers: ['alt'] },
              'desktop:windows': { code: 'ArrowUp', modifiers: ['alt'] },
              'desktop:linux': { code: 'KeyG', modifiers: ['primary', 'shift'] },
              'web:macos': { code: 'KeyG', modifiers: ['primary', 'shift'] },
              'web:windows': { code: 'KeyG', modifiers: ['primary', 'shift'] },
            },
            regions: ['page', 'editable'],
            modals: [],
            resolve: () => ({ status: 'handled', run: () => openWorkbench() }),
          });
          note({ note: 'registered' });
          return off;
        } catch (error) {
          note({ note: 'failed', message: String(error && error.message ? error.message : error) });
          console.warn('workbench: shortcut registration failed', error);
          return undefined;
        }
      }, 'workbench: shortcut');
      /* ── 停手一会儿，自己走回盘上 ──
         不是打断什么，是把「没人管」的那段时间收回来：会话跑它的，
         你人不在，盘替你守着。动一下鼠标、敲一下键，就重新计时。
         切换用叠化（见下面的 dissolveTo）：旧页淡出并失焦，新页从虚到实，
         看到的是两张画在化，不是啪地一闪。
         只在不在盘上的时候动；已经在盘上，就什么也不做。 */
      /* 停手多久自己切回去：设置盘「易字」里调，存同一份设置（switchSec，秒）。
         默认十秒；读不到或写坏了就退回默认，不让它把自动回盘弄哑。 */
      const IDLE_FALLBACK = 10 * 1000;
      const idleMsNow = () => {
        try {
          const raw = window.localStorage.getItem('dsh-wb-settings-v1');
          if (!raw) return IDLE_FALLBACK;
          const saved = JSON.parse(raw);
          /* 设置盘里关掉「自动回盘」：不再自己切回去 */
          if (saved && saved.autoReturn === false) return Infinity;
          const sec = saved && Number(saved.switchSec);
          if (Number.isFinite(sec) && sec >= 3 && sec <= 600) return sec * 1000;
        } catch (error) {}
        return IDLE_FALLBACK;
      };
      let idleAt = Date.now();
      let dissolving = false;
      let dissolvingAt = 0;
      /* 一次叠化最多该活这么久；超了就是动画帧没回来，强收。
         比叠化本身长一截：它得容得下「等面板挂上 + 动画 + 兜底」整条链。 */
      const DISSOLVE_MAX = 4600;
      /* 盘在不在眼前：面板若还挂着但已不占地方，也算不在 */
      const onBoard = () => {
        /* activePanelFromStore 现在回的是 { known, id }：known 为真才信它，
           否则退回看盒子 —— 之前这里按字符串比，永远比不中，
           于是在盘上也会「自动切回」一下，看着像刷新。 */
        const panel = activePanelFromStore();
        if (panel && panel.known) return panel.id === PANEL_ID;
        const el = document.querySelector('.dsh-wb');
        if (!el) return false;
        /* 面板有可能「留在 DOM 里、只是不显示」。光看有没有盒子会误判成「人在盘上」，
           于是永远不往回跳。再看一眼它是不是真看得见。 */
        if (typeof el.checkVisibility === 'function') {
          try {
            if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
          } catch (error) {
            /* 不认参数，退回只看盒子 */
          }
        }
        return el.getClientRects().length > 0;
      };
      /* 换页：交给浏览器自己的 View Transition。
         旧页会被拍成一张快照留在最上面，新页在底下挂好，两张一起化 ——
         旧页一边淡出一边失焦，新页从虚到实。
         为什么不用自建遮罩：遮罩只能挂在面板自己身上，而回盘时面板还没挂上
         （_idle.jsonl 里每次都是 hasEl:false），挂不上就只能硬切。快照由浏览器拍，
         与面板在不在无关。模糊只作用在一张静态图上，比实时模糊两页便宜得多。 */
      const DISSOLVE_MS = 1800;
      const DISSOLVE_BLUR = '5px';
      /* React 换页是异步的：要等新面板真的挂上再让浏览器拍新页，否则拍到的还是旧页。
         这里踩过一个坑：不能用 requestAnimationFrame 等 —— 过渡进行中渲染是被压住的，
         rAF 可能一直不回来，回调永不 resolve，浏览器四秒后判「DOM update 超时」把过渡掐掉，
         结果就是硬切（日志里 ms:3000 reason:timeout 那一串）。
         改用 MutationObserver 盯 DOM，加一条定时器封顶：与渲染无关，DOM 一挂上就放行。 */
      const waitForPanel = (wantBoard) => new Promise((resolve) => {
        let done = false;
        let cap = null;
        const release = () => {
          if (done) return;
          done = true;
          if (cap !== null) clearTimeout(cap);
          try { observer.disconnect(); } catch (error) {}
          resolve();
        };
        const check = () => {
          const el = document.querySelector('.dsh-wb');
          const present = Boolean(el) && el.getClientRects().length > 0;
          if (present === wantBoard) release();
        };
        const observer = new MutationObserver(check);
        try {
          observer.observe(document.body, { childList: true, subtree: true });
        } catch (error) {
          /* 盯不上就只靠下面那条定时器 */
        }
        cap = setTimeout(release, 260);
        check();
      });

      const dissolveTo = (select, wantBoard = true) => {
        if (dissolving) return;
        dissolving = true;
        dissolvingAt = Date.now();

        const commit = () => {
          let error = null;
          releaseMainSession();
          try { select(); } catch (cause) {
            error = String(cause && cause.message ? cause.message : cause);
            console.error('workbench: dissolve select failed', cause);
          }
          reportIdle({ kind: 'select', error, declared: activePanelFromStore() });
          /* 半秒后对一次账：到底跳没跳 */
          setTimeout(() => {
            const node = document.querySelector('.dsh-wb');
            reportIdle({
              kind: 'after',
              declared: activePanelFromStore(),
              hasEl: Boolean(node),
              visible: node && typeof node.checkVisibility === 'function'
                ? node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
                : null,
              rects: node ? node.getClientRects().length : 0,
            });
          }, 500);
        };

        /* 不支持、或者用户自己要求少动效：直接切，别拿动画绑住人 */
        const reduce = (() => {
          try {
            return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          } catch (error) {
            return false;
          }
        })();
        /* 窗口被挡住或最小化时不起过渡：那一刻没人看得见，
           而 Chromium 对不可见的文档会把过渡当场掐掉（只留一条 rejected 的 finished）。 */
        const hidden = document.visibilityState !== 'visible';
        if (typeof document.startViewTransition !== 'function' || reduce || hidden) {
          commit();
          dissolving = false;
          if (hidden) reportIdle({ kind: 'dissolve', ms: 0, reason: 'hidden' });
          return;
        }

        const root = document.documentElement;
        root.dataset.wbDissolve = 'on';
        root.style.setProperty('--wb-dissolve-ms', DISSOLVE_MS + 'ms');
        root.style.setProperty('--wb-dissolve-blur', DISSOLVE_BLUR);

        const started = performance.now();
        let settled = false;
        let safety = null;
        let dropTouch = null;
        let transition = null;

        const finish = (reason) => {
          if (settled) return;
          settled = true;
          if (safety !== null) { clearTimeout(safety); safety = null; }
          if (dropTouch !== null) { clearTimeout(dropTouch); dropTouch = null; }
          window.removeEventListener('pointerdown', cutShort, true);
          window.removeEventListener('keydown', cutShort, true);
          delete root.dataset.wbDissolve;
          dissolving = false;
          /* 记一笔实际耗时：换机器、换分辨率之后能直接看出跑没跑满帧 */
          reportIdle({
            kind: 'dissolve',
            ms: Math.round(performance.now() - started),
            reason: reason,
            visibility: document.visibilityState,
            focused: typeof document.hasFocus === 'function' ? document.hasFocus() : null,
          });
        };
        /* 人回来了：一碰就把动画收尾，不让人对着半张画等满 1.8 秒 */
        const cutShort = () => {
          try { transition.skipTransition(); } catch (error) {}
          finish('touch');
        };

        try {
          transition = document.startViewTransition(async () => {
            commit();
            await waitForPanel(wantBoard);
          });
        } catch (error) {
          /* 起不来（已有别的过渡在跑之类）：退回直接切，别把回盘弄哑 */
          console.error('workbench: view transition unavailable', error);
          commit();
          delete root.dataset.wbDissolve;
          dissolving = false;
          reportIdle({
            kind: 'dissolve',
            ms: 0,
            reason: 'unavailable',
            message: String(error && error.message ? error.message : error),
          });
          return;
        }
        /* finished 正常结束才算跑完；被掐掉时 updateCallbackDone 先 reject ——
           两条都接住，否则 dissolving 会一直挂着，回盘从此失灵。
           （后台窗口的定时器会被节流到一分钟一次，不能只靠兜底定时器。） */
        /* 过渡一就绪就问一句：我们那两条 CSS 到底吃上了没有。
           读到 1.8s 说明选择器命中；读到 0.09s/0.21s 就是被浏览器默认样式顶掉了。 */
        transition.ready.then(() => {
          let cssDuration = '';
          try {
            cssDuration = getComputedStyle(
              document.documentElement,
              '::view-transition-old(root)',
            ).animationDuration;
          } catch (error) {
            cssDuration = 'n/a';
          }
          reportIdle({ kind: 'dissolve-ready', cssDuration });
        }, () => {});
        transition.finished.then(() => finish('finished'), () => finish('aborted'));
        transition.updateCallbackDone.then(() => {}, () => finish('aborted'));
        /* 兜底：窗口被挡住时动画帧不跑，别让 dissolving 一直挂着把回盘弄哑 */
        safety = setTimeout(() => { finish('timeout'); }, DISSOLVE_MS + 1200);
        window.addEventListener('pointerdown', cutShort, true);
        window.addEventListener('keydown', cutShort, true);
        dropTouch = setTimeout(() => {
          window.removeEventListener('pointerdown', cutShort, true);
          window.removeEventListener('keydown', cutShort, true);
        }, DISSOLVE_MS + 100);
      };

      /* 当前打开的是哪条会话：宿主没给现成字段，就多试几个，取到就停。 */
      const readPath = (obj, keys) => {
        if (!obj) return '';
        for (const key of keys) {
          let value = obj;
          for (const part of key.split('.')) {
            value = value === null || value === undefined ? null : value[part];
            if (value === null) break;
          }
          if (value !== null && value !== undefined && value !== '') return String(value);
        }
        return '';
      };
      const currentSessionId = () => {
        /* 宿主自己的判据：主视图抓住的那条会话（retainedBy.mainView > 0）。
           sessions 是正牌客户端服务（别的内置插件也这么声明），取不到就当作没有。 */
        try {
          const sessions = ctx.sessions || null;
          const list = sessions && sessions.list && typeof sessions.list.getSnapshot === 'function'
            ? sessions.list.getSnapshot()
            : null;
          const byId = list && list.byId;
          if (byId) {
            for (const key of Object.keys(byId)) {
              const row = byId[key];
              const retained = row && row.retainedBy ? (row.retainedBy.mainView || 0) : 0;
              if (retained > 0) return String(row.id || key);
            }
          }
        } catch (error) {}
        try {
          const info = ctx.layout && ctx.layout.panelInfo;
          const snap = info && typeof info.getSnapshot === 'function' ? info.getSnapshot() : null;
          const found = readPath(snap, ['sessionId', 'activeSessionId', 'currentSessionId', 'session.id', 'current.id']);
          if (found) return found;
        } catch (error) {}
        try {
          const found = readPath(ctx.uiSession, ['currentSessionId', 'sessionId', 'current.id', 'currentSession.id']);
          if (found) return found;
        } catch (error) {}
        try {
          const found = readPath(ctx.sessions, ['currentSessionId', 'current.id', 'currentSession.id']);
          if (found) return found;
        } catch (error) {}
        try {
          const found = readPath(ctx.uiWorkspace, ['currentSessionId', 'currentSession.id', 'session.id']);
          if (found) return found;
        } catch (error) {}
        return '';
      };

      /* 从哪儿切回来的：会话面板落到那一条会话，功能面板落到它在盘上的入口 */
      const originOf = (panel) => {
        if (!panel || panel.known !== true) return null;
        if (panel.id === PANEL_ID) return null;
        if (panel.id === null) {
          /* 会话：标在它那一卦上 */
          const sessionId = currentSessionId();
          return sessionId === '' ? null : { kind: 'session', id: sessionId };
        }
        return { kind: 'panel', id: String(panel.id) };
      };

      /* 人一离开八卦盘，来处就没意义了：立刻清掉（不是等下次自动切回）。
         面板选中态是宿主的一个 store，能订阅就订阅，不能就靠下面那二十秒一次的兜底。 */
      const watchLeavingBoard = () => {
        const info = ctx.layout && ctx.layout.panelInfo;
        if (!info || typeof info.subscribe !== 'function') return null;
        try {
          const off = info.subscribe(() => {
            if (ORIGIN === null) return;
            const panel = activePanelFromStore();
            if (!panel || !panel.known || panel.id !== PANEL_ID) setOrigin(null);
          });
          return () => { try { off(); } catch (error) {} };
        } catch (error) {
          return null;
        }
      };
      const offLeaving = watchLeavingBoard();
      if (offLeaving) ctx.effect(() => offLeaving, 'workbench: clear origin on leave');
      /* 订阅拿不到时的兜底：一秒看一眼，人不在盘上就把来处作废。
         只在有标记时才看一眼，平时不做事。 */
      const originClock = setInterval(() => {
        if (ORIGIN === null) return;
        const panel = activePanelFromStore();
        if (!panel || !panel.known || panel.id !== PANEL_ID) setOrigin(null);
      }, 1000);
      ctx.effect(() => () => clearInterval(originClock), 'workbench: origin clock');

      const idleTick = () => {
        /* 叠化卡住（rAF 没回来）就放它走，否则「自动回盘」会从此失灵 */
        if (dissolving && Date.now() - dissolvingAt > DISSOLVE_MAX) dissolving = false;
        if (dissolving) return;
        const idleMs = idleMsNow();
        if (Date.now() - idleAt < idleMs) return;
        const idleFor = Math.round((Date.now() - idleAt) / 1000);
        /* 窗口被别的应用挡住、或整个最小化，都收不到鼠标键盘 ——
           那本来就算「没操作」。故不查可见性，到点就走。 */
        if (onBoard()) { idleAt = Date.now(); return; }
        idleAt = Date.now();
        const el = document.querySelector('.dsh-wb');
        reportIdle({
          kind: 'jump',
          declared: activePanelFromStore(),
          hasEl: Boolean(el),
          visible: el && typeof el.checkVisibility === 'function'
            ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
            : null,
          rects: el ? el.getClientRects().length : 0,
          idleFor: idleFor,
        });
        /* 先把来处记下来再切：盘一挂上就按它标 */
        const fromPanel = activePanelFromStore();
        const origin = originOf(fromPanel);
        setOrigin(origin);
        reportIdle({
          kind: 'origin',
          known: fromPanel.known,
          from: fromPanel.id,
          origin: origin,
          sessionId: currentSessionId(),
        });
        dissolveTo(() => ctx.layout.selectPanel(PANEL_ID));
      };
      const idleCleanups = [];
      const bump = () => { idleAt = Date.now(); };
      for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) {
        window.addEventListener(type, bump, { passive: true });
        idleCleanups.push(() => window.removeEventListener(type, bump));
      }
      const idleClock = setInterval(idleTick, 2000);
      idleCleanups.push(() => clearInterval(idleClock));
      ctx.effect(() => () => { for (const off of idleCleanups) off(); }, 'workbench: idle');

      ctx.effect(() => releaseOnEntryClick(translate('panel')), 'workbench: release on entry');

      /* 槽位装配、异步回调里炸的错不经过面板的错误边界，只能挂在这儿听。 */
      ctx.effect(() => {
        const send = (payload) => {
          try {
            fetch('/workbench/log', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              keepalive: true,
              body: JSON.stringify(payload),
            }).catch(() => {});
          } catch (error) {
            /* 记不上就算了 */
          }
        };
        const onError = (event) => {
          const error = event && event.error;
          /* 把「在哪个文件、第几行」一并记下：语法错没有栈，只有这条线索 */
          send({
            at: Date.now(),
            kind: 'window-error',
            message: String((event && event.message) || (error && error.message) || ''),
            file: String((event && event.filename) || ''),
            line: (event && event.lineno) || 0,
            col: (event && event.colno) || 0,
            stack: String((error && error.stack) || '').slice(0, 1500),
          });
        };
        const onRejection = (event) => {
          const reason = event && event.reason;
          send({
            at: Date.now(),
            kind: 'unhandled-rejection',
            message: String((reason && reason.message) || reason || ''),
            stack: String((reason && reason.stack) || '').slice(0, 1500),
          });
        };
        window.addEventListener('error', onError);
        window.addEventListener('unhandledrejection', onRejection);
        return () => {
          window.removeEventListener('error', onError);
          window.removeEventListener('unhandledrejection', onRejection);
        };
      }, 'workbench: error probe');

      const openSession = (sessionId) => {
        ctx.uiWorkspace.openSession(sessionId);
      };

      const openPanel = (panelId) => {
        try {
          ctx.layout.selectPanel(panelId);
          return true;
        } catch (error) {
          console.error('workbench: could not open the panel', panelId, error);
          return false;
        }
      };

      /**
       * Open the shipped session menu (pin / rename / fork / Session ID / archive) at a
       * viewport point. Those contributions are registered by the workspace plugin, so the
       * board reuses the exact sidebar behaviour instead of re-implementing it.
       */
      const openSessionMenu = (row, point) => {
        let service;
        try {
          service = ctx.get('contextMenus');
        } catch (error) {
          service = undefined;
        }
        if (!service || typeof service.open !== 'function') return false;
        try {
          service.open({ kind: 'session', value: { sessionId: row.id, displayTitle: displayTitle(row) } }, point);
          return true;
        } catch (error) {
          console.error('workbench: could not open the session menu', error);
          return false;
        }
      };

      /** 在一个工作区里新开会话（宿主自己的入口，跟侧边栏那颗加号一样）。 */
      const startSessionInWorkspace = (workspaceId) => {
        try {
          ctx.uiWorkspace.startSession(workspaceId);
          return true;
        } catch (error) {
          console.error('workbench: could not start a session', error);
          return false;
        }
      };

      /**
       * 开 DSH 自己的设置（不是这块盘的设置 —— 盘设置是右下那枚「易」印）。
       *
       * 框架没有公开「开设置」的方法，但快捷键注册表里有 settings.open 这一条，
       * 它的 resolve 就是设置壳自己的 actions.open()。请它代跑，等于替你按了 Ctrl+, ：
       * 不点 DOM、不猜文案、也不依赖侧栏长成什么样。
       * 万一那条命令还没注册（刚启动、设置面尚未就绪），退一步去点侧栏那枚「更多」里的设置项。
       */
      const openDshSettings = () => {
        let shortcuts;
        try {
          shortcuts = ctx.get('shortcuts');
        } catch (error) {
          shortcuts = undefined;
        }
        const registry = shortcuts ? shortcuts.registry : undefined;
        const catalog = shortcuts ? shortcuts.catalog : undefined;
        let ready = false;
        try {
          ready = !!(catalog && typeof catalog.getSnapshot === 'function'
            && catalog.getSnapshot().some((row) => row && row.id === 'settings.open'));
        } catch (error) {
          ready = false;
        }
        if (registry !== undefined && typeof registry.invoke === 'function' && ready) {
          try {
            registry.invoke('settings.open', { region: 'page', modal: null, target: null });
            return true;
          } catch (error) {
            console.warn('workbench: could not open the DSH settings', error);
          }
        }
        return clickDshSettings();
      };

      openHostSettings = openDshSettings;

      /**
       * 退路：侧栏底部那枚「更多」是个 aria-haspopup="menu" 的按钮，
       * 它的菜单第一项就是设置。只在上面那条路走不通时才用。
       * @returns 有没有点到（点不到就算了，不弹任何东西）。
       */
      const clickDshSettings = () => {
        if (typeof document === 'undefined') return false;
        let launcher = null;
        for (const node of document.querySelectorAll('button[aria-haspopup="menu"]')) {
          const box = node.getBoundingClientRect();
          if (box.width <= 0 || box.height <= 0) continue;
          /* 侧栏在左边、在底部：取最靠下的那枚，别取到会话里的右键菜单钮 */
          if (launcher === null || box.top > launcher.box.top) launcher = { node, box };
        }
        if (launcher === null) return false;
        launcher.node.click();
        let tries = 0;
        const pick = () => {
          const items = [...document.querySelectorAll('[role="menuitem"]')];
          const hit = items.find((node) => /设置|設定|Settings/iu.test(node.textContent || '')) || items[0];
          if (hit === undefined) {
            if (++tries < 20) window.setTimeout(pick, 30);
            return;
          }
          hit.click();
        };
        window.setTimeout(pick, 30);
        return true;
      };

      /**
       * 开宿主那份工作区菜单：重命名 / 在文件夹显示 / 删除工作区。
       * 不自己画一套 —— 画出来也跟侧边栏那个不一样，还会绕过它的确认流程。
       */
      const openWorkspaceMenu = (ws, point) => {
        if (!ws || !ws.id) return false;
        let service;
        try {
          service = ctx.get('contextMenus');
        } catch (error) {
          service = undefined;
        }
        if (!service || typeof service.open !== 'function') return false;
        try {
          service.open({
            kind: 'workspace',
            value: { workspaceId: ws.id, path: ws.path || '', displayTitle: ws.name },
          }, point);
          return true;
        } catch (error) {
          console.error('workbench: could not open the workspace menu', error);
          return false;
        }
      };

      /**
       * 放掉宿主那份「当前会话」引用（retainedBy.mainView）。
       *
       * 只为让宿主的未读判定生效：盘挡在前面时，那条会话不该还算「你正在看着」。
       * 只放引用、不碰 selection —— clearMain() 会顺手把 `dsh.sessions.current`
       * 清空，那会连「下次启动回到哪条会话」一起丢掉。
       */
      const releaseMainSession = () => {
        const workspaceUi = ctx.uiWorkspace;
        if (!workspaceUi) return false;
        try {
          const reference = workspaceUi.mainReference;
          if (reference !== undefined && reference !== null && typeof reference.release === 'function') {
            workspaceUi.mainReference = undefined;
            reference.release();
            return true;
          }
        } catch (error) {
          console.error('workbench: could not release the main session', error);
        }
        return false;
      };

      const labelOf = (label) => {
        if (typeof label === 'function') {
          try {
            const value = label();
            if (typeof value === 'string' && value !== '') return value;
          } catch (error) {
            /* 忽略标签函数失败 */
          }
        }
        return typeof label === 'string' ? label : '';
      };

      /** The same seats the sidebar lists, minus this panel, in their declared order. */
      const listPanels = () => {
        let entries = [];
        try {
          entries = ctx.slots.entries('sidebar.panellist');
        } catch (error) {
          return [];
        }
        return entries
          .map((entry) => ({
            id: entry && entry.options ? entry.options.id : undefined,
            order: entry && entry.options && Number.isFinite(entry.options.order) ? entry.options.order : 0,
            label: labelOf(entry && entry.options ? entry.options.label : undefined),
            icon: entry && typeof entry.component === 'function' ? entry.component : null,
          }))
          .filter((item) =>
            typeof item.id === 'string'
            && item.id !== ''
            && item.id !== PANEL_ID
            // `__`-prefixed ids and empty labels are internal sentinels other plugins
            // register to poke the sidebar's projection; they render nothing there.
            && item.id.indexOf('__') !== 0
            && item.label !== '',
          )
          .sort((a, b) => a.order - b.order)
          .map((item) => ({ id: item.id, label: item.label, icon: item.icon }));
      };

      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 5,
          locale: NS,
          label: () => translate('panel'),
        }, SidebarIcon),
      );

      ctx.slots.inject('main', () =>
        ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: () => ({
            t: translate,
            openSession,
            openPanel,
            listPanels,
            onMenu: openSessionMenu,
            startSession: startSessionInWorkspace,
            openWorkspaceMenu,
          }),
        }, WorkbenchRoot),
      );

      // The frame's bottom row is the only structural seat that stays on screen when
      // the sidebar is collapsed, and it is a real layout row, not an overlay.
      ctx.slots.inject('shell.bottom', () =>
        ctx.slots.register({
          name: 'shell.bottom',
          id: 'workbench.statusbar',
          order: 20,
          locale: NS,
          inject: () => ({ t: translate, open: openWorkbench, listPanels }),
        }, FrameStatusBar),
      );

      /* ── 重启之后：面板照旧，侧栏收着 ──
         面板这件事宿主本来不记账（activePanelId 只在内存里，初值 null），
         所以「在哪块面板上关的，起来还在哪块」得由这块盘替它记一笔：
         变了就写进 localStorage；回到会话界面（null）就把键清掉，表示不必恢复。

         侧栏则一定要收：布局是「刷新即重置」的，展开的 280 会横在前面挡着盘。

         两件事都只在本次启动做一次 —— sessionStorage 记着，改代码热重载时
         不会把用户刚展开的侧栏又折回去，也不会把正在看的东西切走。 */
      const LAST_PANEL_KEY = 'dsh-wb-last-panel-v1';
      /* 启动时「恢复上次面板」做完没有。做完之前不记账，
         否则刚起来那一帧的 null 会把上一次的记录抹掉。 */
      let panelSettled = false;
      /* 这一趟没能把盘放回来（宿主起得慢、面板还没注册）。
         这种「没恢复成」不能当成「用户就是在会话页」—— 那会把记录抹掉，
         从此每次启动都停在会话页，再也回不来。 */
      let bootUnresolved = false;

      ctx.effect(() => {
        const BOOT_KEY = 'dsh-wb-boot-v1';
        let seen = false;
        try { seen = window.sessionStorage.getItem(BOOT_KEY) === '1'; } catch (error) { seen = false; }
        let fresh = true;
        try { fresh = window.performance.now() < 3000; } catch (error) { fresh = false; }
        if (!seen || fresh) {
          try { window.sessionStorage.setItem(BOOT_KEY, '1'); } catch (error) { /* 无痕：照做一次 */ }
        }

        /* 侧栏现在有多宽：折叠是 0（Windows 原生标题栏）或 56（那条窄轨），
           展开是 264～420。认框架自己那份三栏 grid —— 它的第二列是 minmax，
           这个特征别处没有，比顺着按钮往上爬可靠。 */
        const sidebarWidth = () => {
          let nodes = [];
          try { nodes = document.querySelectorAll('[style*="grid-template-columns"]'); } catch (error) { return null; }
          for (let i = 0; i < nodes.length; i++) {
            const cols = (nodes[i].style && nodes[i].style.gridTemplateColumns) || '';
            if (cols.indexOf('minmax') < 0) continue;
            const first = parseFloat(cols);
            if (Number.isFinite(first)) return first;
          }
          return null;
        };

        let waited = 0;
        let folded = 0;
        let restored = false;
        /* 恢复的耐心：以前是 16 轮 × 150ms ≈ 2.4 秒。冷启动时宿主常常还没把
           面板注册好（要读工作区、拉会话列表），2.4 秒很容易不够 —— 一不够就
           会走下面那条「放手」，把「上次在哪块面板」抹掉。现在给到 60 轮 ≈ 9 秒。 */
        const RESTORE_TRIES = 60;
        const boot = () => {
          waited += 1;

          /* 一、把上次那块面板放回来。面板还没注册时 selectPanel 会抛，
                所以放在这个重试环里试，而不是一次性调用。 */
          if (!restored) {
            let last = null;
            try { last = window.localStorage.getItem(LAST_PANEL_KEY); } catch (error) { last = null; }
            if (!last) restored = true;               /* 上次就是会话界面，不必动 */
            else {
              try {
                ctx.layout.selectPanel(last);
                restored = true;
              } catch (error) {
                /* 面板没注册：可能刚起来还没好，也可能那个插件已经卸了。
                   先当没注册继续等；等到次数用完就放手，但记下「这趟没恢复成」——
                   别让「没恢复成」被当成「用户想在会话页」。 */
                if (waited >= RESTORE_TRIES) { restored = true; bootUnresolved = true; }
              }
            }
          }

          /* 二、收侧栏 */
          const width = sidebarWidth();
          const finish = () => {
            /* 面板还没恢复成功就再等一轮 —— 刚起来时 main 槽常常还空着 */
            if (!restored && waited < RESTORE_TRIES) { setTimeout(boot, 150); return; }
            panelSettled = true;
          };
          if (width === null) {
            if (waited < RESTORE_TRIES) setTimeout(boot, 150);
            else panelSettled = true;
            return;
          }
          if (width > 120 && folded < 2) {
            folded += 1;
            try { ctx.layout.toggleSidebar(); } catch (error) {
              console.error('workbench: could not collapse the sidebar', error);
            }
            /* 收完再量一眼：宿主在启动瞬间会重排一次，头一次翻可能被冲掉。
               只许补一次，绝不会来回翻。 */
            setTimeout(boot, 220);
            return;
          }
          finish();
        };

        if (!seen || fresh) {
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(boot, 40));
          else setTimeout(boot, 60);
        } else {
          /* 本次页面已经启动过了（热重载）：不恢复、不收，但记账要放开 */
          panelSettled = true;
        }

        /* 万一重试环被什么打断，等得比上面那圈更久一点再放开记账，别让它永远不记 */
        const guard = setTimeout(() => { panelSettled = true; }, 12000);
        return () => { try { clearTimeout(guard); } catch (error) {} };
      }, 'workbench: boot, panel and sidebar');

      /* 记住当前面板。只在启动恢复做完之后开始写，否则会把旧记录抹掉。 */
      ctx.effect(() => {
        let lastSaved;
        const remember = () => {
          if (!panelSettled) return;
          const here = activePanelFromStore();
          if (!here.known) return;
          /* 这趟启动没能把盘放回来、而且人现在也没进盘：
             不能拿这一下当「他想留在会话页」，否则记录被抹掉，下次启动又回不来。
             等他自己点进盘一次（`activePanelId` 变成面板）再恢复正常记账。 */
          if (bootUnresolved) {
            if (here.id === null) return;
            bootUnresolved = false;
          }
          const next = here.id === null ? '' : String(here.id);
          if (next === lastSaved) return;             /* 同值不重复落盘 */
          lastSaved = next;
          try {
            if (next === '') window.localStorage.removeItem(LAST_PANEL_KEY);
            else window.localStorage.setItem(LAST_PANEL_KEY, next);
          } catch (error) { /* 存不了就下次回会话界面，不影响用 */ }
        };
        const info = ctx.layout && ctx.layout.panelInfo;
        let stop = null;
        if (info && typeof info.subscribe === 'function') {
          try { stop = info.subscribe(remember); } catch (error) { stop = null; }
        }
        if (typeof stop !== 'function') {
          const timer = setInterval(remember, 1000);
          stop = () => clearInterval(timer);
        }
        return () => { try { if (typeof stop === 'function') stop(); } catch (error) {} };
      }, 'workbench: remember the panel');
    }

    return {
      inject: ['slots', 'locale', 'layout', 'uiWorkspace', 'sessions', 'shortcuts'],
      apply,
    };
  },
});