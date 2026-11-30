# Typerium

A local, distraction-free Markdown editor for macOS in the spirit of Typora: formatting
shows as you type. Built with Tauri 2 (Rust) and Milkdown Crepe. No Typora code is used.

English by default; switch to Swedish under **View › Language**.

## Install on another Mac (e.g. a work computer)

Requirements: an Apple Silicon Mac, the [GitHub CLI](https://cli.github.com) signed in to an
account with access to this private repo (`brew install gh && gh auth login`).

```bash
gh repo clone cinkostef/typerium ~/Projects/typerium
~/Projects/typerium/scripts/install.sh
```

The script downloads the latest release build, installs it to `/Applications/Typerium.app`
and registers it with macOS. Then open Typerium and choose
**Typerium › Make Default Markdown App** so `.md` files open in Typerium instead of Typora.

To build from source instead (needs Node.js 20+ and [Rust](https://rustup.rs)):

```bash
~/Projects/typerium/scripts/install.sh --source
```

Update later with `git pull` and the same command. Settings (theme, language, last folder)
are stored per computer.

## Features

- WYSIWYG editing: headings, lists, quotes, tables, code blocks with syntax highlighting,
  math (KaTeX), images
- `/` on an empty line opens the block menu; selecting text shows a toolbar
- Source code mode (raw Markdown) and back
- Sidebar with a folder tree (Markdown files only) and a clickable outline
- Autosave for files that already exist on disk, plus saving when the window loses focus
- Safe saving (temp file + rename, symlinks and permissions kept); never silently
  overwrites edits made by other programs — it reloads or asks
- YAML front matter is preserved verbatim (shown in source code mode)
- Pasted or dropped images are stored in `assets/` next to the document
- Focus mode, typewriter mode, light/dark/system theme, text size
- Opens files from Finder ("Open With", double-click once it is the default app) and drag & drop
- Asks before quitting with unsaved work, including Quit from the Dock or at logout

## Keyboard shortcuts

| | |
|---|---|
| ⌘N / ⌘O / ⇧⌘O | New / Open file / Open folder |
| ⌘S / ⇧⌘S | Save / Save As |
| ⌘/ (⇧⌘7 on Nordic keyboards) | Source code mode |
| ⇧⌘L | Show/hide sidebar |
| ⇧⌘1 / ⇧⌘3 | Outline / Files |
| F8 / F9 | Focus mode / Typewriter mode |
| ⌘+ / ⌘- / ⌘0 | Text size |
| ⌘-click a link | Open it (web links in the browser, `.md` links in Typerium) |

## Development

```bash
npm install
npm run tauri dev      # the app with hot reload
npm run dev            # just the web view at http://localhost:1420 (no file access)
npm run tauri build -- --bundles app
```

The app is written to `src-tauri/target/release/bundle/macos/Typerium.app`.

### Publishing a new build

```bash
npm run tauri build -- --bundles app
ditto -c -k --keepParent src-tauri/target/release/bundle/macos/Typerium.app Typerium-macos-arm64.zip
gh release create v1.x.y Typerium-macos-arm64.zip --title "Typerium 1.x.y" --notes "…"
```

### Test harness

`dev/harness.html` runs the real UI against an in-memory fake file system
(open `http://localhost:1420/dev/harness.html` with `npm run dev`). It is not part of the app build.

### Layout

- `src/main.ts` – editor, documents, sidebar, commands, UI strings (English/Swedish)
- `src-tauri/src/lib.rs` – file access, native menu, quit handling, default-app registration
- `design/icon.svg` – app icon source (`npx tauri icon design/icon.png` regenerates all sizes)
- `scripts/install.sh` – installer for other Macs
