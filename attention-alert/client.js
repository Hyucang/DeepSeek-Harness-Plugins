/**
 * Attention Alert — Client half。
 *
 * 只做提醒，不画任何界面。盯住宿主根级的 `uiSession.sessionStatus`：
 * 它对每个会话同时给三件事 —— 是否在跑（running）、是否有待处理的交互
 * （pendingInteraction：工具授权 / 待回答的问题）、是否有未读完成（completionUnread）。
 *
 *   任务完成      running: true → false    → 三音上行 + 「任务已完成」
 *   需要你操作    pendingInteraction 无 → 有  → 三音急促 + 「需要你的操作」
 *
 * 完成提示不是一变成 false 就响：先挂起 IDLE_DEBOUNCE_MS，期间只要它又跑起来、
 * 冒出待处理交互、或者被关掉，这次就不算。宿主报状态有两条来源（远程事件 / 列表
 * 快照），同一轮里会出现 true→false→true→false，不去抖就会响两遍；再加上
 * CHIME_COOLDOWN_MS 的冷却，一轮只响一声。
 * 你自己点「停止」结束的那一轮不提醒（见 apply 里的按钮识别）。
 *
 * 快照里不只有正常会话，还混着子智能体的子会话（宿主对每个 Agent 都发
 * api-session/status）。那些子会话跑完不算「整个会话结束」，所以完成判定要先过
 * isWholeSession()：一次 workflow 里交差十个 agent，只在你等的那一步结束时响一次。
 *
 * 点通知会切到对应会话（uiWorkspace.openSession）。
 * 声音用 Web Audio 现场合成；通知用系统的 Notification API（桌面端由主进程自动授权）。
 * 音频受浏览器自动播放策略限制，需要一次用户手势才能解锁。
 */
window.__ModuleLoader__.load({
  id: '@local/attention-alert',
  factory(require) {
    // eslint-disable-line no-unused-vars -- loader hands over the shared module table

    // ── 声音 ────────────────────────────────────────────────
    let audioCtx = null;

    function audioContext() {
      if (audioCtx !== null) return audioCtx;
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (typeof Ctor !== 'function') return null;
      try {
        audioCtx = new Ctor();
      } catch {
        audioCtx = null;
      }
      return audioCtx;
    }

    /** 播放一串音符：[频率Hz, 时长s, 间隔s, 音量]。 */
    function play(notes) {
      const ac = audioContext();
      if (ac === null) return;
      const run = () => {
        let at = ac.currentTime + 0.01;
        for (const [freq, duration, gap, volume] of notes) {
          const osc = ac.createOscillator();
          const gain = ac.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, at);
          gain.gain.setValueAtTime(0.0001, at);
          gain.gain.exponentialRampToValueAtTime(volume ?? 0.2, at + 0.012);
          gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
          osc.connect(gain);
          gain.connect(ac.destination);
          osc.start(at);
          osc.stop(at + duration + 0.03);
          at += duration + (gap ?? 0.05);
        }
      };
      if (ac.state === 'suspended') {
        ac.resume().then(run, run);
      } else {
        run();
      }
    }

    /** 完成：C5 → E5 → G5，上行、柔和。 */
    const DONE_NOTES = [
      [523.25, 0.13, 0.05, 0.18],
      [659.25, 0.13, 0.05, 0.18],
      [783.99, 0.2, 0.05, 0.16],
    ];
    /** 需要操作：A5 A5 C6，急促、偏高。 */
    const NEED_NOTES = [
      [880, 0.09, 0.055, 0.2],
      [880, 0.09, 0.055, 0.2],
      [1046.5, 0.17, 0.05, 0.18],
    ];

    // ── 系统通知 ────────────────────────────────────────────
    function askPermission() {
      if (typeof Notification === 'undefined') return;
      if (Notification.permission !== 'default') return;
      try {
        Notification.requestPermission();
      } catch {
        /* 某些嵌入环境不支持，忽略 */
      }
    }

    /**
     * @param title - 标题。
     * @param body - 正文。
     * @param tag - 同类通知互相替换用的键（不同会话各自独立）。
     * @param onActivate - 点击通知时执行。
     */
    function notify(title, body, tag, onActivate) {
      if (typeof Notification === 'undefined') {
        console.warn('[attention-alert] 此环境没有 Notification API');
        return;
      }
      if (Notification.permission !== 'granted') {
        console.warn('[attention-alert] 通知权限未授予，当前 =', Notification.permission);
        return;
      }
      try {
        // 不要传 tag：Windows 的 Toast tag 上限是 16 个字符，超长会被系统静默丢弃。
        const note = new Notification(title, {
          body,
          silent: true, // 声音由我们自己放，别响两遍
        });
        console.log('[attention-alert] 已发出通知 →', title);
        // onclick 与 addEventListener 双挂：不同平台派发的路径不一样，靠 activated 去重。
        let activated = false;
        const activate = () => {
          if (activated) return;
          activated = true;
          try {
            onActivate();
          } catch (error) {
            console.warn('[attention-alert] 跳转会话失败：', error);
          }
          try {
            note.close();
          } catch {
            /* 忽略 */
          }
        };
        note.onclick = activate;
        if (typeof note.addEventListener === 'function') note.addEventListener('click', activate);
        // 不点也自动收掉，避免通知堆满
        setTimeout(() => {
          try {
            note.close();
          } catch {
            /* 忽略 */
          }
        }, 10000);
      } catch (error) {
        console.error('[attention-alert] 通知构造失败：', error);
      }
    }

    // ── 状态机 ──────────────────────────────────────────────
    /** 只提示一次：拿不到会话列表时无法分辨子智能体，免得每次完成都刷一行日志。 */
    let warnedNoSessions = false;

    /**
     * 「真的结束」= 连续安静这么久。宿主报状态的前后两条来源（远程事件 / 列表快照）
     * 会互相追一下，同一轮里能出现 true→false→true→false，不去抖就会响两遍。
     */
    const IDLE_DEBOUNCE_MS = 1200;
    /** 同一会话两次完成提示的最小间隔，挡住残余抖动。 */
    const CHIME_COOLDOWN_MS = 4000;
    /** 用户点过「停止」之后这段时间内结束的回合不再提醒 —— 你亲手停的，不用叫。 */
    const USER_STOP_WINDOW_MS = 4000;

    /**
     * 判断这个会话是不是「整个会话」（顶层会话），也就是你真正在等的那一份工作。
     *
     * 子智能体的子会话会和普通会话一样进 `sessionStatus`（宿主对每个 Agent 都发
     * api-session/status），但它们从来不是 `ids`（宿主列表成员）的成员，只是被塞进
     * `byId` 并标上 `origin: 'subagent'`。所以以 `ids` 为准：子会话的结束不单独提醒，
     * 整个会话结束时才提醒。
     *
     * 注意别用 `parentId` 判断：历史版本的普通 fork 会话也会留下父会话 id，而
     * `parentSession` 的文档明说「存在不等于子智能体，要看 origin」。
     *
     * 拿不到会话列表（服务缺席、结构变了）时退回旧行为 —— 宁可多响一声，也别漏掉
     * 真正该叫醒你的那次结束。
     *
     * @param sessions - 宿主 client 的 `sessions` 服务（可能还未就绪）。
     * @param id - 要判断的会话 id。
     * @returns 是否为整个会话；无法判断时返回 true。
     */
    function isWholeSession(sessions, id) {
      let state;
      try {
        state = sessions && sessions.list && sessions.list.getSnapshot && sessions.list.getSnapshot();
      } catch {
        return true;
      }
      if (!state || !Array.isArray(state.ids) || !state.byId) {
        if (!warnedNoSessions) {
          warnedNoSessions = true;
          console.warn('[attention-alert] 拿不到 sessions 会话列表，暂时无法区分子智能体，完成提示按旧行为处理');
        }
        return true;
      }
      const row = state.byId[id];
      if (row !== undefined && row.origin === 'subagent') return false;
      return state.ids.indexOf(id) !== -1;
    }

    /**
     * 订阅根级会话状态；返回取消订阅函数。
     * @param uiSession - 宿主 client 服务。
     * @param sessionsOf - () => 宿主的 `sessions` 服务，用来分辨子智能体的子会话。
     * @param reveal - (sessionId) => void，切到该会话。
     * @param userStoppedAt - () => 用户最近一次点「停止」的时刻（0 = 没点过）。
     */
    function watch(uiSession, sessionsOf, reveal, userStoppedAt) {
      const status = uiSession && uiSession.sessionStatus;
      if (!status || typeof status.subscribe !== 'function') {
        console.warn('[attention-alert] uiSession.sessionStatus 不可用，插件未启动');
        return () => {};
      }

      const previous = new Map();
      /** 已挂起、等待「安静确认」的完成提示：会话 id → 定时器。 */
      const armed = new Map();
      /** 每个会话上次真正响过的时刻，用于冷却。 */
      const lastChime = new Map();
      /** 刚处理过待处理交互、之后还没继续跑过的会话 —— 交互一结束就转空闲时别再报「完成」。 */
      const hadPending = new Set();
      let primed = false;

      const snapshot = () => {
        const raw = status.getSnapshot();
        return raw instanceof Map ? raw : new Map(Object.entries(raw ?? {}));
      };

      const cancelArmed = (id, why) => {
        const timer = armed.get(id);
        if (timer === undefined) return;
        clearTimeout(timer);
        armed.delete(id);
        if (why !== undefined) console.log('[attention-alert] 作废这次完成提示：' + why, id);
      };

      /** 挂起时间到：再确认一次状态，然后才响。 */
      const settle = (id) => {
        armed.delete(id);
        const row = snapshot().get(id);
        // 期间又跑起来了，或者冒出了待处理交互 —— 都不算「完成」
        if (row === undefined || row.running === true || row.pendingInteraction !== undefined) return;
        const stopped = userStoppedAt();
        if (stopped !== 0 && Date.now() - stopped < USER_STOP_WINDOW_MS) {
          console.log('[attention-alert] 刚手动停止过，不提示完成', id);
          return;
        }
        const last = lastChime.get(id) ?? 0;
        if (Date.now() - last < CHIME_COOLDOWN_MS) {
          console.log('[attention-alert] 冷却中，不重复提示', id);
          return;
        }
        lastChime.set(id, Date.now());
        play(DONE_NOTES);
        notify('任务已完成', '模型已经回复完毕，点这里切回该会话。', 'dsh-done-' + id, () => reveal(id));
      };

      const off = status.subscribe(() => {
        const now = snapshot();

        // 首次只建基线：页面加载时已在跑的会话不该报警。
        if (!primed) {
          for (const [id, row] of now) {
            previous.set(id, { running: row.running === true, pending: row.pendingInteraction !== undefined });
          }
          primed = true;
          return;
        }

        for (const [id, row] of now) {
          const before = previous.get(id);
          const running = row.running === true;
          const pending = row.pendingInteraction !== undefined;

          if (before !== undefined) {
            // 跑完了（而且没有同时冒出待处理交互）：先挂起，安静下来才算数
            if (
              before.running
              && !running
              && !pending
              && !hadPending.has(id)
              && isWholeSession(sessionsOf(), id)
            ) {
              cancelArmed(id);
              armed.set(id, setTimeout(() => settle(id), IDLE_DEBOUNCE_MS));
              console.log('[attention-alert] 会话转空闲，等 ' + IDLE_DEBOUNCE_MS + 'ms 确认', id);
            }
            // 从「没有待处理」变成「有待处理」：子智能体要授权/提问同样得叫醒你，不过滤
            if (!before.pending && pending) {
              cancelArmed(id, '转成了待处理交互');
              play(NEED_NOTES);
              notify('需要你的操作', '有工具授权请求或待回答的问题，点这里切回该会话。', 'dsh-need-' + id, () => reveal(id));
            }
          }

          // 又跑起来了：之前的「结束」作废（这就是一次提醒响两遍的来源）
          if (running) cancelArmed(id, '又重新开始跑了');
          if (pending) cancelArmed(id, '有待处理交互');

          // 交互期间算「你正在处理」，之后没有继续跑就结束的话不再补一条完成
          if (pending) hadPending.add(id);
          else if (running) hadPending.delete(id);

          previous.set(id, { running, pending });
        }

        // 会话被关掉/归档的，清掉基线和挂起的提示
        for (const id of [...previous.keys()]) {
          if (!now.has(id)) {
            cancelArmed(id);
            hadPending.delete(id);
            lastChime.delete(id);
            previous.delete(id);
          }
        }
        for (const id of [...armed.keys()]) {
          if (!now.has(id)) cancelArmed(id);
        }
      });

      return () => {
        off();
        for (const id of [...armed.keys()]) cancelArmed(id);
      };
    }

    return {
      apply(ctx) {
        /**
         * 缓存的 uiWorkspace 实例。
         * 点击通知发生在异步回调里，那时再 ctx.get 可能已拿不到（作用域已失效），
         * 所以提前 inject 就绪时把引用存下来，点击时优先用它。
         */
        let uiWorkspaceRef = null;

        /** 切到指定会话（宿主自己的导航动作）。 */
        const reveal = (sessionId) => {
          const uiWorkspace =
            uiWorkspaceRef ?? (typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : undefined);
          if (!uiWorkspace || typeof uiWorkspace.openSession !== 'function') {
            console.warn('[attention-alert] uiWorkspace.openSession 不可用，无法跳转');
            return;
          }
          console.log('[attention-alert] 跳转到会话', sessionId);
          uiWorkspace.openSession(sessionId);
        };

        ctx.inject(['uiWorkspace'], (scope) => {
          uiWorkspaceRef = scope.get('uiWorkspace');
          console.log('[attention-alert] uiWorkspace 就绪 =', Boolean(uiWorkspaceRef));
          scope.effect(
            () => () => {
              uiWorkspaceRef = null;
            },
            'attention-alert: workspace ref',
          );
        });

        // 第一次用户手势：解锁音频 + 申请通知权限
        const onFirstGesture = () => {
          const ac = audioContext();
          if (ac !== null && ac.state === 'suspended') ac.resume().catch(() => {});
          askPermission();
        };
        window.addEventListener('pointerdown', onFirstGesture, { once: true, capture: true });
        window.addEventListener('keydown', onFirstGesture, { once: true, capture: true });

        ctx.effect(
          () => () => {
            window.removeEventListener('pointerdown', onFirstGesture, { capture: true });
            window.removeEventListener('keydown', onFirstGesture, { capture: true });
          },
          'attention-alert: first gesture',
        );

        /**
         * 用户最近一次点「停止」的时刻（0 = 没点过）。
         *
         * DSH 没有把「这轮是被你停的」暴露给插件：停止只是让 Agent 状态变回 idle，
         * 和正常跑完在 sessionStatus 上一模一样。所以这里退一步认按钮 —— 你亲手
         * 停的那一轮，就别再叫了。认不出来时最多多响一声，不影响其它逻辑。
         */
        let userStoppedAt = 0;
        const STOP_LABEL = /^\s*(停止|停止生成|中断|中止|stop|stop generating|cancel)\s*$/i;
        const onPointerDown = (event) => {
          const target = event.target;
          const button =
            target && typeof target.closest === 'function'
              ? target.closest('button, [role="button"]')
              : null;
          if (button === null || button === undefined) return;
          const label = (
            button.getAttribute('aria-label') ??
            button.getAttribute('title') ??
            button.textContent ??
            ''
          ).trim();
          if (!STOP_LABEL.test(label)) return;
          userStoppedAt = Date.now();
          console.log('[attention-alert] 检测到手动停止：', label);
        };
        window.addEventListener('pointerdown', onPointerDown, { capture: true });
        ctx.effect(
          () => () => window.removeEventListener('pointerdown', onPointerDown, { capture: true }),
          'attention-alert: stop control',
        );

        /**
         * 取宿主 client 的 `sessions` 服务（会话列表）：只在「完成」判定时用一次。
         * 还没就绪或结构不同都不要紧 —— isWholeSession 会退回旧行为。
         */
        const sessionsOf = () => {
          try {
            return typeof ctx.get === 'function' ? ctx.get('sessions') : undefined;
          } catch {
            return undefined;
          }
        };

        // 读取 uiSession.sessionStatus 前必须在 inject 里同时声明这个子服务；0.4 起关联服务键用冒号。
        // 否则 Cordis 不让读，sessionStatus 取到 undefined，插件会走「未启动」分支、不再提醒。
        ctx.inject(['uiSession', 'uiSession:sessionStatus'], (scope) => {
          scope.effect(
            () => watch(scope.get('uiSession'), sessionsOf, reveal, () => userStoppedAt),
            'attention-alert: session status',
          );
        });
      },
    };
  },
});
