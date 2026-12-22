# 全局记忆（global-memory）

> 插件列表和详情页显示的中文名来自 `locale/zh.json` 的 `meta.title`；详情页正文读的是 `docs/DETAIL.md`。
> 这份 README 是给维护者看的，配置与挂载都在下面。**改文案请改 DETAIL.md，不是这里。**

把 Obsidian 的 `05AI记忆/全局记忆/` 注入系统提示词：每轮都在、不被压缩、不占工具调用。

## 为什么是系统提示词

DSH 有三个载体：系统提示词、消息历史、工具 schema。压缩只作用于消息历史。

- 写进 `AGENTS.md` → 走消息管道，长会话被摘要掉。
- 靠模型自觉 `read` → 不稳、花一次调用，读进来还进历史、还会被压。
- `systemPrompt.section()` → 每步重发、不参与压缩、不占历史。代价是每步都要付一次，所以 `maxBytes` 必须有硬上限。

模型拿到的是一段纯文本。段里没有绝对路径，它看不出这些是磁盘上的文件，也不存在"再去读一次"这回事。

## 运行方式

每个提示词组装点（每一步）只做一次探测：`readdir` 目录 + `stat` 每个文件，比对「相对路径 + mtime + 大小」。签名没变就直接返回缓存串；变了才真读文件内容。

- 一个 20 步的任务正常只真读一次盘。
- 探测按 `probeMs`（默认 1 秒）节流，不论这一秒里组装多少次。
- 不用 `fs.watch`：同步目录上会漏事件，坚果云批量落盘还会触发监听风暴。轮询 `stat` 更便宜也更稳。
- `ttlMs` 是兜底：万一同步工具保留了原 mtime（内容变了时间没变），30 秒后强制重读一次。

## 设置页预览

「设置 → 全局记忆」显示的就是模型每步真正收到的那段文本：文件清单（每个文件多大、进没进段、是不是只进了前半截）、总字节与上限占比、截断提示、更新时间，以及全文。默认每 2 秒刷新一次，可关掉。发现漏读之类的警告也会显示在页面上。

目录那一行带「选择文件夹」按钮：点开选完立即生效，不用重启，也不用手改配置。选过的目录记在 `~/.dsh/global-memory/config.json` 里（`{"dir": "..."}`），优先级高于配置里的 `dir`；点「用回配置里的目录」会清掉这份覆盖。

数据不是另做的一份预览：宿主侧 `GET /global-memory/preview` 每次被调用都用与注入完全相同的 `cleanContent` / `buildText` 重算一遍，所以预览与注入不会漂移。这条路由只读、不改缓存、不改 `state.json` 的计数。`POST /global-memory/dir` 负责写目录覆盖。

宿主没有 `webServer` 服务时（无头部署），路由不注册，只 warn 一条，注入照常。界面在 `client.js`，宿主入口仍只有 `index.js`。

## 配置项

插件的 `cordis.patch.yml` 只放通用默认；**个人目录**在 profile 的 `cordis.patch.yml` 里覆盖（不要在插件包里写死路径）：

```yaml
- id: global-memory
  name: '@local/global-memory'
  config:
    dir: '/path/to/your/global-memory'
    recursive: true
    order: 700
    sort: ob
    maxBytes: 10240
    stripTags: true
    ttlMs: 30000
    probeMs: 1000
```

| 键 | 默认 | 说明 |
|---|---|---|
| `dir` | `~/.dsh/global-memory/memory` | 记忆目录绝对路径。个人机器在 profile 的 `cordis.patch.yml` 覆盖；设置页选过目录后以 `config.json` 里的覆盖目录优先 |
| `recursive` | `false` | 是否递归子目录。**记忆分子目录放时必须开** |
| `order` | `700` | 段位置。600 是 `SECTION_ORDERS.TEAM_POLICY` 的槽，700 是它与 800 之间的空档 |
| `sort` | `ob` | 文件顺序。`ob` = 文件夹置顶 + 中文名称比较，与 Obsidian 文件浏览器一致，改笔记名就跟着变；`codepoint` = 纯 Unicode 码点序，不依赖 ICU，任何机器顺序都一样 |
| `maxBytes` | `10240` | 拼接后总字节上限，含段首说明、文件标题、空行、截断提示行 |
| `ttlMs` | `30000` | 强制重读兜底，给「mtime 被同步工具保留」用 |
| `probeMs` | `1000` | 探测节流 |
| `heading` | 见源码 `DEFAULT_HEADING` | 段首说明：这是什么、和当前任务冲突时听谁的 |
| `stripFrontmatter` | `true` | 剥掉 Obsidian 的 YAML frontmatter（title/tags/permalink 对模型是噪音） |
| `keepH1` | `false` | 是否保留正文首个 H1。段里已有「### 相对路径」，默认去掉避免重复 |
| `stripTags` | `true` | 去掉记忆库的索引标记：行首 `[rule]` 这类方括号和行尾 `#强制` 这类标签。代码块内不动，URL 的 `#锚点` 不动 |
| `debug` | `false` | 每次组装打印 cache-hit / rebuild，用来验证没有重复读盘 |

`maxBytes` 按字节算，中文 3 字节/字：10240 约 3400 汉字，不是 10240 个字。

`stripTags` 的作用与取舍：记忆库里的条目是 `- [rule] 内容 #强制`，`[rule]` 标类型、`#强制` 标归属，都是给人翻库用的。注入前把这两个去掉，模型读到的是干净的正文（省下的是纯索引噪音）。行首方括号要求以字母/汉字开头，所以 `[1]` 这类脚注编号不动；代价是 `- [x] 待办` 会变成 `- 待办` —— 记忆里不用勾选框，这个可以接受。

## 挂载

```jsonc
// ~/.dsh/profiles/desktop/package.json
"dsh": { "profile": { "bundles": [ ..., "@local/global-memory" ] } },
"dependencies": { "@local/global-memory": "link:/path/to/your/local-plugins/global-memory" }
```

再建一个 junction：`node_modules/@local/global-memory` → 你的本地插件目录（Windows 用 `New-Item -ItemType Junction`，不需要管理员）。

通用默认写在**插件自己的** `cordis.patch.yml`；个人目录（`dir`）写在 profile 的 `cordis.patch.yml` 里按 `id: global-memory` 覆盖。**不要**在 profile 里再手写同样的 insert —— 同 id 会重复插入。

改配置或改插件代码需重启；改记忆文件、在设置页选目录不需要。

`recursive: false` 时如果子目录里还有 `.md` 文件，设置页会显示警告提示开启 `recursive`（根目录哪怕已有 1 个 md 也会提示，不再静默漏读）。

## 验证

- 状态文件：`~/.dsh/global-memory/state.json`，含当前文件数、字节数等实时统计（每次重建自动刷新）。
- 设置页：`设置 → 全局记忆`；页面数据来自 `GET /global-memory/preview`，每 2 秒自动拉最新结果。
- 启动日志：`global-memory: 已注入 N 个文件 / N 字节，order=700，sort=ob，recursive=true`（实际数字以运行日志和状态文件为准，不写死在文档里）。
- 自测：`node test.mjs`（假 ctx 驱动，不依赖 DSH，覆盖路由与明细）。

## 实现里几个不能改的决定

1. `text` 是同步函数，且整个函数体包在 `try/catch` 里 —— 它抛一次，这一轮请求就发不出去。
2. `interpolate: false` 必须设 —— 记忆里一个未注册的 `{{...}}` 会让整个请求组装失败。
3. 截断按**整文件**，不切半个文件 —— `Buffer.slice` 会切出半个汉字。
4. 文件默认按 **ob 序**排：文件夹置顶 + 同层中文名称比较，和 Obsidian 文件浏览器看到的一致。想换回纯码点序把 `sort` 配成 `codepoint`（代价是与 OB 顺序不再一致，但完全不依赖 ICU）。
5. 空目录返回空串而不是不注册 —— 宿主 `renderPrompt` 里有 `.filter(text => text.length > 0)`，空串等于这段不存在，但目录后建出来能自动恢复。
