'use strict';

const CDN = 'https://cdn.jsdelivr.net/npm/';
const MERMAID_URL = CDN + 'mermaid@12.2.0/dist/mermaid.min.js';
const FOOTNOTE_URL = CDN + 'marked-footnote@1.4.0/dist/index.umd.js';
const KATEX_URL = CDN + 'katex@0.18.11/dist/katex.min.js';
const KATEX_CSS_URL = CDN + 'katex@0.18.11/dist/katex.min.css';
const MARKED_KATEX_URL = CDN + 'marked-katex-extension@5.1.13/lib/index.umd.js'; // needs katex < 0.19
const POLL_MS = 1000;
const RECENT_MAX = 10;
const ABOUT_URL = 'about.md';

const $ = (id) => document.getElementById(id);
const content = $('content');
const toc = $('toc');
const scroller = $('scroller');
const tabsEl = $('tabs');
const noticeEl = $('notice');
const conflictEl = $('conflict');
const aboutNoticeEl = $('about-notice');
const layoutEl = $('layout');
const editorPane = $('editor-pane');
const editor = $('editor');
const emptyHtml = content.innerHTML;

// Open documents. Each tab: { id, name, text, handle, lastModified, size, scrollTop, unavailable, needsPermission,
// builtin, plus the editor's: editing, untitled, dirty, baseText, crlf, spellcheck, lang, editorScroll, selStart,
// selEnd, aboutEdited (all saved with the session), and conflict, diskModified, saving, history (not saved) }.
// `handle` is a FileSystemFileHandle, only where supported (Chrome/Edge); without it a tab can't auto-refresh.
// `needsPermission`: restored after a reload, the browser wants a click before reading the file again.
// `text` always has \n line ends (a textarea can't hold \r\n); `crlf` puts them back when saving.
// `untitled`: a new document that lives only in the app (autosaved with the session) until it's saved as a file.
// `dirty`: edited since it was read from or written to its file; `baseText` is that file version, kept so undoing
// back to it clears `dirty`. `conflict`: the file changed on disk while dirty (see checkForChanges).
const tabs = [];
let active = null;
let tabCounter = 0;
let mermaidCounter = 0;
let renderGen = 0;          // lets an in-flight Mermaid render notice it has been superseded

/* ---------- Theme ---------- */

// The theme list lives in the <select> in index.html; the inline script in <head> applies the
// saved theme before first paint, this keeps it in sync and handles changes.
const themeSelect = $('theme-select');
const THEMES = [...themeSelect.options].map((o) => o.value);
let theme = document.documentElement.dataset.theme;
const DEFAULT_THEME = 'dark-carbon'; // also in the inline script in index.html
if (!THEMES.includes(theme)) theme = DEFAULT_THEME;

function isDark() {
  return theme.startsWith('dark');
}

function applyTheme() {
  document.documentElement.dataset.theme = theme;
  themeSelect.value = theme;
  const dark = isDark();
  $('hljs-light').disabled = dark;
  $('hljs-dark').disabled = !dark;
  $('theme-color').content = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim();
}

// Picked with the mouse: hand focus back to the document, or the arrow keys would keep changing
// the theme instead of scrolling. Keyboard users browsing themes keep focus on the select.
let themeByPointer = false;
themeSelect.addEventListener('pointerdown', () => { themeByPointer = true; });
themeSelect.addEventListener('keydown', () => { themeByPointer = false; });
themeSelect.addEventListener('change', () => {
  theme = themeSelect.value;
  try { localStorage.setItem('mde-theme', theme); } catch (e) { /* storage unavailable */ }
  applyTheme();
  if (active) render(active.text, previewTop()); // Mermaid needs re-rendering for its theme
  if (themeByPointer) focusDocument();
  themeByPointer = false;
});
applyTheme();

/* ---------- Table of contents toggle ---------- */

let tocVisible = true;
try { tocVisible = localStorage.getItem('mde-toc') !== 'off'; } catch (e) { /* ignore */ }

function applyToc() {
  toc.classList.toggle('hidden', !tocVisible);
  $('toc-btn').setAttribute('aria-pressed', String(tocVisible));
}
$('toc-btn').addEventListener('click', (e) => {
  tocVisible = !tocVisible;
  try { localStorage.setItem('mde-toc', tocVisible ? 'on' : 'off'); } catch (err) { /* ignore */ }
  applyToc();
  if (e.detail) focusDocument();
});
applyToc();

/* ---------- Full-width toggle ---------- */

let wide = false;
try { wide = localStorage.getItem('mde-wide') === 'on'; } catch (e) { /* ignore */ }

function applyWide() {
  content.classList.toggle('wide', wide);
  $('wide-btn').setAttribute('aria-pressed', String(wide));
}
$('wide-btn').addEventListener('click', (e) => {
  wide = !wide;
  try { localStorage.setItem('mde-wide', wide ? 'on' : 'off'); } catch (err) { /* ignore */ }
  applyWide();
  if (e.detail) focusDocument();
});
applyWide();

/* ---------- Toast (size changes, small errors) ---------- */

const toastEl = $('toast');
let toastTimer = null;
function toast(text) {
  toastEl.textContent = text;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 1200);
}

/* ---------- Sizing: interface scale (everything) and text zoom (the document only) ---------- */

// Every length in style.css is in rem/em. The interface scale multiplies the root font size
// (--ui-scale on <html>, applied before first paint by the inline script in index.html); text zoom
// (--zoom on #content) multiplies the document on top of it. Both are set from the Aa panel; text
// zoom also with Ctrl +/-/0, Ctrl+wheel and a pinch.
const SCALE_STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3];
const ZOOM_STEPS = [0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5];

function storedStep(key, steps) {
  try {
    const v = parseFloat(localStorage.getItem(key));
    if (steps.includes(v)) return v;
  } catch (e) { /* ignore */ }
  return 1;
}

let uiScale = storedStep('mde-scale', SCALE_STEPS);
let zoom = storedStep('mde-zoom', ZOOM_STEPS);
document.documentElement.style.setProperty('--ui-scale', uiScale);
layoutEl.style.setProperty('--zoom', zoom); // inherited by the document and the editor

const nextStep = (steps, v, dir) => steps[Math.max(0, Math.min(steps.length - 1, steps.indexOf(v) + dir))];
const percent = (v) => Math.round(v * 100) + '%';

// Keep the same relative position in the document across a size change
function keepPosition(change) {
  const range = scroller.scrollHeight - scroller.clientHeight;
  const ratio = range > 0 ? scroller.scrollTop / range : 0;
  change();
  scroller.scrollTop = ratio * (scroller.scrollHeight - scroller.clientHeight);
}

function setScale(s) {
  if (s === uiScale) return;
  keepPosition(() => {
    uiScale = s;
    document.documentElement.style.setProperty('--ui-scale', uiScale);
  });
  try { localStorage.setItem('mde-scale', String(uiScale)); } catch (e) { /* ignore */ }
  sizeChanged('Interface ' + percent(uiScale));
}

function setZoom(z) {
  if (z === zoom) return;
  keepPosition(() => {
    zoom = z;
    layoutEl.style.setProperty('--zoom', zoom);
  });
  try { localStorage.setItem('mde-zoom', String(zoom)); } catch (e) { /* ignore */ }
  sizeChanged('Text ' + percent(zoom));
}

const scaleBy = (dir) => setScale(nextStep(SCALE_STEPS, uiScale, dir));
const zoomBy = (dir) => setZoom(nextStep(ZOOM_STEPS, zoom, dir));

/* The Aa panel (a popover, so it's in the top layer and light-dismisses) */

const sizeBtn = $('size-btn');
const sizePanel = $('size-panel');
// Without the Popover API (Safari < 17, Firefox < 125) the attribute does nothing, and ':popover-open'
// would even throw, so the panel is shown and hidden by hand there.
const hasPopover = 'popover' in HTMLElement.prototype;
const panelOpen = () => (hasPopover ? sizePanel.matches(':popover-open') : !sizePanel.hidden);
if (!hasPopover) {
  sizePanel.hidden = true;
  sizeBtn.setAttribute('aria-expanded', 'false');
  const show = (open) => {
    sizePanel.hidden = !open;
    if (open) { updateSizePanel(); placeSizePanel(); }
    sizeBtn.setAttribute('aria-expanded', String(open)); // the native popover does this itself
  };
  sizeBtn.addEventListener('click', () => show(sizePanel.hidden));
  document.addEventListener('pointerdown', (e) => {
    if (panelOpen() && !sizePanel.contains(e.target) && !sizeBtn.contains(e.target)) show(false);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && panelOpen()) show(false); });
}

function sizeChanged(label) {
  if (!panelOpen()) { toast(label); return; } // the panel shows the values itself
  updateSizePanel();
  placeSizePanel(); // the button moves when the interface is rescaled
}

function updateSizePanel() {
  $('ui-scale-value').textContent = percent(uiScale);
  $('text-zoom-value').textContent = percent(zoom);
  for (const b of sizePanel.querySelectorAll('button[data-step]')) {
    const [steps, v] = b.dataset.target === 'ui' ? [SCALE_STEPS, uiScale] : [ZOOM_STEPS, zoom];
    b.disabled = nextStep(steps, v, +b.dataset.step) === v;
  }
  $('size-reset').disabled = uiScale === 1 && zoom === 1;
}

// Under the button, right-aligned with it, but kept 8px inside the window: the header wraps at large
// scales, so the button can be anywhere. Needs the panel's size, so it must be displayed.
function placeSizePanel() {
  const r = sizeBtn.getBoundingClientRect();
  const cw = document.documentElement.clientWidth;
  const top = r.bottom + 6;
  sizePanel.style.top = top + 'px';
  sizePanel.style.maxHeight = Math.max(100, innerHeight - top - 8) + 'px';
  const w = sizePanel.offsetWidth;
  sizePanel.style.left = Math.max(8, Math.min(r.right - w, cw - 8 - w)) + 'px';
}

// The panel is only measurable once it's shown, so it stays invisible until 'toggle' has placed it
sizePanel.addEventListener('beforetoggle', (e) => {
  if (e.newState !== 'open') return;
  updateSizePanel();
  sizePanel.style.visibility = 'hidden';
});
window.addEventListener('resize', () => { if (panelOpen()) placeSizePanel(); });
sizePanel.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-step]');
  if (!b) return;
  if (b.dataset.target === 'ui') scaleBy(+b.dataset.step);
  else zoomBy(+b.dataset.step);
  // A button that just got disabled drops focus to the body, and Esc would no longer close the panel
  if (b.disabled) sizePanel.querySelector('button:not(:disabled)')?.focus();
});
$('size-reset').addEventListener('click', () => {
  setScale(1);
  setZoom(1);
  sizePanel.querySelector('button:not(:disabled)')?.focus();
});

// Opened with the mouse or a finger: once it closes, hand focus back to the document so the keys
// scroll it. Not if the closing click went to some other control, which keeps its focus.
let sizeByPointer = false;
sizeBtn.addEventListener('pointerdown', () => { sizeByPointer = true; });
sizeBtn.addEventListener('keydown', () => { sizeByPointer = false; });
sizePanel.addEventListener('toggle', (e) => {
  if (e.newState === 'open') {
    placeSizePanel();
    sizePanel.style.visibility = '';
    return;
  }
  if (!sizeByPointer) return;
  const f = document.activeElement;
  if (f === document.body || f === sizeBtn || sizePanel.contains(f)) focusDocument();
});

/* Pinch on a touch screen: text zoom, one step per 20% change in finger distance. Browser
   pinch-zoom is turned off with touch-action in style.css, so this is the only pinch. Two-finger
   moves are cancelled so the document doesn't also scroll; one-finger scrolling is left alone. */

let pinchDistance = 0;
const fingerDistance = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
scroller.addEventListener('touchstart', (e) => {
  if (e.touches.length === 2) pinchDistance = fingerDistance(e.touches);
}, { passive: true });
scroller.addEventListener('touchmove', (e) => {
  if (!pinchDistance || e.touches.length !== 2) return;
  if (e.cancelable) e.preventDefault();
  const d = fingerDistance(e.touches);
  const ratio = d / pinchDistance;
  if (ratio > 1.2 || ratio < 1 / 1.2) {
    zoomBy(ratio > 1 ? 1 : -1);
    pinchDistance = d;
  }
}, { passive: false });
for (const type of ['touchend', 'touchcancel']) {
  scroller.addEventListener(type, (e) => { if (e.touches.length < 2) pinchDistance = 0; }, { passive: true });
}

// Ctrl+wheel (and touchpad pinch, which arrives as Ctrl+wheel) would zoom the whole app
let wheelZoom = 0;
window.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  wheelZoom += e.deltaY;
  if (Math.abs(wheelZoom) >= 60) {
    zoomBy(wheelZoom < 0 ? 1 : -1);
    wheelZoom = 0;
  }
}, { passive: false });

/* ---------- Smooth scrolling to in-page links ---------- */

// Done here rather than with CSS scroll-behavior, which would also animate the app's own
// scroll restores (tab switches, re-renders).
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
function scrollToAnchor(e) {
  const a = e.target.closest('a[href^="#"]');
  if (!a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
  let id;
  try { id = decodeURIComponent(a.getAttribute('href').slice(1)); } catch (err) { return; }
  const target = id && document.getElementById(id);
  if (!target || !content.contains(target)) return;
  e.preventDefault();
  leader = scroller; // the preview moves, so an open editor follows it (scroll sync)
  lastUserScroll = performance.now();
  target.scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'start' });
  if (e.detail) focusDocument(); // a clicked TOC link would otherwise keep focus in the sidebar
}
toc.addEventListener('click', scrollToAnchor);

// When the user last scrolled the document themselves. A Mermaid render that finishes later (its download
// can take seconds) only puts the old position back if they haven't.
let lastUserScroll = 0;
for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown']) {
  scroller.addEventListener(type, () => { lastUserScroll = performance.now(); }, { passive: true });
}
content.addEventListener('click', scrollToAnchor);

/* ---------- Rendering ---------- */

function slugify(text) {
  return text.toLowerCase().trim()
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-') || 'section';
}

// Headings that belong to the document's own outline (not the footnotes' hidden label)
function docHeadings(selector) {
  return [...content.querySelectorAll(selector)].filter((h) => !h.closest('.footnotes'));
}

// Visible heading text: KaTeX keeps a hidden MathML copy of each formula, and footnote
// references would add their number
function headingText(h) {
  if (!h.querySelector('.katex-mathml, [data-footnote-ref]')) return h.textContent;
  const clone = h.cloneNode(true);
  for (const el of clone.querySelectorAll('.katex-mathml, sup:has([data-footnote-ref])')) el.remove();
  return clone.textContent;
}

// Ids are unique and never one of the app's own (#notice, #toc, …): a heading "Notice" would otherwise
// send its TOC link to the hidden notice bar. An id written in the document's own HTML is kept when free.
function addHeadingIds() {
  const appId = (id) => { const el = document.getElementById(id); return !!el && !content.contains(el); };
  const used = new Set();
  for (const h of docHeadings('h1, h2, h3, h4, h5, h6')) {
    let id = h.getAttribute('id');
    if (!id || used.has(id) || appId(id)) {
      const base = slugify(headingText(h));
      id = base;
      for (let n = 1; used.has(id) || appId(id); n++) id = `${base}-${n}`;
    }
    used.add(id);
    h.id = id;
  }
}

let tocEntries = [];   // [{ a, h }] for highlighting the current section
let currentEntry = null;

function buildToc() {
  toc.textContent = '';
  tocEntries = [];
  currentEntry = null;
  const headings = docHeadings('h1, h2, h3');
  if (headings.length < 2) return; // nothing worth navigating
  for (const h of headings) {
    const a = document.createElement('a');
    a.href = '#' + h.id;
    a.textContent = headingText(h);
    a.className = 'l' + h.tagName[1];
    toc.appendChild(a);
    tocEntries.push({ a, h });
  }
}

// The current section is the last heading that has reached the top of the view
// (or the last one, once the document is scrolled to the bottom).
function updateCurrentSection() {
  if (!tocEntries.length) return;
  const top = scroller.getBoundingClientRect().top + 40;
  let current = null;
  for (const entry of tocEntries) {
    if (entry.h.getBoundingClientRect().top <= top) current = entry;
    else break;
  }
  if (scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) {
    current = tocEntries[tocEntries.length - 1];
  }
  if (current === currentEntry) return;
  if (currentEntry) currentEntry.a.classList.remove('current');
  currentEntry = current;
  if (current) {
    current.a.classList.add('current');
    current.a.scrollIntoView({ block: 'nearest' });
  }
}

/* ---------- Reading progress ---------- */

// A bar at the top of the document and a percentage in the header. Mobile browsers' overlay scrollbars fade
// out after scrolling, and on e-ink they never appear at all. Both are hidden when the document fits in the
// view, and only touched when the whole percentage changes, to keep e-ink repaints down.
const progressEl = $('progress');
const progressFill = $('progress-fill');
const progressPct = $('progress-pct');
let shownPercent = null; // null: hidden

function updateProgress() {
  const range = scroller.scrollHeight - scroller.clientHeight;
  const pct = active && range > 1 ? Math.round(Math.min(1, Math.max(0, scroller.scrollTop / range)) * 100) : null;
  if (pct === shownPercent) return;
  shownPercent = pct;
  progressEl.hidden = progressPct.hidden = pct === null;
  if (pct === null) return;
  progressFill.style.width = pct + '%';
  progressPct.textContent = pct + '%';
}

// Covers everything that changes the scroll range without scrolling: renders, images and Mermaid diagrams
// loading, text zoom, interface scale, window size, the Reconnect notice appearing or going away
const progressObserver = new ResizeObserver(updateProgress);
for (const el of [content, scroller, noticeEl]) progressObserver.observe(el);

let spyFrame = 0;
scroller.addEventListener('scroll', () => {
  if (!spyFrame) spyFrame = requestAnimationFrame(() => { spyFrame = 0; updateCurrentSection(); updateProgress(); });
}, { passive: true });

const scriptPromises = new Map();
function loadScript(url) {
  if (!scriptPromises.has(url)) {
    scriptPromises.set(url, new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = url;
      s.crossOrigin = 'anonymous';
      s.onload = resolve;
      s.onerror = () => { scriptPromises.delete(url); s.remove(); reject(new Error('Could not load ' + url)); };
      document.head.appendChild(s);
    }));
  }
  return scriptPromises.get(url);
}

function loadMermaid() {
  return loadScript(MERMAID_URL).then(() => window.mermaid);
}

// A second marked, only for scroll sync to read the source's block structure (buildAnchors). Its own copies of
// the extensions keep their own state: marked-footnote's is global per copy and only reset by a full
// marked.parse, so tokenizing with the renderer's copy would break its next render.
const blockMarked = new marked.Marked({ gfm: true });
const useExtension = (make) => { marked.use(make()); blockMarked.use(make()); };

// marked extensions, loaded the first time a document looks like it needs them. Until then the
// document renders without them and is re-rendered once they're in.
const extensions = [
  {
    test: /\[\^[^\]\s]+\]/, // footnote reference or definition
    load: async () => {
      await loadScript(FOOTNOTE_URL);
      useExtension(() => window.markedFootnote({ description: 'Footnotes' }));
    },
  },
  {
    test: /\$\$|\$[^\s$][^$\n]*\$/, // $inline$ or $$block$$ math
    load: async () => {
      if (!document.querySelector('link[data-katex]')) {
        const css = document.createElement('link');
        css.rel = 'stylesheet';
        css.crossOrigin = 'anonymous';
        css.href = KATEX_CSS_URL;
        css.dataset.katex = '';
        document.head.appendChild(css);
      }
      await loadScript(KATEX_URL);
      await loadScript(MARKED_KATEX_URL);
      useExtension(() => window.markedKatex({ throwOnError: false }));
    },
  },
];

function loadNeededExtensions(text) {
  const pending = [];
  for (const x of extensions) {
    if (x.ready || !x.test.test(text)) continue;
    if (!x.promise) {
      x.promise = x.load().then(() => { x.ready = true; }, (e) => { x.promise = null; throw e; });
    }
    pending.push(x.promise);
  }
  return pending.length ? Promise.all(pending) : null;
}

/* Front matter: a leading --- block of "key: value" lines, shown as a collapsed table */

function splitFrontMatter(text) {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { meta: null, body: text };
  const meta = parseFrontMatter(m[1]);
  // Anything that doesn't look like YAML means it was a horizontal rule followed by text
  return meta ? { meta, body: text.slice(m[0].length) } : { meta: null, body: text };
}

// Deliberately tiny YAML subset: top-level keys, with indented lines and "- item" lines (list
// items, block scalars, nested maps) folded into the previous key's value. Returns null unless
// every line fits, so ordinary text between two --- lines is never hidden.
function parseFrontMatter(src) {
  const rows = [];
  for (const line of src.split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const kv = /^([^\s#:-][^:]*?):(?:[ \t]+(.*))?$/.exec(line);
    if (kv) {
      rows.push({ key: kv[1].trim(), value: (kv[2] || '').trim(), block: false });
    } else if (rows.length && /^(\s+\S|-(\s|$))/.test(line)) {
      const row = rows[rows.length - 1];
      const item = line.trim().replace(/^-\s*/, '');
      if (/^[|>][-+]?$/.test(row.value)) { row.value = ''; row.block = true; }
      row.value = row.value ? row.value + (row.block ? ' ' : ', ') + item : item;
    } else {
      return null;
    }
  }
  if (!rows.length) return null;
  return rows.map((r) => [r.key, r.value.replace(/^(['"])(.*)\1$/, '$2').replace(/^\[(.*)\]$/, '$1')]);
}

let frontMatterOpen = false;
try { frontMatterOpen = localStorage.getItem('mde-fm') === 'open'; } catch (e) { /* ignore */ }

function frontMatterElement(meta) {
  const details = document.createElement('details');
  details.className = 'front-matter';
  details.open = frontMatterOpen;
  details.addEventListener('toggle', () => {
    frontMatterOpen = details.open;
    try { localStorage.setItem('mde-fm', frontMatterOpen ? 'open' : 'closed'); } catch (e) { /* ignore */ }
  });
  const summary = document.createElement('summary');
  summary.textContent = 'Properties';
  const table = document.createElement('table');
  for (const [key, value] of meta) {
    const tr = table.insertRow();
    const th = document.createElement('th');
    th.textContent = key;
    tr.appendChild(th);
    tr.insertCell().textContent = value;
  }
  details.append(summary, table);
  return details;
}

/* GitHub-style callouts: a blockquote starting with [!NOTE], [!TIP], [!IMPORTANT], [!WARNING] or [!CAUTION] */

const ALERT_TITLES = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' };

function styleAlerts() {
  for (const bq of content.querySelectorAll('blockquote')) {
    const p = bq.firstElementChild;
    const first = p && p.tagName === 'P' ? p.firstChild : null;
    if (!first || first.nodeType !== Node.TEXT_NODE) continue;
    const m = /^\s*\[!(note|tip|important|warning|caution)\][ \t]*(?:\r?\n|$)/i.exec(first.data);
    if (!m) continue;
    first.data = first.data.slice(m[0].length);
    if (p.firstChild && p.firstChild.nodeName === 'BR') p.firstChild.remove();
    if (!p.textContent.trim() && !p.children.length) p.remove();
    const type = m[1].toLowerCase();
    bq.classList.add('alert', 'alert-' + type);
    const title = document.createElement('p');
    title.className = 'alert-title';
    title.textContent = ALERT_TITLES[type];
    bq.prepend(title);
  }
}

/* Copy button on code blocks. The pre is wrapped so the button doesn't scroll away with wide code. */

function addCopyButton(pre) {
  const wrap = document.createElement('div');
  wrap.className = 'code-block';
  pre.replaceWith(wrap);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'copy-btn';
  btn.textContent = 'Copy';
  btn.setAttribute('aria-label', 'Copy code');
  let reset = null;
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(pre.textContent);
      btn.textContent = 'Copied';
    } catch (e) {
      btn.textContent = 'Copy failed';
    }
    clearTimeout(reset);
    reset = setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
  });
  wrap.append(pre, btn);
}

// Rendered diagrams by theme and source. A re-render (typing, auto-refresh, extensions loading) reuses
// them, so unchanged diagrams don't flicker through their source text.
const mermaidCache = new Map();
const MERMAID_CACHE_MAX = 50;
const mermaidKey = (src) => (isDark() ? 'd' : 'l') + '\n' + src;

function placeDiagram(el, svg) {
  el.innerHTML = svg;
  // Mermaid caps the SVG's width at its natural size in px. Rescale that with the interface scale
  // (rem) and text zoom. Not em: the SVG's own stylesheet sets its font-size to 16px.
  const diagram = el.querySelector('svg');
  const w = diagram && diagram.viewBox.baseVal && diagram.viewBox.baseVal.width;
  if (w) diagram.style.maxWidth = `calc(${w / 16}rem * var(--zoom, 1))`;
}

async function renderMermaid(blocks, scrollTop, gen) {
  const started = performance.now();
  let mermaid;
  try {
    mermaid = await loadMermaid();
  } catch (e) {
    for (const el of blocks) el.classList.add('mermaid-error');
    return;
  }
  mermaid.initialize({ startOnLoad: false, theme: isDark() ? 'dark' : 'default', securityLevel: 'strict' });
  for (const el of blocks) {
    if (gen !== renderGen) return;
    const src = el.dataset.source;
    try {
      const { svg } = await mermaid.render('mmd-' + (++mermaidCounter), src);
      mermaidCache.delete(mermaidKey(src));
      mermaidCache.set(mermaidKey(src), svg);
      if (mermaidCache.size > MERMAID_CACHE_MAX) mermaidCache.delete(mermaidCache.keys().next().value);
      placeDiagram(el, svg);
    } catch (e) {
      el.classList.add('mermaid-error');
      el.textContent = 'Mermaid error: ' + (e && e.message ? e.message : e) + '\n\n' + src;
    }
  }
  // Diagrams change the page height, so restore the position once they're in
  if (gen === renderGen) {
    if (lastUserScroll < started) scroller.scrollTop = scrollTop;
    updateCurrentSection();
    previewChanged();
  }
}

function render(text, scrollTop) {
  const gen = ++renderGen;
  const { meta, body } = splitFrontMatter(text);
  const loading = loadNeededExtensions(body);
  if (loading) loading.then(() => { if (gen === renderGen) render(text, previewTop()); }, (e) => console.warn(e));

  const html = marked.parse(body, { gfm: true });
  content.innerHTML = DOMPurify.sanitize(html, { FORBID_TAGS: ['style'] }); // a <style> would restyle the app
  if (meta) content.prepend(frontMatterElement(meta));

  styleAlerts();
  addHeadingIds();
  buildToc();

  const mermaidBlocks = [];
  for (const code of content.querySelectorAll('pre > code')) {
    if (code.classList.contains('language-mermaid')) {
      const div = document.createElement('div');
      div.className = 'mermaid';
      div.dataset.source = code.textContent;
      code.parentElement.replaceWith(div);
      const cached = mermaidCache.get(mermaidKey(code.textContent));
      if (cached) placeDiagram(div, cached);
      else {
        div.textContent = code.textContent;
        mermaidBlocks.push(div);
      }
    } else {
      // Only highlight a known, named language: without one hljs guesses, and colours plain text randomly
      const lang = (/\blanguage-(\S+)/.exec(code.className) || [])[1];
      if (lang && hljs.getLanguage(lang)) hljs.highlightElement(code);
      addCopyButton(code.parentElement);
    }
  }

  // Every link but in-page ones opens a new window, so following one never replaces the app (an installed
  // app has no Back button). Relative links can't resolve against the file's folder anyway.
  for (const a of content.querySelectorAll('a[href]')) {
    if (!/^(#|mailto:|tel:)/i.test(a.getAttribute('href'))) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
  }

  scroller.scrollTop = scrollTop;
  updateCurrentSection();
  updateProgress();
  previewChanged();
  if (mermaidBlocks.length) renderMermaid(mermaidBlocks, scrollTop, gen);
}

// After a mouse action in the header, hand keyboard focus to the document so PageDown, Space and
// the arrow keys scroll it (a focused tab or button would swallow them). Keyboard use of the tabs
// keeps focus in the strip instead.
// While the editor is open, focus goes back to it instead, so the cursor isn't pulled out of the text.
function focusDocument() {
  if (!active) return;
  if (editorShown()) editor.focus({ preventScroll: true });
  else scroller.focus({ preventScroll: true });
}

function showEmpty() {
  ++renderGen;
  content.innerHTML = emptyHtml;
  toc.textContent = '';
  tocEntries = [];
  currentEntry = null;
  scroller.scrollTop = 0;
  updateProgress();
  renderRecent();
  applyEditor();
}

/* ---------- Tabs ---------- */

function renderTabs() {
  // The strip is rebuilt, so remember which tab had keyboard focus (a close button counts as its tab)
  const hadFocus = tabsEl.contains(document.activeElement);
  const focusedActive = hadFocus && !!document.activeElement.closest('.tab.active');
  const focusedId = hadFocus ? document.activeElement.closest('.tab')?.dataset.id : null;
  tabsEl.textContent = '';
  tabsEl.setAttribute('role', tabs.length ? 'tablist' : 'presentation');
  if (!tabs.length) {
    const span = document.createElement('span');
    span.className = 'no-file';
    span.textContent = 'No file open';
    tabsEl.appendChild(span);
  }
  for (const t of tabs) {
    const tab = document.createElement('div');
    tab.className = 'tab' + (t === active ? ' active' : '') + (t.unavailable ? ' unavailable' : '') + (t.dirty ? ' dirty' : '');
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(t === active));
    tab.setAttribute('aria-controls', 'scroller');
    tab.title = t.name + (t.unavailable ? ' (file unavailable, showing the last version)' : '')
      + (t.dirty ? ' (unsaved changes)' : '') + (t.untitled ? ' (new document, kept in the app until saved as a file)' : '')
      + (t.aboutEdited ? ' (your edited copy; no longer updated with the app)' : '');
    tab.setAttribute('aria-label', tab.title);
    // One Tab stop for the strip (the active tab); the arrow keys move between tabs, Enter opens one
    tab.tabIndex = t === active ? 0 : -1;
    tab.dataset.id = t.id;
    tab.addEventListener('click', (e) => {
      activate(t);
      if (e.detail) focusDocument(); // detail is 0 for clicks synthesized from the keyboard
    });
    tab.addEventListener('auxclick', (e) => { if (e.button === 1) closeTab(t); });
    tab.addEventListener('keydown', (e) => {
      if (e.target !== tab || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(t); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); closeTab(t); } // Mac: Backspace
      else if (moveTabFocus(tab, e.key)) e.preventDefault();
    });
    tab.draggable = true;
    tab.addEventListener('dragstart', (e) => {
      dragTab = t;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(TAB_DRAG_TYPE, String(t.id));
      tab.classList.add('dragging');
    });
    tab.addEventListener('dragend', () => {
      dragTab = null;
      tab.classList.remove('dragging');
      clearDropMarker();
    });

    const name = document.createElement('span');
    name.className = 'tab-name';
    name.textContent = t.name;

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'tab-close';
    close.title = 'Close (Ctrl+W)';
    // Not a Tab stop (keyboard users press Delete on the tab), but still there for touch screen readers,
    // which have no keyboard
    close.tabIndex = -1;
    close.setAttribute('aria-label', 'Close ' + t.name);
    close.textContent = '×';
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTab(t);
      if (e.detail) focusDocument();
    });

    tab.append(name, close);
    tabsEl.appendChild(tab);
    if (t === active) requestAnimationFrame(() => tab.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  }
  if (hadFocus) {
    // The same tab if it still exists (switching, background re-render), else the active one (after closing)
    // (if the focused tab was the active one and another became active, focus goes along)
    const target = (!focusedActive && tabsEl.querySelector(`.tab[data-id="${focusedId}"]`)) || tabsEl.querySelector('.tab.active')
      || tabsEl.querySelector(`.tab[data-id="${focusedId}"]`);
    (target || $('open-btn')).focus({ preventScroll: true });
  }
}

// Arrow keys, Home and End move the focus along the tab strip; returns whether the key was one of them
function moveTabFocus(from, key) {
  const all = [...tabsEl.querySelectorAll('.tab')];
  const i = all.indexOf(from);
  const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1 }[key];
  if (j === undefined) return false;
  const to = all[(j + all.length) % all.length];
  from.tabIndex = -1;
  to.tabIndex = 0;
  to.focus();
  return true;
}

/* Reordering tabs by dragging. A custom data type keeps these drags apart from file drops. */

const TAB_DRAG_TYPE = 'application/x-mde-tab';
let dragTab = null;
let dropIndex = -1;

// Checked on the drag itself, not just `dragTab`: if the strip is re-rendered mid-drag, the
// dragged element is gone and its dragend never fires, which would leave `dragTab` stale.
function isTabDrag(e) {
  return dragTab && e.dataTransfer.types.includes(TAB_DRAG_TYPE);
}

function clearDropMarker() {
  for (const el of tabsEl.querySelectorAll('.drop-before, .drop-after')) el.classList.remove('drop-before', 'drop-after');
  dropIndex = -1;
}

tabsEl.addEventListener('dragover', (e) => {
  if (!isTabDrag(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const els = [...tabsEl.querySelectorAll('.tab')];
  let index = els.findIndex((el) => { const r = el.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; });
  if (index < 0) index = els.length;
  if (index === dropIndex) return;
  clearDropMarker();
  dropIndex = index;
  if (index < els.length) els[index].classList.add('drop-before');
  else els[els.length - 1].classList.add('drop-after');
});

tabsEl.addEventListener('drop', (e) => {
  if (!isTabDrag(e)) {
    dragTab = null;
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  const from = tabs.indexOf(dragTab);
  let to = dropIndex;
  clearDropMarker();
  if (from < 0 || to < 0) return;
  if (to > from) to--;
  if (to !== from) {
    tabs.splice(from, 1);
    tabs.splice(to, 0, dragTab);
    renderTabs();
    saveSession();
  }
});

// Let a vertical mouse wheel scroll the (scrollbar-less) tab strip sideways
tabsEl.addEventListener('wheel', (e) => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && tabsEl.scrollWidth > tabsEl.clientWidth) {
    tabsEl.scrollLeft += e.deltaY;
    e.preventDefault();
  }
}, { passive: false });

function updateNotice() {
  noticeEl.hidden = !(active && active.needsPermission);
  conflictEl.hidden = !(active && active.conflict);
  aboutNoticeEl.hidden = !(active && isAboutTab(active) && active.aboutEdited);
}

function updateTitle() {
  document.title = active ? active.name + ' – Markdown Editor' : 'Markdown Editor';
}

// The preview's scroll position. In the narrow layout the editor hides the preview (display: none, which
// reads as 0), and then the tab's saved position stands in for it.
const previewShown = () => scroller.offsetParent !== null;
const previewTop = () => (previewShown() || !active ? scroller.scrollTop : active.scrollTop || 0);

function activate(tab) {
  if (active === tab) return;
  if (active && previewShown()) active.scrollTop = scroller.scrollTop;
  saveEditorState();
  active = tab;
  clearTimeout(renderTimer);
  applyEditor(); // before rendering: in the narrow layout it decides whether the preview is shown
  render(tab.text, tab.scrollTop);
  updateTitle();
  renderTabs();
  updateNotice();
  saveSession();
  // Nothing focused (startup restore, a file opened from the OS): the page itself doesn't scroll,
  // so keyboard scrolling would do nothing until the user clicked into the document
  if (document.activeElement === document.body) focusDocument();
  checkForChanges(); // background tabs aren't polled, so catch up on switching
}

function closeTab(tab) {
  const i = tabs.indexOf(tab);
  if (i < 0) return;
  if (tab.dirty && !confirm(`${tab.name} has unsaved changes. Close it anyway and lose them?`)) return;
  if (tab.untitled && tab.text.trim() && !confirm(`${tab.name} was never saved as a file. Close it and delete it?`)) return;
  if (tab.aboutEdited && !confirm('Close the about page and lose your edits to it?')) return;
  tabs.splice(i, 1);
  if (tab === editorTab) editorTab = null;
  if (tab === active) {
    active = null;
    if (tabs.length) {
      activate(tabs[Math.min(i, tabs.length - 1)]);
      return;
    }
    showEmpty();
    updateTitle();
  }
  renderTabs();
  updateNotice();
  saveSession();
}

async function findTab(file, handle) {
  for (const t of tabs) {
    if (handle && t.handle) {
      try { if (await t.handle.isSameEntry(handle)) return t; } catch (e) { /* ignore */ }
    } else if (!handle && !t.handle && t.name === file.name && t.size === file.size && t.lastModified === file.lastModified) {
      return t;
    }
  }
  return null;
}

/* ---------- Opening files ---------- */

// A file that isn't text (a NUL byte near the start) is refused; a big one is opened only when confirmed.
// Files that are already open skip this.
const LARGE_FILE = 5 * 1024 * 1024;
async function acceptFile(file) {
  const head = new Uint8Array(await file.slice(0, 8192).arrayBuffer());
  if (head.includes(0)) {
    toast(file.name + ' isn’t a text file');
    return false;
  }
  return file.size <= LARGE_FILE
    || confirm(`${file.name} is ${(file.size / 1048576).toFixed(1)} MB, which can make the app slow. Open it anyway?`);
}

async function openFile(file, handle) {
  let tab = await findTab(file, handle);
  if (!tab && !(await acceptFile(file))) return false;
  const text = await file.text();
  if (tab) {
    // Reopening a file with unsaved edits keeps the edits; auto-refresh reports the disk version as a conflict
    if (!tab.dirty) {
      setTabText(tab, text);
      tab.lastModified = file.lastModified;
      tab.size = file.size;
      if (tab === active) render(tab.text, previewTop());
    }
    tab.unavailable = false;
    if (handle) { tab.handle = handle; tab.needsPermission = false; }
  } else {
    tab = { id: ++tabCounter, name: file.name, text: '', handle: handle || null,
      lastModified: file.lastModified, size: file.size, scrollTop: 0, unavailable: false, needsPermission: false };
    setTabText(tab, text);
    tabs.push(tab);
  }
  if (handle) addRecent(handle);
  activate(tab);
  renderTabs();
  updateNotice();
  saveSession();
}

async function openWithHandle(handle) {
  return openFile(await handle.getFile(), handle);
}

// fromPointer: opened by a mouse click on the folder button, so a cancelled picker also hands
// focus back to the document (Ctrl+O already returns focus to where it was).
async function openPicker(fromPointer) {
  if ('showOpenFilePicker' in window) {
    try {
      const handles = await window.showOpenFilePicker({
        multiple: true,
        types: [{ description: 'Markdown', accept: { 'text/markdown': ['.md', '.markdown', '.mdown', '.mkd'], 'text/plain': ['.txt'] } }],
        excludeAcceptAllOption: false,
      });
      for (const h of handles) {
        try { await openWithHandle(h); } catch (err) { console.warn(err); }
      }
      focusDocument();
    } catch (e) {
      if (e.name !== 'AbortError') console.error(e);
      else if (fromPointer) focusDocument();
    }
  } else {
    $('file-input').click();
  }
}
$('open-btn').addEventListener('click', (e) => openPicker(e.detail > 0));

/* Keyboard shortcuts. Chrome only lets a page take over Ctrl+W, Ctrl+Tab and Ctrl+1…9 in an
   installed app's window; in a normal browser tab they keep their browser meaning. */

function switchTab(step) {
  if (tabs.length < 2) return;
  const i = tabs.indexOf(active);
  activate(tabs[(i + step + tabs.length) % tabs.length]);
}

window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const key = e.key.toLowerCase();

  // Zoom keys come first: '+' needs Shift on many layouts
  if (key === '+' || key === '=' || e.code === 'NumpadAdd') { e.preventDefault(); zoomBy(1); return; }
  if (key === '-' || e.code === 'NumpadSubtract') { e.preventDefault(); zoomBy(-1); return; }
  if (key === '0' || e.code === 'Numpad0') { e.preventDefault(); setZoom(1); return; }

  if (key === 'tab' || key === 'pagedown' || key === 'pageup') {
    if (!tabs.length) return;
    e.preventDefault();
    switchTab(key === 'pageup' || (key === 'tab' && e.shiftKey) ? -1 : 1);
    return;
  }
  if (key === 's') {
    e.preventDefault();
    if (!e.repeat && active) saveTab(active, e.shiftKey);
    return;
  }
  if (e.shiftKey) return;
  if (key === 'e') {
    e.preventDefault();
    if (!e.repeat) toggleEditing(true);
    return;
  }
  if (/^[1-9]$/.test(key)) {
    // Ctrl+9 is always the last tab; Ctrl+N past the last tab does nothing, as in Chrome
    const target = key === '9' ? tabs[tabs.length - 1] : tabs[+key - 1];
    if (!tabs.length) return;
    e.preventDefault();
    if (target) activate(target);
    return;
  }
  if (e.repeat) return;
  if (key === 'o') {
    e.preventDefault();
    openPicker();
  } else if (key === 'w' && active) {
    // With no document open the default runs and the window closes
    e.preventDefault();
    closeTab(active);
  }
});

$('file-input').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  for (const f of files) await openFile(f, null);
  focusDocument();
});

/* Drag and drop anywhere on the window */
const dropEl = $('drop');
let dragDepth = 0;

window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  dragDepth++;
  dropEl.hidden = false;
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dropEl.hidden = true;
});
// Only file drags are taken over: text dragged within or into the editor keeps the browser's default.
// Files dropped on the editor open as tabs, like anywhere else.
// Anything else dropped outside the editor is refused, or a dropped link would navigate the app away.
const isFileDrag = (e) => e.dataTransfer && e.dataTransfer.types.includes('Files');
window.addEventListener('dragover', (e) => { if (isFileDrag(e) || e.target !== editor) e.preventDefault(); });
window.addEventListener('drop', async (e) => {
  if (!isFileDrag(e)) {
    if (e.target !== editor) e.preventDefault();
    return;
  }
  e.preventDefault();
  dragDepth = 0;
  dropEl.hidden = true;
  // getAsFileSystemHandle and getAsFile must be called synchronously, before any await
  const items = [...e.dataTransfer.items].filter((i) => i.kind === 'file').map((i) => ({
    handlePromise: i.getAsFileSystemHandle ? i.getAsFileSystemHandle() : null,
    file: i.getAsFile(),
  }));
  for (const { handlePromise, file } of items) {
    try {
      const handle = handlePromise ? await handlePromise : null;
      if (handle && handle.kind === 'file') await openWithHandle(handle);
      else if (file && !handle) await openFile(file, null); // a dropped folder has a handle of kind 'directory'
    } catch (err) {
      try { if (file) await openFile(file, null); } catch (err2) { console.warn(err2); }
    }
  }
  focusDocument();
});

/* ---------- Auto-reload ---------- */

// Read permission for a handle. Handles restored from IndexedDB start out as 'prompt', and
// requestPermission only works from a user gesture, hence the notice with a button.
async function hasPermission(handle, request) {
  if (!handle.queryPermission) return true;
  const opts = { mode: 'read' };
  if (await handle.queryPermission(opts) === 'granted') return true;
  return !!request && await handle.requestPermission(opts) === 'granted';
}

// Only the active tab is polled; others are checked when they're switched to.
let checking = false;
async function checkForChanges() {
  const tab = active;
  if (!tab || !tab.handle || tab.needsPermission || tab.saving || checking || document.hidden) return;
  checking = true;
  try {
    if (!(await hasPermission(tab.handle))) {
      tab.needsPermission = true;
      return;
    }
    const file = await tab.handle.getFile();
    if (file.lastModified !== tab.lastModified && !tab.saving) {
      if (tab.dirty) {
        // Never replace unsaved edits: ask once per disk version, with the conflict bar
        if (!tab.conflict || tab.diskModified !== file.lastModified) {
          tab.conflict = true;
          tab.diskModified = file.lastModified;
        }
      } else {
        const seen = tab.lastModified;
        const text = await file.text();
        if (tab.saving || tab.lastModified !== seen) {
          // Saved meanwhile: the read is out of date, and the next poll looks again
        } else if (tab.dirty) {
          // Typed into while the file was being read
          tab.conflict = true;
          tab.diskModified = file.lastModified;
        } else {
          tab.lastModified = file.lastModified;
          tab.size = file.size;
          setTabText(tab, text);
          if (tab === active) render(tab.text, previewTop());
          saveSession();
        }
      }
    }
    if (tab.unavailable) { tab.unavailable = false; renderTabs(); }
  } catch (e) {
    // File moved, deleted or permission lost: keep showing the last version
    if (!tab.unavailable) { tab.unavailable = true; renderTabs(); }
  } finally {
    checking = false;
    updateNotice();
  }
}

$('reconnect-btn').addEventListener('click', async () => {
  const tab = active;
  if (!tab || !tab.handle) return;
  try {
    if (!(await hasPermission(tab.handle, true))) return;
  } catch (e) {
    return;
  }
  tab.needsPermission = false;
  updateNotice();
  focusDocument(); // the button just disappeared with the notice, taking focus with it
  checkForChanges();
});
setInterval(checkForChanges, POLL_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForChanges(); });

/* ---------- Session: reopen the tabs after the page is closed ---------- */

// Tabs are kept in IndexedDB (which, unlike localStorage, can hold file handles) with their
// text, so a restored tab shows its last version even before the file can be read again.
let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('mde', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('session');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch((e) => { dbPromise = null; throw e; });
  }
  return dbPromise;
}

async function idb(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction('session', mode);
    const req = fn(tx.objectStore('session'));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

let saveTimer = null;
let restoring = true;   // don't overwrite the saved session before it has been read

function saveSession() {
  if (restoring) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 500);
}

// A tab's big fields go in their own record ('texts'), written only when one of them changed: every scroll
// saves the session, and shouldn't rewrite every open document.
const heavyFields = (t) => ({ text: t.text, baseText: t.dirty ? t.baseText : null });
let savedHeavy = null;   // what this window last put in 'texts'
let savedGen = null;     // the id of that save, kept in 'textsGen' and in 'tabs' too

function saveNow() {
  clearTimeout(saveTimer);
  if (restoring) return;
  if (active && previewShown()) active.scrollTop = scroller.scrollTop;
  saveEditorState();
  const data = {
    active: tabs.indexOf(active),
    tabs: tabs.map((t) => ({ name: t.name, handle: t.handle, lastModified: t.lastModified, size: t.size,
      scrollTop: t.scrollTop, builtin: t.builtin, aboutEdited: t.aboutEdited, editing: t.editing, untitled: t.untitled, dirty: t.dirty,
      crlf: t.crlf, spellcheck: t.spellcheck, lang: t.lang, editorScroll: t.editorScroll, selStart: t.selStart, selEnd: t.selEnd })),
  };
  const heavy = tabs.map(heavyFields);
  const same = savedHeavy && savedHeavy.length === heavy.length
    && heavy.every((h, i) => Object.keys(h).every((k) => h[k] === savedHeavy[i][k]));
  // Noted before the write finishes, so an overlapping save compares with the newest texts
  if (!same) { savedHeavy = heavy; savedGen = Date.now().toString(36) + Math.random().toString(36).slice(2); }
  const gen = savedGen;
  data.gen = gen;
  idb('readwrite', (s) => {
    // All in one transaction, so 'tabs' and 'texts' always belong together. Another window of the app may have
    // saved its own texts since this one did: then 'textsGen' isn't ours, and ours are written again.
    const writeTexts = () => { s.put(heavy, 'texts'); s.put(gen, 'textsGen'); };
    if (!same) writeTexts();
    else s.get('textsGen').onsuccess = (e) => { if (e.target.result !== gen) writeTexts(); };
    return s.put(data, 'tabs');
  }).catch((e) => {
    savedHeavy = null; // write everything next time
    console.warn('Could not save open tabs:', e);
  });
}

async function restoreSession() {
  let data = null;
  try {
    // Texts are kept apart since mde-v12; older sessions have them in 'tabs' itself. Read in one transaction, and
    // only taken when they carry the same save id as the tabs.
    const [tabsRec, texts, textsGen] = await idb('readonly', (s) => {
      const reqs = ['tabs', 'texts', 'textsGen'].map((k) => s.get(k));
      return { get result() { return reqs.map((r) => r.result); } };
    });
    data = tabsRec;
    const own = texts && data && data.gen === textsGen;
    if (data && data.tabs) data.tabs.forEach((t, i) => { if (t.text === undefined) Object.assign(t, (own && texts[i]) || { text: '' }); });
  } catch (e) { /* IndexedDB unavailable */ }
  await recentLoaded;
  restoring = false;
  if (!data || !data.tabs || !data.tabs.length) {
    if (!active && isFirstVisit(data)) aboutTab = await openAbout();
    if (!active) renderRecent();
    return;
  }
  const restored = data.tabs.map((t) => ({ ...t, id: ++tabCounter, handle: t.handle || null, unavailable: false,
    needsPermission: false, conflict: false, saving: false }));
  // Files may have been opened while this was loading: a restored copy of one of those is dropped,
  // unless it holds unsaved edits
  const opened = tabs.filter((t) => t.handle);
  const kept = [];
  for (const t of restored) {
    let dup = false;
    for (const o of t.handle && !t.dirty ? opened : []) {
      try { if (await o.handle.isSameEntry(t.handle)) dup = true; } catch (e) { /* ignore */ }
    }
    if (!dup) kept.push(t);
  }
  tabs.unshift(...kept);
  if (!active) activate(restored[data.active] || restored[0]);
  else { renderTabs(); saveSession(); }
}

/* First visit in this browser: open the about document, once */

let aboutTab = null;   // the auto-opened about.md, closed again if the first launch brings a file

// New means nothing was ever stored: no saved session (not even an empty one), no recent files,
// no settings. `mde-seen` makes sure it happens only once, even if about.md is closed right away.
function isFirstVisit(session) {
  try {
    if (localStorage.getItem('mde-seen')) return false;
    localStorage.setItem('mde-seen', '1');
    if (['mde-theme', 'mde-toc', 'mde-wide', 'mde-zoom', 'mde-scale', 'mde-fm', 'mde-sync'].some((k) => localStorage.getItem(k) !== null)) return false;
  } catch (e) {
    return false; // without storage it would reappear on every visit
  }
  return session === undefined && !recent.length;
}

// Opens about.md, or switches to its tab if it's already open. The text is fetched fresh, so a tab
// restored from an old session picks up an updated about.md too, unless the user has edited it
// (`aboutEdited`): then their version is kept, and the #about-notice bar offers the original back.
// The tab is marked `builtin` (and saved that way), so a user's own file called about.md is never
// mistaken for it.
const isAboutTab = (t) => t.builtin === 'about';

async function fetchAbout() {
  const res = await fetch(ABOUT_URL);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.text();
}

let aboutLoading = null;
function openAbout() {
  if (!aboutLoading) aboutLoading = openAboutNow().finally(() => { aboutLoading = null; });
  return aboutLoading;
}

async function openAboutNow() {
  try {
    const tab = tabs.find(isAboutTab);
    const text = tab && tab.aboutEdited ? null : await fetchAbout();
    if (tab) {
      if (text !== null && !tab.aboutEdited && tab.text !== text.replace(/\r\n?/g, '\n')) { // not typed into meanwhile
        setTabText(tab, text);
        tab.size = text.length;
        if (tab === active) render(tab.text, previewTop());
      }
      activate(tab);
      saveSession();
    } else {
      const created = { id: ++tabCounter, name: 'about.md', text, handle: null, builtin: 'about',
        lastModified: 0, size: text.length, scrollTop: 0, unavailable: false, needsPermission: false };
      tabs.push(created);
      activate(created);
    }
    return tabs.find(isAboutTab) || null;
  } catch (e) {
    console.warn('Could not load about.md:', e);
    return null;
  }
}

$('about-btn').addEventListener('click', async (e) => {
  const tab = await openAbout();
  if (!tab) toast('Could not load the about page');
  else if (e.detail) focusDocument();
});

scroller.addEventListener('scroll', saveSession, { passive: true });
window.addEventListener('pagehide', saveNow);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });

/* ---------- Recent files (handles only), listed on the empty screen ---------- */

let recent = [];   // [{ name, handle, opened }], newest first

const recentLoaded = idb('readonly', (s) => s.get('recent'))
  .then((r) => { recent = Array.isArray(r) ? r : []; })
  .catch(() => { recent = []; });

function saveRecent() {
  idb('readwrite', (s) => s.put(recent, 'recent')).catch((e) => console.warn('Could not save recent files:', e));
}

// Serialized: opening several files at once would otherwise race on `recent` and drop entries
let recentQueue = recentLoaded;
function addRecent(handle) {
  recentQueue = recentQueue.then(() => addRecentNow(handle)).catch((e) => console.warn(e));
  return recentQueue;
}

async function addRecentNow(handle) {
  const kept = [];
  for (const r of recent) {
    let same = false;
    try { same = await r.handle.isSameEntry(handle); } catch (e) { /* ignore */ }
    if (!same) kept.push(r);
  }
  recent = [{ name: handle.name, handle, opened: Date.now() }, ...kept].slice(0, RECENT_MAX);
  saveRecent();
  renderRecent(); // in case the empty screen is already showing
}

function removeRecent(entry) {
  recentQueue = recentQueue.then(() => {
    recent = recent.filter((r) => r !== entry);
    saveRecent();
    renderRecent();
  }).catch((e) => console.warn(e));
}

function formatOpened(ms) {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString([], { year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric', month: 'short', day: 'numeric' });
}

function renderRecent() {
  const empty = content.querySelector('.empty');
  if (!empty) return;
  const old = empty.querySelector('.recent');
  if (old) old.remove();
  if (!recent.length) return;

  const box = document.createElement('div');
  box.className = 'recent';
  const title = document.createElement('p');
  title.className = 'recent-title';
  title.textContent = 'Recent';
  const list = document.createElement('ul');
  for (const r of recent) {
    const li = document.createElement('li');
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'recent-open';
    open.title = r.name;
    const name = document.createElement('span');
    name.className = 'recent-name';
    name.textContent = r.name;
    const when = document.createElement('span');
    when.className = 'recent-when';
    when.textContent = formatOpened(r.opened);
    open.append(name, when);
    open.addEventListener('click', async () => {
      try {
        if (!(await hasPermission(r.handle, true))) return;
        await openWithHandle(r.handle);
        focusDocument();
      } catch (e) {
        if (e.name === 'NotFoundError') {
          toast('File not found');
          removeRecent(r);
        } else {
          toast('Could not open ' + r.name);
          console.warn(e);
        }
      }
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'recent-remove';
    remove.title = 'Remove from list';
    remove.setAttribute('aria-label', 'Remove ' + r.name + ' from recent files');
    remove.textContent = '×';
    remove.addEventListener('click', () => removeRecent(r));
    li.append(open, remove);
    list.appendChild(li);
  }
  box.append(title, list);
  empty.appendChild(box);
}

/* ---------- Editor panel ---------- */

// One textarea serves every tab: `editorTab` is the tab whose text it holds. Switching tabs swaps the text in,
// which wipes the browser's own undo history, so the app keeps one per tab instead (see "Undo history").
let editorTab = null;
let renderTimer = 0;
const RENDER_DELAY = 200;   // ms after the last keystroke before the preview is re-rendered
const defaultLang = /^hu\b/i.test(navigator.language || '') ? 'hu' : 'en';

const editorShown = () => !!(active && active.editing && editorTab === active && !editorPane.hidden);

// Read from disk: line ends are normalized to \n (as a textarea would), and remembered for saving
function setTabText(tab, raw) {
  const text = raw.replace(/\r\n?/g, '\n');
  // Once the tab has been edited, replacing its text with the disk version can be undone too
  if (tab.history && text !== tab.text) pushUndo(tab, snapshot(tab));
  tab.crlf = raw.includes('\r\n');
  tab.text = text;
  tab.dirty = false;
  tab.baseText = null;
  tab.conflict = false;
  if (tab === editorTab) setEditorValue(tab.text);
}

function setEditorValue(text) {
  if (editor.value === text) return;
  const { selectionStart: s, selectionEnd: e, scrollTop } = editor;
  editor.value = text;
  editor.setSelectionRange(Math.min(s, text.length), Math.min(e, text.length));
  editor.scrollTop = scrollTop;
  editorTextChanged();
}

function saveEditorState() {
  if (!editorTab || editorPane.hidden) return; // a hidden textarea's scrollTop reads as 0
  editorTab.editorScroll = editor.scrollTop;
  editorTab.selStart = editor.selectionStart;
  editorTab.selEnd = editor.selectionEnd;
}

function loadEditor(tab) {
  saveEditorState();
  editorTab = tab;
  editor.value = tab.text;
  const len = editor.value.length;
  editor.setSelectionRange(Math.min(tab.selStart || 0, len), Math.min(tab.selEnd || 0, len));
  applySpell();
  editorTextChanged();
  // The textarea has to be laid out before its scroll position can be set
  requestAnimationFrame(() => { if (editorTab === tab) editor.scrollTop = tab.editorScroll || 0; });
}

// Shows or hides the pane for the active tab, and keeps the Edit button in step
function applyEditor() {
  const tab = active;
  const on = !!(tab && tab.editing);
  const paneWasHidden = editorPane.hidden;
  if (!paneWasHidden) saveEditorState(); // about to be hidden or reloaded: its scroll position still reads true
  const previewWasHidden = !previewShown();
  modeSwitch.hidden = !tab;
  readBtn.setAttribute('aria-pressed', String(!on));
  editBtn.setAttribute('aria-pressed', String(on));
  if (on && editorTab !== tab) loadEditor(tab);
  else if (on && paneWasHidden) requestAnimationFrame(() => { if (editorTab === tab) editor.scrollTop = tab.editorScroll || 0; });
  editorPane.hidden = !on;
  toolbar.hidden = !on;
  statusEl.hidden = !on;
  layoutEl.classList.toggle('editing', on);
  // Narrow layout: the preview is back after being hidden by the editor, so its position is too
  if (tab && previewWasHidden && previewShown()) scroller.scrollTop = tab.scrollTop || 0;
  if (on) { updateCounts(); markAnchorsStale(); }
}

function toggleEditing(fromKeyboard) {
  if (!active) return;
  if (previewShown()) active.scrollTop = scroller.scrollTop; // the narrow layout is about to hide the preview
  active.editing = !active.editing;
  applyEditor();
  saveSession();
  if (active.editing) editor.focus({ preventScroll: true });
  else if (fromKeyboard || document.activeElement === document.body || editorPane.contains(document.activeElement)
    || statusEl.contains(document.activeElement)) {
    scroller.focus({ preventScroll: true });
  }
  scheduleSync();
}

// Read | Edit: each button switches to its mode (clicking the current one does nothing)
const modeSwitch = $('mode-switch');
const readBtn = $('read-btn');
const editBtn = $('edit-btn');
for (const [btn, editing] of [[readBtn, false], [editBtn, true]]) {
  btn.addEventListener('click', (e) => {
    if (active && !!active.editing !== editing) toggleEditing(false);
    if (e.detail && !editing) focusDocument();
  });
}

/* New documents: kept in the app (saved with the session) until "Save as" turns them into a file */

function newDocument() {
  const used = new Set(tabs.filter((t) => t.untitled).map((t) => t.name));
  let n = 1;
  while (used.has('Untitled ' + n)) n++;
  const tab = { id: ++tabCounter, name: 'Untitled ' + n, text: '', handle: null, untitled: true, editing: true,
    lastModified: 0, size: 0, scrollTop: 0, unavailable: false, needsPermission: false };
  tabs.push(tab);
  activate(tab);
  editor.focus();
}
$('new-btn').addEventListener('click', newDocument);

/* Typing: the tab's text, its unsaved state, and a delayed re-render of the preview */

editor.addEventListener('input', () => {
  const tab = editorTab;
  if (!tab) return;
  undoHistory(tab).lastPos = editor.selectionStart;
  if (isAboutTab(tab)) {
    if (!tab.aboutEdited) { tab.aboutEdited = true; updateNotice(); renderTabs(); }
  } else if (!tab.untitled && !tab.dirty) tab.baseText = tab.text;
  tab.text = editor.value;
  updateDirty(tab);
  editorTextChanged();
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => { if (active === tab) render(tab.text, previewTop()); }, RENDER_DELAY);
  saveSession();
});

function updateDirty(tab) {
  const was = !!tab.dirty;
  tab.dirty = !tab.untitled && !isAboutTab(tab) && tab.baseText != null && tab.text !== tab.baseText;
  if (!tab.dirty) tab.baseText = null;
  if (was !== tab.dirty) renderTabs();
}

function editorTextChanged() {
  updateCounts();
  markAnchorsStale();
}

/* Undo history, one per tab, kept by the app: the textarea's own history is lost whenever another tab's text
   is swapped in. A snapshot of the text and selection is taken before each change. Typing and deleting are
   grouped like in the browser (a word at a time, a pause or a cursor move starts a new step); every toolbar
   action, key command and paste is a step of its own. Not saved with the session. */

const UNDO_MAX_STEPS = 200;
const UNDO_MAX_CHARS = 20e6;   // all snapshots of a tab together; the oldest go first

const undoHistory = (tab) => tab.history || (tab.history = { undo: [], redo: [], lastKind: null, lastTime: 0, lastPos: -1 });

function snapshot(tab) {
  return tab === editorTab
    ? { text: editor.value, s: editor.selectionStart, e: editor.selectionEnd }
    : { text: tab.text, s: tab.selStart || 0, e: tab.selEnd || 0 };
}

function pushUndo(tab, snap) {
  const h = undoHistory(tab);
  h.undo.push(snap);
  let chars = h.undo.reduce((n, x) => n + x.text.length, 0);
  while (h.undo.length > 1 && (h.undo.length > UNDO_MAX_STEPS || chars > UNDO_MAX_CHARS)) chars -= h.undo.shift().text.length;
  h.redo.length = 0;
  h.lastKind = null;
}

// Called before a change. kind: 'type' or 'delete' may join the previous step, anything else starts its own.
function recordChange(kind) {
  const tab = editorTab;
  if (!tab) return;
  const h = undoHistory(tab);
  const now = Date.now();
  const caret = editor.selectionStart === editor.selectionEnd ? editor.selectionStart : -1;
  const joins = (kind === 'type' || kind === 'delete') && kind === h.lastKind && now - h.lastTime < 1000 && caret === h.lastPos;
  if (!joins) pushUndo(tab, snapshot(tab));
  h.redo.length = 0;
  h.lastKind = kind;
  h.lastTime = now;
}

let applyingHistory = false;
editor.addEventListener('beforeinput', (e) => {
  if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
    // The right-click menu's Undo/Redo; the keys are handled in keydown
    e.preventDefault();
    stepHistory(e.inputType === 'historyUndo' ? 'undo' : 'redo');
    return;
  }
  if (applyingHistory || replacing) return;
  const type = e.inputType;
  // Moving text by dragging is a deleteByDrag then an insertFromDrop: one undo step, like the browser's own
  if (type === 'insertFromDrop' && undoHistory(editorTab).lastKind === 'dragged') {
    undoHistory(editorTab).lastKind = null;
    return;
  }
  const { selectionStart: s0, selectionEnd: s1 } = editor;
  if (s0 === s1 && ((/Backward/.test(type) && s0 === 0) || (/Forward/.test(type) && s0 === editor.value.length))) return;
  const kind = type === 'insertText' || type === 'insertCompositionText' ? 'type' : type.startsWith('delete') && !/ByDrag|ByCut/.test(type) ? 'delete' : 'other';
  recordChange(kind);
  if (type === 'deleteByDrag') undoHistory(editorTab).lastKind = 'dragged';
  // A space or line end closes the word: the next one is a new step
  if (kind === 'type' && /\s/.test(e.data || '')) undoHistory(editorTab).lastKind = null;
});

// Undo or redo one step: only the part that differs is replaced, so the cursor lands where the change was
function stepHistory(dir) {
  const tab = editorTab;
  if (!tab) return;
  const h = undoHistory(tab);
  const from = dir === 'undo' ? h.undo : h.redo;
  const to = dir === 'undo' ? h.redo : h.undo;
  if (!from.length) return;
  const snap = from.pop();
  to.push(snapshot(tab));
  const cur = editor.value;
  const next = snap.text;
  const max = Math.min(cur.length, next.length);
  let a = 0;
  while (a < max && cur[a] === next[a]) a++;
  let b = 0;
  while (b < max - a && cur[cur.length - 1 - b] === next[next.length - 1 - b]) b++;
  applyingHistory = true;
  try {
    replaceRange(a, cur.length - b, next.slice(a, next.length - b), snap.s - a, snap.e - a);
  } finally {
    applyingHistory = false;
  }
  h.lastKind = null;
}

/* Word and character count, plus the selection's */

const countsEl = $('editor-counts');
const countWords = (t) => (t.match(/\S+/g) || []).length;
const plural = (n, word) => n.toLocaleString() + ' ' + word + (n === 1 ? '' : 's');
let countsFrame = 0;

function updateCounts() {
  if (countsFrame) return;
  countsFrame = requestAnimationFrame(() => {
    countsFrame = 0;
    if (editorPane.hidden) return;
    const v = editor.value;
    let text = plural(countWords(v), 'word') + ' · ' + plural(v.length, 'character');
    const { selectionStart: s, selectionEnd: e } = editor;
    if (e > s) {
      const sel = v.slice(s, e);
      text += ' — selected: ' + plural(countWords(sel), 'word') + ' · ' + plural(sel.length, 'character');
    }
    countsEl.textContent = text;
  });
}
document.addEventListener('selectionchange', () => { if (document.activeElement === editor) updateCounts(); });
editor.addEventListener('select', updateCounts);

/* Spellcheck: on/off and language, saved per document */

const spellBtn = $('spell-btn');
const spellLang = $('spell-lang');

function applySpell() {
  const tab = editorTab;
  const on = !tab || tab.spellcheck !== false;
  const lang = (tab && tab.lang) || defaultLang;
  editor.spellcheck = on;
  editor.lang = lang;
  spellBtn.setAttribute('aria-pressed', String(on));
  spellLang.value = lang;
  spellLang.disabled = !on;
}
spellBtn.addEventListener('click', () => {
  if (!editorTab) return;
  editorTab.spellcheck = editorTab.spellcheck === false;
  applySpell();
  saveSession();
  editor.focus({ preventScroll: true });
});
spellLang.addEventListener('change', () => {
  if (!editorTab) return;
  editorTab.lang = spellLang.value;
  applySpell();
  saveSession();
  editor.focus({ preventScroll: true });
});

/* Changing the text. Everything goes through replaceRange, which records an undo step and uses
   execCommand('insertText') (setRangeText only where that doesn't work on a textarea). */

let replacing = false;
function replaceRange(start, end, text, selStart = text.length, selEnd = selStart) {
  editor.focus({ preventScroll: true });
  // One undo step per command, unless it changes nothing
  if (!applyingHistory && editor.value.slice(start, end) !== text) recordChange('other');
  editor.setSelectionRange(start, end);
  replacing = true; // execCommand fires no beforeinput in Chrome, but don't count on it
  try {
    const done = text ? document.execCommand('insertText', false, text)
      : (start === end || document.execCommand('delete'));
    if (!done) {
      editor.setRangeText(text, start, end, 'end');
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    }
  } finally {
    replacing = false;
  }
  editor.setSelectionRange(start + selStart, start + selEnd);
}

// The whole lines the selection touches. A selection ending right at the start of a line leaves that line out.
function selectedLines() {
  const v = editor.value;
  const s = editor.selectionStart;
  let e = editor.selectionEnd;
  if (e > s && v[e - 1] === '\n') e--;
  const start = v.lastIndexOf('\n', s - 1) + 1;
  let end = v.indexOf('\n', e);
  if (end < 0) end = v.length;
  return { start, end, lines: v.slice(start, end).split('\n') };
}

// Rewrites the selected lines. A bare cursor keeps its place in the line; a selection covers the result.
function editLines(fn) {
  const { start, end, lines } = selectedLines();
  const old = editor.value.slice(start, end);
  const caret = editor.selectionStart === editor.selectionEnd ? editor.selectionStart : -1;
  const text = fn(lines).join('\n');
  if (text === old) return;
  if (caret >= 0 && lines.length === 1) {
    const pos = Math.max(0, caret - start + text.length - old.length);
    replaceRange(start, end, text, pos, pos);
  } else {
    replaceRange(start, end, text, 0, text.length);
  }
}

// Wraps the selection in markers, or unwraps it when it's already wrapped
function wrap(before, after = before, placeholder = 'text') {
  const v = editor.value;
  const s = editor.selectionStart;
  const e = editor.selectionEnd;
  const sel = v.slice(s, e);
  // A one-character marker (*, $) mustn't be taken for half of a doubled one (**, $$): ***x*** is fine
  const single = before.length === 1 && before === after;
  const tripled = (t) => t === before.repeat(3);
  if (sel.length >= before.length + after.length && sel.startsWith(before) && sel.endsWith(after)
      && !(single && sel[1] === before && !tripled(sel.slice(0, 3)))) {
    const inner = sel.slice(before.length, sel.length - after.length);
    replaceRange(s, e, inner, 0, inner.length);
    return;
  }
  if (sel && v.slice(s - before.length, s) === before && v.slice(e, e + after.length) === after
      && !(single && v[s - 2] === before && !tripled(v.slice(s - 3, s)))) {
    replaceRange(s - before.length, e + after.length, sel, 0, sel.length);
    return;
  }
  const inner = sel || placeholder;
  replaceRange(s, e, before + inner + after, before.length, before.length + inner.length);
}

// Inserts a block on lines of its own, with a blank line around it. sel: the part of `text` to select.
function insertBlock(text, sel = [text.length, text.length]) {
  const v = editor.value;
  const s = editor.selectionStart;
  const e = editor.selectionEnd;
  const before = v.slice(0, s);
  const after = v.slice(e);
  const pre = s === 0 ? '' : '\n'.repeat(Math.max(0, 2 - /\n*$/.exec(before)[0].length));
  const post = after ? '\n'.repeat(Math.max(0, 2 - /^\n*/.exec(after)[0].length)) : '\n';
  replaceRange(s, e, pre + text + post, pre.length + sel[0], pre.length + sel[1]);
}

const LIST_MARKER = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;

// Puts a line prefix on every selected line, or takes it off when all of them already have it.
// `has`: the line already has this prefix; `strip`: removes any competing prefix first.
function toggleLinePrefix(has, make, strip) {
  editLines((lines) => {
    const nonBlank = lines.filter((l) => l.trim());
    if (nonBlank.length && nonBlank.every(has)) {
      return lines.map((l) => (has(l) ? strip(l) : l));
    }
    let n = 0;
    return lines.map((l) => {
      if (!l.trim() && lines.length > 1) return l;
      const indent = /^\s*/.exec(l)[0];
      return indent + make(++n) + strip(l).slice(indent.length);
    });
  });
}

const stripList = (l) => l.replace(LIST_MARKER, '$1');
const COMMANDS = {
  h1: () => heading(1),
  h2: () => heading(2),
  h3: () => heading(3),
  bold: () => wrap('**'),
  italic: () => wrap('*'),
  strike: () => wrap('~~'),
  code: () => wrap('`', '`', 'code'),
  ul: () => toggleLinePrefix((l) => /^\s*[-*+]\s+(?!\[[ xX]\])/.test(l), () => '- ', stripList),
  ol: () => toggleLinePrefix((l) => /^\s*\d+[.)]\s+/.test(l), (n) => n + '. ', stripList),
  task: () => toggleLinePrefix((l) => /^\s*[-*+]\s+\[[ xX]\]\s+/.test(l), () => '- [ ] ', stripList),
  quote: () => toggleLinePrefix((l) => /^\s*>/.test(l), () => '> ', (l) => l.replace(/^(\s*)>\s?/, '$1')),
  codeblock: () => {
    const sel = selectionText();
    const body = sel || 'code';
    insertBlock('```\n' + body + '\n```', sel ? [4 + body.length + 4, 4 + body.length + 4] : [4, 4 + body.length]);
  },
  callout: () => {
    const sel = selectionText();
    const lines = (sel || 'Text').split('\n').map((l) => '> ' + l).join('\n');
    const text = '> [!NOTE]\n' + lines;
    insertBlock(text, sel ? [text.length, text.length] : [12, 16]);
  },
  link: () => {
    const s = editor.selectionStart;
    const sel = selectionText();
    if (/^(https?:\/\/|mailto:|www\.)\S*$/i.test(sel)) {
      replaceRange(s, editor.selectionEnd, '[text](' + sel + ')', 1, 5);
    } else {
      const label = sel || 'text';
      const text = '[' + label + '](https://)';
      // With a label, select the URL to type over; without one, the label
      replaceRange(s, editor.selectionEnd, text, sel ? label.length + 3 : 1, sel ? text.length - 1 : 1 + label.length);
    }
  },
  table: () => insertBlock('| Column 1 | Column 2 |\n| --- | --- |\n| Cell | Cell |', [2, 10]),
  hr: () => insertBlock('---'),
  mermaid: () => {
    const body = 'flowchart LR\n  A[Start] --> B[End]';
    insertBlock('```mermaid\n' + body + '\n```', [11, 11 + body.length]);
  },
  math: () => {
    const sel = selectionText();
    if (sel && !sel.includes('\n')) { wrap('$', '$'); return; }
    const body = sel || 'E = mc^2';
    insertBlock('$$\n' + body + '\n$$', [3, 3 + body.length]);
  },
};

function selectionText() {
  return editor.value.slice(editor.selectionStart, editor.selectionEnd);
}

function heading(level) {
  const mark = '#'.repeat(level) + ' ';
  toggleLinePrefix(
    (l) => new RegExp('^\\s{0,3}#{' + level + '}\\s').test(l),
    () => mark,
    (l) => l.replace(/^(\s{0,3})#{1,6}\s+/, '$1'),
  );
}

const toolbar = $('editor-toolbar');
const statusEl = $('editor-status');
// Keep the focus (and the selection) in the textarea when a toolbar button is clicked
toolbar.addEventListener('mousedown', (e) => { if (e.target.closest('.tb')) e.preventDefault(); });
toolbar.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-cmd]');
  if (!b || !editorTab) return;
  COMMANDS[b.dataset.cmd]();
});
$('save-btn').addEventListener('click', () => { if (active) saveTab(active, false); });
const toolbarButtons = [...toolbar.querySelectorAll('button')];
toolbarButtons.forEach((b, i) => { b.tabIndex = i ? -1 : 0; });
toolbar.addEventListener('keydown', (e) => {
  const i = toolbarButtons.indexOf(document.activeElement);
  if (i < 0) return;
  const n = toolbarButtons.length;
  const j = { ArrowRight: i + 1, ArrowLeft: i - 1 + n, Home: 0, End: n - 1 }[e.key];
  if (j === undefined) return;
  e.preventDefault();
  toolbarButtons[i].tabIndex = -1;
  const next = toolbarButtons[j % n];
  next.tabIndex = 0;
  next.focus();
});

/* Editing keys: Enter continues lists and quotes, Tab / Shift+Tab indent, Ctrl+B / Ctrl+I.
   Tab normally stays in the editor; Esc then Tab moves focus on, for keyboard users. */

let tabLeaves = false;
editor.addEventListener('focus', () => { tabLeaves = false; });
editor.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape') { tabLeaves = true; return; }
  if (e.key === 'Tab' && !mod && !e.altKey) {
    if (tabLeaves) return;
    e.preventDefault();
    indent(e.shiftKey);
    return;
  }
  tabLeaves = false;
  const k = e.key.toLowerCase();
  if (mod && !e.altKey && (k === 'z' || (k === 'y' && !e.shiftKey))) {
    e.preventDefault();
    stepHistory(k === 'z' && !e.shiftKey ? 'undo' : 'redo');
    return;
  }
  if (mod && !e.altKey && !e.shiftKey && (e.key === 'b' || e.key === 'i' || e.key === 'B' || e.key === 'I')) {
    e.preventDefault();
    wrap(e.key.toLowerCase() === 'b' ? '**' : '*');
    return;
  }
  if (e.key === 'Enter' && !mod && !e.altKey && !e.shiftKey && continueList()) e.preventDefault();
});

function indent(out) {
  const s = editor.selectionStart;
  const e = editor.selectionEnd;
  const v = editor.value;
  const before = v.slice(v.lastIndexOf('\n', s - 1) + 1, s); // the line up to the cursor
  const marker = LIST_MARKER.exec(before);
  if (out) {
    editLines((lines) => lines.map((l) => l.replace(/^( {1,2}|\t)/, '')));
  } else if (v.slice(s, e).includes('\n') || (s === e && marker && marker[0].length === before.length)) {
    // Several lines, or the cursor just after a list item's marker: indent the whole lines
    editLines((lines) => lines.map((l) => (l ? '  ' + l : l)));
  } else {
    replaceRange(s, e, '  ');
  }
}

// Enter in a list item starts the next item (numbered lists count on, checkboxes start empty), and in a
// quote the next quoted line. On an empty item it ends the list: the marker goes, the line stays.
// Whether `pos` is inside a fenced code block (``` or ~~~), counting the fences before it
function inCodeBlock(v, pos) {
  let fence = null;
  for (const l of v.slice(0, pos).split('\n')) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(l);
    if (!f) continue;
    if (!fence) fence = f[1];
    else if (f[1][0] === fence[0] && f[1].length >= fence.length && !l.slice(f[0].length).trim()) fence = null;
  }
  return !!fence;
}

function continueList() {
  const v = editor.value;
  const s = editor.selectionStart;
  if (s !== editor.selectionEnd) return false;
  const lineStart = v.lastIndexOf('\n', s - 1) + 1;
  const line = v.slice(lineStart, s);
  const m = /^(\s*)((?:[-*+]|(\d+)([.)]))\s+(?:\[[ xX]\]\s+)?|(?:>\s?)+)/.exec(line);
  if (!m || inCodeBlock(v, lineStart)) return false;
  let lineEnd = v.indexOf('\n', s);
  if (lineEnd < 0) lineEnd = v.length;
  if (line.length === m[0].length && !v.slice(s, lineEnd).trim()) {
    replaceRange(lineStart, lineEnd, '');
    return true;
  }
  let marker = m[2].replace(/\[[xX]\]/, '[ ]');
  if (m[3]) marker = marker.replace(/^\d+/, String(+m[3] + 1));
  if (marker.startsWith('>')) marker = marker.replace(/\s+/g, ' ').trimEnd().replace(/>(?=>)/g, '> ') + ' ';
  replaceRange(s, s, '\n' + m[1] + marker);
  return true;
}

/* Saving. Files with a handle are written back (Chrome/Edge); everything else goes through "Save as":
   the save picker where there is one, otherwise a download. */

async function writePermission(handle) {
  if (!handle.queryPermission) return true;
  const opts = { mode: 'readwrite' };
  if (await handle.queryPermission(opts) === 'granted') return true;
  return await handle.requestPermission(opts) === 'granted';
}

async function writeTab(tab, handle) {
  const written = tab.text;
  const w = await handle.createWritable();
  await w.write(tab.crlf ? written.replace(/\n/g, '\r\n') : written);
  await w.close();
  const file = await handle.getFile();
  tab.lastModified = file.lastModified;
  tab.size = file.size;
  tab.conflict = false;
  tab.unavailable = false;
  tab.needsPermission = false;
  // Typing may have gone on while the file was being written
  tab.baseText = written;
  updateDirty(tab);
  renderTabs();
  updateNotice();
  saveSession();
}

async function saveTab(tab, as) {
  if (!tab || tab.saving) return;
  if (as || !tab.handle) { await saveTabAs(tab); return; }
  tab.saving = true;
  try {
    if (!(await writePermission(tab.handle))) { toast('No permission to save ' + tab.name); return; }
    const onDisk = await tab.handle.getFile();
    if (onDisk.lastModified !== tab.lastModified
        && !confirm(`${tab.name} has changed on disk since it was loaded. Overwrite it with your version?`)) return;
    await writeTab(tab, tab.handle);
    toast('Saved');
  } catch (e) {
    console.warn(e);
    toast(e.name === 'NotFoundError' ? tab.name + ' is gone from disk: use Save as (Ctrl+Shift+S)' : 'Could not save ' + tab.name);
  } finally {
    tab.saving = false;
  }
}

const MD_TYPES = [{ description: 'Markdown', accept: { 'text/markdown': ['.md', '.markdown', '.mdown', '.mkd'], 'text/plain': ['.txt'] } }];
const fileName = (tab) => (/\.[a-z0-9]{1,8}$/i.test(tab.name) ? tab.name : tab.name + '.md');

async function saveTabAs(tab) {
  if (!('showSaveFilePicker' in window)) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([tab.crlf ? tab.text.replace(/\n/g, '\r\n') : tab.text], { type: 'text/markdown' }));
    a.download = fileName(tab);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    if (!tab.untitled) { tab.baseText = tab.text; updateDirty(tab); saveSession(); }
    return;
  }
  let handle;
  try {
    handle = await window.showSaveFilePicker({ suggestedName: fileName(tab), types: MD_TYPES });
  } catch (e) {
    if (e.name !== 'AbortError') { console.warn(e); toast('Could not save ' + tab.name); }
    return;
  }
  tab.saving = true;
  try {
    const wasUntitled = tab.untitled;
    tab.untitled = false;
    try {
      await writeTab(tab, handle);
    } catch (e) {
      tab.untitled = wasUntitled;
      throw e;
    }
    tab.handle = handle;
    tab.name = handle.name;
    // An about page saved as a file is an ordinary file from now on; ⓘ opens a fresh about page
    delete tab.builtin;
    tab.aboutEdited = false;
    addRecent(handle);
    renderTabs();
    updateNotice();
    updateTitle();
    saveSession();
    toast('Saved as ' + handle.name);
  } catch (e) {
    console.warn(e);
    toast('Could not save ' + tab.name);
  } finally {
    tab.saving = false;
  }
}

// The about page was edited: bring back the app's current version (an undo step, like any reload)
$('about-restore').addEventListener('click', async () => {
  const tab = active;
  if (!tab || !isAboutTab(tab)) return;
  let text;
  try {
    text = await fetchAbout();
  } catch (e) {
    toast('Could not load the about page');
    return;
  }
  undoHistory(tab); // so the restore can be undone even if the tab was never typed in here
  setTabText(tab, text);
  tab.size = text.length;
  tab.aboutEdited = false;
  render(tab.text, previewTop());
  updateNotice();
  renderTabs();
  saveSession();
  focusDocument();
});

// The file changed on disk while there were unsaved edits
$('conflict-reload').addEventListener('click', async () => {
  const tab = active;
  if (!tab || !tab.handle) return;
  try {
    const file = await tab.handle.getFile();
    tab.lastModified = file.lastModified;
    tab.size = file.size;
    undoHistory(tab); // so it can be undone even before anything was typed since the session was restored
    setTabText(tab, await file.text());
    render(tab.text, previewTop());
  } catch (e) {
    toast('Could not read ' + tab.name);
  }
  renderTabs();
  updateNotice();
  saveSession();
  focusDocument();
});
$('conflict-keep').addEventListener('click', async () => {
  const tab = active;
  if (!tab) return;
  // From now on the disk version is the one the edits replace: saving won't ask about it again, and undoing
  // the edits back to it is what counts as unchanged
  tab.lastModified = tab.diskModified;
  tab.conflict = false;
  updateNotice();
  saveSession();
  focusDocument();
  try {
    const file = await tab.handle.getFile();
    if (file.lastModified !== tab.lastModified) return;
    tab.baseText = (await file.text()).replace(/\r\n?/g, '\n');
    updateDirty(tab);
    saveSession();
  } catch (e) { /* the polling will notice */ }
});

// Closing the window with unsaved edits. They'd survive in the session, but the file on disk is still the old one.
window.addEventListener('beforeunload', (e) => {
  if (tabs.some((t) => t.dirty)) {
    e.preventDefault();
    e.returnValue = '';
  }
});

/* Scroll sync. The pane the user is scrolling leads and the other one follows, so they never fight.
   By content (the default, stored as 'heading', its old name): every block in the source (heading, paragraph,
   list item, code block, table, diagram, formula) lines up with what it rendered to, interpolating in between.
   Proportional: the same fraction of each, which drifts wherever the two differ in height (diagrams, images). */

const syncSelect = $('sync-mode');
let syncMode = 'heading';
try { if (localStorage.getItem('mde-sync') === 'proportional') syncMode = 'proportional'; } catch (e) { /* ignore */ }
syncSelect.value = syncMode;
syncSelect.addEventListener('change', () => {
  syncMode = syncSelect.value;
  try { localStorage.setItem('mde-sync', syncMode); } catch (e) { /* ignore */ }
  markAnchorsStale();
  leader = editor;
  scheduleSync();
  editor.focus({ preventScroll: true });
});

let leader = editor;
for (const pane of [editor, scroller]) {
  for (const type of ['wheel', 'pointerdown', 'touchstart', 'keydown']) {
    pane.addEventListener(type, () => { leader = pane; }, { passive: true });
  }
  pane.addEventListener('scroll', () => { if (leader === pane) scheduleSync(); }, { passive: true });
}

let syncFrame = 0;
function scheduleSync() {
  if (!syncFrame) syncFrame = requestAnimationFrame(() => { syncFrame = 0; syncNow(); });
}

// Both panes on screen (not in the narrow layout, where only one of them is)
const bothShown = () => editorShown() && previewShown();

function syncNow() {
  if (!bothShown()) return;
  const from = leader;
  const to = from === editor ? scroller : editor;
  const y = syncMode === 'heading' ? mapByAnchors(from, from.scrollTop) : mapProportional(from, to);
  if (Math.abs(to.scrollTop - y) >= 1) to.scrollTop = y;
}

function mapProportional(from, to) {
  const range = from.scrollHeight - from.clientHeight;
  return range > 0 ? (from.scrollTop / range) * (to.scrollHeight - to.clientHeight) : 0;
}

// Called after every preview render: the preview's layout changed, so the follower is placed again
function previewChanged() {
  markAnchorsStale();
  if (active && active.editing) scheduleSync();
}

let anchors = null;   // { src: [editor scrollTop], dst: [preview scrollTop] }, both increasing
function markAnchorsStale() { anchors = null; }
new ResizeObserver(() => { markAnchorsStale(); scheduleSync(); }).observe(editor);
new ResizeObserver(() => { if (editorShown()) { markAnchorsStale(); scheduleSync(); } }).observe(content);

function mapByAnchors(from, y) {
  if (!anchors) anchors = buildAnchors();
  const [a, b] = from === editor ? [anchors.src, anchors.dst] : [anchors.dst, anchors.src];
  let i = 1;
  while (i < a.length - 1 && a[i] < y) i++;
  const span = a[i] - a[i - 1];
  const t = span > 0 ? Math.min(1, Math.max(0, (y - a[i - 1]) / span)) : 0;
  return b[i - 1] + t * (b[i] - b[i - 1]);
}

// What a top-level token renders to, as a test on the preview's top-level elements (null: nothing in place, like
// link definitions, footnotes, which go to the end, and blank lines)
function blockMatcher(t) {
  switch (t.type) {
    case 'heading': return (el) => el.tagName === 'H' + t.depth;
    case 'paragraph': return (el) => el.tagName === 'P';
    case 'list': return (el) => el.tagName === (t.ordered ? 'OL' : 'UL');
    case 'blockquote': return (el) => el.tagName === 'BLOCKQUOTE';
    case 'table': return (el) => el.tagName === 'TABLE';
    case 'hr': return (el) => el.tagName === 'HR';
    case 'code': return (el) => el.matches(t.lang === 'mermaid' ? '.mermaid' : '.code-block, pre');
    case 'blockKatex': return (el) => el.matches('.katex-display, .katex');
    case 'html': {
      const m = /^\s*<([a-z][\w-]*)/i.exec(t.raw);
      return m ? (el) => el.tagName === m[1].toUpperCase() : null;
    }
    default: return null;
  }
}

const SOURCE_TOKENS = new Set(['space', 'def', 'footnote', 'heading', 'paragraph', 'list', 'blockquote', 'table', 'hr',
  'code', 'blockKatex', 'html']);

// Source blocks are paired with the rendered elements in order (a few may be missing on either side: raw HTML,
// a block an extension renders differently), list items with list items, then turned into scroll positions.
function buildAnchors() {
  const srcMax = Math.max(0, editor.scrollHeight - editor.clientHeight);
  const dstMax = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const src = [0];
  const dst = [0];
  const text = editor.value;
  const { body } = splitFrontMatter(text);
  const bodyStart = text.length - body.length;
  const pairs = [];   // [offset in text, element]
  const kids = [...content.children].filter((el) => !el.matches('.front-matter, .footnotes'));
  let tokens = [];
  // Block level only (inline tokens aren't needed), with blockMarked's extensions. Their walkTokens then resets
  // marked-footnote's state, as a marked.parse would.
  try {
    tokens = new blockMarked.Lexer(blockMarked.defaults).blockTokens(body);
  } catch (e) { /* only the ends are anchored */ } finally {
    if (blockMarked.defaults.walkTokens) blockMarked.walkTokens([{ type: 'space', raw: '' }], blockMarked.defaults.walkTokens);
  }
  let pos = 0;        // where the next token's source is searched from
  let k = 0;          // the next unpaired element
  let skipUntil = null;
  for (const t of tokens) {
    if (!SOURCE_TOKENS.has(t.type) || !t.raw) continue;   // e.g. marked-footnote's 'footnotes', not source text
    const at = body.startsWith(t.raw, pos) ? pos : body.indexOf(t.raw, pos);
    if (at < 0) continue;
    pos = at + t.raw.length;
    if (skipUntil) {        // inside raw HTML like <details>: its contents render inside that element
      if (t.type === 'html' && skipUntil.test(t.raw)) skipUntil = null;
      continue;
    }
    if (t.type === 'html' && /^\s*<\//.test(t.raw)) continue;
    const match = blockMatcher(t);
    if (!match) continue;
    let found = -1;
    for (let j = k; j < Math.min(kids.length, k + 4); j++) if (match(kids[j])) { found = j; break; }
    if (t.type === 'html') {
      const tag = /^\s*<([a-z][\w-]*)/i.exec(t.raw)[1];
      if (!new RegExp('</' + tag + '\\s*>', 'i').test(t.raw)) skipUntil = new RegExp('</' + tag + '\\s*>', 'i');
    }
    if (found < 0) continue;
    const el = kids[found];
    k = found + 1;
    pairs.push([bodyStart + at, el]);
    if (t.type === 'list') {
      const lis = [...el.children].filter((c) => c.tagName === 'LI');
      let ip = at;
      t.items.forEach((item, n) => {
        const iat = body.indexOf(item.raw, ip);
        if (iat < 0 || !lis[n]) return;
        ip = iat + item.raw.length;
        if (n > 0) pairs.push([bodyStart + iat, lis[n]]);
      });
    }
  }
  // Offsets to line numbers, in one pass
  const offsets = pairs.map((p) => p[0]);
  const lineOf = [];
  let line = 0;
  let from = 0;
  offsets.forEach((o) => {
    for (let i = text.indexOf('\n', from); i !== -1 && i < o; i = text.indexOf('\n', i + 1)) { line++; from = i + 1; }
    lineOf.push(line);
  });
  const lineTops = editorLineTops(lineOf);
  const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
  pairs.forEach(([, el], i) => {
    const sy = lineTops[i];
    const dy = el.getBoundingClientRect().top - base;
    // Keep both lists increasing and inside the scroll range, or the interpolation would go backwards
    if (sy > src[src.length - 1] && dy > dst[dst.length - 1] && sy < srcMax && dy < dstMax) {
      src.push(sy);
      dst.push(dy);
    }
  });
  src.push(Math.max(srcMax, src[src.length - 1] + 1));
  dst.push(Math.max(dstMax, dst[dst.length - 1] + 1));
  return { src, dst };
}

// Where given source lines start inside the textarea (in its scroll coordinates). Wrapped lines make this
// impossible to compute from line numbers, so an invisible copy of the text with the same width and font
// is laid out and measured.
let mirror = null;
function editorLineTops(lineNumbers) {
  if (!lineNumbers.length) return [];
  if (!mirror) {
    mirror = document.createElement('div');
    mirror.className = 'editor-mirror';
    mirror.setAttribute('aria-hidden', 'true');
    editorPane.appendChild(mirror);
  }
  mirror.style.width = editor.clientWidth + 'px';
  mirror.textContent = '';
  const wanted = new Set(lineNumbers);
  const lines = editor.value.split('\n');
  const marks = new Map();
  let buf = '';
  lines.forEach((l, i) => {
    if (wanted.has(i)) {
      mirror.append(buf);
      buf = '';
      const span = document.createElement('span');
      mirror.append(span);
      marks.set(i, span);
    }
    buf += l + (i < lines.length - 1 ? '\n' : '');
  });
  mirror.append(buf);
  const tops = lineNumbers.map((n) => marks.get(n).offsetTop); // the mirror is the spans' offsetParent
  mirror.textContent = '';
  return tops;
}

renderTabs();
const sessionRestored = restoreSession();

/* ---------- Files opened from the OS (installed PWA as the .md handler) ---------- */

// Needs "file_handlers" in the manifest. With launch_handler focus-existing, opening another
// file while the app is running calls this again in the same window, so it becomes a new tab.
// Waiting for the session first lets a file that was already open focus its restored tab.
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async (params) => {
    await sessionRestored;
    let opened = false;
    for (const handle of params.files || []) {
      if (handle.kind !== 'file') continue;
      try { if (await openWithHandle(handle)) opened = true; } catch (e) { console.error('Could not open launched file:', e); }
    }
    // A first launch straight from the file manager: show just that file, not about.md too
    if (opened && aboutTab && tabs.includes(aboutTab)) closeTab(aboutTab);
    aboutTab = null;
  });
}

/* ---------- Service worker ---------- */

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Service worker not registered:', e));
}
