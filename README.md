<p align="center">
  <img src="icons/icon.svg" width="96" height="96" alt="">
</p>

<h1 align="center">Markdown Editor</h1>

<p align="center">
  A Markdown editor and viewer that runs in your browser and installs as an app.<br>
  Write in the left panel and see the result next to it, or just read your <code>.md</code> files comfortably.<br>
  <em>A fork of <a href="https://github.com/bakatamas/md-viewer">Markdown Viewer</a>.</em>
</p>

<p align="center">
  <a href="https://randomblog.hu/tools/md-editor/"><strong>Open Markdown Editor →</strong></a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img src="docs/screenshot-light.png" alt="Markdown Editor with its about page open in the editor next to the preview, with tabs, the formatting bar, the Contents sidebar and callouts">
</picture>

## Why

Markdown Editor starts as a quiet viewer: files open in a clean preview, and it updates in place when another
program saves them. When you want to change something, open the editor next to the preview, with a formatting
toolbar, list-aware keys and scroll sync, and save straight back to the file.

Your files never leave your computer. The app reads and writes them directly in the browser; there's no server,
no upload and no account.

Only reading, never editing? [Markdown Viewer](https://randomblog.hu/tools/md-viewer/)
([source](https://github.com/bakatamas/md-viewer)) is the read-only app this one grew from, without the editor.
The two are kept in sync, so they read and display files the same way.

## Features

**Opening files**

- Folder button or <kbd>Ctrl</kbd> <kbd>O</kbd>, or drag and drop one or more files onto the window
- Install it as an app and set it as the default for `.md` files, then just double-click them in your file manager
- Each file opens in its own tab; drag tabs to reorder them
- Your tabs come back next time, and recently opened files are listed on the start screen

**Editing**

- An editor panel on the left of the preview, opened per tab with the Read | Edit switch or <kbd>Ctrl</kbd> <kbd>E</kbd>; on a phone the two take turns
- Toolbar for headings, emphasis, lists and task lists, code, quotes, callouts, links, tables, Mermaid diagrams and math; everything can be undone with <kbd>Ctrl</kbd> <kbd>Z</kbd>, and every tab keeps its own undo history
- <kbd>Enter</kbd> continues lists and quotes, <kbd>Tab</kbd> / <kbd>Shift</kbd> <kbd>Tab</kbd> indent, <kbd>Ctrl</kbd> <kbd>B</kbd> / <kbd>I</kbd> for bold and italic
- <kbd>Ctrl</kbd> <kbd>S</kbd> saves back to the file (Chrome/Edge), only when you ask; unsaved tabs are marked, and if the file changes on disk meanwhile you choose which version to keep
- New documents live in the app, kept automatically, until you save them as a file
- Scroll sync that lines up each block of the source with what it renders to (or proportional); word and character count; spellcheck in Hungarian or English per document

**Reading**

- Auto-refresh: changes saved by another program appear within a second, without losing your place
- Contents sidebar that highlights the section you're reading, with smooth scrolling
- Reading progress bar and percentage, also where the browser hides the scrollbar (touch screens, e-ink)
- 10 color themes (5 dark, 5 light), full-width mode, and a size panel that scales the whole interface (for high-resolution screens) or just the document's text, also by pinching
- Copy button on every code block
- Clean print layout, and it works offline once loaded

**Rendering**

- GitHub Flavored Markdown: tables, task lists, strikethrough, autolinks
- Syntax highlighting for code blocks
- GitHub-style callouts (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`)
- Footnotes, and math with KaTeX (`$inline$` and `$$display$$`)
- Mermaid diagrams that follow the light or dark theme
- Front matter shown as a collapsible *Properties* table
- All HTML is sanitized, so a document can't run scripts

The built-in [about page](about.md) opens on your first visit. It lists every feature and shortcut, followed by an
example of every kind of formatting. You can reopen it any time with the ⓘ button.

## Keyboard shortcuts

| Shortcut | Action |
|:--|:--|
| <kbd>Ctrl</kbd> <kbd>O</kbd> | Open files |
| <kbd>Ctrl</kbd> <kbd>E</kbd> | Show or hide the editor |
| <kbd>Ctrl</kbd> <kbd>S</kbd> / <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>S</kbd> | Save / Save as |
| <kbd>Ctrl</kbd> <kbd>B</kbd> / <kbd>Ctrl</kbd> <kbd>I</kbd> | Bold / italic (in the editor) |
| <kbd>Ctrl</kbd> <kbd>W</kbd> \* | Close the current document |
| <kbd>Ctrl</kbd> <kbd>Tab</kbd> / <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Tab</kbd> \* | Next / previous tab |
| <kbd>Ctrl</kbd> <kbd>1</kbd>…<kbd>8</kbd>, <kbd>Ctrl</kbd> <kbd>9</kbd> \* | Go to a tab, or to the last tab |
| <kbd>Ctrl</kbd> <kbd>+</kbd> / <kbd>−</kbd> / <kbd>0</kbd> | Larger / smaller / reset text size |

\* Only in the installed app. In a normal browser tab these keep their usual browser meaning.
Use <kbd>Cmd</kbd> instead of <kbd>Ctrl</kbd> on a Mac. The [about page](about.md#keyboard-shortcuts) has the full list.

## Browser support

Markdown Editor works in any modern browser. Chrome and Edge get the most out of it, because they let a web page
keep access to a file you opened. That's what makes these work:

- auto-refresh when a file is saved
- saving your edits back to the file (elsewhere, saving downloads a copy)
- reopening recent files and restoring tabs with their current contents
- opening files from the file manager after installing the app

In other browsers each file is shown as it was when you opened it.

Relative links and images (like `img/photo.png`) don't load, because the browser only gives the app the file's
contents, not its folder. Images from the web work.

## Install as an app

1. Open [Markdown Editor](https://randomblog.hu/tools/md-editor/) in Chrome or Edge.
2. Click the install icon at the right end of the address bar, or open the browser menu and choose
   *Cast, save and share → Install page as app*.
3. To open `.md` files with a double-click, set Markdown Editor as the default app for Markdown files in your
   operating system. The first time, the browser asks whether the app may open the file.

## Running it yourself

It's plain HTML, CSS and JavaScript, with no build step and no dependencies to install. The libraries load from
the jsDelivr CDN at pinned versions.

```sh
git clone https://github.com/bakatamas/md-editor.git
cd md-editor
python3 -m http.server 8000
```

Then open <http://localhost:8000>. It has to be served over HTTP or HTTPS: the service worker and the file access
APIs don't work from `file://`. To install it as an app from your own server, serve it over HTTPS.

When you change any file, bump `VERSION` in `sw.js`. Otherwise installed copies keep using their cached version.

## Built with

- [marked](https://marked.js.org) for parsing Markdown, with [marked-footnote](https://github.com/bent10/marked-extensions/tree/main/packages/footnote)
  and [marked-katex-extension](https://github.com/UziTech/marked-katex-extension)
- [DOMPurify](https://github.com/cure53/DOMPurify) for sanitizing HTML
- [highlight.js](https://highlightjs.org) for syntax highlighting
- [KaTeX](https://katex.org) for math
- [Mermaid](https://mermaid.js.org) for diagrams

The color themes come from the [Redmine Textile editor](https://randomblog.hu/tools/redmine-ticket/).
