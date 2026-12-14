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
const emptyHtml = content.innerHTML;

// Open files. Each tab: { id, name, text, handle, lastModified, size, scrollTop, unavailable, needsPermission,
// builtin }.
// `handle` is a FileSystemFileHandle, only where supported (Chrome/Edge); without it a tab can't auto-refresh.
// `needsPermission`: restored after a reload, the browser wants a click before reading the file again.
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
if (!THEMES.includes(theme)) theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark-slate' : 'light-snow';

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
  try { localStorage.setItem('mdv-theme', theme); } catch (e) { /* storage unavailable */ }
  applyTheme();
  if (active) render(active.text, scroller.scrollTop); // Mermaid needs re-rendering for its theme
  if (themeByPointer) focusDocument();
  themeByPointer = false;
});
applyTheme();

/* ---------- Table of contents toggle ---------- */

let tocVisible = true;
try { tocVisible = localStorage.getItem('mdv-toc') !== 'off'; } catch (e) { /* ignore */ }

function applyToc() {
  toc.classList.toggle('hidden', !tocVisible);
  $('toc-btn').setAttribute('aria-pressed', String(tocVisible));
}
$('toc-btn').addEventListener('click', (e) => {
  tocVisible = !tocVisible;
  try { localStorage.setItem('mdv-toc', tocVisible ? 'on' : 'off'); } catch (err) { /* ignore */ }
  applyToc();
  if (e.detail) focusDocument();
});
applyToc();

/* ---------- Full-width toggle ---------- */

let wide = false;
try { wide = localStorage.getItem('mdv-wide') === 'on'; } catch (e) { /* ignore */ }

function applyWide() {
  content.classList.toggle('wide', wide);
  $('wide-btn').setAttribute('aria-pressed', String(wide));
}
$('wide-btn').addEventListener('click', (e) => {
  wide = !wide;
  try { localStorage.setItem('mdv-wide', wide ? 'on' : 'off'); } catch (err) { /* ignore */ }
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

let uiScale = storedStep('mdv-scale', SCALE_STEPS);
let zoom = storedStep('mdv-zoom', ZOOM_STEPS);
document.documentElement.style.setProperty('--ui-scale', uiScale);
content.style.setProperty('--zoom', zoom);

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
  try { localStorage.setItem('mdv-scale', String(uiScale)); } catch (e) { /* ignore */ }
  sizeChanged('Interface ' + percent(uiScale));
}

function setZoom(z) {
  if (z === zoom) return;
  keepPosition(() => {
    zoom = z;
    content.style.setProperty('--zoom', zoom);
  });
  try { localStorage.setItem('mdv-zoom', String(zoom)); } catch (e) { /* ignore */ }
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

// marked extensions, loaded the first time a document looks like it needs them. Until then the
// document renders without them and is re-rendered once they're in.
const extensions = [
  {
    test: /\[\^[^\]\s]+\]/, // footnote reference or definition
    load: async () => {
      await loadScript(FOOTNOTE_URL);
      marked.use(window.markedFootnote({ description: 'Footnotes' }));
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
      marked.use(window.markedKatex({ throwOnError: false }));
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
try { frontMatterOpen = localStorage.getItem('mdv-fm') === 'open'; } catch (e) { /* ignore */ }

function frontMatterElement(meta) {
  const details = document.createElement('details');
  details.className = 'front-matter';
  details.open = frontMatterOpen;
  details.addEventListener('toggle', () => {
    frontMatterOpen = details.open;
    try { localStorage.setItem('mdv-fm', frontMatterOpen ? 'open' : 'closed'); } catch (e) { /* ignore */ }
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

// Rendered diagrams by theme and source. A re-render (auto-refresh, extensions loading) reuses them, so
// unchanged diagrams don't flicker through their source text.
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
  }
}

function render(text, scrollTop) {
  const gen = ++renderGen;
  const { meta, body } = splitFrontMatter(text);
  const loading = loadNeededExtensions(body);
  if (loading) loading.then(() => { if (gen === renderGen) render(text, scroller.scrollTop); }, (e) => console.warn(e));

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
  if (mermaidBlocks.length) renderMermaid(mermaidBlocks, scrollTop, gen);
}

// After a mouse action in the header, hand keyboard focus to the document so PageDown, Space and
// the arrow keys scroll it (a focused tab or button would swallow them). Keyboard use of the tabs
// keeps focus in the strip instead.
function focusDocument() {
  if (active) scroller.focus({ preventScroll: true });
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
    tab.className = 'tab' + (t === active ? ' active' : '') + (t.unavailable ? ' unavailable' : '');
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(t === active));
    tab.setAttribute('aria-controls', 'scroller');
    tab.title = t.unavailable ? t.name + ' (file unavailable, showing the last version)' : t.name;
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

const TAB_DRAG_TYPE = 'application/x-mdv-tab';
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
}

function activate(tab) {
  if (active === tab) return;
  if (active) active.scrollTop = scroller.scrollTop;
  active = tab;
  render(tab.text, tab.scrollTop);
  document.title = tab.name + ' – Markdown Viewer';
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
  tabs.splice(i, 1);
  if (tab === active) {
    active = null;
    if (tabs.length) {
      activate(tabs[Math.min(i, tabs.length - 1)]);
      return;
    }
    showEmpty();
    document.title = 'Markdown Viewer';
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
    tab.text = text;
    tab.lastModified = file.lastModified;
    tab.size = file.size;
    tab.unavailable = false;
    if (handle) { tab.handle = handle; tab.needsPermission = false; }
    if (tab === active) render(text, scroller.scrollTop);
  } else {
    tab = { id: ++tabCounter, name: file.name, text, handle: handle || null,
      lastModified: file.lastModified, size: file.size, scrollTop: 0, unavailable: false, needsPermission: false };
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
  if (e.shiftKey) return;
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
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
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
  if (!tab || !tab.handle || tab.needsPermission || checking || document.hidden) return;
  checking = true;
  try {
    if (!(await hasPermission(tab.handle))) {
      tab.needsPermission = true;
      return;
    }
    const file = await tab.handle.getFile();
    if (file.lastModified !== tab.lastModified) {
      tab.lastModified = file.lastModified;
      tab.size = file.size;
      tab.text = await file.text();
      if (tab === active) render(tab.text, scroller.scrollTop);
      saveSession();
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
      const req = indexedDB.open('mdv', 1);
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
const heavyFields = (t) => ({ text: t.text });
let savedHeavy = null;   // what this window last put in 'texts'
let savedGen = null;     // the id of that save, kept in 'textsGen' and in 'tabs' too

function saveNow() {
  clearTimeout(saveTimer);
  if (restoring) return;
  if (active) active.scrollTop = scroller.scrollTop;
  const data = {
    active: tabs.indexOf(active),
    tabs: tabs.map((t) => ({ name: t.name, handle: t.handle, lastModified: t.lastModified, size: t.size, scrollTop: t.scrollTop, builtin: t.builtin })),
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
    // Texts are kept apart since mdv-v34; older sessions have them in 'tabs' itself. Read in one transaction, and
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
  const restored = data.tabs.map((t) => ({ ...t, id: ++tabCounter, handle: t.handle || null, unavailable: false, needsPermission: false }));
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
// no settings. `mdv-seen` makes sure it happens only once, even if about.md is closed right away.
function isFirstVisit(session) {
  try {
    if (localStorage.getItem('mdv-seen')) return false;
    localStorage.setItem('mdv-seen', '1');
    if (['mdv-theme', 'mdv-toc', 'mdv-wide', 'mdv-zoom', 'mdv-scale', 'mdv-fm'].some((k) => localStorage.getItem(k) !== null)) return false;
  } catch (e) {
    return false; // without storage it would reappear on every visit
  }
  return session === undefined && !recent.length;
}

// Opens about.md, or switches to its tab if it's already open. The text is always fetched fresh,
// so a tab restored from an old session picks up an updated about.md too. The tab is marked
// `builtin` (and saved that way), so a user's own file called about.md is never mistaken for it.
const isAboutTab = (t) => t.builtin === 'about';

let aboutLoading = null;
function openAbout() {
  if (!aboutLoading) aboutLoading = openAboutNow().finally(() => { aboutLoading = null; });
  return aboutLoading;
}

async function openAboutNow() {
  try {
    const res = await fetch(ABOUT_URL);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    const tab = tabs.find(isAboutTab);
    if (tab) {
      if (tab.text !== text) {
        tab.text = text;
        tab.size = text.length;
        if (tab === active) render(text, scroller.scrollTop);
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
