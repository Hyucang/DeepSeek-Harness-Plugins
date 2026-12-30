# 插件需求箱

按插件随手记录功能想法、问题和优化点；每条记录可以直接发到会话让 AI 处理，也能让 AI 直接读取。

> 插件管理页和侧边栏显示的名字都是「插件需求箱」，来自 `locale/zh.json` 的 `meta.title`。
> 清单里各插件的中文名、描述和图标优先读各插件自己的 `locale/zh.json`、`icon.svg`（或 package.json 的 `icon` / `exports["./icon"]`），和插件管理页一致；没有才退回包名和默认图标。

## 界面

- 侧边栏入口「插件需求箱」。
- 首页：插件列表（自制 `@local/` 与外部第三方，官方核心 `@deepseek-ai/` 不列），带插件自己的图标；每个插件显示待处理条数，点进去看它的记录。
- 顶部固定「新想法」入口，记还没开工的插件点子；这个分组的类型是 **新插件 / 新想法 / 待办**（普通插件页是新功能 / 问题 / 优化），默认「新想法」。
- 点进插件后，顶部一个记录框（**回车保存 · Shift+回车换行 · 可直接粘贴或选择图片**），下面按状态分组列记录。
- 每条记录只有一个正文（普通正文字体）：点一下记录直接进入编辑（没有「编辑 / 收起」按钮）；回车保存、Shift+回车换行。
- 点**空白处**收起编辑；如果编辑区有没保存的修改，会弹窗问「要保存吗？」，可选 保存 / 不保存 / 取消。点别的记录也会做同样检查。
- 图片：加图会在**光标处插入 `［图N］` 标记**（和「图片锚点」同一写法），缩略图标「图N」；删图会移除对应标记，剩下的按正文出现顺序重排编号，图片顺序跟着重排。单张 ≤10MB，每条最多 12 张。
- 状态四档：待处理 / 处理中 / 已完成 / 不做。
- **默认会话按插件各自设置**：每个插件页里显示自己的「默认会话：…（点击更换）」。记录旁「发送」时，有默认会话直接发；没有就弹出会话选择（可在选择里设为默认 / 新建会话）。
- 「新建会话」= 把内容带进新建会话页面的输入框，工作区和预设在那个页面选；发送到已有会话时，文字（含 `［图N］` 标记）和图片按编号顺序一起发过去。
- 发送成功后记录自动标成「处理中」。

## 数据

- 默认目录：`~/.dsh/plugin-requests/`
  - `requests.json`：`{ version: 3, nextId, defaultSessions: { [插件id]: { sessionId, title, workspaceTitle } }, items: [...] }`
  - `images/`：附图文件（单独存，不塞进 JSON）。
- 记录字段：`id`、`pluginId`、`kind`（普通插件 `feature|bug|improve`；新想法分组 `new-plugin|new-idea|todo`）、`content`（唯一正文，可多行，含 `［图N］` 标记）、`images`（`[{ file, name, mediaType }]`，顺序即图号）、`status`（`todo|doing|done|dropped`）、`important`、`createdAt`、`updatedAt`、`doneAt`。
- 旧数据只有 `title` + `note` 时，读取会自动合并成 `content`；老记录有图但正文没标记时，会在末尾补上 `［图N］`。
- 个人数据不进本仓库；由私人配置仓库的备份脚本 `E:\DSH-gerenpeizhi\scripts\backup.ps1` 收进 `data/plugin-requests/`。

## 配置（可在 profile 的 cordis.patch.yml 里覆盖）

| 键 | 默认值 | 说明 |
|---|---|---|
| `dataDir` | `~/.dsh/plugin-requests` | 数据目录 |
| `profilePackage` | `~/.dsh/profiles/desktop/package.json` | DSH profile 的 package.json，用来读已装插件清单 |
| `profileDir` | 未设 | 也可给 profile 目录，自动拼 `package.json` |

## 给 AI 用的工具

> 工具参数必须写成标准 JSON Schema（顶层 `type: "object"` + `properties` + `required` 数组，字段里不再写 `required: true`），
> 不要依赖运行环境里拿不到的 `defineTool` 简写转换；否则模型服务会以 400 拒绝整个请求。必填参数在 `execute` 里自己校验。

- `plugin_requests_plugins`：列出已装插件（中文名、id、自制/外部、简介）。
- `plugin_requests_list`：查记录，可按插件（id/短名/中文名）和状态筛选，默认只看待处理 + 处理中。
- `plugin_requests_add`：记一条记录（`plugin`、`content` 必填，`kind`、`important` 可选；新想法分组 `plugin` 传 `new`，`kind` 传 `new-plugin` / `new-idea` / `todo`）。
- `plugin_requests_update`：改记录（正文 / 状态 / 类型 / 重要标记），改完通常把状态标成 `done`。

## 路由

| 路由 | 方法 | 写入头 | 作用 |
|---|---|---|---|
| `/plugin-requests/state` | GET | 无 | 插件清单（含图标 data URL）+ 全部记录 + 每个插件的默认会话 |
| `/plugin-requests/sessions` | GET | 无 | 可发送的会话列表（按工作区分组用） |
| `/plugin-requests/image?file=…` | GET | 无 | 读一张附图 |
| `/plugin-requests/add` | POST JSON | `x-dsh-client: 1` | 新增 |
| `/plugin-requests/update` | POST JSON | `x-dsh-client: 1` | 改正文 / 图片 / 类型 / 状态 / 重要 |
| `/plugin-requests/delete` | POST JSON | `x-dsh-client: 1` | 删除 |
| `/plugin-requests/image` | POST JSON | `x-dsh-client: 1` | 上传附图（base64） |
| `/plugin-requests/send` | POST JSON | `x-dsh-client: 1` | 把一条记录发到指定会话并标为处理中 |
| `/plugin-requests/default-session` | POST JSON | `x-dsh-client: 1` | 按插件设置 / 清除默认会话（`pluginId` + `sessionId` 或 `clear: true`） |

## 自测

```powershell
node test.mjs
```

自测使用临时目录，不动真实数据。
