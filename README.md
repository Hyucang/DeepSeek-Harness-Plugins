# DeepSeek Harness 本地插件合集

这里是我为 DeepSeek Harness（DSH）做的一组本地插件，每个子目录是一个独立的插件包。代码里只放通用默认值和功能，**个人配置不放在这个仓库里**：路径、派发规矩、别名、工作区归属等放在本机 DSH profile 的 `cordis.patch.yml` 或私人配置仓库里。

## 插件列表

| 目录 | 名称 | 作用 |
|---|---|---|
| `workbench` | 八卦盘 | 把 DSH 的所有会话摊在一张八卦盘上看：运行、待确认、未读一目了然；中心太极负责派发、精炼、派发规矩和派发记录；盘内空白双击弹功能入口卡，盘外留白双击搜会话。 |
| `compaction-zh` | 压缩模板 | 用可配置的中文模板替换官方压缩摘要指令，失败自动回退官方模板。 |
| `global-memory` | 全局记忆 | 把笔记软件里的长期规矩注入系统提示词；默认读 DSH 数据目录，可在设置页选目录。 |
| `persona-library` | 人格库 | 多套人格共用一份库，按会话选择，切换即时生效。 |
| `three-head-six-arms` | 三头六臂 | 管理 MCP 服务器、技能、工具的开关与调用情况，支持全局和当前会话两套入口。 |
| `session-archive` | 棋盘 | 把会话整理成交接书存档，分册归类，读全文或一键接档新建会话。 |
| `media-shelf` | 素材架 | 给输入框加「素材」按钮，浏览指定目录并把文件以路径引用插入草稿。 |
| `task-panel` | 任务面板 | 单列任务看板：完成勾选、拖拽排序、优先级、备注、搜索与快捷键。 |
| `task-usage-panel` | 任务面板与 Token 统计 | 任务清单加按天、按模型、按会话的 Token 用量统计（早期版本）。 |
| `attention-alert` | 提醒 | 任务结束、等待授权或等待选择时播放提示音并发系统通知。 |
| `image-anchor` | 图片锚点 | 粘贴或拖入图片时自动在草稿里留下「图N」标记，并保留图片副本。 |
| `step-guard` | 步数管家 | 发现重复调用、连续空转、绕道命令改文件时，在结果后补一句提醒。 |
| `step-trim` | 结果裁剪 | 过大的工具结果在进入对话记录前只留头尾，并说明省略了多少。 |
| `sidebar-panels` | 侧边栏面板 | 调整侧边栏面板顺序，决定哪些面板收进「更多」。 |
| `workspace-enhance` | 工作区增强 | 给「小任务」工作区加每个会话独立文件夹、目录定位、彻底删除会话。 |
| `quick-restart` | 一键重启 DSH | 标题栏菜单加一个循环箭头按钮，点一下重启整个 DSH（Windows 桌面版）。 |
| `pwsh-desc` | 改写 pwsh 描述 | 改写 pwsh 工具描述，把读写文件引导到 read/edit/glob/grep 工具。 |
| `session-dispatch` | 会话调度台（旧） | 已并入 `workbench` 的派发功能，**不再加载**，目录留作历史参考。 |

## 安装

每个子目录都是独立的插件包，需要**逐个安装**，不能把整个仓库当成一个包安装。

1. 先安装 DSH（桌面版）。
2. 在 DSH 的插件页面里选择「添加本地目录」，或者用 DSH 插件命令安装对应子目录，例如：

   ```powershell
   dsh plugin install <路径>\DeepSeek-Harness-Plugins\workbench
   ```

3. 按 DSH 提示重启或刷新使插件生效。

> 这些插件目前都还是本地私有包（包名 `@local/...`、`private: true`），没有发布到 npm，请不要按包名从 npm 安装。

## 需要自己配置的插件

不配置也有合理的默认行为，但想用自己的目录时，在 `~/.dsh/profiles/<profile>/cordis.patch.yml` 里按插件 id 覆盖：

| 插件 | 配置项 | 说明 |
|---|---|---|
| 八卦盘 `workbench` | `dispatchWorkspacePath` | 派发用的工作区（放自己的 `rules.md`、派发记录等）；默认 `~/.dsh/workbench/dispatch` |
| 八卦盘 `workbench` | `quadWorkspaces` | 工作区归到四象的默认规则，例如 `{ zhu: [小任务], qing: [插件], su: [JJ] }`；没配的归玄武 |
| 素材架 `media-shelf` | `roots` | 素材根目录列表；默认留空，可在面板里直接选文件夹 |
| 全局记忆 `global-memory` | `dir` | 记忆目录；默认 `~/.dsh/global-memory/memory`，也可在设置页选文件夹 |
| 工作区增强 `workspace-enhance` | `smallTaskRoot` | 小任务工作区根目录；默认 `~/DeepSeek工作区/小任务` |

其他插件一般不需要额外路径配置；详细说明见各子目录的 `README.md`。

## 数据与个人配置

- 运行数据默认放在 `~/.dsh/` 下的各插件目录。
- 个人配置、派发规矩、别名单、个人工作区映射不放进本仓库。
- 不要把 API key、token 等密钥写进任何插件文件或提交到本仓库。
