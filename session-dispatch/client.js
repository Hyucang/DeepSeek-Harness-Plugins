/**
 * 会话调度台 —— 浏览器半。
 *
 * 一整块自己的面板，主体只有一条指令带：说一件事，派给对应的会话。
 * 同一个输入框两个模式：派发 / 输入规矩（靠左边那枚小按钮切）。
 * 右上角两枚按钮：「派发规矩」看并直接改精炼后的规矩，「记录」看派发历史。
 *
 * 每条消息都是一次全新的临时会话，所以这里没有对话记录，只有一行回执。
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-session-dispatch',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useRef, useState } = React;

    const PANEL_ID = 'dispatcher';
    const NS = 'dispatcher';

    const ZH = {
      panel: '调度台',
      placeholder: '说一件事，派给对应的会话',
      send: '派发',
      sending: '派发中',
      modeDispatch: '派发',
      modeRule: '输入规矩',
      toRule: '点一下换成输入规矩',
      toDispatch: '点一下回派发',
      rulePlaceholder: '写一条规矩，精炼后进「派发规矩」',
      dispatchHint: '回车派发 · Shift 回车换行',
      ruleHint: '回车精炼 · Shift 回车换行',
      clickBlank: '点空白处关闭',
      refine: '精炼',
      refining: '精炼中',
      rules: '派发规矩',
      history: '记录',
      historyEmpty: '还没有派发记录',
      ruleLines: '条',
      ruleChars: '字',
      save: '保存',
      edit: '编辑',
      cancel: '取消',
      saving: '保存中…',
      saved: '已保存',
      savedHint: '派发规矩已更新，下次派发就用它',
      refinedHint: '已精炼进「派发规矩」',
      ruleEmpty: '写一条就不空着了',
      pickImageHint: '图片（也可以直接粘贴或拖进来）',
      removeImage: '移除这张图',
      dropOn: '派发后删除',
      dropOff: '派发后保留',
      dropOnHint: '派完就把这次用的临时会话删掉（再点一下变成派发后保留）',
      dropOffHint: '这一次不删，方便回头看它做了什么；派完自动切回派发后删除',
      failed: '没能派出去',
      ruleFailed: '精炼失败',
    };

    const EN = {
      panel: 'Dispatcher',
      placeholder: 'Say it once and I route it',
      send: 'Dispatch',
      sending: 'Dispatching',
      modeDispatch: 'Dispatch',
      modeRule: 'Add rule',
      toRule: 'Switch to add-rule mode',
      toDispatch: 'Switch back to dispatch',
      rulePlaceholder: 'One rule, tightened into the route sheet',
      dispatchHint: 'Enter to dispatch · Shift Enter for a new line',
      ruleHint: 'Enter to tighten · Shift Enter for a new line',
      clickBlank: 'Click anywhere to close',
      refine: 'Tighten',
      refining: 'Tightening',
      rules: 'Route sheet',
      history: 'History',
      historyEmpty: 'No dispatch yet',
      ruleLines: 'rules',
      ruleChars: 'chars',
      save: 'Save',
      edit: 'Edit',
      cancel: 'Cancel',
      saving: 'Saving…',
      saved: 'Saved',
      savedHint: 'Route sheet updated',
      refinedHint: 'Tightened into the route sheet',
      ruleEmpty: 'Nothing here yet',
      pickImageHint: 'Image (paste or drop works too)',
      removeImage: 'Remove image',
      failed: 'Dispatch failed',
      ruleFailed: 'Tightening failed',
    };

    const CSS = `
.dsh-dp-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  box-sizing: border-box;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
}
.dsh-dp-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 22px 26px 0;
}
.dsh-dp-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-state-success-primary);
  flex: 0 0 auto;
  transition: background 200ms ease;
}
.dsh-dp-dot.is-busy { background: var(--dsw-alias-state-idle-primary); }
.dsh-dp-dot.is-error { background: var(--dsw-alias-state-error-primary); }
.dsh-dp-name {
  font-size: 13px;
  font-weight: 500;
  letter-spacing: 0.01em;
}
.dsh-dp-spacer { flex: 1 1 auto; }
.dsh-dp-ghost {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12.5px;
  line-height: 1;
  padding: 7px 9px;
  border-radius: 7px;
  cursor: pointer;
  transition: color 150ms ease, background 150ms ease;
}
.dsh-dp-ghost:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-border-l1);
}
.dsh-dp-ghost.is-on {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-border-l1);
}
.dsh-dp-ghost:focus-visible {
  outline: 2px solid var(--dsw-alias-label-secondary);
  outline-offset: 1px;
}
.dsh-dp-stage {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 0 26px 6vh;
  box-sizing: border-box;
  overflow: auto;
}
.dsh-dp-stage.is-top {
  justify-content: flex-start;
  padding-top: 34px;
}
.dsh-dp-band {
  width: min(620px, 100%);
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.dsh-dp-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  box-sizing: border-box;
  padding: 12px 13px 12px 14px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  transition: border-color 160ms ease, box-shadow 160ms ease;
}
.dsh-dp-box:focus-within {
  border-color: var(--dsw-alias-state-idle-primary);
  box-shadow: 0 0 0 3px var(--dsw-alias-border-l1);
}
.dsh-dp-box.is-editing {
  padding: 16px 16px 13px;
  gap: 0;
}
.dsh-dp-box.is-editing .dsh-dp-input {
  align-self: stretch;
  width: 100%;
  min-height: 364px;
  font-size: 13.5px;
  line-height: 1.78;
  padding: 0;
}
.dsh-dp-thumbs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.dsh-dp-thumb {
  position: relative;
  width: 54px;
  height: 54px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
}
.dsh-dp-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.dsh-dp-thumb-n {
  position: absolute;
  left: 3px;
  bottom: 3px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 4px;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-bg-base);
  font-size: 10px;
  line-height: 14px;
  text-align: center;
}
.dsh-dp-thumb-x {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 16px;
  height: 16px;
  border: 0;
  border-radius: 50%;
  background: var(--dsw-alias-bg-overlay);
  color: var(--dsw-alias-label-primary);
  font-size: 11px;
  line-height: 16px;
  text-align: center;
  padding: 0;
  cursor: pointer;
}
.dsh-dp-row {
  display: flex;
  align-items: flex-end;
  gap: 10px;
}
.dsh-dp-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: -2px 0 0;
}
.dsh-dp-tag {
  font-size: 11.5px;
  line-height: 1;
  letter-spacing: 0.02em;
  color: var(--dsw-alias-label-secondary);
}
.dsh-dp-tag.is-rule {
  color: var(--dsw-alias-label-primary);
}
.dsh-dp-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dsh-dp-mode {
  appearance: none;
  flex: 0 0 auto;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: color 150ms ease, background 150ms ease, border-color 150ms ease;
}
.dsh-dp-mode:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-border-l1);
}
.dsh-dp-mode.is-rule {
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l2);
  background: var(--dsw-alias-border-l1);
}
.dsh-dp-mode svg {
  display: block;
  transition: transform 220ms ease;
}
.dsh-dp-mode.is-rule svg {
  transform: rotate(180deg);
}
.dsh-dp-mode:focus-visible {
  outline: 2px solid var(--dsw-alias-label-secondary);
  outline-offset: 1px;
}
.dsh-dp-input {
  flex: 1 1 auto;
  min-width: 0;
  align-self: center;
  appearance: none;
  border: 0;
  outline: 0;
  background: transparent;
  resize: none;
  font: inherit;
  font-size: 14px;
  line-height: 1.62;
  color: var(--dsw-alias-label-primary);
  padding: 6px 0;
  /* 起步就是三行高：一行 1.62 × 14px，加 6+6 的内边距。 */
  min-height: calc(1.62em * 3 + 12px);
  max-height: 52vh;
  overflow: auto;
}
.dsh-dp-input::placeholder {
  color: var(--dsw-alias-label-secondary);
}
.dsh-dp-attach {
  appearance: none;
  flex: 0 0 auto;
  width: 34px;
  height: 34px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 15px;
  line-height: 1;
  padding: 0;
  cursor: pointer;
  transition: color 150ms ease, border-color 150ms ease, background 150ms ease;
}
.dsh-dp-attach:hover {
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l2);
  background: var(--dsw-alias-border-l1);
}
.dsh-dp-send {
  appearance: none;
  flex: 0 0 auto;
  border: 0;
  cursor: pointer;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-bg-base);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  height: 34px;
  padding: 0 16px;
  border-radius: 10px;
  transition: opacity 150ms ease, transform 120ms ease;
}
.dsh-dp-send:hover { opacity: 0.88; }
.dsh-dp-send:active { transform: scale(0.985); }
.dsh-dp-send:disabled {
  opacity: 0.34;
  cursor: default;
  transform: none;
}
.dsh-dp-send:focus-visible,
.dsh-dp-save:focus-visible,
.dsh-dp-attach:focus-visible {
  outline: 2px solid var(--dsw-alias-label-secondary);
  outline-offset: 2px;
}
.dsh-dp-foot {
  display: none;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.dsh-dp-box.is-editing .dsh-dp-foot {
  display: flex;
}
.dsh-dp-meta {
  font-size: 11.5px;
  line-height: 1;
  color: var(--dsw-alias-label-secondary);
  letter-spacing: 0.01em;
}
.dsh-dp-save {
  appearance: none;
  border: 0;
  cursor: pointer;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-bg-base);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1;
  height: 30px;
  padding: 0 13px;
  border-radius: 8px;
  transition: opacity 150ms ease;
}
.dsh-dp-save:hover { opacity: 0.88; }
.dsh-dp-save:disabled { opacity: 0.4; cursor: default; }
.dsh-dp-receipt {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 18px;
  padding-left: 17px;
  box-sizing: border-box;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
  white-space: pre-line;
  opacity: 0;
  transform: translateY(-2px);
  transition: opacity 200ms ease, transform 200ms ease;
}
.dsh-dp-receipt.is-on {
  opacity: 1;
  transform: none;
}
.dsh-dp-pip {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex: 0 0 auto;
  background: var(--dsw-alias-state-success-primary);
}
.dsh-dp-receipt.is-error { color: var(--dsw-alias-state-error-primary); }
.dsh-dp-receipt.is-error .dsh-dp-pip { background: var(--dsw-alias-state-error-primary); }
.dsh-dp-receipt.is-quiet .dsh-dp-pip { display: none; }
.dsh-dp-caption-row,
.dsh-dp-box.is-editing,
.dsh-dp-hist {
  animation: dsh-dp-in 180ms ease both;
}
@keyframes dsh-dp-in {
  from { opacity: 0; transform: translateY(2px); }
  to { opacity: 1; transform: none; }
}
.dsh-dp-caption-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 0 4px 2px;
}
.dsh-dp-caption {
  font-size: 12px;
  line-height: 1.4;
  color: var(--dsw-alias-label-secondary);
}
.dsh-dp-hint {
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--dsw-alias-label-secondary);
  opacity: 0.72;
}
.dsh-dp-md {
  min-height: 264px;
  max-height: 72vh;
  overflow: auto;
  font-size: 13.5px;
  line-height: 1.78;
  color: var(--dsw-alias-label-primary);
}
.dsh-dp-md p {
  margin: 0 0 8px;
}
.dsh-dp-md p:last-child {
  margin-bottom: 0;
}
.dsh-dp-md .dsh-dp-md-h {
  font-weight: 600;
  margin: 2px 0 8px;
}
.dsh-dp-md ul,
.dsh-dp-md ol {
  margin: 0 0 8px;
  padding-left: 20px;
}
.dsh-dp-md li {
  margin: 2px 0;
}
.dsh-dp-md li::marker {
  color: var(--dsw-alias-label-secondary);
}
.dsh-dp-md strong {
  font-weight: 600;
}
.dsh-dp-md code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  background: var(--dsw-alias-border-l1);
  border-radius: 4px;
  padding: 1px 4px;
}
.dsh-dp-md pre {
  margin: 0 0 8px;
  padding: 10px 12px;
  background: var(--dsw-alias-border-l1);
  border-radius: 8px;
  overflow: auto;
}
.dsh-dp-md pre code {
  background: transparent;
  padding: 0;
}
.dsh-dp-foot-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.dsh-dp-quiet {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12.5px;
  line-height: 1;
  height: 30px;
  padding: 0 12px;
  border-radius: 8px;
  cursor: pointer;
  transition: color 150ms ease, background 150ms ease;
}
.dsh-dp-quiet:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-border-l1);
}
.dsh-dp-hist {
  display: flex;
  flex-direction: column;
  max-height: 54vh;
  overflow: auto;
  margin: -2px -4px;
}
.dsh-dp-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 11px 4px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.dsh-dp-item:last-child { border-bottom: 0; }
.dsh-dp-item-top {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.dsh-dp-item-t {
  flex: 0 0 auto;
  font-size: 11px;
  line-height: 1.4;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.dsh-dp-item-said {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.dsh-dp-item-reply {
  font-size: 12px;
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
  white-space: pre-line;
}
.dsh-dp-item-reply.is-error { color: var(--dsw-alias-state-error-primary); }
.dsh-dp-empty {
  padding: 26px 4px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--dsw-alias-label-secondary);
}
@media (max-width: 820px) {
  .dsh-dp-head { padding: 18px 18px 0; }
  .dsh-dp-stage { padding: 0 18px 3vh; }
  .dsh-dp-stage.is-top { padding-top: 22px; }
  .dsh-dp-md { max-height: 62vh; }
  .dsh-dp-box.is-editing .dsh-dp-input { min-height: 280px; }
}
@media (prefers-reduced-motion: reduce) {
  .dsh-dp-root *, .dsh-dp-root *::before, .dsh-dp-root *::after {
    transition: none !important;
    animation: none !important;
  }
}
`;

    function Icon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 16;
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
        h('rect', { x: 3, y: 3, width: 18, height: 18, rx: 5, fill: 'currentColor', opacity: 0.12 }),
        h('circle', { cx: 12, cy: 12, r: 2.4, fill: 'currentColor' }),
        h('circle', { cx: 12, cy: 6.4, r: 1.5, fill: 'currentColor', opacity: 0.75 }),
        h('circle', { cx: 6.6, cy: 16.6, r: 1.5, fill: 'currentColor', opacity: 0.75 }),
        h('circle', { cx: 17.4, cy: 16.6, r: 1.5, fill: 'currentColor', opacity: 0.75 }),
        h('path', {
          d: 'M12 9.6V8M10.2 13.4L7.8 15.6M13.8 13.4L16.2 15.6',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          opacity: 0.7,
        }),
      );
    }

    /** 一小段 markdown：标题、列表、粗体、行内码、代码块，够放规矩用。 */
    function mdInline(text, keyBase) {
      const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
      const nodes = [];
      let last = 0;
      let match;
      let step = 0;
      while ((match = pattern.exec(text)) !== null) {
        if (match.index > last) nodes.push(text.slice(last, match.index));
        const token = match[0];
        const key = keyBase + '-' + step;
        step += 1;
        if (token.slice(0, 2) === '**') nodes.push(h('strong', { key }, token.slice(2, -2)));
        else if (token.charAt(0) === '`') nodes.push(h('code', { key }, token.slice(1, -1)));
        else nodes.push(h('em', { key }, token.slice(1, -1)));
        last = match.index + token.length;
      }
      if (last < text.length) nodes.push(text.slice(last));
      return nodes;
    }

    function renderMarkdown(text) {
      const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
      const blocks = [];
      let index = 0;
      let seq = 0;
      const nextKey = () => {
        seq += 1;
        return 'md-' + seq;
      };
      const isItem = (value) => /^\s*([-*+])\s+/.test(value) || /^\s*\d+[.)]\s+/.test(value);
      while (index < lines.length) {
        const line = lines[index];
        if (line.trim() === '') {
          index += 1;
          continue;
        }
        if (/^```/.test(line)) {
          index += 1;
          const body = [];
          while (index < lines.length && !/^```/.test(lines[index])) {
            body.push(lines[index]);
            index += 1;
          }
          index += 1;
          blocks.push(h('pre', { key: nextKey() }, h('code', null, body.join('\n'))));
          continue;
        }
        const heading = line.match(/^(#{1,6})\s+(.*)$/);
        if (heading) {
          blocks.push(h('p', { key: nextKey(), className: 'dsh-dp-md-h' }, mdInline(heading[2], nextKey())));
          index += 1;
          continue;
        }
        if (isItem(line)) {
          const ordered = /^\s*\d+[.)]\s+/.test(line);
          const items = [];
          const strip = ordered ? /^\s*\d+[.)]\s+/ : /^\s*([-*+])\s+/;
          while (index < lines.length) {
            const current = lines[index];
            if (ordered ? /^\s*\d+[.)]\s+/.test(current) : /^\s*([-*+])\s+/.test(current)) {
              items.push(current.replace(strip, ''));
              index += 1;
            } else if (items.length > 0 && current.trim() !== '' && /^\s+/.test(current)) {
              items[items.length - 1] = items[items.length - 1] + ' ' + current.trim();
              index += 1;
            } else {
              break;
            }
          }
          blocks.push(h(ordered ? 'ol' : 'ul', { key: nextKey() },
            items.map((item, order) => h('li', { key: nextKey() }, mdInline(item, 'li' + order)))));
          continue;
        }
        const para = [];
        while (index < lines.length && lines[index].trim() !== '' && !isItem(lines[index]) && !/^```/.test(lines[index]) && !/^#{1,6}\s/.test(lines[index])) {
          para.push(lines[index]);
          index += 1;
        }
        if (para.length === 0) {
          index += 1;
          continue;
        }
        blocks.push(h('p', { key: nextKey() }, mdInline(para.join(' '), nextKey())));
      }
      return blocks;
    }
    function SidebarIcon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 16;
      return h(Icon, { size });
    }

    /** 日志是一来一回两条，配成一条记录再画。 */
    function pairLog(entries) {
      const list = Array.isArray(entries) ? entries : [];
      const pairs = [];
      let current = null;
      for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.role === 'user') {
          if (current !== null) pairs.push(current);
          current = { at: entry.at, said: String(entry.text || ''), reply: '', failed: false };
        } else if (entry.role === 'assistant') {
          if (current === null) continue;
          current.reply = String(entry.text || '');
          current.failed = current.reply.indexOf('派发失败') === 0 || current.reply.indexOf('没能派出去') === 0;
          pairs.push(current);
          current = null;
        }
      }
      if (current !== null) pairs.push(current);
      return pairs.reverse();
    }

    function stamp(at) {
      const value = typeof at === 'number' && at > 0 ? at : 0;
      if (value === 0) return '';
      const date = new Date(value);
      const pad = (n) => (n < 10 ? '0' + n : String(n));
      const today = new Date();
      const sameDay = date.toDateString() === today.toDateString();
      return (sameDay ? '' : (date.getMonth() + 1) + '/' + date.getDate() + ' ') + pad(date.getHours()) + ':' + pad(date.getMinutes());
    }

    function DispatcherPanel(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key;
      const [rules, setRules] = useState('');
      const [rulesText, setRulesText] = useState('');
      const [compact, setCompact] = useState(null);
      const [draft, setDraft] = useState('');
      const draftRef = useRef('');
      const [ruleDraft, setRuleDraft] = useState('');
      const [images, setImages] = useState([]);
      const imagesRef = useRef([]);
      const [log, setLog] = useState([]);
      const [pending, setPending] = useState(false);
      const [refining, setRefining] = useState(false);
      const [saving, setSaving] = useState(false);
      const [savedAt, setSavedAt] = useState(0);
      const [dirty, setDirty] = useState(false);
      const [rulesEditing, setRulesEditing] = useState(false);
      const [mode, setMode] = useState('dispatch');
      const [keepSession, setKeepSession] = useState(false);
      const [remoteActive, setRemoteActive] = useState(0);
      const [view, setView] = useState('composer');
      const [result, setResult] = useState(null);
      const inputRef = useRef(null);
      const rulesRef = useRef(null);
      const fileRef = useRef(null);
      const counterRef = useRef(0);
      const loaded = useRef(false);
      const touched = useRef(false);


      // 面板可能被切走再切回来：派发中状态以宿主那边的真实在跑数量为准。
      useEffect(() => {
        let alive = true;
        let timer = 0;
        const tick = async () => {
          try {
            const response = await fetch('/dispatcher/state', { headers: { accept: 'application/json' } });
            const body = await response.json();
            if (!alive || !body || body.ok !== true) return;
            const running = Array.isArray(body.running) ? body.running : [];
            setRemoteActive(running.length);
            setPending(running.length > 0);
            if (Array.isArray(body.log)) setLog(body.log);
            if (typeof body.rules === 'string') setRules(body.rules);
            if (!loaded.current) {
              const cached = body.compact && typeof body.compact.text === 'string' ? body.compact : null;
              setCompact(cached);
              setRulesText(cached ? cached.text : (typeof body.rules === 'string' ? body.rules : ''));
              loaded.current = true;
            } else if (body.compact && typeof body.compact.text === 'string' && !touched.current) {
              setCompact(body.compact);
              setRulesText(body.compact.text);
            }
          } catch (error) {
            /* 连不上就先不更新 */
          }
        };
        tick();
        timer = setInterval(tick, 1500);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, []);
      useEffect(() => {
        const node = inputRef.current;
        if (node && typeof node.focus === 'function') node.focus();
      }, []);

      useEffect(() => {
        draftRef.current = draft;
      }, [draft]);
      useEffect(() => {
        imagesRef.current = images;
      }, [images]);
      /** 派发框随文字长高；规矩框由 CSS 撑开。 */
      const grow = useCallback(() => {
        const node = inputRef.current;
        if (!node) return;
        node.style.height = 'auto';
        // 三行起步（约 80px），超了三行才继续长，最多 340px，再长就滚动。
        const floor = 80;
        node.style.height = Math.min(Math.max(node.scrollHeight, floor), 340) + 'px';
      }, []);

      useEffect(() => {
        grow();
      }, [grow, draft, mode, view]);

      const forget = useCallback(() => {
        touched.current = false;
      }, []);

      const submit = useCallback(async () => {
        const text = draft.trim();
        if ((text === '' && images.length === 0) || pending) return;
        const outgoing = images.slice().sort((a, b) => a.number - b.number)
          .map((image) => ({ mediaType: image.mediaType, data: image.data, name: image.name }));
        setDraft('');
        setImages([]);
        counterRef.current = 0;
        setPending(true);
        setResult(null);
        try {
          const response = await fetch('/dispatcher/send', {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ text, keep: keepSession, images: outgoing }),
          });
          const body = await response.json();
          if (body && body.ok === true) {
            setResult({ kind: 'ok', text: typeof body.reply === 'string' ? body.reply : '' });
            if (Array.isArray(body.log)) setLog(body.log);
          } else {
            setResult({ kind: 'error', text: (body && body.error ? String(body.error) : t('failed')) });
          }
        } catch (error) {
          setResult({ kind: 'error', text: t('failed') + '：' + String(error && error.message ? error.message : error) });
        } finally {
          setPending(false);
          // 留档只用一次：派完就切回默认的「派发后删除」，免得忘了关。
          setKeepSession(false);
          const node = inputRef.current;
          if (node && typeof node.focus === 'function') node.focus();
        }
      }, [draft, pending, t, images, keepSession]);

      const replacementRule = useCallback((text) => {
        if (typeof text === 'string') setRules(text);
      }, []);
      /** 输入一条新规矩：追加 → 大模型精炼 → 进「派发规矩」。 */
      const refineRule = useCallback(async () => {
        const text = ruleDraft.trim();
        if (text === '' || refining) return;
        setRefining(true);
        setResult(null);
        try {
          const response = await fetch('/dispatcher/rule', {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ text }),
          });
          const body = await response.json();
          if (body && body.ok === true && typeof body.compact === 'string') {
            setRuleDraft('');
            setRulesText(body.compact);
            setCompact({ text: body.compact, at: Date.now() });
            setDirty(false);
            setRulesEditing(false);
            setSavedAt(Date.now());
            replacementRule(body.rules);
            setMode('dispatch');
            setResult({ kind: 'ok', text: t('refinedHint') });
          } else {
            setResult({ kind: 'error', text: t('ruleFailed') + '：' + (body && body.error ? String(body.error) : '') });
          }
        } catch (error) {
          setResult({ kind: 'error', text: t('ruleFailed') + '：' + String(error && error.message ? error.message : error) });
        } finally {
          setRefining(false);
          const node = inputRef.current;
          if (node && typeof node.focus === 'function') node.focus();
        }
      }, [ruleDraft, refining, t]);


      /** 「派发规矩」里直接改成品：存下来，不再过模型。 */
      const saveRules = useCallback(async () => {
        const text = rulesText.trim();
        if (text === '' || saving) return;
        setSaving(true);
        try {
          const response = await fetch('/dispatcher/compact', {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ text }),
          });
          const body = await response.json();
          if (body && body.ok === true) {
            setSavedAt(Date.now());
            setDirty(false);
            setRulesEditing(false);
            setCompact({ text, at: Date.now() });
            setResult({ kind: 'ok', text: t('savedHint') });
          } else {
            setResult({ kind: 'error', text: (body && body.error ? String(body.error) : t('failed')) });
          }
        } catch (error) {
          setResult({ kind: 'error', text: String(error && error.message ? error.message : error) });
        } finally {
          setSaving(false);
        }
      }, [rulesText, saving, t]);

      /**
       * 图片位置靠正文里的 ［图N］ 承载——和 image-anchor 的剪贴板投影是同一种写法，
       * 所以会话那边看到的是「文字…［图2］…文字」，不是「一堆文字 + 末尾几张图」。
       * 编号的规矩也照它的：按出现顺序 1..k，删一张就重排。
       */
      const addImages = useCallback((files) => {
        const list = Array.from(files || []).filter((file) => file && typeof file.type === 'string' && file.type.startsWith('image/'));
        const node = inputRef.current;
        const caret = node && typeof node.selectionStart === 'number' ? node.selectionStart : -1;
        for (const file of list) {
          if (file.size > 8 * 1024 * 1024) continue;
          const reader = new FileReader();
          reader.onload = () => {
            const url = typeof reader.result === 'string' ? reader.result : '';
            const comma = url.indexOf(',');
            if (comma < 0) return;
            if (counterRef.current >= 8) return;
            const number = counterRef.current + 1;
            counterRef.current = number;
            setImages((prev) => (prev.length >= 8 ? prev : prev.concat([{
              key: String(Date.now()) + '-' + Math.random().toString(16).slice(2, 8),
              mediaType: file.type,
              name: typeof file.name === 'string' ? file.name : '',
              data: url.slice(comma + 1),
              url,
              number,
            }])));
            setDraft((text) => {
              const at = caret >= 0 && caret <= text.length ? caret : text.length;
              return text.slice(0, at) + '［图' + number + '］' + text.slice(at);
            });
          };
          reader.readAsDataURL(file);
        }
      }, []);

      const onPaste = useCallback((event) => {
        if (mode !== 'dispatch' || view !== 'composer') return;
        const clipboard = event.clipboardData;
        if (!clipboard) return;
        const files = clipboard.files ? Array.from(clipboard.files) : [];
        const hasImageFile = files.some((file) => file && typeof file.type === 'string' && file.type.startsWith('image/'));
        if (hasImageFile) {
          event.preventDefault();
          addImages(files);
          return;
        }
        const items = clipboard.items ? Array.from(clipboard.items) : [];
        const blobs = items
          .filter((item) => item && item.kind === 'file' && String(item.type || '').startsWith('image/'))
          .map((item) => item.getAsFile())
          .filter(Boolean);
        if (blobs.length > 0) {
          event.preventDefault();
          addImages(blobs);
        }
      }, [addImages, mode, view]);

      const onDrop = useCallback((event) => {
        if (mode !== 'dispatch' || view !== 'composer') return;
        const files = event.dataTransfer && event.dataTransfer.files ? event.dataTransfer.files : null;
        if (files && files.length > 0) {
          event.preventDefault();
          addImages(files);
        }
      }, [addImages, mode, view]);

      /** 删图：摘掉它那个 ［图N］，剩下的按出现顺序重排 1..k，缩略图和正文永远对得上。 */
      const removeImage = useCallback((key) => {
        const gone = imagesRef.current.find((item) => item.key === key);
        if (gone === undefined) return;
        const marker = '［图' + gone.number + '］';
        // 先算好三份结果，再各自 set 一次（StrictMode 双调用也不会删两张）。
        const text = draftRef.current;
        const at = text.indexOf(marker);
        const without = at < 0 ? text : text.slice(0, at) + text.slice(at + marker.length);
        const order = [];
        const nextText = without.replace(/［图(\d+)］/g, (_m, digits) => {
          order.push(Number(digits));
          return '［图' + order.length + '］';
        });
        const relabel = new Map(order.map((oldNumber, index) => [oldNumber, index + 1]));
        const nextImages = imagesRef.current
          .filter((item) => item.key !== key)
          .map((item) => ({ ...item, number: relabel.get(item.number) || item.number }))
          .sort((a, b) => a.number - b.number);
        counterRef.current = order.length;
        setImages(nextImages);
        setDraft(nextText);
      }, []);

      const toggleMode = useCallback(() => {
        setResult(null);
        setMode((value) => (value === 'dispatch' ? 'rule' : 'dispatch'));
      }, []);

      const openRules = useCallback(() => {
        setResult(null);
        if (view === 'rules') {
          setView('composer');
          setRulesEditing(false);
          return;
        }
        touched.current = true;
        setRulesEditing(false);
        // 改过还没保存 → 留着你的改动，别被服务端那份覆盖掉
        if (!dirty) {
          setRulesText(compact && typeof compact.text === 'string' ? compact.text : rules);
        }
        setView('rules');
      }, [view, compact, rules, dirty]);

      const openHistory = useCallback(() => {
        setResult(null);
        setView((value) => (value === 'history' ? 'composer' : 'history'));
      }, []);

      const onKeyDown = useCallback((event) => {
        if (event.nativeEvent && event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          if (view !== 'composer') setView('composer');
          else if (mode === 'rule') setMode('dispatch');
          return;
        }
        if (view !== 'composer') return;
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          if (mode === 'rule') refineRule();
          else submit();
        }
      }, [mode, view, submit, refineRule]);

      useEffect(() => {
        if (view === 'rules') {
          const node = rulesRef.current;
          if (!node) return;
          if (typeof node.focus === 'function') node.focus();
          if (typeof node.setSelectionRange === 'function') node.setSelectionRange(0, 0);
          node.scrollTop = 0;
        }
      }, [view]);

      const history = pairLog(log);
      const busy = pending || refining || remoteActive > 0;
      const dotClass = 'dsh-dp-dot'
        + (busy ? ' is-busy' : '')
        + (result && result.kind === 'error' && !busy ? ' is-error' : '');
      const ruleMode = mode === 'rule';
      const canSubmit = ruleMode ? ruleDraft.trim() !== '' : (draft.trim() !== '' || images.length > 0);
      const submitLabel = ruleMode
        ? (refining ? t('refining') : t('refine'))
        : (pending ? t('sending') : t('send'));
      const rulesLines = rulesText.split('\n').filter((line) => line.trim() !== '').length;
      /** 没有回执的时候，这条小字站位，顺手把回车、关窗这些用法说掉。 */
      const receiptText = result
        ? result.text
        : (view === 'composer' ? (ruleMode ? t('ruleHint') : t('dispatchHint')) : '');
      const receiptClass = 'dsh-dp-receipt'
        + (receiptText !== '' ? ' is-on' : '')
        + (result && result.kind === 'error' ? ' is-error' : '')
        + (result ? '' : ' is-quiet');

      /** 「全局要求」「派发规矩」共用一块：看是 markdown，点编辑才变文本框。 */
      const renderSheet = (spec) => h('div', { className: 'dsh-dp-box is-editing' },
        spec.editing
          ? h('textarea', {
            className: 'dsh-dp-input',
            ref: spec.nodeRef || null,
            value: spec.text,
            placeholder: t('ruleEmpty'),
            spellCheck: false,
            onChange: spec.onChange,
            onKeyDown,
          })
          : h('div', { className: 'dsh-dp-md' }, renderMarkdown(spec.text)),
        h('div', { className: 'dsh-dp-foot' },
          h('span', { className: 'dsh-dp-meta' }, spec.count + ' ' + t('ruleLines') + ' · ' + spec.text.trim().length + ' ' + t('ruleChars')),
          h('div', { className: 'dsh-dp-foot-actions' },
            spec.editing
              ? h('button', {
                type: 'button',
                className: 'dsh-dp-quiet',
                onClick: spec.onCancel,
              }, t('cancel'))
              : null,
            h('button', {
              type: 'button',
              className: 'dsh-dp-save',
              disabled: spec.busy || spec.text.trim() === '',
              onClick: spec.editing ? spec.onSave : spec.onEdit,
            }, spec.busy ? t('saving') : (spec.editing ? t('save') : t('edit'))),
          ),
        ),
      );
      return h('div', { className: 'dsh-dp-root' },
        h('div', { className: 'dsh-dp-head' },
          h('span', { className: dotClass }),
          h('span', { className: 'dsh-dp-name' }, t('panel')),
          h('span', { className: 'dsh-dp-spacer' }),

          h('button', {
            type: 'button',
            className: 'dsh-dp-ghost' + (view === 'rules' ? ' is-on' : ''),
            onClick: openRules,
          }, t('rules')),
          h('button', {
            type: 'button',
            className: 'dsh-dp-ghost' + (view === 'history' ? ' is-on' : ''),
            onClick: openHistory,
          }, t('history')),
          h('button', {
            type: 'button',
            className: 'dsh-dp-ghost' + (keepSession ? '' : ' is-on'),
            title: keepSession ? t('dropOffHint') : t('dropOnHint'),
            onClick: () => setKeepSession((value) => !value),
          }, keepSession ? t('dropOff') : t('dropOn')),
        ),
        h('div', {
          className: 'dsh-dp-stage' + (view === 'composer' ? '' : ' is-top'),
          onClick: () => {
            if (view !== 'composer') setView('composer');
          },
        },
          h('div', {
            className: 'dsh-dp-band',
            onPaste,
            onDrop,
            onClick: (event) => event.stopPropagation(),
          },
            view === 'composer'
              ? h('div', { className: 'dsh-dp-box' },
                images.length > 0 && !ruleMode
                  ? h('div', { className: 'dsh-dp-thumbs' },
                    images.slice().sort((a, b) => a.number - b.number).map((image, index) => h('div', { className: 'dsh-dp-thumb', key: image.key },
                      h('img', { src: image.url, alt: image.name || 'image' }),
                      h('span', { className: 'dsh-dp-thumb-n' }, String(index + 1)),
                      h('button', {
                        type: 'button',
                        className: 'dsh-dp-thumb-x',
                        title: t('removeImage'),
                        onClick: () => removeImage(image.key),
                      }, '×'),
                    )),
                  )
                  : null,
                h('div', { className: 'dsh-dp-top' },
                  h('span', { className: 'dsh-dp-tag' + (ruleMode ? ' is-rule' : '') }, ruleMode ? t('modeRule') : t('modeDispatch')),
                  h('button', {
                    type: 'button',
                    className: 'dsh-dp-mode' + (ruleMode ? ' is-rule' : ''),
                    title: ruleMode ? t('toDispatch') : t('toRule'),
                    'aria-label': ruleMode ? t('toDispatch') : t('toRule'),
                    onClick: toggleMode,
                  }, h('svg', {
                    width: 14,
                    height: 14,
                    viewBox: '0 0 24 24',
                    fill: 'none',
                    'aria-hidden': 'true',
                  },
                  h('path', {
                    d: 'M4 8h13M14 5l3 3-3 3',
                    stroke: 'currentColor',
                    strokeWidth: 1.6,
                    strokeLinecap: 'round',
                    strokeLinejoin: 'round',
                  }),
                  h('path', {
                    d: 'M20 16H7M10 13l-3 3 3 3',
                    stroke: 'currentColor',
                    strokeWidth: 1.6,
                    strokeLinecap: 'round',
                    strokeLinejoin: 'round',
                  }))),
                ),
                h('div', { className: 'dsh-dp-row' },
                  h('textarea', {
                    className: 'dsh-dp-input',
                    ref: inputRef,
                    rows: 1,
                    value: ruleMode ? ruleDraft : draft,
                    placeholder: ruleMode ? t('rulePlaceholder') : t('placeholder'),
                    spellCheck: !ruleMode,
                    onChange: (event) => {
                      if (ruleMode) setRuleDraft(event.target.value);
                      else setDraft(event.target.value);
                    },
                    onKeyDown,
                  }),
                  h('div', { className: 'dsh-dp-actions' },
                    !ruleMode
                      ? h('button', {
                        type: 'button',
                        className: 'dsh-dp-attach',
                        title: t('pickImageHint'),
                        onClick: () => {
                          const node = fileRef.current;
                          if (node && typeof node.click === 'function') node.click();
                        },
                      }, '＋')
                      : null,
                    h('button', {
                      type: 'button',
                      className: 'dsh-dp-send',
                      disabled: busy || !canSubmit,
                      onClick: ruleMode ? refineRule : submit,
                    }, submitLabel),
                  ),
                ),
                h('input', {
                  ref: fileRef,
                  type: 'file',
                  accept: 'image/*',
                  multiple: true,
                  style: { display: 'none' },
                  onChange: (event) => {
                    addImages(event.target.files);
                    event.target.value = '';
                  },
                }),
              )
              : null,
            view !== 'composer'
              ? h('div', { className: 'dsh-dp-caption-row' },
                h('span', { className: 'dsh-dp-caption' }, view === 'rules' ? t('rules') : t('history')),
                h('span', { className: 'dsh-dp-hint' }, t('clickBlank')),
              )
              : null,
            view === 'rules'
              ? renderSheet({
                text: rulesText,
                editing: rulesEditing,
                busy: saving,
                count: rulesLines,
                nodeRef: rulesRef,
                onChange: (event) => {
                  touched.current = true;
                  setRulesText(event.target.value);
                  setDirty(true);
                  setSavedAt(0);
                },
                onEdit: () => {
                  setRulesEditing(true);
                  setResult(null);
                },
                onCancel: () => {
                  setRulesEditing(false);
                  setRulesText(compact && typeof compact.text === 'string' ? compact.text : rules);
                  setDirty(false);
                },
                onSave: saveRules,
              })
              : null,            view === 'history'
              ? h('div', { className: 'dsh-dp-hist' },
                history.length === 0
                  ? h('div', { className: 'dsh-dp-empty' }, t('historyEmpty'))
                  : history.map((item, index) => h('div', { className: 'dsh-dp-item', key: String(item.at || index) + '-' + index },
                    h('div', { className: 'dsh-dp-item-top' },
                      h('span', { className: 'dsh-dp-item-t' }, stamp(item.at)),
                      h('span', { className: 'dsh-dp-item-said' }, item.said),
                    ),
                    h('div', { className: 'dsh-dp-item-reply' + (item.failed ? ' is-error' : '') }, item.reply || '…'),
                  )),
              )
              : null,
            h('div', { className: receiptClass },
              h('span', { className: 'dsh-dp-pip' }),
              h('span', null, receiptText),
            ),
          ),
        ),
      );
    }

    function apply(ctx) {
      ctx.effect(() => {
        const style = document.createElement('style');
        style.id = 'dsh-dispatcher-style';
        style.textContent = CSS;
        document.head.appendChild(style);
        return () => style.remove();
      }, 'dispatcher: styles');

      ctx.effect(() => {
        const disposeZh = ctx.locale.register(NS, 'zh', ZH);
        const disposeEn = ctx.locale.register(NS, 'en', EN);
        return () => {
          disposeZh();
          disposeEn();
        };
      }, 'dispatcher: locale');

      const translate = (key) => {
        try {
          const bound = ctx.locale.bind(NS);
          const value = bound(key);
          if (typeof value === 'string' && value !== '') return value;
        } catch (error) {
          /* 回退到中文字典 */
        }
        return ZH[key] !== undefined ? ZH[key] : key;
      };

      /**
       * 放掉宿主那份「当前会话」引用（retainedBy.mainView）。
       * 宿主的未读绿点（completionUnread）只在「停下来那一刻不在主位」时才置位，
       * 而 `ctx.layout.selectPanel()` 按契约不动当前会话 —— 不放就一直算「正在看」。
       */
      const releaseMainSession = () => {
        const workspaceUi = ctx.uiWorkspace;
        if (!workspaceUi) return false;
        try {
          const reference = workspaceUi.mainReference;
          if (reference !== undefined && reference !== null && typeof reference.release === 'function') {
            workspaceUi.mainReference = undefined;
            reference.release();
            return true;
          }
        } catch (error) {
          console.error('dispatcher: could not release the main session', error);
        }
        return false;
      };

      /* 点侧栏入口的捕获相：赶在宿主 onClick 之前让出主位。
         挂在面板执行期做不行 —— 出错后面板会被 SlotErrorBoundary 永久清空。 */
      const releaseOnEntryClick = (label) => {
        const handler = (event) => {
          const target = event.target;
          if (!target || typeof target.closest !== 'function') return;
          const row = target.closest('button, [role="button"], [role="tab"], a');
          if (!row) return;
          const text = (row.getAttribute('aria-label') || row.textContent || '').trim();
          if (!text.includes(label)) return;
          releaseMainSession();
        };
        document.addEventListener('click', handler, true);
        return () => document.removeEventListener('click', handler, true);
      };

      ctx.effect(() => releaseOnEntryClick(translate('panel')), 'dispatcher: release on entry');

      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 4,
          locale: NS,
          label: () => translate('panel'),
        }, SidebarIcon),
      );

      ctx.slots.inject('main', () =>
        ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
          inject: () => ({ t: translate }),
        }, DispatcherPanel),
      );
    }

    return {
      inject: ['slots', 'locale', 'uiWorkspace'],
      apply,
    };
  },
});
