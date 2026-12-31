/* workbench 最小自测：语法 + 几条最容易在改动中悄悄弄坏的约束。
   不跑 DOM，只做静态检查。用法：node test.mjs */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, p), 'utf8');

let failed = 0;
function ok(cond, msg){
  if (cond) { console.log('ok   ' + msg); }
  else { failed++; console.error('FAIL ' + msg); }
}

/* 1. 两个前端文件的语法（CJS/脚本，可被 vm 编译） */
for (const f of ['view/disk.js', 'client.js']){
  try { new vm.Script(read(f), { filename: f }); ok(true, 'syntax ' + f); }
  catch (error) { ok(false, 'syntax ' + f + ' :: ' + error.message); }
}

/* 2. 功能入口卡的关键约束 */
const disk = read('view/disk.js');
ok(/function zjOpen\(\)/.test(disk), '入口卡：zjOpen 存在');
ok(/function zjClose\(\)/.test(disk), '入口卡：zjClose 存在');
ok(/if \(hitOf\(event\.target\)\) return;\s*\n\s*if \(inDisk\(event\)\)\{ zjOpen\(\); return; \}/.test(disk),
   '入口卡：盘内空白弹入口卡，盘外留白弹搜会话');
ok(/#disk,#disk \*\{-webkit-user-select:none/.test(disk), '盘面文字不可选中');
ok(/kind: 'entry', id: id/.test(disk), '入口卡：点击走 entry 出口（与单击已挂支一致）');
ok(/if \(zjIsOpen\(\)\)\{ zjClose\(\); return; \}/.test(disk), '入口卡：Esc 可关');
ok(/data-zj="/.test(disk) && /zj-row/.test(disk), '入口卡：行带 data-zj 与样式');

/* 3. 版本号 */
const pkg = JSON.parse(read('package.json'));
ok(/^2\.9\.\d+$/.test(pkg.version), 'package.json 版本 2.9.x（现 ' + pkg.version + '）');

/* 4. 派发：只报路不答话、临时工作区收尾、残留清理 */
try {
  execFileSync(process.execPath, ['--check', 'dispatch.js'], { cwd: here, stdio: 'pipe' });
  ok(true, 'syntax dispatch.js');
} catch (error) {
  ok(false, 'syntax dispatch.js :: ' + String((error && error.stderr) || (error && error.message) || error));
}

const dispatch = read('dispatch.js');
ok(/async function ensureDispatched\(result, text, images, token, rows, keep\)/.test(dispatch), '派发：模型回复先过回执校验');
ok(/const result = await ensureDispatched\(ran, rest, images, token, rows, keep\)/.test(dispatch), '派发：校验接在 runOnce 之后');
ok(!/async function createWithText/.test(dispatch), '派发：兜底新建已移除');
ok(/DISPATCH_REPLY = \/\^\(已派给\|找不到匹配的会话\)\//.test(dispatch), '派发：模型只认已派给或找不到');
ok(/绝不新建会话/.test(dispatch) && /派发规矩里要求新建的条目以本条为准/.test(dispatch), '派发：重试硬规写死不新建');
ok(/notFound: result\.notFound === true && targets\.length === 0/.test(dispatch), '派发：接口返回未找到标记');
ok(!/__dpRound/.test(dispatch), '派发：新建会话的选项全局变量已移除');
ok(/function historicalRoute\(rows, text\)/.test(dispatch), '派发：历史固定词路由存在');
ok(/const past = historicalRoute\(rows, block\)/.test(dispatch), '派发：历史路由接在确定性路由之后');
ok(/function phrasesOf\(snapshot\)/.test(dispatch), '派发：从会话内容自动学固定词');
ok(/const byPhrase = rows\.filter/.test(dispatch), '派发：固定词命中确定性路由');
ok(/if \(handle\.created !== true \|\| handle\.keep === true\) return/.test(dispatch), '派发：临时工作区只收自己建的，保留态不收');
ok(/async function sweepDispatchWorkspace\(\)/.test(dispatch), '派发：残留工作区清理函数存在');
ok(/route\('\/dispatcher\/sweep-workspace'/.test(dispatch), '派发：清理路由已注册');

const preset = read('cordis.patch.yml');
ok(/do not reply with content/.test(preset), '预设：禁止对闲聊作答');

/* 5. 设置盘：自动回盘开关 */
const clientSrc = read('client.js');
ok(/data-zautoreturn/.test(disk), '设置盘：自动回盘开关存在');
ok(/if \(typeof p\.autoReturn === 'boolean'\) o\.autoReturn = p\.autoReturn/.test(disk), '设置盘：自动回盘已登记白名单');
ok(/saved\.autoReturn === false\) return Infinity/.test(clientSrc), '回盘：关掉后不再自动切回');

/* 6. 会话搜索：全部会话 + 列表内滚动 */
ok(/var SEARCH_ROWS = null/.test(disk), '搜索：全量会话入口存在');
ok(/list = SEARCH_ROWS \|\| DATA\.sessions/.test(disk), '搜索：优先用全量会话');
ok(/for \(var i = 0; i < all\.length; i\+\+\)/.test(disk), '搜索：不再截断九条');
ok(/min\(46vh, 320px\)/.test(disk), '搜索：列表高度固定可滚');
ok(/searchRows: props\.searchRows/.test(clientSrc), '搜索：盘同步收到全量会话');

/* 7. 经卦位上位的记忆：只增补，被顶者不闪回 */
ok(/saveSeatMem\(mergeMem\(seatMem\(\), fresh, aliveNow\)\)/.test(disk), '上位：座位记忆只增补不覆盖');
ok(/if \(blocked\(x\)\) return;\s*\n\s*var home = mem\[String\(x\.id\)\];/.test(disk), '上位：原位用持久记忆，固定到被顶');
ok(/out\.forEach\(function\(x\)\{\s*\n\s*if \(blocked\(x\)\) return;/.test(disk), '上位：静者也占位，不让人抢');
ok(/var UP_RING = \["离", "坤", "兑", "乾", "坎", "艮", "震", "巽"\]/.test(disk), '上位：坐位与顶位按盘面顺时针');
ok(/delete mem\[victimId\]/.test(disk), '上位：被顶下位时删掉原位置记录');
ok(/function kickRing\(id\)/.test(disk), '设置盘：踢下八卦位入口存在');
ok(/data-zkick=/.test(disk), '设置盘：踢位按钮挂在经卦区');
ok(/clearInterval\(scanTimer\)/.test(disk), '卸载：扫描定时器已清理');
ok(/if \(destroyed\) return DATA\.sessions;/.test(disk), '卸载：不再重画');
ok(/entries\.slice\(0, 28\)/.test(clientSrc), '入口：二十八宿取满二十八个');
ok(/function fallSpot\(event\)/.test(disk), '设置盘：点歪也按落点认最近的支/格');
ok(/getAnimations \? olds\[oi\]\.getAnimations\(\)/.test(disk), '重画：换 DOM 前读走每圈实际相位');
ok(/times\.push\(ct - dms\)/.test(disk), '重画：相位 = currentTime − 旧延迟（不丢账）');
ok(/MOTION_TIMES && MOTION_TIMES\.length === rings\.length/.test(disk), '重画：暂停中的圈按实测相位拨');

/* 8. 状态栏黑点：不数已归档 */
ok(/const archivedIds = useMemo/.test(clientSrc), '状态栏：归档名单已接入');
ok(/if \(archivedIds\.has\(String\(row\.id\)\)\) continue;/.test(clientSrc), '状态栏：已归档不计入会话数');

/* 9. 右旁注入口：二十八宿悬停也变深 */
ok(/\.gloss\.is-link:hover \.g-s\{ opacity: 1; color: color-mix/.test(disk), '旁注：二十八宿悬停同样变深');

/* 10. 新版 DSH 接口：工具枚举与模型目录 */
ok(/typeof tools\.getAll === 'function'/.test(read('restrict.js')), '屏蔽工具：兼容新版 getAll');
ok(/service\('modelController'\)/.test(dispatch), '模型目录：改用 modelController.catalog()');

ok(/data-findgroup=/.test(disk), '搜会话：按工作区分组');
ok(/FIND_FOLD\[fkey\]/.test(disk), '搜会话：组标题可点折叠');
ok(/wsOrder: ws && order\.has\(ws\.id\)/.test(clientSrc), '搜会话：组序跟侧边栏');
ok(/function xiuSlots\(/.test(disk), '宿位入口：xiuSlots 存在');
ok(/data-xslotsel=/.test(disk), '宿位入口：设置盘用下拉框选功能');
ok(/class="xs-hit"/.test(disk), '宿位入口：星图中心有放大热区');
ok(/\.xiu \.xs\.entry \.star\{ filter: drop-shadow/.test(disk), '宿位入口：挂上的宿有辉光');
ok(/zhiWs: \{\}/.test(disk) && /function zhiSlots\(\)/.test(disk) && /settingsNow\(\)\.zhiWs/.test(disk), '十二支：工作区落点存在设置里（zhiWs）');
ok(/function placeZhiWorkspace\(name, idx\)/.test(disk) && /data-zzhiwsel=/.test(disk), '十二支：设置盘用下拉框选工作区');
ok(/kind: 'zhiws'/.test(disk) && /payload\.kind === 'zhiws'/.test(clientSrc) && /wsById\(payload\.id\)/.test(clientSrc), '十二支：主盘上左键新开会话、右键工作区菜单');
ok(/var ZHI_QUAD = \['xuan','xuan','qing','qing','qing','zhu','zhu','zhu','su','su','su','xuan'\]/.test(disk), '十二支：分属四象按传统（寅卯辰青龙、巳午未朱雀、申酉戌白虎、亥子丑玄武）');
ok(/function zhiColorVar\(zi\)\{ return 'var\(--s-' \+ \(ZHI_QUAD\[zi\] \|\| 'xuan'\) \+ '\)'; \}/.test(disk) && /\(ziHas \? ';fill:' \+ zhiColorVar\(zi\) : ''\)/.test(disk) && /\(zjHas \? ';fill:' \+ zhiColorVar\(zj\) : ''\)/.test(disk) && /\(ziHas \? ' style="stroke:' \+ zhiColorVar\(zi\)/.test(disk), '十二支：放了工作区的支按所属四象色上色');
ok(!/zhiColorNow|data-zzhicolor|data-zzhiin|data-zzhidef/.test(disk), '十二支：不再单独设色，颜色跟四象');
ok(/data-zquadsel=/.test(disk), '四象：设置盘用下拉框选工作区');
ok(/data-zxorgin=/.test(disk) && /function xsOriginSecNow/.test(disk), '星宿：回盘呼吸节奏可调');
ok(/xiuOrigin = /.test(disk), '星宿：从功能入口回盘标在对应宿');
ok(/data-zswitchin=/.test(disk) && /data-zbreathin=/.test(disk) && /data-zflyin=/.test(disk), '数字型设置：可手填');
ok(/inject: \['slots', 'locale', 'layout', 'uiWorkspace', 'sessions', 'shortcuts'\]/.test(clientSrc) && /ctx\.shortcuts\.register\(/.test(clientSrc) && /id: 'workbench\.open'/.test(clientSrc), '快捷键：同素材架写法注册回八卦盘');
ok(/'desktop:windows': \{ code: 'ArrowUp', modifiers: \['alt'\] \}/.test(clientSrc), '快捷键：Windows 桌面版默认 Alt+↑');
ok(!/zhiEntryMap|ZHI_ENTRY_ON|data-zshisel/.test(disk), '十二支：旧的功能入口存档与开关已移除');
ok(/dsh-wb-zhi-entries-v2/.test(disk) && /oldZhi/.test(disk), '十二支：旧入口表里的功能迁回星宿（清掉原来的 -2）');
ok(/SEAT_RING\[/.test(disk) && /!seatHasAny\(cu \+ cl\)/.test(disk), '六十四卦：先铺满本象 16 卦位，满了按爻找位');
ok(/data-zwbreathsec=/.test(disk) && /function waitBreathSecNow/.test(disk) && !/data-zbreathsec=/.test(disk) && !/function breathSecNow/.test(disk), '经卦区：只留候旨呼吸时长，运行呼吸时长设置与代码已删');
ok(/\.wb\.is-live \.gua\.wait\{ animation: waitBreathe var\(--wait-breath-dur, 2s\) ease-in-out infinite; \}/.test(disk) && /\.wb\.is-live \.g64 \.g64-y\.wait\{ animation: waitBreathe var\(--wait-breath-dur, 2s\)/.test(disk), '候旨呼吸：经卦与重卦都读 --wait-breath-dur（重卦按会话所在的爻呼吸）');
ok(/var CELL_KEY = "dsh-wb-cells-v2"/.test(disk), '六十四卦：换新席记忆键，老会话按新规则重排');
ok(/\.si-name\{\\n\s*font-family: \\"Source Han Serif CN\\", var\(--serif\);[^}]*font-weight: 700;[^}]*opacity: \.85;/.test(disk), '四象名：思源宋体 Bold（真实字重）、0.85 浓度');
ok(/\.zhi\{\\n\s*font-family: \\"Source Han Serif CN\\", var\(--serif\);[^}]*font-weight: 700;/.test(disk) && !/\.zhi\{[^}]*opacity:/.test(disk), '十二支：思源宋体 Bold、灰字、无额外透明度');
ok(/\.gloss \.g-t\{\\n[^}]*Source Han Serif CN[^}]*font-weight: 700/.test(disk) && /\.gloss \.g-s\{\\n[^}]*Source Han Serif CN/.test(disk), '旁注：六十四席/二十八宿等换思源宋体 Bold');
ok(/\.ws-t\{ font-family: \\"Source Han Serif CN\\", var\(--serif\); font-weight: 700/.test(disk), '盘外四字：换思源宋体 Bold');
ok(/\.dsh-wb-bar-home-label \{[^}]*Source Han Serif CN[^}]*font-weight: 700/.test(clientSrc), '底栏八卦盘：换宋体');
ok(/var REFINE_C_DEF = '#e43f25'/.test(disk) && /var rpal = \['#e43f25', '#C9882F', '#2E5A8A', '#35A87E'\]/.test(disk), '太极：精炼色默认朱红、预置 4 色');
ok(/taiji: \{ dur: 70, dir: -1 \}/.test(disk) && /return 5;/.test(disk) && /return 200;/.test(disk), '默认参数：太极 70、切换 5 秒、地支 200 秒');
ok(/FONT_NOTE = /.test(disk) && /思源宋体 CN Bold/.test(disk) && /SourceHanSerifCN-Bold\.otf/.test(disk), '设置盘标注盘面字体');
ok(/var DUR_DEF = \{ switchSec: 5, dotSize: 1\.3, flySpeed: 0\.3, breath: 0\.45, waitBreathSec: 2, xsOriginSec: 3, ringSpin: 200, ringDir: -1 \}/.test(disk), '默认参数：候旨呼吸 2 秒，其余对齐现行设置');
ok(/STATE_DEF = \{ live: '#6E97F0', wait: '#f29f21', unread: '#17C079', done: '#57534D' \}/.test(disk), '默认参数：四态色对齐现行设置');
ok(/\.seal\{[^}]*Source Han Serif CN[^}]*font-weight: 700/.test(disk), '易印：换思源宋体 Bold');
ok(/function cssVar\(/.test(disk) && /--wait-breath-dur/.test(disk) && !/applyBreath|resyncBreath|seatBreathe|--breath-dur/.test(disk), '呼吸：经卦/重卦运行中已无呼吸，候旨只靠 CSS 变量');
ok(!/\.wb\.is-live \.gua\.live\{\s*animation/.test(disk), '经卦位：运行中不再呼吸（只换色）');
ok(!/\.wb\.is-live \.g64\.live\{[^}]*animation/.test(disk), '六十四卦席：运行中不再呼吸');
ok(!/data-zpin=/.test(disk), '六十四卦：手动钉位入口已去掉');

/* 11. 子代理运行态：父会话卦位与状态栏都跟着侧边栏算运行中 */
ok(/function runningSubagentCount\(id, projections, byId, statuses\)/.test(clientSrc), '子代理：按父会话的子代理目录计数');
ok(/values\.subagentCatalog/.test(clientSrc), '子代理：读侧边栏同款 subagentCatalog');
ok(/useSessions\(\(state\) => state\.projectionsBySession\)/.test(clientSrc), '子代理：订阅会话投影');
ok(/runningSubagentCount\(row\.id, projections, byId, statuses\) > 0\) live \+= 1/.test(clientSrc), '状态栏：子代理在跑计入运行中');
ok(/isLive\(row, statuses, projections, byId\)/.test(clientSrc), '卦盘：子代理在跑算运行态');

/* 12. 派发只投已有会话：不新建；成功/找不到顶部居中弹窗；输入框选项去掉 */
const toolsSrc = read('tools.js');
ok(!/name: 'new_session'/.test(toolsSrc), '派发工具：new_session 已移除');
ok(/dispatch_to_session/.test(toolsSrc) && /dispatch_items/.test(toolsSrc), '派发工具：投递工具保留');
ok(!/new_session/.test(preset.split('preset-distiller')[0].split('keep:')[1] || ''), '派发预设：不保留 new_session');
ok(/NEVER create a new session/.test(preset) && /找不到匹配的会话/.test(preset), '派发预设：只派已有会话，找不到就回话');
ok(/【硬规】/.test(dispatch) && /任何「新建 \/ 新开」的条目都以此条为准/.test(dispatch), '派发提示：硬规压过规矩里的新建条');
ok(!/presetHint|permissionHint|modelHint|effortHint|dsh-wb-cz-pill/.test(clientSrc), '派发框：模式/权限/模型/思考选择项已移除');
ok(!/\/dispatcher\/options/.test(clientSrc), '派发框：不再拉选择项目录');
ok(/const showNotice = useCallback/.test(clientSrc) && /className: 'dsh-wb-notice is-'/.test(clientSrc), '派发弹窗：顶部结果提示存在');
ok(/top: 46px;\s*\n\s*left: 50%;/.test(clientSrc), '派发弹窗：窗口顶部横轴居中');
ok(/onNotice: showNotice/.test(clientSrc), '派发弹窗：派发与确认两条路都接通知');
ok(/const notFound = body\.notFound === true \|\| targets\.length === 0;/.test(clientSrc), '派发弹窗：找不到会话给提醒');
ok(/body\.needConfirm === true/.test(clientSrc), '派发框：多候选确认仍保留');

/* 13. 双击十二生肖区：主盘整圈环带不再当成可点物拦下双击 */
ok(/return opts\.settingsMode \? \{ kind: 'zhi', id: 'zhi', name: '地支', ids: \[\] \} : null;/.test(disk), '十二生肖：主盘环带不挡双击功能入口卡');

/* 14. 代码与个人配置分开：插件包不写死本机路径，个人路径由 profile 覆盖 */
ok(!/[A-Za-z]:[\\/]|DeepSeek工作区|DeepSeek插件|Users[\\/]Admin/.test(preset), '打包：cordis.patch.yml 不含本机路径');
ok(/function workbenchDataDir\(\)/.test(dispatch) && /join\(workbenchDataDir\(\), 'dispatch'\)/.test(dispatch), '派发：工作区有可移植默认目录');
ok(/join\(workbenchDataDir\(\), 'aliases\.json'\)/.test(dispatch), '派发：别名表默认在个人数据目录');
ok(/join\(dshHome, 'workbench', 'aliases\.json'\)/.test(toolsSrc), '派发工具：别名表默认同一个人数据目录');
ok(/按会话标题和最近内容判断/.test(dispatch) && !/「插件」工作区里/.test(dispatch), '派发规矩：默认规矩已改成通用版');
ok(!/小任务\$\//.test(clientSrc) && !/\[\\\/\]JJ/.test(clientSrc), '工作区四象：默认映射不写死个人工作区名');
ok(/path: '\/workbench\/config'/.test(read('index.js')), '工作区四象：配置由 Host 下发');

/* 15. 后台任务：灰卦位沿用运行中的充能→发射（灰色），八位优先级 */
ok(/function ringTier\(x\)/.test(disk) && /if \(rk === "unread"\) return 5;/.test(disk) && /if \(rk === "wait"\) return 4;/.test(disk) && /if \(rk === "live"\) return 3;/.test(disk) && /if \(x\.bg\) return 2;/.test(disk), '后台任务：八卦位优先级 未读>待确认>运行>有后台>普通');
ok(/victimTier/.test(disk) && /if \(xTier < victimTier\) return;/.test(disk), '后台任务：八位满了按档位顶位');
ok(/var SEAT_BG = \{\}/.test(disk) && /var bgAnim = !!\(SEAT_BG\[seat\.g\] && \(st === "stale" \|\| st === "done"\)\)/.test(disk) && /if \(st === "live" \|\| bgAnim\)\{/.test(disk), '后台动画：只灰卦位（普通跑完）且后台有任务时，整段照搬运行中动画');
ok(/var cMain = bgAnim \? 'var\(--g-stale\)' : 'var\(--live\)'/.test(disk) && /var cPart = bgAnim \? 'var\(--bgjob-part\)' : 'var\(--live3\)'/.test(disk) && /var cBar = bgAnim \? 'var\(--bgjob-deep\)' : 'var\(--brand\)'/.test(disk) && /--bgjob-part: color-mix\(in oklab, var\(--g-stale\) 55%, #fff\)/.test(disk) && /--bgjob-deep: color-mix\(in oklab, var\(--g-stale\) 72%, #000\)/.test(disk), '后台动画：颜色用跑完的灰，光条浅一档、三爻加深深一档');
ok(!/gua-bgframe|gua-bgflow|gua-bgglow|bgJobFlow|bgJobGlow|bgJobColor/.test(disk), '后台动画：旧的框、流光、柔光与专用颜色设置都已移除');
ok(/bg: \(x\.bg === 1/.test(disk), '后台动画：会话带 bg 标记');
ok(/jobs: bgJobCounts\(\)/.test(read('index.js')) && /registry\.events\.subscribe\(\{ owners: 'all' \}/.test(read('index.js')) && /!job\.attached/.test(read('index.js')), '后台动画：Host 从后台任务名单取标记（不含仍附着前台的）');
ok(/const nextJobs = \{\}/.test(clientSrc) && /sameJobs\(current\.jobs, nextJobs\)/.test(clientSrc) && /useActivity\(true\)/.test(clientSrc) && /bg: bgCount > 0 \? 1 : 0/.test(clientSrc), '后台动画：盘开着一直问、带 bg 下发给盘');
ok(/if \(x\.bg && x\.seat && x\.s === "done" && !x\.unread\) COUNT\.bg\+\+/.test(disk) && /COUNT\.live \+ COUNT\.wait \+ COUNT\.unread \+ COUNT\.bg/.test(disk) && /else if \(turnNow \|\| DATA\.ripple \|\| COUNT\.bg > 0\) diskEl\.unpauseAnimations\(\)/.test(disk), '后台动画：只有灰卦位带着后台任务时也把 SMIL 跑起来');
ok(/function xiuSlots\(/.test(disk) && !/zhiNow\[id\]/.test(disk), '星宿：功能落位只看星宿自己的表，不再理十二支');

/* 16. 四象↔64 卦位：旧席在别象时自动按本象重落；经卦位固定 */
ok(/function targetQuadOf\(x\)/.test(disk) && /var seatOk = false;/.test(disk) && /if \(home\[hx\]\[0\] === mup && home\[hx\]\[1\] === mlow\)\{ seatOk = true; break; \}/.test(disk), '四象：旧席在别象且该在本象的会话按本象重落位');
ok(/function targetQuadOf\(x\)/.test(disk) && /ZHI_QUAD\[zi\] \|\| ''/.test(disk) && /QX\[q\]\) return String\(q\)/.test(disk), '归属：小类工作区按所在十二支归四象，四象区是大类');
ok(/s2\.quad\[name\] = 'none'/.test(disk) && /delete s2\.zhiWs\[name\]/.test(disk), '归属：同一个工作区不能同时在四象区和十二支');
ok(/var inZhi = Object\.prototype\.hasOwnProperty\.call\(zhiMap, fwn\)/.test(disk) && /typeof zhiMap\[ws\.name\] === 'number'\) return 'none'/.test(clientSrc), '归属：挂在十二支的工作区不算四象区的大类');
ok(/var occ = \{\}/.test(disk) && /function freeYaoOf\(seat\)/.test(disk) && /!seatHasAny\(cu \+ cl\)/.test(disk) && /wsInSeat\[sk1\]\[wsName\]/.test(disk), '64卦：先铺满本象 16 卦位；满了按爻找空位、同工作区优先同卦位空爻');
ok(/id: key, up: up, low: low, yao: yaoIdx, s: st, pin: pin,/.test(disk) && /ycls = 'g64-y ' \+ yst/.test(disk) && /data-yao-id="/.test(disk) && /var occRec = byYao\[qy\] \|\| null;/.test(disk), '64卦：一条会话坐一爻，只染它那一爻、其余浅灰');
ok(/gr0\.mode = \(gr0\.members\.length <= gr0\.cap\) \? 'gua' : 'yao'/.test(disk) && /\(QMODE\[SX_OF\[upG\]\] \|\| 0\) <= 16/.test(disk) && /for \(var gy0 = 0; gy0 < 6; gy0\+\+\) byYao\[gy0\] = recs\[0\];/.test(disk), '64卦：本象 ≤16 条按卦位（整卦点亮），>16 条按爻（只染一爻）');
ok(/for \(var round = 0; round < gr2\.home\.length; round\+\+\)/.test(disk) && /if \(!emptySeat \|\| !donorSeat\) break;/.test(disk) && /for \(var yJ = 5; yJ >= 0; yJ--\)/.test(disk), '64卦：数量回落到 ≤16 时摊回空卦位');
ok(/seatPop\.addEventListener\('click'/.test(disk) && /seatPop\.addEventListener\('contextmenu'/.test(disk) && /p\.ids && p\.ids\.length > 1\) showSeatPop\(p, event\)/.test(disk) && /Array\.isArray\(payload\.ids\) && payload\.ids\.length > 1\) \{ setTip\(null\)/.test(clientSrc), '64卦：一个卦位多条会话时悬停弹标题浮窗，左键进会话、右键菜单');
ok(/var PIN_KEY = "dsh-wb-pins-v1"/.test(disk) && /function pinMem\(\)/.test(disk) && /var fixedMap = pinMem\(\)/.test(disk) && /if \(fixedMap\[holder\]\) continue;/.test(disk) && /if \(pinMem\(\)\[sid\]\) return;/.test(disk), '经卦位固定：固定位优先坐下、不参与让位、也踢不动');
ok(/id: 'workbench\.seat-pin'/.test(clientSrc) && /target: 'session'/.test(clientSrc) && /ctx\.inject\(\['contextMenus'\]/.test(clientSrc) && /dsh-wb-pins/.test(clientSrc) && /pinSeat: '固定到八卦位'/.test(clientSrc) && /unpinSeat: '解除固定'/.test(clientSrc), '经卦位固定：右键会话菜单里有固定/解除固定，盘收到事件重算');

console.log(failed ? ('\n' + failed + ' 项失败') : '\n全部通过');
process.exit(failed ? 1 : 0);
