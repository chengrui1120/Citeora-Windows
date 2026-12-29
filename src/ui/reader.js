import { call, errorText } from './common.js';
import { translateDialog, providerName } from './translate.js';
import { renderTranslation } from './translation-preview.js';

const words = new Intl.Segmenter(undefined, {granularity:'word'});
function isSingleWord(text) {
  let found = false;
  for (const part of words.segment(text)) {
    if (!part.isWordLike) continue;
    if (found) return false;
    found = true;
  }
  return found;
}

// The original Citeora viewer and PDF.js live together in a local frame. Only
// this adapter knows about Windows controls, the library and the IPC callbacks.
const tools = [
  ['select', 'MousePointer2', '选择文字', 'V'],
  ['highlight', 'Highlighter', '高亮', 'H'],
  ['underline', 'Underline', '下划线', 'U'],
  ['strikeout', 'Strikethrough', '删除线', 'S'],
  ['note', 'StickyNote', '便笺', 'N'],
  ['text', 'Type', '文字批注', 'T'],
  ['area', 'SquareDashed', '矩形框', 'A'],
  ['ink', 'PenLine', '手写', 'P'],
  ['eraser', 'Eraser', '擦除笔迹', 'E'],
];

const themes = {
  original: ['原色', '#ffffff', '#000000', '#e7e8ea'],
  paper: ['纸色', '#fbf1dc', '#483b2e', '#ded8cc'],
  mint: ['浅绿', '#e5f4ea', '#193828', '#cfded5'],
  night: ['夜间', '#222733', '#e5e8ed', '#141820'],
};

const labels = {
  released: '文档已关闭', invalidSize: '文件大小无效', transferring: '读取本地文件中…',
  parsing: '正在解析 PDF…', incomplete: '文件不完整', loadFailed: '无法打开 PDF，',
  outline: '目录', thumbnails: '缩略图', outlineLoading: '正在加载目录…',
  outlineEmpty: '这份文档没有目录', follow: '跟随', marks: '标注', empty: '还没有标注',
  copy: '复制', translate: '翻译', note: '便笺', text: '文字', textHighlight: '高亮', underline: '下划线',
  strikeout: '删除线', area: '矩形框', ink: '手写', filter: '所有类型',
  colors: '所有颜色', page: '页', close: '关闭',
};

function button(name, icon, title) {
  return `<button type="button" data-command="${name}" data-icon="${icon}" title="${title}" aria-label="${title}"></button>`;
}

function makeReader(title) {
  const node = document.createElement('section');
  node.className = 'cite-reader';
  node.setAttribute('aria-label', title || 'PDF 阅读器');
  node.innerHTML = `
    <div class="cr-toolbar" role="toolbar" aria-label="PDF 阅读与标注">
      <div class="cr-group">
        ${button('close', 'ArrowLeft', '返回文献库')}
        ${button('outline', 'PanelLeft', '目录与缩略图')}
      </div>
      <div class="cr-group">
        ${button('previous', 'ChevronLeft', '上一页 (Page Up)')}
        <input class="cr-page" inputmode="numeric" aria-label="页码" title="输入页码并按 Enter 跳转" maxlength="7" value="1">
        <span class="cr-total">/ …</span>
        ${button('next', 'ChevronRight', '下一页 (Page Down)')}
      </div>
      <div class="cr-group">
        ${button('out', 'Minus', '缩小 (Ctrl+-)')}
        <select class="cr-zoom" aria-label="缩放" title="缩放方式">
          <option value="width">适合宽度</option><option value="page">整页显示</option>
          ${[50, 75, 100, 125, 150, 200, 300, 400].map(n => `<option value="${n}">${n}%</option>`).join('')}
          <option value="custom" hidden></option>
        </select>
        ${button('in', 'Plus', '放大 (Ctrl++)')}
        ${button('spread', 'Columns2', '双页阅读')}
      </div>
      <div class="cr-group cr-drawing">
        ${tools.map(([name,icon,label,key]) => button(name,icon,`${label} (${key})`)).join('')}
        <input class="cr-color" type="color" aria-label="标注颜色" title="标注颜色" value="#ffd400">
      </div>
      <div class="cr-group">
        ${button('undo', 'Undo2', '撤销标注 (Ctrl+Z)')}
        ${button('redo', 'Redo2', '重做标注 (Ctrl+Y)')}
        ${button('marks', 'NotebookPen', '全部标注')}
      </div>
      <div class="cr-group cr-options">
        <select class="cr-theme" aria-label="阅读主题" title="阅读主题">
          ${Object.entries(themes).map(([id,t]) => `<option value="${id}">${t[0]}</option>`).join('')}
        </select>
        ${button('translate', 'Languages', '翻译选中文字或输入原文')}
        ${button('find', 'Search', '搜索 PDF (Ctrl+F)')}
      </div>
    </div>
    <div class="cr-stage">
      <div class="cr-search" role="search" hidden>
        <input type="search" placeholder="搜索 PDF" aria-label="搜索 PDF">
        <span class="cr-hits" role="status"></span>
        ${button('prevHit', 'ChevronUp', '上一个匹配项 (Shift+Enter)')}
        ${button('nextHit', 'ChevronDown', '下一个匹配项 (Enter)')}
        ${button('hideFind', 'X', '关闭搜索 (Esc)')}
      </div>
      <aside class="cr-translation" hidden>
        <div class="between">
          <strong></strong>
          <div class="flex">
            ${button('copyTranslation', 'Copy', '复制译文')}
            ${button('hideTranslation', 'X', '关闭')}
          </div>
        </div>
        <div class="cr-result" role="status" dir="auto" translate="no"></div>
      </aside>
      <div class="cr-progress" role="status">正在加载 PDF…</div>
    </div>`;
  for (const el of node.querySelectorAll('button[data-icon]')) {
    const shape = window.lucide?.icons?.[el.dataset.icon];
    if (shape) {
      el.append(window.lucide.createElement(shape, {'aria-hidden': true}));
      if (el.dataset.command === 'translate') el.append('翻译');
    }
    else el.textContent = el.title.split(' (')[0];
  }
  return node;
}

export function mountReader(host, item, {load, save, notify, close, openUrl, unavailable}) {
  const root = makeReader(item.title);
  const get = selector => root.querySelector(selector);
  const cmd = name => get(`[data-command="${name}"]`);
  const page = get('.cr-page'), total = get('.cr-total'), zoom = get('.cr-zoom');
  const color = get('.cr-color'), theme = get('.cr-theme'), progress = get('.cr-progress');
  const search = get('.cr-search'), query = get('[type="search"]'), hits = get('.cr-hits');
  const translation = get('.cr-translation'), result = get('.cr-result');
  let translationTimer, translationEpoch = 0, lastSelection = -1, translationText = '';
  const frame = document.createElement('iframe');
  frame.title = item.title || 'PDF 阅读器';
  frame.src = new URL('./pdfjs/pdf_viewer.html', import.meta.url).href;
  let resolveLoad;
  const loaded = new Promise(resolve => { resolveLoad = resolve; });
  frame.addEventListener('load', resolveLoad, {once: true});
  const initial = item.reader || {};
  color.value = /^#[0-9a-f]{6}$/i.test(initial.color) ? initial.color : '#ffd400';
  theme.value = Object.hasOwn(themes, initial.theme) ? initial.theme : 'original';
  let viewer, ready = false, stopped = false, selected = 'select', lastKey = '';
  let saveFailed = false, lastPoll = '';
  let poll, searchTimer, searchQuery = '', writing = null, pending = null;
  const controller = new AbortController();
  const events = {signal: controller.signal};
  const state = () => JSON.parse(viewer.getViewerState(false));

  // Save only changed snapshots. Queue writes in order. A tab switch flushes
  // any in-progress edit synchronously before the frame is removed.
  function persist(s) {
    const data = {
      currentPage: s.page, totalPages: s.totalPages, viewMode: s.viewMode,
      fitMode: s.fitMode, zoomScale: s.zoomScale, sidebarMode: s.sidebarMode,
      theme: theme.value, color: color.value,
    };
    const key = JSON.stringify(data) + ':' + s.annotationRevision;
    if (lastKey === key || !s.totalPages) return;
    lastKey = key;
    data.lastReadTime = Date.now();
    data.annotations = JSON.parse(viewer.exportAnnotations());
    // At most one in-flight save and one newer snapshot. A delayed disk
    // write must not retain a full annotation array for every scroll event.
    pending = data;
    if (!writing) writing = flushWrites();
  }

  async function flushWrites() {
    while (pending) {
      const data = pending;
      pending = null;
      try {
        await save(data);
        saveFailed = false;
      } catch (error) {
        if (!saveFailed) notify('未能保存阅读进度和批注。' + errorText(error));
        saveFailed = true;
      }
    }
    writing = null;
  }

  function sync() {
    if (!ready || stopped) return;
    if (!root.isConnected || !frame.contentWindow) return dispose();
    const s = JSON.parse(viewer.getViewerState());
    if (s.toolExited) selected = 'select';
    if (s.searchFocusRequested) showFind();
    if (page !== document.activeElement) page.value = s.page;
    total.textContent = '/ ' + s.totalPages;
    cmd('previous').disabled = s.page <= 1;
    cmd('next').disabled = s.page >= s.totalPages;
    cmd('out').disabled = s.zoomScale <= 0.25;
    cmd('in').disabled = s.zoomScale >= 4;
    cmd('undo').disabled = !viewer.undoStack.length;
    cmd('redo').disabled = !viewer.redoStack.length;
    const percentage = Math.round(100 * s.zoomScale) + '%';
    zoom.querySelector('[value="custom"]').textContent = percentage;
    zoom.title = '当前缩放 ' + percentage;
    zoom.value = s.fitMode;
    const pressed = (name, active) => cmd(name).setAttribute('aria-pressed', String(active));
    pressed('outline', ['outline', 'thumbs'].includes(s.sidebarMode));
    pressed('marks', s.sidebarMode === 'marks');
    pressed('spread', s.viewMode === 'spread');
    pressed('find', !search.hidden);
    for (const [tool] of tools) pressed(tool, tool === selected);
    if (!search.hidden) {
      const found = JSON.parse(viewer.getFindStatus());
      const count = found.current + ' / ' + found.total + (found.truncated ? '+' : '');
      hits.textContent = !query.value.trim() ? '' : found.searching ? '查找中…' : count;
      cmd('nextHit').disabled = cmd('prevHit').disabled = found.searching || !found.total;
    }
    persist(s);
  }

  function dispose() {
    if (stopped) return writing;
    stopped = true;
    dismissTranslation();
    clearInterval(poll);
    clearTimeout(searchTimer);
    controller.abort();
    frame.removeEventListener('load', resolveLoad);
    resolveLoad();
    try {
      if (ready && frame.contentWindow) {
        viewer.finishReaderEditor();
        if (saveFailed) lastKey = '';
        persist(state());
      }
    } catch (error) {
      notify('未能保存阅读进度和批注。' + errorText(error));
    } finally {
      try { if (frame.contentWindow) viewer?.releasePdfDocument?.(); }
      catch { /* Removal also tears down a failed or unavailable viewer. */ }
      finally { root.remove(); }
    }
    return writing;
  }

  function showFind() {
    search.hidden = false;
    query.focus();
    query.select();
  }

  function find(direction = 0) {
    clearTimeout(searchTimer);
    const text = query.value.trim();
    if (searchQuery !== text) {
      searchQuery = text;
      viewer.findText(text);
    } else if (direction > 0) viewer.findNext();
    else if (direction < 0) viewer.findPrevious();
    sync();
  }

  function chooseTool(tool) {
    if (['highlight', 'underline', 'strikeout'].includes(tool)
      && !viewer.getSelection()?.isCollapsed
      && viewer.createAnnotationFromSelection(color.value, tool) === 'ok') return;
    selected = viewer.setAnnotationTool(tool === selected ? 'select' : tool, color.value);
  }

  function recolor() {
    const id = theme.value, night = id === 'night';
    const [,bg,fg,surround] = themes[id];
    viewer.document.body.classList.toggle('night', night);
    const rendering = viewer.setReaderTheme(id, bg, fg);
    viewer.document.documentElement.style.setProperty('--reader-surround-background', surround);
    viewer.setThemeBlendMode(night);
    return rendering;
  }

  function act(action) {
    if (action === 'close') return close();
    if (!ready || stopped) return;
    if (action === 'hideTranslation') return dismissTranslation();
    if (action === 'copyTranslation') {
      return call('copy', translationText).then(() => notify('已复制')).catch(e => notify(errorText(e)));
    }
    dismissTranslation();
    const s = state();
    viewer.finishReaderEditor();
    switch (action) {
      case 'outline': viewer.setSidebarVisible(['outline', 'thumbs'].includes(s.sidebarMode) ? '' : 'outline'); break;
      case 'marks': viewer.setSidebarVisible(s.sidebarMode === 'marks' ? '' : 'marks'); break;
      case 'previous': viewer.renderPage(s.page - 1); break;
      case 'next': viewer.renderPage(s.page + 1); break;
      case 'in': viewer.setZoom(s.zoomScale * 1.15); break;
      case 'out': viewer.setZoom(s.zoomScale / 1.15); break;
      case 'width': viewer.fitWidth(); break;
      case 'spread': viewer.setViewMode(s.viewMode === 'spread' ? 'continuous' : 'spread'); break;
      case 'undo': viewer.undoAnnotation(); break;
      case 'redo': viewer.redoAnnotation(); break;
      case 'find': showFind(); break;
      case 'translate': return translateSelection(JSON.parse(viewer.getSelectionText()));
      case 'prevHit': find(-1); break;
      case 'nextHit': find(1); break;
      case 'hideFind':
        search.hidden = true;
        searchQuery = query.value = '';
        viewer.clearFindText();
        break;
      default: if (tools.some(([name]) => name === action)) chooseTool(action);
    }
    if (!['find', 'prevHit', 'nextHit'].includes(action)) frame.focus();
    sync();
  }

  function keydown(e) {
    if (!ready || e.isComposing || !root.getClientRects().length || e.defaultPrevented) return;
    const key = e.key.toLowerCase();
    const inFrame = e.currentTarget === viewer.document;
    if (!inFrame && e.target.closest('dialog, [role="dialog"]')) return;
    let action;
    if (e.ctrlKey || e.metaKey) {
      action = {f:'find', '+':'in', '=':'in', '-':'out', '0':'width'}[key];
    } else if (key === 'escape' && !translation.hidden) action = 'hideTranslation';
    else if (key === 'escape' && !search.hidden) action = 'hideFind';
    else if (!e.altKey && !e.repeat && !e.target.closest('input, select, textarea, [contenteditable="true"]')) {
      action = tools.find(([, , , letter]) => letter.toLowerCase() === key)?.[0];
    }
    if (action) {
      e.preventDefault();
      e.stopImmediatePropagation();
      act(action);
    }
  }

  async function translateSelection(selection) {
    dismissTranslation();
    const epoch = translationEpoch;
    try {
      const text = selection.text ? await viewer.getTranslationSource(selection.selectionId) : '';
      if (text === null || stopped || epoch !== translationEpoch || !root.getClientRects().length) return;
      await translateDialog(text, 'PDF · 第 ' + selection.page + ' 页');
    } catch (error) {
      if (epoch === translationEpoch) notify(errorText(error));
    }
  }

  function dismissTranslation() {
    clearTimeout(translationTimer);
    translationEpoch++;
    translation.hidden = true;
    translationText = '';
    result.textContent = '';
  }

  async function scheduleTranslation(selection) {
    if (lastSelection === selection.selectionId) return;
    lastSelection = selection.selectionId;
    dismissTranslation();
    const text = selection.text.trim();
    if (!text || selection.truncated || selection.suppress || selection.blocked || selection.pointerActive) return;
    const epoch = translationEpoch;
    const config = await call('translationStatus');
    if (epoch !== translationEpoch || !config.pdfAuto || Array.from(text).length < config.pdfMin ||
        (!config.pdfWords && isSingleWord(text))) return;
    translationTimer = setTimeout(async () => {
      if (stopped || epoch !== translationEpoch || !root.getClientRects().length || document.hidden ||
          document.querySelector('dialog[open]') || selected !== 'select') return;
      const now = JSON.parse(viewer.getSelectionText());
      if (now.selectionId !== selection.selectionId || now.suppress || now.blocked ||
          now.pointerActive || !now.menuRect || now.text !== selection.text) return;
      const {provider, source, target} = config;
      translation.querySelector('strong').textContent = providerName(provider);
      translation.classList.toggle('cr-left', now.rect?.left > frame.clientWidth / 2);
      translation.hidden = false;
      cmd('copyTranslation').disabled = true;
      result.textContent = document.documentElement.lang === 'en' ? 'Translating…' : '正在翻译…';
      try {
        const original = await viewer.getTranslationSource(selection.selectionId);
        if (stopped || epoch !== translationEpoch) return;
        if (!original || document.hidden || !root.getClientRects().length || document.querySelector('dialog[open]')) {
          return dismissTranslation();
        }
        const output = await call('translate', {provider, source, target, text:original, automatic:true});
        if (epoch !== translationEpoch) return;
        translationText = output;
        renderTranslation(result, output);
        cmd('copyTranslation').disabled = false;
      } catch (error) {
        if (epoch === translationEpoch) result.textContent = errorText(error);
      }
    }, config.pdfDelay);
  }

  function readerEvent(id, kind) {
    if (kind === 'selection') {
      const selection = JSON.parse(viewer.getSelectionText());
      if (selection.translate) translateSelection(selection);
      else if (selection.copy) dismissTranslation();
      else scheduleTranslation(selection).catch(e => notify(errorText(e)));
      const text = selection.copy;
      // PDF focus remains in the iframe. Use the same desktop clipboard
      // operation as translation results, including after deferred recognition.
      if (text) call('copy', text).catch(() => notify('无法复制，请使用 Ctrl+C'));
    } else {
      const link = JSON.parse(viewer.getClickedPdfLink());
      if (link?.type === 'external' && /^https?:\/\//i.test(link.url)) {
        if (openUrl) Promise.resolve(openUrl(link.url)).catch(error => notify(errorText(error)));
        else navigator.clipboard.writeText(link.url).then(() => notify('链接已复制')).catch(() => notify('无法复制链接'));
      }
    }
    sync();
  }

  root.addEventListener('click', e => {
    const action = e.target.closest('button[data-command]')?.dataset.command;
    if (action) act(action);
  });
  query.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(find, 250);
  });
  query.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing) find(e.shiftKey ? -1 : 1);
  });
  page.addEventListener('focus', () => page.select());
  page.addEventListener('keydown', e => {
    if (e.key === 'Escape') { page.value = state().page; page.blur(); }
    if (e.key === 'Enter') page.blur();
  });
  page.addEventListener('blur', () => {
    if (!ready || stopped) return;
    const n = Number(page.value);
    if (Number.isSafeInteger(n) && n > 0) viewer.renderPage(n);
    page.value = state().page;
    sync();
  });
  zoom.addEventListener('change', () => {
    if (['page', 'width'].includes(zoom.value)) viewer.fitWidth(zoom.value);
    else viewer.setZoom(Number(zoom.value) / 100);
    frame.focus();
    sync();
  });
  color.addEventListener('input', () => { viewer.setToolColor(color.value); sync(); });
  theme.addEventListener('change', () => { recolor(); frame.focus(); sync(); });

  root.querySelectorAll('button:not([data-command="close"]),input,select').forEach(el => el.disabled = true);
  get('.cr-stage').append(frame);
  host.replaceChildren(root);
  // The tab must be able to abort while the frame, IPC read or PDF parser
  // is still loading. Never wait for the first page before exposing dispose.
  async function initialize() {
    try {
      await loaded;
      if (stopped) return;
      const bytes = await load();
      if (stopped || !frame.contentWindow) return;
      viewer = frame.contentWindow;
      if (!viewer.openPdfBytes) throw new Error('本地阅读组件未加载');
      if (!bytes?.byteLength) throw new Error('附件为空');
      viewer.setViewerMessages(labels);
      viewer.setTranslationEnabled(true);
      viewer.configureReader(initial.viewMode, initial.zoomScale, initial.fitMode || 'width');
      await recolor();
      if (stopped || !frame.contentWindow) return;
      viewer.setToolColor(color.value);
      viewer.loadAnnotations(structuredClone(initial.annotations ?? []), 1, 0, false);
      viewer.CiteoraAnnotations = {
        changed() { sync(); },
        readerEvent, editorChanged() {}, selectionCleared() {},
      };
      const count = await viewer.openPdfBytes(bytes, initial.currentPage ?? initial.page ?? 1);
      if (stopped || !frame.contentWindow) return;
      if (count === 'cancelled') {
        await unavailable?.();
        return;
      }
      if (count === 'failed') {
        if (/password/i.test(viewer.__pdfParseError)) throw new Error('请使用已解锁的 PDF 文件');
        throw new Error(viewer.__pdfParseError || '文件格式错误');
      }
      ready = true;
      viewer.setThemeBlendMode(theme.value === 'night');
      viewer.setSidebarVisible(initial.sidebarMode || '');
      root.querySelectorAll('button,input,select').forEach(el => el.disabled = false);
      progress.hidden = true;
      viewer.document.addEventListener('keydown', keydown, {...events, capture:true});
      for (const name of ['pointerdown', 'selectionchange', 'copy']) {
        viewer.document.addEventListener(name, dismissTranslation, {...events, capture:true});
      }
      document.addEventListener('keydown', keydown, {...events, capture:true});
      viewer.document.addEventListener('wheel', e => {
        if (e.ctrlKey) { e.preventDefault(); act(e.deltaY < 0 ? 'in' : 'out'); }
      }, {...events, passive:false});
      window.addEventListener('pagehide', dispose, events);
      sync();
      // Poll only for gestures or searches handled inside the original viewer.
      poll = setInterval(() => {
        if (!root.isConnected || !frame.contentWindow) return dispose();
        const status = viewer.getViewerState(false) + (search.hidden ? '' : viewer.getFindStatus());
        if (status !== lastPoll) {
          lastPoll = status;
          sync();
        }
      }, 200);
    } catch (error) {
      if (stopped) return;
      const reason = errorText(error);
      progress.textContent = '无法打开 PDF。' + (/^[\x00-\x7f]+$/.test(reason) ? '请检查文件是否完整、是否需要密码。' : reason);
      notify(progress.textContent);
      if (!ready) {
        try { viewer?.releasePdfDocument?.(); }
        finally {
          frame.remove();
          await unavailable?.();
        }
      }
    }
  }
  return {ready: initialize(), dispose};
}
