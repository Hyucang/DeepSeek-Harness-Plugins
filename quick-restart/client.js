/**
 * 一键重启 —— 浏览器半区。
 *
 * 一个循环箭头按钮，挂在窗口顶部标题栏的菜单栏里，紧挨「应用 / 编辑」右边。
 * 点一下请求宿主重启应用。
 *
 * Windows 上这条菜单栏不是网页常规节点：preload 建了一个
 * `div[data-windows-menu]`，里面是 open shadow root，`[role=menubar]` 下两个按钮
 * （应用、编辑）。所以这里直接往那个 shadow 里 append 一个按钮：
 *  - 位置由 flex 自动排，天然落在「编辑」右侧，间距和它俩一致；
 *  - 样式直接吃 shadow 里的 `button{}` 规则，字体/高度/圆角/悬停都和菜单项一样。
 * 非 Windows（没有这条菜单栏）时退回原来的位置：侧边栏 logo 行右端。
 */
window.__ModuleLoader__.load({
  id: '@local/quick-restart',
  factory() {
    const CSS = [
      '.qr-btn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;',
      'border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);',
      'cursor:pointer;padding:0;margin-right:2px;flex:none;-webkit-app-region:no-drag}',
      '.qr-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.qr-btn:disabled{opacity:.55;cursor:default}',
      '.qr-icon{display:block;font-size:15px;line-height:1;transform-origin:50% 50%}',
      '.qr-btn[data-busy="true"] .qr-icon{animation:qr-spin 1s linear infinite}',
      '[data-sidebar-collapsed="true"] .qr-btn{display:none}',
      '@keyframes qr-spin{to{transform:rotate(360deg)}}',
    ].join('')

    /** shadow 里那份样式管不到动画，补一份只作用于我们按钮的。 */
    const SHADOW_CSS = [
      '.qr-btn{flex:none;padding:0 9px;font-size:15px;line-height:1}',
      '.qr-btn[disabled]{opacity:.55}',
      '.qr-btn .qr-icon{display:block;transform-origin:50% 50%}',
      '.qr-btn[data-busy="true"] .qr-icon{animation:qr-spin 1s linear infinite}',
      '@keyframes qr-spin{to{transform:rotate(360deg)}}',
    ].join('')

    /** 侧边栏 logo 行：只在没有标题栏菜单的平台上用。 */
    const ROW_SELECTOR = '[class*="logoRow"]'

    /** Windows 标题栏菜单栏（preload 建的 shadow 里的 [role=menubar]）。 */
    function captionMenuBar() {
      const host = document.querySelector('[data-windows-menu]')
      if (host === null || host.shadowRoot === null) return null
      return host.shadowRoot.querySelector('[role="menubar"]')
    }

    /** shadow 里补一次动画样式，宿主重建后要补。 */
    function ensureShadowStyle(bar) {
      const root = bar.getRootNode()
      if (!(root instanceof ShadowRoot)) return
      if (root.querySelector('style[data-quick-restart]') !== null) return
      const tag = document.createElement('style')
      tag.dataset.quickRestart = ''
      tag.textContent = SHADOW_CSS
      root.appendChild(tag)
    }

    function requestRestart(button) {
      if (button.disabled) return
      button.disabled = true
      button.dataset.busy = 'true'
      button.title = '正在重启 DSH…'
      // 不 await：进程马上就会被杀掉，请求能发出去就行。
      fetch('/quick-restart/restart', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        keepalive: true,
      })
        .then((res) => {
          if (!res.ok) console.warn('[一键重启] 宿主拒绝了请求：', res.status)
        })
        .catch((error) => console.warn('[一键重启] 请求没发出去：', error))
      // 万一没重启成功，10 秒后把按钮恢复，免得一直是转圈状态。
      setTimeout(() => {
        button.disabled = false
        button.dataset.busy = 'false'
        button.title = '重启 DSH'
      }, 10000)
    }

    function createButton() {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'qr-btn'
      button.dataset.quickRestart = ''
      button.dataset.busy = 'false'
      button.title = '重启 DSH'
      button.setAttribute('aria-label', '重启 DSH')
      // 菜单栏里点按钮不应该把焦点从输入框抢走。
      button.addEventListener('mousedown', (event) => event.preventDefault())
      const icon = document.createElement('span')
      icon.className = 'qr-icon'
      icon.setAttribute('aria-hidden', 'true')
      icon.textContent = '\u21bb'
      button.appendChild(icon)
      button.addEventListener('click', () => requestRestart(button))
      return button
    }

    return {
      apply(ctx) {
        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.quickRestart = ''
          tag.textContent = CSS
          document.head.appendChild(tag)
          return () => {
            tag.remove()
          }
        }, '一键重启: 样式')

        let button = null
        let timer = null
        let observer = null

        const mount = (parent, inShadow) => {
          if (button !== null && parent.contains(button)) return true
          if (button === null) button = createButton()
          // 两处宿主的样式体系不同：菜单栏在 shadow 里（文档 CSS 不生效），
          // 退回 logo 行时交给文档 CSS 管。
          button.style.cssText = inShadow ? '' : 'padding:0;font-size:15px'
          parent.appendChild(button)
          return true
        }

        const ensure = () => {
          const bar = captionMenuBar()
          if (bar !== null) {
            ensureShadowStyle(bar)
            return mount(bar, true)
          }
          const row = document.querySelector(ROW_SELECTOR)
          if (row === null) return false
          return mount(row, false)
        }

        // 菜单栏在网页骨架出来后才会挂上，会话切换也可能重建，补一次。
        const schedule = () => {
          if (timer !== null) return
          timer = setTimeout(() => {
            timer = null
            ensure()
          }, 200)
        }

        observer = new MutationObserver(schedule)
        observer.observe(document.body, { childList: true, subtree: true })

        if (!ensure()) console.warn('[一键重启] 没找到标题栏菜单或侧边栏 logo 行，按钮还没挂上')
        // 菜单栏是 preload 在骨架出现后才插进 body 的；开局多补几次，别靠运气。
        for (const delay of [120, 400, 1000, 2000]) setTimeout(ensure, delay)

        ctx.effect(() => () => {
          observer?.disconnect()
          if (timer !== null) clearTimeout(timer)
          button?.remove()
          button = null
        }, '一键重启: teardown')
      },
    }
  },
})
