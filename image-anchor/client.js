/**
 * Image Anchor — Client half（v0.2：锚点真正锚住图片）。
 *
 * 输入框里不放纯文本标记，而是一个**内联芯片**（和拖入 mp4 时那个蓝色的 @引用 同类节点）。
 * 芯片用宿主的 ReferenceChipNode 承载，显示成「图标 + 图1」的胶囊；
 * 它的剪贴板投影仍然是 `［图1］`，所以发送出去的文本照样带着位置信息。
 *
 * v0.1 的问题：芯片只锚住了一个编号，图片本体还是宿主输入框的「浏览器草稿附件」。
 * 宿主在会话作用域被回收时（切到别的会话/界面、刷新、重启）会把这份附件 release 掉，
 * 草稿文本（含芯片）却留在 localStorage 里 —— 于是回来时「芯片还在、图片没了」，
 * 发出去也只有 ［图N］ 这句空话，模型根本拿不到图。
 *
 * v0.2 的办法：插件自己按「会话 + 编号」把附件字节存一份到 IndexedDB。
 *   · 附件出现 → 顺手存档（resolveDraftAttachments 拿得到 File）；
 *   · 会话被回收后重新挂载 → 从存档取回字节，用 conversation.createDrafts 重新
 *     挂成草稿附件，再 addAttachments 交回宿主：缩略图、发送时的图片、芯片全部回来；
 *   · 删图 → 同步删档，剩下的重新编号 1..k；
 *   · 连存档都没有的旧芯片 → 标成 invalid（宿主渲染成失效芯片），
 *     不再让模型误以为有图。
 *
 * 三条行为（同 v0.1）：
 *   1) 草稿里多出附件（粘贴截图 / 拖文件）→ 在光标处插一个芯片；
 *   2) 附件被删 → 摘掉对应芯片，剩下的重新编号 1..k；
 *   3) 草稿和附件都清空 → 编号归零、存档清空。
 *
 * 两条通道：
 *   · 插入芯片：向 session 作用域发 `slash/input-insert-reference` 事件 ——
 *     这正是列表里选文件引用时走的那条路，由宿主自己插节点。
 *   · 重排/重建：`setDraft({ text, references })` —— 宿主看到 references
 *     会走 restoreDraft()，按语义文档重建全部芯片，不会拍平成纯文本。
 *   任一条不可用时自动降级为纯文本标记，功能不丢。
 */
window.__ModuleLoader__.load({
  id: '@local/image-anchor',
  factory(require) {
    const React = require('react');

    /** 芯片的剪贴板投影形如 ［图1］（全角括号，避开 markdown 与 @触发符）。 */
    const MARKER_RE = /［图(\d+)］/g;
    const MARKER_PREFIX = '［图';
    const MARKER_SUFFIX = '］';
    /** 芯片归属的 source 名；也是序列化器的路由键。 */
    const SOURCE = 'image-anchor';
    /** 注册引用源时的分组键。不参与输入触发（本 source 没有 lexicon），只用于唯一性。 */
    const TRIGGER = '［';
    /**
     * 芯片图标。宿主只提供这三种（试过 'image' 会渲染成空白）：
     *   'file'    纸张
     *   'folder'  文件夹
     *   'session' 会话
     */
    const APPEARANCE = 'file';

    /** 本地存档：对象仓库里的 key 是会话 id，value 是 { 编号: 附件记录 }。 */
    const DB_NAME = 'dsh-image-anchor';
    const DB_VERSION = 1;
    const DB_STORE = 'anchors';
    /** 超过这个大小的附件不进存档（例如拖进来的视频），避免把浏览器配额吃光。 */
    const MAX_ARCHIVE_BYTES = 12 * 1024 * 1024;

    const markerOf = (n) => MARKER_PREFIX + n + MARKER_SUFFIX;

    /** 胶囊上显示的字。 */
    const labelOf = (n) => '图' + n;

    /** 文本里已用过的最大编号。 */
    function maxAnchorIndex(text) {
      let max = 0;
      MARKER_RE.lastIndex = 0;
      let hit;
      while ((hit = MARKER_RE.exec(text)) !== null) {
        const n = Number(hit[1]);
        if (Number.isFinite(n) && n > max) max = n;
      }
      return max;
    }

    /** 文本里出现过的编号，按出现顺序去重。 */
    function numbersIn(text) {
      const out = [];
      MARKER_RE.lastIndex = 0;
      let hit;
      while ((hit = MARKER_RE.exec(text)) !== null) {
        const n = Number(hit[1]);
        if (Number.isFinite(n) && out.indexOf(n) === -1) out.push(n);
      }
      return out;
    }

    /**
     * 把文本 + 编号变成宿主认的语义文档（text + references），
     * 交给 setDraft 就会重建芯片而不是纯文字。
     * @param text - 已经排好序的剪贴板文本。
     * @param invalidNumbers - 找不到图片的编号，芯片标成失效（宿主有对应样式）。
     * @returns { text, references }
     */
    function buildSemantic(text, invalidNumbers) {
      const references = [];
      MARKER_RE.lastIndex = 0;
      let hit;
      while ((hit = MARKER_RE.exec(text)) !== null) {
        const n = Number(hit[1]);
        references.push({
          source: SOURCE,
          ref: SOURCE + ':' + n,
          offset: hit.index,
          length: hit[0].length,
          label: labelOf(n),
          appearance: APPEARANCE,
          clipboardText: hit[0],
          ...(invalidNumbers !== undefined && invalidNumbers.has(n) ? { invalid: true } : {}),
        });
      }
      return { text, references };
    }

    /**
     * 删掉指定编号的锚点，剩下的按**文本出现顺序**重新编号成 1..k。
     * @returns { text, order }：新文本，以及 order[新编号-1] = 旧编号。
     */
    function rewriteDraft(text, removeNumbers) {
      let next = text;
      for (const n of removeNumbers) {
        const marker = markerOf(n);
        const at = next.indexOf(marker);
        if (at !== -1) next = next.slice(0, at) + next.slice(at + marker.length);
      }

      const order = [];
      next = next.replace(MARKER_RE, (_m, digits) => {
        order.push(Number(digits));
        return markerOf(order.length);
      });
      return { text: next, order };
    }

    /** 供控制台查看：把文本切成有序 parts（只遍历、不排序）。 */
    function serialize(text) {
      const parts = [];
      let cursor = 0;
      let textLength = 0;
      MARKER_RE.lastIndex = 0;
      let hit;
      while ((hit = MARKER_RE.exec(text)) !== null) {
        if (hit.index > cursor) {
          const chunk = text.slice(cursor, hit.index);
          parts.push({ type: 'text', text: chunk, anchor: textLength });
          textLength += chunk.length;
        }
        parts.push({
          type: 'image',
          marker: hit[0],
          localId: 'anchor-' + hit[1],
          anchor: textLength,
        });
        cursor = hit.index + hit[0].length;
      }
      if (cursor < text.length) {
        parts.push({ type: 'text', text: text.slice(cursor), anchor: textLength });
      }
      return parts;
    }

    // ── 本地存档（IndexedDB）────────────────────────────────────────────

    let dbPromise;

    function openDb() {
      if (dbPromise !== undefined) return dbPromise;
      if (typeof indexedDB === 'undefined') return Promise.reject(new Error('indexedDB unavailable'));
      dbPromise = new Promise((resolve, reject) => {
        let request;
        try {
          request = indexedDB.open(DB_NAME, DB_VERSION);
        } catch (error) {
          reject(error);
          return;
        }
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('indexedDB open failed'));
      }).catch((error) => {
        dbPromise = undefined;
        throw error;
      });
      return dbPromise;
    }

    /** 读一个会话的存档（没有就返回空对象）。任何失败都当作没有存档。 */
    async function readAnchors(sessionId) {
      try {
        const db = await openDb();
        return await new Promise((resolve, reject) => {
          const tx = db.transaction(DB_STORE, 'readonly');
          const request = tx.objectStore(DB_STORE).get(sessionId);
          request.onsuccess = () => {
            const value = request.result;
            resolve(value !== null && typeof value === 'object' ? value : {});
          };
          request.onerror = () => reject(request.error);
        });
      } catch (error) {
        console.warn('[image-anchor] 读取图片存档失败：', error);
        return {};
      }
    }

    /** 写一个会话的存档；空对象就把这条记录删掉。 */
    async function writeAnchors(sessionId, anchors) {
      try {
        const db = await openDb();
        await new Promise((resolve, reject) => {
          const tx = db.transaction(DB_STORE, 'readwrite');
          const store = tx.objectStore(DB_STORE);
          try {
            if (Object.keys(anchors).length === 0) store.delete(sessionId);
            else store.put(anchors, sessionId);
          } catch (error) {
            reject(error);
            return;
          }
          tx.oncomplete = () => resolve(undefined);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      } catch (error) {
        console.warn('[image-anchor] 写入图片存档失败：', error);
      }
    }

    function AnchorWatcher(props) {
      const { useInput, inputActions, sessionId, ctx } = props;
      const input = useInput((s) => s);
      const draft = (input && input.draft) || '';
      const ids = (input && input.attachmentIds) || [];
      const idsKey = ids.join('\u0001');

      const draftRef = React.useRef(draft);
      draftRef.current = draft;
      const idsRef = React.useRef(ids);
      idsRef.current = ids;
      const seenRef = React.useRef(undefined);
      /** attachmentId → 编号。 */
      const mapRef = React.useRef(new Map());
      /** 编号 → 附件记录（存档的内存副本）。 */
      const anchorsRef = React.useRef({});
      const loadedRef = React.useRef(false);
      /** 刚由插件重新挂上的附件：宿主补发 ids 时不要再插一遍芯片。 */
      const suppressRef = React.useRef(new Set());
      const reconcilingRef = React.useRef(false);

      /** 取根上下文里的会话/会话服务（拿不到就降级）。 */
      const getService = (name) => {
        try {
          return ctx && typeof ctx.get === 'function' ? ctx.get(name) : undefined;
        } catch (_error) {
          return undefined;
        }
      };
      const conversationOf = () => getService('conversation');

      /** 取当前 Session 的作用域 ctx（插芯片要往它上面发事件）。 */
      const scopeOf = () => {
        try {
          const sessions = ctx && typeof ctx.get === 'function' ? ctx.get('sessions') : undefined;
          if (!sessions || typeof sessions.scope !== 'function' || !sessionId) return undefined;
          return sessions.scope(sessionId);
        } catch {
          return undefined;
        }
      };

      /** 只有普通会话才由宿主暂存图片上传；子会话的图片随消息内联。 */
      const isOrdinarySession = () => {
        try {
          const sessions = getService('sessions');
          const binding = sessions && typeof sessions.binding === 'function' ? sessions.binding(sessionId) : undefined;
          if (binding === undefined) return true;
          return binding.session.getSnapshot().subagent === null;
        } catch {
          return true;
        }
      };

      const persistAnchors = () => {
        if (!sessionId) return;
        void writeAnchors(sessionId, anchorsRef.current);
      };

      /** 把宿主附件对象的字节记进内存存档。 */
      const remember = (attachment, number) => {
        try {
          if (!attachment || !attachment.file) return;
          if (typeof attachment.file.size === 'number' && attachment.file.size > MAX_ARCHIVE_BYTES) {
            console.warn('[image-anchor] 附件太大，不存本地副本：', attachment.file.size, attachment.file.name);
            return;
          }
          anchorsRef.current[number] = {
            file: attachment.file,
            mediaType: attachment.file.type || 'application/octet-stream',
            name: attachment.file.name || '',
            width: attachment.width,
            height: attachment.height,
          };
        } catch (error) {
          console.warn('[image-anchor] 记录图片存档失败：', error);
        }
      };

      /** 存档记录 → 可以重新交给宿主的 File。 */
      const toFile = (record, number) => {
        const type = record.mediaType || 'image/png';
        const fallbackName = 'image-' + number + (type === 'image/png' ? '.png' : '');
        return new File([record.file], record.name || fallbackName, { type, lastModified: Date.now() });
      };

      /** 让宿主插一个芯片；成功返回 true。 */
      const insertChip = (actx, number) => {
        if (!actx || typeof actx.bail !== 'function') return false;
        try {
          const span = inputActions.captureInsertion();
          const reference = {
            source: SOURCE,
            ref: SOURCE + ':' + number,
            label: labelOf(number),
            appearance: APPEARANCE,
            clipboardText: markerOf(number),
          };
          return actx.bail(actx, 'slash/input-insert-reference', { reference, span }) === true;
        } catch {
          return false;
        }
      };

      /** 降级：插纯文本标记。 */
      const insertPlain = (number) => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const span = inputActions.captureInsertion();
          if (inputActions.insertText(markerOf(number), span)) return true;
        }
        return false;
      };

      /**
       * 把「草稿里的芯片」和「宿主的活附件」对齐：
       *   1) 活附件先认领编号（重挂载后 map 会空）；
       *   2) 存档里有字节的编号 → 重新挂成草稿附件；
       *   3) 剩下认不出图片的编号 → 芯片标失效，不再假装有图。
       * 只在会话挂载后跑一次，且不并发。
       */
      const reconcile = async () => {
        if (reconcilingRef.current || !loadedRef.current || !sessionId) return;
        reconcilingRef.current = true;
        try {
          const conversation = conversationOf();
          const text = draftRef.current || '';
          const numbers = numbersIn(text);
          if (numbers.length === 0 || !conversation || typeof conversation.resolveDraftAttachments !== 'function') return;

          const attachments = conversation.resolveDraftAttachments(idsRef.current || []);
          const byId = new Map();
          for (const attachment of attachments) byId.set(attachment.id, attachment);

          const covered = new Set();
          for (const [id, number] of mapRef.current) {
            if (byId.has(id)) covered.add(number);
          }
          // 宿主还活着的附件（旧版本留下的草稿，或刚被带过来的草稿）：按顺序认领编号。
          const usedNumbers = new Set(mapRef.current.values());
          let stored = false;
          for (const id of idsRef.current || []) {
            if (mapRef.current.has(id)) continue;
            const attachment = byId.get(id);
            if (attachment === undefined) continue;
            const number = numbers.find((candidate) => !usedNumbers.has(candidate));
            if (number === undefined) break;
            mapRef.current.set(id, number);
            usedNumbers.add(number);
            covered.add(number);
            remember(attachment, number);
            stored = true;
          }
          if (stored) persistAnchors();

          // 存档里有字节、宿主已经丢掉的 → 重新挂成草稿附件。
          const missing = numbers.filter((number) => !covered.has(number));
          const files = [];
          const fileNumbers = [];
          for (const number of missing) {
            const record = anchorsRef.current[number];
            if (!record || !record.file) continue;
            try {
              files.push(toFile(record, number));
              fileNumbers.push(number);
            } catch (error) {
              console.warn('[image-anchor] 还原图片失败：', error);
            }
          }
          if (files.length > 0 && typeof conversation.createDrafts === 'function') {
            try {
              const drafts = conversation.createDrafts(sessionId, files, isOrdinarySession());
              const fresh = drafts.map((draftEntry) => draftEntry.id);
              fresh.forEach((id, index) => {
                suppressRef.current.add(id);
                mapRef.current.set(id, fileNumbers[index]);
                covered.add(fileNumbers[index]);
              });
              if (fresh.length > 0 && inputActions.addAttachments(fresh) !== false) {
                console.log('[image-anchor] 已从本地存档恢复', fresh.length, '个附件');
              }
            } catch (error) {
              console.warn('[image-anchor] 重新挂载附件失败：', error);
            }
          }

          // 仍然没有图片的编号：标失效（视觉上就能看出这个锚点是坏的）。
          const lost = numbers.filter((number) => !covered.has(number));
          if (lost.length > 0 && draftRef.current === text) {
            console.warn('[image-anchor] 这些锚点找不到图片，已标为失效：', lost);
            inputActions.setDraft(buildSemantic(text, new Set(lost)));
          }
        } catch (error) {
          console.warn('[image-anchor] 对齐附件失败：', error);
        } finally {
          reconcilingRef.current = false;
        }
      };

      // ── 挂载/换会话：读存档 → 对齐一次 ───────────────────────────────
      React.useEffect(() => {
        let cancelled = false;
        loadedRef.current = false;
        mapRef.current = new Map();
        anchorsRef.current = {};
        suppressRef.current = new Set();
        if (!sessionId) return undefined;

        void readAnchors(sessionId).then((stored) => {
          if (cancelled) return;
          anchorsRef.current = stored;
          loadedRef.current = true;
          void reconcile();
        });
        return () => {
          cancelled = true;
        };
      }, [sessionId]);

      // ── 附件增删：插芯片、摘芯片、存档、重排 ─────────────────────────
      React.useEffect(() => {
        const prev = seenRef.current;
        seenRef.current = ids;
        if (prev === undefined) {
          console.log('[image-anchor] baseline attachments =', ids.length);
          if (loadedRef.current) void reconcile();
          return;
        }

        const removed = prev.filter((id) => ids.indexOf(id) === -1);
        const added = ids.filter((id) => prev.indexOf(id) === -1);
        let working = draftRef.current || '';
        let dirty = false;

        // ── 删除：摘掉芯片并重新编号（走语义文档，芯片不退化）──────
        if (removed.length > 0) {
          const removedNumbers = [];
          for (const id of removed) {
            const number = mapRef.current.get(id);
            mapRef.current.delete(id);
            if (number !== undefined) removedNumbers.push(number);
          }
          if (removedNumbers.length > 0) {
            const rewritten = rewriteDraft(working, removedNumbers);
            // 存档跟着编号一起重排。
            const nextAnchors = {};
            rewritten.order.forEach((oldNumber, index) => {
              const record = anchorsRef.current[oldNumber];
              if (record !== undefined) nextAnchors[index + 1] = record;
            });
            anchorsRef.current = nextAnchors;
            dirty = true;
            // attachmentId → 新编号。
            const rebuilt = new Map();
            rewritten.order.forEach((oldNumber, index) => {
              for (const [id, number] of mapRef.current) {
                if (number === oldNumber) {
                  rebuilt.set(id, index + 1);
                  break;
                }
              }
            });
            mapRef.current = rebuilt;
            if (rewritten.text !== working) {
              inputActions.setDraft(buildSemantic(rewritten.text));
              working = rewritten.text;
              draftRef.current = rewritten.text;
              console.log('[image-anchor] removed', removedNumbers, '→', JSON.stringify(rewritten.text));
            }
          }
        }

        // ── 新增：在光标处插芯片，并把字节记进存档 ──────────────────
        if (added.length > 0) {
          const conversation = conversationOf();
          const actx = scopeOf();
          let index = maxAnchorIndex(working);
          for (const id of added) {
            if (suppressRef.current.has(id)) {
              suppressRef.current.delete(id);
              continue;
            }
            index += 1;
            let ok = false;
            for (let attempt = 0; attempt < 3 && !ok; attempt += 1) ok = insertChip(actx, index);
            if (!ok) {
              ok = insertPlain(index);
              if (ok) console.warn('[image-anchor] 芯片通道不可用，已降级为纯文本标记', markerOf(index));
            }
            if (!ok) {
              index -= 1;
              continue;
            }
            mapRef.current.set(id, index);
            if (conversation && typeof conversation.resolveDraftAttachments === 'function') {
              const [attachment] = conversation.resolveDraftAttachments([id]);
              if (attachment !== undefined) {
                remember(attachment, index);
                dirty = true;
              }
            }
          }
        }

        // ── 全清：编号归零、存档清空 ────────────────────────────────
        if (ids.length === 0 && working === '') {
          mapRef.current.clear();
          if (Object.keys(anchorsRef.current).length > 0) {
            anchorsRef.current = {};
            dirty = true;
          }
        }

        if (dirty) persistAnchors();
      }, [idsKey]);

      React.useEffect(() => {
        if (draft.indexOf(MARKER_PREFIX) === -1) return;
        console.log('[image-anchor] parts =', JSON.stringify(serialize(draft), null, 2));
      }, [draft]);

      return null;
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        function Entry(props) {
          const ready =
            props &&
            typeof props.useInput === 'function' &&
            props.inputActions !== undefined;
          if (!ready) {
            console.warn('[image-anchor] 输入通道未注入：props.useInput / props.inputActions 缺失');
            return null;
          }
          return React.createElement(AnchorWatcher, Object.assign({}, props, { ctx }));
        }

        // 注册这个 source 的序列化器：发送前宿主会用 codec 把每个芯片还原成文本，
        // 没有它就会报 `no serializer for reference source "image-anchor"` 并拒绝发送。
        ctx.inject(['inputTriggers'], (scope) => {
          const hub = scope.get('inputTriggers');
          if (!hub || typeof hub.registerSource !== 'function') {
            const message = '图片锚点：拿不到 inputTriggers 服务，带芯片的消息将无法发送';
            console.error('[image-anchor]', message);
            try {
              window.alert(message);
            } catch {
              /* 忽略 */
            }
            return;
          }
          try {
            scope.effect(
              () =>
                hub.registerSource({
                  trigger: TRIGGER,
                  name: SOURCE,
                  order: 500,
                  codec: {
                    /** 复制/持久化时用文本投影（0.4 的 ReferenceCodec 也要求这一项）。 */
                    clipboardText(ref) {
                      const digits = String(ref).slice(SOURCE.length + 1);
                      return MARKER_PREFIX + digits + MARKER_SUFFIX;
                    },
                    /** 把 ref（image-anchor:3）还原成发送用的文本（［图3］）。 */
                    serialize(ref) {
                      const digits = String(ref).slice(SOURCE.length + 1);
                      return Promise.resolve(MARKER_PREFIX + digits + MARKER_SUFFIX);
                    },
                  },
                }),
              'image-anchor: reference codec',
            );
            console.log('[image-anchor] 序列化器已注册（source =', SOURCE, '）');
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            console.error('[image-anchor] 序列化器注册失败：', error);
            try {
              window.alert('图片锚点：序列化器注册失败 —— ' + detail);
            } catch {
              /* 忽略 */
            }
          }
        });

        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.left',
              id: 'image-anchor',
              order: 6,
            },
            Entry,
          ),
        );
      },
    };
  },
});
