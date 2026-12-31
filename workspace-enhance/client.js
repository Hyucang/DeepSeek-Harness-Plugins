/**
 * Workspace Enhance — Client half。
 *
 * 三件事：
 *  1) 把「主入口新会话」的默认工作区换成「小任务」；
 *  2) 把会话列表对外暴露的 cwd 换成该会话真实的工作目录，
 *     让宿主自带的「在文件夹显示」直接定位到会话子目录；
 *  3) 会话菜单里加一项「删除会话」，交给 Host 真正删除。
 *
 * 第 2 项改列表而不是拦 RPC：宿主读 `useSessions(s => s.byId[id].cwd)`，
 * 改这里等于改源头；而 `openWorkspacePath` 的请求体没有会话号，Host 拦到也分不清是谁。
 * `ctx.get('sessions')` 返回原始实例，`list` 是普通对象，patch `set` 有效；
 * 不能改 `getSnapshot`，`projectList()` 内部拿它当 previousById。
 */
window.__ModuleLoader__.load({
  id: '@local/workspace-enhance',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const DELETE_ROUTE = '/workspace-enhance/delete';
    const CONFIG_ROUTE = '/workspace-enhance/config';
    const MODE_ROUTE = '/workspace-enhance/workspace-mode';

    const normalize = (value) => String(value ?? '').replace(/[\\/]+$/, '').toLowerCase();
    /* Host 半把配置好的小任务工作区通过 /config 下发，个人路径不进客户端代码。 */
    let smallTaskRoot = '';
    let smallTaskNormalized = '';
    /** 用户用右键菜单选过的文件夹模式；没选过时小任务默认「单独文件夹」，其余默认「共享文件夹」。 */
    let isolatedWorkspaceIds = new Set();
    let sharedWorkspaceIds = new Set();
    /** 图标重绘入口，由 uiWorkspace 作用域注册；切模式后调用。 */
    let paintFolderIcons = () => {};

    function setSmallTaskRoot(value) {
      const text = String(value ?? '').trim();
      if (text === '') return;
      smallTaskRoot = text;
      smallTaskNormalized = normalize(text);
    }

    function setWorkspaceModeState(mode, value) {
      if (!Array.isArray(value)) return;
      const ids = new Set(value.map(String));
      if (mode === 'isolated') isolatedWorkspaceIds = ids;
      else sharedWorkspaceIds = ids;
    }

    function workspaceModeOf(workspaceId, path) {
      const id = String(workspaceId ?? '');
      if (id !== '' && isolatedWorkspaceIds.has(id)) return 'isolated';
      if (id !== '' && sharedWorkspaceIds.has(id)) return 'shared';
      if (smallTaskNormalized !== '' && normalize(path) === smallTaskNormalized) return 'isolated';
      return 'shared';
    }

    /** 通过 Host 接口切换一个工作区的文件夹模式，成功后更新本地状态并重绘图标。 */
    async function setWorkspaceMode(workspaceId, mode) {
      const id = String(workspaceId ?? '');
      if (id === '') return;
      try {
        const response = await fetch(
          `${MODE_ROUTE}?workspace=${encodeURIComponent(id)}&mode=${encodeURIComponent(mode)}`,
          { headers: { 'x-dsh-client': '1' }, cache: 'no-store' },
        );
        const result = await response.json();
        if (!result?.ok) {
          window.alert(`设置文件夹模式失败：${result?.reason ?? '未知原因'}`);
          return;
        }
        setWorkspaceModeState('isolated', result.isolatedWorkspaceIds);
        setWorkspaceModeState('shared', result.sharedWorkspaceIds);
        paintFolderIcons();
      } catch (error) {
        console.warn('[workspace-enhance] 切换文件夹模式失败：', error);
        window.alert('设置文件夹模式失败，请重试。');
      }
    }

    /** 菜单行样式，类名前缀 we-，颜色只走主题 token。工作区图标的染色按 ID 动态生成，见下方。 */
    const STYLE_TEXT =
      '.we-menu-item{display:flex;align-items:center;gap:8px;width:100%;min-height:34px;' +
      'padding:6px 8px;border:0;border-radius:var(--dsw-radius-md);background:transparent;' +
      'color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;text-align:left;cursor:pointer}' +
      '.we-menu-item:hover{background:var(--dsw-alias-interactive-bg-hover)}' +
      '.we-menu-item:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:-2px}' +
      '.we-menu-item.we-danger{color:var(--dsw-alias-state-error-primary,#d92d20)}' +
      '.we-menu-item.we-danger:hover{background:var(--dsw-alias-state-error-bg,#fee4e2)}';

    /**
     * 工作区文件夹图标的染色规则：单独文件夹 = 红色，共享文件夹 = 蓝色。
     * 用 data-row-key 命中（稳定），不依赖会变的哈希类名；
     * color / fill / stroke 三种都写，兼容描边和填充两种画法。
     */
    function folderTintCss(workspaceId, color) {
      const row = `[data-row-key="workspace:${workspaceId}"]`;
      return (
        `${row} > span:first-child svg{color:${color} !important}` +
        `${row} > span:first-child svg path,` +
        `${row} > span:first-child svg rect{fill:${color} !important;stroke:${color} !important}`
      );
    }

    /** 在工作区列表里找「小任务」的 workspaceId。 */
    function findSmallTask(uiWorkspace) {
      if (smallTaskNormalized === '') return undefined;
      try {
        const snapshot = uiWorkspace?.workspaces?.list?.getSnapshot?.();
        const items = snapshot?.items ?? [];
        const hit = items.find((item) => normalize(item.path) === smallTaskNormalized);
        return hit?.workspaceId;
      } catch {
        return undefined;
      }
    }

    async function ensureSmallTaskWorkspace(uiWorkspace) {
      if (smallTaskRoot === '') return undefined;
      const existing = findSmallTask(uiWorkspace);
      if (existing !== undefined) return existing;
      try {
        const view = await uiWorkspace.workspaces.create({ path: smallTaskRoot });
        const id = view?.workspaceId;
        if (id !== undefined) console.log('[workspace-enhance] 已自动创建工作区', smallTaskRoot, '→', id);
        return id;
      } catch (error) {
        console.warn('[workspace-enhance] 自动创建工作区失败：', error);
        return undefined;
      }
    }

    /** real 是不是 root 的直接子目录。 */
    function isDirectChild(root, real) {
      const base = String(root).replace(/[\\/]+$/, '');
      const target = String(real);
      if (!target.toLowerCase().startsWith(base.toLowerCase() + '\\')) return false;
      const rest = target.slice(base.length + 1);
      return rest !== '' && !rest.includes('\\') && !rest.includes('/');
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const configReady = fetch(CONFIG_ROUTE, { headers: { accept: 'application/json' }, cache: 'no-store' })
          .then((response) => (response.ok ? response.json() : null))
          .then((data) => {
            if (data && typeof data.smallTaskRoot === 'string') setSmallTaskRoot(data.smallTaskRoot);
            if (data) {
              setWorkspaceModeState('isolated', data.isolatedWorkspaceIds);
              setWorkspaceModeState('shared', data.sharedWorkspaceIds);
            }
          })
          .catch(() => {});
        /**
         * 当前主区域显示的会话 id。
         * 官方入口是 uiWorkspace.selection（持久化名 dsh.sessions.current）与
         * uiWorkspace.mainReference（主区域持有的会话引用）。archiveSession /
         * clearArchivedCurrent 内部就是读这两个字段判断「是不是当前会话」。
         *
         * 不再用隐形 slot 偷 props.sessionId：宿主调用
         * renderSlot('conversation.composer.dock', {}) 传的是空对象，
         * 组件永远拿不到 sessionId。
         */
        function currentSessionId() {
          const ui = ctx.get('uiWorkspace');
          const fromSelection = ui?.selection?.getSnapshot?.()?.sessionId;
          if (typeof fromSelection === 'string' && fromSelection !== '') return fromSelection;
          const fromReference = ui?.mainReference?.sessionId;
          return typeof fromReference === 'string' && fromReference !== '' ? fromReference : undefined;
        }

        /**
         * 主区域此刻是不是停在某块面板上（比如八卦盘），而不是一条会话。
         *
         * 宿主约定：layout.panelInfo 的 activePanelId 为 null 就是「正在看会话」，
         * 非 null 就是「正在看那块面板」。选择记录（ui.selection）不会随后者清空 ——
         * 它记的是「上次打开的是哪条会话」，在盘上根本看不出人在看盘。
         * 所以在盘上删会话时，凭 selection 会误判成「正在看它」，进而把人拽走。
         *
         * @returns {{known: boolean, id: (string|null|undefined)}}
         *   known 为假表示拿不到这个字段，退回原来的保守判断。
         */
        function panelState() {
          try {
            const info = ctx.layout && ctx.layout.panelInfo;
            if (info && typeof info.getSnapshot === 'function') {
              const snapshot = info.getSnapshot();
              if (snapshot && typeof snapshot === 'object' && 'activePanelId' in snapshot) {
                return { known: true, id: snapshot.activePanelId };
              }
            }
          } catch (error) {
            /* 没有这个字段就退回原来的判断 */
          }
          return { known: false, id: null };
        }

        /**
         * 删当前会话之前先切走主面板。
         * openSession 是同步方法，参数必须是 sessionId 字符串；传
         * { kind: 'session', sessionId } 会被 resolveTarget 当成子代理地址，
         * 取到 childSessionId === undefined 而直接抛错。
         * 没有别的会话可切时，用官方归档主会话的同一条收尾：clearMain()。
         */
        function moveAwayFrom(sessionId) {
          const ui = ctx.get('uiWorkspace');
          if (!ui) return false;
          const sessions = ctx.get('sessions');
          const snapshot = sessions?.list?.getSnapshot?.();
          const ids = Array.isArray(snapshot?.ids) ? snapshot.ids : Object.keys(snapshot?.byId ?? {});
          const archived = new Set(ui.workspaces?.list?.getSnapshot?.()?.archivedSessionIds ?? []);
          const candidate = ids.find((id) => {
            const row = snapshot?.byId?.[id];
            return id !== sessionId && row !== undefined && !archived.has(id) && row.origin !== 'subagent';
          });
          if (candidate !== undefined && typeof ui.openSession === 'function') {
            try {
              ui.openSession(candidate);
              if (ui.mainReference?.sessionId === candidate) return true;
            } catch (error) {
              console.warn('[workspace-enhance] 切换会话失败：', error);
            }
          }
          // 兜底：清掉主选择，释放旧引用。DSH 归档当前会话时做的就是这个动作。
          if (typeof ui.clearMain === 'function') {
            try {
              ui.clearMain();
              return true;
            } catch (error) {
              console.warn('[workspace-enhance] 清除主选择失败：', error);
            }
          }
          return false;
        }

        ctx.effect(() => {
          const tag = document.createElement('style');
          tag.dataset.workspaceEnhance = '';
          tag.textContent = STYLE_TEXT;
          document.head.appendChild(tag);
          return () => {
            tag.remove();
          };
        }, 'workspace-enhance: styles');

        // ── 删除会话 ──────────────────────────────────────────
        /** 删除一个会话（二次确认后交给 Host 执行）。 */
        async function deleteSession(sessionId, displayTitle) {
          // 先确认（取消时不会把用户莫名其妙切走），再同步切走，最后才发删除请求。
          // 顺序很关键：Host 在返回响应之前就会 emit api-session/removed，
          // Client 会把该会话标记为 removed；若主面板那时还持有它的引用，
          // 输入框就会停在「会话不可用」。
          const name = displayTitle || sessionId;
          if (!window.confirm(`确定删除会话「${name}」？删除后无法恢复。`)) return;

          /* 只有「主区域真的停在这条会话上」才需要先切走 ——
             不切的话，删完输入框会停在「会话不可用」。
             在面板上（八卦盘、任务板…）不需要切：人看的是面板，
             会话被删顶多是盘上少一格，把他拽到新会话页是没有道理的。
             ui.selection 在这里帮不上忙 —— 它记着上次打开的会话，
             哪怕人已经回了盘，它也不会清空。 */
          const panel = panelState();
          /* 只有拿到一个真面板 id 才算「人在面板上」。空串/拿不到都按「在看会话」处理，
             退回原来的保守做法 —— 宁可多切一次，也别让人停在一条已经删掉的会话上。 */
          const onPanel = panel.known && typeof panel.id === 'string' && panel.id !== '';
          if (!onPanel && currentSessionId() === sessionId && !moveAwayFrom(sessionId)) {
            window.alert('无法切换主面板，已取消删除，以免界面停在已删除的会话上。');
            return;
          }

          try {
            const response = await fetch(
              `${DELETE_ROUTE}?session=${encodeURIComponent(sessionId)}`,
              { headers: { 'x-dsh-client': '1' }, cache: 'no-store' },
            );
            const result = await response.json();
            if (result?.ok) {
              console.log('[workspace-enhance] 已删除会话', sessionId, result.removed);
              // 兜底：无论前面的判断有没有命中，主面板若仍指向已删会话，立刻清掉。
              // 放在 handleSessionRemoved 之前，避免旧引用被标记成 removed 后残留。
              // 人在面板上时不清 —— 那一下会把主区域从面板上摘下来，正是要避免的跳转。
              const ui = ctx.get('uiWorkspace');
              if (!onPanel && ui?.mainReference?.sessionId === sessionId && typeof ui.clearMain === 'function') {
                try {
                  ui.clearMain();
                } catch (error) {
                  console.warn('[workspace-enhance] 清除残留主面板失败：', error);
                }
              }
              // 让侧边栏立刻少一行：走 Client 自己的会话移除通道
              // （与 DSH 收到 api-session/removed 时调用的同一个方法），不重载页面。
              try {
                const sessions = ctx.get('sessions');
                const target = sessions && typeof sessions.handleSessionRemoved === 'function'
                  ? sessions
                  : sessions?.manager;
                if (target && typeof target.handleSessionRemoved === 'function') {
                  target.handleSessionRemoved(sessionId);
                } else {
                  console.warn('[workspace-enhance] 找不到会话移除入口，列表可能暂时不动');
                }
                // 重拉一次列表基线，清掉纯界面的陈旧行。
                // 注意：Host 的基线仍可能含那个尚未销毁的 live 实例，
                // 单靠 refresh() 反而会把它带回来，所以之后再压一次 removed；
                // 长期不复活由 Host 端的归档标记保证。
                if (sessions && typeof sessions.refresh === 'function') {
                  await sessions.refresh();
                  if (target && typeof target.handleSessionRemoved === 'function') {
                    target.handleSessionRemoved(sessionId);
                  }
                }
              } catch (error) {
                console.warn('[workspace-enhance] 列表移除失败：', error);
              }
              return;
            }
            if (result?.reason === 'running') {
              window.alert('该会话正在运行，请先停止任务再删除。');
              return;
            }
            if (result?.reason === 'release-failed') {
              window.alert('这条会话还被 DSH 占着（点开看过的会话会常驻内存），没能释放。请重启 DSH 后再删。');
              return;
            }
            if (result?.reason === 'log-locked') {
              window.alert('会话日志文件被占用，没能删掉。请重启 DSH 后再删。');
              return;
            }
            window.alert(`删除失败：${result?.reason ?? '未知原因'}${result?.detail ? `\n${result.detail}` : ''}`);
          } catch (error) {
            console.warn('[workspace-enhance] 删除请求失败：', error);
            window.alert('删除请求失败，请重试。');
          }
        }

        /** 会话菜单里的「删除会话」。 */
        function DeleteSessionMenuItem(props) {
          const { sessionId, displayTitle, useMenuOpenState } = props;
          const state = typeof useMenuOpenState === 'function' ? useMenuOpenState() : undefined;
          const setMenuOpen = typeof state?.[1] === 'function' ? state[1] : () => {};
          return h(
            'button',
            {
              type: 'button',
              className: 'we-menu-item we-danger',
              onClick: () => {
                setMenuOpen(false);
                deleteSession(sessionId, displayTitle);
              },
            },
            h(
              'svg',
              {
                viewBox: '0 0 16 16',
                width: 14,
                height: 14,
                'aria-hidden': true,
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 1.4,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
                style: { flex: 'none' },
              },
              h('path', { d: 'M2.6 4.4h10.8M6.2 4.4V3.2c0-.5.4-.9.9-.9h1.8c.5 0 .9.4.9.9v1.2M4.2 4.4l.6 8.2c0 .6.5 1 1 1h4.4c.5 0 1-.4 1-1l.6-8.2' }),
            ),
            h('span', null, '删除会话'),
          );
        }

        ctx.slots.inject('sidebar.workspaces.session.menu.item', () =>
          ctx.slots.register(
            {
              name: 'sidebar.workspaces.session.menu.item',
              id: 'workspace-enhance-delete',
              order: 470,
              inject: () => ({
                hooks: { menuOpenState: (_standard, state) => () => state },
              }),
            },
            DeleteSessionMenuItem,
          ),
        );

        // ── 默认工作区：主入口 / 快捷键 → 小任务 ──────────────
        ctx.inject(['uiWorkspace'], (scope) => {
          const uiWorkspace = scope.get('uiWorkspace');
          if (!uiWorkspace || typeof uiWorkspace.startSession !== 'function') {
            console.warn('[workspace-enhance] uiWorkspace 不可用，默认工作区未接管');
            return;
          }

          configReady.then(() => ensureSmallTaskWorkspace(uiWorkspace)).catch(() => {});

          scope.effect(() => {
            const original = uiWorkspace.startSession;
            const patched = function patchedStartSession(workspaceId, options) {
              if (workspaceId !== undefined) return original.call(this, workspaceId, options);
              const target = findSmallTask(uiWorkspace);
              if (target === undefined) return original.call(this, workspaceId, options);
              return original.call(this, target, options);
            };
            uiWorkspace.startSession = patched;
            return () => {
              if (uiWorkspace.startSession === patched) uiWorkspace.startSession = original;
            };
          }, 'workspace-enhance: default workspace');

          // 工作区文件夹图标按模式染色：单独文件夹红色、共享文件夹蓝色；列表或模式变化时重算。
          scope.effect(() => {
            const tag = document.createElement('style');
            tag.dataset.workspaceEnhanceFolder = '';
            document.head.appendChild(tag);

            let alive = true;
            const paint = () => {
              if (!alive) return;
              let css = '';
              try {
                const items = uiWorkspace.workspaces?.list?.getSnapshot?.()?.items ?? [];
                for (const item of items) {
                  const id = item?.workspaceId;
                  if (id === undefined || id === null) continue;
                  const color = workspaceModeOf(id, item.path) === 'isolated' ? '#d92d20' : '#1570ef';
                  css += folderTintCss(id, color);
                }
              } catch (error) {
                /* 拿不到列表时只保留空样式 */
              }
              tag.textContent = css;
            };
            paintFolderIcons = paint;
            paint();
            configReady.then(() => paint());

            let unsubscribe;
            try {
              unsubscribe = uiWorkspace.workspaces?.list?.subscribe?.(paint);
            } catch {
              /* 订阅不可用时只按启动时的状态染色 */
            }
            return () => {
              alive = false;
              if (paintFolderIcons === paint) paintFolderIcons = () => {};
              try {
                unsubscribe?.();
              } catch {
                /* 忽略 */
              }
              tag.remove();
            };
          }, 'workspace-enhance: folder tint');
        });

        // ── 工作区右键菜单：切换文件夹模式 ────────────────────
        ctx.inject(['contextMenus'], (scope) => {
          const contextMenus = typeof scope.get === 'function' ? scope.get('contextMenus') : scope.contextMenus;
          if (!contextMenus || typeof contextMenus.register !== 'function') {
            console.warn('[workspace-enhance] contextMenus 不可用，工作区右键菜单未启用');
            return;
          }
          scope.effect(() => contextMenus.register({
            id: 'workspace-enhance.folder-mode',
            target: 'workspace',
            order: 120,
            resolve: (target) => {
              const id = String(target?.workspaceId ?? '');
              if (id === '') return [];
              const mode = workspaceModeOf(id, target?.path);
              // 两个模式互斥，菜单只显示「要切过去」的那个：
              // 当前共享 → 显示「单独文件夹」；当前单独 → 显示「共享文件夹」。
              const other = mode === 'isolated' ? 'shared' : 'isolated';
              return [{
                id: 'folderMode',
                label: other === 'isolated' ? '单独文件夹' : '共享文件夹',
                run: () => { void setWorkspaceMode(id, other); },
              }];
            },
          }), 'workspace-enhance: workspace folder mode menu');
        });

        // ── 会话列表 cwd：根 → 该会话真实工作目录 ─────────────
        ctx.inject(['sessions'], (scope) => {
          const list = scope.get('sessions')?.list;
          if (!list || typeof list.set !== 'function') {
            console.warn('[workspace-enhance] sessions.list 不可用，cwd 改写未生效');
            return;
          }

          /** row.cwd 是不是某个「单独文件夹」工作区的根目录。 */
          const isIsolatedRoot = (dir) => {
            const target = normalize(dir);
            let items = [];
            try {
              const ui = ctx.get('uiWorkspace');
              items = ui?.workspaces?.list?.getSnapshot?.()?.items ?? [];
            } catch (error) {
              items = [];
            }
            if (items.length > 0) {
              for (const item of items) {
                if (!item?.path) continue;
                if (workspaceModeOf(item.workspaceId, item.path) === 'isolated' && normalize(item.path) === target) return true;
              }
              return false;
            }
            return smallTaskNormalized !== '' && target === smallTaskNormalized;
          };

          scope.effect(() => {
            const original = list.set;
            const patched = function patchedSet(state) {
              const byId = state?.byId;
              if (byId === undefined || byId === null) return original.call(this, state);
              let nextById;
              for (const id of Object.keys(byId)) {
                const row = byId[id];
                if (row === undefined || row === null) continue;
                if (typeof row.cwd !== 'string' || !isIsolatedRoot(row.cwd)) continue;
                const real = row.projectionValues?.workingDirectory;
                if (typeof real !== 'string' || real === '') continue;
                if (!isDirectChild(row.cwd, real)) continue;
                ;(nextById ??= { ...byId })[id] = { ...row, cwd: real };
              }
              return original.call(this, nextById === undefined ? state : { ...state, byId: nextById });
            };
            list.set = patched;
            list.set(list.getSnapshot());
            let alive = true;
            configReady.then(() => {
              if (!alive) return;
              try { list.set(list.getSnapshot()); } catch (error) { /* 忽略 */ }
            });
            return () => {
              alive = false;
              if (list.set === patched) list.set = original;
            };
          }, 'workspace-enhance: cwd rewrite');
        });
      },
    };
  },
});
