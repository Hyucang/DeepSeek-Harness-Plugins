# 压缩模板（compaction-zh）

把 DSH 压缩摘要的**指令文本**换成中文模板。压缩什么时候发生、压缩多少、留多少最近消息，全都还是官方那套，本插件不碰。

## 它解决什么

官方模板是英文的、只有 8 节，长会话压缩之后容易丢掉两样东西：

- 用户早期定的规矩（"别用 pnpm""不要动 X 目录"）——压缩后没人记得；
- 试过又放弃的路线——模型换个姿势再踩一次同样的坑。

本插件换成按话题分段的**记忆索引**：同一个问题的连续十几轮合并成一段，用户的话尽量留原话，AI 的回复压成一到两行结论（细节交给后面的节，不在段内重复）。另加四节兜底：硬性约束（逐字引原话）、产物与文件、错误与修复、走过的弯路、关键上下文。

## 安装

```bash
node install.mjs
```

它会改三处，每处都留 `.bak` 备份：

1. profile 预设里，在每个 `compaction-basic` 条目**后面紧跟一条** `compaction-zh-preset`（官方那条原样不动，见下方「为什么是旁挂」）；
2. profile 的 `cordis.patch.yml` —— 在每个预设的 `compaction-basic` 后面旁挂一条本插件，并在顶层插入一条配置页宿主 `compaction-zh`（配置表单和它背后的那份值都靠这条存在）；
3. profile 的 `package.json` 加 `link:` 依赖、把它列进 `dsh.profile.bundles`，并跑 `pnpm install --offline`。

然后重载 DSH。默认改 `desktop` profile，要改别的加 `--profile web`。

## 配置

两个入口，同一张表单、同一份值：

- **设置** 页左侧列表里的「压缩模板」一节（主入口）；
- **侧栏「插件」→ 已安装插件 → 压缩模板** 的详情页。

表单里可以开关、选语言、**切换 / 新建 / 改名 / 编辑模板**、收集压缩纪要、回退、记用量、启动提示，改完点保存即时生效，不用重启。

面板下半部分是**最近的压缩纪要**：每次压缩成功后，纪要正文存一份到 `~/.dsh/compaction-zh/summaries/`，最近 10 条同时列在界面里，点一下展开看正文。

也可以在 profile 的 `cordis.patch.yml` 里写 `compaction-zh` 条目的 `config` 作为基底值，界面改过以界面为准。

| 配置项 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 关掉就完全走官方实现 |
| `templates` | 一条「记忆索引」 | 模板库，每条有 `id` / `name` / `text`。其他模板在界面里新建；预设条目里也可写，写了就以预设这份为准 |
| `activeTemplate` | `general` | 当前用哪个模板。预设条目里写了，就由该预设自己说了算 |
| `collect` | `true` | 收集每次压缩的纪要（写文件 + 列在界面里） |
| `collected` | 空 | 插件自己写的最近若干条纪要，界面只读 |
| `instances` | 空 | 插件自己写的「各预设用哪条模板」，界面只读（模板下拉下面那行字） |
| `templateFile` | 空 | 想用外部文件时填，相对插件目录或绝对路径 |
| `extraSections` | 空 | 追加节，插在「规则：」之前，不破坏主结构（只在配置文件里写） |
| `fallbackToOfficial` | `true` | 摘要报错/被截断/输出为空时，回退官方模板再试一次 |
| `log` | `true` | 每次压缩记一行用量到 `~/.dsh/compaction-zh/log.jsonl` |
| `verbose` | `true` | 启动时把诊断行（entryId、namespace、是否接管、模板名与来源）写进 `log.jsonl`，排查用 |

## 每个预设各用一个模板

模板正文只在顶层那一份模板库里维护，预设只负责「选哪一条」：

```yaml
# 顶层：模板库 + 默认选哪条
- id: compaction-zh
  name: "@local/compaction-zh"
  config:
    templates:
      - id: general
        name: 通用记忆索引
        text: |
          ……（正文只在这里维护一份）
      - id: video
        name: 视频项目
        text: |
          ……（另写的正文）
    activeTemplate: general

# 预设里：只加一行，指到上面那条模板的 id
- id: compaction-zh-preset
  name: '@local/compaction-zh'
  config:
    activeTemplate: video
```

规则：

- 预设条目写了 `activeTemplate`，这个预设就用它，忽略顶层那个；
- 预设条目没写，就用顶层设置页里选的那条；
- 预设条目也可以自己写 `templates`，写了整个模板库都换成本预设的（可选，一般不这么用）；
- `enabled` / `collect` / `fallbackToOfficial` / `log` / `verbose` / `maxTokens` 等其余字段**仍然以顶层为准**；
- 指到不存在的模板 id 不会报错：回落到模板库第一条，并写一行 `template-fallback` 日志、打一条 warn。

> **注意**：预设里指定过模板时，在设置页里换模板对它**不生效** —— 设置页只有顶层那一份值，预设里的 `activeTemplate` 优先级更高。要让那个预设跟着设置页走，就把预设里那行删掉。
>
> 启动诊断行（`log.jsonl` 里的 `boot` / `ready`）带 `template`（模板名）、`templateId`、`templateSource`（`preset` = 预设自己选的，`shared` = 跟顶层走），排查时看这三项。

### 设置页会显示「这个模板被哪个预设用」

模板下拉框下面那行字就是它：**使用这个模板的预设：全能工作助理**。

数据来源是 profile 里各预设条目的静态声明（宿主 `configEditor.entries()`）：读出每个预设的 `config.name`（中文名）和它 `plugins` 里本插件那一行的 `activeTemplate`，由 profile 顶层那条实例每 5 秒同步进设置页。所以：

- 改了预设配置要**重启 DSH** 才生效（跟配置本身一样）；
- 预设没单独指定模板时，它算「跟顶层走」，会显示在顶层当前选中那条模板下面；
- 预设里把本插件那一行删掉，它就不会再出现在展示里（下次同步时自动消失）；
- 读不到声明时推空表，界面显示「还没取到各预设用哪个模板，几秒后会自动刷新」，不会留旧信息。


### 会话级压缩设置（每个会话各管各的）

输入框右侧有个「压缩」按钮，点开的浮层里可以给**当前会话**单独设三样：模板、触发线、保留线。优先级：**会话指定 → 预设指定 → 全局默认 → 官方默认**。

- 模板下拉的「默认（xx）」= 不覆盖，跟预设/全局走；选具体某条 = 只在这个会话用。
- 触发线 / 保留线填 0 到 1 之间的小数（例如 0.8、0.16），留空 = 用默认；保留线必须小于触发线。
- 「恢复默认」清掉这个会话的全部覆盖。
- 改动存成会话日志里一条 `plugin:compaction-zh/session` 事件（只追加），投影折叠它；重启恢复、fork 都跟着走，只影响下一次压缩。
- 诊断日志（`mode:"template"`）多了 `sessionId`、`templateSource`（`session` = 会话自己选的）和本次生效的 `thresholdRatio` / `retainRatio`。

- 会话级设置靠会话日志里的 `plugin:compaction-zh/session` 事件保存：**必须走官方 `@deepseek-ai/dsh-session-store` 的 `appendPluginRecord` 写**（它会给事件打 `ignorable: true`）。外部插件若直接 `session.append` 裸追加未知事件，会话下次启动会被判坏、打不开（「unknown to this harness and not marked ignorable」）。拿不到 `appendPluginRecord` 时插件拒绝写入并返回 503，绝不裸写。

> 主入口在**左侧边栏的「压缩模板」面板**，分三页：**模板管理**（默认页：双击模板看全文并编辑，右键设为默认/编辑/删除）、**收集**（按产出它的模板名分组，组内新的在前；双击一条压缩纪要查看全文并修改，旧纪要没记模板归「未记录模板」组）、**设置**（开关项与外部模板文件）。设置页里不再放入口，插件页里保留一份次要入口。

## 改模板

两条路都行：

- 设置 → 压缩模板 → 选模板 → 直接改正文 → 保存（推荐，下次压缩生效）；
- 直接编辑 `templates/compact-zh.md`。只要界面里没改过「记忆索引」这份正文，它就跟着文件走（按修改时间判断），不用重新挂载。
- 其他模板一律走「模板管理 → 新建模板」：正文存在配置里，不跟文件。

**自带模板只有一条**：`general`「记忆索引」（`templates/compact-zh.md`），通用的按话题分段记忆索引，默认用它。

另外插件仓库里放了一份 **「固定任务」模板的正文底稿** `templates/fixed-task.md`（不自动加载）：流程固定、按文件或技能重复执行的任务用，只记「执行依据（文件/技能 + 位置）」「碰到的问题（已写回依据的只留现象+指向）」「现场口径与例外」「产物与位置」四节，不抄依据内容、不按话题分段。它已经作为普通模板加进模板库（id `fixed-task`），在会话浮层里选它、触发线可调低即可。

## 怎么确认生效

两个地方看：

- 日志 `~/.dsh/compaction-zh/log.jsonl`：`mode: "template"` 表示走了中文模板，`mode: "fallback"` 表示回退了官方并记了原因；
- 压缩后的会话里，摘要正文应该是中文的「## 记忆索引」。

## 实现方式（维护时看）

官方 `BasicCompactionEngine.summarize()` 是唯一留出的子类钩子，但它的实现把指令文本写死在函数内部、不接受参数。所以"只改模板"必须自带一次 `ctx.llm.stream()` 调用。

这里不去继承类，也不 import 任何官方包：

- 引擎注册为 cordis 服务 `compaction`，插件等它就绪后替换实例上的 `summarize`；
- 引擎的 `regionDependencies()` 是 `this.summarize(...)` 动态取值，所以换实例属性就生效，区间事务、缩短校验、`compaction/summary` 事件落库全都还是官方的；
- 请求只用 `ctx.llm.stream()` 这个公开服务，chunk 协议自己收——升级官方包不会因为导出结构变化而崩。

**为什么是旁挂，不是替换**：`compaction` 这个服务是官方引擎实例在自己构造函数里 `super(ctx, 'compaction')` 注册的。把预设里 `compaction-basic` 那一行换成别的插件，组内就没人提供 `compaction` 服务了——`command-compact`、`tool-result-pruner` 和主循环全部注入失败，整个预设 setup 失败。DSH 对 setup 失败的收尾是 `emit session/disposed`，现象就是：那条会话一打开就从侧栏消失、标题回落成 `session-xxxx`、输入框「会话不可用」，重启后又出现。所以官方那行必须留着，本插件排在它后面，只换 `summarize` 一个方法。

**为什么 apply 不能返回对象**：cordis 的 fiber 把插件返回值当 effect 处理，函数是 disposer、`null`/`undefined` 是空，普通对象走完所有分支都不匹配，直接 `throw new TypeError('Invalid effect')`。这个错抛在 apply 返回之后的框架层，apply 里的 try/catch 包不住，一样能把整个预设拖下水。所以 `apply` 只写日志、不返回状态对象（`test.mjs` 专门有一条用例盯着这个）。

**为什么是两个条目**：`compaction` 服务在 agent-preset 里被隔离（`isolate.compaction`），接管压缩的实例必须挂在预设内部；而设置表单只服务 profile 顶层条目，preset 内部的条目不会出现在设置数据里。所以顶层那个 `compaction-zh` 条目只提供配置页，preset 内的实例通过宿主 `settings.describe()` 读同一份值——配置一处改，两边都生效。

带来的好处：`package.json` 里没有任何 `@deepseek-ai/*` 依赖，不用装官方包，也不受 rc 版本签名变化影响。

## 升级官方包之后

```bash
node test.mjs
```

16 条用例覆盖接线方式：方法是否还能被替换、返回形状是否还合法、失败是否回退、取消是否透传、界面配置是否优先。任何一条挂了，说明官方改了接口，对着报错那一条改 `index.js` 即可。

## 已知边界

- 摘要存进会话时，外面包的那句英文前言（"这是一份自动生成的检查点……"）由官方的 `frameSummary()` 生成，插件够不到。所以是"中文正文 + 英文外壳"，外壳只给模型看。
- `maxTokens` 取引擎顶层的配置值。如果哪天用了模型级 `modelPolicies` 单独设上限，本插件不会跟着变。
- 官方 `compaction-basic` 一直在跑，本插件只是旁挂在它后面换 `summarize`。要恢复就 `node install.mjs --uninstall`，它会摘掉旁挂条目、把 `compaction-basic` 的名字确认回官方。
- 组合包列表里会多一个「压缩模板」，它自己不接管压缩，关掉它只会让配置页消失，压缩仍是中文模板。要完全恢复用卸载命令。
- 预设内的上下文没有声明 `llm` 服务，**直接读 `ctx.llm` 会抛 `cannot get property "llm" without inject`**（2026-12-11 实测踩过，表现为回退官方模板）。插件已改成用 `ctx.get('llm')` 取；以后自己加代码也别直接读服务属性。

## 卸载

```bash
node install.mjs --uninstall
```
