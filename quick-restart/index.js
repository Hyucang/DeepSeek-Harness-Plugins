/**
 * 临时小插件：一键重启 DSH。
 *
 * `POST /quick-restart/restart`：写脚本并抛出去执行。
 * 脚本负责：等 2 秒 → 武装看门狗 → 杀掉 DSH 全部进程。
 * 看门狗（独立 cmd）等 5 秒后负责把新实例拉起来 —— 这样即使脚本在半路被杀，
 * 也不会停在「旧实例已杀、新实例没起」的尴尬状态。
 *
 * 排查用：`GET /quick-restart/info` 返回宿主进程信息；
 * 脚本执行痕迹写在 %TEMP%\dsh-quick-restart\restart.log。
 */
import { spawn } from 'node:child_process'
import { mkdir, writeFile, appendFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

export const name = 'quick-restart'

export const inject = ['webServer']

const ROUTE = '/quick-restart/restart'
const INFO_ROUTE = '/quick-restart/info'
const SCRIPT_DIR = join(tmpdir(), 'dsh-quick-restart')
const SCRIPT_PATH = join(SCRIPT_DIR, 'restart.ps1')
const HOST_LOG = join(SCRIPT_DIR, 'host.log')
const RESTART_LOG = join(SCRIPT_DIR, 'restart.log')

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

/** 当前进程的可执行文件；如果是 node（例如网页版/开发模式），没有已知的桌面 exe，交给重启脚本从正在运行的进程里找，或由 DSH_APP_EXE 指定。 */
function executablePath() {
  const fromEnv = process.env.DSH_APP_EXE
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  const exe = process.execPath
  return /node(\.exe)?$/i.test(basename(exe)) ? '' : exe
}

/**
 * 子进程环境：去掉会让新实例以 Node 模式启动的变量。
 * 宿主进程本身就是 `ELECTRON_RUN_AS_NODE=1` 跑起来的，不清掉会一路继承下去。
 */
function cleanEnv() {
  const env = { ...process.env }
  for (const key of ['ELECTRON_RUN_AS_NODE', 'DSH_DESKTOP_NODE_EXECUTABLE', 'NODE_OPTIONS', 'NODE_PATH']) {
    delete env[key]
  }
  return env
}

/** cmd 里路径要加引号；脚本里单引号字符串用双写转义。 */
function psQuote(text) {
  return String(text).replace(/'/g, "''")
}

/**
 * PowerShell 侧：延时、武装看门狗、杀进程。启动交给看门狗，本脚本不自己拉起。
 * @param exe 目标 exe
 * @param dryRun 只演练不杀进程
 */
function scriptText(exe, dryRun) {
  const lines = [
    `$ErrorActionPreference = 'SilentlyContinue'`,
    `$log = '${psQuote(RESTART_LOG)}'`,
    `function L([string]$m) { Add-Content -LiteralPath $log -Value ("{0:o} {1}" -f (Get-Date), $m) }`,
    // 宿主是 Electron 以 Node 模式跑的，环境里带着 ELECTRON_RUN_AS_NODE=1；
    // 不清掉的话，拉起来的新实例会以 Node 模式启动、立刻退出。
    `foreach ($n in @('ELECTRON_RUN_AS_NODE','DSH_DESKTOP_NODE_EXECUTABLE','NODE_OPTIONS','NODE_PATH')) { [Environment]::SetEnvironmentVariable($n, $null, 'Process') }`,
    `L ("script start pid=" + $PID + " dryRun=${dryRun ? 'true' : 'false'} asNode=[" + [Environment]::GetEnvironmentVariable('ELECTRON_RUN_AS_NODE','Process') + "]")`,
    `Start-Sleep -Seconds 2`,
    `$exe = '${psQuote(exe)}'`,
    `$found = @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue)`,
    `L ("found=" + $found.Count)`,
    `if ($found.Count -gt 0 -and $found[0].Path) { $exe = $found[0].Path }`,
    `L ("exe=" + $exe)`,
    ...(dryRun ? [`L "dry run: stop before killing"`, `exit 0`] : []),
    // 先请有窗口的主进程退出，它退出时会带走宿主与渲染进程。
    `$main = @($found | Where-Object { $_.MainWindowHandle -ne 0 })`,
    `if ($main.Count -gt 0) { $main | Stop-Process -Force; L ("stopped main=" + $main.Count) }`,
    `Start-Sleep -Milliseconds 800`,
    `$rest = @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue)`,
    `if ($rest.Count -gt 0) { $rest | Stop-Process -Force; L ("stopped rest=" + $rest.Count) }`,
    `Start-Sleep -Seconds 1`,
    `L ("left=" + @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue).Count)`,
    // 任务栏合并靠 AUMID：固定的快捷方式里写着 electron.app.DeepSeek Harness，
    // 直接起 exe 拿不到这个身份，Windows 就当新程序另开一个按钮（默认白纸图标）。
    // 所以优先用任务栏上那个固定的 .lnk 去启动，身份、图标都跟固定项一致。
    `$launch = $exe`,
    `$pinDir = Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar'`,
    `$pin = @(Get-ChildItem (Join-Path $pinDir 'DeepSeek Harness*.lnk') -ErrorAction SilentlyContinue | Select-Object -First 1)`,
    `if ($pin.Count -gt 0) {`,
    `  $target = ''`,
    `  try { $shell = New-Object -ComObject WScript.Shell; $target = $shell.CreateShortcut($pin[0].FullName).TargetPath } catch { }`,
    `  if ($target -eq '' -or $launch -eq '' -or $target -eq $exe) { $launch = $pin[0].FullName }`,
    `  L ("pin=" + $pin[0].Name + " target=" + $target)`,
    `}`,
    `L ("launch=" + $launch)`,
    // 拉起新实例：Start-Process 起的是独立进程，本脚本退出后它照样活着。
    `Start-Process -FilePath $launch`,
    `L "started attempt 1"`,
    `Start-Sleep -Seconds 6`,
    `$alive = @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue).Count`,
    `L ("alive=" + $alive)`,
    `if ($alive -eq 0) {`,
    `  Start-Sleep -Seconds 2`,
    `  Start-Process -FilePath $launch`,
    `  L "started attempt 2"`,
    `  Start-Sleep -Seconds 6`,
    `  L ("alive2=" + @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue).Count)`,
    `}`,
    `L "done"`,
    '',
  ]
  return lines.join('\r\n')
}

/**
 * 为什么不自己 spawn 一个「看门狗」：cmd/powershell 共用同一个控制台，
 * 父脚本退出时控制台一关，挂在同一控制台下的看门狗会收到关闭事件直接退出。
 * Start-Process 起的是独立进程，本脚本退出后照常活着，所以拉起就放在脚本里。
 */
async function note(message) {
  try {
    await appendFile(HOST_LOG, `${new Date().toISOString()} ${message}\n`, 'utf8')
  } catch {
    /* 日志失败不影响重启 */
  }
}

export function apply(ctx) {
  let restarting = false

  ctx.inject(['webServer'], (scope) => {
    const webServer = typeof scope.get === 'function' ? scope.get('webServer') : undefined
    if (webServer === undefined) {
      console.warn('[一键重启] webServer 不可用')
      return
    }

    scope.effect(() => {
      const disposeInfo = webServer.register({
        kind: 'exact',
        path: INFO_ROUTE,
        handler: (req, res) => {
          sendJson(res, 200, {
            ok: true,
            execPath: process.execPath,
            exe: executablePath(),
            pid: process.pid,
            ppid: process.ppid,
            platform: process.platform,
            node: process.versions.node,
            electron: process.versions.electron ?? null,
            script: SCRIPT_PATH,
            log: RESTART_LOG,
            cwd: process.cwd(),
          })
        },
      })

      const disposeRestart = webServer.register({
        kind: 'exact',
        path: ROUTE,
        handler: (req, res) => {
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, reason: 'method-not-allowed' })
            return
          }
          if (restarting) {
            sendJson(res, 200, { ok: true, alreadyScheduled: true })
            return
          }
          restarting = true
          // 真重启的话进程该没了；15 秒还活着说明失败，允许再点。
          const release = setTimeout(() => {
            restarting = false
          }, 15000)
          release.unref?.()

          Promise.resolve()
            .then(async () => {
              const body = await readBody(req).catch(() => '')
              const dryRun = /[?&]dry=1/.test(req.url ?? '') || /"dry"\s*:\s*true/.test(body)
              const exe = executablePath()
              await mkdir(SCRIPT_DIR, { recursive: true })

              await writeFile(SCRIPT_PATH, scriptText(exe, dryRun), 'utf8')
              await note(`restart requested pid=${process.pid} exe=${exe} dryRun=${dryRun}`)

              // 关键：Windows 上不要用 detached —— powershell 以 DETACHED_PROCESS 启动时
              // 没有控制台会直接退出 0，脚本一行都不执行。交给 `cmd /c start` 抛出去，
              // 命令行立即退出，powershell 成为独立进程，父进程被杀也不受影响。
              const child = spawn('cmd.exe', [
                '/c',
                'start',
                '""',
                '/b',
                'powershell.exe',
                '-NoLogo',
                '-NoProfile',
                '-NonInteractive',
                '-ExecutionPolicy', 'Bypass',
                '-File', SCRIPT_PATH,
              ], {
                stdio: 'ignore',
                windowsHide: true,
                cwd: dirname(SCRIPT_PATH),
                env: cleanEnv(),
              })
              await note(`spawned pid=${child.pid ?? 'none'}`)
              child.on('error', (error) => {
                void note(`spawn error: ${String(error && error.message ? error.message : error)}`)
              })
              child.unref()
              sendJson(res, 200, { ok: true, scheduled: true, dryRun, exe, script: SCRIPT_PATH })
            })
            .catch(async (error) => {
              restarting = false
              await note(`error: ${String(error && error.message ? error.message : error)}`)
              try {
                sendJson(res, 500, { ok: false, reason: String(error && error.message ? error.message : error) })
              } catch {
                /* 响应已经发出去就算了 */
              }
            })
        },
      })

      return () => {
        disposeInfo?.()
        disposeRestart?.()
      }
    }, '一键重启: routes')
  })
}
