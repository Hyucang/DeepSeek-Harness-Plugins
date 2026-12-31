# 人格库（@local/persona-library）

> 给使用者看的介绍在 `docs/DETAIL.md`（插件详情页显示的就是它）。本文是给维护者看的。

把人格从预设里拆出来：预设只挂这一行，人格正文存在人格库里，**每个会话各自选择、随时切换，下一轮生效**。

## 装到 profile（当前桌面端）

1. 把插件装进 profile（软链接，不是副本；源码留在你自己的本地插件目录，例如 `/path/to/persona-library`）：

   ```powershell
   dsh plugin install /path/to/persona-library
   ```

   或在插件页面里添加本地目录。安装后 `~/.dsh/profiles/desktop/node_modules/@local/persona-library` 指向这个目录。

2. 改 profile 的 `~/.dsh/profiles/desktop/cordis.patch.yml`：在 `preset-office` 的 `plugins:` 列表里，把原来的 `persona` 行（`@deepseek-ai/dsh-persona`）**删掉或整行替换**成下面这一行，不要两份同时挂：

   ```yaml
   - id: persona-library
     name: "@local/persona-library"
     config:
       defaultPersona: 通用   # 可省略；省略时用库里的默认人格
   ```

   > **人格段落只能由预设内部这一行注册**：它负责 `deployment:persona-prefix` / `suffix`
   > 两个段落、装配开关和 `/persona` 命令。不要把它挂到全局，否则会和提示词注册表自己的
   > 默认人格段落同名报错。

3. **安装时包自带的 `cordis.patch.yml` 会在 profile 顶层自动插入一行界面宿主**
   （`id: persona-library-host`，`config.interfaceOnly: true`）。原因是客户端界面只认
   profile 顶层的包，不扫描预设内部的行；这一份宿主只注册投影与 `/persona-library/*`
   HTTP 接口，**不注册任何人格段落**。如果安装后没有自动出现这一行，手动加到
   profile 的顶层 `insert` 列表里：

   ```yaml
   - insert:
       - id: persona-library-host
         name: "@local/persona-library"
         config:
           interfaceOnly: true
   ```

4. 重启 DSH（或刷新界面；改 profile 配置后若入口没出现，重启一次最稳；重启前确认没有正在跑的任务）。

5. 首次组装时会自动创建 `~/.dsh/persona-library/library.json`，里面已放入原来通用型预设的「通用」人格。

## 卸载

1. 把 preset-office 里 `persona-library` 这一行删掉，把原来的 `@deepseek-ai/dsh-persona` 行加回去（如需恢复原样）；
2. 插件页面移除 `@local/persona-library`（或 `dsh plugin remove @local/persona-library`）；
3. 重启 DSH。`~/.dsh/persona-library/library.json` 可以保留备份，不影响运行。

停用插件后，会话回落到部署默认人格（`dsh-system-prompt` 自己的配置），不会崩。

## 数据与持久化

- 人格库文件：`~/.dsh/persona-library/library.json`（可用环境变量 `PERSONA_LIBRARY_DIR` 覆盖目录，测试用）。
- 每会话选择记在会话日志里：事件类型 `plugin:persona-library/selected`，数据 `{ "persona": "<编号>" }`。
  用官方 `appendPluginRecord` 追加（带 `ignorable: true` 标记），所以恢复和 fork 都能保留；重复切换只追加、不删除旧事件。
  **外部插件事件必须带 `ignorable` 标记**：拿不到官方写入接口或写入抛错时，插件拒绝写入（切换失败并提示），绝不裸追加，否则会话下次启动会拒绝加载。
- 投影：`sessionProjections` 的 `persona` 单元（stateVersion 1），把上述事件折叠成 `{ selected }`。
- 恢复/fork：会话日志随会话走，fork 出来的会话继承父会话当时的人格。

## 界面入口

- 输入框右侧（`conversation.input.right`）：显示当前会话人格名，点开选择，再点一下切换。
- 左侧栏「人格库」（`sidebar.panellist` + `main`）：顶部是所有人格共用的「执行过程优化描述」（可编辑）；下面是人格列表，新建、编辑、删除、设为默认。每个人格编辑窗口里有「带上执行优化描述」小开关。
- 数据字段：`library.json` 顶层 `executionRules` 存共用执行优化描述；每个人格用 `includeExecutionRules` 控制是否附加。
- 命令：`/persona 名称`（按编号或名称匹配），不带参数列出全部人格。

## 诊断日志（宿主日志里搜 `[persona-library]`）

- 启动：`[persona-library] 人格库已加载：角色=<预设人格段落|界面宿主> ... 文件=<路径> 预设默认人格=<名称|(未指定)> 投影=<ok|不可用>`
- 接口：`[persona-library] 接口已就绪：/persona-library/*（默认人格=<名称|(人格库默认)>，投影=<ok|不可用>）`
- 切换：`[persona-library] 切换人格：会话 <session-id> <旧编号> -> <新编号> seq=<序号>`
- 命令切换：`[persona-library] 命令切换人格：会话 <session-id> <旧编号> -> <新编号> seq=<序号>`
- 选到不存在的人格：`[persona-library] 会话 <session-id>：人格 "<编号>" 不存在，回落到默认人格`
- 人格库文件损坏并重建：`[persona-library] 人格库文件无法解析，已备份到 <备份路径>，并重建默认库：<原因>`
- 写入接口不可用：`[persona-library] 拿不到官方写入接口 appendPluginRecord（拒绝裸写会话日志）` 或 `[persona-library] 写入会话日志失败，本次未切换：<原因>`

## 自测

```powershell
node test.mjs
```

覆盖验收标准 1–8：两会话互不串、切换下一轮生效、重启恢复、fork 继承、停用回落、页面增删改设默认、切换只影响当前会话、切换只追加日志。测试在临时目录里进行，不动真实人格库。
