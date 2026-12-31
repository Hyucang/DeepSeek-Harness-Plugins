/**
 * 八卦盘 · 盘组件（v5「涡吸·双盘」，DSH 插件内嵌版）
 *
 * 零依赖、单文件、Shadow DOM。宿主只喂数据：
 *
 *   const disk = mountDisk(el, {
 *     sessions: [{ id, status, task, meta, unread }],
 *     tools:    [{ kind, name, id }],       // 二十八宿入口，可省
 *     workspaces: [{ id, name, quadrant }], // 四象上的工作区，可省
 *     labels:   { top, left, right, bottom },// 盘外四方文案，可省
 *     settingsMode: false,                  // true = 这块是「易」里那块设置盘
 *     onHover, onLeave, onPick, onMenu,     // 交互回调，可省
 *     onOpenSettings                        // 点右旁注（制器 · 二十八宿）时叫它 ——
 *                                           // 开 DSH 自己的设置，不是这块盘的
 *   });
 *   disk.update({ sessions, tools, labels, workspaces });   // 数据变了就走它
 *   disk.setStatus(id, s);   disk.snapshot();
 *   disk.pause(); disk.resume(); disk.ripple(); disk.destroy();
 *
 * 绘图与动效照 v5 规格：六态（live/wait/done+unread/done/idle/void）、
 * 六秒主时钟的充能→发射→被吞、三层差速旋转、盘外四方文案。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
    module.exports.default = api.mountDisk;
  }
  if (root) root.DshDisk = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var CSS = "\n  :host{\n    /* 全部继承 DSH 语义变量，不另立底色 —— 嵌回插件即同一块底 */\n    --bg:    var(--dsw-alias-bg-base, #ffffff);\n    --ink:   var(--dsw-alias-label-primary, #16171a);\n    --ink2:  var(--dsw-alias-label-secondary, #7b7c81);\n    --brand: var(--live, #6E97F0);\n    --warn:  var(--dsw-alias-state-warn-primary, #c9882f);\n\n    --hair:  color-mix(in oklab, var(--ink) 12%, transparent);\n    --hair2: color-mix(in oklab, var(--ink) 7%, transparent);\n\n    /* 四象之色，取矿物颜料，也是「工作区」之色：\n       石青（东·青龙）、朱砂（南·朱雀）、月白（西·白虎）、玄靛（北·玄武）。\n       白虎本是白色，在白纸上不可见，故以月白当之 ——\n       冷银一线，方显「白」而非「脏」。原来那格暖灰褐（#716E67）\n       与空位的浅暖灰同族，看着像「还没上色」，故弃之。 */\n    --s-qing: #35A87E;\n    --s-xuan: #4A3C63;\n    --s-su:   #C9A227;\n    --s-zhu:  #C63A26;\n    /* 功能入口卡用的靛青（十二支已改跟四象色）——\n       盘上那种亮蓝是「正在运行」，入口不能借它，否则分不清「有东西」与「在跑」。 */\n    --zhi-ent: #2E5A8A;\n\n    /* 会话四色：一卦一席，席以色言其状。\n       空者浅灰、有者深灰；运行取浅蓝、待确认取浅棕黄 ——\n       后二者会呼吸，而棕黄的呼吸更深更急：它在等你。 */\n    --live:   #6E97F0;\n    --live2:  #A8C2F9;\n    --live3:  #4A72DE;   /* 充能那道短线：比运行蓝再深一档 */\n    --waitc:  #f29f21;\n    --g-empty:#D8D5CC;\n    --g-idle: #8A8780;\n    --g-void: #BDB9AD;   /* 浅灰：这一位空着 */\n    --g-stale:#57534D;   /* 深灰：跑完且已读，仍占着卦位 */\n\n    --sans: -apple-system, BlinkMacSystemFont, \"Segoe UI\", \"PingFang SC\",\n            \"Microsoft YaHei\", \"Hiragino Sans GB\", sans-serif;\n    --serif: \"Songti SC\", \"Source Han Serif SC\", \"Noto Serif SC\",\n             \"STSong\", \"SimSun\", serif;\n    --mono: \"JetBrains Mono\", ui-monospace, SFMono-Regular,\n            \"Cascadia Code\", Consolas, monospace;\n  }\n\n  *{ margin:0; padding:0; box-sizing:border-box; }\n  html,body{ height:100%; }\n  body{\n    background: var(--bg);\n    color: var(--ink);\n    font-family: var(--sans);\n    -webkit-font-smoothing: antialiased;\n    text-rendering: optimizeLegibility;\n    overflow: hidden;\n  }\n\n  .wb{\n    position: relative;\n    height: 100%;\n    display: flex;\n    flex-direction: column;\n    background: var(--bg);\n  }\n\n  /* 首份会话还没到：先不露面。冷启动时宿主还在读工作区、拉会话列表，\n     盘要是照旧画一遍，出来就是一张全灰的空盘，几百毫秒后才上色。\n     藏这一下，换成「晚一步出现、一出现就是有色的」。 */\n  .wb #disk{ transition: opacity .18s ease-out; }\n  .wb.is-wait-first #disk{ opacity: 0; }\n\n  /* 极淡点阵 —— 延续原插件的 grid 语言，压到几乎看不见 */\n  .wb::before{\n    content: \"\";\n    position: absolute; inset: 0; z-index: 0;\n    pointer-events: none;\n    background-image: radial-gradient(var(--hair2) .55px, transparent .55px);\n    background-size: 23px 23px;\n    background-position: -1px -1px;\n    -webkit-mask-image: radial-gradient(66% 62% at 50% 48%, #000 6%, transparent 82%);\n            mask-image: radial-gradient(66% 62% at 50% 48%, #000 6%, transparent 82%);\n  }\n\n  /* ───────────────────────── 顶栏 ───────────────────────── */\n  .hd{\n    position: relative; z-index: 3; flex: none;\n    height: 56px; padding: 0 30px;\n    display: flex; align-items: center; justify-content: space-between;\n  }\n  .hd::after{\n    content: \"\"; position: absolute; left: 30px; right: 30px; bottom: 0;\n    height: 1px;\n    background: linear-gradient(90deg, transparent, var(--hair), transparent);\n  }\n  .hd-l{ display: flex; align-items: baseline; gap: 11px; }\n\n  .mark{\n    align-self: center;\n    width: 17px; height: 17px;\n    border: 1px solid color-mix(in oklab, var(--ink) 38%, transparent);\n    display: grid; place-items: center;\n  }\n  .mark i{\n    width: 5px; height: 5px;\n    background: var(--ink);\n    transform: rotate(45deg);\n  }\n\n  .hd-t{ font-size: 13px; font-weight: 600; letter-spacing: .18em; }\n  .hd-e{\n    font-family: var(--mono); font-size: 9px;\n    letter-spacing: .3em; color: var(--ink2); opacity: .68;\n  }\n\n  .stats{ display: flex; align-items: center; gap: 20px; }\n  .st{\n    display: inline-flex; align-items: center; gap: 7px;\n    font-family: var(--sans);\n    font-size: 11px; letter-spacing: .06em;\n    color: var(--ink2);\n    background: none; border: 0; padding: 0;\n    cursor: default;\n  }\n  .st i{\n    width: 5px; height: 5px;\n    background: currentColor;\n    transform: rotate(45deg);\n    opacity: .38;\n  }\n  .st b{\n    font-family: var(--mono); font-size: 11px; font-weight: 500;\n    letter-spacing: .04em; color: var(--ink);\n  }\n  .st.live{ color: var(--brand); }\n  .st.live i{\n    opacity: 1;\n    animation: dotPulse 2.4s ease-in-out infinite;\n  }\n  .st.live b{ color: var(--brand); }\n  .st.wait{ color: var(--warn); }\n  .st.wait i{ opacity: .9; animation: dotPulse 3.2s ease-in-out infinite; }\n  .st.wait b{ color: var(--warn); }\n\n  button.st.tg{ cursor: pointer; }\n  button.st.tg:hover b{ opacity: .6; }\n  button.st.tg:focus-visible{ outline: 2px solid var(--brand); outline-offset: 4px; }\n\n  @keyframes dotPulse{\n    0%,100%{ box-shadow: 0 0 0 3px color-mix(in oklab, currentColor 16%, transparent); }\n    50%    { box-shadow: 0 0 0 5px color-mix(in oklab, currentColor 4%, transparent); }\n  }\n\n  /* ───────────────────────── 主盘 ───────────────────────── */\n  /* 派发时的雷达扫描与太极红闪：单独一层盖在盘上，\n     不参与主 SVG 的重绘 —— 否则每次轮询重画，波纹就断了节拍。 */\n  .scan-layer{\n    /* 位置与大小由 JS 跟着 #disk 现量，见 fitScanLayer()。\n       早先写的是 inset:0 —— 那是内边距盒，比盘那块 svg 大一圈（960 对 912），\n       于是扫描层的 272 和盘上的 272 差出十几个像素，蓝光跑到刻度线外面去。 */\n    position: absolute; pointer-events: none; z-index: 3; display: none;\n  }\n  .wb.is-scan .scan-layer, .wb.is-fail .scan-layer, .wb.is-refine .scan-layer{ display: block; }\n  /* 「找到了」那一层：收束、选中、传送。摆法与扫描层同（位置由 JS 现量），\n     但一直可见 —— 有没有东西由内容说话，不靠状态类。 */\n  .spot-layer{ position: absolute; pointer-events: none; z-index: 4; overflow: visible; }\n  /* 被选中 / 被传送的那一格：先把它的呼吸按停（同一个属性不能两人抢），\n     再提亮一档。演完摘掉类，呼吸接着走。 */\n  .g64.is-spot, .gua.is-spot{ animation: none !important;\n    filter: brightness(1.6) saturate(1.3);\n    transition: filter .16s linear; }\n  .g64.is-spot .seat-echo, .gua.is-spot .gua-echo{ display: none; } .g64.is-spot .g64-y{ animation: none !important; }\n  /* 传送起手时把本体藏起来：让「由一点炸开」的那一份演完，再露出来。 */\n  .g64.is-hidden, .gua.is-hidden{ opacity: 0 !important; }\n  /* 传送中段：这一格里的人被抽走了，格子与卦名还留着；演完摘掉，恢复原样。 */\n  .g64.is-gone line, .g64.is-gone circle{ opacity: 0 !important; }\n  /* 精炼只留太极外圈那一口气：琥珀色、闪、不推开。推的那两颗环在这一态里不出现。 */\n  /* 色与粗细都从变量来：设置盘「太极」那一格能改。没设时仍取 --warn、2.6。 */\n  .wb.is-refine .scan-rim{ stroke: var(--refine-c, var(--warn)); stroke-width: var(--refine-w, 2.6); }\n  .wb.is-refine .scan-rim-glow{ stroke: var(--refine-c, var(--warn)); stroke-width: var(--refine-gw, 7); }\n  .wb.is-refine .scan-wave, .wb.is-refine .scan-push, .wb.is-refine .scan-push-soft{ display: none; }\n  .wb.is-fail .scan-wave{ display: none; }\n  .wb.is-fail .scan-fail{ animation: failFlash .46s steps(1, end) 5; }\n  @keyframes failFlash{\n    0%, 100%{ opacity: 0; }\n    50%     { opacity: 1; }\n  }\n\n  /* 上弦：不去「定住」任何一层 —— 底下的自转照跑，JS 只在它之上叠一段会归零的旋转\n     （WAAPI composite:add，见 launchFrames）。收尾时叠加量正好是 0，\n     盘在转就并入转速，盘停着就停在原位，两种情形都不用算角度。 */\n\n  /* 设置：点右下角「易」印开出来的一层。纸色、细线，与盘同一套语言。 */\n  .seal{ cursor: pointer; }\n  .seal:hover{ opacity: .75; }\n  .set-veil{\n    position: fixed; inset: 0; z-index: 40;\n    display: flex; align-items: center; justify-content: center;\n    background: color-mix(in oklab, var(--bg) 74%, transparent);\n  }\n  .set-veil[hidden]{ display: none; }\n  .set-box{\n    width: min(460px, calc(100vw - 48px)); max-height: min(72vh, 560px);\n    display: flex; flex-direction: column;\n    background: var(--bg); color: var(--ink);\n    border: 1px solid var(--hair2); border-radius: 10px;\n    box-shadow: 0 18px 48px rgba(0, 0, 0, .14);\n    overflow: hidden; position: relative;\n  }\n  .set-head{\n    display: flex; align-items: center; justify-content: space-between;\n    padding: 12px 14px 10px; border-bottom: 1px solid var(--hair2);\n    font-family: var(--serif); font-size: 14px; letter-spacing: .08em;\n  }\n  .set-x{ border: 0; background: transparent; color: inherit; font-size: 18px;\n    line-height: 1; cursor: pointer; opacity: .55; padding: 0 4px; }\n  .set-x:hover{ opacity: 1; }\n  .set-note{ padding: 10px 14px 0; font-size: 11.5px; line-height: 1.65; opacity: .55; }\n  .set-list{ padding: 8px 10px 12px; overflow: auto; }\n  .set-row{\n    display: grid; grid-template-columns: 1fr auto auto auto auto;\n    gap: 6px; align-items: center; padding: 7px 6px; border-radius: 6px;\n  }\n  .set-row:hover{ background: color-mix(in oklab, var(--ink) 4%, transparent); }\n  .set-name{ font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n  .set-pos{ font-size: 11.5px; opacity: .5; white-space: nowrap; }\n  .set-btn{ border: 1px solid var(--hair2); background: transparent; color: inherit;\n    font-size: 11px; padding: 2px 7px; border-radius: 5px; cursor: pointer; }\n  .set-btn:hover{ border-color: color-mix(in oklab, var(--ink) 35%, transparent); }\n  .set-reset{ opacity: .6; }\n\n  .set-empty{ padding: 14px; font-size: 12px; opacity: .5; }\n  .set-foot{ display: flex; align-items: center; gap: 10px;\n    padding: 9px 14px; border-top: 1px solid var(--hair2); }\n  .set-msg{ flex: 1 1 auto; min-width: 0; font-size: 11.5px; opacity: .62;\n    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n  .set-btn.is-primary{ border-color: color-mix(in oklab, var(--ink) 42%, transparent);\n    padding: 3px 14px; }\n  .set-row[data-pick]{ cursor: pointer; }\n  .set-row-motion{ display: flex; align-items: center; gap: 5px; padding: 5px 8px; }\n  .set-row-motion .set-name{ flex: 1 1 auto; }\n  .set-row-motion .set-btn{ flex: none; padding: 2px 9px; }\n  .set-row-motion .set-pos{ flex: none; min-width: 46px; text-align: center;\n    font-variant-numeric: tabular-nums; }\n\n  /* 盘在静时是全停的 —— 改哪一层的转速，就只让那一层自己转三秒给人看。 */\n  .wb.is-preview[data-pv='out'] .ring-out,\n  .wb.is-preview[data-pv='r28'] .ring28,\n  .wb.is-preview[data-pv='r64'] .ring64,\n  .wb.is-preview[data-pv='r64'] .ring64 text,\n  .wb.is-preview[data-pv='zhi'] .zodiac-ring,\n  .wb.is-preview[data-pv='zhi'] .zodiac-ring .zhi{ animation-play-state: running !important; }\n\n  /* flex 里的可滚区域必须给 min-height:0，否则它不肯缩，整块被盒子的 overflow:hidden 裁掉 */\n  .set-body{ padding: 4px 10px 12px; overflow: auto; flex: 1 1 auto; min-height: 0; }\n  .set-sec{ font-family: var(--serif); font-size: 12px; letter-spacing: .1em;\n    opacity: .62; padding: 12px 6px 4px; border-top: 1px solid var(--hair2); margin-top: 6px; }\n  .set-body > .set-sec:first-child{ border-top: 0; margin-top: 0; padding-top: 8px; }\n  .set-tip{ font-size: 10.5px; letter-spacing: 0; opacity: .85; margin-left: 8px; }\n  .set-row-color{ grid-template-columns: 1fr auto auto auto auto auto; }\n  .set-swatches{ display: inline-flex; gap: 4px; }\n  .set-sw{ width: 15px; height: 15px; padding: 0; border-radius: 3px; border: 1px solid var(--hair2); cursor: pointer; }\n  .set-sw:hover{ transform: scale(1.15); }\n  .set-diag{ margin: 0; padding: 6px 4px; white-space: pre-wrap; font-family: var(--mono); font-size: 10.5px; line-height: 1.7; opacity: .82; }\n  .set-color{ width: 34px; height: 22px; padding: 0; border: 1px solid var(--hair2);\n    border-radius: 4px; background: transparent; cursor: pointer; }\n  .set-btn.is-on{ border-color: color-mix(in oklab, var(--ink) 46%, transparent); opacity: 1; }\n  /* 拾取层：就在盒子里浮起来，不另开一窗 */\n  .set-pick{ position: absolute; left: 10px; right: 10px; bottom: 10px; max-height: 64%;\n    background: var(--bg); border: 1px solid var(--hair2); border-radius: 8px;\n    box-shadow: 0 -8px 28px rgba(0, 0, 0, .10); padding: 10px; overflow: auto; }\n  .set-pick[hidden]{ display: none; }\n  .pick-cells{ display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; }\n  .pick-cell{ display: grid; place-items: center; height: 42px; padding: 0;\n    border: 1px solid var(--hair2); border-radius: 7px; background: none;\n    color: var(--ink2); cursor: pointer; transition: opacity .15s, border-color .15s; }\n  .pick-cell:hover{ color: var(--ink); border-color: color-mix(in oklab, var(--ink) 30%, transparent); }\n  .pick-cell.is-taken{ opacity: .30; }\n  .pick-cell.is-taken:hover{ opacity: .62; border-color: var(--warn); }\n  .xiu-shape{ display: block; }\n  .xiu-shape line{ stroke: currentColor; stroke-width: 1; opacity: .45; }\n  .xiu-shape circle{ fill: currentColor; }\n  .pick-gname{ font-size: 10.5px; opacity: .48; letter-spacing: .12em; margin: 7px 0 3px; }\n  .pick-q i{ display: block; font-size: 10px; opacity: .6; font-style: normal; margin-top: 2px; }\n  .pick-q.is-taken{ opacity: .34; }\n  .pick-q.is-taken:hover{ opacity: .62; border-color: var(--warn); }\n  .pick-ask{ display: flex; align-items: center; gap: 8px; margin-top: 8px;\n    padding: 7px 10px; border-top: 1px solid var(--hair2); font-size: 11.5px; }\n  .pick-ask span{ flex: 1 1 auto; }\n\n  /* ───────────────── 设置盘与浮层 ───────────────── */\n  .sdk-veil{ position:fixed; inset:0; z-index:60; display:grid; place-items:center;\n    pointer-events:auto;\n    background: color-mix(in oklab, var(--bg) 80%, transparent); }\n  .sdk-veil[hidden], .sdk-pop[hidden]{ display: none; }\n  .sdk{ position:relative; width:min(820px, 96%); height:min(690px, 94%);\n    display:flex; flex-direction:column; background:var(--bg);\n    border:1px solid var(--hair); border-radius:16px; overflow:hidden;\n    box-shadow:0 18px 60px color-mix(in oklab, var(--ink) 14%, transparent); }\n  .sdk-head{ flex:none; display:flex; align-items:baseline; gap:10px;\n    padding:10px 14px; border-bottom:1px solid var(--hair2); }\n  .sdk-t{ font-size:12.5px; letter-spacing:.14em; font-weight:600; }\n  .sdk-hint{ font-size:11px; color:var(--ink2); opacity:.8; flex:1 1 auto; }\n  .sdk-stage{ position:relative; flex:1 1 auto; min-height:0; }\n  .sdk-pop{ position:absolute; z-index:5; max-height:72%; overflow:auto;\n    padding:8px 10px 10px; font-size:11.5px; background:var(--bg);\n    border:1px solid var(--hair); border-radius:11px;\n    box-shadow:0 10px 30px color-mix(in oklab, var(--ink) 13%, transparent); }\n  .pk-h{ display:flex; align-items:baseline; gap:8px; padding-bottom:6px; }\n  .pk-h b{ font-size:12px; letter-spacing:.06em; }\n  .pk-x{ margin-left:auto; background:none; border:0; color:var(--ink2);\n    font-size:15px; line-height:1; cursor:pointer; }\n  .pk-sub{ font-size:10.5px; color:var(--ink2); opacity:.8; padding-bottom:5px; }\n  .pk-list{ display:flex; flex-direction:column; gap:2px; max-height:230px; overflow:auto; }\n  .pk-pick{ display:flex; align-items:center; gap:7px; width:100%; text-align:left;\n    background:none; border:0; border-radius:7px; padding:5px 7px;\n    color:inherit; font-size:11.5px; cursor:pointer; }\n  .pk-pick:hover{ background: color-mix(in oklab, var(--ink) 6%, transparent); }\n  .pk-pick.is-on{ background: color-mix(in oklab, var(--ink) 9%, transparent); }\n  .pk-dot{ width:6px; height:6px; border-radius:50%; flex:none; background:var(--c, var(--ink2)); }\n  .pk-t{ flex:1 1 auto; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }\n  .pk-pick em{ font-style:normal; font-size:10px; color:var(--ink2); opacity:.85; }\n  .pk-pick em.pk-else{ opacity:.5; }\n  .pk-row{ display:flex; align-items:center; gap:5px; padding:5px 0; }\n  .pk-lb{ width:38px; flex:none; font-size:10.5px; color:var(--ink2); }\n  .pk-motion{ margin-top:6px; padding-top:7px; border-top:1px solid var(--hair2); }\n  /* 一组里的第二行不再画线：颜色、幅度这类配套项归在一起 */\n  .pk-group{ margin-top:6px; padding-top:7px; border-top:1px solid var(--hair2); }\n  .pk-motion.pk-flat{ margin-top:0; padding-top:0; border-top:0; }\n\n  .pk-b{ padding:2px 6px; font-size:11px; color:var(--ink2); cursor:pointer;\n    background:none; border:1px solid var(--hair2); border-radius:6px; }\n  .pk-b:hover{ color:var(--ink); border-color: color-mix(in oklab, var(--ink) 26%, transparent); }\n  .pk-b.is-on{ color:var(--ink); border-color: color-mix(in oklab, var(--ink) 34%, transparent); }\n  .pk-num{ min-width:38px; text-align:center; font-size:11px; font-variant-numeric:tabular-nums; }\n  /* 秒数手打：去掉上下箭头，框宽按四位数留 */\n  .pk-num-in{ width:46px; padding:2px 4px; font:inherit; font-size:11px; text-align:center;\n    font-variant-numeric:tabular-nums; color:inherit; background:none; outline:none;\n    border:1px solid var(--hair2); border-radius:5px; -moz-appearance:textfield; }\n  .pk-num-in:focus{ border-color: color-mix(in oklab, var(--ink) 45%, transparent); }\n  .pk-num-in::-webkit-outer-spin-button,\n  .pk-num-in::-webkit-inner-spin-button{ -webkit-appearance:none; margin:0; }\n  .pk-unit{ font-size:10px; color:var(--ink2); opacity:.85; }\n  .pk-hint{ font-size:10px; color:var(--ink2); opacity:.7; }\n  .pk-sel{ flex:1 1 auto; min-width:0; padding:3px 6px; font:inherit; font-size:11.5px; color:inherit; background:var(--bg); border:1px solid var(--hair2); border-radius:6px; }\n  /* 踢位那一组：会话名截断、按钮靠右 —— 八行竖排，名字长了会把浮层撑开 */\n  .pk-kick .pk-tk{ flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }\n  .pk-kick .pk-b{ flex:none; }\n  .pk-kick-hint{ flex:1 1 auto; }\n  .pk-sws{ display:flex; gap:3px; flex:1 1 auto; }\n  .pk-sw{ width:14px; height:14px; border-radius:4px; cursor:pointer;\n    background:var(--c); border:1px solid var(--hair2); }\n  .pk-sw.is-on{ outline:1.5px solid color-mix(in oklab, var(--ink) 55%, transparent); outline-offset:1px; }\n  .pk-cin{ width:20px; height:16px; padding:0; background:none;\n    border:1px solid var(--hair2); border-radius:4px; }\n  .pk-wide{ width:100%; margin-top:5px; padding:4px; font-size:11px; color:var(--ink2);\n    background:none; border:1px solid var(--hair2); border-radius:6px; cursor:pointer; }\n  .pk-foot{ margin-top:8px; padding-top:8px; border-top:1px solid var(--hair2); }\n  .pk-foot-hint{ display:block; margin-bottom:5px; font-size:10px; color:var(--ink2); opacity:.7; text-align:right; }\n  .pk-ok{ width:100%; padding:6px; font-size:11.5px; letter-spacing:.1em; cursor:pointer;\n    color:var(--ink); background: color-mix(in oklab, var(--ink) 8%, transparent);\n    border:1px solid color-mix(in oklab, var(--ink) 22%, transparent); border-radius:7px; }\n  .pk-ok:hover{ background: color-mix(in oklab, var(--ink) 13%, transparent); }\n  .pk-save{ font-size:10px; color: var(--s-qing); opacity:.9; }\n  .pk-empty{ padding:6px 2px; font-size:11px; color:var(--ink2); opacity:.75; }\n  .pick-head{ display: flex; align-items: center; justify-content: space-between;\n    gap: 8px; font-size: 12px; opacity: .78; padding-bottom: 8px; }\n  .pick-head span{ overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n  .pick-wrap{ display: flex; flex-wrap: wrap; gap: 6px; }\n  .pick-group{ display: flex; flex-wrap: wrap; gap: 4px; align-items: center;\n    width: 100%; padding: 5px 0; border-top: 1px dashed var(--hair2); }\n  .pick-group:first-child{ border-top: 0; }\n  .pick-qname, .pick-q{ font-family: var(--serif); font-size: 11.5px; letter-spacing: .06em;\n    border: 1px solid var(--hair2); background: transparent; color: inherit;\n    padding: 3px 9px; border-radius: 999px; cursor: pointer; opacity: .82; }\n  .pick-qname:hover, .pick-q:hover{ opacity: 1;\n    border-color: color-mix(in oklab, var(--ink) 40%, transparent); }\n  .pick-chip{ font-size: 12px; border: 1px solid var(--hair2); background: transparent;\n    color: inherit; padding: 3px 8px; border-radius: 6px; cursor: pointer; }\n  .pick-chip:hover{ background: color-mix(in oklab, var(--ink) 6%, transparent); }\n  /* 搜会话：盘外双击叫出来 */\n  .find-veil{ position: fixed; inset: 0; z-index: 45; display: flex;\n    align-items: flex-start; justify-content: center; padding-top: 15vh;\n    background: color-mix(in oklab, var(--bg) 60%, transparent); }\n  .find-veil[hidden]{ display: none; }\n  .find-box{ width: min(520px, calc(100vw - 60px)); background: var(--bg);\n    border: 1px solid var(--hair2); border-radius: 10px;\n    box-shadow: 0 18px 48px rgba(0, 0, 0, .16); overflow: hidden; }\n  .find-input{ width: 100%; box-sizing: border-box; border: 0;\n    border-bottom: 1px solid var(--hair2); background: transparent; color: inherit;\n    font-size: 14px; padding: 12px 14px; outline: none; }\n  .find-input::placeholder{ opacity: .4; }\n  .find-list{ max-height: min(46vh, 320px); overflow: auto; padding: 6px; }\n  .find-hit{ display: block; width: 100%; text-align: left; border: 0;\n    background: transparent; color: inherit; font-size: 13px; padding: 8px 10px;\n    border-radius: 6px; cursor: pointer; }\n  .find-hit:hover, .find-hit.is-first{ background: color-mix(in oklab, var(--ink) 6%, transparent); }\n  .find-title{ display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n  .find-empty{ padding: 12px; font-size: 12px; opacity: .5; }\n  /* 搜会话按工作区分组：标题行可点折叠，名字截断，右边给条数 */\n  .find-group{ display: flex; align-items: center; gap: 6px; width: 100%; border: 0;\n    background: transparent; color: inherit; font-size: 11.5px; text-align: left;\n    padding: 8px 10px 4px; border-radius: 6px; cursor: pointer; opacity: .88; }\n  .find-group:hover{ opacity: 1; background: color-mix(in oklab, var(--ink) 4%, transparent); }\n  .find-group-mark{ width: 10px; flex: none; font-size: 9px; opacity: .7; }\n  .find-group-name{ flex: 1 1 auto; font-family: var(--serif); letter-spacing: .06em;\n    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n  .find-group-count{ flex: none; font-size: 10px; color: var(--ink2); opacity: .7; }\n  .wb.is-launch .ur{ animation-play-state: paused; }\n  /* 设置盘：一切静止，鼠标点哪儿都不动。\n     不逐个点名字 —— 点漏一个就漏一股转劲（地支那圈就是这么漏进来的），\n     故整块盘里一个动画都不许有：转是「在跑」，静才是「可点」。 */\n  .wb.is-set *, .wb.is-set *::before, .wb.is-set *::after{ animation: none !important; }\n  .wb.is-set [data-scale], .wb.is-set .scale-hit,\n  .wb.is-set [data-zhi], .wb.is-set .zhi-hit{ cursor: pointer; }\n  .stage{\n    position: relative; z-index: 1; flex: 1; min-height: 0;\n    display: flex; align-items: center; justify-content: center;\n    padding: 8px 24px 6px;\n  }\n  #disk{\n    display: block;\n    width: 100%; height: 100%;\n    max-width: 100%; max-height: 100%;\n    color: var(--ink);\n    overflow: visible;\n  }\n\n  /* 各层运动：不同周期，叠出机关感 */\n  /* 盘本身不动。刻度自转、点环逆行、太极运转，各依其速即已足；\n     整盘一摆，机关的精密感反而散了 —— 机关之动在齿，不在盘。 */\n  .ring-out{ transform-box: view-box; transform-origin: 520px 420px;\n             animation: spin 130s linear infinite;\n             will-change: transform; backface-visibility: hidden; }\n\n  @keyframes spin{ to{ transform: rotate(360deg); } } @keyframes spinR{ to{ transform: rotate(-360deg); } }\n\n  /* 卦位三爻 —— 切向直棒，传统卦象 */\n  .gua{ transform-box: view-box; transform-origin: 520px 420px; }\n  /* 轴：辐条、流光、蓄能、汇点、八卦、卦名合为一层。\n     它们本就是一根轴上的东西，启动时得一起转 —— 分开转，卦位转了轴不转，\n     看着就是「有一层卡住了」。原点同八卦，都是盘心。 */\n  .axle{ transform-box: view-box; transform-origin: 520px 420px; }\n  /* 太极在 translate 里画，局部原点即盘心，故原点写 0 0 */\n  .taiji{ transform-box: view-box; transform-origin: 0 0; }\n  /* 太极两半各是一件事：白的派发、黑的精炼，两枚鱼眼开规矩与记录。都可点。 */\n  .taiji .taiji-half, .taiji .taiji-eye{ cursor: pointer; }\n  .gua line{\n    stroke: currentColor;\n    stroke-width: 7;\n    stroke-linecap: butt;\n  }\n  /* 八位皆在：分别只在「有无会话」的浓淡与颜色上，\n     不能淡到读不出卦象——残缺和留白是两回事 */\n  /* 卦位只言「此位有无会话、会话在做什么」，色与六十四卦同规 */\n  .gua.void{ color: var(--g-void); opacity: .9; }\n  .gua.idle{ color: var(--g-void); }\n  .gua.live{ color: var(--live);   }\n  .gua.wait{ color: var(--waitc);  }\n  .gua.void line{ opacity: .85; }\n  .gua.idle line{ opacity: .9;  }\n  .gua.live line{ opacity: 1;   }\n  .gua.wait line{ opacity: 1;   } .wb{ --bgjob-part: color-mix(in oklab, var(--g-stale) 55%, #fff); --bgjob-deep: color-mix(in oklab, var(--g-stale) 72%, #000); }\n  \n\n  /* 运行中的卦位只换色，不位移。\n     爻一摆，读起来像整圈在摇，机关的精密感全无 ——\n     机关之动在齿（刻度、点环、流光），不在卦本身。 */\n\n  /* 呼吸：运行缓，待确认急。同一口气，深浅不同 ——\n     运行是「在跑」，待确认是「停下等你」，后者要跳出来。 */\n  /* 八位各错半拍：整圈一起明灭，看着像盘在闪烁；\n     错开了才像各自在呼吸。幅度也不再压到 .22 —— 淡到快没了，就不是呼吸是闪断。 */\n  /* 经卦位运行中不再呼吸（只换色，不动明暗）；候旨仍照旧呼吸，提示在等你。 */\n  .wb.is-live .gua.wait{ animation: waitBreathe var(--wait-breath-dur, 2s) ease-in-out infinite; }\n  @keyframes liveBreathe{\n    0%,100%{ opacity: .52; }\n    50%    { opacity: 1;   }\n  }\n  @keyframes waitBreathe{\n    0%,100%{ opacity: var(--breath-w, .49); }\n    50%    { opacity: 1;   }\n  }\n\n  /* 辐条：八位各一根轴，皆自卦位直通中心秒轨 ——\n     轴是位的骨，位空着，轴也在。机关的样子是「齿都在，只几处转」，\n     不是「空的地方连轴都没有」。\n     故空位之轴取浅灰，通到中心而无光；有会话者深一档；\n     运行与候旨才染色，才有流光。 */\n  /* 轴与圆同一支笔：同为 currentColor、同 .65 之细、同在 .15~.3 之浓淡。\n     盘上的线只有一个笔法，轴才不像后来贴上去的。\n     状态不靠粗细区分（一粗一细，整盘就花了），只靠色与浓淡。 */\n  .spoke{ stroke: currentColor; stroke-width: .65; opacity: .2;  }\n  .spoke-idle{ stroke: currentColor; stroke-width: .65; opacity: .38; }\n  .spoke-wait{ stroke: var(--waitc); stroke-width: .65; opacity: .62; }\n  .spoke-live{ stroke: var(--live);   stroke-width: .65; opacity: .62; }\n\n  /* ── 动线：流 ──\n     一粒光走完整条道：自卦位里滑出来，进到秒轨上变成一个点，\n     再沿轨慢慢地往前挪，走到针脚下那一瞬被收走。\n     不是「射」—— 射有爆发、有击中的一瞬；这里要的是「流」，\n     所以全程匀速，不加速、不闪、不炸。\n     针六秒一周，故这粒光也六秒一轮：它走完那一刻，针正好转到它身上。 */\n\n  /* 底流：通道常在。极淡极慢的一道。\n     七秒二周而不用六 —— 与针同为六秒就会锁相，两样东西永远同步，反而假。 */\n  .spoke-flow-b{\n    stroke: var(--live); stroke-width: 1.35;\n    stroke-linecap: round;\n    stroke-dasharray: 9 31;\n    opacity: .4;\n  }\n  .wb.is-live .spoke-flow-b{ animation: sinkB 7.2s linear infinite; }\n  .wb:not(.is-live) .spoke-flow-b{ display: none; }\n  @keyframes sinkB{\n    from{ stroke-dashoffset: 0;   }\n    to  { stroke-dashoffset: -40; }\n  }\n\n  /* 轨上那粒光：位置全由 SMIL 给（径向 cx + 绕心 rotate），\n     CSS 不参与 —— SVG 组上的 transform-origin 靠不住，这是老账。 */\n  .mt{ pointer-events: none; }\n\n  /* 尾巴：跟在光后头的一小段弧。没有它，光点看着是「浮」在环上的；\n     有了它，才看得出它是在轨道上「走」。 */\n  /* 尾巴：一块实心彗形，颜色由 markup 里的渐变给（尾透明 → 头实色），\n     故这里只管不与它抢地方：不描边、不设色。 */\n  .mt-tail{\n    stroke: none; opacity: 0;\n  }\n\n  /* 秒针：六秒一周的一枚笔锋。\n     等粗的一段弧读作虚线，只有锥形才读作「正在指」——\n     故不做线，做一块柳叶形的实心锋：锋收成一点，腰最丰，尾化开；\n     外沿多出、内沿少入（零点七二对零点二八），针是「伏在轨上」，不是「就是轨」。\n     锋身用一道沿针轴的渐变，由尾部的水色收到锋头的墨色。 */\n  .wb:not(.is-live) .needle{ opacity: 1; }\n  .needle .st0{ stop-color: var(--live2); stop-opacity: 0;   }\n  .needle .st1{ stop-color: var(--brand); stop-opacity: .5;  }\n  .needle .st2{ stop-color: var(--brand); stop-opacity: .9;  }\n  .needle .st3{ stop-color: var(--brand); stop-opacity: 1;   }\n\n  /* 停摆时：机关归静。色不动（色是状态，不是动作），\n     动的只有呼吸与流光 —— 那些才是「在跑」的证据 */\n  .wb:not(.is-turn) .ring-out,\n  .wb:not(.is-turn) .ring28,\n  .wb:not(.is-turn) .ring64,\n  .wb:not(.is-turn) .ring64 text{ animation-play-state: paused; }\n\n  /* 指到「可点的东西」时，它所在的那一圈就地停住 —— 转着的字与席位，指不准、点不中。\n     判据是那东西自己的 cursor 成了手（见 holdFor），不是按圈名点名单：\n     地支挂了功能才可点、重卦席坐着人才可点、星宿现在空着所以不可点。\n     星宿这一闸先备着：以后往那圈放入口，它自己会跟着停。\n     不能整面板一悬停就停：这块面板几乎通身是盘，鼠标落在纸上也算悬停，\n     那样盘几乎就不转了 —— 而且点开一次设置回来，恰好停在原处不动，看着像坏了。\n     刻度的秒针不停：它不是可点的东西；预览那三秒也不停：那三秒本就是要看清它在转。\n     设置盘本来就是静的，故一并排除。 */\n  .wb.is-hold-zhi .zodiac-ring,\n  .wb.is-hold-zhi .zodiac-ring .zhi{ animation-play-state: paused !important; }\n  .wb.is-hold-cell .ring64,\n  .wb.is-hold-cell .ring64 text{ animation-play-state: paused !important; }\n  .wb.is-hold-pick .ring64,\n  .wb.is-hold-pick .ring64 text{ animation-play-state: paused !important; }\n  .wb.is-hold-slot .ring28{ animation-play-state: paused !important; }\n  .wb:not(.is-live) .gua,\n  .wb:not(.is-live) .g64, .wb:not(.is-live) .ur{ animation: none; }\n  .wb:not(.is-live) .gua.live,\n  .wb:not(.is-live) .gua.wait{ opacity: 1; }\n\n  /* 字 */\n  .gua-name{\n    font-family: var(--serif);\n    font-size: 13.5px;\n    letter-spacing: .1em;\n    fill: var(--ink);\n  }\n  /* 十二支：一圈十二字，字距按三十度排开，故不再加宽字距 */\n  .zhi{\n    font-family: \"Source Han Serif CN\", var(--serif);\n    font-size: 15px;\n    font-weight: 700;\n    letter-spacing: .04em;\n    fill: var(--ink2);\n  }\n  .zhi.zhi-main{ fill: var(--ink2); }\n  /* 放了工作区的支：上色；空着的仍是灰 —— 灰是「这儿还没有东西」，不是坏了。\n     色只一个，十二支共用，来自设置盘的「入口色」。\n     四正（zhi-main）原本要重一档，上了色就只认色、不再另加浓淡，免得两头打架。 */\n  .zhi.zhi-has, .zhi.zhi-main.zhi-has, .zhi.is-has{ fill: var(--zhi-ent); }\n  .zic.is-has{ stroke: var(--zhi-ent); }\n  /* 支位的落点：一道透明的圆，压在地支字上接点击 ——\n     支与支之间那条约八十九单位宽的弧，圆占中间四十，剩下的缝归整圈热区。 */\n  .wb:not(.is-set) .zhi-seat[data-zws]{ cursor: pointer; }\n  .wb.is-set .zhi-seat{ cursor: pointer; }\n  /* 生肖图标：笔画与色都在这里给，图标本身不带 stroke/fill。 */\n  .zic{ fill: none; stroke: var(--ink2); stroke-width: 1.25;\n        stroke-linecap: round; stroke-linejoin: round; }\n  /* 地支（或动物名）那一圈：有会话在跑时逆时针自转。\n     转速由设置盘的「地支」给，写在行内的 --zspin 上 —— 环与字共用同一个变量；停就加 is-off。 */\n  .zodiac-ring{ transform-box: view-box; transform-origin: 520px 420px;\n                animation: zhiRev var(--zspin, 90s) linear infinite;\n                animation-play-state: paused; }\n  .wb.is-turn .zodiac-ring{ animation-play-state: running; }\n  .zodiac-ring.is-off{ animation: none; }\n  /* 顺时针：把两条动画一起倒放 —— 环倒放即顺时针，字的反向补偿也跟着倒，仍相互抵掉。 */\n  .zodiac-ring.is-cw{ animation-direction: reverse; }\n  .zodiac-ring.is-cw .zhi{ animation-direction: reverse; }\n  @keyframes zhiRev{ from{ transform: rotate(0deg); } to{ transform: rotate(-360deg); } }\n  /* 字得正立：环逆时针转多少，字就绕自己那一点顺时针补多少 ——\n     两个动画同时长、同缓动（都是 linear），故始终相互抵掉：字只随环走位，不随环歪头。\n     转轴用行内 transform-origin 给到每字自己的落点（view-box 坐标系），故不画小圈。 */\n  .zodiac-ring .zhi{ transform-box: view-box;\n                     animation: zhiUpright var(--zspin, 90s) linear infinite;\n                     animation-play-state: paused; }\n  .wb.is-turn .zodiac-ring:not(.is-off) .zhi{ animation-play-state: running; }\n  .zodiac-ring.is-off .zhi{ animation: none; }\n  @keyframes zhiUpright{ from{ transform: rotate(0deg); } to{ transform: rotate(360deg); } }\n  /* 十二支的来处提醒：不闪、不扩 —— 环一转，残影扩出去就看不见了。\n     直接把那个字换成提醒色（默认紫），一直亮到来处被清掉。纯静态，不抖。 */\n  .zhi.is-origin{ fill: var(--zhi-origin-c, #7C5CD6) !important; }\n  .zic.is-origin{ stroke: var(--zhi-origin-c, #7C5CD6) !important; }\n  /* 经卦区的来处提醒：只有一种 —— 这三爻原样扩出去、慢慢淡掉，一直循环。\n     颜色不另给：line 的 stroke 是 currentColor，这一卦本来什么色就扩什么色\n     （在跑亮蓝、候旨棕黄、安静按四象本色）。\n     扩到多大由 --gua-pw 定，设置盘里「扩散」那一行调。 */\n  @keyframes guaEcho{\n    0%   { scale: 1; opacity: .5; }\n    18%  { scale: calc(1 + (var(--gua-pw, 1.58) - 1) * .38); opacity: .3; }\n    60%  { scale: calc(1 + (var(--gua-pw, 1.58) - 1) * .72); opacity: .1; }\n    100% { scale: var(--gua-pw, 1.58); opacity: 0; }\n  }\n  .gua.is-origin .gua-echo{\n    transform-box: fill-box; transform-origin: center;\n    animation: guaEcho 1.6s ease-out infinite;\n    pointer-events: none;\n  }\n  .gua-name.void{ fill: var(--g-void); opacity: .85; }\n  .gua-name.idle{ fill: var(--g-void); opacity: .85; }\n  .gua-name.live{ fill: var(--live);   opacity: .95; }\n  .gua-name.wait{ fill: var(--waitc);  opacity: .95; }\n\n  /* 六十四卦：八卦两两相重而来。\n     内三爻为下卦、外三爻为上卦，中间留一道窄缝 ——\n     那道缝就是「重」这件事本身，两个三爻卦叠成一卦。 */\n  .g64-y.live line{ stroke-width: 2.8; }\n  .g64-y line{\n    stroke: currentColor;\n    stroke-width: 2;\n    stroke-linecap: butt;\n  }\n  .g64 text{ opacity: .55;\n    font-family: var(--serif);\n    font-size: 8.4px;\n    letter-spacing: 0;\n    fill: currentColor;\n  }\n\n  /* 二十八宿：不作字，作星官图。一宿即一小片星野，\n     以点标星、以线连象，连法依《仪象考成》诸图 ——\n     认得出来的才是星图，随手折线只是纹样。\n     左青龙、上朱雀、右白虎、下玄武，各居一正。 */\n  .xiu line{\n    stroke: currentColor;\n    stroke-width: 1;\n    stroke-linecap: round;\n    opacity: .62;\n  }\n  /* 星点三层：外晕、近晕、实核。\n     纸上的辉光不是亮色堆出来的，是深色往四周化开 ——\n     同色三层由淡至浓，才像一颗星在发亮，而不是一颗色点被描了圈。 */\n  .xiu .halo{ fill: currentColor; opacity: .19; }\n  .xiu .halo2{ fill: currentColor; opacity: .1; }\n  .xiu .star{ fill: currentColor; opacity: 1; }\n  /* 近宿：四象之首（角斗奎井）处星野自深一档 */\n  .xiu .xbound{ stroke: currentColor; stroke-width: .5; opacity: .26; }\n  .xiu .xbound.is-q{ stroke-width: .8; opacity: .36; }\n\n  /* 宿即入口：一宿一器（插件、MCP、技能）。\n     悬停时浮起一圈淡光与一道细框，不作按钮，只作「此处可入」。 */\n  .xiu .xs.entry{ cursor: pointer; }\n  .xiu .ent-pool{ fill: currentColor; opacity: 0;\n                  transition: opacity .18s ease; }\n  .xiu .ent-ring{ fill: none; stroke: currentColor; stroke-width: .5;\n                  opacity: 0; transition: opacity .18s ease; }\n  .xiu .xs.entry:hover .ent-pool{ opacity: .07; }\n  .xiu .xs.entry:hover .ent-ring{ opacity: .45; }\n  /* 挂上入口的宿：星点与连线常亮一层光晕，空宿仍素净；热区圆放大了星图的点击范围 */\n  .xiu .xs.entry .star{ filter: drop-shadow(0 0 2px currentColor) drop-shadow(0 0 5px currentColor); }\n  .xiu .xs.entry line{ opacity: .85; stroke-width: 1.2; }\n  .wb.is-set .xs-hit{ cursor: pointer; }\n\n  /* 四象之名：点环之外、经卦之内，一线之地，四正各一。\n     不作兽形 —— 寸许之内画龙虎，只会画出四团墨；\n     也不悬于盘外 —— 盘外本是留白，放字则夺其静。\n     名在此，形在星野（二十八宿即是四象之形），字与星互为表里。 */\n  .si-name[data-workspace]{ cursor: pointer; } .g64.seat, .gua{ cursor: pointer; } .g64 text, .gua-name{ pointer-events: none; } .gua[data-empty]{ cursor: default; } .si-name{\n    font-family: \"Source Han Serif CN\", var(--serif);\n    font-size: 11.5px;\n    font-weight: 700;\n    letter-spacing: 0;\n    fill: currentColor;\n    opacity: .85;\n  }\n\n  .xs.qing{ color: var(--s-qing); }\n  .xs.xuan{ color: var(--s-xuan); }\n  .xs.su  { color: var(--s-su);   }\n  .xs.zhu { color: var(--s-zhu);  }\n  /* 六爻恒为墨色：外圈是经卷，不是灯带。\n     状态只染卦名 —— 否则一整区四十五度都被着色，压过中段的星野 */\n  /* 一卦一席，席以色言其状。六爻与卦名同色，\n     因为它们是同一件事：这个位上坐着一个会话。 */\n  /* 席之「色相」不在此定：色相归工作区（四象），由行内 style 给。\n     此处只管一席「有没有人、人在做什么」——\n     空者淡到只剩一道影，有者半浓，运行与候旨交给呼吸去说。\n     色相一套、浓淡一套，两套并行，才不会一种颜色兼两种意思。 */\n  .g64{ } .g64-y{ opacity: .56; } .g64-y.void{ opacity: .2; }\n  \n  .g64.wait{ }\n\n  /* 蓄：整个卦位在充能时，那三根爻本身由浅转深。\n     不另外在爻底下垫一层淡蓝 —— 爻本来就是蓝的，垫了也看不出；\n     而是把同一块再描一遍，蓄能时由透明升到实。\n     宽比原爻多 0.4，故读作「变粗加深」，不是「边缘露白」。 */\n  .chg-bar{ pointer-events: none; } .chg-bar line{\n    stroke: var(--brand); stroke-width: 7.4;\n    stroke-linecap: butt; fill: none;\n  }\n\n  /* 候旨之席另有一圈光垫：静态也看得出「这处等你」。\n     运行只是一个呼吸，候旨是呼吸加一圈托底的光 —— 一虚一实。 */\n  .g64-y line.h{\n    stroke: currentColor; stroke-width: 5.2;\n    stroke-linecap: butt; opacity: .17;\n    display: none;\n  }\n  .g64-y.wait line.h{ display: inline; }\n\n  \n  .wb.is-live .g64 .g64-y.wait{ animation: waitBreathe var(--wait-breath-dur, 2s) ease-in-out infinite; }\n\n  .ws-l{ font-family: var(--mono); font-size: 8px;\n         letter-spacing: .14em; fill: var(--ink2); opacity: .62; }\n  .ws-t{ font-family: \"Source Han Serif CN\", var(--serif); font-weight: 700; font-size: 11.5px;\n         letter-spacing: .04em; fill: var(--ink); opacity: .92; }\n  .ws-m{ font-family: var(--mono); font-size: 8.5px;\n         letter-spacing: .08em; fill: var(--ink2); opacity: .68; }\n  .ws-m.is-wait{ fill: var(--warn); opacity: .88; }\n\n  /* 窄面板：只留卦名与爻，文字收起 */\n  .wb.compact .ws-t,\n  .wb.compact .ws-m{ display: none; }\n  /* 窄面板把舞台边距收窄，盘才占得满 */\n  .wb.compact .stage{ padding: 4px 10px; }\n\n  /* ───────────────────────── 底栏 ───────────────────────── */\n  .ft{\n    position: relative; z-index: 3; flex: none;\n    height: 44px; padding: 0 30px;\n    display: flex; align-items: center; justify-content: space-between;\n    font-size: 10.5px; letter-spacing: .11em; color: var(--ink2);\n  }\n  .ft::before{\n    content: \"\"; position: absolute; left: 30px; right: 30px; top: 0;\n    height: 1px;\n    background: linear-gradient(90deg, transparent, var(--hair), transparent);\n  }\n  .ft-r{ display: inline-flex; align-items: center; gap: 8px; flex: none; }\n  /* 窄面板下长句宁可截断，也不许折行——一行说明是这条底栏的底线 */\n  .ft \u003e span:first-child{\n    min-width: 0; overflow: hidden; white-space: nowrap;\n    text-overflow: ellipsis;\n  }\n  .ft-dot{\n    width: 4px; height: 4px; border-radius: 50%;\n    background: var(--ink2); opacity: .5;\n  }\n  .wb.is-live .ft-dot{\n    background: var(--brand); opacity: 1;\n    animation: deadPulse 2s ease-in-out infinite;\n  }\n  @keyframes deadPulse{\n    0%,100%{ transform: scale(1); opacity: 1; }\n    50%    { transform: scale(.55); opacity: .35; }\n  }\n  #ts{ font-family: var(--mono); font-size: 10px; letter-spacing: .1em; }\n\n  @media (prefers-reduced-motion: reduce){\n    .ring-out,.ring28,.ring64,.ring64 text,\n    .gua,.g64,.g64-y,.spoke-flow-b,.mt,\n    .st i,.ft-dot{ animation: none !important; }\n  }\n\n  /* ───────────── 三层差速：机关之动在齿 ─────────────\n     外圈刻度已是二百一十秒一周；再给两层，一逆一顺、一快一慢。\n     同向同速只会像一张图在平移；差速才有「咬合」——\n     而且最内的星官环最快、最外的刻度居中、中间六十四卦最慢，\n     内快外慢，读作一套减速齿轮。\n\n     六十四卦的字必须反补：环转过去，字不能跟着躺下。\n     父层 spin、子层 spinR，同一时长同时起步，净旋转为零，\n     字的位置随环走，字身始终正着。 */\n  .ring28{\n    transform-box: view-box; transform-origin: 520px 420px;\n    animation: spin 450s linear infinite;\n    will-change: transform; backface-visibility: hidden;\n  }\n  /* 六十四卦逆时针：与星盘相反。两层反向，才读得出「咬合」；\n     若同向，只是整张图在平移。 */\n  .ring64{\n    transform-box: view-box; transform-origin: 520px 420px;\n    animation: spinR 620s linear infinite;\n    will-change: transform; backface-visibility: hidden;\n  }\n  /* 卦名反补：父层逆时针、子层顺时针，同一时长，净旋转为零 ——\n     环转过去，字身始终正立。方向必须与父层相反，同向会越补越歪。 */\n  .ring64 text{\n    transform-box: fill-box; transform-origin: 50% 50%;\n    animation: spin 620s linear infinite;\n  }\n\n  /* 背景点阵：原样留着，只把它从「看不见」提到「看得见」。\n     百分之七的墨落在白纸上、直径半像素，屏幕上就是一片纯白 ——\n     那不是去掉了，是被压没了。提到百分之十二、直径零点七。 */\n  .wb::before{\n    background-image: radial-gradient(\n      color-mix(in oklab, var(--ink) 12%, transparent) .7px, transparent .7px);\n    background-size: 23px 23px;\n  }\n\n  /* 停摆：三环原地冻结，停在哪儿就留在哪儿。判据是 is-turn 不是 is-live：\n     跑完亮绿点时 is-live 还在，但机关该停了 */\n  .wb:not(.is-turn) .ring28,\n  .wb:not(.is-turn) .ring64,\n  .wb:not(.is-turn) .ring64 text{ animation-play-state: paused; }\n\n  :host{ --edge: color-mix(in oklab, var(--ink) 18%, transparent); }\n\n  /* 四角回纹：双线包角，薄薄一笔 —— 是「页」的边，不是「框」的边 */\n  .rtl{\n    position: absolute; width: 32px; height: 32px;\n    pointer-events: none; z-index: 3;\n    color: color-mix(in oklab, var(--ink) 24%, transparent);\n  }\n  .rtl.tl{ left: 16px; top: 14px; }\n  .rtl.tr{ right: 16px; top: 14px; }\n  .rtl.bl{ left: 16px; bottom: 12px; }\n  .rtl.br{ right: 16px; bottom: 12px; }\n\n  /* 旁注：竖排右起，一条引线交代它说的是哪一层。\n     字不贴盘边 —— 贴上去就与六十四卦的字抢同一条视觉边界。 */\n  .gloss{\n    position: absolute; z-index: 3; top: 50%; transform: translateY(-50%);\n    display: flex; align-items: center; gap: 9px;\n    pointer-events: none; color: var(--ink2);\n  }\n  .gloss .g-t{\n    writing-mode: vertical-rl;\n    font-family: \"Source Han Serif CN\", var(--serif); font-weight: 700; font-size: 12px;\n    letter-spacing: .2em; line-height: 1;\n    color: color-mix(in oklab, var(--ink) 56%, transparent);\n  }\n  .gloss .g-s{\n    writing-mode: vertical-rl;\n    font-family: \"Source Han Serif CN\", var(--serif); font-weight: 700; font-size: 9.5px;\n    letter-spacing: .16em; line-height: 1;\n    opacity: .62;\n  }\n  .gloss .g-l{\n    display: block; flex: none;\n    width: 38px; height: 1px;\n    background: linear-gradient(90deg, var(--edge), transparent);\n  }\n  /* 左旁注的次序：竖排右起，右列先读 ——\n     故「觀象」须在右、贴引线；「六十四席」在外侧。写反了就成了\n     「六十四席 觀象」，读着不通。 */\n  .gloss.l{ left: 40px; }\n  .gloss.l .g-s{ order: 1; }\n  .gloss.l .g-t{ order: 2; }\n  .gloss.l .g-l{ order: 3; }\n  .gloss.r{ right: 40px; flex-direction: row-reverse; }\n  .gloss.r .g-l{ background: linear-gradient(270deg, var(--edge), transparent); }\n\n  /* 右旁注兼作 DSH 设置的入口：点它开的是 DSH 自己的设置，不是这块盘的（盘设置是右下那枚「易」印）。\n     不给它画按钮框 —— 这块盘上的东西都是「纸上的字」，圈出个框就成了网页控件。\n     只让墨色在悬停时上浮一档、引线跟着变深，够看得出「这儿能点」。\n     两段字都要变：原先「二十八宿」只提透明度（.62 → .9），字又小又浅，肉眼等于没反馈，\n     用户会以为那一半没挂入口。 */\n  .gloss.is-link{ pointer-events: auto; cursor: pointer; }\n  .gloss.is-link .g-t, .gloss.is-link .g-s{ transition: color .18s ease, opacity .18s ease; }\n  .gloss.is-link:hover .g-t{ color: var(--ink); }\n  .gloss.is-link:hover .g-s{ opacity: 1; color: color-mix(in oklab, var(--ink) 78%, transparent); }\n  .gloss.is-link:hover .g-l{ background: linear-gradient(270deg, var(--ink), transparent); }\n  .gloss.is-link:focus-visible{ outline: none; }\n  .gloss.is-link:focus-visible .g-t{ color: var(--ink); text-decoration: underline; text-underline-offset: 4px; }\n\n  /* 朱印：右下角一枚，朱砂底、纸白字（白文印）。微旋一点，才像盖的 */\n  .seal{\n    position: absolute; z-index: 3; right: 34px; bottom: 30px;\n    width: 28px; height: 28px;\n    display: grid; place-items: center;\n    background: color-mix(in oklab, var(--s-zhu) 88%, transparent);\n    color: var(--bg);\n    font-family: \"Source Han Serif CN\", var(--serif); font-weight: 700; font-size: 17px; line-height: 1;\n    letter-spacing: 0; text-indent: .5px;\n    border-radius: 1.5px;\n    transform: rotate(-1.6deg);\n    opacity: .92;\n    pointer-events: auto;\n    cursor: pointer;\n  }\n\n  /* 底栏时辰：与秒针、与十二时辰 —— 快慢两套钟摆在同一栏里 */\n  .ft-sep{\n    display: inline-block; width: 1px; height: 9px; margin: 0 9px;\n    background: color-mix(in oklab, var(--ink) 20%, transparent);\n    vertical-align: -1px;\n  }\n  .sh{\n    font-family: var(--serif); font-size: 11px; font-weight: 400;\n    letter-spacing: .16em;\n    color: color-mix(in oklab, var(--ink) 78%, transparent);\n  }\n\n  /* 窄面板：旁注与印先撤，盘才不挤 */\n  .wb.compact .gloss, .wb.compact .seal{ display: none; }\n\n  /* ───────────── 完成 · 未读 ───────────── */\n  /* 全盘只有一处绿：充能点上那一点。\n       深灰说的是「做完了、看过了」，绿说的是「做完了、等你」—— 二者不同。\n       绿一旦铺开成片，这一点就不再是「唯一的信号」。 */\n  :host{ --urpulse:#17C079; }\n\n  .spoke-done  { stroke: var(--g-idle); stroke-width: .65; opacity: .34; }\n  .spoke-unread{ stroke: var(--live);   stroke-width: .7;  opacity: .44; }\n  /* 深灰：跑完且已读，仍坐在位上。轴跟着沉下去，但比空位实一分 */\n  .spoke-stale { stroke: var(--g-stale); stroke-width: .7;  opacity: .52; }\n\n  /* 四种状：浅灰空着、蓝在跑、橙候旨、深灰是跑完且已读。\n     深灰不退位 —— 一条会话做完、你也看过了，它仍坐在原处，只是沉下去，不再叫你。\n     八位满了，后来者才顶掉最早的那条深灰；再没有可顶的，就等位。\n     未读仍是运行的那支蓝（刚做完，余温未散），另加充能点上那粒绿 —— 全盘只此一处绿。 */\n  .gua.unread{ color: var(--live); }\n  .gua.done{ color: var(--g-idle); }\n  .gua.stale{ color: var(--g-stale); }\n  .gua-name.unread{ fill: var(--live); opacity: .95; }\n  .gua-name.done{ fill: var(--g-idle); }\n  .gua-name.stale{ fill: var(--g-stale); opacity: .92; }\n\n  /* 六十四卦那一圈：色由 inline 给（要按四象分区），此处只管浓淡。\n     未读的席位不呼吸 —— 一圈里几十席一起明灭是一片噪，\n     会盖过「哪一位前端在亮」。呼吸只留给充能点，一处亮才叫「叫你」。 */\n  /* 席位的色仍归四象（它要按区读），完成只改浓淡：\n     未读更实一点（这一席有东西），已读更淡（看过了）。 */\n  .g64-y.done  { opacity: .32; }\n  .g64-y.unread{ opacity: .58; }\n\n  /* 置顶：本色全亮，不压暗，另套一圈同色细环。\n     别的席都淡着，唯它满色 —— 一眼就在人堆里认出来。\n     运行时仍是蓝：环说的是「我把它标住了」，蓝说的是「它正在跑」，\n     两件事各自说各自的，不互相盖。 */\n  .g64-y.pin{ opacity: 1; }\n\n  /* 绿点：三层同相，3.4 秒一息。\n     用 CSS 而不是 SMIL，两个理由：\n       一、停摆时能跟着 .wb:not(.is-live) 一起停，与盘上其余动静同一套开关；\n       二、负的 animation-delay 能把它冻结到指定相位，验得了。\n     （SMIL 的 r 动画在无头环境里推不动时间，验不出强弱相位。） */\n  .ur{ transform-box: fill-box; transform-origin: center; }\n  /* 起手特效：闪的圈、推的环。环走「固定半径 + 缩放」，\\n     不用动画 r —— SVG 几何属性当 CSS 属性使，各家脾气不一样。 */\\n  .launch-flash, .launch-ring{ transform-box: fill-box; transform-origin: center; }\n  /* 派的推：这两颗要绕自己的圆心放大。不写这两行，SVG 会按 0,0 缩放，圈直接飞出去看不见。 */\n  .scan-push, .scan-push-soft{ transform-box: fill-box; transform-origin: center; }\n  /* 绿点自己呼吸：暗到四成、亮到满，顺带胀一点点。3 秒一息，不催人。 */\n  /* 自动切回时留下的来处：卦与宿位都只用扩散一说（描边那套已删）。 */\n  /* 重卦位的来处：与经卦同一套做法，各走各的幅度 ——\n     六十四格密得多，同一条倍数在这儿会扑到邻格上，故单给一条 --seat-pw。\n     色不另给，line 的 stroke 是 currentColor。 */\n  @keyframes seatEcho{\n    0%   { scale: 1; opacity: .5; }\n    18%  { scale: calc(1 + (var(--seat-pw, 2) - 1) * .38); opacity: .3; }\n    60%  { scale: calc(1 + (var(--seat-pw, 2) - 1) * .72); opacity: .1; }\n    100% { scale: var(--seat-pw, 2); opacity: 0; }\n  }\n  .g64.is-origin .seat-echo{\n    transform-box: fill-box; transform-origin: center;\n    animation: seatEcho 1.6s ease-out infinite;\n    pointer-events: none;\n  }\n  @keyframes originBreath{\n    0%,100%{ opacity: .45; }\n    50%    { opacity: 1;   }\n  }\n  /* 来处二：星宿。不加外框，让点与线自己发光 —— 星点是主体，连线跟着微亮。 */\n  .xs.is-origin .star{ animation: starGlow var(--xs-org, 3s) ease-in-out infinite; }\n  .xs.is-origin .halo{ animation: starHalo var(--xs-org, 3s) ease-in-out infinite; }\n  .xs.is-origin .halo2{ animation: starHalo2 var(--xs-org, 3s) ease-in-out infinite; }\n  .xs.is-origin line{ animation: xiuLineGlow var(--xs-org, 3s) ease-in-out infinite; }\n  @keyframes starGlow{\n    0%,100%{ opacity: .5; filter: none; }\n    50%    { opacity: 1; filter: drop-shadow(0 0 2.4px currentColor) drop-shadow(0 0 5px currentColor); }\n  }\n  @keyframes starHalo{\n    0%,100%{ opacity: .1; }\n    50%    { opacity: .62; }\n  }\n  @keyframes starHalo2{\n    0%,100%{ opacity: .06; }\n    50%    { opacity: .34; }\n  }\n  @keyframes xiuLineGlow{\n    0%,100%{ opacity: .35; }\n    50%    { opacity: .95; }\n  }\n  /* 调度台没有宿位，它的来处在太极那一圈上（本来就是圆的，描一圈正合适）。\n     经卦与重卦改用扩散后，「提醒色」那项设置已经撤了，这儿就写字面量：\n     要的就是原来那个默认浅橙，跟着 originBreath 明灭。 */\n  .taiji .taiji-origin{ stroke: #C39A5E; }\n  .taiji.is-origin .taiji-origin{ animation: originBreath 2.4s ease-in-out infinite; }\n  .wb.is-arrive{ animation: arriveIn .52s ease-out both; }\n  @keyframes arriveIn{\n    0%  { opacity: 0; }\n    100%{ opacity: 1; }\n  }\n  .ur-core{\n    animation: urBreathe 3s ease-in-out infinite;\n    transform-box: fill-box; transform-origin: center;\n  }\n  @keyframes urBreathe{\n    0%,100%{ opacity: .42; transform: scale(.88); }\n    50%    { opacity: 1;   transform: scale(1.12); }\n  }\n\n  /* 顶栏那一格：与盘上同一个节拍 */\n  .st.done{ color: var(--urpulse); }\n  .st.done i{ opacity: .9; animation: unreadDot 3.4s ease-in-out infinite; }\n  .st.done b{ color: var(--urpulse); }\n  @keyframes unreadDot{\n    0%,100%{ opacity: .34; transform: scale(.82); }\n    50%    { opacity: 1;   transform: scale(1);   }\n  }\n";
  var TPL = "\u003cdiv class=\"wb is-live\"\u003e\u003cmain class=\"stage\"\u003e\u003csvg class=\"rtl tl\" viewBox=\"0 0 34 34\" aria-hidden=\"true\"\u003e\u003cpath d=\"M2 32 L2 2 L32 2 M9.5 32 L9.5 9.5 L32 9.5\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1\"/\u003e\u003c/svg\u003e\u003csvg class=\"rtl tr\" viewBox=\"0 0 34 34\" aria-hidden=\"true\"\u003e\u003cpath d=\"M32 32 L32 2 L2 2 M24.5 32 L24.5 9.5 L2 9.5\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1\"/\u003e\u003c/svg\u003e\u003csvg class=\"rtl bl\" viewBox=\"0 0 34 34\" aria-hidden=\"true\"\u003e\u003cpath d=\"M2 2 L2 32 L32 32 M9.5 2 L9.5 24.5 L32 24.5\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1\"/\u003e\u003c/svg\u003e\u003csvg class=\"rtl br\" viewBox=\"0 0 34 34\" aria-hidden=\"true\"\u003e\u003cpath d=\"M32 2 L32 32 L2 32 M24.5 2 L24.5 24.5 L2 24.5\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1\"/\u003e\u003c/svg\u003e\u003cdiv class=\"gloss l\" aria-hidden=\"true\"\u003e\u003cspan class=\"g-t\"\u003e觀象\u003c/span\u003e\u003cspan class=\"g-s\"\u003e六十四席\u003c/span\u003e\u003cspan class=\"g-l\"\u003e\u003c/span\u003e\u003c/div\u003e\u003cdiv class=\"gloss r\" aria-hidden=\"true\"\u003e\u003cspan class=\"g-t\"\u003e制器\u003c/span\u003e\u003cspan class=\"g-s\"\u003e二十八宿\u003c/span\u003e\u003cspan class=\"g-l\"\u003e\u003c/span\u003e\u003c/div\u003e\u003cdiv class=\"seal\" role=\"button\" tabindex=\"0\" data-setting=\"1\" title=\"盘设置\"\u003e易\u003c/div\u003e\u003csvg id=\"disk\" viewBox=\"0 0 1040 840\" role=\"img\" aria-label=\"八卦盘：六十四卦每卦一席，八经卦纳运行，二十八宿为入口\"\u003e\u003c/svg\u003e\u003c/main\u003e\u003c/div\u003e";

  /* ── 相位账本（模块级，跨「重挂载」保留）──
     面板切走再切回来、页面重整，都会新建一次盘；
     账本要活在盘外面，否则每次重建都从 0 开始 —— 那就是「停一会儿又归位」。 */
  var PHASE = { acc: 0, since: null, last: 0 };
  /* 太极的钟（SMIL）单独记：它不走 CSS，负延时那套管不着它。
     不记的话，每次面板重挂它都从 0 起 —— 中心一回原位，整张盘看着就像「重置了」。 */
  var SMIL_T = 0;
  var PHASE_KEY = "dsh-wb-phase-v1";
  /* 换这一串就等于「让盘归零」——只有真改了盘面才动它。
     注意它和 client.js 的 DISK_REV 不是一回事：DISK_REV 只是让浏览器重取脚本，
     修 bug 要改 DISK_REV，但**不能**改这里，否则一次更新就把位置清了。 */
  var PHASE_EPOCH = "disk-2026-11-24h";
  /* 有没有「问过存储」。问过 = 知道该从哪接着走；
     没问过（开机那一刻存储还没就绪、读的时候抛了）就一律不许写 ——
     一次「写 0」就把位置抹了，那正是「重启回初始位」。 */
  var PHASE_READY = false;
  function loadPhase() {
    PHASE_READY = false;
    try {
      if (typeof window === "undefined" || !window.localStorage) return false;
      var raw = window.localStorage.getItem(PHASE_KEY);
      PHASE_READY = true;
      if (raw) {
        var o = JSON.parse(raw);
        if (o && o.epoch === PHASE_EPOCH) {
          if (typeof o.phase === "number" && isFinite(o.phase) && o.phase >= 0) PHASE.acc = o.phase;
          if (typeof o.smil === "number" && isFinite(o.smil) && o.smil >= 0) SMIL_T = o.smil;
          return true;
        }
      }
      /* 旧账本在 sessionStorage 里：搬一次，别让升级白丢位置 */
      var legacy = window.sessionStorage && window.sessionStorage.getItem("dsh-wb-phase");
      if (legacy) {
        var lo = JSON.parse(legacy);
        if (lo && typeof lo.phase === "number" && isFinite(lo.phase) && lo.phase >= 0) PHASE.acc = lo.phase;
      }
      return false;
    } catch (e) {
      PHASE_READY = false;
      return false;
    }
  }
  loadPhase();
  function savePhase(v, force) {
    try {
      if (typeof window === "undefined" || !window.localStorage) return;
      /* 没读到过存储就不写：读失败又赶上一次强写，会把上次的位置写成 0 */
      if (!PHASE_READY) return;
      /* 0 永远不落盘：没有这条记录时本来就是 0，写它没有意义，
         却会在「读晚了一步」的那次开机把上次的位置抹掉。 */
      if (!(v > 0)) return;
      /* 门槛从 5 秒降到 0.5 秒：重启后最多差半秒，外环也就差 1.4° */
      if (!force && Math.abs(v - PHASE.last) < 500) return;
      PHASE.last = v;
      window.localStorage.setItem(PHASE_KEY, JSON.stringify({
        phase: Math.round(v),
        smil: SMIL_T,
        epoch: PHASE_EPOCH,
        t: Date.now(),
      }));
    } catch (e) {}
  }
  /* 设置是两块盘共用的：外盘改一下，设置盘里那本旧账立刻作废。
     用世代号作废缓存，比每次都去读 localStorage 便宜得多。 */
  var SET_GEN = 0;

  function mountDisk(host, opts) {
    if (!host || host.nodeType !== 1) throw new Error('mountDisk: 需要一个容器元素');
    opts = opts || {};
    var shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<style>' + CSS + '</style>' + TPL;

    /* 开机时刻：重绘时按墙钟把旋转拨回去，机关才不会走一会儿又回到原点 */
    var BOOT = (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now() : Date.now();

    /* ── 默认值：必须写在「第一次 build()」之前 ──
       build() 就在本函数中段调用一次（首绘），而下面这些原先声明在它后头：
       var 是提升但不初始化，首绘那一刻全读成 undefined，于是
       `--zhi-ent: undefined`、`--zhi-origin-c: undefined` 被写进内联样式 ——
       入口色与提醒色整盘失效，要等某次重绘才补上。
       设置盘只画一次、不重绘，所以它永远停在错的那一版（这才是「两盘不同步」的真因）。 */
    var ZHI_ORIGIN_DEF = '#7C5CD6';     /* 来处紫：刚从某块面板回来 */
    var ECHO_MIN = 1.1, ECHO_MAX = 2.6; /* 两处扩散幅度的上下限 */
    var GUA_PW_DEF = 1.58, SEAT_PW_DEF = 2;
    /* 精炼那圈气的粗细：基圈 2.6、糊圈约 2.7 倍。色默认朱红 #e43f25。 */
    var REFINE_W_DEF = 2.6, REFINE_W_MIN = 1, REFINE_W_MAX = 6, REFINE_W_STEP = 0.2;
    var REFINE_C_DEF = '#e43f25';
    /* 盘面字体标注：这两处文字用思源宋体 CN 的 Bold 字重 */
    var FONT_NOTE = '盘面字体：思源宋体 CN Bold（Source Han Serif CN / SourceHanSerifCN-Bold.otf）';
    var REFINE_GW_RATE = 2.7;
    /* 本次挂载从「账本」接着走；上一个盘留下的 since 已经不可比，作废 */
    PHASE.since = null;
    /* 开机那一刻模块求值时存储可能还没就绪：挂载时再问一次（一次 getItem，不算开销）。
       账本还是 0 也再问一次 —— 读得早、读回空，跟「真的从零开始」长得一样。 */
    if (!PHASE_READY || PHASE.acc === 0) loadPhase();
    var destroyed = false;
    var userPaused = false;      /* 手动暂停：重建不许自作主张把它放开 */
    /* 结算一次账本：把「从上次结算到现在」这段加进去。停摆时 since 为 null，不计数。 */
    function settlePhase(clock){
      if (PHASE.since === null) return PHASE.acc;
      PHASE.acc += Math.max(0, clock - PHASE.since);
      PHASE.since = clock;
      savePhase(PHASE.acc);
      return PHASE.acc;
    }
    function nowClock(){
      return ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - BOOT);
    }
    var wbEl = shadow.querySelector('.wb');
  /* 从别的面板切回来时，这里没有全屏遮罩可用（那块纸只能在盘上建），
     于是改成「落地淡入」：一进来先浅浅地浮上来，不是硬切。 */
  try {
    wbEl.classList.add('is-arrive');
    setTimeout(function(){ try { wbEl.classList.remove('is-arrive'); } catch (e) {} }, 560);
  } catch (e) {}
    var diskEl = shadow.querySelector('#disk');
    function q(id){ return shadow.querySelector('#' + id); }

    /* ── 冷启动的「先不露面」 ──
       宿主把会话列表后来推、盘先画一遍，那第一帧就是一张没有会话的空盘
       （64 格空位灰、八卦位全空），几百毫秒后才上色。
       这一段是「等第一份非空数据」：等到了再露，等不到（2.5 秒）也照常露。 */
    var FIRST_WAIT = Boolean(!opts.settingsMode && !(opts.sessions && opts.sessions.length));
    function clearFirstWait(){
      if (!FIRST_WAIT) return;
      FIRST_WAIT = false;
      try { wbEl.classList.remove('is-wait-first'); } catch (error) {}
    }

    /* ══════════ 盘设置 ══════════
     三段：入口与工作区的落位、颜色、转速与方向。
     全存本地（dsh-wb-settings-v1），换版本不丢。 */
  var COLOR_DEF = { qing: '#35A87E', zhu: '#C63A26', su: '#C9A227', xuan: '#4A3C63' };
  var COLOR_NAME = { qing: '青龙', zhu: '朱雀', su: '白虎', xuan: '玄武' };
  var QUAD = ['qing', 'xuan', 'su', 'zhu'];          /* 与 SI4 同序：宿 0-6 青龙、7-13 玄武、14-20 白虎、21-27 朱雀 */
  var MOTION_DEF = { out: { dur: 130, dir: 1 }, r28: { dur: 450, dir: 1 }, r64: { dur: 620, dir: -1 }, taiji: { dur: 70, dir: -1 } };
  /* 四态默认色：这是「我这一套」——运行蓝、候旨亮橙、未读绿、跑完深灰 */
  var STATE_DEF = { live: '#6E97F0', wait: '#f29f21', unread: '#17C079', done: '#57534D' };
  /* 其余参数默认：全部对齐本机现行设置 */
  var DUR_DEF = { switchSec: 5, dotSize: 1.3, flySpeed: 0.3, breath: 0.45, waitBreathSec: 2, xsOriginSec: 3, ringSpin: 200, ringDir: -1 };
  /* 现成的几档色，省得非得开系统取色器 */
  var PALETTE = {
    qing: ['#35A87E', '#4C9E8A', '#3E8F7B', '#5B8C6E'],
    zhu:  ['#C63A26', '#D2694A', '#B3473C', '#A83A2B'],
    su:   ['#C9A227', '#D9B44A', '#B08D1F', '#8C7118'],
    xuan: ['#4A3C63', '#5C4E7A', '#3E3352', '#6B5C8C']
  };
  /* 四态各备几档，省得为一点色差去开取色器 */
  var STATE_PAL = {
    live:   ['#6E97F0', '#4C7BD9', '#8FB2FF', '#2F5FB8'],
    wait:   ['#f29f21', '#D9B37A', '#A8813F', '#8C6A32'],
    unread: ['#17C079', '#2FA46E', '#0F9E5F', '#46C595'],
    done:   ['#57534D', '#8A8780', '#3B3833', '#BDB9AD']
  };
  var SET_KEY = 'dsh-wb-settings-v1';
  var SETTINGS = null;
  var SET_SEEN = -1;          /* 这实例读到的是第几代设置 */
  /* ── 草稿 ──
     设置盘里改什么都先落在这上面：settingsNow() / entryMap() 会优先读它，
     存盘函数只记「脏了」，不写 localStorage。点「确定」或回车才真正写下去，
     点 × 或空白处就当没改过 —— 盘面在草稿期间一次都不重画。 */
  var PENDING = null;         /* { set, entry, dirty } */

  var XS = [
    /* ── 东方苍龙：正左 ── */
    { n:"角", k:.92, p:[[-0.14,-0.84],[0.16,0.80]], l:[[0,1]] },
    { n:"亢", p:[[-0.36,-0.84],[-0.10,-0.28],[0.06,0.26],[0.34,0.82]],
               l:[[0,1],[1,2],[2,3]] },
    { n:"氐", p:[[-0.74,-0.40],[0.02,-0.50],[0.56,-0.04],[0.26,0.76]],
               l:[[0,1],[1,2],[2,3]] },
    { n:"房", p:[[-0.80,-0.26],[-0.24,-0.10],[0.26,0.06],[0.70,0.34]],
               l:[[0,1],[1,2],[2,3]] },
    { n:"心", k:.95, b:1, p:[[-0.74,0.34],[-0.02,-0.18],[0.72,0.28]],
               l:[[0,1],[1,2]] },
    { n:"尾", p:[[-0.88,-0.54],[-0.64,-0.84],[-0.22,-0.92],[0.20,-0.80],
                 [0.54,-0.52],[0.76,-0.10],[0.70,0.34],[0.34,0.52],[-0.04,0.30]],
               l:[[0,1],[1,2],[2,3],[3,4],[4,5],[5,6],[6,7],[7,8]] },
    { n:"箕", p:[[-0.66,-0.62],[0.54,-0.68],[0.64,0.48],[-0.56,0.56]],
               l:[[0,1],[1,2],[2,3]] },

    /* ── 北方玄武：正下 ── */
    { n:"斗", b:2, p:[[-0.74,-0.44],[-0.26,-0.76],[0.10,-0.30],[-0.46,0.06],
                      [0.34,-0.04],[0.82,-0.44]],
               l:[[0,1],[1,2],[2,3],[3,0],[2,4],[4,5]] },
    { n:"牛", p:[[-0.88,0.40],[-0.62,-0.12],[-0.20,-0.44],[0.18,-0.44],
                 [0.52,-0.12],[0.80,0.42]],
               l:[[0,1],[1,2],[2,3],[3,4],[4,5]] },
    { n:"女", p:[[0,-0.64],[-0.58,0.46],[0.56,0.44],[0,0.04]],
               l:[[0,1],[1,2],[2,0]] },
    { n:"虚", k:.96, p:[[-0.86,0.12],[0.86,-0.10]], l:[[0,1]] },
    { n:"危", p:[[-0.60,-0.44],[0.60,-0.34],[0.04,0.62]],
               l:[[0,1],[1,2],[2,0]] },
    { n:"室", p:[[-0.18,-0.62],[0.16,0.58]], l:[[0,1]] },
    { n:"壁", k:.9, p:[[-0.24,-0.54],[0.26,0.52]], l:[[0,1]] },

    /* ── 西方白虎：正右 ── */
    { n:"奎", b:5, p:[[-0.90,-0.56],[-1.00,-0.14],[-0.90,0.34],[-0.66,0.68],[-0.34,0.78],
                      [0.04,-0.78],[0.38,-0.72],[0.66,-0.50],[0.86,-0.12],[0.78,0.34]],
               l:[[0,1],[1,2],[2,3],[3,4],[5,6],[6,7],[7,8],[8,9],[0,5],[4,9]] },
    { n:"娄", k:.80, p:[[-0.54,0.34],[0.54,0.38],[0.02,-0.54]],
               l:[[0,1],[1,2],[2,0]] },
    { n:"胃", k:.74, p:[[-0.36,-0.70],[-0.16,0.02],[0.32,0.70]],
               l:[[0,1],[1,2]] },
    /* 昴宿为星团，古图亦不连线：聚而不连，正是它认得出来的样子 */
    { n:"昴", k:.74, b:0, p:[[0,-0.04],[-0.44,-0.34],[-0.10,-0.58],[0.36,-0.48],
                             [0.52,-0.02],[0.24,0.42],[-0.34,0.34]], l:[] },
    { n:"毕", b:4, p:[[-0.86,-0.38],[-0.44,-0.24],[0,-0.16],[0.44,-0.22],[0.86,-0.36],
                      [0,0.30],[-0.34,0.68],[0.34,0.62]],
               l:[[0,1],[1,2],[2,3],[3,4],[2,5],[5,6],[5,7]] },
    { n:"觜", k:.55, p:[[-0.30,0.24],[0.30,0.20],[0.02,-0.26]],
               l:[[0,1],[1,2],[2,0]] },
    { n:"参", b:0, p:[[-0.64,-0.68],[0.58,-0.64],[-0.24,-0.04],[0.06,0.02],[0.36,-0.02],
                      [-0.62,0.70],[0.56,0.66]],
               l:[[0,2],[1,4],[2,3],[3,4],[2,5],[4,6]] },

    /* ── 南方朱雀：正上 ── */
    { n:"井", b:0, p:[[-0.70,-0.70],[0,-0.70],[0.70,-0.70],[0.70,0],
                      [0.70,0.70],[0,0.70],[-0.70,0.70],[-0.70,0]],
               l:[[0,1],[1,2],[2,3],[3,4],[4,5],[5,6],[6,7],[7,0],[1,5],[3,7]] },
    /* 鬼宿四星成方，中有一团积尸气 */
    { n:"鬼", k:.86, p:[[-0.34,-0.30],[0.32,-0.34],[0.36,0.28],[-0.30,0.32]],
               l:[[0,1],[1,2],[2,3],[3,0]], cl:[0.02,0,0.26] },
    { n:"柳", p:[[-0.84,-0.22],[-0.62,-0.56],[-0.24,-0.78],[0.18,-0.76],
                 [0.54,-0.54],[0.74,-0.16],[0.66,0.28],[0.38,0.62]],
               l:[[0,1],[1,2],[2,3],[3,4],[4,5],[5,6],[6,7]] },
    { n:"星", b:3, p:[[-0.86,0.44],[-0.56,0.06],[-0.24,-0.34],[0.02,-0.56],
                      [0.30,-0.28],[0.58,0.10],[0.86,0.42]],
               l:[[0,1],[1,2],[2,3],[3,4],[4,5],[5,6]] },
    { n:"张", k:.95, p:[[-0.74,-0.34],[-0.34,-0.62],[0.14,-0.64],[0.54,-0.40],
                        [0.70,0.06],[0.28,0.48]],
               l:[[0,1],[1,2],[2,3],[3,4],[4,5]] },
    /* 翼宿二十二星，成两行如双翼 */
    { n:"翼", p:[[-0.70,-0.54],[-0.36,-0.62],[0.00,-0.64],[0.36,-0.60],[0.68,-0.52],
                 [-0.88,0.40],[-0.52,0.50],[-0.12,0.56],[0.30,0.56],[0.68,0.48],[0.90,0.38]],
               l:[[0,1],[1,2],[2,3],[3,4],[5,6],[6,7],[7,8],[8,9],[9,10]] },
    { n:"轸", k:.88, p:[[-0.46,-0.40],[0.42,-0.46],[0.50,0.36],[-0.38,0.46]],
               l:[[0,1],[1,2],[2,3],[3,0]] }
  ];
var CX = 520, CY = 420;
  var D2R = Math.PI / 180;
  var f = function(n){ return Math.round(n * 100) / 100; };
  var P = function(r, a){
    return [CX + r * Math.cos(a * D2R), CY + r * Math.sin(a * D2R)];
  };
  /* 动画起点一律取「负的等价相位」。
     begin 写成正数时，页面刚开的那几秒它还没开始跑，盘上会是空的；
     写成 -x 秒，SMIL 认为它早就在循环里，第一帧就已在中途。 */
  function nb(t){
    return f(((t % 6) + 6) % 6 - 6) + 's';
  }

  /* 扇环：以圆心为原点、自 -deg 到 +deg、内 r1 外 r2 的一片。
     用于「整个卦位」的底光 —— 一片盖住三爻的扇形，而非一个小圆。 */
  function fanPath(r1, r2, deg){
    var a = deg * D2R, c = Math.cos(a), sn = Math.sin(a);
    return "M" + f(r1 * c) + " " + f(-r1 * sn) +
           "A" + r1 + " " + r1 + " 0 0 1 " + f(r1 * c) + " " + f(r1 * sn) +
           "L" + f(r2 * c) + " " + f(r2 * sn) +
           "A" + r2 + " " + r2 + " 0 0 0 " + f(r2 * c) + " " + f(-r2 * sn) + "Z";
  }
  /* 1=阳 0=阴，自初爻（内）至上爻（外） */
  var YAO = {
    "乾":[1,1,1], "兑":[1,1,0], "离":[1,0,1], "震":[1,0,0],
    "巽":[0,1,1], "坎":[0,1,0], "艮":[0,0,1], "坤":[0,0,0]
  };

  /* 先天八卦序：一区一上卦，区内八重轮下卦 */
  var ORDER8 = ["乾","兑","离","震","巽","坎","艮","坤"];

  /* 四象即四工作区：各领两个卦位，八方正好分尽 ——
     东震巽属青龙、南离坤属朱雀、西兑乾属白虎、北坎艮属玄武。
     六十四卦环本就「八区各主一上卦」，故一区一色，天然对得上；
     二十八宿的星点早分了四象之色，今卦位同色，四象便成了盘上纵横经纬：
     天区按星野著色，席按工作区分色。 */
  var SX_OF  = { 震:"qing", 巽:"qing", 离:"zhu", 坤:"zhu",
                 兑:"su",   乾:"su",   坎:"xuan", 艮:"xuan" };
  var SX_VAR = { qing:"--s-qing", zhu:"--s-zhu", su:"--s-su", xuan:"--s-xuan" };

  /* 六十四卦名：上卦（行）× 下卦（列）。
     鼎＝离上巽下，恒＝震上巽下，井＝坎上巽下，升＝坤上巽下，皆在其中 */
  var G64 = {
    "乾":{ "乾":"乾","兑":"履","离":"同人","震":"无妄","巽":"姤","坎":"讼","艮":"遁","坤":"否" },
    "兑":{ "乾":"夬","兑":"兑","离":"革","震":"随","巽":"大过","坎":"困","艮":"咸","坤":"萃" },
    "离":{ "乾":"大有","兑":"睽","离":"离","震":"噬嗑","巽":"鼎","坎":"未济","艮":"旅","坤":"晋" },
    "震":{ "乾":"大壮","兑":"归妹","离":"丰","震":"震","巽":"恒","坎":"解","艮":"小过","坤":"豫" },
    "巽":{ "乾":"小畜","兑":"中孚","离":"家人","震":"益","巽":"巽","坎":"涣","艮":"渐","坤":"观" },
    "坎":{ "乾":"需","兑":"节","离":"既济","震":"屯","巽":"井","坎":"坎","艮":"蹇","坤":"比" },
    "艮":{ "乾":"大畜","兑":"损","离":"贲","震":"颐","巽":"蛊","坎":"蒙","艮":"艮","坤":"剥" },
    "坤":{ "乾":"泰","兑":"临","离":"明夷","震":"复","巽":"升","坎":"师","艮":"谦","坤":"坤" }
  };

  /* 后天八卦：南上北下、左东右西 —— 依古图方位，不依地图形。
     八位只定方位，位上坐什么由会话表说了算。 */
  var SEATS = [
    { g:"离", a: -90 }, { g:"坤", a: -45 },
    { g:"兑", a:   0 }, { g:"乾", a:  45 },
    { g:"坎", a:  90 }, { g:"艮", a: 135 },
    { g:"震", a: 180 }, { g:"巽", a: 225 }
  ];
  var G2A = {};
  SEATS.forEach(function(x){ G2A[x.g] = x.a; });
  /* 六十四席在盘上的环形次序：八区按 SEATS 顺时针，区内八重按 ORDER8（0..63）。
     溢出到别象时靠它算「挨着谁」。 */
  var SEAT_RING = {};
  (function(){
    for (var sqi = 0; sqi < 8; sqi++){
      for (var sql = 0; sql < 8; sql++){
        SEAT_RING[SEATS[sqi].g + ORDER8[sql]] = sqi * 8 + sql;
      }
    }
  })();

  /* ── 会话 ──
     六十四卦即六十四席：一卦一席，席上可坐一会话，空着便是空着。
     up 是上卦 —— 它决定这条会话落在哪一区；
     low 是下卦 —— 决定它在区内第几重。
     一位可容八条（八重），所以八卦位只言「此方在忙什么」，
     真正的一对一，发生在六十四卦那一圈。
     s：live 运行 · wait 候旨 · done 完成 · idle 静 · （无记录即空）
     unread：done 之上再加一个「尚未查看」。有它才呼吸，没有则静。
     pin：是否在盘外挂注记（只挂四则以省目） */
  /* ── 数据 ──
     以下只是开机时的样子。宿主（DSH 插件）调 Workbench.update({...}) 整批替换即可，
     不必改动本文件任何一处绘图代码。 */
  var DATA = { sessions: [
    { up:"离", low:"乾", s:"live", pin:1, task:"八卦盘界面重构", meta:"12 步 · 3m24s" },
    { up:"兑", low:"巽", s:"live", pin:1, task:"重构路由系统",   meta:"27 步 · 8m41s" },
    { up:"震", low:"坎", s:"wait", pin:1, task:"等待你的确认",   meta:"4 步 · 待复" },
    { up:"坎", low:"坤", s:"idle", pin:1, task:"空闲待命",       meta:"0 步 · 静" },
    { up:"离", low:"坤", s:"idle",       task:"核对配色基线",   meta:"9 步 · 6m02s" },
    { up:"兑", low:"艮", s:"idle",       task:"整理插件清单",   meta:"5 步 · 2m11s" },
    { up:"离", low:"震", s:"idle",       task:"重构导出链路",   meta:"18 步 · 31m" },
    { up:"兑", low:"离", s:"idle",       task:"读《仪象考成》", meta:"3 步 · 48s" },
    { up:"乾", low:"离", s:"done", unread:1, task:"导出链路已就绪", meta:"18 步 · 31m" },
    { up:"坤", low:"兑", s:"done", unread:1, task:"配色基线已核",   meta:"9 步 · 6m02s" },
    { up:"巽", low:"震", s:"done",          task:"插件清单已整",   meta:"5 步 · 2m11s" }
  ], tools: null };

  /* ── 绘制 ──
     整盘由一张字符串重建，故每次更新即整盘重绘：
     不做差量，也不会有半旧半新的状态 —— 一共六十四个席位，重建不过毫秒之事。 */
  /* 一宿一器：二十八宿即二十八处入口 —— 插件、MCP、技能。
     悬停可辨其名（原生 title），点则入。 */
  var XKIND = ["插件", "MCP", "技能"];
  var XTOOL = [
    "auth-session","audit-log","db-schema","router-conf","fs-read","queue","cron",
    "object-store","metric","lint","cache","env-vars","docs","search",
    "git","shell","http","mail","tts","ocr","vision",
    "sql","index","chart","fetch","render","pdf","archive"
  ];

  var pendingBuild = false;
  /* 本轮派发还悬着（起手 → 最后一位落定）。这一段里「盘上原先没有、现在冒出来」
     的那一格，只能是这次派发新建的会话。 */
  var DISPATCH_WINDOW = 0;
  /* 「在位」不等结果、由数据直接起手的那几位，还在演。
     窗口要等它们演完才关 —— 不然第一位演到一半，窗口一关，
     同一轮里后面的目标就没人认了。 */
  var WAKING_IDS = {};
  /* ── 「赴位」的在场名册 ──
     数据说这一位刚上了八卦位（原来在重卦区、或是这次新建的），光就从重卦区飞到
     八卦位去。演出期间它还**没到**：重卦那一格保持原来的颜色（新建的就是空位灰），
     八卦位仍归原来那位 / 仍是空的。落定（settleTo）才一次换过来。
       ACTING[id] = { s0: 派发前它的状态, seat0: 派发前它的卦位（多半是空串） }
       SEAT_LAST  = { 卦名: id }，上一次画出来时八位上坐的是谁 —— 被顶下去的那位
                    要在演出期间坐回原位，不然那一位会当场空掉。
     这两样都是数据层算出来的，不读 DOM、不拍快照，也就没有「先画错再按回来」那一跳。 */
  var ACTING = {};
  var SEAT_LAST = {};
  /* 正在飞的（还在演，画盘要等它落定）：0 就没人在飞 */
  var FLYING = 0;
  /* 演出期间来的数据更新先记下，落定后由下一次数据自己补画 */
  var FLY_DIRTY = false;
  var ST_TOKENS = ['live', 'wait', 'done', 'unread', 'stale', 'void', 'idle'];
  var LAST_ZHI = null;
  var RAW_SESSIONS = null;
  /* 搜索框的会话全集：盘上只摆 64 席，搜索得能搜到全部 */
  var SEARCH_ROWS = null;
  var LAST_UPDATE_SIG = '';
  var LAST_HTML = null;      /* 上次画出来的那一版：一样就不再动 DOM */   /* 宿主喂来的原样数据，换象要重排时用 */

  function build(){
    /* 草稿期间不重画：盘上照旧，等「确定」那一下才换。
       主盘在遮罩后面也看得见一点，先变就等于「改一下就生效」了。 */
    if (PENDING) return;
    if (destroyed) return;
    if (!shadow.querySelector('#disk')) return;
  /* 上弦的那几秒不重画：环一旦被重建，正在拧的动画就没了。
     期间来的更新先记下，收尾时补一次。 */
  if (wbEl && wbEl.classList.contains('is-launch')) { pendingBuild = true; return; }
  /* 有人还在飞：整盘先不重画。动画挂的就是眼下这几个节点，一换就成了孤儿 ——
     光还在半路，重卦那一格却没了。数据照收（DATA 已经换过），画面等落定。
     这一位自己的样子由 settleTo 就地改，不靠重画。 */
  if (FLYING > 0){ FLY_DIRTY = true; return; }

  var SESS = DATA.sessions;

  /* ── 还在飞的那几位，按「还没到」画 ──
     实现方式就是把它们的状态与卦位退回派发前那一份（ACTING 里记着），
     于是重卦格保持原色（新建的保持空位灰）、八卦位仍归旧主或仍是空的。
     被它顶下去的那位，借 SEAT_LAST 坐回原位 —— 演出期间那一位该原样不动。
     这是「画的时候就画对」，第一帧就是旧样；不是先画成蓝再按回来。 */
  try {
    var actingOn = false;
    for (var ak in ACTING){ actingOn = true; break; }
    if (actingOn){
      SESS = SESS.map(function(x){
        var a = ACTING[x.id];
        if (!a) return x;
        var y = {};
        for (var k in x) y[k] = x[k];
        y.s = a.s0 || 'void';
        y.unread = 0;
        y.seat = a.seat0 || '';
        return y;
      });
      for (var gk in SEAT_LAST){
        var backId = SEAT_LAST[gk];
        if (!backId || ACTING[backId]) continue;
        for (var bi = 0; bi < SESS.length; bi++){
          if (SESS[bi].id != null && String(SESS[bi].id) === String(backId)){
            if (SESS[bi].seat) break;
            var bk = {};
            for (var k2 in SESS[bi]) bk[k2] = SESS[bi][k2];
            bk.seat = gk;
            SESS[bi] = bk;
            break;
          }
        }
      }
    }
  } catch (error) {}

  /* 来处扩散的幅度：写成变量，样式里只认这两条。
     挂在宿主元素上（不是 .wb）：整盘每次重建都换一个 .wb，
     写在它身上，下一帧就没了。自定义属性会从宿主一路继承进影子树。 */
  try {
    var varsHost = (shadow && shadow.host) ? shadow.host : wbEl;
    if (varsHost && varsHost.style){
      varsHost.style.setProperty('--gua-pw', String(guaOriginPowerNow()));
      varsHost.style.setProperty('--seat-pw', String(seatOriginPowerNow()));
    }
  } catch (error) {}

  /* 四方文案要的数：先数，后画 */
  var COUNT = { live: 0, wait: 0, idle: 0, done: 0, unread: 0, bg: 0 };
  SESS.forEach(function(x){
    if (x.s === "done" && x.unread) COUNT.unread++;
    else if (COUNT[x.s] != null) COUNT[x.s]++;
    /* 灰卦位（跑完已读）上后台还有任务在跑的：借用运行时的充能→发射动画 */
    if (x.bg && x.seat && x.s === "done" && !x.unread) COUNT.bg++;
  });
  /* 有没有活在跑：决定那一秒要不要去问调度台「忙不忙」 */
  BUSY_SEATS = (COUNT.live + COUNT.wait) > 0;

  /* 席位索引：卦名二字（上+下）即键 */
  var CELL = {};
  SESS.forEach(function(x){
    if (!x.up || !x.low || x.yao == null) return;
    var ck = x.up + x.low;
    if (!CELL[ck]) CELL[ck] = [];
    CELL[ck].push(x);
  });

  /* 每个四象的 64 卦位显示方式：本象会话数 ≤16 以卦位为单位（整卦点亮），>16 以爻为单位 */
  var QMODE = { qing: 0, zhu: 0, su: 0, xuan: 0 };
  SESS.forEach(function(x){
    if (!x.up) return;
    var qm0 = SX_OF[x.up];
    if (qm0) QMODE[qm0] += 1;
  });

  /* 卦位之状：一位一条会话，看的就是这一条 ——
     浅灰无会话、蓝在跑、橙候旨、绿点未读、深灰是跑完且已读。
     深灰不退位，八位满了才由后来者顶掉最早的那条深灰。 */
  var SEAT_ST = {};
  SEATS.forEach(function(seat){ SEAT_ST[seat.g] = "void"; });
  SESS.forEach(function(x){
    if (!x.seat) return;
    var xs = (x.s === "done" && x.unread) ? "unread" : x.s;
    SEAT_ST[x.seat] = (xs === "done") ? "stale" : xs;
  });
  /* 哪些经卦位上的会话后台还有任务在跑：只有灰卦位（普通跑完）会借此重播充能→发射 */
  var SEAT_BG = {};
  SESS.forEach(function(x){ if (x.seat && x.bg) SEAT_BG[x.seat] = 1; });

  /* 盘心 520,420，画布 1040×840（原 480,380 / 960×760）。
     放大不是靠压别的区域：里面这一层随盘微放大 6%，外面几环整体外推 42，
     让出来的径向给十二支那一圈（原来只有 25 宽，放不下十二个字；现为 46）。 */
  var R_TAIJI = 51, R_SEC = 64;
  /* 四象名之径：60（秒轨）与 82（辐条起点圆）两道圆的中线。
     蒙版挖洞与落字同用此值，故置于绘图之前。 */
  var R_SI = 75.5;
  var R_SPOKE_IN = 87, R_SPOKE_OUT = 150;   /* 轴止于卦外，不穿卦名与星宿 */
  var R_YAO = [109, 127, 145];
  var YAO_HALF = 23;          /* 阳爻半长 */
  var YAO_GAP  = 5.7;         /* 阴爻断口半宽 */
  /* 十二支之径：取八卦外界圈（154）与宿内圈（186）的中线，视觉上才居中 */
  var R_ZHI = 170;

  /* 生肖图标：24×24 极简线稿，圆头圆角，无填充 —— 笔画与色由 CSS 给。 */
  var ZODIAC = {
    '鼠': '<circle cx="12" cy="14.6" r="4.4"/><circle cx="7.4" cy="8.8" r="2.4"/><circle cx="16.6" cy="8.8" r="2.4"/>',
    '牛': '<circle cx="12" cy="14.6" r="4.4"/><path d="M8.8 10.6C6.4 9.8 5 7.8 4.6 5"/><path d="M15.2 10.6C17.6 9.8 19 7.8 19.4 5"/>',
    '虎': '<circle cx="12" cy="14.2" r="4.6"/><path d="M7.6 10.8 6.4 6.6l3.4 1.8"/><path d="M16.4 10.8l1.2-4.2-3.4 1.8"/><path d="M9.8 9.6h4.4M10.4 11.6h3.2"/>',
    '兔': '<circle cx="12" cy="15.6" r="4.2"/><path d="M8.6 12.2C7.8 8.8 8 4.8 9.6 4.8c1.4 0 1.2 3.8 1 7.2"/><path d="M15.4 12.2c.8-3.4.6-7.4-1-7.4-1.4 0-1.2 3.8-1 7.2"/>',
    '龙': '<circle cx="10" cy="8.4" r="3.4"/><path d="M7.8 5.6C7 3.4 7.6 2.2 9 2.8M12.2 5.6c.8-2.2.2-3.4-1.2-2.8"/><path d="M12.6 10.6c2.2 1.8 2.4 4 1.2 6-1 1.8-.6 3.2 1 3.8 1.4.5 2.6 0 3.2-1.2"/>',
    '蛇': '<path d="M8.6 8.6c3.4 0 4.6 2.4 3.4 5-1 2.4-.4 4.6 1.8 5.2 1.6.4 3-.2 3.6-1.4"/><circle cx="8.4" cy="6" r="2.4"/><path d="M7.6 3.4 7 1.8M9.2 3.4 9.8 1.8"/>',
    '马': '<ellipse cx="12" cy="14.4" rx="3.7" ry="5.4"/><path d="M9.4 9.4 8.2 5.8l2.8 1.9M14.6 9.4l1.2-3.6-2.8 1.9"/><path d="M10.4 7.2h3.2"/><path d="M10.6 17.2h2.8"/>',
    '羊': '<circle cx="12" cy="14.8" r="4.4"/><path d="M8.4 10.8C6 10.4 4.8 8.6 5.6 7.2c.8-1.2 2.2-.8 2 1"/><path d="M15.6 10.8c2.4-.4 3.6-2.2 2.8-3.6-.8-1.2-2.2-.8-2 1"/>',
    '猴': '<circle cx="12" cy="14" r="4.2"/><circle cx="6.8" cy="12.4" r="2.4"/><circle cx="17.2" cy="12.4" r="2.4"/><path d="M10 13v.01M14 13v.01"/>',
    '鸡': '<circle cx="12" cy="14.6" r="4.2"/><path d="M9.2 10.6C9 7.6 10 6.4 10.8 8 11.2 5.6 12.4 5.6 12.8 7.8 13.6 6.4 14.8 7.6 14.6 10.4"/><path d="M12 15.4 12 19 14.4 16.4"/>',
    '狗': '<circle cx="12" cy="13.8" r="4.2"/><path d="M7.6 10.8C5 11.4 4.4 15.2 6 17.6c1 1.4 2.2.6 1.8-1"/><path d="M16.4 10.8c2.6.6 3.2 4.4 1.6 6.8-1 1.4-2.2.6-1.8-1"/><path d="M12 15.2v.01"/>',
    '猪': '<circle cx="12" cy="14" r="4.6"/><path d="M8.6 10 7.6 6.4l3.2 1.8M15.4 10l1-3.6-3.2 1.8"/><ellipse cx="12" cy="15.6" rx="2.4" ry="1.8"/>',
  };
  var ANIMAL = ['鼠','牛','虎','兔','龙','蛇','马','羊','猴','鸡','狗','猪'];

  /* 二十八宿环：纳于经卦与重卦之间那一带。
     宿不作字，作星图 —— 一带之内二十八片小星野，故须留足厚度 */
  var R_ZHOU_IN = 186, R_ZHOU = 210.5, R_ZHOU_OUT = 235;

  /* 六十四卦环：一圈八区，区主上卦；区内八重，各统下卦。
     六爻由内而外，初爻贴内、上爻抵缘；三四爻之间留缝即「重」 */
  var R64 = [239, 244, 249, 254, 259, 264];
  var R64_HALF = 9.1, R64_GAP = 2.3, R64_NAME = 278;

  var R_RING = 292;

  var s = [];

  /* 四象名处的「桥洞」：四根正位之轴要穿过名字，故在蒙版上挖四个洞。
     只挖轴、不挖圆 —— 若用白色底片去盖，竖排的底片会把 60 与 82
     两道圆一并切出白口；蒙版只作用于辐条那一组，圆便毫发无伤。 */
  /* 洞须沿「放射方向」贯穿整条名带（58 至 82），不可只罩住字本身 ——
     否则字与太极之间会留下一小截游离的线头，看着像画漏了。
     径向贯穿之后，正位之轴一律止于名带外沿；运行者的连接，由 60 处的光核与涟漪交代。 */
  var KN_HOLE = [{ d: "L" }, { d: "R" }, { d: "T" }, { d: "B" }];
  var holes = "";
  KN_HOLE.forEach(function(k){
    if (k.d === "L") holes += '<rect x="' + f(CX - 87) + '" y="' + f(CY - 16) +
                              '" width="25" height="32" rx="3" fill="#000"/>';
    if (k.d === "R") holes += '<rect x="' + f(CX + 62) + '" y="' + f(CY - 16) +
                              '" width="25" height="32" rx="3" fill="#000"/>';
    if (k.d === "T") holes += '<rect x="' + f(CX - 16) + '" y="' + f(CY - 87) +
                              '" width="32" height="25" rx="3" fill="#000"/>';
    if (k.d === "B") holes += '<rect x="' + f(CX - 16) + '" y="' + f(CY + 62) +
                              '" width="32" height="25" rx="3" fill="#000"/>';
  });
  s.push('<defs><mask id="mSpoke" maskUnits="userSpaceOnUse" ' +
         'x="0" y="0" width="1040" height="840">' +
         '<rect x="0" y="0" width="1040" height="840" fill="#fff"/>' +
         holes + '</mask></defs>');

  /* ── 外环：细圆 + 48 刻度（自转） ── */
  s.push('<circle cx="' + CX + '" cy="' + CY + '" r="' + R_RING +
         '" fill="none" stroke="currentColor" stroke-width=".9" opacity=".5"/>');
  /* 内一道细线：盘缘成双，边才立得住 */
  s.push('<circle cx="' + CX + '" cy="' + CY + '" r="' + (R_RING - 3.6) +
         '" fill="none" stroke="currentColor" stroke-width=".6" opacity=".18"/>');

  s.push('<g class="ring-out">');
  for (var i = 0; i < 48; i++){
    var a = i * 7.5;
    var major = (i % 4 === 0);
    var len = major ? 14 : 8;
    var p1 = P(R_RING, a), p2 = P(R_RING + len, a);
    s.push('<line x1="' + f(p1[0]) + '" y1="' + f(p1[1]) +
           '" x2="' + f(p2[0]) + '" y2="' + f(p2[1]) +
           '" stroke="currentColor" stroke-width="' + (major ? .9 : .6) +
           '" opacity="' + (major ? .62 : .3) + '"/>');
  }
  s.push('</g>');

  /* 界圈：星宿环的外界，与重卦相隔 */
  s.push('<circle cx="' + CX + '" cy="' + CY + '" r="' + R_ZHOU_OUT +
         '" fill="none" stroke="currentColor" stroke-width=".7" opacity=".22"/>');

  s.push('<circle cx="' + CX + '" cy="' + CY + '" r="' + R_SPOKE_IN +
         '" fill="none" stroke="currentColor" stroke-width=".7" opacity=".13"/>');

  /* 刻度盘：只认最外那一圈环带。
     早先 fill="transparent" + pointer-events:all，等于拿一个半径三百零八的实心圆
     盖住整片盘 —— 点地支那一圈，命中的是它，浮层就开到刻度盘上去了。 */
  s.push('<circle class="scale-hit" data-scale="1" cx="' + CX + '" cy="' + CY +
         '" r="' + (R_RING + 16) + '" fill="none" stroke="transparent" ' +
         'stroke-width="28" style="pointer-events:stroke"/>');

  /* ── 整盘层 ── */
  s.push('<g class="plane">');

  /* 八卦外界圈：八根爻棒由此咬合为一个盘，而不是八个孤立的记号 */
  s.push('<circle cx="' + CX + '" cy="' + CY + '" r="' + (R_YAO[2] + 9) +
         '" fill="none" stroke="currentColor" stroke-width=".7" opacity=".14"/>');
  s.push('<circle cx="' + CX + '" cy="' + CY + '" r="' + (R_YAO[0] - 9) +
         '" fill="none" stroke="currentColor" stroke-width=".7" opacity=".09"/>');

  /* ── 二十八宿 · 星官图 ──
     不作宿名，作星野：一点为一星，一线连一象，形皆取其名。
     局部坐标 x 为切向、y 为径向（负向内、正向外）。
     寸许之地放不下实测星位，故舍其度数而取其形貌 ——
     星图之用在认得，不在准。

     宿序自角宿起。盘上左东、上南、右西、下北；
     二十八宿本循东→北→西→南之次，在纸上恰为逆行，故角度递减：
     角亢氐房心尾箕（苍龙，在左）→ 斗牛女虚危室壁（玄武，在下）→
     奎娄胃昴毕觜参（白虎，在右）→ 井鬼柳星张翼轸（朱雀，在上）。
     七宿正合九十度，四象之界因此落在上下左右四正上。

     p[0] 为该宿距星，古以之定宿度，故点略大一分。 */
  /* 二十八宿 · 星官图
     不作宿名，作星野：一点为一星，一线连一象。
     连法依《仪象考成》与苏州石刻天文图 —— 角二星如角、尾九星如钩、
     参七星如衡、井八星如井、昴七星聚而不连，各还其本来面目。
     形状之大小略作归一（小宿不放大、大宿不压扁），否则觜宿三点
     会胀成一片，参宿七星会挤成一团。

     局部坐标 x 为切向、y 为径向（负向内、正向外）。
     b 为该宿最亮之星（画大一号），k 为整体缩放。

     宿序自角宿起。盘上左东、上南、右西、下北，四象各居一正：
     苍龙正左、玄武正下、白虎正右、朱雀正上。
     二十八宿本循东→北→西→南之次，在纸上恰为逆行，故角度递减。 */


  var STEP28 = 360 / 28;
  var SI4 = ["qing", "xuan", "su", "zhu"];   /* 苍龙 · 玄武 · 白虎 · 朱雀 */
  /* 四象各归一正：苍龙正左、玄武正下、白虎正右、朱雀正上。
     每象七宿以其中宿（房、虚、昴、星）对准正位，
     于是四象不再斜挂半个象限，分野落于四隅而四象立于四正。 */
  var BASE4 = [180, 90, 0, -90];
  var SC_T = 15.6, SC_R = 16.2;              /* 星野半宽：切向、径向 */

  s.push('<circle cx="' + CX + '" cy="' + CY + '" r="' + R_ZHOU_IN +
         '" fill="none" stroke="currentColor" stroke-width=".6" opacity=".14"/>');

  /* 十二支各放一个工作区（跟四象区同一套）；星宿那圈挂功能入口 */
  var ZSLOTS = zhiSlots();
  LAST_ZHI = ZSLOTS;

  /* 回来时指一下：上次是从哪儿回来的，对应那一支的字就闪。
     面板仍按 panel id 认；从某个工作区的会话回来时，按这条会话的工作区认。 */
  function zhiOriginCls(zi){
    if (!ORIGIN || ORIGIN.id == null) return '';
    var z = LAST_ZHI && LAST_ZHI[zi];
    if (!z || !z.name) return '';
    if (ORIGIN.kind === 'panel') return String(z.id) === String(ORIGIN.id) ? ' is-origin' : '';
    if (ORIGIN.kind === 'session'){
      for (var i = 0; i < DATA.sessions.length; i++){
        var s = DATA.sessions[i];
        if (s && String(s.id) === String(ORIGIN.id)) return String(s.ws || '') === String(z.name) ? ' is-origin' : '';
      }
    }
    return '';
  }

  /* 宿位入口：一宿一个功能，从角宿起顺宿序坐；第一次坐下就固定 */
  var XSLOTS = (DATA.tools && DATA.tools.length) ? xiuSlots() : null;
  LAST_XIU = XSLOTS;
  var xiu = [];
  for (var xi = 0; xi < 28; xi++){
    var xd = XS[xi];
    var si = (xi / 7) | 0;
    var cen = si * 7 + 3;                    /* 本象第四宿，正当正位 */
    var xa = BASE4[si] - (xi - cen) * STEP28;
    var cs = Math.cos(xa * D2R), sn = Math.sin(xa * D2R);
    var bx = CX + R_ZHOU * cs, by = CY + R_ZHOU * sn;
    var tX = -sn, tY = cs;                   /* 切向单位向量 */
    var kk = xd.k || 1;
    var br = (typeof xd.b === "number") ? xd.b : -1;   /* 该宿最亮之星 */

    /* 星野以自身外接之中心居于宿位，而非以原点 ——
       各宿星数悬殊，若皆以原点对齐，一宿偏内一宿偏外，环带就成了散沙 */
    var vxs = [], vys = [];
    for (var ci = 0; ci < xd.p.length; ci++){
      vxs.push(xd.p[ci][0]); vys.push(xd.p[ci][1]);
    }
    var ox = (Math.min.apply(null, vxs) + Math.max.apply(null, vxs)) / 2;
    var oy = (Math.min.apply(null, vys) + Math.max.apply(null, vys)) / 2;

    var SP = function(q){
      return [bx + tX * (q[0] - ox) * SC_T * kk + cs * (q[1] - oy) * SC_R * kk,
              by + tY * (q[0] - ox) * SC_T * kk + sn * (q[1] - oy) * SC_R * kk];
    };

    var g = [];

    /* 先铺远晕，再连线，再压近晕与实核 ——
       次序一颠倒，晕就把星与线一起吃掉 */
    for (var hi = 0; hi < xd.p.length; hi++){
      var vh = SP(xd.p[hi]);
      g.push('<circle class="halo2" cx="' + f(vh[0]) + '" cy="' + f(vh[1]) +
             '" r="2.9"/>');
    }
    if (xd.cl){
      var vc = SP([xd.cl[0], xd.cl[1]]);
      g.push('<circle class="halo2" cx="' + f(vc[0]) + '" cy="' + f(vc[1]) +
             '" r="' + f(xd.cl[2] * SC_T * kk) + '"/>');
    }

    for (var li = 0; li < xd.l.length; li++){
      var v1 = SP(xd.p[xd.l[li][0]]), v2 = SP(xd.p[xd.l[li][1]]);
      g.push('<line x1="' + f(v1[0]) + '" y1="' + f(v1[1]) +
             '" x2="' + f(v2[0]) + '" y2="' + f(v2[1]) + '"/>');
    }

    for (var pi = 0; pi < xd.p.length; pi++){
      var vp = SP(xd.p[pi]);
      g.push('<circle class="halo" cx="' + f(vp[0]) + '" cy="' + f(vp[1]) +
             '" r="1.9"/>');
    }
    for (var qi = 0; qi < xd.p.length; qi++){
      var vq = SP(xd.p[qi]);
      g.push('<circle class="star" cx="' + f(vq[0]) + '" cy="' + f(vq[1]) +
             '" r="1.3"/>');
    }

    /* 宿即入口：挂了功能的宿可点（单击直达那个功能），空宿双击弹入口卡。
       颜色仍按四象；挂没挂看 class entry 与 data-entry。
       星图中间压一道大些的透明热区：星点太小，点不准就把整宿漏了。 */
    var xsEntry = (XSLOTS && XSLOTS[xi] && XSLOTS[xi].id != null) ? XSLOTS[xi] : null;
    var xiuOrigin = (ORIGIN && ORIGIN.kind === 'panel' && xsEntry && String(xsEntry.id) === String(ORIGIN.id)) ? ' is-origin' : '';
    var xiuHit = '<circle class="xs-hit" cx="' + f(bx) + '" cy="' + f(by) + '" r="20" fill="transparent" pointer-events="all"/>';
    xiu.push('<g class="xs ' + SI4[si] + (xsEntry ? ' entry' : '') + xiuOrigin + '" data-xiu="' + xd.n + '"' +
             (xsEntry ? ' data-entry="' + esc(String(xsEntry.id)) + '" data-title="' + esc(String(xsEntry.name || xsEntry.id)) + '"' : '') +
             (opts.settingsMode ? ' data-slot="' + xi + '"' : '') + '>' +
             xiuHit + g.join("") + '</g>');
  }

  /* 宿界：二十八道界石。四象之首那一界更长、更深，分野由此而分。
     四象居中之后，分野落于四隅，四正处正是各象之中宿。 */
  for (var xe = 0; xe < 28; xe++){
    var ea = 225 - xe * STEP28;
    var qb = (xe % 7 === 0);
    var b1 = P(R_ZHOU_IN, ea), b2 = P(R_ZHOU_IN + (qb ? 9 : 6), ea);
    xiu.push('<line class="xbound' + (qb ? ' is-q' : '') +
             '" x1="' + f(b1[0]) + '" y1="' + f(b1[1]) +
             '" x2="' + f(b2[0]) + '" y2="' + f(b2[1]) + '"/>');
  }

  s.push('<g class="xiu ring28">' + xiu.join("") + '</g>');

  /* ── 六十四卦环 ──
     六十四卦即六十四席：一卦一席，席上或坐一会话，或空着。
     三爻为经卦，六爻为重卦：八区各主一上卦，区内八重各统一下卦。
     初爻贴内、上爻抵缘，三四爻之间留一道缝，重卦的结构才看得见。
     一席一色：空者浅灰、有者深灰、运行浅蓝、候旨浅棕黄；
     后二者会呼吸，呼吸即「这席是活的」。 */
  /* 六十四卦环整盘旋转：包一层，凡卦名须反向自转，见 CSS */
  s.push('<g class="ring64">');
  for (var qk = 0; qk < 8; qk++){
    var upG = SEATS[qk].g;              /* 该方位之卦，即本区八重之上卦 */
    var cen = -90 + qk * 45;

    for (var qj = 0; qj < 8; qj++){
      var lowG = ORDER8[qj];
      var qa = cen - 22.5 + (qj + 0.5) * 5.625;
      var qc = Math.cos(qa * D2R), qs = Math.sin(qa * D2R);
      var qtx = -qs, qty = qc;          /* 切向 */
      var bits = YAO[lowG].concat(YAO[upG]);   /* 自初爻至上爻 */
      var recs = (CELL[upG + lowG] || []).slice().sort(function(a, b){ return (a.yao || 0) - (b.yao || 0); });
      var byYao = {};
      if (recs.length && (QMODE[SX_OF[upG]] || 0) <= 16){
        /* 卦位单位：一条会话占满一卦，6 条爻都是它的色 */
        for (var gy0 = 0; gy0 < 6; gy0++) byYao[gy0] = recs[0];
      } else {
        for (var ry = 0; ry < recs.length; ry++){
          if (recs[ry].yao != null && recs[ry].yao >= 0 && recs[ry].yao < 6) byYao[recs[ry].yao] = recs[ry];
        }
      }
      var primary = recs.length ? recs[0] : null;
      var yaoMarks = [], originMark = '';
      for (var qy = 0; qy < 6; qy++){
        var occRec = byYao[qy] || null;
        var yst = occRec ? ((occRec.s === "done" && occRec.unread) ? "unread" : occRec.s) : "void";
        var ycol = !occRec ? 'var(--g-empty)'
                 : (yst === "live")   ? 'var(--live)'
                 : (yst === "wait")   ? 'var(--waitc)'
                 : (yst === "unread") ? 'var(--urpulse)'
                 : 'var(' + SX_VAR[SX_OF[upG]] + ')';
        var ycls = 'g64-y ' + yst + (occRec && occRec.pin ? ' pin' : '');
        var yid = occRec ? ' data-yao-id="' + esc(String(occRec.id)) + '"' : '';
        var rq = R64[qy];
        var bx = CX + rq * qc, by = CY + rq * qs;
        var hMark = '', segs = '';
        function lmark(x1, y1, x2, y2){
          var at2 = f(x1) + '" y1="' + f(y1) + '" x2="' + f(x2) + '" y2="' + f(y2);
          segs += '<line x1="' + at2 + '"/>';
          /* 候旨那圈光垫一直备着（CSS 里默认藏），状态变成候旨时就地翻出来 */
          hMark += '<line class="h" x1="' + at2 + '"/>';
        }
        if (bits[qy]){
          lmark(bx + qtx * R64_HALF, by + qty * R64_HALF,
                bx - qtx * R64_HALF, by - qty * R64_HALF);
        } else {
          lmark(bx + qtx * R64_HALF, by + qty * R64_HALF,
                bx + qtx * R64_GAP,  by + qty * R64_GAP);
          lmark(bx - qtx * R64_GAP,  by - qty * R64_GAP,
                bx - qtx * R64_HALF, by - qty * R64_HALF);
        }
        var ymark = '<g class="' + ycls + '"' + yid + ' style="color:' + ycol + '">' + hMark + segs + '</g>';
        yaoMarks.push(ymark);
        if (occRec && ORIGIN && ORIGIN.kind === "session" && String(occRec.id) === String(ORIGIN.id)) originMark = ymark;
      }

      var nx = CX + R64_NAME * qc, ny = CY + R64_NAME * qs;
      var nameMark = '<text x="' + f(nx) + '" y="' + f(ny) +
               '" text-anchor="middle" dominant-baseline="central">' +
               G64[upG][lowG] + '</text>';

      var hr = (R64[0] + R64[5]) / 2;
      var hit = '<circle class="seat-hit" cx="' + f(CX + hr * qc) + '" cy="' + f(CY + hr * qs) + '" r="7.4" fill="transparent"/>';
      var idList = recs.map(function(rr2){ return String(rr2.id); });
      var seatAttr = ' data-cell="1" data-seat="' + upG + lowG + '"' +
                     (primary ? ' data-session="' + esc(String(primary.id)) + '"' : '') +
                     (idList.length ? ' data-ids="' + esc(idList.join(',')) + '"' : '');
      var cls2 = 'g64' + (recs.length ? ' seat' : '') + (originMark ? ' is-origin' : '');
      var seatOriginEcho = originMark ? '<g class="seat-echo">' + originMark + '</g>' : '';
      s.push('<g class="' + cls2 + '"' + seatAttr +
             ' style="color:var(--g-empty)">' +
             hit + seatOriginEcho + yaoMarks.join('') + nameMark + '</g>');
    }
  }
  s.push('</g>');

  /* 辐条先画，爻棒覆其上 —— 传动轴穿过齿条的错觉。
     运行之轴不终于卦，而直通中心那一圈秒轨：轴到得了的地方，会话就汇得到。
     轴上有一点流光，自卦位向心而流；抵轨那一瞬炸开一圈涟漪，
     余光再沿秒轨向两侧化开 —— 三件事同起同落，才是「汇」。 */
  /* 轴这一层：辐条、流光、涟漪、蓄能、汇点、八卦、卦名都放进来。
     启动时整根轴一起转，才不会「卦位转了、轴留在原地」。 */
  s.push('<g class="axle">');
  var li = 0, spokeL = [], chgBars = [], mtL = [];
  SEATS.forEach(function(seat){
    var a = seat.a;
    var st = SEAT_ST[seat.g] || "void";
    var outer = P(R_SPOKE_OUT, a);
    var tip = P(R_SEC, a);            /* 八轴同止于秒轨，无一截短 */
    var cls = (st === "void")   ? "spoke"
            : (st === "idle")   ? "spoke-idle"
            : (st === "wait")   ? "spoke-wait"
            : (st === "unread") ? "spoke-unread"
            : (st === "stale")  ? "spoke-stale"
            : (st === "done")   ? "spoke-done" : "spoke-live";

    /* 一粒光走完整条道：蓄 → 发 → 走 → 收。
       它与针之间有真实的前后关系：针一直在它后头追，追上的那一刻，正是它消失的那一刻。
       所以「被吸收」不是凭空消失 —— 是追上了。

       上一版出闸是一段 0.78 秒的匀速滑行。匀速没有起止，读作「平移」，不读作「运行」。
       改成两段：先在卦的内缘聚气一秒，气满了再一息出膛 ——
       有了「攒」和「放」，那个点才像被什么东西推出去的。

       周期六秒。B 定的是相位：B = (a + 180) / 60 − 5.4，八位各差 0.75 秒，与针天然同步。

       【追上的时刻算准了没有】针尖基准角 −74.6°、走 60°/秒；点落轨 1.38 秒、
       在 1.38→5.4 之间从 a 顺时针漂到 a+90（22.4°/秒）。角相等解出来是
       37.61·Δ = 187.7 → Δ = 4.9907 秒（Δ 是点自己周期里的时刻），与卦位无关。
       旧版的收走写在 5.30～5.39 秒，外晕更晚到 5.52 —— 针 4.99 秒已经压上去，
       光点却还亮半秒，「被吞」读成了「过一会自己灭」。
       今把本体、外晕、尾弧一起挪到 4.99 秒，收到干净只留 0.04 秒；
       相遇角 a+80.8°（4.9907 秒时 ramp = (4.9907−1.38)/4.02 ≈ .898）。 */
    var DRIFT = 90;                        /* 环上要走的角度：四分之一圈 */
    var SA = .23;                          /* 落轨（1.38 秒） */
    var SB = .90;                          /* 在轨走完、被收（5.4 秒） */
    /* 追上的时刻与相遇角：由针 60°/秒、点 22.39°/秒解出，见上面注释。
       4.9907 秒 / 6 = .83178；收到干净留 0.04 秒（.0067）→ .8385。
       环从相遇弹开，用 0.33 秒散尽（与充能涟漪同长）。 */
    var HIT_T   = 4.9907;
    var HIT_DEG = 80.84;                    /* 相遇处相对卦位角转过的度数 */
    var T_HIT   = f(HIT_T / 6);             /* .8318 */
    var T_GONE  = f((HIT_T + 0.04) / 6);    /* .8385 */
    var T_RING  = f((HIT_T + 0.08) / 6);    /* .8451 */
    var T_RING2 = f((HIT_T + 0.19) / 6);    /* .8634 */
    var T_GONE2 = f((HIT_T + 0.33) / 6);    /* .8868 */
    var BK = ((a + 180) / 60 - 5.4 + 12) % 6;
    var B2 = nb(BK);
    /* 蓄能自「正上一发发射之时」起算，故整条时间轴后移一拍：
       每一发落地，卦位即刻重新开始充能，六秒蓄满，再到下一次发射 —— 中间没有空档。 */
    var CHB2 = nb(BK + SA * 6);
    var from = P(R_SPOKE_OUT, a);          /* 底流走整条轴：卦位外沿到秒轨 */
    /* 蓄能之处：卦的内缘（r 92），正在爻棒与四象名之间那条空白带上。
       曾放在卦外的 R_SPOKE_OUT＝141，那里离卦名只十二单位，环一张开就压住字了。
       气本来就该从卦的里侧攒起，再从那里被吸向盘心 —— 放在内缘，语义上也更正。 */
    /* 汇：收在卦位图标**自己的中心** —— 三爻的中线（r 120 = 中爻）。
       之前放在 92（爻的内缘、朝盘心的那一侧），读起来像「卦位前面浮着一个点」，
       不像「这一块自己聚成一点」。所以既要挪到 120，也必须画在爻之上 ——
       爻是实心的，画在下面只会从缝里漏一漏，仍旧看着在外头。 */

    /* 轴：先画，爻棒与卦名覆其上 —— 读作轴从齿间露出 */
    spokeL.push('<line x1="' + f(outer[0]) + '" y1="' + f(outer[1]) +
                '" x2="' + f(tip[0]) + '" y2="' + f(tip[1]) +
                '" data-spoke="' + seat.g + '" class="' + cls + '"/>');

    /* ── 已完成 · 未读：绿光在充能点上呼吸 ──
       位置与运行时的充能点同处一处（r 95，卦位前端那条轴上）：
       同一个点，长了两种意思 —— 蓝的在攒，攒满就发；绿的不攒，就在那儿等你。

       只有一点：它自己呼吸 —— 明暗起伏，顺带胀一点点。
        （从前外面还套着两圈：一道描边、一道晕，都去掉了 ——
        外圈固定不动地亮着，看着像给点套了个环，不如让点自己呼吸。）
       相位按方位错开，八位不同步 —— 八团绿光同时亮就是信号灯，不是呼吸。 */
    if (st === "unread"){
      var UX = f(R_YAO[0] - 8);
      var dk = dotSizeNow();
      var uoff = (Math.round((a + 450) / 45) % 8) * 0.42 - 0.9;
      var uds = ' data-off="' + f(uoff) + '"';
      s.push('<g transform="translate(' + CX + ',' + CY + ')">' +
             '<g transform="rotate(' + a + ')">' +
               '<circle class="ur ur-core" cx="' + UX + '" cy="0" r="' + f(3 * dk) + '"' +
                 'fill="var(--urpulse)"' + uds + '/>' +
             '</g></g>');
    }

    /* 灰卦位（普通跑完）后台还有任务：整套照搬运行中的「充能 → 发射」，
       配色换成跑完的灰（没在运行的灰）。节奏、轨迹都不变。 */
    var bgAnim = !!(SEAT_BG[seat.g] && (st === "stale" || st === "done"));
    if (st === "live" || bgAnim){
      var cMain = bgAnim ? 'var(--g-stale)' : 'var(--live)';
      var cBrand = bgAnim ? 'var(--g-stale)' : 'var(--brand)';
      var cPart = bgAnim ? 'var(--bgjob-part)' : 'var(--live3)';
      var cBar = bgAnim ? 'var(--bgjob-deep)' : 'var(--brand)';
      /* 底流：通道常在。两处错开，免得八根齐步走 */
      var db = (li % 2) ? -3.6 : 0;
      li++;
      s.push('<line x1="' + f(from[0]) + '" y1="' + f(from[1]) +
             '" x2="' + f(tip[0]) + '" y2="' + f(tip[1]) +
             '" class="spoke-flow-b" style="animation-delay:' + db + 's' +
             (bgAnim ? ';stroke:' + cMain : '') + '"/>');

      var FAN = fanPath(R_YAO[0] + 1, R_YAO[2] - 1, 10.5);
      var CK  = '0;.5;.88;.96;.99;1';

      /* 扇面：只用来填爻之间的缝，故压在爻之下。
         它不承担「整块在充能」这件事 —— 那是三根爻自己变深做的。 */
      s.push('<g transform="translate(' + CX + ',' + CY + ')">' +
        '<g transform="rotate(' + a + ')">' +
          '<path d="' + FAN + '" fill="' + cMain + '" opacity="0">' +
            '<animate attributeName="opacity" values=".01;.04;.07;.11;0;0" ' +
            'keyTimes="' + CK + '" dur="6s" begin="' + CHB2 + '" repeatCount="indefinite"/></path>' +
        '</g></g>');

      /* ── 汇：卦心那一点 ──
         它必须压在三爻之上：爻是实心的，画在下面就被吃掉大半，
         只剩朝盘心那一侧的缝里露出一点，于是看着像在卦位「前面」。
         一圈细环由 r 30 缓缓收到 3 —— 这是「气往中心去」的那道动线；
         环是细线，压在爻上也不遮卦象。 */
      var hv = '';

      /* ── 充能：五颗粒子，一粒一粒从卦位背后穿到前面来 ──
         上一版做错了地方：粒子太细、又被描边冲淡，读成一道细线束。
         这一版只做一件事 —— 让它是「一颗圆点」。

         出发在卦位外沿之外（142），终点是卦位前端那颗充能点（95）：
         于是它从卦位的「背后」一路穿到「前面」，中间穿过三根爻。
         沿途被爻盖住的那一瞬不必躲 —— 穿过去再露出来，正好交代了前后。

         五颗，间隔一点二秒，一粒接一粒。
         要紧的是「间隔绕一圈闭合」：末颗 .85 到下一轮首颗 .05（即 1.05）也是 .20，
         流里没有缝。上一版末颗 .84、下轮首颗 .20，中间隔了 .36 —— 是别处的两倍，
         而发射正好落在这段空档里（约 .94），于是读作「粒子停了一下才发射」。
         每颗落进充能点，就在那儿弹一圈涟漪 —— 那是「这一颗收到了」的回执；
         攒够五颗，气团最满，才有资格往外发。 */
      /* 充能点与发射起点必须是同一处。
         从前这里写作 95、发射起点写作 96 —— 差的那一个单位是笔误级别的偏差，
         盘小的时候看不出。d4ce881 把 R_YAO[0] 从 103 提到 109，
         充能点跟着公式走到 101，发射起点那串却还钉在 96，
         于是卦位上明摆着两个点：外一个在攒气（101），内一个在等出膛（96）。
         今两处共用 R0，谁也不会再单独漂。 */
      var R0 = R_YAO[0] - 8;           /* 充能点＝发射起点：101，紧贴内爻外沿 */
      var RC = f(R0);
      var RP = f(R_SPOKE_OUT + 1);     /* 出发：151，卦位外沿之外 */
      var AT = [.05, .25, .45, .65, .85];   /* 五颗抵达，间隔 .20，绕一圈刚好闭合 */
      var FT = .36;                          /* 每颗飞二点一六秒：是间隔的 1.8 倍，故路上常有两颗 */

      /* 气：随每一颗落下长一档。它是「攒到第几颗」的凭据 */
      hv += '<circle cx="' + RC + '" cy="0" r="2" fill="' + cBrand + '" opacity="0">' +
            '<animate attributeName="r" values="2;2.6;3.2;3.8;4.4;5;3;2" ' +
            'keyTimes="0;.05;.25;.45;.65;.85;.952;1" dur="6s" begin="' + CHB2 + '" ' +
            'repeatCount="indefinite"/>' +
            '<animate attributeName="opacity" values="0;.10;.16;.22;.28;.34;.42;.42;0;0" ' +
            'keyTimes="0;.05;.25;.45;.65;.85;.90;.94;.955;1" dur="6s" begin="' + CHB2 + '" ' +
            'repeatCount="indefinite"/></circle>';

      /* 核：攒满五颗才实起来，末了连跳两下 —— 这是交给秒轨的那一点 */
      hv += '<circle cx="' + RC + '" cy="0" r="2.4" fill="' + cBrand + '" opacity="0">' +
            '<animate attributeName="opacity" ' +
            'values="0;0;0;0;0;.30;.62;.9;.62;1;.7;1;0;0" ' +
            'keyTimes="0;.05;.25;.45;.65;.85;.88;.915;.928;.938;.948;.958;.970;1" ' +
            'dur="6s" begin="' + CHB2 + '" repeatCount="indefinite"/>' +
            '<animate attributeName="r" values="1.7;1.8;1.9;2;2.2;2.6;3.2;4.4;1.9;1.9" ' +
            'keyTimes="0;.05;.25;.45;.65;.85;.92;.958;.972;1" dur="6s" begin="' + CHB2 + '" ' +
            'repeatCount="indefinite"/></circle>';

      /* ── 五颗粒子 ──
         起初一颗粒子飞一点零二秒、间隔零点九六秒，等于「一颗进、下一颗才出」，
         画面上永远只有一个点。现在每颗飞一点九八秒，比间隔长一倍，
         于是任何一刻都有两颗在路上 —— 这才读得出「一直在充」，而不是「来一颗算一颗」。

         行程慢下来还有个好处：穿过三根爻的那一段看得清了，
         「从背后钻进去、从前面出来」这层关系才成立。

         描边去掉了。白边本是为了让它在爻上浮出来，代价是圆点外多了一圈硬边，
         看着像个珠子。但白边一去，同色的点在深蓝的爻上就彻底隐形了 ——
         七个单位的行程里有一多半走在爻上，等于大半时间「没有点」。
         所以改用浅一档的蓝：在爻上是亮的一点，在纸面上是淡的一点，两处都分得开，
         又没有那圈硬边。 */
      var PART_LEN = 4, PART_W = 2.2;   /* 短线：长 4、粗 2.2，圆头 */
      for (var pi = 0; pi < 5; pi++){
        var t1 = AT[pi], t0 = t1 - FT;
        /* begin 往前推到这颗的出发时刻：第一颗的出发落在周期起点之前，
           用负偏移让它在上一轮就已经上路 —— keyTimes 只能在零到一之间。

           注意 CHB2 是 nb() 出来的字符串，末尾带 s。拿它直接做加法，会拼成
           「-2.52s-0.78」这种非法 begin，整条动画静默失效 —— 点一个都不会出现。
           所以这里重算一遍数值相位，与 CHB2 同相，但不带单位。 */
        var ch2 = ((BK + SA * 6) % 6 + 6) % 6 - 6;
        var bp = f(ch2 + t0 * 6) + 's';
        var kA = f(FT * .40), kB = f(FT * .72);
        /* 形状是一根沿轴的短线：细、圆头、颜色取运行蓝（不是浅一档的点）。
           它在径向上有长度，穿爻那一段才读得出「一段光在往里走」。 */
        var p1 = [RP, RP, RP + (RC - RP) * .45, RP + (RC - RP) * .80, RC, RC];
        var p2 = p1.map(function(v){ return v + PART_LEN; });
        hv += '<line x1="' + f(p1[0]) + '" y1="0" x2="' + f(p2[0]) + '" y2="0" ' +
              'stroke="' + cPart + '" stroke-width="' + PART_W + '" stroke-linecap="round" opacity="0">' +
              '<animate attributeName="x1" values="' + p1.map(f).join(';') + '" ' +
                'keyTimes="0;0.001;' + kA + ';' + kB + ';' + f(FT) + ';1" ' +
                'dur="6s" begin="' + bp + '" repeatCount="indefinite"/>' +
              '<animate attributeName="x2" values="' + p2.map(f).join(';') + '" ' +
                'keyTimes="0;0.001;' + kA + ';' + kB + ';' + f(FT) + ';1" ' +
                'dur="6s" begin="' + bp + '" repeatCount="indefinite"/>' +
              '<animate attributeName="opacity" values="0;0;1;1;1;0;0" ' +
                'keyTimes="0;0.001;.02;' + f(FT * .86) + ';' + f(FT - .008) + ';' +
                f(FT) + ';1" dur="6s" begin="' + bp + '" ' +
                'repeatCount="indefinite"/></line>';
      }

      /* ── 五圈涟漪：每颗落进充能点时弹一下 ──
         这是「收到了」的回执。没有它，粒子只是消失；
         有了它，才有那一下「叮」—— 你上次指出的，就是这一下没了。 */
      for (var ri = 0; ri < 5; ri++){
        var t = AT[ri];
        var ka = f(t - .004), kb = f(t), kc = f(t + .055);
        hv += '<circle cx="' + RC + '" cy="0" r="3" fill="none" ' +
              'stroke="' + cMain + '" stroke-width="1.5" opacity="0">' +
              '<animate attributeName="r" values="3;3.6;11.5;13" ' +
              'keyTimes="0;' + kb + ';' + kc + ';1" dur="6s" begin="' + CHB2 + '" ' +
              'repeatCount="indefinite"/>' +
              '<animate attributeName="opacity" values="0;0;.72;.34;0;0" ' +
              'keyTimes="0;' + ka + ';' + kb + ';' + f(t + .022) + ';' + kc + ';1" ' +
              'dur="6s" begin="' + CHB2 + '" repeatCount="indefinite"/></circle>';
      }
      /* 位置全由 SMIL 给：cx 管「在哪一圈上」，rotate 管「在圆心哪一侧」。
         出发点就是充能点 R0 —— 气攒满的那一处，也是点出膛的那一处；
         先穿出去，再冲进秒轨。

         落点必须是 R_SEC 本身，不能写死。这一串原先是 60 —— 那是盘放大之前
         的秒轨半径；d4ce881 把 R_SEC 从 60 提到 64、太极 48 提到 51，
         这一串没跟着改，于是点落在轨道里侧四个单位，尾弧却仍画在 64 上，
         看着就是「点没压在圈上」。今改为按 R_SEC 推，以后再挪盘也不会脱轨。 */
      var RIDE = [R0, R0, R0 - 15, R0 - 25, R0 - 35, R_SEC, R_SEC];
      var RIDE_V = RIDE.join(';');
      function rideX(){
        return '<animate attributeName="cx" values="' + RIDE_V + '" ' +
               'keyTimes="0;.17;.195;.21;.222;.23;1" dur="6s" begin="' + B2 + '" ' +
               'repeatCount="indefinite"/>';
      }

      /* 尾巴渐变的 id：每席一个。八席可能同时跑，共用一个 id 时浏览器只认头一个，
         万一将来那一个被收走，剩下几席的尾巴就一起没色了。 */
      var gid = 'mtG' + li;

      /* 外面这层 translate 不能省：animateTransform 会替换掉 transform 属性，
         若把 translate 写在 .mt 自己身上，动画一开就被抹掉，点会飞到左上角去。 */
      mtL.push('<g transform="translate(' + CX + ',' + CY + ')">' +
        '<g transform="rotate(' + a + ')">' + hv + '</g>' +

        '<g class="mt">' +
        '<animateTransform attributeName="transform" type="rotate" ' +
        'values="' + a + ';' + a + ';' + (a + DRIFT) + ';' + (a + DRIFT) + '" ' +
        'keyTimes="0;' + SA + ';' + SB + ';1" dur="6s" begin="' + B2 + '" repeatCount="indefinite"/>' +

        /* 尾晕：位置故意慢半拍（.02 约 0.12 秒），于是出膛时它落在点后头，
           拖出一小截光。只有滞后才有「拖」—— 同步的两个圆只是同一个圆。 */
        '<circle cy="0" r="4.6" fill="' + cMain + '" opacity="0">' +
          '<animate attributeName="cx" values="' + RIDE_V + '" ' +
          'keyTimes="0;.19;.21;.225;.237;.245;1" dur="6s" begin="' + B2 + '" ' +
          'repeatCount="indefinite"/>' +
          '<animate attributeName="opacity" values="0;0;.36;0;0" ' +
          'keyTimes="0;.18;.215;.262;1" dur="6s" begin="' + B2 + '" ' +
          'repeatCount="indefinite"/></circle>' +

        /* 尾巴：跟秒针同一套做法 —— 不是描出来的等粗弧线，是一块实心彗形。
           描边画不出粗细变化：头尾一样粗、两端都是圆头，读作一段胶带。
           填出来的形状才能从尾尖长到齐头，末百分之十再收成圆头（needleShape 的原样算法）。
           配色也同针：沿尾轴一道渐变，尾端全透明、贴住点的那头才是实色 ——
           于是尾巴是「淡出去」的，不是整条一起亮。
           渐变写在每一席自己的 <defs> 里、id 带席号；userSpaceOnUse 的坐标
           就是这一席局部的那条弧，随该席一起转，不会错位。 */
        '<defs><linearGradient id="' + gid + '" gradientUnits="userSpaceOnUse" ' +
          'x1="' + f(R_SEC * Math.cos(-22 * D2R)) + '" y1="' + f(R_SEC * Math.sin(-22 * D2R)) + '" ' +
          'x2="' + f(R_SEC * Math.cos(-2 * D2R)) + '" y2="' + f(R_SEC * Math.sin(-2 * D2R)) + '">' +
          '<stop offset="0" stop-color="' + cMain + '" stop-opacity="0"/>' +
          '<stop offset=".26" stop-color="' + cMain + '" stop-opacity=".5"/>' +
          '<stop offset=".58" stop-color="' + cMain + '" stop-opacity=".9"/>' +
          '<stop offset="1" stop-color="' + cMain + '" stop-opacity="1"/>' +
        '</linearGradient></defs>' +
        '<path class="mt-tail" d="' + needleShape(-22, -2, 4.2, 0.5) + '" fill="url(#' + gid + ')">' +
          '<animate attributeName="opacity" values="0;0;.46;.46;0;0" ' +
          'keyTimes="0;.24;.29;' + T_HIT + ';' + T_GONE + ';1" dur="6s" begin="' + B2 + '" ' +
          'repeatCount="indefinite"/></path>' +

        /* 外晕：让它是一粒光，不是一颗石子。落轨那一瞬略亮，是「到位」的一下 */
        '<circle cy="0" r="6.4" fill="' + cMain + '" opacity="0">' + rideX() +
          '<animate attributeName="opacity" values="0;0;.21;.14;0;0" ' +
          'keyTimes="0;.18;.24;.28;' + T_HIT + ';' + T_GONE + ';1" dur="6s" begin="' + B2 + '" ' +
          'repeatCount="indefinite"/></circle>' +

        /* 本体：一粒实的。落轨后走到被针吞掉 —— 先缩一下再没，收小的那个动作
           留在 0.04 秒里，只当是「被压住」，不是「自己缩小」。 */
        '<circle cy="0" r="3" fill="' + cMain + '" opacity="0">' + rideX() +
          '<animate attributeName="r" values="4.6;3;3;1.2;1.2" ' +
          'keyTimes="0;.23;' + T_HIT + ';' + T_GONE + ';1" ' +
          'dur="6s" begin="' + B2 + '" repeatCount="indefinite"/>' +
          '<animate attributeName="opacity" values="0;.95;.95;0;0" ' +
          'keyTimes="0;.17;' + T_HIT + ';' + T_GONE + ';1" dur="6s" begin="' + B2 + '" ' +
          'repeatCount="indefinite"/></circle>' +
        '</g>' +

        /* 被吞掉那一下：从相遇点弹出一圈浅环，与充能时每颗粒子落进充能点
           弹的那圈同一个做法（细线、r 3→13、.33 秒）。它留在原地散开，
           故另起一层、角度写死成相遇角 —— 跟着点漂的话，环会往边上溜。 */
        '<g transform="rotate(' + f(a + HIT_DEG) + ')">' +
          '<circle cy="0" r="3" fill="none" stroke="' + cMain + '" stroke-width="1.5" opacity="0">' +
            rideX() +
            /* keyTimes 必须首 0 尾 1，SMIL 才认；少写那个 1，整条 r 动画会被丢掉 ——
               环就只剩透明度在变，看着是「原地闪」，不是「扩出去」。 */
            '<animate attributeName="r" values="2.5;3;11;13;13" ' +
            'keyTimes="0;' + T_HIT + ';' + T_RING + ';' + T_GONE2 + ';1" ' +
            'dur="6s" begin="' + B2 + '" repeatCount="indefinite"/>' +
            '<animate attributeName="opacity" values="0;0;.72;.34;0;0" ' +
            'keyTimes="0;' + T_HIT + ';' + T_RING + ';' + T_RING2 + ';' + T_GONE2 + ';1" ' +
            'dur="6s" begin="' + B2 + '" repeatCount="indefinite"/></circle>' +
        '</g>' +
        '</g>');

      /* ── 蓄的主体：这三根爻本身 ──
         爻只做一件事：整块转深，走到九成即满 —— 之后亮的是涡与中心。
         同时亮的东西太多就没有焦点，这一版把「亮」让给了旋进来的光。 */
      var yb = YAO[seat.g];
      var ca = Math.cos(a * D2R), sa = Math.sin(a * D2R);
      var tX = -sa, tY = ca;
      var gb = '<g class="chg-bar">';
      gb += '<animate attributeName="opacity" ' +
            'values="0;.1;.26;.44;.6;.72;.8;.86;0;0" ' +
            'keyTimes="0;.1;.24;.38;.52;.66;.8;.93;.958;1" dur="6s" ' +
            'begin="' + CHB2 + '" repeatCount="indefinite"/>';
      gb += '<g stroke="' + cBar + '" stroke-linecap="butt" stroke-width="7.4">' +
            '<animate attributeName="stroke-width" ' +
            'values="7.4;7.4;7.6;7.8;8;8.2;8.4;7.4" ' +
            'keyTimes="0;.2;.4;.56;.7;.82;.93;1" dur="6s" ' +
            'begin="' + CHB2 + '" repeatCount="indefinite"/>';
      for (var qy = 0; qy < 3; qy++){
        var rr = R_YAO[qy];
        var gx = CX + rr * ca, gy = CY + rr * sa;
        var sg = yb[qy] ? [[-YAO_HALF, YAO_HALF]]
                        : [[-YAO_HALF, -YAO_GAP], [YAO_GAP, YAO_HALF]];
        for (var sj = 0; sj < sg.length; sj++){
          gb += '<path d="M' + f(gx + tX * sg[sj][0]) + ' ' + f(gy + tY * sg[sj][0]) +
                'L' + f(gx + tX * sg[sj][1]) + ' ' + f(gy + tY * sg[sj][1]) + '"/>';
        }
      }
      gb += '</g></g>';
      chgBars.push(gb);
    }
  });
  s.push('<g mask="url(#mSpoke)">' + spokeL.join("") + '</g>');

  /* 八卦：切向直棒 */
  SEATS.forEach(function(seat){
    var a = seat.a, st = SEAT_ST[seat.g] || "void";
    var bits = YAO[seat.g];
    var cxm = Math.cos(a * D2R), sym = Math.sin(a * D2R);
    var tx = -sym, ty = cxm;            /* 切向单位向量 */

    var d = "";
    bits.forEach(function(isYang, k){
      var r = R_YAO[k];
      var cx = CX + r * cxm, cy = CY + r * sym;

      function bar(h1, h2){
        return '<line x1="' + f(cx + tx * h1) + '" y1="' + f(cy + ty * h1) +
               '" x2="' + f(cx + tx * h2) + '" y2="' + f(cy + ty * h2) + '"/>';
      }

      if (isYang){
        d += bar(-YAO_HALF, YAO_HALF);
      } else {
        d += bar(-YAO_HALF, -YAO_GAP);
        d += bar(YAO_GAP, YAO_HALF);
      }
    });

    var ids = [];
    SESS.forEach(function(x){
      if (x.seat === seat.g) ids.push(String(x.id));
    });
    var gp = P(R_YAO[1], seat.a);
    var hitG = '<circle class="gua-hit" cx="' + f(gp[0]) + '" cy="' + f(gp[1]) + '" r="30" fill="transparent"/>';
    var guaOrigin = (ORIGIN && ORIGIN.kind === "session" && ids.indexOf(String(ORIGIN.id)) >= 0) ? " is-origin" : "";
    /* 来处：把这三爻原样复制一份，从原位往外扩、边扩边淡。
       色不用提醒色 —— 这一位本来是什么色（在跑是亮蓝、候旨是棕黄、
       安静是灰）就扩什么色，认的是「这一卦」而不是「一个统一的记号」。
       经卦不再有描边那一路，只有这一种。 */
    var guaOriginEcho = guaOrigin ? '<g class="gua-echo">' + d + '</g>' : '';
    s.push('<g class="gua ' + st + guaOrigin + '"' +
           ' data-trigram="' + seat.g + '" data-ids="' + ids.map(esc).join(",") + '"' +
           (ids.length === 0 ? ' data-empty="1"' : '') + '>' + hitG + guaOriginEcho + d + '</g>');
  });

  /* 蓄的高亮爻压在八卦之后：先有爻，才谈得上「把爻加深」 */
  if (chgBars.length) s.push(chgBars.join(""));
  /* 汇点与那粒光在最上层：汇点是卦心的一点，必须盖在爻上才看得见 */
  if (mtL.length) s.push(mtL.join(""));

  /* 十二支：占原来经卦名那一圈，三十度一支。
     子在下、午在上 —— 盘上离卦居南，南上北下；支序顺行如钟面：
     子（下）丑 寅 卯（左）辰 巳 午（上）未 申 酉（右）戌 亥。
     子午卯酉为四正，墨色稍重，与四隅分开。

     这一圈放工作区：一支一个工作区（见 zhiSlots）。
     放了工作区的那一支上色，空着的仍是灰 —— 灰是「这儿还没有东西」，不是「坏了」。 */
  var RING = (DATA.ring === 'icon' || DATA.ring === 'animal') ? DATA.ring : 'zhi';

  /* 整圈的热区垫在最下层：它接的是「支与支之间的缝」。
     SVG 没有 z-index，命中只认文档顺序靠后的那个 ——
     故这道圆必须先画，十二个支各自的落点后画，才能盖在它上面。 */
  s.push('<circle class="zhi-hit" data-zhi="1" cx="' + CX + '" cy="' + CY +
         '" r="' + R_ZHI + '" fill="none" stroke="transparent" stroke-width="38" ' +
         'style="pointer-events:stroke"/>');

  /* 十二支各自的落点。先画在下层？不 —— 它得压在地支字之上才点得着字，
     故仍在环内、字之后；而整圈那道热区（zhi-hit）另画在最下层，
     只接支与支之间的缝：缝里点出来的，是整圈的浮层（转速与入口色）。 */
  function zhiSeats(){
    var out = [], zs = LAST_ZHI || [];
    for (var zk = 0; zk < 12; zk++){
      var zt = zs[zk] || null;
      var zname = zt ? String(zt.name || '') : '';
      var zwid = zt ? String(zt.id != null ? zt.id : zname) : '';
      var zp2 = P(R_ZHI, 90 + zk * 30);
      out.push('<circle class="zhi-seat" cx="' + f(zp2[0]) + '" cy="' + f(zp2[1]) +
               '" r="20" data-zseat="' + zk + '"' +
               (zname ? ' data-zws="' + esc(zname) + '"' +
                         ' data-zwid="' + esc(zwid) + '"' : '') +
               ' fill="transparent" style="pointer-events:all"/>');
    }
    return out.join('');
  }

  if (RING === 'icon' || RING === 'animal'){
    /* 一圈十二个，顺时针排，子在下、午在上。
       icon  —— 只放生肖线稿；
       animal—— 只放动物名，并且整圈缓缓逆时针自转。 */
    var ringSpin = ringSpinNow();
    var ringSty = ringSpin > 0 ? ' style="--zspin:' + ringSpin + 's"' : '';
    var ringCls = 'zodiac-ring' + ((RING === 'animal' && ringSpin > 0) ? '' : ' is-off') +
                   (ringDirNow() === 1 ? ' is-cw' : '');
    s.push('<g class="' + ringCls + '"' + (RING === 'animal' ? ringSty : '') + '>');
    for (var zi = 0; zi < 12; zi++){
      var zp = P(R_ZHI, 90 + zi * 30);
      var ziHas = !!(LAST_ZHI && LAST_ZHI[zi]);
      var zt2 = ziHas ? ' is-has' : '';
      var oz2 = zhiOriginCls(zi);
      if (RING === 'animal'){
        s.push('<text x="' + f(zp[0]) + '" y="' + f(zp[1]) +
               '" style="transform-origin:' + f(zp[0]) + 'px ' + f(zp[1]) + 'px' +
               (ziHas ? ';fill:' + zhiColorVar(zi) : '') + '"' +
               ' class="zhi' + zt2 + oz2 + '" text-anchor="middle" dominant-baseline="central">' +
               ANIMAL[zi] + '</text>');
      } else {
        s.push('<g class="zic' + zt2 + oz2 + '"' +
               (ziHas ? ' style="stroke:' + zhiColorVar(zi) + '"' : '') +
               ' transform="translate(' + f(zp[0]) + ' ' + f(zp[1]) +
               ') scale(1.72) translate(-12 -12)"><g class="zic-in">' + ZODIAC[ANIMAL[zi]] + '</g></g>');
      }
    }
    s.push(zhiSeats());
    s.push('</g>');
  } else {
    /* 地支这一圈：默认也在转 —— 与动物名同一条规矩，整圈逆时针，九十秒一圈。
       四正（子午卯酉）墨色仍重一档，转起来能看出四个正向。 */
    var zspin = ringSpinNow();
    s.push('<g class="zodiac-ring' + (zspin > 0 ? '' : ' is-off') +
           (ringDirNow() === 1 ? ' is-cw' : '') + '"' +
           (zspin > 0 ? ' style="--zspin:' + zspin + 's"' : '') + '>');
    var ZHI = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
    for (var zj = 0; zj < 12; zj++){
      var zq = P(R_ZHI, 90 + zj * 30);
      var zjHas = !!(LAST_ZHI && LAST_ZHI[zj]);
      var zt3 = zjHas ? ' zhi-has' : '';
      var oz3 = zhiOriginCls(zj);
      var zm = (zj % 3 === 0 ? ' zhi-main' : '');
      s.push('<text x="' + f(zq[0]) + '" y="' + f(zq[1]) +
             '" style="transform-origin:' + f(zq[0]) + 'px ' + f(zq[1]) + 'px' +
             (zjHas ? ';fill:' + zhiColorVar(zj) : '') + '"' +
             ' class="zhi' + zm + zt3 + oz3 + '" text-anchor="middle" ' +
             'dominant-baseline="central">' + ZHI[zj] + '</text>');
    }
    s.push(zhiSeats());
    s.push('</g>');
  }
  s.push('</g>');   /* 轴到此为止 */

  /* 盘外四方：上为盘名，左右为两态，下为占位。
     会话名改由悬停浮层给，此处不再抢位置。 */
  var LB = (DATA.labels && typeof DATA.labels === "object") ? DATA.labels : {};
  function lbText(v, fallback){ return (typeof v === "string" && v !== "") ? v : fallback; }
  function lbTexts(x, y, main, meta, metaCls, metaUp, key){
    var out = '<text x="' + f(x) + '" y="' + f(y) + '" class="ws-t" text-anchor="middle" dominant-baseline="central">' + esc(main) + '</text>';
    if (meta !== ""){
      var my = metaUp ? (y - 21) : (y + 21);
      out += '<text x="' + f(x) + '" y="' + f(my) + '" class="ws-m' + (metaCls || '') + '"' +
             (key ? ' data-lb="' + key + '"' : '') +
             ' text-anchor="middle" dominant-baseline="central">' + esc(meta) + '</text>';
    }
    return out;
  }
  s.push(lbTexts(CX, 74, lbText(LB.top, "八卦盘"), "", "", true));
  s.push(lbTexts(136, 414, lbText(LB.left, "待确认"), String(COUNT.wait + COUNT.unread), " is-wait", false, "wait"));
  s.push(lbTexts(904, 414, lbText(LB.right, "正在运行"), String(COUNT.live), "", false, "live"));
  s.push(lbTexts(CX, 766, lbText(LB.bottom, "待命"), String(COUNT.idle), "", false, "idle"));
  /* ── 四象之名 ──
     苍龙在左、朱雀在上、白虎在右、玄武在下，与盘内星野同方。
     二十八宿本即四象之形，此处只标其名，不另造形 ——
     一形一名，各安其位，才不至于图中叠图。 */
  /* 四象名居 R=64（秒轨）与 R=87（辐条起点圆）之间那一层的中线：
     (64 + 87) / 2 = 75.5。名字该在这一层的正中，不在偏内，也不在偏外。
     四象四字，字形墨心各不相同 —— 青、白窄，朱、玄宽；竖排横排墨高也不一 ——
     一个统一半径摆下去，墨心能差到一个半单位，肉眼就是「有的贴里、有的贴外」。
     故锚点仍取 75.5，四象各带一个 dr 沿径向微调，让墨心各自落回 75.5。 */
  var SI_NAMES = [
    { a: 180, t: "青龙", v: 1, c: "var(--s-qing)", key: "qing", dr: -0.2 },
    { a: -90, t: "朱雀", v: 0, c: "var(--s-zhu)",  key: "zhu",  dr: -0.8 },
    { a:   0, t: "白虎", v: 1, c: "var(--s-su)",   key: "su",   dr: -0.3 },
    { a:  90, t: "玄武", v: 0, c: "var(--s-xuan)", key: "xuan", dr:  0.8 }
  ];
  SI_NAMES.forEach(function(S){
    var p = P(R_SI + (S.dr || 0), S.a);
    /* 字随其方：左右两象竖排，上下两象横排 ——
       这是对联的写法，不是排版的偶然。
       横排径向只占一字之高，竖排占两字，两者同以 R_SI 为心，
       故各自到两圆的距离都相等。
       汉字的墨并不居中于字身，多偏上：横排时上象墨迹因此外浮、
       下象内坠。统一下移 0.8 抵掉这个偏心，四向才真的一样。 */
    var dy = -0.8;
    var g = '<g class="si-name" data-workspace="' + S.key + '" style="color:' + S.c + '">' +
            '<circle class="si-hit" cx="' + f(p[0]) + '" cy="' + f(p[1]) + '" r="24" fill="transparent"/>';
    /* 字后不垫任何东西：轴在蒙版里已被挖断，此处只管把字放正 */
    if (S.v){
      g += '<text x="' + f(p[0]) + '" y="' + f(p[1] - 6.2 + dy) + '" text-anchor="middle" ' +
           'dominant-baseline="central">' + S.t[0] + '</text>';
      g += '<text x="' + f(p[0]) + '" y="' + f(p[1] + 6.2 + dy) + '" text-anchor="middle" ' +
           'dominant-baseline="central">' + S.t[1] + '</text>';
    } else {
      g += '<text x="' + f(p[0] - 6) + '" y="' + f(p[1] + dy) + '" text-anchor="middle" ' +
           'dominant-baseline="central">' + S.t[0] + '</text>';
      g += '<text x="' + f(p[0] + 6.2) + '" y="' + f(p[1] + dy) + '" text-anchor="middle" ' +
           'dominant-baseline="central">' + S.t[1] + '</text>';
    }
    s.push(g + '</g>');
  });

  /* ── 中心：太极 + 秒轨 + 秒弧 ── */
  s.push('<g transform="translate(' + CX + ',' + CY + ')">');

  /* 秒轨：一道极淡的圆，是四象名这一层的内界。
     原被撤去，名字便失了地界、浮在半空；今还其位。 */
  s.push('<circle r="' + R_SEC +
         '" fill="none" stroke="currentColor" stroke-width=".6" opacity=".2"/>');

  /* ── 秒针：六秒一周 ──
     一根彗形的笔锋，伏在秒轨上顺时针走。锋在 −78.4°，尾拖到 −134°；
     锋头另立一粒珠，是针的「尖」。针是这盘唯一的主时钟 ——
     辐条上的流光、汇处的涟漪、余光，都按它的六秒对齐（见辐条段里 T 的算法）。 */
  var A_TAIL = -134.0, A_TIP = -78.4, A_BEAD = -74.6;

  /* 沿弧生成彗形：尾收成一点，向锋渐丰，最后百分之十收成圆头。
     不做柳叶（两头尖）——两头尖读作一道弧；一头圆一头散，才读作「在走」。 */
  function needleShape(a0, a1, wMax, bias){
    var N = 48, up = [], dn = [], i, t, a, k, w, c, s, u;
    for (i = 0; i <= N; i++){
      t = i / N;
      a = a0 + (a1 - a0) * t;
      k = Math.pow(t, 0.62);
      if (t > 0.9){ u = (t - 0.9) / 0.1; k *= Math.sqrt(Math.max(0, 1 - u * u)); }
      w = (wMax / 2) * Math.max(0.012, k);
      c = Math.cos(a * D2R); s = Math.sin(a * D2R);
      up.push(f((R_SEC + w * bias) * c) + ' ' + f((R_SEC + w * bias) * s));
      dn.push(f((R_SEC - w * (1 - bias)) * c) + ' ' + f((R_SEC - w * (1 - bias)) * s));
    }
    dn.reverse();
    return 'M' + up.join('L') + 'L' + dn.join('L') + 'Z';
  }

  var pT = [f(R_SEC * Math.cos(A_TAIL * D2R)), f(R_SEC * Math.sin(A_TAIL * D2R))];
  var pH = [f(R_SEC * Math.cos(A_TIP  * D2R)), f(R_SEC * Math.sin(A_TIP  * D2R))];
  var pB = [f(R_SEC * Math.cos(A_BEAD * D2R)), f(R_SEC * Math.sin(A_BEAD * D2R))];

  var ndl = '<g class="needle">' +
            '<animateTransform attributeName="transform" type="rotate" ' +
            'from="0" to="360" dur="6s" repeatCount="indefinite"/>' +
            '<defs><linearGradient id="ndlGrad" gradientUnits="userSpaceOnUse" ' +
            'x1="' + pT[0] + '" y1="' + pT[1] + '" x2="' + pH[0] + '" y2="' + pH[1] + '">' +
            '<stop class="st0" offset="0"/>' +
            '<stop class="st1" offset=".26"/>' +
            '<stop class="st2" offset=".58"/>' +
            '<stop class="st3" offset="1"/>' +
            '</linearGradient></defs>' +
            /* 余温：同一形状放大三倍，极淡 —— 针过处，纸上有痕 */
            '<path d="' + needleShape(A_TAIL, A_TIP, 9.6, 0.72) +
            '" fill="var(--brand)" opacity=".05"/>' +
            '<path d="' + needleShape(A_TAIL, A_TIP, 4.3, 0.72) +
            '" fill="url(#ndlGrad)"/>' +
            /* 锋尖：一粒实心珠，外套一圈细环，再外一圈虚晕 */
            '<circle cx="' + pB[0] + '" cy="' + pB[1] + '" r="8.8" fill="var(--brand)" opacity=".05"/>' +
            '<circle cx="' + pB[0] + '" cy="' + pB[1] + '" r="4.6" fill="none" stroke="var(--brand)" stroke-width=".95" opacity=".4"/>' +
            '<circle cx="' + pB[0] + '" cy="' + pB[1] + '" r="2.8" fill="var(--brand)"/>' +
            '</g>';
  s.push(ndl);

  /* 太极本体
     白鱼就是纸白，不掺灰：两仪不靠色阶区分，靠外廓与 S 线立住。
     所以那一圈墨线必须实、必须闭，它是白鱼唯一的骨。 */
  var RT = R_TAIJI, RH = RT / 2, RD = RT / 6;

  var taijiOrigin = (ORIGIN && ORIGIN.kind === "panel" && String(ORIGIN.id) === "dispatcher") ? " is-origin" : "";
  s.push('<g class="taiji' + taijiOrigin + '">');
  /* 调度台的来处就标在这一圈上（它没有宿位） */
  s.push('<circle class="taiji-origin" r="' + (RT + 5) + '" fill="none" stroke="var(--brand)" stroke-width="1.4" opacity="0"/>');
  s.push('<animateTransform attributeName="transform" type="rotate" ' +
         'from="0 0 0" to="-360 0 0" dur="96s" repeatCount="indefinite"/>');

  /* 盘子自己就是入口，两半各管一件事：
       白半边（下半）→ 派发；黑半边（上半）→ 精炼。
     白的先铺满整张，墨鱼压在上面，于是「点白」落在底圈、「点黑」落在墨鱼 ——
     不用另画热区，也不会漏掉鱼尾与鱼头那两处弯。 */
  s.push('<circle class="taiji-half" r="' + RT + '" fill="var(--bg)" data-taiji="dispatch"/>');
  s.push('<path class="taiji-half" d="M0,-' + RT +
         ' A' + RT + ',' + RT + ' 0 0,1 0,' + RT +
         ' A' + RH + ',' + RH + ' 0 0,0 0,0' +
         ' A' + RH + ',' + RH + ' 0 0,1 0,-' + RT + ' Z" fill="var(--ink)" data-taiji="refine"/>');

  /* 鱼眼必须反色落位：墨鱼之头在上，故上方点取纸白（黑半边的白点＝派发规矩）；
     白鱼之头在下，故下方点取墨（白半边的墨点＝派发记录）。同色即隐，这是太极的机关所在。 */
  s.push('<circle cy="' + RH + '" r="' + (RD * .92) + '" fill="var(--ink)"/>');
  s.push('<circle cy="-' + RH + '" r="' + (RD * .92) + '" fill="var(--bg)"/>');
  /* 鱼眼只有米粒大，点不准 —— 各配一枚透明热区（就是它自己那颗，放大到 11），
     顺序压在眼睛之上，所以点眼得眼，点周围那圈仍是半边的派发/精炼。 */
  if (!opts.settingsMode){
    s.push('<circle class="taiji-eye" cy="' + RH + '" r="11" fill="transparent" data-taiji="log"/>');
    s.push('<circle class="taiji-eye" cy="-' + RH + '" r="11" fill="transparent" data-taiji="rules"/>');
  }

  /* 外廓：白鱼与纸同白，全凭这一圈墨线立住 */
  s.push('<circle r="' + RT + '" fill="none" stroke="var(--ink)" ' +
         'stroke-width="1.5" stroke-opacity=".92"/>');

  s.push('</g>');

  s.push('</g>');

  /* 派活回执：自中心荡开三圈 */
  if (DATA.ripple){
    s.push('<g transform="translate(' + CX + ',' + CY + ')">');
    for (var rp = 0; rp < 3; rp++){
      s.push('<circle class="ripple-c" r="6" fill="none" stroke="var(--live)" stroke-width="1.3" ' +
             'style="animation-delay:' + (rp * 0.14) + 's"/>');
    }
    s.push('</g>');
  }

  /* 重绘前记下动画时间，画完再拨回去 —— 否则每次刷新数据，三层差速都从零开始转 */
  var prevSmil = 0;
  try { prevSmil = diskEl.getCurrentTime ? diskEl.getCurrentTime() : 0; } catch (err) { prevSmil = 0; }
  var htmlNow = s.join("");
  var sameAsLast = (htmlNow === LAST_HTML);
  LAST_HTML = htmlNow;
  /* 换 DOM 之前，先把每一圈「现在实际转到哪」读走。
     悬停暂停只停画面、不停相位账本；按账本拨，重画后就会往前窜。
     按元素自己的动画时间拨，暂停中的圈就留在原地，其余照常。 */
  var MOTION_SEL = ".ring-out, .ring28, .ring64, .ring64 text, .zodiac-ring, .zodiac-ring .zhi";
  var MOTION_TIMES = null;
  if (!sameAsLast){
    try {
      var olds = diskEl.querySelectorAll(MOTION_SEL);
      if (olds.length){
        var times = [];
        for (var oi = 0; oi < olds.length; oi++){
          var as = olds[oi].getAnimations ? olds[oi].getAnimations() : [];
          var pick = null;
          for (var ai = 0; ai < as.length; ai++){
            if (as[ai] && as[ai].animationName){ pick = as[ai]; break; }
          }
          var ct = pick ? pick.currentTime : null;
          if (typeof ct !== "number" || !isFinite(ct) || ct < 0){ times.push(-1); continue; }
          /* currentTime 只是「元素建出来之后过了多久」，不含我们拨的负延迟；
             真正转到哪 = currentTime − delay（delay 是负数，所以是加）。
             少算这一项，每重画一次就把之前的相位丢掉 → 回到初始位。 */
          var dms = 0;
          try {
            var dstr = olds[oi].style.animationDelay || "";
            if (dstr){
              dms = parseFloat(dstr) || 0;
              if (!/ms$/i.test(dstr)) dms *= 1000;
            }
          } catch (error) { dms = 0; }
          times.push(ct - dms);
        }
        MOTION_TIMES = times;
      }
    } catch (error) { MOTION_TIMES = null; }
    q("disk").innerHTML = htmlNow;
    /* 盘一重画，太极那个元素就换了新的，叠在上面的那层 WAAPI 也跟着没。
       活儿还没完就接回去 —— 负延迟让它从原来的相位接着走，不从头。 */
    try { workSpin(); } catch (error) {}
    /* 记下这一版八位上坐的是谁：下一轮真有谁被顶下去，演出期间要凭它坐回原位 */
    try {
      SEAT_LAST = {};
      var ssAll = (DATA && DATA.sessions) || [];
      for (var sl = 0; sl < ssAll.length; sl++){
        if (ssAll[sl] && ssAll[sl].seat) SEAT_LAST[String(ssAll[sl].seat)] = String(ssAll[sl].id);
      }
    } catch (error) {}
  }
  try { applyMotion(); } catch (error) { console.error("workbench: motion", error); }
  try { applyColors(); } catch (error) { console.error("workbench: colors", error); }
  /* 经卦、重卦的运行中呼吸都已去掉；候旨的呼吸是纯 CSS 读变量，这里不必再动相位。 */

  /* 两件事分开看：
     is-live 管「有东西值得看」—— 在跑、等确认、跑完没看、灰卦位后台在跑，都算，呼吸照旧；
     is-turn 管「机关要不要转」—— 只有真在跑（或等你确认）才转，绿点亮起就停。 */
  var anyLive = (COUNT.live + COUNT.wait + COUNT.unread + COUNT.bg) > 0;
  var liveNow = anyLive && !userPaused;
  var turnNow = (COUNT.live + COUNT.wait) > 0 && !userPaused;
  var wasTurn = wbEl.classList.contains("is-turn");
  wbEl.classList.toggle("is-live", liveNow);
  wbEl.classList.toggle("is-turn", turnNow);
  /* 转动权交接：盘自己转起来时把单转那层撤掉（叠着就是双速），
     盘又停下时再接回来（活儿还没完的话）。 */
  if (wasTurn !== turnNow){
    try {
      if (turnNow) workRelease();
      else if (WORK_WANT){ WORK = null; workSpin(); }
    } catch (error) {}
  }
  /* 设置盘里没有运动这回事：它是张静物，点哪儿算哪儿。
     故不论有没有会话在跑，指针那层 SMIL 也一并按停 ——
     CSS 那半边由 .wb.is-set 全灭，见样式表。 */
  if (opts.settingsMode){ try { diskEl.pauseAnimations(); } catch (error) {} }
  else if (turnNow || DATA.ripple || COUNT.bg > 0) diskEl.unpauseAnimations(); else diskEl.pauseAnimations();

  /* 六十四卦席运行中仍是纯 CSS 呼吸（经卦位已经不呼吸了，这里只给重卦席接相位）。 */
  try {
    /* 画面与上次一样：不动 DOM，动画原地接着走，相位也不必再拨 */
    if (sameAsLast) return;
    if (diskEl.setCurrentTime && prevSmil > 0) diskEl.setCurrentTime(prevSmil);
    /* 新挂的一张盘：SMIL 的钟从 0 起，得把它接回上次离开的位置 */
    else if (diskEl.setCurrentTime && SMIL_T > 0) diskEl.setCurrentTime(SMIL_T);
    /* 读到 0 别覆盖账本：那多半是「表还没起」，一覆盖就把太极的钟抹了 */
    try { if (diskEl.getCurrentTime) { var tNow = diskEl.getCurrentTime(); if (tNow > 0) SMIL_T = tNow; } } catch (error) {}
    if (diskEl.getAnimations) {
      var clock = nowClock();
      /* 「在转」只看真在跑（或等你确认）的会话。跑完亮着绿点不算 ——
         那时候盘该停在原地，而不是继续空转。 */
      var running = (COUNT.live + COUNT.wait) > 0;
      var phase;
      if (running) {
        if (PHASE.since === null) PHASE.since = clock;
        phase = settlePhase(clock);
      } else {
        if (PHASE.since !== null) { settlePhase(clock); PHASE.since = null; }
        phase = PHASE.acc;
      }
      savePhase(phase);
      /* 相位用「负延时」写进元素自身：元素一建出来就已经转到该转的位置。
         不依赖浏览器里那些旧动画对象的状态，重建多少次都停在同一角度，
         空转久了也不会自己滑回去。 */
      /* 地支那一圈也在转，也得按同一本账拨相位 ——
         漏了它，会话一结束、盘一重建，那十二个字就跳回初始位，
         而外三环还停在原处：看着就是「一停就归位」。 */
      var rings = diskEl.querySelectorAll(MOTION_SEL);
      var off = Math.round(phase) + "ms";
      for (var ri = 0; ri < rings.length; ri++) {
        if (!rings[ri].style) continue;
        /* 有实测时间就用实测：暂停中的圈停在原地，不会往前窜。
           读不到（首次画、或设置盘里动画被关掉）再退回账本。 */
        var keep = (MOTION_TIMES && MOTION_TIMES.length === rings.length && MOTION_TIMES[ri] >= 0)
          ? Math.round(MOTION_TIMES[ri]) + "ms" : off;
        rings[ri].style.setProperty("animation-delay", "-" + keep);
      }
    }
  } catch (err) { /* 力有不逮就算了，别把盘弄停 */ }

  }

  /* ── 对外接口 ──
     宿主只需喂数据，不必懂卦。
     一条会话给 id 与 status，落在哪一卦由本盘自行安排：
     同一 id 每次落同一席（哈希定席），席位占了就顺延，不会两条会话挤一卦。
     若宿主想自己指定，也可直接给 up（上卦）与 low（下卦）。 */
  var CARDINAL = { "离":1, "兑":1, "震":1, "坎":1 };   /* 唯四正挂得下盘外注记 */
  var FLAT = [];
  Object.keys(G64).forEach(function(u){
    Object.keys(G64[u]).forEach(function(l){ FLAT.push([u, l]); });
  });

  function hashStr(t){
    var h = 0;
    for (var i = 0; i < t.length; i++){ h = (h * 31 + t.charCodeAt(i)) | 0; }
    return Math.abs(h);
  }

  function normSt(v){
    v = String(v || "").toLowerCase();
    if (v === "live" || v === "running" || v === "run" || v === "active") return "live";
    if (v === "wait" || v === "waiting" || v === "confirm" ||
        v === "ask" || v === "blocked" || v === "pending") return "wait";
    /* done 不能并进 idle：「跑完了、有结果」与「一直没动」是两件事，
       前者可能还在等你看，后者不必叫你。 */
    if (v === "done" || v === "finished" || v === "complete" ||
        v === "completed" || v === "success" || v === "succeeded") return "done";
    return "idle";                       /* paused / 其余一律作静 */
  }

  /* 一宿一器：宿主给了就用宿主的，没给就用内建的示例名录 */

  /* 定席之序：四正先、四隅后 —— 运行的会话若能分居八向，
     盘上的流光才不会挤在一侧。 */
  var UPORDER = ["离", "兑", "震", "坎", "艮", "巽", "乾", "坤"];
  /* 经卦八位的上位次序：按盘面顺时针一圈，与 SEATS 同序 ——
     离（正上）→ 坤 → 兑 → 乾 → 坎（正下）→ 艮 → 震 → 巽。
     新会话按这个顺序坐位；八位满了，也按这个顺序顶人。 */
  var UP_RING = ["离", "坤", "兑", "乾", "坎", "艮", "震", "巽"];
  /* 八位呼吸的相：各错开一点，免得整圈一起明灭 */
  var GUA_PHASE = { 乾: 0, 兑: .3, 离: .6, 震: .9, 巽: 1.2, 坎: 1.5, 艮: 1.8, 坤: 2.1 };
  /* 四象各领两位：会话先落在本象那十六席；满了再往后借，不把会话挤下盘 */
  var QX = { qing: ["震", "巽"], zhu: ["离", "坤"], su: ["兑", "乾"], xuan: ["坎", "艮"] };
  /* 每个上卦归哪一象（QX 反过来）：判断一条会话记着的旧席是不是还在它该在的象里 */
  var QX_OF = {};
  (function(){ for (var q in QX){ for (var qi = 0; qi < QX[q].length; qi++) QX_OF[QX[q][qi]] = q; } })();
  var rr = 0;
  /* ── 卦位的记性 ──
     一条会话坐定了哪一卦，就记住它，以后还坐那一卦。
     不记的话，每次刷新都按「谁在急、谁先挑」重排，正在跑的那条
     就总往本象第一个位置（震）上跳，跑完又让回去 —— 看着像在挪窝。
     只存当前还坐着的会话；谁被顶掉了，它的记录一并删掉，故不累积。 */
  /* ── 入口的落点 ──
     侧边栏那些功能（插件、自动化任务、上下文洞察、任务面板…）挂在二十八宿上：
     键是入口 id，值是宿序（0 角、1 亢 … 27 轸）；-2 表示明说留空不挂。
     第一次坐下就记死，之后不随侧边栏顺序挪；手动挪过按挪过的。
     十二支那圈改放工作区（见 zhiSlots 与 settings.zhiWs），不再挂功能入口。 */
  var ENTRY_KEY = "dsh-wb-xiu-entries-v1";
  var OLD_ZHI_ENTRY_KEY = "dsh-wb-zhi-entries-v2";   /* 十二支改放工作区前的入口表，整份作废 */
  var ZHI_N = 12;
  var XIU_N = 28;
  var ZHI_CH = ['子','丑','寅','卯','辰','巳','午','未','申','酉','戌','亥'];
  /* 十二支分属四象（传统方位·四时）：寅卯辰东属青龙、巳午未南属朱雀、
     申酉戌西属白虎、亥子丑北属玄武。盘上每 3 支正好落在那一象的区域里。 */
  var ZHI_QUAD = ['xuan','xuan','qing','qing','qing','zhu','zhu','zhu','su','su','su','xuan'];
  function zhiColorVar(zi){ return 'var(--s-' + (ZHI_QUAD[zi] || 'xuan') + ')'; }
  var ENTRY_MAP = null;
  function entryMap(){
    if (PENDING) return PENDING.entry;
    if (ENTRY_MAP) return ENTRY_MAP;
    ENTRY_MAP = {};
    try {
      if (typeof window === "undefined" || !window.localStorage) return ENTRY_MAP;
      /* 十二支改放工作区前的入口表不再认：清掉。
         但它上面挂过的功能，之前顺手在星宿表里标了 -2（不许同时在星宿）；
         现在十二支不放功能了，把这些 -2 清掉，让它们回星宿自动落位。 */
      var oldZhi = null;
      var oldRaw = window.localStorage.getItem(OLD_ZHI_ENTRY_KEY);
      if (oldRaw){
        try { oldZhi = JSON.parse(oldRaw); } catch (e0) { oldZhi = null; }
        window.localStorage.removeItem(OLD_ZHI_ENTRY_KEY);
      }
      var raw = window.localStorage.getItem(ENTRY_KEY);
      if (raw){
        try {
          var o = JSON.parse(raw);
          if (o && typeof o === "object") ENTRY_MAP = o;
        } catch (e1) { ENTRY_MAP = {}; }
      }
      if (oldZhi && typeof oldZhi === "object"){
        var freed = false;
        for (var zid in oldZhi){
          if (!Object.prototype.hasOwnProperty.call(oldZhi, zid)) continue;
          var zv = oldZhi[zid];
          if (typeof zv === "number" && zv >= 0 && zv < ZHI_N && ENTRY_MAP[zid] === -2){
            delete ENTRY_MAP[zid];
            freed = true;
          }
        }
        if (freed) window.localStorage.setItem(ENTRY_KEY, JSON.stringify(ENTRY_MAP));
      }
    } catch (e) { ENTRY_MAP = {}; }
    return ENTRY_MAP;
  }
  function saveEntryMap(){
    /* 草稿期间同上：记脏，不落盘 */
    if (PENDING){ PENDING.dirty = true; return; }
    try {
      if (typeof window === "undefined" || !window.localStorage) return;
      window.localStorage.setItem(ENTRY_KEY, JSON.stringify(entryMap()));
    } catch (e) {}
  }
  /* 草稿期间十二支的落点得按草稿算：LAST_ZHI 是上一次 build 的结果，
     而草稿期间盘面不重画，照它算就会「点了没反应」。 */
  function slotsNow(){
    if (PENDING){ try { return zhiSlots(); } catch (error) { return LAST_ZHI || []; } }
    return LAST_ZHI || [];
  }

  /* 十二支：一支放一个工作区（跟四象区同一套规矩）。
     存在设置里：settings.zhiWs[工作区名] = 支序 0..11；没写就是空着。 */
  function zhiSlots(){
    var out = new Array(ZHI_N);
    var fed = DATA.workspaces;
    var list = [];
    if (fed && fed.length){
      for (var fi = 0; fi < fed.length; fi++){
        if (fed[fi] && fed[fi].name) list.push(fed[fi]);
      }
    } else {
      /* 宿主没喂工作区时，退到盘上四象名里那份（只有名字，没有 id） */
      var names = workspaceNames();
      for (var ni = 0; ni < names.length; ni++){
        if (names[ni] && names[ni].name) list.push({ id: names[ni].name, name: names[ni].name });
      }
    }
    var map = settingsNow().zhiWs || {};
    for (var i = 0; i < list.length; i++){
      var w = list[i];
      var want = map[String(w.name)];
      if (typeof want === 'number' && want >= 0 && want < ZHI_N && !out[want]) out[want] = w;
    }
    return out;
  }

  /* ── 二十八宿的入口落位：一宿一个功能入口 ──
     从角宿起顺宿序坐（0 角 … 27 轸）；第一次坐下就写进记忆（固化），
     以后不随侧边栏顺序变；新来的入口顺宿序找空宿；-2 留空不坐。 */
  var LAST_XIU = null;
  function xiuSlots(){
    var out = new Array(XIU_N);
    var tools = (DATA.tools && DATA.tools.length) ? DATA.tools : null;
    if (!tools) return out;
    var map = entryMap(), taken = {}, spare = [], changed = false;
    tools.forEach(function(tool, i){
      if (!tool || typeof tool !== 'object' || tool.id == null) return;
      var id = String(tool.id);
      if (id !== '' && map[id] === -2) return;
      var want = (id !== '' && typeof map[id] === 'number') ? map[id] : -1;
      var slot = (want >= 0 && want < XIU_N && !taken[want]) ? want : -1;
      if (slot < 0 && i < XIU_N && !taken[i]) slot = i;
      if (slot < 0){ spare.push(tool); return; }
      taken[slot] = true;
      out[slot] = tool;
      if (id !== '' && map[id] !== slot){ map[id] = slot; changed = true; }
    });
    spare.forEach(function(tool){
      for (var k = 0; k < XIU_N; k++){
        if (taken[k]) continue;
        taken[k] = true;
        out[k] = tool;
        var sid = (tool && tool.id != null) ? String(tool.id) : '';
        if (sid !== '' && map[sid] !== k){ map[sid] = k; changed = true; }
        break;
      }
    });
    if (changed) saveEntryMap();
    return out;
  }
  function placeXiuSlot(id, xi){
    var sid = String(id), map = entryMap(), slots = xiuSlots();
    var cur = -1;
    for (var k = 0; k < XIU_N; k++){
      if (slots[k] && slots[k].id != null && String(slots[k].id) === sid){ cur = k; break; }
    }
    var other = (slots[xi] && slots[xi].id != null) ? String(slots[xi].id) : '';
    if (other !== '' && other !== sid) map[other] = (cur >= 0) ? cur : -2;
    map[sid] = xi;
    saveEntryMap();
    if (!PENDING) build();
  }

  /* 重卦席的记忆：一条会话上过盘之后，这一席就归它。
     从前运行中的会话走的是轮转落席，一跑起来就换个位置 —— 那是错的。
     v2：64 卦位换成「本象 16 席优先、溢出挨着同工作区」的新落位后，
     旧的席记录会把老会话钉在旧象里（小任务的会话还坐在 tongdi 的席、显旧色），
     所以换一把新钥匙，让所有会话按新规则重新落一遍；v1 那份不再读。
     之后落好的新席照旧记在 v2 里，下次再开就不挪窝。 */
  var CELL_KEY = "dsh-wb-cells-v2";
  var CELL_MEM = null;
  function cellMem(){
    if (CELL_MEM) return CELL_MEM;
    CELL_MEM = {};
    try {
      if (typeof localStorage === "undefined") return CELL_MEM;
      localStorage.removeItem("dsh-wb-cells-v1");
      var raw = localStorage.getItem(CELL_KEY);
      if (raw){ var g = JSON.parse(raw); if (g && typeof g === "object") CELL_MEM = g; }
    } catch (error) {}
    return CELL_MEM;
  }
  function saveCellMem(m){
    try { if (typeof localStorage !== "undefined") localStorage.setItem(CELL_KEY, JSON.stringify(m)); } catch (error) {}
  }

  /* ── 记忆的写法：只增补，不覆盖 ──
     会话列表有可能是「还没到」——面板刚挂上那一帧是空的。
     若那时拿空表整体覆盖，整盘就忘了谁坐哪儿；下一帧所有会话按「谁急谁先挑」
     重排，刚新建的那条最急，于是抢走它那一象的第一个卦位（震），
     原来坐那儿的被挤到旁边。六十四席、经卦八位，都是这一个病。 */
  function mergeMem(prev, seated, alive){
    var next = {}, k;
    for (k in seated) next[k] = seated[k];
    for (k in prev){
      if (Object.prototype.hasOwnProperty.call(next, k)) continue;
      /* 这一轮没坐上、但会话还在：位置先留着，等空出来它自己回去 */
      if (alive[k]) next[k] = prev[k];
    }
    return next;
  }
  function sameMem(a, b){
    var ka = Object.keys(a), kb = Object.keys(b), i;
    if (ka.length !== kb.length) return false;
    for (i = 0; i < kb.length; i++){
      if (a[kb[i]] !== b[kb[i]]) return false;
    }
    return true;
  }

  /* 被挤下经卦位的名单：id → 当时它的「最近一次跑完时间」。
     时间不变就不许再回来；再跑一次（时间变了）才重新有资格。 */
  var EVICTED = null;
  function evictedMem(){
    if (EVICTED) return EVICTED;
    EVICTED = {};
    try {
      var raw = (typeof localStorage !== "undefined") ? localStorage.getItem("dsh-wb-evicted-v1") : null;
      var o = raw ? JSON.parse(raw) : null;
      if (o && typeof o === "object"){
        for (var k in o) if (typeof o[k] === "number") EVICTED[k] = o[k];
      }
    } catch (e){ EVICTED = {}; }
    return EVICTED;
  }
  function saveEvicted(next){
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem("dsh-wb-evicted-v1", JSON.stringify(next));
    } catch (e) {}
  }

  var SEAT_MEM = null;
  function seatMem(){
    if (SEAT_MEM) return SEAT_MEM;
    SEAT_MEM = {};
    try {
      var raw = (typeof localStorage !== "undefined") ? localStorage.getItem("dsh-wb-seats-v1") : null;
      var o = raw ? JSON.parse(raw) : null;
      if (o && typeof o === "object"){
        for (var k in o) if (typeof o[k] === "string" && o[k] !== "") SEAT_MEM[k] = o[k];
      }
    } catch (e){ SEAT_MEM = {}; }
    return SEAT_MEM;
  }
  function saveSeatMem(next){
    var mem = seatMem(), same = true, k;
    var nk = Object.keys(next), mk = Object.keys(mem);
    if (nk.length !== mk.length) same = false;
    else for (var i = 0; i < nk.length; i++){ if (mem[nk[i]] !== next[nk[i]]){ same = false; break; } }
    if (same) return;
    for (k in mem) delete mem[k];
    for (k in next) mem[k] = next[k];
    try { if (typeof localStorage !== "undefined") localStorage.setItem("dsh-wb-seats-v1", JSON.stringify(mem)); } catch (e){}
  }

  /* 经卦八位的固定名单：会话 id → 卦名。固定在这一卦，谁都顶不走，直到解除。
     写在浏览器本地（dsh-wb-pins-v1）；右键会话菜单里固定/解除，盘收到
     dsh-wb-pins 事件就重算。 */
  var PIN_KEY = "dsh-wb-pins-v1";
  function pinMem(){
    var out = {};
    try {
      if (typeof localStorage === "undefined") return out;
      var raw = localStorage.getItem(PIN_KEY);
      if (!raw) return out;
      var o = JSON.parse(raw);
      if (o && typeof o === "object"){
        for (var k in o){ if (typeof o[k] === "string" && o[k] !== "") out[k] = o[k]; }
      }
    } catch (e){ out = {}; }
    return out;
  }


  function normalize(list){
    var out = [], pinUp = {}, pins = 0;
    rr = 0;

    /* 这条会话现在该归哪一象：
       ① 工作区放在十二支里 → 跟那一支的四象（子丑亥玄武…）；
       ② 否则看四象区（设置里的 quad）；
       ③ 都没设 → 宿主算好的默认象限 sx。 */
    function targetQuadOf(x){
      if (!x) return '';
      var wsName = x.ws ? String(x.ws) : '';
      var s = settingsNow();
      var zhiMap = s.zhiWs || {};
      if (wsName && Object.prototype.hasOwnProperty.call(zhiMap, wsName)){
        var zi = zhiMap[wsName];
        if (typeof zi === 'number' && zi >= 0 && zi < ZHI_N) return ZHI_QUAD[zi] || '';
      }
      var q = (s.quad && wsName) ? s.quad[wsName] : '';
      if (q && QX[q]) return String(q);
      var sx = x.sx ? String(x.sx) : '';
      return QX[sx] ? sx : '';
    }

    /* ── 64 卦位：按本象会话数在「卦位」与「爻」两种最小单位间切换 ──
       · 本象会话 ≤ 16 条：以卦位为单位，一条会话占满一个卦位（整卦点亮，6 爻同色）；
       · 本象 > 16 条：以爻为单位，每条会话只占一条爻（只染那一条，其余浅灰），
         16 个卦位先各坐一条，多出来的进空爻（同工作区优先进同卦位的空爻）。
       数量回落 ≤ 16 时自动切回卦位单位：同卦位的会话摊到空卦位上，仍是一条一卦。
       记忆：dsh-wb-cells-v2，值 = 上卦+下卦+爻序（0 初爻…5 上爻）；卦位单位时爻序记 0。 */
    var groups = {};                 /* 四象（含 ''）→ { home, cap, members, mode } */
    var QKEYS = ['qing', 'zhu', 'su', 'xuan'];
    for (var qi0 = 0; qi0 < QKEYS.length; qi0++){
      var qk0 = QKEYS[qi0], qhome = [];
      for (var qf0 = 0; qf0 < FLAT.length; qf0++){
        if (QX[qk0].indexOf(FLAT[qf0][0]) >= 0) qhome.push(FLAT[qf0]);
      }
      groups[qk0] = { home: qhome, cap: 16, members: [] };
    }
    groups[''] = { home: FLAT, cap: 64, members: [] };
    var rawById = {};
    if (list){
      for (var li0 = 0; li0 < list.length; li0++){
        var row0 = list[li0];
        var rid0 = row0 && row0.id != null ? String(row0.id) : '';
        if (rid0 === '') continue;
        rawById[rid0] = row0;
        var tq0 = targetQuadOf(row0);
        groups[tq0 in groups ? tq0 : ''].members.push(rid0);
      }
    }
    for (var gk0 in groups){
      var gr0 = groups[gk0];
      gr0.mode = (gr0.members.length <= gr0.cap) ? 'gua' : 'yao';
    }
    var occ = {};            /* 卦位 → [6] 该爻上的会话 id（或空） */
    var seatClaimed = {};    /* 卦位 → 1（有没有人坐） */
    function occOf(seat){
      var a = occ[seat];
      if (!a){ a = [null, null, null, null, null, null]; occ[seat] = a; }
      return a;
    }
    function seatHasAny(seat){ return !!seatClaimed[seat]; }
    function freeYaoOf(seat){
      var a = occOf(seat);
      for (var i = 0; i < 6; i++) if (a[i] == null) return i;
      return -1;
    }
    var wsInSeat = {};
    function noteWsSeat(seat, wsName){
      if (!wsName) return;
      var m = wsInSeat[seat] || (wsInSeat[seat] = {});
      m[String(wsName)] = 1;
    }
    function parseCellVal(v){
      if (typeof v !== 'string' || v.length < 2) return null;
      var seat = v.slice(0, 2);
      if (!G64[seat.charAt(0)] || !G64[seat.charAt(0)][seat.charAt(1)]) return null;
      var yao = -1;
      if (v.length >= 3){
        var d = v.charAt(2);
        if (d >= '0' && d <= '5') yao = Number(d);
      }
      return { seat: seat, yao: yao };
    }
    var memoCell = {};
    if (list && list.length){
      var mem0 = cellMem();
      for (var mid in mem0){
        if (!Object.prototype.hasOwnProperty.call(mem0, mid)) continue;
        var pm = parseCellVal(mem0[mid]);
        if (!pm){ delete mem0[mid]; continue; }
        memoCell[mid] = pm;
      }
    }

    /* 急者先定席：运行、候旨排在前面，静者填缝 */
    var seq = list.map(function(x, i){ return { x: x, i: i }; });
    seq.sort(function(a, b){
      var rank = function(v){
        var st = normSt(v.x.s || v.x.status);
        if (st === "live") return 0;
        if (st === "wait") return 1;
        if (st === "done") return v.x.unread ? 2 : 3;   /* 未读排在已读之前 */
        return 4;
      };
      return rank(a) - rank(b) || a.i - b.i;
    });

    function placeSeat(x, seat, yao){
      var sid = String(x.id);
      occOf(seat)[yao] = sid;
      seatClaimed[seat] = 1;
      noteWsSeat(seat, x.ws || '');
    }
    function pickEmptySeat(home, pref, st0, keyStr, unread){
      var i, n, cj, cu, cl;
      var anyEmpty = false;
      for (i = 0; i < home.length; i++){
        if (!seatHasAny(home[i][0] + home[i][1])){ anyEmpty = true; break; }
      }
      if (!anyEmpty) return null;
      if (pref && (st0 === "live" || st0 === "wait" || (st0 === "done" && unread))){
        for (n = 0; n < pref.length; n++){
          cu = pref[(rr + n) % pref.length];
          for (cj = 0; cj < 8; cj++){
            cl = ORDER8[cj];
            if (!seatHasAny(cu + cl)){ rr = (rr + n + 1) % pref.length; return [cu, cl]; }
          }
        }
      }
      var hidx = hashStr(keyStr) % home.length;
      for (i = 0; i < home.length; i++){
        var ch = home[(hidx + i) % home.length];
        if (!seatHasAny(ch[0] + ch[1])) return ch;
      }
      return null;
    }

    seq.forEach(function(it){
      var x = it.x, i = it.i;
      var key = String(x.id != null ? x.id : (x.key || x.task || i));
      var st0 = normSt(x.s || x.status);
      var tq = targetQuadOf(x);
      var gr = groups[tq in groups ? tq : ''];
      var mode = gr.mode;
      var pref = (tq && QX[tq]) ? QX[tq] : null;
      var home = gr.home;
      var up = '', low = '', yaoIdx = 0, placed = false;
      var mi = memoCell[key];

      /* 先认旧席：卦位单位只认「这个席位空着」；爻单位认「这条爻空着」 */
      if (mi){
        var mseat = mi.seat, mup = mseat.charAt(0), mlow = mseat.charAt(1);
        var seatOk = false;
        for (var hx = 0; hx < home.length; hx++){
          if (home[hx][0] === mup && home[hx][1] === mlow){ seatOk = true; break; }
        }
        if (seatOk){
          if (mode === 'gua'){
            if (!seatClaimed[mseat]){
              up = mup; low = mlow; yaoIdx = 0; placed = true;
            }
          } else {
            var my = mi.yao;
            if (my < 0 || my > 5 || occOf(mseat)[my] != null) my = freeYaoOf(mseat);
            if (my >= 0){ up = mup; low = mlow; yaoIdx = my; placed = true; }
          }
        }
      }
      if (!placed){
        if (mode === 'gua'){
          var es = pickEmptySeat(home, pref, st0, key, !!x.unread);
          if (es){ up = es[0]; low = es[1]; yaoIdx = 0; placed = true; }
        } else {
          /* 爻单位：本象还有空卦位就先坐空位（初爻）；16 个都有人了再进空爻 */
          var es2 = pickEmptySeat(home, pref, st0, key, !!x.unread);
          if (es2){ up = es2[0]; low = es2[1]; yaoIdx = 0; placed = true; }
          else {
            var wsName = x.ws ? String(x.ws) : '';
            var seat2 = '';
            if (wsName){
              for (var si = 0; si < home.length; si++){
                var sk1 = home[si][0] + home[si][1];
                if (wsInSeat[sk1] && wsInSeat[sk1][wsName] && freeYaoOf(sk1) >= 0){ seat2 = sk1; break; }
              }
            }
            if (!seat2){
              var h2 = hashStr(key) % home.length;
              for (var sj = 0; sj < home.length; sj++){
                var c2 = home[(h2 + sj) % home.length];
                var sk2 = c2[0] + c2[1];
                if (freeYaoOf(sk2) >= 0){ seat2 = sk2; break; }
              }
            }
            if (seat2){
              up = seat2.charAt(0); low = seat2.charAt(1);
              yaoIdx = freeYaoOf(seat2);
              placed = true;
            }
          }
        }
      }
      if (!placed){
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[workbench] 64 卦位坐满了，这条会话未上盘：' + key);
        }
        return;
      }
      placeSeat(x, up + low, yaoIdx);
      var st = normSt(x.s || x.status);
      var pin = 0;
      if (x.pin === 1 || x.pin === true){
        pin = 1;
      } else if (pins < 4 && CARDINAL[up] && !pinUp[up] &&
                 (st === "live" || st === "wait")){
        pin = 1;                                  /* 四正各挂一则，多则不挂 */
      }
      if (pin){ pins++; pinUp[up] = 1; }

      out.push({
        id: key, up: up, low: low, yao: yaoIdx, s: st, pin: pin,
        /* unread 只在 done 上有意义：别的状态带了它也不生效 */
        unread: (st === "done" && x.unread) ? 1 : 0,
        /* 后台还有任务在跑（含停止中）：只影响经卦位（灰卦位借此沿用充能→发射），六十四卦席不用 */
        bg: (x.bg === 1 || x.bg === true || Number(x.bg) > 0) ? 1 : 0,
        task: x.task || x.title || "未命名会话",
        meta: x.meta || "",
        /* 象限与来序：定经卦八位时要用 —— 来序小的更新，深灰被顶时先顶来序大的 */
        sx: tq || x.sx || "",
        ws: x.ws || "",
        /* 最近一次跑完的时间：经卦位满了，挤掉的就是它最早的那条 */
        at: Number(x.at) || 0,
        ord: i
      });
    });

    /* 爻单位里若有空出的卦位（删了会话），把一个多坐的会话挪过去，保证 16 卦位先坐满 */
    for (var gk2 in groups){
      var gr2 = groups[gk2];
      if (gr2.mode !== 'yao') continue;
      for (var round = 0; round < gr2.home.length; round++){
        var emptySeat = '', donorSeat = '';
        for (var hi = 0; hi < gr2.home.length; hi++){
          var hs2 = gr2.home[hi][0] + gr2.home[hi][1];
          if (!seatClaimed[hs2]){ if (!emptySeat) emptySeat = hs2; continue; }
          if (!donorSeat){
            var cc0 = 0;
            for (var yc = 0; yc < 6; yc++) if (occOf(hs2)[yc] != null) cc0++;
            if (cc0 > 1) donorSeat = hs2;
          }
        }
        if (!emptySeat || !donorSeat) break;
        var aFrom = occOf(donorSeat), moveYao = -1;
        for (var yJ = 5; yJ >= 0; yJ--) if (aFrom[yJ] != null){ moveYao = yJ; break; }
        if (moveYao < 0) break;
        var moveId = aFrom[moveYao];
        aFrom[moveYao] = null;
        occOf(emptySeat)[0] = moveId;
        seatClaimed[emptySeat] = 1;
        for (var oi2 = 0; oi2 < out.length; oi2++){
          if (String(out[oi2].id) === String(moveId)){
            out[oi2].up = emptySeat.charAt(0); out[oi2].low = emptySeat.charAt(1); out[oi2].yao = 0;
            break;
          }
        }
      }
    }

    /* 席位记忆按本次盘面重写：记下卦位+爻；还活着但这一轮没上的，旧记忆先留着 */
    (function(){
      if (!list || list.length === 0) return;
      var prev = CELL_MEM || cellMem();
      var fresh = {};
      for (var fk in occ){
        var farr = occ[fk];
        for (var fy = 0; fy < 6; fy++){
          if (farr[fy] != null) fresh[String(farr[fy])] = fk + String(fy);
        }
      }
      var alive = {};
      for (var ai2 = 0; ai2 < list.length; ai2++){
        var alId = list[ai2] && list[ai2].id != null ? String(list[ai2].id) : '';
        if (alId !== '') alive[alId] = 1;
      }
      var keepM = mergeMem(prev, fresh, alive);
      var changed = !sameMem(prev, keepM);
      CELL_MEM = keepM;
      if (changed) saveCellMem(keepM);
    })();

    /* ── 经卦八位：一位一条 · 上了位就不动 · 满了挤「跑完得最早」的那条 ──
       玉定的规矩：
       ① 有空位就坐，坐哪一卦都行（不按四象挑）；
       ② 坐上就不挪窝 —— 别人上上下下，它不动；
       ③ 八位全满时，先按档位（未读 > 待确认 > 正在运行 > 有后台任务 > 普通跑完）
          顶掉最低档的那条；同一档里新来的顶掉「最近一次跑完时间」最早的那条，坐它让出的那一位；
       ④ 被挤下去的这一轮不上经卦位（六十四席上的位置照旧），
          之后只有当它自己又跑起来、或时间又刷新过，才会重新占位；
       ⑤ 跑完时间一样时，先上位的留、后到的让；
       ⑥ 坐位与顶位都按盘面顺时针一圈走（离 → 坤 → 兑 → 乾 → 坎 → 艮 → 震 → 巽）；
       ⑦ 被顶下八位的会话，原位置记录当场删掉 —— 否则它下次重新对话时
          会顺着记忆跑回老位子，把刚坐下的新会话挤走，连环错位。
       没占上位的会话仍落在六十四卦那一圈上，不会凭空消失。 */
    var OWN = {};                     /* 卦名 → 1 */
    var sessById = {};
    out.forEach(function(x){ sessById[String(x.id)] = x; });
    var mem = seatMem();

    function ringRank(x){
      var rk = (x.s === "done" && x.unread) ? "unread" : x.s;
      return (rk === "live" || rk === "wait" || rk === "unread" || rk === "done") ? rk : "";
    }
    /* 「最近一次跑完的时间」：还在跑、还在等的那种最不该被挤，给个很远的将来 */
    function doneAtOf(x){
      var rk = ringRank(x);
      if (rk === "live" || rk === "wait") return Number.MAX_SAFE_INTEGER;
      return Number(x.at) || 0;
    }
    /* 经卦八位的档：未读 > 待确认 > 正在运行 > 有后台任务 > 普通跑完。
       「有后台任务」＝跑完（或静着）但后台还有任务在跑，不是正在回复。 */
    function ringTier(x){
      var rk = ringRank(x);
      if (rk === "unread") return 5;
      if (rk === "wait") return 4;
      if (rk === "live") return 3;
      if (x.bg) return 2;
      return rk === "" ? 0 : 1;
    }

    var seated = {};                  /* id → 卦名 */
    var since = {};                   /* id → 上位先后：时间打平时，先上位的留 */
    var seq = 0;
    function seatIt(x, g){ OWN[g] = 1; seated[String(x.id)] = g; seq += 1; since[String(x.id)] = seq; }

    var cands = out.filter(function(x){ return ringRank(x) !== ""; });

    /* 被挤下经卦位的名单：时间没刷新之前，原位和空位都不算它的。 */
    var evicted = evictedMem();
    function blocked(x){
      var id = String(x.id);
      return evicted[id] !== undefined && evicted[id] === doneAtOf(x);
    }

    /* ⓪ 固定位：钉在这卦的会话先坐，谁都不许顶 —— 比档位、原位都优先。
       不参与下面的 ③ 让位；解除固定后它就是普通座位。 */
    var fixedMap = pinMem();
    out.forEach(function(x){
      var sid = String(x.id);
      var pg = fixedMap[sid];
      if (!pg || UP_RING.indexOf(pg) < 0) return;
      if (seated[sid] || OWN[pg]) return;
      seatIt(x, pg);
    });

    /* ① 原位：座位记忆里那一卦还空着，就回原位 —— 上了位就不挪窝。
       用持久记忆（mem）而不是上一帧的快照：列表抖动、空帧、面板重挂
       都会让快照丢空，一丢就整盘按顺序重排，新会话总抢正上那位。
       记忆只在「被顶下去」时删（见 ③），所以「固定到被顶为止」这条守得住。
       被顶下去、时间还没刷新的不算。 */
    out.forEach(function(x){
      if (blocked(x)) return;
      var home = mem[String(x.id)];
      if (home && UP_RING.indexOf(home) >= 0 && !OWN[home]) seatIt(x, home);
    });

    /* ② 空位：随便坐一个，不挑卦。 */
    cands.forEach(function(x){
      if (seated[String(x.id)] || blocked(x)) return;
      for (var i = 0; i < UP_RING.length; i++){
        if (!OWN[UP_RING[i]]){ seatIt(x, UP_RING[i]); return; }
      }
    });

    /* ③ 满了：先按档位（未读 > 待确认 > 运行 > 有后台任务 > 普通跑完），
       新来的档高就顶掉最低档里最该让的那条；同档仍按老规矩：
       跑完得最早的让位（打平先上位的留）。 */
    cands.forEach(function(x){
      var id = String(x.id);
      if (seated[id] || blocked(x)) return;
      var victimId = "", victimAt = Infinity, victimTier = Infinity;
      for (var gi = 0; gi < UP_RING.length; gi++){
        var g = UP_RING[gi];
        if (!OWN[g]) continue;
        var holder = "";
        for (var hid in seated){ if (seated[hid] === g){ holder = hid; break; } }
        if (holder === "") continue;
        var hx = sessById[holder];
        if (!hx) continue;
        if (fixedMap[holder]) continue;       /* 固定位不参与让位 */
        var ht = ringTier(hx), at = doneAtOf(hx);
        /* 先比档位（低者让）；同档比跑完时间（早者让），一样早则后上位的让 */
        var laterOne = (ht === victimTier && at === victimAt && victimId !== "" && (since[holder] || 0) > (since[victimId] || 0));
        if (ht < victimTier || (ht === victimTier && (at < victimAt || laterOne))){
          victimTier = ht; victimAt = at; victimId = holder;
        }
      }
      if (victimId === "") return;
      var xTier = ringTier(x);
      /* 档比最低的那位还低，就不换；同档再按老规矩比跑完时间 */
      if (xTier < victimTier) return;
      if (xTier === victimTier && doneAtOf(x) <= victimAt) return;
      var vg = seated[victimId];
      delete seated[victimId];
      seatIt(x, vg);
      /* 记下「被谁挤了、当时它的跑完时间是多少」：时间不变就不许再回来 */
      evicted[victimId] = victimAt;
      /* 被顶下八位的会话，原位置记录一并删掉。
         不删的话，下次它重新对话要上位时，①「原位」会把它拉回老位子，
         把刚坐上那儿的新会话挤走，自己再被补到别的卦位 —— 连环错位。
         删掉之后它只能按「当前最老」重新排，位子留给新来的人。 */
      delete mem[victimId];
    });

    var fresh = {};
    for (var sk in seated) fresh[sk] = seated[sk];
    out.forEach(function(x){
      var id = String(x.id);
      if (seated[id]) x.seat = seated[id];
    });
    /* 只增补不覆盖：这一帧没坐上、但会话还在的，位置先留着，
       等空出来它自己回去 —— 别让列表抖一下就把它挤出原位。 */
    if (list && list.length > 0){
      var aliveNow = {}, ai;
      for (ai = 0; ai < list.length; ai++){
        var aid = list[ai] && list[ai].id != null ? String(list[ai].id) : '';
        if (aid !== '') aliveNow[aid] = 1;
      }
      saveSeatMem(mergeMem(seatMem(), fresh, aliveNow));
      for (var ek in evicted){ if (!aliveNow[ek]) delete evicted[ek]; }
      saveEvicted(evicted);
    }

    return out;
  }


  /* ── 宿主入口：喂第一批数据，画第一版 ── */
  if (opts.sessions){ RAW_SESSIONS = opts.sessions; DATA.sessions = normalize(opts.sessions); }
  if (opts.searchRows) SEARCH_ROWS = opts.searchRows;
  if (opts.tools)    DATA.tools = opts.tools;
  if (opts.labels)   DATA.labels = opts.labels;
  if (opts.ring)     DATA.ring = opts.ring;   /* zhi | icon | animal */
  if (opts.workspaces) DATA.workspaces = opts.workspaces;
  if (opts.settingsMode) { try { wbEl.classList.add('is-set'); } catch (error) {} }
  build();
  /* 冷启动：会话列表还没来，先别露这张空盘（见 CSS .is-wait-first）。
     第一份非空数据到了再露（update 里摘）；两秒半还等不到就照常露，
     真没有会话、或者宿主压根不推，也不会一直空着。 */
  if (FIRST_WAIT){
    try { wbEl.classList.add('is-wait-first'); } catch (error) {}
    try { setTimeout(clearFirstWait, 2500); } catch (error) {}
  }

  /* ── 交互出口：盘只负责说「谁被点了」 ── */
  function payloadOf(el){
    if (!el || typeof el.getAttribute !== 'function') return null;
    /* 太极：白半边派发、黑半边精炼，两枚鱼眼开规矩与记录。
       设置盘里它只是「一层」，点哪儿都算点了太极（那一格的浮层）。 */
    var taiji = el.getAttribute('data-taiji');
    if (taiji != null){
      if (opts.settingsMode) return { kind: 'taiji', id: 'taiji', name: '太极', act: 'taiji', ids: [] };
      return { kind: 'taiji', id: 'taiji', name: '太极', act: String(taiji), ids: [] };
    }
    /* 地支的某一支：放了工作区的，主盘上点它就是那个工作区（和四象一样：
       左键新开会话、右键工作区菜单）；空的那一支点了什么也不做。
       设置盘里则一律报回这一支，好把浮层开在它身上。 */
    var zseat = el.getAttribute('data-zseat');
    if (zseat != null){
      if (opts.settingsMode) return { kind: 'zhi', id: String(zseat), name: ZHI_CH[Number(zseat)] || '', ids: [] };
      var zws = el.getAttribute('data-zws');
      if (zws){
        var zwid = el.getAttribute('data-zwid') || zws;
        return { kind: 'zhiws', id: zwid, name: zws, ids: [zwid] };
      }
      return null;
    }
    if (el.getAttribute('data-zhi')){
      /* 主盘上这圈环带没有单击动作（十二支入口已冻结），别让它把双击功能入口卡挡掉；
         设置盘仍要靠它 + fallSpot 认位置。 */
      return opts.settingsMode ? { kind: 'zhi', id: 'zhi', name: '地支', ids: [] } : null;
    }
    if (el.getAttribute('data-scale')) return { kind: 'scale', id: 'scale', name: '刻度盘', ids: [] };
    if (el.getAttribute('data-slot') != null) return { kind: 'slot', id: el.getAttribute('data-slot'), name: el.getAttribute('data-xiu') || '', ids: [] };
    var ws = el.getAttribute('data-workspace');
    if (ws){
      /* 四象放的是工作区：盘只报「哪一象被点了」，
         左键新开会话、右键工作区菜单，都由宿主接线。 */
      return { kind: 'workspace', id: ws, name: ws, ids: [] };
    }
    /* 设置模式下，坐着的席位也当「席位」看：要的是位置，不是里面那个人 */
    if (opts.settingsMode && el.getAttribute('data-cell')){
      var sk = el.getAttribute('data-seat') || '';
      return { kind: 'cell', id: sk, name: sk, ids: [] };
    }
    var session = el.getAttribute('data-session');
    if (session){
      var sIds = String(el.getAttribute('data-ids') || '').split(',').filter(Boolean);
      if (sIds.indexOf(session) < 0) sIds.unshift(session);
      return { kind: 'session', id: session, name: el.getAttribute('data-seat') || '', ids: sIds };
    }
    /* 空席：只有格，没有人。点它什么也不该发生 —— 若不在这儿截住，
       点击会一路冒到外面那一区的经卦上，替他开了别的会话。 */
    if (el.getAttribute('data-cell')){
      if (opts.settingsMode) return { kind: 'cell', id: el.getAttribute('data-seat') || '', name: el.getAttribute('data-seat') || '', ids: [] };
      return null;
    }
    var entry = el.getAttribute('data-entry');
    if (entry) return { kind: 'entry', id: entry, name: el.getAttribute('data-title') || '', ids: [entry] };
    var tri = el.getAttribute('data-trigram');
    if (tri){
      var ids = (el.getAttribute('data-ids') || '').split(',').filter(Boolean);
      return { kind: 'trigram', id: tri, name: tri, ids: ids };
    }
    return null;
  }
  function hitOf(target){
    var el = target && typeof target.closest === 'function'
      ? target.closest('[data-session],[data-cell],[data-entry],[data-zseat],[data-trigram],[data-taiji],[data-workspace],[data-scale],[data-slot],[data-zhi]') : null;
    return payloadOf(el);
  }
  /* 设置盘里点歪了也认落点：地支字/圆点小、六十四卦格更小，
     点进缝隙只会落到整圈热区（弹出的浮层没带位置，清单是只读的，
     看着就是「点了功能没反应」）。按落点反算最近的那一支/那一格。 */
  function fallSpot(event){
    try {
      if (!diskEl || !diskEl.getScreenCTM || typeof diskEl.createSVGPoint !== 'function') return null;
      var ctm = diskEl.getScreenCTM();
      if (!ctm) return null;
      var pt = diskEl.createSVGPoint();
      pt.x = event.clientX; pt.y = event.clientY;
      var loc = pt.matrixTransform(ctm.inverse());
      var dx = loc.x - CX, dy = loc.y - CY;
      var r = Math.sqrt(dx * dx + dy * dy);
      var ang = Math.atan2(dy, dx) * 180 / Math.PI;
      /* 地支：R_ZHI 那一圈，位置角 = 90 + 序号*30 */
      if (Math.abs(r - R_ZHI) <= 26){
        var zi = Math.round((ang - 90) / 30) % 12;
        if (zi < 0) zi += 12;
        return { kind: 'zhi', id: String(zi), name: ZHI_CH[zi] || '', ids: [] };
      }
      /* 六十四卦：R64 那一圈，每格角 = -90 + qk*45 - 22.5 + (qj+0.5)*5.625 */
      if (r >= R64[0] - 8 && r <= R64[5] + 8){
        var best = null, bestGap = 1e9;
        for (var qk = 0; qk < 8; qk++){
          var cen = -90 + qk * 45;
          for (var qj = 0; qj < 8; qj++){
            var ca = cen - 22.5 + (qj + 0.5) * 5.625;
            var d = Math.abs(((ang - ca + 540) % 360) - 180);
            if (d < bestGap){ bestGap = d; best = { up: SEATS[qk].g, low: ORDER8[qj] }; }
          }
        }
        if (best){
          var sk = best.up + best.low;
          return { kind: 'cell', id: sk, name: sk, ids: [] };
        }
      }
    } catch (error) {}
    return null;
  }
  function at(event){ return { x: event.clientX, y: event.clientY }; }

  /* ── 一个卦位上坐了多条会话：悬停浮窗列出这几条的标题 ──
     左键标题进那条会话；右键标题弹宿主的会话菜单。 */
  var seatPop = document.createElement('div');
  seatPop.className = 'seat-pop';
  seatPop.hidden = true;
  shadow.appendChild(seatPop);
  var seatPopFor = '';
  var seatPopHideTimer = 0;
  (function(){
    var st = document.createElement('style');
    st.textContent =
      '.seat-pop{position:fixed;z-index:71;min-width:160px;max-width:290px;padding:6px;' +
      'border:1px solid var(--hair);border-radius:10px;background:color-mix(in oklab,var(--bg) 94%,transparent);' +
      '-webkit-backdrop-filter:blur(10px) saturate(1.2);backdrop-filter:blur(10px) saturate(1.2);' +
      'box-shadow:0 10px 28px color-mix(in oklab,var(--ink) 14%,transparent);' +
      'font:12.5px/1.4 var(--sans);color:var(--ink);}' +
      '.seat-pop[hidden]{display:none;}' +
      '.seat-pop-t{font-size:10.5px;color:var(--ink2);opacity:.8;padding:2px 6px 4px;}' +
      '.seat-pop-i{display:flex;align-items:center;gap:7px;padding:5px 7px;border-radius:7px;cursor:pointer;}' +
      '.seat-pop-i:hover{background:color-mix(in oklab,var(--ink) 7%,transparent);}' +
      '.seat-pop-i b{flex:0 0 auto;width:7px;height:7px;border-radius:50%;background:var(--c,var(--ink2));}' +
      '.seat-pop-i span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}';
    shadow.appendChild(st);
  })();
  function hideSeatPopNow(){
    if (seatPopHideTimer){ clearTimeout(seatPopHideTimer); seatPopHideTimer = 0; }
    seatPop.hidden = true; seatPopFor = '';
  }
  function hideSeatPopSoon(){
    if (seatPopHideTimer) return;
    seatPopHideTimer = setTimeout(function(){ seatPopHideTimer = 0; seatPop.hidden = true; seatPopFor = ''; }, 260);
  }
  function showSeatPop(p, event){
    if (opts.settingsMode) return;
    var ids = (p && p.ids) || [];
    if (!p || p.kind !== 'session' || ids.length < 2) return;
    var seatKey = String(p.name || '');
    var sig = seatKey + '|' + ids.join(',');
    if (seatPopFor !== sig){
      var html = '<div class="seat-pop-t">这一卦坐了 ' + ids.length + ' 条会话</div>';
      for (var i = 0; i < ids.length; i++){
        var r = sessNow(ids[i]);
        var title = r ? String(r.task || r.id) : String(ids[i]);
        var col = r ? cellColorOf(r) : 'var(--ink2)';
        html += '<div class="seat-pop-i" data-psess="' + esc(String(ids[i])) + '" data-pseat="' + esc(seatKey) + '">' +
                '<b style="--c:' + col + '"></b><span>' + esc(title) + '</span></div>';
      }
      seatPop.innerHTML = html;
      seatPopFor = sig;
    }
    if (seatPopHideTimer){ clearTimeout(seatPopHideTimer); seatPopHideTimer = 0; }
    seatPop.hidden = false;
    try {
      var w = seatPop.offsetWidth || 210, h = seatPop.offsetHeight || 140;
      var vw = window.innerWidth || 1280, vh = window.innerHeight || 800;
      var left = event.clientX + 14, top = event.clientY + 16;
      if (left + w > vw - 8) left = Math.max(8, event.clientX - w - 14);
      if (top + h > vh - 8) top = Math.max(8, event.clientY - h - 16);
      seatPop.style.left = left + 'px';
      seatPop.style.top = top + 'px';
    } catch (error) {}
  }
  seatPop.addEventListener('mouseenter', function(){
    if (seatPopHideTimer){ clearTimeout(seatPopHideTimer); seatPopHideTimer = 0; }
  });
  seatPop.addEventListener('mouseleave', function(){ hideSeatPopSoon(); });
  seatPop.addEventListener('click', function(event){
    var row = event.target && event.target.closest ? event.target.closest('[data-psess]') : null;
    if (!row) return;
    var sid = row.getAttribute('data-psess');
    var seatKey = row.getAttribute('data-pseat') || '';
    hideSeatPopNow();
    if (sessNow(sid) && typeof opts.onPick === 'function'){
      opts.onPick({ kind: 'session', id: sid, name: seatKey, ids: [sid] }, at(event));
    }
  });
  seatPop.addEventListener('contextmenu', function(event){
    var row = event.target && event.target.closest ? event.target.closest('[data-psess]') : null;
    if (!row) return;
    event.preventDefault();
    var sid = row.getAttribute('data-psess');
    var seatKey = row.getAttribute('data-pseat') || '';
    hideSeatPopNow();
    if (typeof opts.onMenu === 'function'){
      opts.onMenu({ kind: 'session', id: sid, name: seatKey, ids: [sid] }, at(event));
    }
  });
  var hoverKey = '';
  diskEl.addEventListener('click', function(event){
    var p = hitOf(event.target);
    /* 设置盘里点整圈热区或缝隙：按落点认最近的支/格，弹出来的浮层才带位置 */
    if (opts.settingsMode && (!p || (p.kind === 'zhi' && p.id === 'zhi'))){
      var near = fallSpot(event);
      if (near) p = near;
    }
    /* 上弦这一下由盘自己出，不等宿主：点太极两半，先转，再开框。
       两枚鱼眼（规矩、记录）不转 —— 那只是打开一张纸，不是派活。 */
    if (p && p.kind === 'taiji' && !opts.settingsMode
        && (p.act === 'dispatch' || p.act === 'refine')) {
      try { api.launch(); } catch (error) { console.error('workbench: launch failed', error); }
    }
    if (!opts.onPick || !p) return;
    opts.onPick(p, at(event));
  });
  diskEl.addEventListener('contextmenu', function(event){
    var p = hitOf(event.target);
    if (!p || !opts.onMenu) return;
    event.preventDefault();
    opts.onMenu(p, at(event));
  });
  /* 悬停暂停：只停「指针下那件东西所在的那一圈」。
     判据不按圈名，按「它可不可点」—— 就看指针落点这一路往上，有没有哪一层的 cursor 成了手。
     这正是人眼看得到的那个信号：空着的支、空着的席、还没放入口的星宿，光标是箭头，就不停；
     等星宿以后放了入口，那一片自己会变手，于是自己就会停，这里一个字都不用改。
     先由落点认出它属于哪一圈（地支 / 重卦 / 星宿），再逐层验 cursor，最多走六层就够。 */
  var HOLD_RINGS = [
    { sel: '.zodiac-ring', cls: 'is-hold-zhi' },    /* 地支：功能入口 */
    { sel: '.ring64',      cls: 'is-hold-cell' },   /* 重卦：会话席位 */
    { sel: '.ring28',      cls: 'is-hold-slot' }    /* 星宿：现在空着，放入口后自动认 */
  ];
  var holdEl = null;
  function cursorOf(node){
    if (!node) return '';
    try { return getComputedStyle(node).cursor || ''; } catch (error) { return ''; }
  }
  function ringOf(node){
    for (var i = 0; i < HOLD_RINGS.length; i++){
      var g = (node.closest ? node.closest(HOLD_RINGS[i].sel) : null);
      if (g) return { ring: HOLD_RINGS[i], group: g };
    }
    return null;
  }
  function holdFor(target){
    /* 设置盘通身静止，不必再开这道闸 */
    if (opts.settingsMode) return;
    var node = (target && target.nodeType === 1) ? target : null;
    /* 同一件东西上移动不必反复量样式：指针在盘上动，一秒能有上百次 pointermove */
    if (node === holdEl) return;
    holdEl = node;
    var hit = null;
    var got = node ? ringOf(node) : null;
    if (got){
      var probe = node, guard = 0;
      while (probe && guard++ < 6){
        if (cursorOf(probe) === 'pointer'){ hit = got.ring; break; }
        if (probe === got.group) break;
        probe = probe.parentElement || null;
      }
      /* 圈本身也可能整圈可点（地支那道环带热区就是） */
      if (!hit && cursorOf(got.group) === 'pointer') hit = got.ring;
    }
    for (var i = 0; i < HOLD_RINGS.length; i++){
      var on = !!(hit && hit === HOLD_RINGS[i]);
      if (wbEl.classList.contains(HOLD_RINGS[i].cls) !== on){
        wbEl.classList.toggle(HOLD_RINGS[i].cls, on);
      }
    }
  }
  diskEl.addEventListener('pointermove', function(event){
    holdFor(event.target);
    var p = hitOf(event.target);
    /* 一个卦位坐了多条会话：弹浮窗列标题；单条仍走宿主那条普通提示 */
    if (p && p.kind === 'session' && p.ids && p.ids.length > 1) showSeatPop(p, event);
    else hideSeatPopSoon();
    if (!opts.onHover) return;
    var key = p ? (p.kind + ':' + p.id) : '';
    if (key !== hoverKey){
      hoverKey = key;
      if (!p) { if (opts.onLeave) opts.onLeave(); return; }
    }
    if (p) opts.onHover(p, at(event));
  });
  diskEl.addEventListener('pointerleave', function(){
    holdEl = null;
    holdFor(null);
    hoverKey = '';
    hideSeatPopSoon();
    if (opts.onLeave) opts.onLeave();
  });

  /* ── 派发的节拍：呼吸、呼吸、推 ──
     一轮 5.2 秒：
       0 — 2.8s   外沿蓝圈呼吸两次（一次 1.4 秒；这是「调度台在跑」的呼吸，不是闪）
       2.8 — 4.5s 把它推出去（1.7 秒，缓缓扫过盘面，不是一下刷过去）
       4.3 — 5.4s 推抵盘缘时，刻度盘亮蓝呼应，然后一起淡下去
     派完就停，回到常态。 */
  var SCAN_BREATH_MS = 1400;
  var SCAN_BREATHS = 2;
  var SCAN_PUSH_AT = SCAN_BREATH_MS * SCAN_BREATHS;   /* 2800 */
  var SCAN_PUSH_MS = 1650;
  /* 推到最后 5% 时它已经贴住刻度线了，蓝光就在这一刻起 —— 到即亮，不是提前亮 */
  var SCAN_ECHO_AT = SCAN_PUSH_AT + SCAN_PUSH_MS - 80;
  var SCAN_ECHO_MS = 900;
  var SCAN_CYCLE = SCAN_ECHO_AT + SCAN_ECHO_MS;
  var scanTimer = 0;
  var scanAnims = [];
  /* 这一轮扫描的起手时刻：收手要按它算「现在演到第几段」（见 requestScanSettle） */
  var SCAN_ROUND_AT = 0;
  /* 已经在等收手了，别再排第二道 —— 数据一秒可能来好几次 */
  var SCAN_SETTLING = 0;
  var SCAN_SCALE = 272 / 48;          /* 推满：外沿到盘缘 */

  function stopScanAnims(){
    /* 一刀切地 cancel，扫描是「啪」地没了，接着选中才起 —— 中间那一下就是停顿。
       现在让它先淡出去（180ms）再收手：扫描的余光与选中起手叠着走。 */
    if (!scanEl){
      for (var z = 0; z < scanAnims.length; z++){ try { scanAnims[z].cancel(); } catch (error) {} }
      scanAnims = [];
      return;
    }
    var dying = scanAnims;
    scanAnims = [];
    var fade = null;
    try {
      scanEl.style.opacity = '';
      fade = scanEl.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: 'ease-out', fill: 'forwards' });
    } catch (error) { fade = null; }
    setTimeout(function(){
      for (var i = 0; i < dying.length; i++){ try { dying[i].cancel(); } catch (error) {} }
      /* 这道淡出必须自己撤掉：留着 fill:forwards，下一次扫描就整层看不见了 */
      try { if (fade) fade.cancel(); } catch (error) {}
      try { scanEl.style.opacity = ''; } catch (error) {}
    }, 190);
  }

  function runScanCycle(){
    if (!scanEl) return;
    SCAN_ROUND_AT = Date.now();
    var rim = scanEl.querySelector('.scan-rim');
    var glow = scanEl.querySelector('.scan-rim-glow');
    var push = scanEl.querySelector('.scan-push');
    var soft = scanEl.querySelector('.scan-push-soft');
    var echo = scanEl.querySelector('.scan-echo');
    var echoGlow = scanEl.querySelector('.scan-echo-glow');
    stopScanAnims();
    try {
      /* 呼吸两下：外沿的蓝光慢慢亮、慢慢暗 —— 这是「调度台在跑」，不是闪 */
      if (rim){
        scanAnims.push(rim.animate([
          { opacity: .18 }, { opacity: 1 }, { opacity: .18 },
        ], { duration: SCAN_BREATH_MS, iterations: SCAN_BREATHS,
             easing: 'ease-in-out', fill: 'none' }));
      }
      if (glow){
        scanAnims.push(glow.animate([
          { opacity: 0 }, { opacity: .5 }, { opacity: 0 },
        ], { duration: SCAN_BREATH_MS, iterations: SCAN_BREATHS,
             easing: 'ease-in-out', fill: 'none' }));
      }
      /* 推：那颗圈自己往外走，缓缓扫到盘缘 */
      if (push){
        scanAnims.push(push.animate([
          { transform: 'scale(1)', opacity: .95 },
          { transform: 'scale(' + (1 + (SCAN_SCALE - 1) * .6).toFixed(2) + ')', opacity: .8, offset: .6 },
          { transform: 'scale(' + SCAN_SCALE.toFixed(2) + ')', opacity: 0 },
        ], { duration: SCAN_PUSH_MS, delay: SCAN_PUSH_AT,
             easing: 'cubic-bezier(.26,.03,.16,1)', fill: 'none' }));
      }
      if (soft){
        scanAnims.push(soft.animate([
          { transform: 'scale(1)', opacity: .42 },
          { transform: 'scale(' + (SCAN_SCALE + 0.2).toFixed(2) + ')', opacity: 0 },
        ], { duration: SCAN_PUSH_MS + 220, delay: SCAN_PUSH_AT + 60,
             easing: 'cubic-bezier(.3,.08,.26,1)', fill: 'none' }));
      }
      /* 刻度盘呼应：推抵盘缘那一下，整圈跟着亮，再一起淡 */
      if (echo){
        scanAnims.push(echo.animate([
          { opacity: 0, offset: 0 },
          { opacity: .95, offset: .11 },
          { opacity: .82, offset: .26 },
          { opacity: 0, offset: 1 },
        ], { duration: SCAN_ECHO_MS, delay: SCAN_ECHO_AT, easing: 'ease-out', fill: 'none' }));
      }
      if (echoGlow){
        scanAnims.push(echoGlow.animate([
          { opacity: 0, offset: 0 },
          { opacity: .32, offset: .14 },
          { opacity: 0, offset: 1 },
        ], { duration: SCAN_ECHO_MS, delay: SCAN_ECHO_AT, easing: 'ease-out', fill: 'none' }));
      }
    } catch (error) {}
  }

  /* 派发的动静由盘自己看：轮询调度台的 busy。
     不走宿主那条回调 —— 宿主那份代码要重启才更新，盘是每次现取的。 */
  /* 扫描的两个开关是「插件叫开」与「轮询看到的忙」，后者会把前者刷掉。
     加成一把锁：开了就锁住，直到插件说停（或太久没动静）。 */
  var SCAN_LOCK = 0, SCAN_AT = 0;
  /* 精炼也有自己的一口气：只闪太极外圈，不往外推。
     它和扫描共用那一层 SVG，故各自一把锁 —— 别让「调度台忙」把它刷掉。 */
  var REFINE_LOCK = 0;
  /* 自动切回时留下的来处：{ kind: 'session' | 'panel', id }。
     盘面会一直标着，直到用户点一下（由插件那边清）。 */
  var ORIGIN = null;
  var BUSY_SEATS = false;
  var probeTimer = 0;
  var lastLogLen = -1;
  var probing = false;
  function probeDispatch(){
    if (probing) return;
    probing = true;
    probeTimer = setTimeout(function(){
      if (typeof document !== 'undefined' && document.hidden) { probing = false; return probeDispatch(); }
      var done = function(){ probing = false; probeDispatch(); };
      /* 没在扫描、也没有会话在跑：这一轮不问（定时器照旧，下一轮再看） */
      if (!SCAN_LOCK && !BUSY_SEATS) return done();
      try {
        fetch('/dispatcher/state', { cache: 'no-store' })
          .then(function(res){ return res.ok ? res.json() : null; })
          .then(function(body){
            if (body && body.ok === true) {
              var busy = body.busy === true;
              /* 插件说了「我开了扫」就听它的，别让这一秒的状态把它刷掉：
                 派发还没起来时 busy 是 false，扫一下就没了，看着像没扫过。 */
              if (!SCAN_LOCK && !REFINE_LOCK) wbEl.classList.toggle('is-scan', busy);
              var log = Array.isArray(body.log) ? body.log : [];
              if (lastLogLen >= 0 && log.length !== lastLogLen) {
                var last = log[log.length - 1];
                var text = last && typeof last.text === 'string' ? last.text : '';
                if (last && last.role === 'assistant' && !busy && /没有回复/.test(text)) {
                  try { api.failFlash(2400); } catch (error) {}
                }
              }
              lastLogLen = log.length;
              /* 派发那头的目标名单：各条投递成功就各自报上来，
                 哪条到了就给哪条排队 —— 不排队等齐，可以并存。 */
              var tg = Array.isArray(body.targets) ? body.targets : [];
              if (tg.length && SCAN_LOCK){ try { api.spot(tg); } catch (error) {} }
            }
            done();
          })
          .catch(done);
      } catch (error) { done(); }
    }, 1000);
  }
  if (!opts.settingsMode) { try { probeDispatch(); } catch (error) { console.error('workbench: dispatch probe failed', error); } }

  /* ── 对外接口 ── */
  /* 扫描层：与主盘共用一套 viewBox，叠在 .stage 上。
     单独一个 svg，是为了它永不参与 build() 的重绘。 */
  var scanEl = null;
  function scanLayer(){
    if (scanEl) return scanEl;
    /* 这两个数与 build() 里的 R_TAIJI / R_RING 同值：
       那两个是 build 的局部量，这一层够不着，故就地写死。 */
    var R_IN = 51, R_OUT = 292;
    var el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('class', 'scan-layer');
    el.setAttribute('viewBox', '0 0 1040 840');
    el.setAttribute('aria-hidden', 'true');

    /* 一轮 6 秒：缓呼吸三口，第四下推出去。 */
    var CYCLE = 6;
    var PULSE = 1.05;                     /* 一口气的宽 */
    var BEATS = [0.15, 1.55, 2.95];       /* 三口气的起手（秒） */
    var PUSH = 4.3;                       /* 推出去（秒） */

    /* 每口气五个点：起、半、满、半、落。直线插值也成了缓的曲线 */
    function breathKeys(){
      var v = ["0"], k = ["0"];
      for (var i = 0; i < BEATS.length; i++){
        var t0 = BEATS[i] / CYCLE, w = PULSE / CYCLE;
        k.push((t0 + w * 0.02).toFixed(3)); v.push("0");
        k.push((t0 + w * 0.30).toFixed(3)); v.push(".55");
        k.push((t0 + w * 0.52).toFixed(3)); v.push("1");
        k.push((t0 + w * 0.74).toFixed(3)); v.push(".62");
        k.push((t0 + w * 0.98).toFixed(3)); v.push("0");
      }
      k.push("1"); v.push("0");
      return { v: v.join(";"), k: k.join(";") };
    }
    var BK = breathKeys();
    var PK = PUSH / CYCLE;
    var AK = (PUSH + 0.8) / CYCLE;

    /* 气浪：先不亮，PUSH 处从太极外圈弹出，0.8 秒扫到盘缘，散掉。
       keyTimes 必须以 1 收尾 —— 上一版没收尾，整条被判无效：
       半径在动、亮度被丢掉，于是什么都看不见。 */
    function wave(){
      return '<g class="scan-wave">' +
        '<circle cx="520" cy="420" r="' + R_IN + '" fill="none" stroke="var(--live)" stroke-width="2.4" opacity="0">' +
          '<animate attributeName="r" values="' + R_IN + ';' + R_IN + ';' + R_OUT + ';' + R_OUT +
            ' keyTimes="0;' + PK.toFixed(3) + ';' + AK.toFixed(3) + ';1" dur="' + CYCLE + 's" repeatCount="indefinite"/>' +
          '<animate attributeName="opacity" values="0;0;1;.55;0;0"' +
            ' keyTimes="0;' + PK.toFixed(3) + ';' + (PK + 0.012).toFixed(3) + ';' + (PK + 0.10).toFixed(3) + ';' + AK.toFixed(3) + ';1"' +
            ' dur="' + CYCLE + 's" repeatCount="indefinite"/>' +
        '</circle>' +
        '<circle cx="520" cy="420" r="' + R_IN + '" fill="none" stroke="var(--live)" stroke-width="7" filter="url(#wbScanBlur)" opacity="0">' +
          '<animate attributeName="r" values="' + R_IN + ';' + R_IN + ';' + R_OUT + ';' + R_OUT +
            ' keyTimes="0;' + (PK + 0.01).toFixed(3) + ';' + (AK + 0.05).toFixed(3) + ';1" dur="' + CYCLE + 's" repeatCount="indefinite"/>' +
          '<animate attributeName="opacity" values="0;0;.42;.26;0;0"' +
            ' keyTimes="0;' + (PK + 0.01).toFixed(3) + ';' + (PK + 0.03).toFixed(3) + ';' + (PK + 0.12).toFixed(3) + ';' + (AK + 0.04).toFixed(3) + ';1"' +
            ' dur="' + CYCLE + 's" repeatCount="indefinite"/>' +
        '</circle>' +
      '</g>';
    }

    el.innerHTML =
      '<defs><filter id="wbScanBlur" x="-40%" y="-40%" width="180%" height="180%">' +
        '<feGaussianBlur stdDeviation="3.2"/>' +
      '</filter></defs>' +
      /* 太极外沿那颗蓝圈：平时薄薄一层光，派发时在这里闪 */
      '<circle class="scan-rim" cx="520" cy="420" r="' + R_IN + '" fill="none" ' +
        'stroke="var(--live)" stroke-width="2.6" opacity=".22"/>' +
      '<circle class="scan-rim-glow" cx="520" cy="420" r="' + R_IN + '" fill="none" ' +
        'stroke="var(--live)" stroke-width="7" filter="url(#wbScanBlur)" opacity="0"/>' +
      /* 推：外沿那颗圈本身被推出去 —— 48 一路放大到盘缘。
         non-scaling-stroke 让描边不跟着放大变粗，读作「一颗圈在走」，不是「一团越铺越宽」。 */
      '<circle class="scan-push" cx="520" cy="420" r="' + R_IN + '" fill="none" ' +
        'stroke="var(--live)" stroke-width="2.6" vector-effect="non-scaling-stroke" opacity="0"/>' +
      /* 与它同时出现的那道扩散：更宽、更淡、糊一点 */
      '<circle class="scan-push-soft" cx="520" cy="420" r="' + R_IN + '" fill="none" ' +
        'stroke="var(--live)" stroke-width="6" filter="url(#wbScanBlur)" ' +
        'vector-effect="non-scaling-stroke" opacity="0"/>' +
      /* 刻度盘呼应：推抵盘缘时，这一圈跟着亮蓝，然后一起淡下去 */
      '<circle class="scan-echo" cx="520" cy="420" r="' + (R_OUT - 1) + '" fill="none" ' +
        'stroke="var(--live)" stroke-width="2" opacity="0"/>' +
      /* 外光只留一点点：原来那圈描边 8 + 模糊 3.2，把蓝光的边吹到刻度线外面去了 */
      '<circle class="scan-echo-glow" cx="520" cy="420" r="' + (R_OUT - 1) + '" fill="none" ' +
        'stroke="var(--live)" stroke-width="4" filter="url(#wbScanBlur)" opacity="0"/>' +
      /* 派不成时的那一下红 */
      '<circle class="scan-fail" cx="520" cy="420" r="' + R_IN + '" fill="none" stroke="#C63A26" stroke-width="2.6" opacity="0"/>';
    (shadow.querySelector('.stage') || wbEl).appendChild(el);
    scanEl = el;
    return el;
  }


  /* 把扫描层贴着 #disk 摆：两层共用同一个 viewBox 与同一个盒子，
     坐标才对得上（刻度线在哪，推的环就该落在哪）。 */
  /* 覆盖层贴着 #disk 摆：同一个盒子、同一个 viewBox，坐标才对得上。
     viewBox 也要跟着抄 —— 面板窄的时候主盘会换成 680 见方的那一个，
     只抄盒子不抄 viewBox，坐标就整体错位。 */
  function fitLayer(el, ref){
    if (!el || !ref) return;
    try {
      var stage = shadow.querySelector('.stage') || wbEl;
      var d = ref.getBoundingClientRect();
      var st = stage.getBoundingClientRect();
      if (!d.width || !d.height) return;
      var vb = ref.getAttribute('viewBox');
      if (vb) el.setAttribute('viewBox', vb);
      el.style.left = (d.left - st.left) + 'px';
      el.style.top = (d.top - st.top) + 'px';
      el.style.width = d.width + 'px';
      el.style.height = d.height + 'px';
    } catch (error) {}
  }
  function fitScanLayer(){ fitLayer(scanEl, diskEl); }

  function settingsNow(){
    if (PENDING) return PENDING.set;
    if (SETTINGS && SET_SEEN === SET_GEN) return SETTINGS;
    /* 默认值＝「我这一套」：新用户没存过设置，设置盘与盘面都按这一套来 */
    var o = {
      colors: {}, motion: {}, quad: {}, pins: {}, zhiWs: {},
      state: { live: STATE_DEF.live, wait: STATE_DEF.wait, unread: STATE_DEF.unread, done: STATE_DEF.done },
      breath: DUR_DEF.breath, switchSec: DUR_DEF.switchSec, dotSize: DUR_DEF.dotSize,
      flySpeed: DUR_DEF.flySpeed, ringSpin: DUR_DEF.ringSpin, ringDir: DUR_DEF.ringDir,
      guaOriginPower: GUA_PW_DEF, seatOriginPower: SEAT_PW_DEF,
      xsOriginSec: DUR_DEF.xsOriginSec, waitBreathSec: DUR_DEF.waitBreathSec,
      autoReturn: true, dispatchDrop: true,
      refineColor: REFINE_C_DEF, refineWidth: REFINE_W_DEF
    };
    try {
      var raw = window.localStorage.getItem(SET_KEY);
      if (raw){
        var p = JSON.parse(raw);
        if (p && typeof p === 'object'){
          o.colors = p.colors || {}; o.motion = p.motion || {}; o.quad = p.quad || {};
          o.pins = p.pins || {};
          o.zhiWs = (p.zhiWs && typeof p.zhiWs === 'object') ? p.zhiWs : {};
          if (p.state && typeof p.state === 'object'){
            for (var sk0 in p.state){ if (typeof p.state[sk0] === 'string') o.state[sk0] = p.state[sk0]; }
          }
          if (typeof p.breath === 'number') o.breath = p.breath;
          /* 这几位是从存的东西里白名单搬过来的：新加的键不在这儿登记，
             写得进去、读不回来 —— 看着就是「点了没反应」。 */
          if (typeof p.switchSec === 'number') o.switchSec = p.switchSec;
          if (typeof p.dotSize === 'number') o.dotSize = p.dotSize;
          /* 飞光的速度（px/ms）—— 整盘那一层的「光速」 */
          if (typeof p.flySpeed === 'number' && isFinite(p.flySpeed)) o.flySpeed = p.flySpeed;
          if (typeof p.ringSpin === 'number') o.ringSpin = p.ringSpin;
          if (p.ringDir === 1 || p.ringDir === -1) o.ringDir = p.ringDir;
          /* 来处提醒：十二支那支换成的颜色；两处扩散各扩到多大 */
          if (typeof p.zhiOriginColor === 'string') o.zhiOriginColor = p.zhiOriginColor;
          if (typeof p.guaOriginPower === 'number' && isFinite(p.guaOriginPower)) o.guaOriginPower = p.guaOriginPower;
          if (typeof p.seatOriginPower === 'number' && isFinite(p.seatOriginPower)) o.seatOriginPower = p.seatOriginPower;
          if (typeof p.xsOriginSec === 'number' && isFinite(p.xsOriginSec)) o.xsOriginSec = p.xsOriginSec;
          if (typeof p.waitBreathSec === 'number' && isFinite(p.waitBreathSec)) o.waitBreathSec = p.waitBreathSec;
          /* 派完那条临时会话删不删（true ＝ 派发后删除，默认就是它） */
          if (typeof p.dispatchDrop === 'boolean') o.dispatchDrop = p.dispatchDrop;
          /* 停手后自不自动切回会话（false ＝ 一直停在盘上） */
          if (typeof p.autoReturn === 'boolean') o.autoReturn = p.autoReturn;
          /* 精炼那圈气的色与粗细 */
          if (typeof p.refineColor === 'string') o.refineColor = p.refineColor;
          if (typeof p.refineWidth === 'number' && isFinite(p.refineWidth)) o.refineWidth = p.refineWidth;
        }
      }
    } catch (error) {}
    SETTINGS = o;
    SET_SEEN = SET_GEN;
    return SETTINGS;
  }
  function saveSettingsNow(){
    /* 草稿期间只记一笔，不落盘、不换代 —— 盘面照旧，等「确定」 */
    if (PENDING){ PENDING.dirty = true; return; }
    try { window.localStorage.setItem(SET_KEY, JSON.stringify(settingsNow())); } catch (error) {}
    SET_GEN += 1;      /* 其它实例手里的那本作废，下次读重来 */
  }
  function colorOf(q){ var c = settingsNow().colors[q]; return c || COLOR_DEF[q] || '#888888'; }
  /* 转速只有一个说法：一圈多少秒。旧的「倍速」若还留在设置里，并进秒数里算，
     往后一律用秒 —— 倍数是相对谁，说不清；秒是绝对的。 */
  function motionOf(k){
    var m = settingsNow().motion[k] || {}, d = MOTION_DEF[k];
    var dur = (typeof m.dur === 'number' && m.dur >= 0) ? m.dur : d.dur;
    if (typeof m.mul === 'number' && m.mul > 0 && m.mul !== 1) dur = dur / m.mul;
    return {
      dur: Math.max(0, Math.round(dur)),
      dir: (m.dir === 1 || m.dir === -1) ? m.dir : d.dir
    };
  }
  /* 地支那一圈也算在内：键名用 zhi，读写的却是 settings.ringSpin。 */
  function spinSecOf(key){
    return key === 'zhi' ? ringSpinNow() : motionOf(key).dur;
  }
  function setSpinSec(key, sec){
    var s2 = settingsNow();
    var v = Math.round(sec);
    if (key === 'zhi'){
      s2.ringSpin = Math.min(3600, Math.max(0, v));
      return s2.ringSpin;
    }
    v = Math.min(3600, Math.max(0, v));
    s2.motion[key] = s2.motion[key] || {};
    s2.motion[key].dur = v;
    delete s2.motion[key].mul;
    return v;
  }
  /* 十二支的颜色跟所属四象走（四象色在四象区调），不再单独设色。 */
  /* 来处提醒的色：十二支那边不再用残影 —— 环一转，残影扩出去就看不见了。
     改成直接把这个字换成一个显眼的颜色。默认紫：与入口靛青、运行亮蓝都隔得开。 */
  function zhiOriginColorNow(){
    var v = settingsNow().zhiOriginColor;
    return (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) ? v : ZHI_ORIGIN_DEF;
  }
  /* 经卦区扩散到多大（倍数）。1.2 只是轻轻一颤，2.6 能扩到隔壁去 ——
     默认 1.58：三十度一格、三爻横宽四十来点，这个量刚好看得清又不互相打架。 */
  /* 两处扩散各扩到多大（倍数），各存一份、各调各的。
     经卦一格三十度、三爻横宽四十来点，1.58 刚好；重卦六十四格挤在一条带上，
     邻格中心只隔 24px，默认压到 1.4，不然峰值会扑到隔壁。 */
  function echoPowerNow(key, def){
    var v = settingsNow()[key];
    return (typeof v === 'number' && isFinite(v)) ? Math.min(ECHO_MAX, Math.max(ECHO_MIN, v)) : def;
  }
  /* 精炼那圈气的色：没选过就返回空串，applyColors 便不去写变量，
     CSS 里 `var(--refine-c, var(--warn))` 自然落到主题的琥珀上。 */
  function refineColorNow(){
    var v = settingsNow().refineColor;
    return (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) ? v : REFINE_C_DEF;
  }
  function refineWidthNow(){
    var v = settingsNow().refineWidth;
    if (typeof v !== 'number' || !isFinite(v)) return REFINE_W_DEF;
    return Math.min(REFINE_W_MAX, Math.max(REFINE_W_MIN, Math.round(v * 10) / 10));
  }
  function guaOriginPowerNow(){ return echoPowerNow('guaOriginPower', GUA_PW_DEF); }
  function seatOriginPowerNow(){ return echoPowerNow('seatOriginPower', SEAT_PW_DEF); }
  /* 从星宿功能入口回盘时，那一宿星辉呼吸一息多少秒（只影响星宿） */
  function xsOriginSecNow(){
    var v = settingsNow().xsOriginSec;
    if (typeof v !== 'number' || !isFinite(v)) return DUR_DEF.xsOriginSec;
    return Math.min(10, Math.max(0.5, Math.round(v * 10) / 10));
  }
  /* 候旨呼吸一息多少秒（只给「等你回复」的经卦/重卦位用；默认 2 秒） */
  function waitBreathSecNow(){
    var v = settingsNow().waitBreathSec;
    if (typeof v !== 'number' || !isFinite(v)) return DUR_DEF.waitBreathSec;
    return Math.min(10, Math.max(0.5, Math.round(v * 10) / 10));
  }
  /* 地支的方向：默认逆（转起来是逆时针），存在 ringDir。 */
  function ringDirNow(){
    var v = settingsNow().ringDir;
    return (v === 1 || v === -1) ? v : -1;
  }

  var STATE_VAR = { live: '--live', wait: '--waitc', unread: '--urpulse', done: '--g-stale' };
  /* 只写「真的变了」的自定义属性：值没变就不碰，省得每帧重画时让依赖这些变量的动画
     候旨呼吸用 --breath-w（由「呼吸」深浅换算）。 */
  function cssVar(el, name, val){
    try { if (el.style.getPropertyValue(name) !== val) el.style.setProperty(name, val); } catch (error) {}
  }
  function applyColors(){
    for (var i = 0; i < QUAD.length; i++){
      var q = QUAD[i];
      cssVar(wbEl, '--s-' + q, colorOf(q));
    }
    cssVar(wbEl, '--zhi-origin-c', zhiOriginColorNow());
    /* 两处扩散到多大：一条变量下到 keyframes 里，改它不用重建盘 */
    cssVar(wbEl, '--gua-pw', String(guaOriginPowerNow()));
    cssVar(wbEl, '--seat-pw', String(seatOriginPowerNow()));
    cssVar(wbEl, '--xs-org', xsOriginSecNow() + 's');
    cssVar(wbEl, '--wait-breath-dur', waitBreathSecNow() + 's');
    /* 精炼那圈气：色与粗细（糊圈按比例跟上） */
    var rfc = refineColorNow();
    if (rfc) cssVar(wbEl, '--refine-c', rfc);
    else { try { if (wbEl.style.getPropertyValue('--refine-c')) wbEl.style.removeProperty('--refine-c'); } catch (error) {} }
    var rfw = refineWidthNow();
    cssVar(wbEl, '--refine-w', String(rfw));
    cssVar(wbEl, '--refine-gw', String(Math.round(rfw * REFINE_GW_RATE * 10) / 10));
    var stc = settingsNow().state || {};
    for (var k in STATE_VAR){
      if (Object.prototype.hasOwnProperty.call(STATE_VAR, k)){
        var cvk = (typeof stc[k] === 'string' && /^#[0-9a-fA-F]{6}$/.test(stc[k])) ? stc[k] : STATE_DEF[k];
        cssVar(wbEl, STATE_VAR[k], cvk);
      }
    }
    var bd = (typeof settingsNow().breath === 'number') ? settingsNow().breath : DUR_DEF.breath;
    if (bd > 0){
      cssVar(wbEl, '--breath', String(bd));
      cssVar(wbEl, '--breath-w', String(Math.min(1, Math.round((bd + 0.04) * 100) / 100)));
    }
  }

  /* 转速与方向：环都是 CSS 动画，改时长与方向即可；
     太极是 SMIL，改 dur 与 to。字要反补，方向永远与环相反。 */
  var TAIJI_OFF = false;   /* 太极那层是不是被按停了（SMIL 得记着，不然叫不回来） */
  function applyMotion(){
    /* 停 = 把这条动画的名字摘掉。摘掉名字比 play-state:paused 干净：
       预览那三秒是按 play-state 开闸的，停着的层不该被它叫醒。 */
    function turn(el, dur, dir, cwKeys){
      if (!el) return;
      if (!(dur > 0)){ el.style.animationName = 'none'; return; }
      el.style.animationName = '';
      el.style.animationDuration = dur + 's';
      el.style.animationDirection = ((cwKeys ? dir === 1 : dir === -1) ? 'normal' : 'reverse');
    }
    var o = motionOf('out'), r28 = motionOf('r28'), r64 = motionOf('r64'), tj = motionOf('taiji');
    turn(diskEl.querySelector('.ring-out'), o.dur, o.dir, true);
    turn(diskEl.querySelector('.ring28'), r28.dur, r28.dir, true);
    turn(diskEl.querySelector('.ring64'), r64.dur, r64.dir, false);
    var texts = diskEl.querySelectorAll('.ring64 text');
    for (var i = 0; i < texts.length; i++){
      if (!(r64.dur > 0)){ texts[i].style.animationName = 'none'; continue; }
      texts[i].style.animationName = '';
      texts[i].style.animationDuration = r64.dur + 's';
      texts[i].style.animationDirection = (r64.dir === 1) ? 'reverse' : 'normal';
    }
    var anim = diskEl.querySelector('.taiji animateTransform');
    if (anim){
      if (!(tj.dur > 0)){
        /* 太极走的是 SMIL，CSS 那套停法管不着；endElement 就是把它就地收住 */
        if (!TAIJI_OFF){ try { anim.endElement(); } catch (error) {} TAIJI_OFF = true; }
      } else {
        if (TAIJI_OFF){ try { anim.beginElement(); } catch (error) {} TAIJI_OFF = false; }
        /* 值没变就别写：给 SMIL 改 dur/to 会重开这一段时间轴，
           太极会被打回 0 从头转 —— 每次重建都来一下，就是「中心老是归位」。 */
        var durNow = tj.dur + 's';
        var toNow = (tj.dir === -1 ? -360 : 360) + ' 0 0';
        if (anim.getAttribute('dur') !== durNow) anim.setAttribute('dur', durNow);
        if (anim.getAttribute('to') !== toNow) anim.setAttribute('to', toNow);
      }
    }
  }

  function esc(v){
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  }
  function workspaceNames(){
    /* 优先用宿主喂进来的真工作区，盘上的四象名只是方位 */
    var fed = DATA.workspaces;
    if (fed && fed.length){
      var got = [];
      var zhiMap = settingsNow().zhiWs || {};
      for (var fi = 0; fi < fed.length; fi++){
        var fw = fed[fi] || {};
        if (!fw.name) continue;
        var fwn = String(fw.name);
        var ov = settingsNow().quad[fwn];
        var inZhi = Object.prototype.hasOwnProperty.call(zhiMap, fwn);
        got.push({ name: fwn, q: inZhi ? '' : (ov === 'none' ? '' : (ov || fw.quadrant || '')) });
      }
      if (got.length) return got;
    }
    var out = [], nodes = diskEl.querySelectorAll('.si-name[data-workspace]');
    for (var i = 0; i < nodes.length; i++){
      var el = nodes[i], q = el.getAttribute('data-workspace') || QUAD[i] || '';
      out.push({ name: String(el.textContent || ''), q: q });
    }
    return out;
  }


  /* ───────────────────── 新设置：一块专门用来设置的盘 ─────────────────────
     点易字打开；在盘上点哪个区，就在点击处弹出那个区的浮层。
     各区的浮层只列这个区真有的东西：没有转动的地方就没有转速项。 */

  var sdkVeil = document.createElement('div');
  sdkVeil.className = 'sdk-veil';
  sdkVeil.hidden = true;
  sdkVeil.innerHTML =
    '<div class="sdk" role="dialog" aria-label="盘设置">' +
      '<div class="sdk-head"><span class="sdk-t">设置盘</span>' +
        '<span class="sdk-hint">点任一块来调它</span>' +
        '<button type="button" class="set-btn" data-sdkclose="1">收起</button></div>' +
      '<div class="sdk-stage"></div>' +
      '<div class="sdk-pop" hidden></div>' +
    '</div>';
  shadow.appendChild(sdkVeil);

  var sdkPop = sdkVeil.querySelector('.sdk-pop');
  var sdkStage = sdkVeil.querySelector('.sdk-stage');
  var sdkDisk = null;
  var POP_AT = null;      /* 浮层钉住第一次点下的位置，重画也不挪 */

  function sdkSessions(){
    return (RAW_SESSIONS && RAW_SESSIONS.length) ? RAW_SESSIONS : DATA.sessions;
  }
  function refreshSdk(){
    /* 草稿期间不刷：这块盘会把草稿的颜色先画出来，就等于「改一下就生效」了 */
    if (!sdkDisk || PENDING) return;
    try { sdkDisk.update({ sessions: sdkSessions(), tools: DATA.tools, workspaces: DATA.workspaces || [] }); } catch (error) {}
  }
  function openSetDisk(){
    /* 上一次没收尾的草稿不带进来 */
    dropDraft();
    try {
      if (!sdkDisk){
        sdkDisk = mountDisk(sdkStage, {
          sessions: sdkSessions(),
          tools: DATA.tools,
          workspaces: DATA.workspaces || null,
          settingsMode: true,
          onPick: function(p, at){ zoneOpen(p, at); }
        });
      }
      /* 每次打开都同步一次，不只是「已经挂过」的时候：
         这块盘只画一次就不动了，不 update 的话它永远停在第一次挂载时的数据上 ——
         主盘后来新加的入口、刚跑起来的会话，它一概看不见。
         两盘要「看着是同一块盘」，靠的就是这一下。 */
      refreshSdk();
      /* 来处紫也带过去：主盘那支此刻正亮着，设置盘就亮同一支。
         代价只是那块小盘重画一次（它本来就在画），不额外占什么。 */
      if (sdkDisk && typeof sdkDisk.markOrigin === 'function'){
        try {
          if (ORIGIN) sdkDisk.markOrigin(ORIGIN);
          else if (typeof sdkDisk.clearOrigin === 'function') sdkDisk.clearOrigin();
        } catch (error) {}
      }
    } catch (error) {
      try { window.__sdkErr = String((error && error.message) || error); } catch (e2) {}
      sdkStage.innerHTML = '<div class="pk-empty">设置盘没画出来：' + esc((error && error.message) || error) + '</div>';
    }
    try { window.__sdkOpened = (window.__sdkOpened || 0) + 1; } catch (e3) {}
    sdkVeil.hidden = false;
    closeZone();
  }
  function closeZone(){ if (sdkPop) { sdkPop.hidden = true; sdkPop.innerHTML = ''; } }

  /* ── 草稿的三件事：拍、落、弃 ──
     拍：打开一格时把当前设置与入口表各拷一份；
     落：写回 localStorage，再让两块盘重画（只有这一步会动盘面）；
     弃：什么都不写，盘面本来就没动过。 */
  function cloneJson(v){ try { return JSON.parse(JSON.stringify(v)); } catch (error) { return {}; } }
  function beginDraft(){
    if (PENDING) return;
    PENDING = {
      set: cloneJson(settingsNow()),
      entry: cloneJson(entryMap()),
      dirty: false
    };
  }
  /* 光标还在那个「秒/圈」的输入框里：先把它的值收进草稿。
     回车提交时 change 未必先到，不收就会丢掉刚打的数。 */
  function flushSpinInput(){
    try {
      var act = document.activeElement;
      if (!act || typeof act.getAttribute !== 'function') return;
      var key = act.getAttribute('data-zsecin');
      if (key){
        var v = Math.round(Number(act.value));
        if (isFinite(v)){ v = setSpinSec(key, v); act.value = v; }
        return;
      }
      /* 其它可手填的数字项：回车提交前把正在输入的那个也收进来 */
      var swv = act.getAttribute('data-zswitchin');
      if (swv !== null){ var sv = Math.round(Number(act.value)); if (isFinite(sv)) GEN_DRAFT.switchSec = Math.min(SWITCH_MAX, Math.max(SWITCH_MIN, sv)); GEN_DIRTY = true; return; }
      var dv = act.getAttribute('data-zdotin');
      if (dv !== null){ var dn = Number(act.value); if (isFinite(dn)) GEN_DRAFT.dotSize = Math.min(DOT_MAX, Math.max(DOT_MIN, Math.round(dn * 10) / 10)); GEN_DIRTY = true; return; }
      var fv = act.getAttribute('data-zflyin');
      if (fv !== null){ var fn = Number(act.value); if (isFinite(fn)) GEN_DRAFT.flySpeed = Math.min(FLY_MAX, Math.max(FLY_MIN, Math.round(fn * 100) / 100)); GEN_DIRTY = true; return; }
      var bv = act.getAttribute('data-zbreathin');
      if (bv !== null){ var bn = Number(act.value); if (isFinite(bn)) settingsNow().breath = Math.min(0.9, Math.max(0.1, Math.round(bn * 100) / 100)); return; }
      var bsv = act.getAttribute('data-zwbreathsec');
      if (bsv !== null){ var bsn = Number(act.value); if (isFinite(bsn)) settingsNow().waitBreathSec = Math.min(10, Math.max(0.5, Math.round(bsn * 10) / 10)); return; }
      var pv = act.getAttribute('data-zpowin');
      if (pv !== null){ var pn = Number(act.value); if (isFinite(pn)) settingsNow().guaOriginPower = Math.min(ECHO_MAX, Math.max(ECHO_MIN, Math.round(pn * 100) / 100)); return; }
      var pv2 = act.getAttribute('data-spowin');
      if (pv2 !== null){ var pn2 = Number(act.value); if (isFinite(pn2)) settingsNow().seatOriginPower = Math.min(ECHO_MAX, Math.max(ECHO_MIN, Math.round(pn2 * 100) / 100)); return; }
      var rv = act.getAttribute('data-zrefinewin');
      if (rv !== null){ var rn = Number(act.value); if (isFinite(rn)) settingsNow().refineWidth = Math.min(REFINE_W_MAX, Math.max(REFINE_W_MIN, Math.round(rn * 10) / 10)); return; }
      var xv = act.getAttribute('data-zxorgin');
      if (xv !== null){ var xn = Number(act.value); if (isFinite(xn)) settingsNow().xsOriginSec = Math.min(10, Math.max(0.5, Math.round(xn * 10) / 10)); return; }
    } catch (error) {}
  }
  function dropDraft(){
    var was = PENDING !== null;
    PENDING = null;
    GEN_DIRTY = false;
    return was;
  }
  function commitDraft(){
    if (!PENDING){ closeZone(); return; }
    /* 手上还停在输入框里的秒数先收进来（回车可能没等到 change） */
    flushSpinInput();
    if (ZONE_KIND === 'gen' && GEN_DIRTY) commitGen();
    var set = PENDING.set, ent = PENDING.entry;
    try { window.localStorage.setItem(SET_KEY, JSON.stringify(set)); } catch (error) {}
    try { window.localStorage.setItem(ENTRY_KEY, JSON.stringify(ent)); } catch (error) {}
    /* 换代：别的盘手里那本旧账作废。
       入口表是另一份缓存（ENTRY_MAP），得直接换成刚落盘的那一本 ——
       只写 localStorage 的话，下一次读还是老的，盘上像没改。 */
    SETTINGS = null;
    ENTRY_MAP = ent;
    SET_GEN += 1;
    PENDING = null;
    /* 这一下才动盘面：钉位、归属、入口都在这时候重排 */
    try { if (RAW_SESSIONS) DATA.sessions = normalize(RAW_SESSIONS); } catch (error) {}
    try { applyMotion(); } catch (error) {}
    try { applyColors(); } catch (error) {}
    try { build(); } catch (error) {}
    try { refreshSdk(); } catch (error) {}
    closeZone();
  }
  /* 收掉草稿并让盘回到已存的那一版（点 ×／空白处／Esc 用） */
  function cancelDraft(){
    if (!dropDraft()) return;
    SETTINGS = null;
    try { if (RAW_SESSIONS) DATA.sessions = normalize(RAW_SESSIONS); } catch (error) {}
    try { applyMotion(); } catch (error) {}
    try { applyColors(); } catch (error) {}
    try { build(); } catch (error) {}
    try { refreshSdk(); } catch (error) {}
  }



  function placePop(at){
    var box = sdkVeil.querySelector('.sdk');
    if (!box) return;
    var r = box.getBoundingClientRect();
    var w = 272;
    sdkPop.style.width = w + 'px';
    /* 先把它自己量一遍：各块浮层高矮差得多，按固定 80 写死，
       「易 · 整盘」这种就会被切成半截、顶到看不见的地方。 */
    sdkPop.style.left = '8px';
    sdkPop.style.top = '8px';
    var h = sdkPop.offsetHeight || 150;
    var gap = 14;
    var vw = (typeof window !== 'undefined' && window.innerWidth) ? window.innerWidth : 1280;
    var vh = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 800;
    var ax = (at && isFinite(at.x)) ? at.x : (r.left + r.width / 2);
    var ay = (at && isFinite(at.y)) ? at.y : (r.top + r.height / 2);
    var left = ax - r.left + gap;
    var top = ay - r.top + gap;
    /* 下方放不下就翻到点击处上方，再整体收进可视范围 */
    if (top + h > Math.min(r.height, vh) - 8) top = ay - r.top - h - gap;
    left = Math.min(Math.max(8, left), Math.max(8, Math.min(r.width, vw) - w - 8));
    top = Math.min(Math.max(8, top), Math.max(8, Math.min(r.height, vh) - h - 8));
    sdkPop.style.left = left + 'px';
    sdkPop.style.top = top + 'px';
  }

  function popHead(title, sub){
    return '<div class="pk-h"><b>' + esc(title) + '</b>' +
      '<span class="pk-save" hidden>已保存</span>' +
      '<button type="button" class="pk-x" data-zclose="1" aria-label="收起">×</button></div>' +
      (sub ? '<div class="pk-sub">' + esc(sub) + '</div>' : '');
  }
  /* 转速两行：上一行手打秒数，下一行方向与停。
     单位固定「秒/圈」—— 数字就是一圈多少秒，快慢不用换单位换算。
     慢/快固定加减二十秒：步长固定，才敢连点。 */
  function spinRows(key, label){
    var sec = spinSecOf(key);
    var dir = key === 'zhi' ? ringDirNow() : motionOf(key).dir;
    return '<div class="pk-row pk-motion"><span class="pk-lb">' + esc(label) + '</span>' +
      '<button type="button" class="pk-b" data-zsec="' + key + '" data-d="1">慢</button>' +
      '<input type="number" class="pk-num-in" data-zsecin="' + key + '" min="0" max="3600" step="1"' +
      ' value="' + sec + '" aria-label="一圈多少秒">' +
      '<span class="pk-unit">秒/圈</span>' +
      '<button type="button" class="pk-b" data-zsec="' + key + '" data-d="-1">快</button>' +
      '<button type="button" class="pk-b" data-zsecstop="' + key + '">停</button></div>' +
      '<div class="pk-row pk-motion pk-flat"><span class="pk-lb">方向</span>' +
      '<button type="button" class="pk-b' + (dir === 1 ? ' is-on' : '') + '" data-zdir="' + key + '" data-v="1">顺</button>' +
      '<button type="button" class="pk-b' + (dir === -1 ? ' is-on' : '') + '" data-zdir="' + key + '" data-v="-1">逆</button></div>';
  }
  function motionRow(key, label){ return spinRows(key, label || '转速'); }
  /* 来处提醒那两行：经卦区、重卦区都用这一份 —— 枚提醒画在这两处，调也该在这两处调。 */
  function popCell(seat){
    var out = popHead('六十四卦 · ' + (seat || ''), '六十四卦的位置由盘自动安排，不再手动指定');
    out += motionRow('r64', '重卦盘');
    /* 来处那一下扩出去多远。经卦那边也有一行，各调各的 —— 六十四格挤，
       同一倍数在这儿会扑到邻格上，所以两边各有各的默认值。 */
    var spw = seatOriginPowerNow();
    out += '<div class="pk-row pk-motion"><span class="pk-lb">扩散</span>' +
      '<input type="number" class="pk-num-in" data-spowin="1" min="' + ECHO_MIN + '" max="' + ECHO_MAX + '" step="0.01"' +
      ' value="' + spw.toFixed(2) + '" aria-label="扩散倍数">' +
      '<span class="pk-hint">回盘时这六爻扩到几倍 · 一直循环</span></div>';
    return out;
  }

  /* 易字：整盘这一层的设置。眼下手边只有一件 —— 画面什么时候自己切回去。
     时长存在同一份设置里（switchSec，单位秒），插件读的是同一份。 */
  var SWITCH_MIN = 5, SWITCH_MAX = 180, SWITCH_STEP = 5;
  var DOT_MIN = 0.6, DOT_MAX = 2.0, DOT_STEP = 0.1;
  /* 飞光的速度：像素/毫秒。0.30 是默认 —— 170px 那一档约 560ms。
     八位离重卦格远近不同，速度固定才不会「近处慢、远处快」；
     所以这一项管的是**速度**，不是时长，飞行时长由距离自己算出来。 */
  var FLY_MIN = 0.10, FLY_MAX = 0.80, FLY_STEP = 0.05;
  function flySpeedNow(){
    /* 上下限与此函数同一套字面量：第一次 build 里它就可能被叫到，
       那时下面的 var 还没赋值。 */
    var v = settingsNow().flySpeed;
    if (typeof v !== 'number' || !isFinite(v)) return 0.30;
    return Math.min(0.80, Math.max(0.10, Math.round(v * 100) / 100));
  }
  function switchSecNow(){
    var v = settingsNow().switchSec;
    if (typeof v !== 'number' || !isFinite(v)) return 5;
    return Math.min(SWITCH_MAX, Math.max(SWITCH_MIN, Math.round(v)));
  }
  /* 自动回盘开关：关掉就一直停在盘上，不再自己切回会话。 */
  function autoReturnNow(){
    return settingsNow().autoReturn !== false;
  }
  /* 未读那颗绿光的倍数：1 就是原样。 */
  function dotSizeNow(){
    /* 上下限直接写字面量：这个函数在第一次 build 里就会被调用，
       而 DOT_MIN/DOT_MAX 的 var 赋值在下面几行之后 —— 用它们会拿到 undefined，
       算出来是 NaN，绿点就成了一个画不出来的点。 */
    var v = settingsNow().dotSize;
    if (typeof v !== 'number' || !isFinite(v)) return 1.3;
    return Math.min(2.0, Math.max(0.6, Math.round(v * 10) / 10));
  }
  /* 草稿：点 +/− 只改这一份，写盘与重画留到「确定」。 */
  /* 地支那一圈：0 = 不转，其余为「转一圈多少秒」。默认九十秒。 */
  function ringSpinNow(){
    var v = settingsNow().ringSpin;
    if (typeof v !== 'number' || !isFinite(v) || v < 0) return 200;
    return Math.round(v);
  }
  var GEN_DRAFT = { switchSec: 5, dotSize: 1.3, flySpeed: 0.3, autoReturn: true };
  var GEN_DIRTY = false;
  function draftGen(){
    /* 草稿里已经动过这几格：回来时别用旧账把它们盖回去 */
    if (PENDING && GEN_DIRTY) return;
    GEN_DRAFT.switchSec = switchSecNow();
    GEN_DRAFT.autoReturn = autoReturnNow();
    GEN_DRAFT.dotSize = dotSizeNow();
    GEN_DRAFT.flySpeed = flySpeedNow();
    GEN_DIRTY = false;
  }
  function commitGen(){
    var s2 = settingsNow();
    s2.switchSec = GEN_DRAFT.switchSec;
    s2.autoReturn = GEN_DRAFT.autoReturn;
    s2.dotSize = GEN_DRAFT.dotSize;
    s2.flySpeed = GEN_DRAFT.flySpeed;
    GEN_DIRTY = false;
    /* 绿点尺寸要重画才看得见；时长与光速是插件/动画每次现读设置，不用它管 */
    afterSettingChange(false);
  }
  function reopenZoneNow(){
    if (ZONE_KIND === 'zhi'){ zoneOpen({ kind: 'zhi', id: (zZhiIdx >= 0 ? String(zZhiIdx) : 'zhi') }, null); return; }
    if (ZONE_KIND === 'trigram'){ zoneOpen({ kind: 'trigram' }, null); return; }
    if (ZONE_KIND === 'cell'){ zoneOpen({ kind: 'cell', id: (zSeat || ''), name: '' }, null); return; }
    if (ZONE_KIND === 'gen'){ zoneOpen({ kind: 'gen' }, null); return; }
  }

  function markGenDirty(){
    GEN_DIRTY = true;
    var ok = sdkPop.querySelector('[data-zdone]');
    if (ok) ok.classList.add('is-dirty');
  }
  function popGeneral(){
    var sec = GEN_DRAFT.switchSec, ds = GEN_DRAFT.dotSize, fs = GEN_DRAFT.flySpeed;
    var out = popHead('易 · 整盘', '改完点确定才生效');
    out += '<div class="pk-row pk-motion"><span class="pk-lb">切换</span>' +
      '<button type="button" class="pk-b" data-zswitch="-' + SWITCH_STEP + '">−</button>' +
      '<input type="number" class="pk-num-in" data-zswitchin="1" min="' + SWITCH_MIN + '" max="' + SWITCH_MAX + '" step="1"' +
      ' value="' + sec + '" aria-label="自动回盘秒数">' +
      '<span class="pk-unit">秒</span>' +
      '<button type="button" class="pk-b" data-zswitch="' + SWITCH_STEP + '">+</button>' +
      '<button type="button" class="pk-b' + (GEN_DRAFT.autoReturn ? ' is-on' : '') + '" data-zautoreturn="1">' +
      (GEN_DRAFT.autoReturn ? '开' : '关') + '</button>' +
      '<span class="pk-hint">停手这么久自动切回会话；关掉就一直停在盘上</span></div>';
    out += '<div class="pk-row pk-motion"><span class="pk-lb">绿点</span>' +
      '<button type="button" class="pk-b" data-zdotsize="-' + DOT_STEP + '">−</button>' +
      '<input type="number" class="pk-num-in" data-zdotin="1" min="' + DOT_MIN + '" max="' + DOT_MAX + '" step="0.1"' +
      ' value="' + ds.toFixed(1) + '" aria-label="绿点倍数">' +
      '<span class="pk-unit">×</span>' +
      '<button type="button" class="pk-b" data-zdotsize="' + DOT_STEP + '">+</button>' +
      '<span class="pk-hint">跑完未读那颗绿光的大小</span></div>';
    /* 光速：选中之后从重卦区飞向八卦位有多快。
       给的是速度不是时长 —— 八位远近不同，定速度才不会近处慢、远处快。 */
    out += '<div class="pk-row pk-motion"><span class="pk-lb">光速</span>' +
      '<button type="button" class="pk-b" data-zfly="-' + FLY_STEP + '">−</button>' +
      '<input type="number" class="pk-num-in" data-zflyin="1" min="' + FLY_MIN + '" max="' + FLY_MAX + '" step="0.01"' +
      ' value="' + fs.toFixed(2) + '" aria-label="飞光速度">' +
      '<button type="button" class="pk-b" data-zfly="' + FLY_STEP + '">+</button>' +
      '<span class="pk-hint">飞向八卦位的速度（px/ms），越大越快</span></div>';
    /* 字体标注：盘上宋体部分用的是什么字体，写在这儿给人看 */
    out += '<div class="pk-hint" style="margin-top:8px;padding-top:7px;border-top:1px solid var(--hair2);line-height:1.5">' +
      esc(FONT_NOTE) + '</div>';
    /* 地支那一圈不在这儿：点盘上那一圈，浮层就开在那一圈上（见 popZhi）。
       整盘这层只管整盘的事 —— 切换、绿点、光速。 */
    return out;
  }

  function popTrigram(){
    var st = settingsNow().state || {};
    var out = popHead('经卦区', '状态四色与呼吸深浅，整盘通用');
    var defs = [['live', '运行', STATE_DEF.live], ['wait', '候旨', STATE_DEF.wait],
                ['unread', '未读', STATE_DEF.unread], ['done', '跑完', STATE_DEF.done]];
    for (var i = 0; i < defs.length; i++){
      var k = defs[i][0], cur = st[k] || defs[i][2];
      var sw = '';
      var pal = STATE_PAL[k] || [cur];
      for (var j = 0; j < pal.length; j++){
        sw += '<button type="button" class="pk-sw' + (String(pal[j]).toLowerCase() === String(cur).toLowerCase() ? ' is-on' : '') +
          '" data-zstate="' + k + '" data-v="' + pal[j] + '" style="--c:' + pal[j] + '"></button>';
      }
      out += '<div class="pk-row pk-colorrow"><span class="pk-lb">' + defs[i][1] + '</span>' +
        '<span class="pk-sws">' + sw + '</span>' +
        '<input type="color" class="pk-cin" data-zstatein="' + k + '" value="' + cur + '">' +
        '<button type="button" class="pk-b" data-zstatedef="' + k + '">默认</button></div>';
    }
    var bd = (typeof settingsNow().breath === 'number') ? settingsNow().breath : 0.45;
    out += '<div class="pk-row pk-motion"><span class="pk-lb">呼吸</span>' +
      '<input type="number" class="pk-num-in" data-zbreathin="1" min="0.1" max="0.9" step="0.01"' +
      ' value="' + bd.toFixed(2) + '" aria-label="候旨呼吸最暗档">' +
      '<span class="pk-hint">越小越暗 · 候旨（等你回复）的呼吸用</span></div>';
    /* 候旨（等你回复）呼吸的时长（一息多少秒），经卦位与六十四卦席共用 */
    out += '<div class="pk-row pk-motion"><span class="pk-lb">候旨呼吸</span>' +
      '<input type="number" class="pk-num-in" data-zwbreathsec="1" min="0.5" max="10" step="0.1"' +
      ' value="' + waitBreathSecNow().toFixed(1) + '" aria-label="候旨呼吸时长秒">' +
      '<span class="pk-unit">秒</span>' +
      '<span class="pk-hint">候旨一息（暗→亮→暗）的时长 · 经卦与重卦一起变</span></div>';
    /* 来处提醒只剩扩散一种，没有可选的；能调的是扩出去多远。
       颜色不在这儿给 —— 用的是这一卦本来的色，给它换色等于给它改状态。 */
    var pw = guaOriginPowerNow();
    out += '<div class="pk-row pk-motion"><span class="pk-lb">扩散</span>' +
      '<input type="number" class="pk-num-in" data-zpowin="1" min="' + ECHO_MIN + '" max="' + ECHO_MAX + '" step="0.01"' +
      ' value="' + pw.toFixed(2) + '" aria-label="扩散倍数">' +
      '<span class="pk-hint">回盘时那三爻扩到几倍 · 一直循环</span></div>';
    /* 踢下八卦位：调试用 —— 手动让某个位子空出来，看下一个会话怎么补位。
       只在设置盘里出现；主盘上不摆，免得平时误点。
       点一下立即生效（不进草稿）——这是「做动作」，不是「改配置」。 */
    var seatedRing = {}, fixedNow = pinMem();
    (DATA.sessions || []).forEach(function(x){ if (x.seat) seatedRing[x.seat] = x; });
    out += '<div class="pk-row pk-motion"><span class="pk-lb">踢位</span>' +
      '<span class="pk-hint pk-kick-hint">点会话即踢下八卦位，立即生效（固定中的会话要先解固）</span></div>';
    for (var ri = 0; ri < UP_RING.length; ri++){
      var gn = UP_RING[ri], sx = seatedRing[gn];
      var fixed = !!(sx && fixedNow[String(sx.id)]);
      out += '<div class="pk-row pk-kick">' +
        '<span class="pk-lb">' + gn + '</span>' +
        '<span class="pk-tk">' + (sx ? esc(String(sx.task || sx.id)) : '空') + '</span>' +
        (sx ? (fixed
          ? '<span class="pk-hint">固定中</span>'
          : '<button type="button" class="pk-b" data-zkick="' + esc(String(sx.id)) + '">踢</button>') : '') +
        '</div>';
    }
    return out;
  }

  /* 星宿这一圈暂时空着：入口都搬到十二支上了。
     点它只剩转速一件事，等以后放别的东西再长。 */
  function popSlot(p){
    var xi = Number(p.id);
    var has = (typeof xi === 'number' && xi >= 0 && xi < XIU_N);
    var xname = (has && XS[xi]) ? (XS[xi].n || '') : (p.name || '');
    var slots = xiuSlots();
    var cur = (has && slots[xi] && slots[xi].id != null) ? slots[xi] : null;
    var out = popHead(has ? ('星宿 · ' + (xname || xi)) : '星宿',
      has ? (cur ? ('现在是「' + ((cur.kind ? cur.kind + ' · ' : '') + (cur.name || cur.id)) + '」')
                 : '这一宿空着 —— 在下拉框里选一个功能')
          : '一宿一个功能入口；挂上才可点');
    if (has){
      /* 一个下拉选择框就够：选哪个功能，它就挂到这一宿；选「留空」就把这一宿撤下。 */
      var tools = DATA.tools || [];
      var opt = '<option value="">留空</option>';
      var seen = false;
      for (var i = 0; i < tools.length; i++){
        var t = tools[i];
        if (!t || typeof t !== 'object' || t.id == null) continue;
        var tid = String(t.id);
        var on = cur != null && String(cur.id) === tid;
        if (on) seen = true;
        opt += '<option value="' + esc(tid) + '"' + (on ? ' selected' : '') + '>' +
          esc((t.kind ? t.kind + ' · ' : '') + (t.name || tid)) + '</option>';
      }
      if (cur != null && !seen){
        opt += '<option value="' + esc(String(cur.id)) + '" selected>' +
          esc(cur.name || String(cur.id)) + '</option>';
      }
      out += '<div class="pk-row"><span class="pk-lb">功能</span>' +
        '<select class="pk-sel" data-xslotsel="' + xi + '">' + opt + '</select></div>';
    }
    out += '<div class="pk-row pk-motion"><span class="pk-lb">回盘呼吸</span>' +
      '<input type="number" class="pk-num-in" data-zxorgin="1" min="0.5" max="10" step="0.1"' +
      ' value="' + xsOriginSecNow().toFixed(1) + '" aria-label="星宿回盘呼吸秒数">' +
      '<span class="pk-unit">秒</span>' +
      '<span class="pk-hint">从星宿功能入口回盘时，那宿星辉呼吸一息的时长</span></div>';
    out += motionRow('r28', '星宿盘');
    return out;
  }

  function popQuad(qid){
    var wss = workspaceNames();
    var curName = '', bestCount = -1;
    for (var ci = 0; ci < wss.length; ci++){
      if (wss[ci].q !== qid) continue;
      var cnm = wss[ci].name;
      if (settingsNow().quad[cnm] === qid){ curName = cnm; break; }
      /* 没显式指过：和正盘一样，取会话最多的那个 */
      var cnt = 0;
      for (var si = 0; si < DATA.sessions.length; si++){ if (String(DATA.sessions[si].ws || '') === cnm) cnt++; }
      if (cnt > bestCount){ bestCount = cnt; curName = cnm; }
    }
    var out = popHead('四象 · ' + (COLOR_NAME[qid] || qid), '这一象放哪个工作区（一个象只放一个），以及它的颜色');
    var opt = '<option value="">空着</option>';
    for (var i = 0; i < wss.length; i++){
      var w = wss[i];
      opt += '<option value="' + esc(w.name) + '"' + (w.name === curName ? ' selected' : '') + '>' +
        esc(w.name) + '</option>';
    }
    out += '<div class="pk-row"><span class="pk-lb">工作区</span>' +
      '<select class="pk-sel" data-zquadsel="' + qid + '">' + opt + '</select></div>';
    if (!wss.length) out += '<div class="pk-empty">还没读到工作区</div>';
    var cur = colorOf(qid), sw = '';
    var pal = PALETTE[qid] || PALETTE.qing || [cur];
    for (var j = 0; j < pal.length; j++){
      sw += '<button type="button" class="pk-sw' + (String(pal[j]).toLowerCase() === String(cur).toLowerCase() ? ' is-on' : '') +
        '" data-zquadcolor="' + qid + '" data-v="' + pal[j] + '" style="--c:' + pal[j] + '"></button>';
    }
    out += '<div class="pk-row pk-colorrow"><span class="pk-lb">颜色</span>' +
      '<span class="pk-sws">' + sw + '</span>' +
      '<input type="color" class="pk-cin" data-zquadin="' + qid + '" value="' + cur + '">' +
      '<button type="button" class="pk-b" data-zquaddef="' + qid + '">默认</button></div>';
    return out;
  }

  function popMotionOnly(key, label){
    return popHead(label, '一圈多少秒；顺逆随你') + spinRows(key, '转速');
  }
  /* 派完那条临时会话删不删：默认删。
     存的是 dispatchDrop，插件派发时读同一个键（keep 取反）。 */
  function dispatchDropNow(){
    var v = settingsNow().dispatchDrop;
    return v !== false;
  }
  /* 太极：盘心这一块。它在盘上是两件事的开关（白派发、黑精炼），
     故这里的设置也只管派发这一摊 —— 派完是删是留，以及它自己的转速。 */
  function popTaiji(){
    var drop = dispatchDropNow();
    var out = popHead('太极 · 派发', '白半边派发 · 黑半边精炼 · 两枚鱼眼开规矩与记录');
    out += '<div class="pk-row pk-motion"><span class="pk-lb">派完</span>' +
      '<button type="button" class="pk-b' + (drop ? ' is-on' : '') + '" data-zdrop="1">' +
        (drop ? '派发后删除' : '派发后保留') + '</button>' +
      '<span class="pk-hint">' + (drop ? '那条临时会话连目录一起删掉' : '留着，方便回头看它调了什么') + '</span></div>';
    out += spinRows('taiji', '转速');
    /* 精炼那圈气：黑半边点下去到回来这段时间，太极外圈一直闪的就是它。
       色留空＝跟主题的琥珀（--warn）走，所以默认那颗「琥珀」亮着，
       人一旦挑了别的色，才把变量写死。 */
    var rc = refineColorNow(), rw = refineWidthNow(), sw = '';
    /* 预置 4 个：第一个就是默认的朱红；其余是琥珀、蓝、绿 */
    var rpal = ['#e43f25', '#C9882F', '#2E5A8A', '#35A87E'];
    var rshow = rc || rpal[0];
    for (var rj = 0; rj < rpal.length; rj++){
      sw += '<button type="button" class="pk-sw' + (String(rpal[rj]).toLowerCase() === rshow.toLowerCase() ? ' is-on' : '') +
        '" data-zrefinec="' + rpal[rj] + '" style="--c:' + rpal[rj] + '"></button>';
    }
    out += '<div class="pk-row pk-colorrow"><span class="pk-lb">精炼色</span>' +
      '<span class="pk-sws">' + sw + '</span>' +
      '<input type="color" class="pk-cin" data-zrefinein="1" value="' + (rc || rpal[0]) + '">' +
      '<button type="button" class="pk-b" data-zrefinedef="1">默认</button></div>';
    out += '<div class="pk-row pk-motion"><span class="pk-lb">粗细</span>' +
      '<button type="button" class="pk-b" data-zrefinew="-' + REFINE_W_STEP + '">−</button>' +
      '<input type="number" class="pk-num-in" data-zrefinewin="1" min="' + REFINE_W_MIN + '" max="' + REFINE_W_MAX + '" step="0.1"' +
      ' value="' + rw.toFixed(1) + '" aria-label="精炼光圈粗细">' +
      '<button type="button" class="pk-b" data-zrefinew="' + REFINE_W_STEP + '">+</button>' +
      '<span class="pk-hint">精炼时外圈那口气的粗细</span></div>';
    return out;
  }
  /* 地支这一支：放哪个工作区（一支一个，和四象区同一套）。
     点在支与支的缝里（或整圈）时 idx 为 -1：只给转速与颜色，不给工作区下拉 ——
     没有具体哪一支，挑工作区也无处可放。 */
  function popZhi(idx){
    var zs = slotsNow();
    var has = (typeof idx === 'number' && idx >= 0 && idx < ZHI_N);
    var cur = (has && zs[idx] && zs[idx].name) ? String(zs[idx].name) : '';
    var quadKey = has ? (ZHI_QUAD[idx] || 'xuan') : '';
    var quadName = quadKey ? (COLOR_NAME[quadKey] || '') : '';
    var out = popHead(has ? ('地支 · ' + ZHI_CH[idx] + (quadName ? ' · ' + quadName : '')) : '地支',
      has ? (cur ? ('现在是「' + cur + '」') : '这一支还空着')
          : '十二支各放一个工作区，颜色跟所属四象走');

    /* 工作区选择：和四象区一样是一个下拉框；选哪个就放到这一支，「空着」就撤下。 */
    if (has){
      var wss = workspaceNames();
      var opt = '<option value="">空着</option>';
      var seen = false;
      for (var wi = 0; wi < wss.length; wi++){
        var w = wss[wi];
        if (!w || !w.name) continue;
        var on = (w.name === cur);
        if (on) seen = true;
        opt += '<option value="' + esc(w.name) + '"' + (on ? ' selected' : '') + '>' +
          esc(w.name) + '</option>';
      }
      if (cur !== '' && !seen){
        opt += '<option value="' + esc(cur) + '" selected>' + esc(cur) + '</option>';
      }
      out += '<div class="pk-row"><span class="pk-lb">工作区</span>' +
        '<select class="pk-sel" data-zzhiwsel="' + idx + '">' + opt + '</select></div>';
      if (!wss.length) out += '<div class="pk-empty">还没读到工作区</div>';
      out += '<div class="pk-hint">属' + quadName + '，颜色跟这一象的四象色走（在四象区改颜色）</div>';
    } else {
      out += '<div class="pk-hint">点盘上某一支，再在下拉里选一个工作区。</div>';
    }

    /* 来处提醒色：从这一支的工作区会话回盘时，那一支的字换成这个颜色（纯静态）。
       与颜色分开：颜色说「这支有工作区」，提醒色说「你刚从那边的会话回来」。 */
    var oc0 = zhiOriginColorNow(), osw = '';
    var opal = ['#7C5CD6', '#4A72DE', '#2F8E8A', '#C0632B'];
    for (var oj = 0; oj < opal.length; oj++){
      osw += '<button type="button" class="pk-sw' + (String(opal[oj]).toLowerCase() === oc0.toLowerCase() ? ' is-on' : '') +
        '" data-zzhiorg="' + opal[oj] + '" style="--c:' + opal[oj] + '"></button>';
    }
    out += '<div class="pk-row pk-colorrow"><span class="pk-lb">提醒色</span>' +
      '<span class="pk-sws">' + osw + '</span>' +
      '<input type="color" class="pk-cin" data-zzhiorgin="1" value="' + oc0 + '">' +
      '<button type="button" class="pk-b" data-zzhiorgdef="1">默认</button></div>' +
      '<div class="pk-hint">自动回盘时，刚从这个工作区的会话回来，这一支的字就换成它</div>';

    out += spinRows('zhi', '转速');
    return out;
  }

  var ZONE_KIND = '';
  function zoneOpen(p, at){
    try { window.__zone = (p && p.kind) || 'null'; } catch (e0) {}
    ZONE_KIND = (p && p.kind) || '';
    if (!p) return;
    beginDraft();
    if (at) POP_AT = at;
    var html = '';
    if (p.kind === 'cell')           html = popCell(p.id);
    else if (p.kind === 'trigram')   html = popTrigram();
    else if (p.kind === 'slot' || p.kind === 'entry') html = popSlot(p);
    else if (p.kind === 'workspace') html = popQuad(p.id);
    else if (p.kind === 'taiji')     html = popTaiji();
    else if (p.kind === 'gen'){ draftGen(); html = popGeneral(); }
    else if (p.kind === 'scale')     html = popMotionOnly('out', '刻度盘');
    else if (p.kind === 'zhi')       html = popZhi(p.id === 'zhi' ? -1 : Number(p.id));
    else return;
    if (p.kind === 'cell') zSeat = p.id;
    if (p.kind === 'slot' || p.kind === 'entry') zSlotIdx = p.id;
    if (p.kind === 'zhi') zZhiIdx = (p.id == null || p.id === 'zhi') ? -1 : Number(p.id);
    html += '<div class="pk-foot"><span class="pk-foot-hint">回车也是确定</span>' +
      '<button type="button" class="pk-ok" data-zdone="1">确定</button></div>';
    sdkPop.innerHTML = html;
    sdkPop.hidden = false;
    placePop(POP_AT || { x: 60, y: 60 });
  }

  /* 改一样东西之后：两块盘都要跟着变 */
  var saveTimer = 0;
  function savedFlash(){
    var el = sdkPop && sdkPop.querySelector('.pk-save');
    if (!el) return;
    el.hidden = false;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function(){ try { el.hidden = true; } catch (e) {} }, 1400);
  }

  function afterSettingChange(preview, pvKey){
    /* 草稿期间：只记脏，盘面一次都不动。点「确定」或回车上才真正落到盘上。 */
    if (PENDING){ PENDING.dirty = true; return; }
    saveSettingsNow();
    try { applyMotion(); } catch (error) {}
    try { applyColors(); } catch (error) {}
    try { if (preview) previewMotion(pvKey); } catch (error) {}
    try { build(); } catch (error) {}
    refreshSdk();
    savedFlash();
  }

  /* 手动把一条会话踢下八卦位（设置盘调试项）。
     与被顶下去同一套处理：记进「被顶」名单（跑完时间不变就不许回来）、
     删掉座位记忆（不许顺着原位闪回），那位子就空出来。
     立即生效、不进草稿 —— 草稿管的是「改配置」，这是「做动作」。 */
  function kickRing(id){
    var sid = String(id), x = null, i;
    if (pinMem()[sid]) return;      /* 固定中的会话踢不动，要先去右键菜单解除固定 */
    for (i = 0; i < DATA.sessions.length; i++){
      if (String(DATA.sessions[i].id) === sid){ x = DATA.sessions[i]; break; }
    }
    if (!x) return;
    var rk = (x.s === 'done' && x.unread) ? 'unread' : x.s;
    var at = (rk === 'live' || rk === 'wait') ? Number.MAX_SAFE_INTEGER : (Number(x.at) || 0);
    var ev = evictedMem();
    ev[sid] = at;
    saveEvicted(ev);
    /* 座位记忆要用副本再存：saveSeatMem 比的是传进来的那份和当前 SEAT_MEM，
       传它自己永远是「没变」，什么都不会写。 */
    var mem = seatMem(), next = {}, k;
    for (k in mem) next[k] = mem[k];
    delete next[sid];
    saveSeatMem(next);
    if (RAW_SESSIONS) DATA.sessions = normalize(RAW_SESSIONS);
    build();
    zoneOpen({ kind: 'trigram' }, null);
  }

  /* 手打秒数：改完（回车或失焦）才落账 —— 边打边存，会把「1」「13」也一路存进去 */
  sdkVeil.addEventListener('change', function(event){
    var t = event.target;
    if (!t || !t.closest) return;
    /* 星宿的下拉选择框：选哪个功能，它就挂到这一宿；选「留空」就撤下 */
    var xsel = t.closest('[data-xslotsel]');
    if (xsel){
      var xxi = Number(xsel.getAttribute('data-xslotsel'));
      var xv = String(xsel.value || '');
      if (xv === ''){
        var xs0 = xiuSlots();
        var old0 = (xs0[xxi] && xs0[xxi].id != null) ? String(xs0[xxi].id) : '';
        if (old0){ var xm0 = entryMap(); xm0[old0] = -2; saveEntryMap(); if (!PENDING) build(); }
      } else {
        placeXiuSlot(xv, xxi);
      }
      refreshSdk();
      zoneOpen({ kind: 'slot', id: String(xxi), name: '' }, null);
      return;
    }
    /* 十二支的工作区：选哪个工作区就放到这一支（一支一个，和四象区同一套） */
    var zsel = t.closest('[data-zzhiwsel]');
    if (zsel){
      var zzi = Number(zsel.getAttribute('data-zzhiwsel'));
      placeZhiWorkspace(String(zsel.value || ''), zzi);
      refreshSdk();
      zoneOpen({ kind: 'zhi', id: String(zzi), name: '' }, null);
      return;
    }
    /* 四象的下拉选择框：选哪个工作区就归到这一象（一个象只放一个） */
    var qsel = t.closest('[data-zquadsel]');
    if (qsel){
      var qid2 = qsel.getAttribute('data-zquadsel');
      placeWorkspace(String(qsel.value || ''), qid2);
      refreshSdk();
      zoneOpen({ kind: 'workspace', id: qid2, name: '' }, null);
      return;
    }
    /* 手填数字：以下的数字项都支持直接键入（回车或失焦落账） */
    var swin = t.closest('[data-zswitchin]');
    if (swin){
      var sv = Math.round(Number(swin.value));
      if (!isFinite(sv)) sv = GEN_DRAFT.switchSec;
      GEN_DRAFT.switchSec = Math.min(SWITCH_MAX, Math.max(SWITCH_MIN, sv));
      swin.value = GEN_DRAFT.switchSec;
      markGenDirty();
      return;
    }
    var din = t.closest('[data-zdotin]');
    if (din){
      var dv2 = Number(din.value);
      if (!isFinite(dv2)) dv2 = GEN_DRAFT.dotSize;
      GEN_DRAFT.dotSize = Math.min(DOT_MAX, Math.max(DOT_MIN, Math.round(dv2 * 10) / 10));
      din.value = GEN_DRAFT.dotSize.toFixed(1);
      markGenDirty();
      return;
    }
    var fin = t.closest('[data-zflyin]');
    if (fin){
      var fv2 = Number(fin.value);
      if (!isFinite(fv2)) fv2 = GEN_DRAFT.flySpeed;
      GEN_DRAFT.flySpeed = Math.min(FLY_MAX, Math.max(FLY_MIN, Math.round(fv2 * 100) / 100));
      fin.value = GEN_DRAFT.flySpeed.toFixed(2);
      markGenDirty();
      return;
    }
    var brin = t.closest('[data-zbreathin]');
    if (brin){
      var bv = Number(brin.value);
      if (!isFinite(bv)) bv = (typeof settingsNow().breath === 'number') ? settingsNow().breath : 0.45;
      settingsNow().breath = Math.min(0.9, Math.max(0.1, Math.round(bv * 100) / 100));
      brin.value = settingsNow().breath.toFixed(2);
      afterSettingChange(false);
      zoneOpen({ kind: 'trigram' }, null);
      return;
    }
    var bsin = t.closest('[data-zwbreathsec]');
    if (bsin){
      var bsv = Number(bsin.value);
      if (!isFinite(bsv)) bsv = waitBreathSecNow();
      settingsNow().waitBreathSec = Math.min(10, Math.max(0.5, Math.round(bsv * 10) / 10));
      bsin.value = settingsNow().waitBreathSec.toFixed(1);
      afterSettingChange(false);
      zoneOpen({ kind: 'trigram' }, null);
      return;
    }
    var pwin = t.closest('[data-zpowin]');
    if (pwin){
      var pv2 = Number(pwin.value);
      if (!isFinite(pv2)) pv2 = guaOriginPowerNow();
      settingsNow().guaOriginPower = Math.min(ECHO_MAX, Math.max(ECHO_MIN, Math.round(pv2 * 100) / 100));
      pwin.value = settingsNow().guaOriginPower.toFixed(2);
      afterSettingChange(false);
      zoneOpen({ kind: 'trigram' }, null);
      return;
    }
    var spin2 = t.closest('[data-spowin]');
    if (spin2){
      var sv2 = Number(spin2.value);
      if (!isFinite(sv2)) sv2 = seatOriginPowerNow();
      settingsNow().seatOriginPower = Math.min(ECHO_MAX, Math.max(ECHO_MIN, Math.round(sv2 * 100) / 100));
      spin2.value = settingsNow().seatOriginPower.toFixed(2);
      afterSettingChange(false);
      zoneOpen({ kind: 'cell', id: zSeat, name: '' }, null);
      return;
    }
    var rwin = t.closest('[data-zrefinewin]');
    if (rwin){
      var rv2 = Number(rwin.value);
      if (!isFinite(rv2)) rv2 = refineWidthNow();
      settingsNow().refineWidth = Math.min(REFINE_W_MAX, Math.max(REFINE_W_MIN, Math.round(rv2 * 10) / 10));
      rwin.value = settingsNow().refineWidth.toFixed(1);
      afterSettingChange(false);
      zoneOpen({ kind: 'taiji' }, null);
      return;
    }
    var xrin = t.closest('[data-zxorgin]');
    if (xrin){
      var xv2 = Number(xrin.value);
      if (!isFinite(xv2)) xv2 = xsOriginSecNow();
      settingsNow().xsOriginSec = Math.min(10, Math.max(0.5, Math.round(xv2 * 10) / 10));
      xrin.value = settingsNow().xsOriginSec.toFixed(1);
      afterSettingChange(false);
      zoneOpen({ kind: 'slot', id: String(zSlotIdx), name: '' }, null);
      return;
    }
    var oin = t.closest('[data-zzhiorgin]');
    if (oin){
      settingsNow().zhiOriginColor = oin.value;
      afterSettingChange(false);
      zoneOpen({ kind: 'zhi', id: String(zZhiIdx) }, null);
      return;
    }
    var inp = t.closest('[data-zsecin]');
    if (!inp) return;
    var k = inp.getAttribute('data-zsecin');
    var v = Math.round(Number(inp.value));
    if (!isFinite(v)) v = spinSecOf(k);
    v = setSpinSec(k, v);
    inp.value = v;
    afterSettingChange(v > 0, k);
  });

  sdkVeil.addEventListener('click', function(event){
    var t = event.target;
    if (!t || !t.closest) return;
    try {
      if (t.closest('[data-sdkclose]') || t === sdkVeil){
        sdkVeil.hidden = true;
        closeZone();
        cancelDraft();
        return;
      }
      if (t.closest('[data-zdone]')){
        /* 全盘统一：改了什么都押着，这一下（或回车）才落盘、才动盘面 */
        commitDraft();
        return;
      }
      if (t.closest('[data-zclose]')){ cancelDraft(); closeZone(); return; }

      /* 来处提醒色：十二支那支换成的颜色 */
      var zog = t.closest('[data-zzhiorg]');
      if (zog){
        settingsNow().zhiOriginColor = zog.getAttribute('data-zzhiorg');
        afterSettingChange(false);
        zoneOpen({ kind: 'zhi', id: String(zZhiIdx) }, null);
        return;
      }
      var zogd = t.closest('[data-zzhiorgdef]');
      if (zogd){
        delete settingsNow().zhiOriginColor;
        afterSettingChange(false);
        zoneOpen({ kind: 'zhi', id: String(zZhiIdx) }, null);
        return;
      }
      /* 经卦区扩散到多大：一步 0.1，与重卦那一行同一步长 */
      var zpow = t.closest('[data-zpow]');
      if (zpow){
        var pv = parseFloat(zpow.getAttribute('data-zpow')) || 0;
        settingsNow().guaOriginPower = Math.round((guaOriginPowerNow() + pv) * 100) / 100;
        afterSettingChange(false);
        zoneOpen({ kind: 'trigram' }, null);
        return;
      }

      /* 踢下八卦位：调试用，点一下立即生效，不进草稿 */
      var zk = t.closest('[data-zkick]');
      if (zk){ kickRing(zk.getAttribute('data-zkick')); return; }

      var qd = t.closest('[data-zquad]');
      if (qd){ placeWorkspace(qd.getAttribute('data-zquad'), qd.getAttribute('data-q')); refreshSdk(); zoneOpen({ kind: 'workspace', id: qd.getAttribute('data-q'), name: '' }, null); return; }
      var qc = t.closest('[data-zquadcolor]');
      if (qc){ var qq = qc.getAttribute('data-zquadcolor'); settingsNow().colors[qq] = qc.getAttribute('data-v'); afterSettingChange(false); zoneOpen({ kind: 'workspace', id: qq, name: '' }, null); return; }
      var qdef = t.closest('[data-zquaddef]');
      if (qdef){ var qd2 = qdef.getAttribute('data-zquaddef'); delete settingsNow().colors[qd2]; afterSettingChange(false); zoneOpen({ kind: 'workspace', id: qd2, name: '' }, null); return; }

      var stc = t.closest('[data-zstate]');
      if (stc){ settingsNow().state[stc.getAttribute('data-zstate')] = stc.getAttribute('data-v'); afterSettingChange(false); zoneOpen({ kind: 'trigram' }, null); return; }
      var sd = t.closest('[data-zstatedef]');
      if (sd){ delete settingsNow().state[sd.getAttribute('data-zstatedef')]; afterSettingChange(false); zoneOpen({ kind: 'trigram' }, null); return; }
    var sw = t.closest('[data-zswitch]');
    if (sw){
      var step = Number(sw.getAttribute('data-zswitch')) || 0;
      GEN_DRAFT.switchSec = Math.min(SWITCH_MAX, Math.max(SWITCH_MIN, GEN_DRAFT.switchSec + step));
      var lbl = sdkPop.querySelector('[data-zswitchin]');
      if (lbl) lbl.value = GEN_DRAFT.switchSec;
      markGenDirty();
      return;
    }
    var ar = t.closest('[data-zautoreturn]');
    if (ar){
      GEN_DRAFT.autoReturn = !GEN_DRAFT.autoReturn;
      ar.textContent = GEN_DRAFT.autoReturn ? '开' : '关';
      if (GEN_DRAFT.autoReturn) ar.classList.add('is-on');
      else ar.classList.remove('is-on');
      markGenDirty();
      return;
    }
    var dz = t.closest('[data-zdotsize]');
    if (dz){
      var dstep = Number(dz.getAttribute('data-zdotsize')) || 0;
      GEN_DRAFT.dotSize = Math.min(DOT_MAX, Math.max(DOT_MIN,
        Math.round((GEN_DRAFT.dotSize + dstep) * 10) / 10));
      var dl = sdkPop.querySelector('[data-zdotin]');
      if (dl) dl.value = GEN_DRAFT.dotSize.toFixed(1);
      markGenDirty();
      return;
    }
    var zf = t.closest('[data-zfly]');
    if (zf){
      var fstep = Number(zf.getAttribute('data-zfly')) || 0;
      GEN_DRAFT.flySpeed = Math.min(FLY_MAX, Math.max(FLY_MIN,
        Math.round((GEN_DRAFT.flySpeed + fstep) * 100) / 100));
      var fl = sdkPop.querySelector('[data-zflyin]');
      if (fl) fl.value = GEN_DRAFT.flySpeed.toFixed(2);
      markGenDirty();
      return;
    }
    /* 重卦区的扩散幅度：与经卦那一行各调各的 */
    var spw = t.closest('[data-spow]');
    if (spw){
      var sstep = parseFloat(spw.getAttribute('data-spow')) || 0;
      settingsNow().seatOriginPower = Math.round((seatOriginPowerNow() + sstep) * 100) / 100;
      afterSettingChange(false);
      reopenZoneNow();
      return;
    }
      /* 精炼那圈气：色板、默认、粗细。都只改草稿，确定才落到盘上。 */
      var zrc = t.closest('[data-zrefinec]');
      if (zrc){
        settingsNow().refineColor = zrc.getAttribute('data-zrefinec');
        afterSettingChange(false);
        zoneOpen({ kind: 'taiji' }, null);
        return;
      }
      var zrd = t.closest('[data-zrefinedef]');
      if (zrd){
        delete settingsNow().refineColor;
        afterSettingChange(false);
        zoneOpen({ kind: 'taiji' }, null);
        return;
      }
      var zrw = t.closest('[data-zrefinew]');
      if (zrw){
        var rstep = parseFloat(zrw.getAttribute('data-zrefinew')) || 0;
        var rnext = Math.round((refineWidthNow() + rstep) * 10) / 10;
        settingsNow().refineWidth = Math.min(REFINE_W_MAX, Math.max(REFINE_W_MIN, rnext));
        afterSettingChange(false);
        zoneOpen({ kind: 'taiji' }, null);
        return;
      }
      /* 派完删不删：一个开关，点了即生效（派发时才读到它） */
      var zdrop = t.closest('[data-zdrop]');
      if (zdrop){
        settingsNow().dispatchDrop = !dispatchDropNow();
        afterSettingChange(false);
        zoneOpen({ kind: 'taiji' }, null);
        return;
      }
      var br = t.closest('[data-zbreath]');
      if (br){
        var cur2 = (typeof settingsNow().breath === 'number') ? settingsNow().breath : 0.45;
        var nv = Math.round((cur2 + Number(br.getAttribute('data-zbreath'))) * 100) / 100;
        settingsNow().breath = Math.min(0.9, Math.max(0.1, nv));
        afterSettingChange(false);
        zoneOpen({ kind: 'trigram' }, null);
        return;
      }

      var md = t.closest('[data-zdir]');
      if (md){
        var dk = md.getAttribute('data-zdir');
        var dv = Number(md.getAttribute('data-v')) === 1 ? 1 : -1;
        if (dk === 'zhi'){ settingsNow().ringDir = dv; }
        else {
          settingsNow().motion[dk] = settingsNow().motion[dk] || {};
          settingsNow().motion[dk].dir = dv;
        }
        afterSettingChange(true, dk);
        zoneOpen(zpopKey(dk), null);
        return;
      }
      var ms = t.closest('[data-zsec]');
      if (ms){
        var mk = ms.getAttribute('data-zsec');
        var sgn = Number(ms.getAttribute('data-d')) || 0;
        var base3 = spinSecOf(mk);
        /* 停着的时候按「慢」，从默认九十秒起步；按「快」不动 —— 停着再快也还是停 */
        var next3 = base3 ? base3 + sgn * 20 : (sgn > 0 ? 90 : 0);
        setSpinSec(mk, next3);
        afterSettingChange(true, mk);
        zoneOpen(zpopKey(mk), null);
        return;
      }
      var mz = t.closest('[data-zsecstop]');
      if (mz){
        var zk = mz.getAttribute('data-zsecstop');
        setSpinSec(zk, 0);
        afterSettingChange(true, zk);
        zoneOpen(zpopKey(zk), null);
        return;
      }
    } catch (error) {
      try { console.error('workbench: settings click', error); } catch (e2) {}
    }
  });

  sdkVeil.addEventListener('input', function(event){
    var t = event.target;
    if (!t || !t.closest) return;
    try {
      var st = t.closest('[data-zstatein]');
      if (st){ settingsNow().state[st.getAttribute('data-zstatein')] = t.value; afterSettingChange(false); return; }
      var qd = t.closest('[data-zquadin]');
      if (qd){ settingsNow().colors[qd.getAttribute('data-zquadin')] = t.value; afterSettingChange(false); return; }
      var rf = t.closest('[data-zrefinein]');
      if (rf){ settingsNow().refineColor = t.value; afterSettingChange(false); return; }
    } catch (error) {}
  });

  /* 浮层里重画之后要回到同一个区的浮层 */
  function zpopKey(mk){
    if (mk === 'zhi') return { kind: 'zhi', id: String(zZhiIdx) };
    if (mk === 'r64') return { kind: 'cell', id: (zSeat || ''), name: '' };
    if (mk === 'r28') return { kind: 'slot', id: String(zSlotIdx), name: '' };
    if (mk === 'taiji') return { kind: 'taiji' };
    return { kind: 'scale' };
  }
  var zSeat = '', zSlotIdx = 0, zZhiIdx = -1, previewTimer = 0;
  function previewMotion(key){
    if (!wbEl || wbEl.classList.contains('is-launch')) return;
    try { diskEl.unpauseAnimations(); } catch (error) {}
    /* 只叫醒刚改过的那一层：改刻度却把星宿、重卦一起叫起来，
       看的人会以为改错了层，也容易把方向看反 —— 转的是别的环，不是这一环。 */
    var pv = (key === 'r28' || key === 'r64' || key === 'taiji' || key === 'zhi') ? key : 'out';
    wbEl.setAttribute('data-pv', pv);
    wbEl.classList.add('is-preview');
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(function(){
      wbEl.classList.remove('is-preview');
      wbEl.removeAttribute('data-pv');
      previewTimer = 0;
      if (!wbEl.classList.contains('is-live')) { try { diskEl.pauseAnimations(); } catch (error) {} }
    }, 3000);
  }
  /* 十二支放工作区：和四象区一个规矩 —— 一支一个，一个工作区只占一支。
     选了别处占着的工作区，它就从那一支搬过来；这一支原来的工作区退成空着。 */
  function placeZhiWorkspace(name, idx){
    var s2 = settingsNow();
    if (!s2.zhiWs || typeof s2.zhiWs !== 'object') s2.zhiWs = {};
    if (!name){
      for (var k in s2.zhiWs){
        if (Object.prototype.hasOwnProperty.call(s2.zhiWs, k) && s2.zhiWs[k] === idx) delete s2.zhiWs[k];
      }
    } else {
      for (var k2 in s2.zhiWs){
        if (Object.prototype.hasOwnProperty.call(s2.zhiWs, k2) && s2.zhiWs[k2] === idx && k2 !== name) delete s2.zhiWs[k2];
      }
      s2.zhiWs[name] = idx;
      /* 一个工作区不能两边都放：进了十二支，就从四象区撤下来 */
      if (!s2.quad || typeof s2.quad !== 'object') s2.quad = {};
      s2.quad[name] = 'none';
    }
    saveSettingsNow();
    if (!PENDING) build();
  }
  function placeWorkspace(name, qid){
    var s2 = settingsNow(), wss = workspaceNames();
    if (!s2.quad) s2.quad = {};
    if (!name){
      /* 空着：这一象当前的工作区退成「不归属任何象」 */
      for (var a = 0; a < wss.length; a++){
        if (wss[a].q === qid) s2.quad[wss[a].name] = 'none';
      }
    } else {
      /* 一象一个工作区：原来在这象的其它工作区退成空着，选中的这个归到这一象 */
      for (var b = 0; b < wss.length; b++){
        if (wss[b].name !== name && wss[b].q === qid) s2.quad[wss[b].name] = 'none';
      }
      s2.quad[name] = qid;
      /* 一个工作区不能两边都放：进了四象区，就从十二支撤下来 */
      if (s2.zhiWs && typeof s2.zhiWs === 'object') delete s2.zhiWs[name];
    }
    saveSettingsNow();
    /* 席位是按象分的，改了象就得重新归一一次，否则就地不动。
       草稿期间这些一律押后：等「确定」时一起做。 */
    if (!PENDING){
      try { if (RAW_SESSIONS) DATA.sessions = normalize(RAW_SESSIONS); } catch (error) {}
      build();
    }
  }
  function toggleSettings(){
    if (sdkVeil.hidden) openSetDisk();
    else { sdkVeil.hidden = true; closeZone(); }
  }

  /* ── 会话搜索：在盘外双击叫出来 ── */
  var findVeil = document.createElement('div');
  findVeil.className = 'find-veil';
  findVeil.hidden = true;
  findVeil.innerHTML = '<div class="find-box" role="dialog" aria-label="搜会话">' +
    '<input class="find-input" type="text" placeholder="搜会话，回车跳过去（Esc 收起）">' +
    '<div class="find-list"></div></div>';
  shadow.appendChild(findVeil);
  var findInput = findVeil.querySelector('.find-input');
  var findList = findVeil.querySelector('.find-list');
  var findHits = [];

  /* 搜会话弹窗里，工作区标题的折叠状态：键是工作区名（空串＝未分组） */
  var FIND_FOLD = {};
  function sessionRows(){
    var out = [], list = SEARCH_ROWS || DATA.sessions || [];
    for (var i = 0; i < list.length; i++){
      var one = list[i];
      if (!one || one.id == null) continue;
      out.push({
        id: String(one.id),
        title: String(one.task || one.title || one.name || one.id),
        ws: String(one.ws || ''),
        wsId: String(one.wsId || ''),
        wsOrder: (typeof one.wsOrder === 'number') ? one.wsOrder : 999,
      });
    }
    return out;
  }
  function renderFind(){
    var q = String(findInput.value || '').trim().toLowerCase();
    var all = sessionRows();
    findHits = [];
    for (var i = 0; i < all.length; i++){
      var it = all[i];
      if (q !== '' && it.title.toLowerCase().indexOf(q) < 0 && it.id.toLowerCase().indexOf(q) < 0) continue;
      findHits.push(it);
    }
    /* 按工作区分组：组序跟侧边栏（wsOrder），组内保持原来的顺序。 */
    var groups = [], byKey = {};
    for (var j = 0; j < findHits.length; j++){
      var h = findHits[j], key = h.wsId || h.ws;
      var g = byKey[key];
      if (!g){ g = { key: key, name: h.ws || '未分组', order: h.wsOrder, items: [] }; byKey[key] = g; groups.push(g); }
      g.items.push(h);
    }
    groups.sort(function(a, b){ return a.order - b.order; });
    var html = '';
    for (var gi = 0; gi < groups.length; gi++){
      var gr = groups[gi];
      var folded = FIND_FOLD[gr.key] === true;
      html += '<div class="find-group-wrap">' +
        '<button type="button" class="find-group" data-findgroup="' + esc(gr.key) + '" aria-expanded="' + (folded ? 'false' : 'true') + '">' +
        '<span class="find-group-mark">' + (folded ? '▸' : '▾') + '</span>' +
        '<span class="find-group-name">' + esc(gr.name) + '</span>' +
        '<span class="find-group-count">' + gr.items.length + '</span>' +
        '</button>';
      if (!folded){
        for (var k = 0; k < gr.items.length; k++){
          html += '<button type="button" class="find-hit' + (gr.items[k] === findHits[0] ? ' is-first' : '') + '" data-find="' + esc(gr.items[k].id) + '">' +
            '<span class="find-title">' + esc(gr.items[k].title) + '</span></button>';
        }
      }
      html += '</div>';
    }
    findList.innerHTML = html || '<div class="find-empty">没有对上的会话</div>';
  }
  function openFind(){
    findVeil.hidden = false;
    findInput.value = '';
    renderFind();
    if (typeof findInput.focus === 'function') findInput.focus();
  }
  function closeFind(){ findVeil.hidden = true; }
  function gotoSession(id){
    closeFind();
    if (!opts.onPick) return;
    opts.onPick({ kind: 'session', id: String(id), name: '', ids: [String(id)] },
      { x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 2) });
  }

  /* 双击落在盘里还是盘外：按几何算，不看 target。
     盘内（含盘缘刻度与那道刻度带）一律不响应 —— 那儿每一寸都贴着可点之物，
     双击容易被读成「连点两下别的东西」。要留的是盘外那一圈留白。
     盘心换算到屏幕坐标、半径跟着缩放走，窄窗与放大时都不失真。 */
  function inDisk(event){
    try {
      if (!diskEl || typeof diskEl.getScreenCTM !== 'function') return false;
      /* 盘的边界就认那圈「刻度带」自己的圆（.scale-hit，r = 盘缘 + 16）：
         半径与圆心都从它身上读，外加半个带宽 —— 盘缘刻度与整条带子都算盘内。
         不写死常量：R_RING 是画盘那一层里的局部变量，这里够不着（踩过）。 */
      var edge = diskEl.querySelector('.scale-hit');
      if (!edge || !edge.r || !edge.r.baseVal) return false;
      var ctm = diskEl.getScreenCTM();
      if (!ctm) return false;
      var pt = diskEl.createSVGPoint();
      pt.x = edge.cx.baseVal.value;
      pt.y = edge.cy.baseVal.value;
      var c = pt.matrixTransform(ctm);
      var k = Math.hypot(ctm.a, ctm.b) || 1;        /* 用户单位 → 屏幕像素 */
      var band = parseFloat(edge.getAttribute('stroke-width')) || 0;
      var outer = (edge.r.baseVal.value + band / 2) * k;
      return Math.hypot(event.clientX - c.x, event.clientY - c.y) <= outer;
    } catch (error) { return false; }
  }

  /* ══════════ 十二生肖 · 功能入口 ══════════
     地支那圈里，没挂功能的那几支附近双击，盘心摊开一张卡，把已挂的入口收在一处。
     只认空位、且避开那圈热区（r20）：
       双击必先到一次单击；挂了功能的支单击就开功能，第二下才轮到双击，
       半路跳走再接回来不划算。热区将来每一位都要用，留给单击。
       等十二支挂满，这里自然不再响应 —— 本来也只是个过渡的门。 */
  var zjVeil = null, zjList = null;

  function zjCardBuild(){
    if (zjVeil) return;
    var st = document.createElement('style');
    st.textContent = [
      /* 盘面文字一律不可选：双击在浏览器里先是一次「选词」，
         地支那个「子」被框成蓝底白字就是它干的。 */
      '#disk,#disk *{-webkit-user-select:none;user-select:none;}',
      '.zj-veil{position:fixed;inset:0;z-index:70;display:flex;align-items:center;justify-content:center;',
      'user-select:none;-webkit-user-select:none;',
      'background:color-mix(in oklab, var(--bg) 60%, transparent);}',
      '.zj-veil[hidden]{display:none;}',
      '.zj-card{width:326px;max-height:72vh;overflow:auto;background:var(--bg);border:1px solid var(--hair);',
      'border-radius:16px;box-shadow:0 20px 52px rgba(22,23,26,.16),0 2px 8px rgba(22,23,26,.06);',
      'padding:13px 13px 9px;}',
      '.zj-head{display:flex;align-items:center;justify-content:space-between;padding:0 2px 9px;}',
      '.zj-t{font:600 13.5px/1 var(--sans);color:var(--ink);letter-spacing:.04em;}',
      '.zj-x{width:24px;height:24px;border:0;border-radius:8px;background:transparent;color:var(--ink2);',
      'font:16px/1 var(--sans);cursor:pointer;}',
      '.zj-x:hover{background:var(--hair2);color:var(--ink);}',
      '.zj-row{display:flex;align-items:center;gap:10px;padding:8px 9px;border-radius:10px;cursor:pointer;}',
      '.zj-row:hover{background:color-mix(in oklab, var(--zhi-ent) 9%, transparent);}',
      '.zj-g{flex:0 0 26px;height:26px;border-radius:8px;display:grid;place-items:center;',
      'font:600 14px var(--serif);color:var(--zhi-ent);',
      'background:color-mix(in oklab, var(--zhi-ent) 10%, transparent);}',
      '.zj-n{flex:1;min-width:0;font:500 13px var(--sans);color:var(--ink);',
      'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.zj-k{flex:0 0 auto;font:400 11px var(--sans);color:var(--ink2);}',
      '.zj-empty{padding:14px 4px 16px;font:400 12.5px var(--sans);color:var(--ink2);text-align:center;}',
      '.zj-foot{padding:9px 2px 1px;border-top:1px solid var(--hair2);margin-top:7px;',
      'font:400 11px/1.5 var(--sans);color:var(--ink2);}'
    ].join('');
    shadow.appendChild(st);
    zjVeil = document.createElement('div');
    zjVeil.className = 'zj-veil';
    zjVeil.hidden = true;
    zjVeil.innerHTML = '<div class="zj-card" role="dialog" aria-label="功能入口">' +
      '<div class="zj-head"><span class="zj-t">功能入口</span>' +
      '<button class="zj-x" type="button" aria-label="关闭">×</button></div>' +
      '<div class="zj-list"></div>' +
      '<div class="zj-foot">双击盘内空白，随时叫出此卡。</div></div>';
    shadow.appendChild(zjVeil);
    zjList = zjVeil.querySelector('.zj-list');
    zjVeil.querySelector('.zj-x').addEventListener('click', function(){ zjClose(); });
    zjVeil.addEventListener('click', function(event){
      if (event.target === zjVeil) zjClose();
    });
    zjList.addEventListener('click', function(event){
      var row = (event.target && event.target.closest) ? event.target.closest('[data-zj]') : null;
      if (!row) return;
      event.stopPropagation();
      var id = row.getAttribute('data-zj') || '';
      var name = row.getAttribute('data-zjn') || '';
      zjClose();
      if (typeof opts.onPick !== 'function') return;
      try {
        opts.onPick({ kind: 'entry', id: id, name: name, ids: [id] },
          { x: event.clientX, y: event.clientY });
      } catch (error) { console.error('workbench: zhi entry failed', error); }
    });
  }

  function zjClose(){ if (zjVeil) zjVeil.hidden = true; }
  function zjIsOpen(){ return Boolean(zjVeil && !zjVeil.hidden); }

  /* 功能入口卡：十二生肖（以后可能再放入口）与二十八宿合并成一张，
     双击盘内任意空白叫出来。 */
  function zjOpen(){
    zjCardBuild();
    var rows = [], i;
    var z = LAST_ZHI || [];
    for (i = 0; i < 12; i++){
      var it = z[i];
      if (!it || it.id == null) continue;
      rows.push({ mark: ZHI_CH[i] || '', id: String(it.id), name: it.name || '', kind: it.kind || '' });
    }
    var xl = LAST_XIU || [];
    for (i = 0; i < XIU_N; i++){
      var xi = xl[i];
      if (!xi || xi.id == null) continue;
      rows.push({ mark: (XS[i] && XS[i].n) || '', id: String(xi.id), name: xi.name || '', kind: xi.kind || '' });
    }
    var html = '';
    if (!rows.length){
      html = '<div class="zj-empty">还没有挂上功能的入口。</div>';
    } else {
      for (i = 0; i < rows.length; i++){
        var r = rows[i];
        var nm = r.name || r.id;
        html += '<div class="zj-row" data-zj="' + esc(r.id) + '" data-zjn="' + esc(nm) + '">' +
          '<span class="zj-g">' + esc(r.mark) + '</span>' +
          '<span class="zj-n">' + esc(nm) + '</span>' +
          (r.kind ? '<span class="zj-k">' + esc(r.kind) + '</span>' : '') + '</div>';
      }
    }
    zjList.innerHTML = html;
    var title = zjVeil.querySelector('.zj-t');
    var foot = zjVeil.querySelector('.zj-foot');
    var card = zjVeil.querySelector('.zj-card');
    if (title) title.textContent = '功能入口';
    if (foot) foot.textContent = '双击盘内空白，随时叫出此卡。';
    if (card) card.setAttribute('aria-label', '功能入口');
    zjVeil.hidden = false;
    /* 双击前那两下单击可能已经把地支那一层的浮层叫出来了，收掉 */
    try { closeZone(); } catch (error) {}
    try { sdkVeil.hidden = true; } catch (error) {}
  }

  /* 卡片连同「盘面文字不可选」那条样式，挂载时就备好 ——
     等第一次双击才建，那一下的字早被选上了。 */
  zjCardBuild();

  wbEl.addEventListener('dblclick', function(event){
    /* 设置盘只管设置：在这儿双击别叫出「搜会话」 */
    if (opts.settingsMode) return;
    /* 卡开着：卡上的双击不外传，卡外再双击就收 */
    if (zjIsOpen()){
      if (zjVeil.contains(event.target)) return;
      zjClose();
      return;
    }
    if (!findVeil.hidden) return;
    /* 落在可点之物上（挂了入口的宿、会话席、经卦、太极…）不抢，走它自己的；
       盘内空白 → 功能入口卡；盘外留白 → 搜会话。 */
    if (hitOf(event.target)) return;
    if (inDisk(event)){ zjOpen(); return; }
    openFind();
  });
  findInput.addEventListener('input', renderFind);
  findInput.addEventListener('keydown', function(event){
    if (event.key === 'Enter'){ event.preventDefault(); if (findHits[0]) gotoSession(findHits[0].id); }
    else if (event.key === 'Escape'){ event.preventDefault(); closeFind(); }
  });
  findVeil.addEventListener('click', function(event){
    var t = event.target;
    if (!t) return;
    if (t === findVeil){ closeFind(); return; }
    /* 点工作区标题：折起来 / 摊开，重画列表 */
    var grp = (t.closest ? t.closest('[data-findgroup]') : null);
    if (grp){
      var fkey = grp.getAttribute('data-findgroup') || '';
      FIND_FOLD[fkey] = !(FIND_FOLD[fkey] === true);
      renderFind();
      try { findInput.focus(); } catch (error) {}
      return;
    }
    /* 点在字上时 target 是里面那层 <span>，得往上找那条按钮 */
    var hit = (t.closest ? t.closest('[data-find]') : null);
    if (hit && hit.getAttribute('data-find')) gotoSession(hit.getAttribute('data-find'));
  });

  var sealEl = shadow.querySelector('.seal');
  if (sealEl){
    sealEl.addEventListener('click', function(event){
      event.stopPropagation();
      /* 在设置盘里，易字就是「整盘」这一层。
         注意：设置盘是盘里再挂的一块盘，有它自己的浮层与遮蔽层 ——
         在这儿直接调本实例的 zoneOpen，浮层会写进它自己那个藏着的 sdk-veil，
         看着就是「点了没反应」。所以和别的区一样，把这一下交给外层。 */
      if (opts.settingsMode){
        if (opts.onPick){
          opts.onPick({ kind: 'gen', id: 'gen', name: '易', ids: [] },
            { x: event.clientX, y: event.clientY });
        }
        return;
      }
      toggleSettings();
    });
    sealEl.addEventListener('keydown', function(event){
      if (event.key === 'Enter' || event.key === ' '){ event.preventDefault(); toggleSettings(); }
    });
  }

  /* 右旁注（制器 · 二十八宿）兼作 DSH 设置的入口 ——
     点它开 DSH 自己的设置，不是这块盘的设置：盘设置是右下那枚「易」印，两件事别混。
     设置盘里不挂：那块盘通身静止、只认「可点」，旁注在它身上是装饰。 */
  var glossLink = shadow.querySelector('.gloss.r');
  if (glossLink && !opts.settingsMode){
    glossLink.classList.add('is-link');
    glossLink.setAttribute('role', 'button');
    glossLink.setAttribute('tabindex', '0');
    glossLink.setAttribute('title', 'DSH 设置');
    glossLink.setAttribute('aria-label', 'DSH 设置');
    var openHostSettings = function(event){
      if (event) event.stopPropagation();
      if (typeof opts.onOpenSettings === 'function'){
        try { opts.onOpenSettings(); } catch (error) { console.error('workbench: open settings failed', error); }
      }
    };
    glossLink.addEventListener('click', openHostSettings);
    glossLink.addEventListener('keydown', function(event){
      if (event.key === 'Enter' || event.key === ' '){ event.preventDefault(); openHostSettings(); }
    });
  }
  function onDocKey(event){
    /* 设置盘开着时，回车就是「确定」—— 与右上那颗按钮同一件事 */
    if (event.key === 'Enter' && !sdkVeil.hidden && !sdkPop.hidden){
      if (event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      try { commitDraft(); } catch (error) {}
      /* 回车确认后浮层必须收干净：浮层里被聚焦的输入框随 innerHTML 一起被移除时，
         个别浏览器会补发 change，让浮层又从头画一遍或亮成空壳。这里等这串补发跑完，
         草稿已经落了盘，再补一刀把浮层收掉。 */
      setTimeout(function(){
        try { dropDraft(); } catch (error) {}
        closeZone();
      }, 0);
      return;
    }
    if (event.key !== 'Escape') return;
    if (zjIsOpen()){ zjClose(); return; }
    if (!findVeil.hidden){ closeFind(); return; }
    if (!sdkVeil.hidden){
      sdkVeil.hidden = true;
      closeZone();
      cancelDraft();
    }
  }
  document.addEventListener('keydown', onDocKey);

  /* 右键会话菜单里改了「固定 / 解除固定」：重算席位、重画盘 */
  function onPinsChanged(){
    try { if (RAW_SESSIONS) DATA.sessions = normalize(RAW_SESSIONS); } catch (error) {}
    try { build(); } catch (error) {}
    try { if (ZONE_KIND === 'trigram' && !sdkPop.hidden) zoneOpen({ kind: 'trigram' }, null); } catch (error) {}
  }
  try { window.addEventListener('dsh-wb-pins', onPinsChanged); } catch (error) {}


  var api = {
    update: function(payload){
      /* 卸载之后不再画：client 那边 rAF 排队的那一帧，可能赶在 destroy 之后才到 */
      if (destroyed) return DATA.sessions;
      payload = payload || {};
      /* 宿主那边一秒可能推好几次，内容常常一字不差。
         整张 SVG 重建不算便宜，没变就别画 —— 这也是「界面卡住」的一个来源。 */
      var sig = '';
      try {
        sig = JSON.stringify([
          (payload.sessions || []).map(function(one){
            var o = one || {};
            return [o.id, o.status || o.s || '', o.unread ? 1 : 0, o.task || '', o.meta || '', o.pin ? 1 : 0, o.up, o.low, o.bg ? 1 : 0];
          }),
          payload.tools || null,
          payload.labels || null,
          payload.workspaces || null,
        ]);
      } catch (error) { sig = 'x' + Date.now() + Math.random(); }
      if (sig === LAST_UPDATE_SIG && !FLY_DIRTY) return DATA.sessions;
      LAST_UPDATE_SIG = sig;
      /* 第一份真数据到了：这张盘可以露了（冷启动时它一直是藏着的） */
      if (payload.sessions && payload.sessions.length) { try { clearFirstWait(); } catch (error) {} }
      /* ── 数据到了，先认人 ──
         这一轮派发里：
           · 原来在重卦区、现在上了八卦位（或这次新建的）—— 「赴位」，光要飞过去；
           · 原来就在八卦位上、状态从不在跑变在跑 —— 「在位」，只在原位叠一层光。
         两样都认数据、不等结果。上一版的状态与卦位要在覆盖之前取。 */
      var woke = null, born = false, flying = [];
      var prevMap = null;
      if (DISPATCH_WINDOW && payload.sessions){
        prevMap = {};
        for (var pi = 0; pi < DATA.sessions.length; pi++){
          var p0 = DATA.sessions[pi];
          if (p0 && p0.id != null) prevMap[String(p0.id)] = { s: p0.s, seat: p0.seat || '' };
        }
      }
      if (payload.sessions){ RAW_SESSIONS = payload.sessions; DATA.sessions = normalize(payload.sessions); }
      if (payload.searchRows) SEARCH_ROWS = payload.searchRows;
      if (payload.tools)    { DATA.tools = payload.tools; }
      if (payload.labels)   DATA.labels = payload.labels;
      if (payload.workspaces) DATA.workspaces = payload.workspaces;
      if (prevMap){
        for (var di = 0; di < DATA.sessions.length; di++){
          var dd = DATA.sessions[di];
          if (!dd || dd.id == null) continue;
          var did = String(dd.id);
          if (did === '') continue;
          var pv = prevMap[did] || null;
          var nowLive = (dd.s === 'live' && !dd.unread);
          if (!pv && nowLive) born = true;                       /* 这一轮新冒出来的 */
          if (pv && pv.s !== 'live' && nowLive && SEATED_BEFORE[did] === 1){
            if (!woke) woke = [];
            woke.push(did);
          }
          /* 赴位：现在在八卦位上，而起手那一刻它不在（也没有旧席）。
             没有卦位（八位满了挤不上）就没什么可飞 —— 照数据画，不演。 */
          if (nowLive && dd.seat && SEATED_BEFORE[did] !== 1){
            var seat0 = pv ? (pv.seat || '') : '';
            if (seat0) continue;                                  /* 原来就坐着，不该走到这儿 */
            ACTING[did] = { s0: pv ? (pv.s || 'void') : 'void', seat0: '' };
            flying.push(did);
          }
        }
      }
      build();
      /* 有着落了：扫描不必再等派发结果，按它此刻演到第几段收（在闪就切、在推就等推完） */
      if (woke || born || flying.length) { try { requestScanSettle(); } catch (error) {} }
      /* 画完了再起手：赴位要量新盘的坐标，在位要取到那一格此刻的运行蓝 */
      if (flying.length) { try { flyTo(flying); } catch (error) {} }
      if (woke) { try { wakeSeated(woke); } catch (error) {} }
      return DATA.sessions.slice();
    },
    /* 只改状态，不动席位：事件流里频繁调用时用它 */
    setStatus: function(id, status){
      DATA.sessions.forEach(function(x){
        if (String(x.id) === String(id)) x.s = normSt(status);
      });
      build();
      return DATA.sessions.slice();
    },
    pause: function(){ userPaused = true; wbEl.classList.remove('is-live'); diskEl.pauseAnimations(); },
    resume: function(){ userPaused = false; wbEl.classList.add('is-live'); diskEl.unpauseAnimations(); },
    setPaused: function(off){
      wbEl.classList.toggle('is-live', !off);
      if (off) diskEl.pauseAnimations(); else diskEl.unpauseAnimations();
    },
    snapshot: function(){ return DATA.sessions.slice(); }
  };

  /* 派活回执：中心荡开一圈 */
  api.ripple = function(ms){
    DATA.ripple = true;
    build();
    setTimeout(function(){ DATA.ripple = false; build(); }, ms || 1200);
  };

  /* 上弦：重卦盘、经卦盘、二十八宿、太极，各转各的方向和圈数，
     快起、缓停，像一副机关咬合着转起来。
     起手先把原有的自转定住，收尾再放开 —— 这样结束时不跳。 */
  /* 依次咬合：外圈先动，一层带一层，中心最后被带起来。
     delay 就是「上一副齿推到它」的那点时间。 */
  var LAUNCH_LAYERS = [
    { sel: '.ring-out', dir: 1,  turns: 5, ms: 5200, delay: 0 },     /* 刻度环：顺时针，转得最多 */
    { sel: '.ring64',  dir: -1, turns: 3, ms: 5000, delay: 70 },    /* 重卦盘：逆时针 */
    { sel: '.ring28',  dir: 1,  turns: 4, ms: 5600, delay: 140 },   /* 二十八宿：顺时针，慢一拍收 */
    { sel: '.axle',    dir: -1, turns: 2, ms: 5400, delay: 210 },   /* 经卦与它的轴：整根一起转 */
    { sel: '.taiji',   dir: 1,  turns: 4, ms: 4800, delay: 110 }  /* 太极：中心 */
  ];
  var launchAnims = [];
  var launchToken = 0;
  /* 上弦就是上弦：点太极只让机构转起来，不带闪推（那是派发的起手）。 */
  var LAUNCH_START = 0;

  /* 一条连续的速度曲线：起手短促加速，随后一路减速，最后一长段几乎不动。
     用指数衰减乘一个平滑起动，摊成 22 个关键帧；段间是直线，但间距越来越密，
     合起来就是一脚没有拐点的刹车 —— 停下来的那一下，人是感觉不到的。

     关键帧给的是「叠加量」，不是绝对角度：从 -total 走到 0，配合 composite:'add'。
     -total 是整数圈，视觉上与底层当前位置重合，所以起手不跳；
     收尾是 0，叠加量为零，撤销它等于什么都没发生 —— 盘当时转到哪儿就是哪儿。
     原来给绝对角度（a0 + total），收尾只能回到「点太极那一刻」的位置，
     盘要是正在转，5 秒里已经走出去十几度，一交接就看得见往回跳。 */
  function launchFrames(total){
    var frames = [], k = 6.4, ramp = 0.13, steps = 22;
    var norm = 1 - Math.exp(-k);
    for (var i = 0; i <= steps; i++) {
      var t = i / steps;
      var p = (1 - Math.exp(-k * t)) / norm;
      if (t < ramp) { var u = t / ramp; p *= u * u * (3 - 2 * u); }
      frames.push({ transform: 'rotate(' + (total * (p - 1)) + 'deg)', easing: 'linear' });
    }
    return frames;
  }

  function stopLaunch(){
    for (var i = 0; i < launchAnims.length; i++) {
      try { launchAnims[i].cancel(); } catch (error) {}
    }
    launchAnims = [];
    wbEl.classList.remove('is-launch');
  }

  /* 上一次还没跑完就又点了：把剩下的路压缩到 ms 内走完，让它自己落到 0。
     直接 cancel 会把叠加量瞬间抽掉，最多差五圈，看着就是闪一下。 */
  function windDownLaunch(ms){
    for (var i = 0; i < launchAnims.length; i++) {
      try {
        var a = launchAnims[i];
        var end = a.effect.getComputedTiming().endTime;
        var now = typeof a.currentTime === 'number' ? a.currentTime : 0;
        var rem = end - now;
        if (rem > 0) a.playbackRate = Math.max(1, rem / ms);
      } catch (error) {}
    }
    launchAnims = [];
  }

  /*（点太极那一下）*/
  /* 标出「刚从哪儿切回来」。重建盘面也不丢：ORIGIN 是模块级的，build 会重新挂上。 */
  api.markOrigin = function(v){
    ORIGIN = (v && (v.kind === "session" || v.kind === "panel") && v.id != null)
      ? { kind: v.kind, id: String(v.id) }
      : null;
    try { build(); } catch (error) {}
  };
  api.clearOrigin = function(){
    if (ORIGIN === null) return;
    ORIGIN = null;
    try { build(); } catch (error) {}
  };
  /* 走人之前先淡：不重建盘面（重建会打断点击），只让标着的那几处淡下去，
     淡完再把标记摘掉 —— 下一次自动切回再按新的来处标。 */
  api.fadeOrigin = function(ms){
    if (ORIGIN === null) return;
    var wait = (typeof ms === "number" && ms > 0) ? ms : 600;
    var marked = shadow.querySelectorAll(".is-origin");
    for (var i = 0; i < marked.length; i++){
      try {
        marked[i].animate([{ opacity: 1 }, { opacity: 0 }],
          { duration: wait, easing: "ease-out", fill: "forwards" });
      } catch (error) {}
    }
    ORIGIN = null;
    setTimeout(function(){
      var left = shadow.querySelectorAll(".is-origin");
      for (var j = 0; j < left.length; j++){
        left[j].classList.remove("is-origin");
        try { left[j].style.opacity = ""; } catch (error) {}
      }
    }, wait + 40);
  };

  api.launch = function(){
    try {
      if (typeof Element === 'undefined' || !Element.prototype.animate) return;
      /* 上一次还在跑就让它自己收尾（260ms），不硬掐 */
      if (launchAnims.length) windDownLaunch(260); else stopLaunch();
      var token = ++launchToken;
      var idleBefore = !wbEl.classList.contains('is-live');
      wbEl.classList.add('is-launch');
      try { diskEl.pauseAnimations(); } catch (error) {}
      var longest = LAUNCH_START;
      LAUNCH_LAYERS.forEach(function(layer){
        var nodes = diskEl.querySelectorAll(layer.sel);
        if (LAUNCH_START + layer.ms + (layer.delay || 0) > longest) longest = LAUNCH_START + layer.ms + (layer.delay || 0);
        for (var k = 0; k < nodes.length; k++) {
          var el = nodes[k];
          var total = layer.dir * layer.turns * 360;
          try {
            launchAnims.push(el.animate(launchFrames(total), {
              duration: layer.ms,
              delay: LAUNCH_START + (layer.delay || 0),
              fill: 'none',
              easing: 'linear',
              /* 关键：加在底层自转之上，而不是覆盖它 */
              composite: 'add',
            }));
          } catch (error) {}
        }
      });
      setTimeout(function(){
        if (token !== launchToken) return;   /* 又点了一次，这一次作废 */
        stopLaunch();
        if (!idleBefore) { try { diskEl.unpauseAnimations(); } catch (error) {} }
        if (pendingBuild) { pendingBuild = false; try { build(); } catch (error) {} }
        /* 上弦收手了才轮到过程动画：它已经代转过四圈，从这一刻起接着转 */
        if (WORK_WANT){ WORK = null; try { workSpin(); } catch (error) {} }
      }, longest + 120);
    } catch (error) {
      console.error('workbench: launch failed', error);
      stopLaunch();
    }
  };

  /* 派发扫描：从太极外圈一路推到盘缘，蓝色，一直转到派完为止 */
  api.scanStart = function(){
    /* 两件事共用一层：精炼还亮着就先收掉，别让两道气同时在太极外圈上抢 */
    if (REFINE_LOCK) { try { api.refineStop(); } catch (error) {} }
    SCAN_LOCK = 1;
    SCAN_AT = Date.now();
    SCAN_SETTLING = 0;
    SCAN_ROUND_AT = 0;
    try { scanLayer(); } catch (error) { console.error('workbench: scan layer failed', error); }
    fitScanLayer();
    wbEl.classList.add('is-scan');
    /* 闪、闪、推，一轮一轮，直到派完 */
    try { runScanCycle(); } catch (error) { console.error('workbench: scan cycle failed', error); }
    if (scanTimer) clearInterval(scanTimer);
    scanTimer = setInterval(function(){
      try { runScanCycle(); } catch (error) { console.error('workbench: scan cycle failed', error); }
    }, SCAN_CYCLE);
  };
  api.scanStop = function(){
    SCAN_LOCK = 0;
    SCAN_SETTLING = 0;
    SCAN_ROUND_AT = 0;
    /* 收手前再问一次：响应里的目标可能刚好落在两次轮询之间，
       不问就是「明明派成了，盘上没演」。 */
    try {
      fetch('/dispatcher/state', { cache: 'no-store' })
        .then(function(res){ return res.ok ? res.json() : null; })
        .then(function(body){
          var tg = (body && Array.isArray(body.targets)) ? body.targets : [];
          if (tg.length) { try { api.spot(tg); } catch (error) {} }
        })
        .catch(function(){});
    } catch (error) {}
    wbEl.classList.remove('is-scan');
    if (scanTimer) { clearInterval(scanTimer); scanTimer = 0; }
    stopScanAnims();
  };

  /* 精炼：只闪太极外圈，琥珀色，不往外推。
     派发是「东西出去了」，所以有一道环推到盘缘；精炼是「原地把话熬小」，
     不该有东西离开盘心 —— 于是只剩那一圈气，慢慢亮、慢慢暗，直到精炼回来。 */
  var refineTimer = 0;
  var refineAnims = [];
  var REFINE_CYCLE = 1400;

  function stopRefineAnims(){
    for (var i = 0; i < refineAnims.length; i++){
      try { refineAnims[i].cancel(); } catch (error) {}
    }
    refineAnims = [];
  }
  function runRefineCycle(){
    if (!scanEl) return;
    var rim = scanEl.querySelector('.scan-rim');
    var glow = scanEl.querySelector('.scan-rim-glow');
    stopRefineAnims();
    try {
      if (rim){
        refineAnims.push(rim.animate([
          { opacity: .16 }, { opacity: .96 }, { opacity: .16 },
        ], { duration: REFINE_CYCLE, iterations: 1, easing: 'ease-in-out', fill: 'none' }));
      }
      if (glow){
        refineAnims.push(glow.animate([
          { opacity: 0 }, { opacity: .46 }, { opacity: 0 },
        ], { duration: REFINE_CYCLE, iterations: 1, easing: 'ease-in-out', fill: 'none' }));
      }
    } catch (error) {}
  }
  api.refineStart = function(){
    if (SCAN_LOCK) { try { api.scanStop(); } catch (error) {} }
    REFINE_LOCK = 1;
    try { scanLayer(); } catch (error) { console.error('workbench: scan layer failed', error); }
    fitScanLayer();
    wbEl.classList.add('is-refine');
    try { runRefineCycle(); } catch (error) { console.error('workbench: refine cycle failed', error); }
    if (refineTimer) clearInterval(refineTimer);
    refineTimer = setInterval(function(){
      try { runRefineCycle(); } catch (error) { console.error('workbench: refine cycle failed', error); }
    }, REFINE_CYCLE + 120);
  };
  api.refineStop = function(){
    REFINE_LOCK = 0;
    wbEl.classList.remove('is-refine');
    if (refineTimer) { clearInterval(refineTimer); refineTimer = 0; }
    stopRefineAnims();
  };

  /* ───────────── 派发 / 精炼的过程：只让太极转 ─────────────
     盘静着的时候，整个 SVG 的钟是按停的（秒针、流光一起停），
     所以「只让太极转」不能靠整体解冻 —— 那会把秒针也放出来。
     另叠一层 WAAPI 旋转，速率与方向跟 SMIL 那条一模一样；
     撤这一层时把转过的角度记回 SMIL 的钟，太极停在原处，不跳。
     盘已经在自己转（有会话在跑）时什么都不叠：太极本就按这个速率在走，
     再叠一层就是双速 —— 那条规矩叫「不改变盘已有的转动状态」。 */
  var WORK_WANT = false;
  var WORK = null;

  function taijiOf(){
    return (diskEl && diskEl.querySelector) ? diskEl.querySelector('.taiji') : null;
  }
  function workSpin(){
    if (!WORK_WANT || !diskEl || opts.settingsMode) return;
    if (wbEl.classList.contains('is-turn')) return;
    var tj = motionOf('taiji');
    if (!(tj.dur > 0)) return;
    var el = taijiOf();
    if (!el || typeof Element === 'undefined' || !Element.prototype.animate) return;
    if (!WORK){
      WORK = { at: Date.now(), t0: 0 };
      try { WORK.t0 = diskEl.getCurrentTime ? (diskEl.getCurrentTime() || 0) : 0; } catch (error) {}
    }
    if (WORK.anim){ try { WORK.anim.cancel(); } catch (error) {} WORK.anim = null; }
    try {
      WORK.anim = el.animate(
        [{ transform: 'rotate(0deg)' },
         { transform: 'rotate(' + (tj.dir * 360) + 'deg)' }],
        { duration: Math.max(600, tj.dur * 1000), iterations: Infinity, easing: 'linear',
          /* 负延迟：重建之后接着上次的相位走，不从零重来 */
          delay: -Math.max(0, Date.now() - WORK.at), composite: 'add' }
      );
    } catch (error) { WORK.anim = null; }
  }
  function workRelease(){
    if (!WORK) return;
    var w = WORK;
    WORK = null;
    /* 压根没叠过（上弦还在跑、或盘本来就在自己转）：什么都不动 ——
       尤其不能去拨 SMIL 的钟，那会把太极凭空推走一段。 */
    if (!w.anim) return;
    var dt = (Date.now() - w.at) / 1000;
    try { w.anim.cancel(); } catch (error) {}
    /* 把这层转过的角度记进 SMIL 的钟：撤掉之后太极就停在这儿 */
    if (dt > 0.04){
      try { if (diskEl && diskEl.setCurrentTime) diskEl.setCurrentTime((w.t0 || 0) + dt); } catch (error) {}
    }
  }
  /* 起手那一刻，谁已经在八卦位上 —— 用来判断待会儿要不要演传送 */
  function snapSeated(){
    SEATED_BEFORE = {};
    if (!diskEl) return;
    var gs = diskEl.querySelectorAll('.gua');
    for (var i = 0; i < gs.length; i++){
      var ids = String(gs[i].getAttribute('data-ids') || '').split(',');
      for (var j = 0; j < ids.length; j++){ if (ids[j]) SEATED_BEFORE[ids[j]] = 1; }
    }
  }
  api.workStart = function(){
    if (opts.settingsMode) return;
    WORK_WANT = true;
    snapSeated();
    /* 上一轮还在飞就被掐了（连续派发）：先让那几位落定，再开新的一轮。
       不然它们会一直停在「还没到」的样子上 —— 格子压在 0 透明、卦位还归旧主。 */
    try {
      var pendingFly = [], pk;
      for (pk in ACTING) pendingFly.push(pk);
      if (pendingFly.length || FLYING > 0){
        for (var pj = 0; pj < pendingFly.length; pj++){ try { settleTo(pendingFly[pj]); } catch (error) {} }
        if (diskEl){
          var cels = diskEl.querySelectorAll('.g64');
          for (var ci = 0; ci < cels.length; ci++){
            try {
              var ans = cels[ci].getAnimations ? cels[ci].getAnimations() : [];
              for (var ai = 0; ai < ans.length; ai++){ try { ans[ai].cancel(); } catch (e2) {} }
            } catch (error) {}
          }
        }
      }
    } catch (error) {}
    ACTING = {};
    FLYING = 0;
    FLY_DIRTY = false;
    SPOT_SEEN = {};
    SPOT_Q = [];
    SPOT_AT = {};
    SPOT_FIRST = true;
    SPOT_OWNS_SCAN = false;
    WAKING_IDS = {};
    /* 这一轮起手了：到最后一个落定之前，盘上新冒出来的那位都是这次新建的 */
    DISPATCH_WINDOW = 1;
    LAST_HTML = null;
    spotTries = 0;
    spotSeatTries = 0;
    /* 上一轮还在演（连续派发）：把它收干净再开新的一轮。
       那几个类也得摘 —— 半路掐掉的话，被藏起来的那一卦会一直藏着。 */
    SPOT_TOKEN += 1;
    pickHoldRing(0);
    if (spotEl){ try { spotEl.innerHTML = ''; } catch (error) {} }
    if (diskEl){
      var dirty = diskEl.querySelectorAll('.is-spot, .is-hidden');
      for (var di = 0; di < dirty.length; di++){
        dirty[di].classList.remove('is-spot');
        dirty[di].classList.remove('is-hidden');
      }
    }
    /* 上弦还没收手：先不叠。它本来就把太极转了四圈，等它放下再接手。 */
    if (launchAnims.length){ WORK = { at: Date.now(), t0: 0, anim: null, wait: 1 }; return; }
    WORK = null;
    workSpin();
  };
  api.workStop = function(){
    WORK_WANT = false;
    workRelease();
    /* 这一步一停，这一轮就算过去了：之后再冒出来的格子不再算「这次新建的」。
       还在飞的那几位由 ACTING 自己认，不受影响。 */
    closeDispatchWindow();
  };

  /* ───────────── 派发完成：「找到了」 ─────────────
     只有一路：聚光 + 流光，合成一条时间轴。
     赴位（从重卦区飞到八卦位）与在位（本来就在八卦位）走的是同一条，
     只是起点不同。见 playSpot / seqFocusBeam / seqSeatedPick。 */
  var NSVG = 'http://www.w3.org/2000/svg';
  var spotEl = null;
  var SPOT_Q = [];
  var SPOT_SEEN = {};
  /* 这一轮的扫描归「找到」来收：结果一到先不收，等落点有着落、真要开演了才收。 */
  var SPOT_OWNS_SCAN = false;
  var SPOT_FIRST = true;
  var SPOT_TOKEN = 0;
  var SEATED_BEFORE = {};
  var spotTimer = 0, spotTries = 0, spotSeatTries = 0;
  /* 每个 id 是何时入队的 —— 等「落脚点」时按它算等了多久 */
  var SPOT_AT = {};
  /* 等落脚点的上限。派发结果回来时数据常慢半拍，卦位还没画出来；
     这一小段就是留给它的，等到了才演得出「赴位」。 */
  var SPOT_WAIT_MS = 1000;

  function spotLayer(){
    if (spotEl) return spotEl;
    var el = document.createElementNS(NSVG, 'svg');
    el.setAttribute('class', 'spot-layer');
    el.setAttribute('viewBox', '0 0 1040 840');
    el.setAttribute('aria-hidden', 'true');
    (shadow.querySelector('.stage') || wbEl).appendChild(el);
    spotEl = el;
    return el;
  }
  function spotCircle(cx, cy, r, color, width, opacity){
    var c = document.createElementNS(NSVG, 'circle');
    c.setAttribute('cx', f(cx)); c.setAttribute('cy', f(cy)); c.setAttribute('r', f(r));
    c.setAttribute('fill', 'none');
    c.setAttribute('stroke', color);
    c.setAttribute('stroke-width', String(width));
    c.setAttribute('opacity', String(opacity == null ? 1 : opacity));
    c.setAttribute('vector-effect', 'non-scaling-stroke');
    return c;
  }
  function spotRunAnim(el, frames, opts2){
    try { if (el && el.animate) return el.animate(frames, opts2); } catch (error) {}
    return null;
  }
  /* 把颜色往白里调一点：波纹的边偏淡一点，才不像「拿红笔画的圈」。
     原先是靠 filter: saturate()/brightness() 做的，但 SVG filter 每帧都要重栅格化，
     慢漂那一段白白吃掉帧时间 —— 现在直接算一个浅色，零成本。 */
  function tintTo(color, k){
    var m = /rgba?\(([^)]+)\)/.exec(String(color || ''));
    if (!m) return color;
    var p = m[1].split(',');
    if (p.length < 3) return color;
    var r = parseFloat(p[0]), g = parseFloat(p[1]), b = parseFloat(p[2]);
    if (!isFinite(r) || !isFinite(g) || !isFinite(b)) return color;
    var kk = (typeof k === 'number' && k > 0 && k < 1) ? k : .16;
    function mix(v){ return Math.round(Math.max(0, Math.min(255, v + (255 - v) * kk))); }
    return 'rgb(' + mix(r) + ',' + mix(g) + ',' + mix(b) + ')';
  }
  /* 元素在盘系里的位置：不能读 seat-hit 的 cx/cy —— 重卦盘与经卦轴各自带着
     旋转，本地坐标与最终落点差着那一下角度。取屏幕包围盒，再按 viewBox 的
     比例折回来，才落在眼睛看到的地方。 */
  function spotXY(el){
    if (!el || !diskEl) return null;
    try {
      var r = el.getBoundingClientRect();
      var st = diskEl.getBoundingClientRect();
      var vb = diskEl.viewBox && diskEl.viewBox.baseVal;
      if (!r.width || !r.height || !st.width || !st.height || !vb || !vb.width) return null;
      /* viewBox 与盒子不成比例时，SVG 是等比缩放后居中留白的；
         按宽、高各算一个比例会把坐标推开，正是框套不上的原因。 */
      var k = Math.min(st.width / vb.width, st.height / vb.height);
      if (!k) return null;
      var ox = st.left + (st.width - vb.width * k) / 2;
      var oy = st.top + (st.height - vb.height * k) / 2;
      return {
        x: vb.x + (r.left + r.width / 2 - ox) / k,
        y: vb.y + (r.top + r.height / 2 - oy) / k
      };
    } catch (error) { return null; }
  }

  /* 一条会话此刻在盘上的落点：重卦那一格、以及（若已上盘）八卦那一位 */
  /* 运行蓝：这一段动画的色一律取它，不取格子上那点旧色。
     宿主若注入了 --live 就用宿主的，没有就退回盘上已在跑的那一格。 */
  function liveColor(){
    var c = '';
    try { c = String(getComputedStyle(wbEl).getPropertyValue('--live') || '').trim(); } catch (error) { c = ''; }
    if (!c && diskEl){
      try {
        var el = diskEl.querySelector('.g64-y.live') || diskEl.querySelector('.gua.live');
        if (el) c = getComputedStyle(el).color || '';
      } catch (error) {}
    }
    return c || '#6E97F0';
  }

  function spotGeomOf(id){
    var cell = null, gua = null;
    try { cell = cellOf(id); } catch (error) { cell = null; }
    if (diskEl){
      var gs = diskEl.querySelectorAll('.gua');
      for (var i = 0; i < gs.length; i++){
        var ids = String(gs[i].getAttribute('data-ids') || '').split(',');
        for (var j = 0; j < ids.length; j++){ if (ids[j] === id){ gua = gs[i]; break; } }
        if (gua) break;
      }
    }
    if (!cell && !gua) return null;
    var out = { id: id, cell: cell, gua: gua, cx: NaN, cy: NaN, gx: NaN, gy: NaN, color: '' };
    if (cell){
      var sc = spotXY(cell.querySelector('.seat-hit') || cell);
      if (sc){ out.cx = sc.x; out.cy = sc.y; }
      try {
        var yg0 = cell.querySelector('.g64-y[data-yao-id="' + id + '"]');
        out.color = getComputedStyle(yg0 || cell).color || '';
      } catch (error) {}
    }
    if (gua){
      var sg = spotXY(gua.querySelector('.gua-hit') || gua);
      if (sg){ out.gx = sg.x; out.gy = sg.y; }
      if (out.color === ''){ try { out.color = getComputedStyle(gua).color || ''; } catch (error) {} }
    }
    if (out.color === '') out.color = '#6E97F0';
    return out;
  }


  /* 「找到了」只有两种：赴位（从重卦区飞到八卦位）与在位（本来就在八卦位上）。
     两条都用「聚光 + 流光」—— 它就是一件事的两拍：先选中，再送过去。 */
  function playSpot(g){
    var token = SPOT_TOKEN;
    var layer = spotLayer();
    var color = g.color || '#6E97F0';
    var wasSeated = SEATED_BEFORE[g.id] === 1;
    var seated = Boolean(g.gua) && isFinite(g.gx) && isFinite(g.gy);
    var fromGua = wasSeated && seated;
    /* 圆心：赴位从重卦那一格扩，在位就在八卦位上扩 */
    var px = fromGua ? g.gx : g.cx;
    var py = fromGua ? g.gy : g.cy;
    if (!isFinite(px) || !isFinite(py)){
      if (seated){ px = g.gx; py = g.gy; }
      else { try { settleTo(g.id); } catch (error) {} return; }
    }
    /* 在位这一段用运行蓝：它本来就在跑，取旧色只会取到候旨橙 */
    if (fromGua) color = liveColor();
    fitLayer(layer, diskEl);

    var group = document.createElementNS(NSVG, 'g');
    layer.appendChild(group);

    var teleport = !wasSeated && seated && Boolean(g.cell) && isFinite(g.gx) && isFinite(g.gy);
    if (teleport){
      seqFocusBeam({
        g: g, guaEl: g.gua, cellEl: g.cell, px: px, py: py, color: color,
        layer: layer, group: group, token: token
      });
      return;
    }
    if (fromGua){
      seqSeatedPick({
        g: g, guaEl: g.gua, px: px, py: py, color: color, group: group, token: token
      });
      return;
    }
    /* 既不在位上、也没有落点：没什么可演的，直接落定 */
    try { group.remove(); } catch (error) {}
    try { settleTo(g.id); } catch (error) {}
  }
  function flatBars(host, color, bold){
    var g = document.createElementNS(NSVG, 'g');
    if (!host) return g;
    var m = null;
    try {
      var ma = host.getCTM(), mb = diskEl.getCTM();
      if (ma && mb && mb.inverse) m = mb.inverse().multiply(ma);
    } catch (error) { m = null; }
    var rate = (typeof bold === 'number' && bold > 0) ? bold : 1;
    var k = 1;
    if (m) k = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1;
    var src = host.querySelectorAll('line');
    for (var i = 0; i < src.length; i++){
      var ln = src[i];
      try { if (ln.closest && ln.closest('.seat-echo, .gua-echo')) continue; } catch (error) {}
      var x1 = Number(ln.getAttribute('x1')), y1 = Number(ln.getAttribute('y1'));
      var x2 = Number(ln.getAttribute('x2')), y2 = Number(ln.getAttribute('y2'));
      if (!isFinite(x1) || !isFinite(y1) || !isFinite(x2) || !isFinite(y2)) continue;
      var c = document.createElementNS(NSVG, 'line');
      if (m){
        c.setAttribute('x1', f(m.a * x1 + m.c * y1 + m.e));
        c.setAttribute('y1', f(m.b * x1 + m.d * y1 + m.f));
        c.setAttribute('x2', f(m.a * x2 + m.c * y2 + m.e));
        c.setAttribute('y2', f(m.b * x2 + m.d * y2 + m.f));
      } else {
        c.setAttribute('x1', f(x1));
        c.setAttribute('y1', f(y1));
        c.setAttribute('x2', f(x2));
        c.setAttribute('y2', f(y2));
      }
      c.setAttribute('fill', 'none');
      c.setAttribute('stroke', color);
      c.setAttribute('stroke-linecap', 'butt');
      var w = 6;
      try { w = parseFloat(getComputedStyle(ln).strokeWidth) || 6; } catch (error) {}
      c.setAttribute('stroke-width', String(Math.round(w * rate * k * 10) / 10));
      g.appendChild(c);
    }
    g.style.transformBox = 'fill-box';
    g.style.transformOrigin = 'center';
    return g;
  }
  function sessNow(id){
    var ss = (DATA && DATA.sessions) || [];
    for (var i = 0; i < ss.length; i++){
      if (String(ss[i].id) === String(id)) return ss[i];
    }
    return null;
  }

  /* 只收扫描，不碰太极。扫描的收尾现在由「数据到了」发起（见 requestScanSettle），
     不再等开演；开演本来要等派发结果，那是另一条线，不该拖着扫描一起等。 */
  function stopScanOnly(){
    SPOT_OWNS_SCAN = false;
    SCAN_LOCK = 0;
    SCAN_SETTLING = 0;
    SCAN_ROUND_AT = 0;
    try { wbEl.classList.remove('is-scan'); } catch (error) {}
    if (scanTimer){ clearInterval(scanTimer); scanTimer = 0; }
    try { stopScanAnims(); } catch (error) {}
  }
  /* 扫描收手（含放下单转的太极）。开演时仍然走这一条。 */
  function settleScan(){
    if (!SPOT_OWNS_SCAN && !SCAN_LOCK) return;
    stopScanOnly();
    try { api.workStop(); } catch (error) {}
  }

  /* 数据到了：这一轮的目标已经有着落，扫描可以收 —— 但要看它此刻在第几段。
     一轮扫描 5.37 秒：前 2.8 秒只是「闪」（外沿蓝光呼吸两下），
     后半段才「推」（那道圈往外扫到盘缘），末了刻度盘呼应一下。
       · 在闪 → 直接切，不违和；
       · 在推 → 等这一圈推到盘缘，半路切掉会看见圈停在半路；
       · 已经在呼应 → 等它散掉。
     等的时候先把 interval 停掉，不再起新的一轮。 */
  function requestScanSettle(){
    if (!SCAN_LOCK || SCAN_SETTLING) return;
    SCAN_SETTLING = 1;
    if (scanTimer){ clearInterval(scanTimer); scanTimer = 0; }
    var el = Date.now() - SCAN_ROUND_AT;
    var pushEnd = SCAN_PUSH_AT + SCAN_PUSH_MS + 140;   /* 推到盘缘、稍留一点余量 */
    var wait = 0;
    if (el >= SCAN_PUSH_AT && el < pushEnd) wait = pushEnd - el;
    else if (el >= pushEnd) wait = Math.max(0, SCAN_CYCLE - el);
    /* 这一轮本来就没起来（SCAN_ROUND_AT 还是 0）：直接收 */
    if (!SCAN_ROUND_AT) wait = 0;
    setTimeout(function(){
      try { stopScanOnly(); } catch (error) {}
      try { api.workStop(); } catch (error) {}
    }, Math.max(0, wait));
  }

  /* ───────────── 落定之前的那份「旧样」，现在全在数据里 ─────────────
     ACTING 记着这一位派发前的状态与卦位，build 直接照那个画；
     不再需要读 DOM、拍快照、事后再按回去。 */
  function swapSt(el, st){
    if (!el || !el.classList || !st) return;
    for (var i = 0; i < ST_TOKENS.length; i++) el.classList.remove(ST_TOKENS[i]);
    el.classList.add(st);
  }
  function cellOf(id){
    if (!diskEl) return null;
    /* 一个卦位现在可以坐多条会话：按这条会话落在哪个卦位来找格子 */
    var s0 = sessNow(id);
    if (s0 && s0.up && s0.low){
      try {
        var bySeat = diskEl.querySelector('.g64[data-seat="' + s0.up + s0.low + '"]');
        if (bySeat) return bySeat;
      } catch (error) {}
    }
    try { return diskEl.querySelector('.g64[data-session="' + id + '"]'); } catch (error) { return null; }
  }
  /* 一格的色：与 build 里那套一模一样（同一份数据、同一条规矩） */
  function cellColorOf(rec){
    if (!rec) return 'var(--g-empty)';
    var st = (rec.s === 'done' && rec.unread) ? 'unread' : rec.s;
    if (st === 'live')   return 'var(--live)';
    if (st === 'wait')   return 'var(--waitc)';
    if (st === 'unread') return 'var(--urpulse)';
    return 'var(' + SX_VAR[SX_OF[rec.up]] + ')';
  }
  function spokeClsOf(st){
    return (st === 'void')   ? 'spoke'
         : (st === 'idle')   ? 'spoke-idle'
         : (st === 'wait')   ? 'spoke-wait'
         : (st === 'unread') ? 'spoke-unread'
         : (st === 'stale')  ? 'spoke-stale'
         : (st === 'done')   ? 'spoke-done' : 'spoke-live';
  }

  /* ───────────── 落定：就地翻色 ─────────────
     从「还没到」翻成「已到」。只动它自己牵着的四处：
     重卦那一格、八卦那一位、那根辐条、四方计数。
     整盘重建会把每个元素都换掉（动画、SMIL 的钟全跟着归零），代价远大于收益。
     八卦位的爻是那一卦本身就长这样，换人不换爻 —— 只改 class 与 data-ids。 */
  function settleTo(id){
    if (!id) return;
    id = String(id);
    if (!diskEl) return;
    delete ACTING[id];
    var s = sessNow(id);
    var st = s ? ((s.s === 'done' && s.unread) ? 'unread' : s.s) : 'void';

    /* ① 重卦那一格：只翻这条会话占的那一爻，别把同卦位其它会话的爻也改了 */
    var cell = cellOf(id);
    if (cell && s){
      var yg = null;
      try { yg = cell.querySelector('.g64-y[data-yao-id="' + id + '"]'); } catch (error) { yg = null; }
      if (yg){
        yg.setAttribute('class', 'g64-y ' + st + (s.pin ? ' pin' : ''));
        try { yg.style.color = cellColorOf(s); } catch (error) {}
      } else {
        try { cell.style.color = cellColorOf(s); } catch (error) {}
      }
      try { cell.classList.add('seat'); } catch (error) {}
    }

    /* ② 八卦那一位：换人、换色、换辐条 */
    var seat = (s && s.seat) ? String(s.seat) : '';
    if (seat){
      var gua = null;
      try { gua = diskEl.querySelector('.gua[data-trigram="' + seat + '"]'); } catch (error) { gua = null; }
      if (gua){
        var seatSt = 'void', idList = [];
        for (var i = 0; i < DATA.sessions.length; i++){
          var y = DATA.sessions[i];
          if (!y || String(y.seat || '') !== seat) continue;
          idList.push(String(y.id));
          var ys = (y.s === 'done' && y.unread) ? 'unread' : y.s;
          seatSt = (ys === 'done') ? 'stale' : ys;
        }
        swapSt(gua, seatSt);
        gua.setAttribute('data-ids', idList.join(','));
        if (idList.length) gua.removeAttribute('data-empty');
        else gua.setAttribute('data-empty', '1');
        try { gua.classList.remove('is-hidden'); } catch (error) {}
        var spoke = null;
        try { spoke = diskEl.querySelector('[data-spoke="' + seat + '"]'); } catch (error) { spoke = null; }
        if (spoke){ try { spoke.setAttribute('class', spokeClsOf(seatSt)); } catch (error) {} }
        SEAT_LAST[seat] = id;
      }
    }

    /* ③ 四方计数：重数一遍，只改那几个字 */
    try {
      var CNT = { live: 0, wait: 0, idle: 0, done: 0, unread: 0 };
      for (var c2 = 0; c2 < DATA.sessions.length; c2++){
        var z = DATA.sessions[c2];
        if (!z) continue;
        if (z.s === 'done' && z.unread) CNT.unread++;
        else if (CNT[z.s] != null) CNT[z.s]++;
      }
      var lbv = { live: CNT.live, wait: CNT.wait + CNT.unread, idle: CNT.idle };
      for (var lk in lbv){
        var txt = diskEl.querySelector('.ws-m[data-lb="' + lk + '"]');
        if (txt) txt.textContent = String(lbv[lk]);
      }
    } catch (error) {}

    /* 这一位落了地，盘可以接着转；全飞完了，这一轮也就过去了 */
    FLYING = Math.max(0, FLYING - 1);
    if (!FLYING){
      /* 演出期间来的数据没画（那会儿一画就是孤儿节点）：作废这一版的指纹，
         下一次推送必定重画，别让「内容一样」把它挡在门外。 */
      if (FLY_DIRTY){ FLY_DIRTY = false; LAST_UPDATE_SIG = ''; }
      try { pickHoldRing(0); } catch (error) {}
      try { closeDispatchWindow(); } catch (error) {}
    }
  }

  /* 赴位的起点与落点。
     起点是它此刻在重卦区的那一格；落点按 seat 找，不看 data-ids ——
     这时候那位子上写的还是旧主，或者还是空的。 */
  function flyGeomOf(id){
    if (!diskEl) return null;
    id = String(id);
    var cell = cellOf(id);
    if (!cell) return null;
    var s = sessNow(id);
    var seat = (s && s.seat) ? String(s.seat) : '';
    var gua = null;
    if (seat){ try { gua = diskEl.querySelector('.gua[data-trigram="' + seat + '"]'); } catch (error) { gua = null; } }
    var out = { id: id, cell: cell, gua: gua, cx: NaN, cy: NaN, gx: NaN, gy: NaN, color: '' };
    var sc = spotXY(cell.querySelector('.seat-hit') || cell);
    if (sc){ out.cx = sc.x; out.cy = sc.y; }
    if (gua){ var sg = spotXY(gua.querySelector('.gua-hit') || gua); if (sg){ out.gx = sg.x; out.gy = sg.y; } }
    try {
      var yg1 = cell.querySelector('.g64-y[data-yao-id="' + id + '"]');
      out.color = getComputedStyle(yg1 || cell).color || '';
    } catch (error) { out.color = ''; }
    if (!out.color) out.color = '#6E97F0';
    return out;
  }

  /* 数据已经到了、落点也已经定了：直接起手，不等派发结果 */
  function flyTo(ids){
    if (!diskEl || !ids || !ids.length) return;
    var any = false;
    for (var i = 0; i < ids.length; i++){
      var id = String(ids[i]);
      if (SPOT_SEEN[id]){ try { settleTo(id); } catch (error) {} continue; }
      var g = flyGeomOf(id);
      if (!g || !g.gua || !isFinite(g.gx) || !isFinite(g.gy)){
        /* 没有落点（八位满了挤不上）：不演，直接落定 */
        try { settleTo(id); } catch (error) {}
        continue;
      }
      SPOT_SEEN[id] = 1;
      FLYING += 1;
      any = true;
      playSpot(g);
    }
    if (any){ try { settleScan(); } catch (error) {} }
    else { try { closeDispatchWindow(); } catch (error) {} }
  }

  /* 这一轮派发什么时候算过去：手上没有还在飞的、没有还在等落点的，
     也没有数据直接起手、还演到一半的「在位」。 */
  function closeDispatchWindow(){
    if (!DISPATCH_WINDOW) return;
    for (var k in ACTING){ return; }
    if (SPOT_Q.length) return;
    if (FLYING > 0) return;
    for (var wk in WAKING_IDS){ if (WAKING_IDS[wk]) return; }
    DISPATCH_WINDOW = 0;
  }


  /* ───────────── 聚光 + 流光：合成一条时间轴 ─────────────
     这两路本来就要连着演，拆成两段的话接缝处数值对不上，收回那一下就顿。
     所以：所有元素只 animate 一次，所有相位写在同一张 keyframe 表里。
       ① 重卦位亮起 + 波纹自小而大扩一次 + 别处压下（聚光）；颜色仍按旧色
       ② 停一拍
       ③ 反过来：重卦暗下去、别处亮回来、波纹顺着同一条线收成一点
       ④ 那一点发射出去，光走到八卦位炸开
       ⑤ 全部落定才翻运行色（settleTo：就地改，不重画）
     「波纹扩一次就收回来再用」是这段的关键：不是另起一圈，是同一根线折返。 */
  /* 演出期间把重卦盘按住。波纹的圆心是起手那一刻量的一次坐标，之后不再跟；
     盘一转，那一格就走了，波纹却留在原地 —— 慢转（一圈六百二十秒）差几像素
     看不出来，可点太极那下是五秒三圈，立刻就是两回事。
     所以这一段把盘按住，演完放开接着转（CSS 那套停法，见 .is-hold-pick）。 */
  function pickHoldRing(on){
    if (!wbEl) return;
    try { wbEl.classList.toggle('is-hold-pick', Boolean(on)); } catch (error) {}
  }

  function seqFocusBeam(c){
    var token = c.token, group = c.group, color = c.color;
    var g = c.g, px = c.px, py = c.py, gx = g.gx, gy = g.gy;
    var dx = gx - px, dy = gy - py;
    var cellEl = c.cellEl;
    /* 收成的那一点（照 HTML 那一版：它一直留到整段结束，随 group 一起收） */
    var core = null;
    /* 演出期间按住重卦盘：波纹圆心是起手那一刻量的，盘一转就对不上了 */
    pickHoldRing(1);

    var A = 620;          /* ① 亮起到顶 */
    var B = 120;          /* ② 停一拍：只留一口，长了就读成「卡住」 */
    var C = 820;          /* ③ 反向收束（比上一版的 900 再快一档） */
    var T = A + B + C;    /* 1560：起手 → 收成一点 */
    var LAND = 520;       /* ⑤ 落地撑开 */
    var BEAM_LEN = .17;   /* 光条占全程的比例 */
    var GAP_PX = 12;      /* 尾点与光条尾端之间留的空档 */
    var TRIP = Math.sqrt(dx * dx + dy * dy) || 1;

    /* ④ 飞行：**按固定速度走，不按固定时长**。
       八卦位有八个，离重卦格远近差得多 —— 从同一个格子出去，最近的约 90px、
       最远的约 240px（大屏上更多）。若按固定时长，近处慢、远处快，一眼就能看出。
       所以时长由距离算：FLY = 行程 / SPEED。
       速度是设置盘「整盘 → 光速」里那一项（默认 0.30 px/ms ≈ 300px/s，
       170px 那一档约 560ms）。 */
    var SPEED = flySpeedNow();
    var FLY = Math.round(TRIP / SPEED);
    /* 尾点要落在光条**后端离场之后**：光条后端离开起点需要 BEAM_LEN 那么多行程，
       再留 GAP_PX 的空档 —— 折成时间就是「这段距离 ÷ 速度」。
       按固定毫秒给会随盘面大小变：盘一大，同样的毫秒数就贴到光条身上去了。 */
    var TAIL_LAG = Math.round((BEAM_LEN * TRIP + GAP_PX) / SPEED);

    var k1 = A / T, k2 = (A + B) / T;

    /* 重卦这一格：亮 → 停 → 暗。起始不透明度取它此刻的实际值，
       否则 .done 那种本来就半透明的格子会在起手那一下「跳亮」。
       只动 opacity，不再叠 brightness/saturate 滤镜 ——
       全盘已经被那层白遮罩压淡了，这一格保持本色就够亮；
       而滤镜在这 1.5 秒里每帧都要重栅格化一次，是白白吃掉的帧。 */
    /* 重卦这一格：亮起来之后就一直亮着，直到被吸进中心才退。
       以前从 k2（约 42%）就开始往下掉，到回吸（74%）时已经只剩一半，
       等波纹往回缩的时候，被吸的东西先没了 —— 只看见一圈空环在收。
       现在跟波纹同步：漂移、回吸全程保持实，收到中心的那一下才一起退。 */
    var op0 = 1;
    try { op0 = parseFloat(getComputedStyle(cellEl).opacity); if (!isFinite(op0)) op0 = 1; } catch (error) { op0 = 1; }
    var cellAnim = spotRunAnim(cellEl, [
      { opacity: op0, offset: 0,   easing: 'cubic-bezier(.2,.7,.3,1)' },
      { opacity: 1,   offset: k1,  easing: 'linear' },
      { opacity: 1,   offset: .92, easing: 'linear' },
      { opacity: .92, offset: .97, easing: 'linear' },
      { opacity: 0,   offset: 1 },
    ], { duration: T, fill: 'forwards' });

    /* 别处压下：挖一个洞罩住全盘，与重卦的亮暗同拍起落 */
    var hole = 54;
    var veil = document.createElementNS(NSVG, 'path');
    /* 盖到盘面再外扩 20 就够：原来铺 -2000..3000，一帧要刷一大片空白，白掉帧 */
    veil.setAttribute('d',
      'M-20,-20 H1060 V860 H-20 Z ' +
      'M' + (px + hole) + ',' + py +
      ' a' + hole + ',' + hole + ' 0 1,0 ' + (-2 * hole) + ',0' +
      ' a' + hole + ',' + hole + ' 0 1,0 ' + (2 * hole) + ',0 Z');
    veil.setAttribute('fill', 'var(--bg)');
    veil.setAttribute('fill-rule', 'evenodd');
    veil.setAttribute('opacity', '0');
    group.appendChild(veil);
    spotRunAnim(veil, [
      { opacity: 0,  offset: 0,  easing: 'cubic-bezier(.2,.7,.3,1)' },
      { opacity: .6, offset: k1, easing: 'linear' },
      { opacity: .6, offset: k2, easing: 'cubic-bezier(.45,0,.7,1)' },
      { opacity: 0,  offset: 1 },
    ], { duration: T, fill: 'forwards' });

    /* 波纹：快扩 → 慢漂 → 收。
       先前是「扩到某个半径淡尽 + 另起一道收回」两段，各自的缓动都在端点收到零速，
       于是看着像「扩 → 顿一下 → 再扩」，收的时候也一样再顿一下。
       现在把速度变化做进**半径本身**，全部 linear，任何一处都没有零速停留：
         · 0 → .05 → .13：11 → 30 → 35（一下窜出去）
         · .13 → .74     ：35 → 58（匀速漂 —— 子弹时间那一段）
         · .74 → 1       ：58 → 1.5（约 400ms 缩回中心）
       收回不再另起一道环：就是这根线自己折返，所以中缝消失了。 */
    /* 波前：只留一条真正的主角，而且是一根「发丝」。
       好看与不好看的差别不在半径，在粗细与干净：等宽的两道环读成同心圆靶子，
       再来一层宽的重影就是污渍。水面上推出去的那道边，是越走越细的 ——
       所以 stroke-width 跟着半径一起衰减（3.0 → 0.55），并且不再加 blur：
       线已经够细，再糊一层只会把它胀成一圈软边。 */
    var soft = tintTo(color, .16);   /* 波前用浅一档的色，别像拿笔描的 */
    var wave = spotCircle(px, py, 11, soft, 3, 0);
    group.appendChild(wave);
    spotRunAnim(wave, [
      { r: '11px', strokeWidth: '3px',    opacity: 0,   offset: 0,    easing: 'linear' },
      { r: '30px', strokeWidth: '1.9px',  opacity: .62, offset: .05,  easing: 'linear' },
      { r: '35px', strokeWidth: '1.15px', opacity: .5,  offset: .11,  easing: 'linear' },
      { r: '58px', strokeWidth: '0.55px', opacity: .42, offset: .70,  easing: 'linear' },
      /* 收：不是「漂着漂着突然被抽走」——从 22px/s 一下跳到 280px/s 那个折点是硬的。
         所以把加速分几步走：.70 起步（~90px/s）→ 中段最急（~170px/s）→ 临到中心缓下来（~45px/s），
         整条曲线没有一处速度突变，读起来才是「水被吸进去」而不是「环被收走」。
         末帧也不再淡成 0：留一口微光在中心，由紧接着的那一点盖上去，中间不留断口。 */
      { r: '52px', strokeWidth: '0.58px', opacity: .44, offset: .78,  easing: 'linear' },
      { r: '40px', strokeWidth: '0.68px', opacity: .48, offset: .84,  easing: 'linear' },
      { r: '24px', strokeWidth: '0.9px',  opacity: .5,  offset: .90,  easing: 'linear' },
      { r: '10px', strokeWidth: '1.15px', opacity: .52, offset: .95,  easing: 'linear' },
      { r: '3px',  strokeWidth: '1.3px',  opacity: .48, offset: .98,  easing: 'linear' },
      { r: '1.5px',strokeWidth: '1.3px',  opacity: .3,  offset: 1 },
    ], { duration: T, fill: 'forwards' });

    /* 回声：比主波再细一档、暗一档、也短一截，晚 150ms 起。
       两圈等重是靶子；一大一小、一亮一暗、一前一后才像水。 */
    /* 回声：比主波再细一档、暗一档、也短一截，晚 150ms 起。
       两圈等重是靶子；一大一小、一亮一暗、一前一后才像水。
       duration 少 150ms，是为了让两圈在**同一刻**落到中心 —— 不然它比主波晚收，
       发射那一下还有一道在往里走。 */
    var wave2 = spotCircle(px, py, 8, soft, 1.8, 0);
    group.appendChild(wave2);
    spotRunAnim(wave2, [
      { r: '8px',  strokeWidth: '1.8px',  opacity: 0,   offset: 0,   easing: 'linear' },
      { r: '20px', strokeWidth: '1.05px', opacity: .24, offset: .05, easing: 'linear' },
      { r: '24px', strokeWidth: '0.65px', opacity: .18, offset: .11, easing: 'linear' },
      { r: '42px', strokeWidth: '0.3px',  opacity: .1,  offset: .70, easing: 'linear' },
      { r: '34px', strokeWidth: '0.34px', opacity: .12, offset: .82, easing: 'linear' },
      { r: '18px', strokeWidth: '0.5px',  opacity: .14, offset: .92, easing: 'linear' },
      { r: '6px',  strokeWidth: '0.6px',  opacity: .13, offset: .97, easing: 'linear' },
      { r: '1.5px',strokeWidth: '0.65px', opacity: .08, offset: 1 },
    ], { duration: T - 150, delay: 150, fill: 'forwards' });

    /* 芯：起手那一下中心是亮的，像按下去的一点水花，很快就散 ——
       有了它，这道波才像「从这儿起的」，不然只是一个凭空出现的圆。 */
    var haze = spotCircle(px, py, 4, color, 0, 0);
    haze.setAttribute('fill', color);
    haze.setAttribute('filter', 'blur(2.5px) saturate(.9)');
    group.appendChild(haze);
    spotRunAnim(haze, [
      { r: '4px',  opacity: .26, offset: 0,   easing: 'cubic-bezier(.2,.62,.32,1)' },
      { r: '14px', opacity: .15, offset: .35, easing: 'linear' },
      { r: '24px', opacity: 0,   offset: 1 },
    ], { duration: 320, fill: 'forwards' });

    /* ③ 收成一点：这一点就是④的出发点。
       起手放在环开始明显加速往里收的时候 —— 让「环被吸进去」和「中心亮起来」
       是同一段动作：环到中心那一刻，这一点已经成形，紧跟着就被拉出去。
       以前它只提前 90ms 冒出来，中间还要再停 120ms 才发射，那一段就是你说的「生硬」。 */
    setTimeout(function(){
      if (token !== SPOT_TOKEN || !spotEl) return;
      core = spotCircle(px, py, 0, color, 0, 0);
      core.setAttribute('fill', color);
      group.appendChild(core);
      spotRunAnim(core, [
        { r: '0px',   opacity: 0 },
        { r: '3.4px', opacity: 1, offset: .55 },
        { r: '2.6px', opacity: 1 },
      ], { duration: 200, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'forwards' });
    }, T - 200);

    /* ④ 发射：环收到中心后只留一口气（60ms）就走 ——
       以前是 120ms，盘上什么都不动的那一小段，读起来就是「停了一下」。 */
    setTimeout(function(){
      if (token !== SPOT_TOKEN || !spotEl) return;

      /* 那一点是出发点，不是留下来的东西：光一走它就散。
         以前这里不管它，中心那颗小点会一直亮到整段结束 ——
         光都飞出去老远了，起点还杵着一个亮点。 */
      if (core){
        spotRunAnim(core, [
          { r: '2.6px', opacity: 1 },
          { r: '4.4px', opacity: .75, offset: .3 },
          { r: '1.2px', opacity: 0 },
        ], { duration: 180, easing: 'cubic-bezier(.35,.6,.4,1)', fill: 'forwards' });
      }

      /* 光条：一枚「前端浑圆、后端收尖」的水滴 —— 头不再是一颗单独的点。
         以前是「一个圆点 + 一枚楔子」两样并排飞，圆点还得自己再淡出一次；
         现在把圆头直接长在光条前端：前端半径 3（就是原来那颗亮点的大小），
         两道三次贝塞尔拼出半个圆，往后笔直收到一个尖，像秒针的尾。
         飞行时只有两样：这道光，和后面的尾点。 */
      var blen = TRIP * BEAM_LEN;
      var ux = dx / TRIP, uy = dy / TRIP;
      var nxp = -uy, nyp = ux;      /* 路径的法线 */
      var hr = 3;                   /* 前端圆头半径 */
      var kk = hr * 0.5523;         /* 四分之一圆的贝塞尔系数 */
      var mx = px + ux * hr,  my = py + uy * hr;    /* 最前点 */
      var ax2 = px + nxp * hr, ay2 = py + nyp * hr;
      var bx2 = px - nxp * hr, by2 = py - nyp * hr;
      var tx2 = px - ux * blen, ty2 = py - uy * blen;
      var beam = document.createElementNS(NSVG, 'path');
      beam.setAttribute('d',
        'M' + f(tx2) + ',' + f(ty2) +
        ' L' + f(ax2) + ',' + f(ay2) +
        ' C' + f(ax2 + ux * kk) + ',' + f(ay2 + uy * kk) + ' ' +
               f(mx + nxp * kk) + ',' + f(my + nyp * kk) + ' ' + f(mx) + ',' + f(my) +
        ' C' + f(mx - nxp * kk) + ',' + f(my - nyp * kk) + ' ' +
               f(bx2 + ux * kk) + ',' + f(by2 + uy * kk) + ' ' + f(bx2) + ',' + f(by2) +
        ' Z');
      beam.setAttribute('fill', color);
      beam.setAttribute('opacity', '0');
      group.appendChild(beam);
      /* 位移一律 linear：从重卦位到八卦位匀速飞。
         先前用的是 cubic-bezier(.14,.72,.3,1)，起步 780px/s、末段只剩 20px/s，
         尾点虽晚出发，末段那点速度差只折算成 1px —— 看着就是「两发同时到」。
         匀速之后，时差全程折算成同一段距离，一路都分得开。 */
      spotRunAnim(beam, [
        { transform: 'translate(0px,0px)', opacity: 0 },
        { opacity: .95, offset: .12 },
        { transform: 'translate(' + f(dx) + 'px,' + f(dy) + 'px)', opacity: .95 },
      ], { duration: FLY, easing: 'linear', fill: 'both' });

      /* 尾点：比光条的圆头略大，晚 TAIL_LAG 出发。
         那个延迟不是随手给的：光条后端离开起点要 BEAM_LEN 那么多行程，
         再留 GAP_PX 的空档，才轮到尾点出发（见上面 TAIL_LAG 的算法）——
         所以尾点与光条尾端之间始终隔着那 12px，不会叠进光条里。
         关键帧与光条**逐帧一致**，位移曲线一模一样，尾点到哪儿都恰好落后 TAIL_LAG 的行程。
         fill 用 both：那一段等待里它得是「还没出现」，
         否则会先在重卦位亮一颗、等动画开始又灭掉重亮。 */
      var tail = spotCircle(px, py, 3.4, color, 0, 0);
      tail.setAttribute('fill', color);
      group.appendChild(tail);
      spotRunAnim(tail, [
        { transform: 'translate(0px,0px)', opacity: 0 },
        { transform: 'translate(' + f(dx * .1) + 'px,' + f(dy * .1) + 'px)', opacity: 1, offset: .1 },
        { transform: 'translate(' + f(dx) + 'px,' + f(dy) + 'px)', opacity: 1 },
      ], { duration: FLY, delay: TAIL_LAG, easing: 'linear', fill: 'both' });

      /* ⑤-1 光条（连着头）到站：激起第一道波纹（小、快散）。
         它落到这一下就散 —— 融进波纹里，不在八卦位上亮着等尾点，
         后面那一发才有一块干净的地方「自己落下来」。 */
      setTimeout(function(){
        if (token !== SPOT_TOKEN || !spotEl) return;

        var r1 = spotCircle(gx, gy, 3, color, 1.4, .8);
        group.appendChild(r1);
        spotRunAnim(r1, [
          { r: '3px',  opacity: .8 },
          { r: '19px', opacity: 0 },
        ], { duration: 300, easing: 'cubic-bezier(.16,.72,.24,1)' });

        var b1 = spotCircle(gx, gy, 2, color, 0, .32);
        b1.setAttribute('fill', color);
        group.appendChild(b1);
        spotRunAnim(b1, [{ r: '2px', opacity: .32 }, { r: '11px', opacity: 0 }], { duration: 240, easing: 'ease-out' });

        spotRunAnim(beam, [{ opacity: .95 }, { opacity: 0 }], { duration: 170, easing: 'linear', fill: 'forwards' });
      }, FLY);

      /* ⑤-2 尾到站：激起第二道波纹（大），引爆 —— 爻接上去、就地翻色。
         落地这一段要等这一发真到，不能提前。 */
      setTimeout(function(){
        if (token !== SPOT_TOKEN || !spotEl) return;

        var bloom = spotCircle(gx, gy, 3, color, 0, .5);
        bloom.setAttribute('fill', color);
        group.appendChild(bloom);
        spotRunAnim(bloom, [{ r: '3px', opacity: .5 }, { r: '38px', opacity: 0 }], { duration: 580, easing: 'ease-out' });

        var ring = spotCircle(gx, gy, 5, color, 1.7, .9);
        group.appendChild(ring);
        spotRunAnim(ring, [{ r: '5px', opacity: .9 }, { r: '42px', opacity: 0 }], { duration: 620, easing: 'cubic-bezier(.12,.72,.24,1)' });

        /* 尾点落到这一点上，交棒给复制的爻 */
        spotRunAnim(tail, [{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'linear', fill: 'forwards' });

        var bars = flatBars(c.guaEl, color, 1.5);
        group.appendChild(bars);
        spotRunAnim(bars, [
          { transform: 'scale(.26)',  opacity: 0 },
          { transform: 'scale(1.12)', opacity: 1, offset: .58 },
          { transform: 'scale(1)',    opacity: 1 },
        ], { duration: LAND, easing: 'cubic-bezier(.18,.86,.24,1)', fill: 'forwards' });

        setTimeout(function(){
          if (token !== SPOT_TOKEN || !spotEl) return;
          /* 复制的那份淡掉，同时翻色 —— 旧色与运行蓝交叠着换，不跳 */
          spotRunAnim(bars, [{ opacity: 1 }, { opacity: 0 }], { duration: 240, easing: 'linear', fill: 'forwards' });
          /* 这一格刚才被压到 0：先撤掉那条动画，再让它从 0 淡回本色。
             撤掉之后它自己就回到 CSS 的颜色/透明度，不用重画整张盘。 */
          try { if (cellAnim) cellAnim.cancel(); } catch (error) {}
          var opEnd = 1;
          try { if (cellEl){ opEnd = parseFloat(getComputedStyle(cellEl).opacity); if (!isFinite(opEnd)) opEnd = 1; } } catch (error) { opEnd = 1; }
          try { if (cellEl && cellEl.animate) cellEl.animate([{ opacity: 0 }, { opacity: opEnd }], { duration: 420, easing: 'ease-out' }); } catch (error) {}
          /* 落定：就地翻色（重卦格、八卦位、辐条、计数），盘可以接着转了 */
          try { settleTo(g.id); } catch (error) {}
          setTimeout(function(){
            if (token !== SPOT_TOKEN || !spotEl) return;
            try { group.remove(); } catch (error) {}
          }, 260);
        }, LAND);
      }, FLY + TAIL_LAG);
    }, T + 60);
  }

  /* ───────────── 本来就在八卦位：只有「被选中」这一下 ─────────────
     它已经在席上了，没有「从别处来」这回事 —— 所以不藏卦位、不发车、
     也不动它自己的透明度（它还在呼吸，一动就是「卦位没了」）。
     只剩三件：光罩下来、波纹推出去一次、收回来；收回来的那一拍翻色。
     颜色按到这一刻才放，而翻色是一次整体重画 ——
     重卦那一格与八卦这一位在同一帧换色，天然同步，不会一个先一个后。 */

  /* 「在位」不等结果：数据说它开始跑了，那就演。
     它本来就在八卦位上、本来就在跑 —— 这一段只是叠一层光，
     不翻色、不按色、不重画（重画刚由 update 做完），波纹取的就是它自己的运行蓝。
     结果稍后点到来时，这几位已经记进 SPOT_SEEN，api.spot 会跳过，不会演两遍。 */
  function wakeSeated(ids){
    var any = false;
    for (var i = 0; i < ids.length; i++){
      var id = String(ids[i]);
      if (SPOT_SEEN[id]) continue;              /* 这一轮已经演过了（结果先到那种） */
      if (SEATED_BEFORE[id] !== 1) continue;    /* 不在八卦位：那是赴位，交给结果 */
      var g = spotGeomOf(id);
      if (!g || !g.gua) continue;               /* 卦位这一帧还没画出来：先不演 */
      SPOT_SEEN[id] = 1;
      if (!SPOT_AT[id]) SPOT_AT[id] = Date.now();
      WAKING_IDS[id] = 1;
      any = true;
      playSpot(g);
    }
    /* 真要开演了，扫描到这一刻才收 —— 与 spotRun 同一条规矩 */
    if (any) settleScan();
  }
  function seqSeatedPick(c){
    var token = c.token, group = c.group, color = c.color;
    var px = c.px, py = c.py;
    var T2 = 1180;            /* 比传送那一段短：不用留出飞的时间 */
    var k1 = .46, k2 = .56;
    var hole = 54;
    var soft = tintTo(color, .16);

    /* 别处压下：洞开在卦位上，这一位就自然成为全盘唯一还「实」的地方 */
    var veil = document.createElementNS(NSVG, 'path');
    veil.setAttribute('d',
      'M-20,-20 H1060 V860 H-20 Z ' +
      'M' + (px + hole) + ',' + py +
      ' a' + hole + ',' + hole + ' 0 1,0 ' + (-2 * hole) + ',0' +
      ' a' + hole + ',' + hole + ' 0 1,0 ' + (2 * hole) + ',0 Z');
    veil.setAttribute('fill', 'var(--bg)');
    veil.setAttribute('fill-rule', 'evenodd');
    veil.setAttribute('opacity', '0');
    group.appendChild(veil);
    spotRunAnim(veil, [
      { opacity: 0,  offset: 0,   easing: 'cubic-bezier(.2,.7,.3,1)' },
      { opacity: .58, offset: k1, easing: 'linear' },
      { opacity: .58, offset: k2, easing: 'cubic-bezier(.45,0,.7,1)' },
      { opacity: 0,  offset: 1 },
    ], { duration: T2, fill: 'forwards' });

    /* 波纹：与派发那一段同一条曲线 —— 快扩、慢漂、快收，全 linear */
    var wave = spotCircle(px, py, 11, soft, 3, 0);
    group.appendChild(wave);
    spotRunAnim(wave, [
      { r: '11px', strokeWidth: '3px',    opacity: 0,   offset: 0,   easing: 'linear' },
      { r: '29px', strokeWidth: '1.9px',  opacity: .6,  offset: .06, easing: 'linear' },
      { r: '35px', strokeWidth: '1.15px', opacity: .48, offset: .13, easing: 'linear' },
      { r: '54px', strokeWidth: '0.55px', opacity: .38, offset: .87, easing: 'linear' },
      { r: '2px',  strokeWidth: '0.3px',  opacity: 0,   offset: .97, easing: 'linear' },
      { r: '2px',  strokeWidth: '0.3px',  opacity: 0,   offset: 1 },
    ], { duration: T2, fill: 'forwards' });

    var wave2 = spotCircle(px, py, 8, soft, 1.8, 0);
    group.appendChild(wave2);
    spotRunAnim(wave2, [
      { r: '8px',  strokeWidth: '1.8px',  opacity: 0,   offset: 0,   easing: 'linear' },
      { r: '20px', strokeWidth: '1.05px', opacity: .24, offset: .06, easing: 'linear' },
      { r: '24px', strokeWidth: '0.65px', opacity: .18, offset: .13, easing: 'linear' },
      { r: '40px', strokeWidth: '0.3px',  opacity: .09, offset: .87, easing: 'linear' },
      { r: '2px',  strokeWidth: '0.25px', opacity: 0,   offset: .97, easing: 'linear' },
      { r: '2px',  strokeWidth: '0.25px', opacity: 0,   offset: 1 },
    ], { duration: T2, delay: 140, fill: 'forwards' });

    var haze = spotCircle(px, py, 4, color, 0, 0);
    haze.setAttribute('fill', color);
    haze.setAttribute('filter', 'blur(2.5px) saturate(.9)');
    group.appendChild(haze);
    spotRunAnim(haze, [
      { r: '4px',  opacity: .24, offset: 0,   easing: 'cubic-bezier(.2,.62,.32,1)' },
      { r: '13px', opacity: .14, offset: .35, easing: 'linear' },
      { r: '22px', opacity: 0,   offset: 1 },
    ], { duration: 300, fill: 'forwards' });

    setTimeout(function(){
      /* 这一位演完了：不用翻色（数据里它本来就是运行蓝，盘上画的也是蓝），
         只把这段临时层收干净、把窗口的账结掉。 */
      var gid = (c.g && c.g.id != null) ? String(c.g.id) : '';
      if (token !== SPOT_TOKEN || !spotEl) return;
      try { if (c.guaEl) c.guaEl.classList.remove('is-hidden'); } catch (error) {}
      setTimeout(function(){
        if (token !== SPOT_TOKEN || !spotEl) return;
        try { group.remove(); } catch (error) {}
        /* 这一位演完了：派发窗口可以关了（前面还压着别的就再等等） */
        if (gid) delete WAKING_IDS[gid];
        try { closeDispatchWindow(); } catch (error) {}
      }, 240);
    }, T2);
  }

  /* ───────────── 派发结果回来 ─────────────
     动画已经由数据起手了（update → flyTo / wakeSeated），这里不再点名演谁。
     只做两件收尾的事：
       ① 扫描归这一轮管（数据要是没动，也别让它一直扫下去）；
       ② 给窗口一个上限 —— 结果点到的那几位要是压根没演（没上盘、或状态没跃迁），
          这一轮不能永远悬着，否则往后新冒出来的会话都会被当成「刚派的」。 */
  api.spot = function(ids, opts2){
    if (opts.settingsMode || !diskEl) return;
    SPOT_OWNS_SCAN = true;
    setTimeout(function(){
      var stillActing = false;
      for (var k in ACTING){ stillActing = true; break; }
      if (!stillActing && !FLYING){
        try { closeDispatchWindow(); } catch (error) {}
        try { settleScan(); } catch (error) {}
      }
    }, 3200);
  };

  /* 派不成：太极外圈红闪几下 */
  api.failFlash = function(ms){
    try { scanLayer(); } catch (error) { console.error('workbench: scan layer failed', error); }
    wbEl.classList.remove('is-fail');
    void wbEl.offsetWidth;
    wbEl.classList.add('is-fail');
    setTimeout(function(){ wbEl.classList.remove('is-fail'); }, ms || 2400);
  };

  api.destroy = function(){
    destroyed = true;
    /* 走之前把这一段转的账结掉，再记下太极的钟 —— 不结的话，
       从上次重建到离开这段时间就白转了，回来会退回去（退到 0 就是初始位）。 */
    try {
      /* 先取太极的钟，再结账：结账会落一次盘，顺序反了写进去的是旧的钟 */
      if (diskEl && diskEl.getCurrentTime) SMIL_T = diskEl.getCurrentTime() || 0;
      settlePhase(nowClock());
      PHASE.since = null;
      savePhase(PHASE.acc, true);
    } catch (error) {}
    try { clearTimeout(probeTimer); } catch (error) {}
    try { if (refineTimer) clearInterval(refineTimer); } catch (error) {}
    /* 派发扫描也是一支 interval（scanTimer）：演到一半切走面板，不在这里收掉，
       它就会一直转下去 —— 每 SCAN_CYCLE 一次、对着已清空的 shadow 操作，
       而且每进一次面板多一支。这是「越用越慢」的来源之一。 */
    try { if (scanTimer) { clearInterval(scanTimer); scanTimer = 0; } } catch (error) {}
    try { SCAN_LOCK = 0; SCAN_SETTLING = 0; SCAN_ROUND_AT = 0; } catch (error) {}
    try { if (spotTimer) clearTimeout(spotTimer); } catch (error) {}
    try { SPOT_TOKEN += 1; SPOT_Q = []; SPOT_SEEN = {}; } catch (error) {}
    try { WORK_WANT = false; workRelease(); } catch (error) {}
    try { clearTimeout(saveTimer); } catch (error) {}
    try { clearTimeout(previewTimer); } catch (error) {}
    try {
      if (launchAnims && launchAnims.length){
        for (var la = 0; la < launchAnims.length; la++){
          try { launchAnims[la].cancel(); } catch (error) {}
        }
        launchAnims = [];
      }
    } catch (error) {}
    try { document.removeEventListener('keydown', onDocKey); } catch (error) {}
    try { window.removeEventListener('dsh-wb-pins', onPinsChanged); } catch (error) {}
    try { if (sdkDisk && typeof sdkDisk.destroy === 'function') sdkDisk.destroy(); } catch (error) {}
    try { if (ro) ro.disconnect(); } catch (error) {}
    try { shadow.innerHTML = ''; } catch (error) {}
  };
  api.root = wbEl;

  /* 面板变窄：收回四方文案，画布收到盘缘 */
  var ro = new ResizeObserver(function(){
    try { fitScanLayer(); } catch (error) {}
    var w = diskEl.getBoundingClientRect().width;
    var narrow = w > 0 && w < 560;
    wbEl.classList.toggle('compact', narrow);
    diskEl.setAttribute('viewBox', narrow ? '200 100 680 680' : '0 0 1040 840');
  });
  ro.observe(diskEl);

  return api;
  }

  return { mountDisk: mountDisk };
});
