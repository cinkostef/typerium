import { Crepe } from "@milkdown/crepe";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { remarkStringifyOptionsCtx } from "@milkdown/kit/core";
import { $prose, insert } from "@milkdown/kit/utils";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import { oneDark } from "@codemirror/theme-one-dark";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save, message } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import "./styles.css";

// ---------- environment & small helpers ----------

const IS_TAURI = "__TAURI_INTERNALS__" in window;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem("typerium:" + key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string | null) {
    try {
      if (value === null) localStorage.removeItem("typerium:" + key);
      else localStorage.setItem("typerium:" + key, value);
    } catch {
      /* storage unavailable */
    }
  },
};

const dirname = (p: string) => p.slice(0, Math.max(p.lastIndexOf("/"), 0)) || "/";
const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const isMarkdown = (p: string) => /\.(md|markdown|mdown)$/i.test(p);
const isImage = (p: string) => /\.(png|jpe?g|gif|webp|svg|avif|bmp|tiff?|heic)$/i.test(p);
const hasExtension = (p: string) => /\.[a-z0-9]+$/i.test(basename(p));

function joinPath(dir: string, rel: string): string {
  const parts = (rel.startsWith("/") ? rel : `${dir}/${rel}`).split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return "/" + out.join("/");
}

function relativePath(fromDir: string, toFile: string): string {
  const a = fromDir.split("/").filter(Boolean);
  const b = toFile.split("/").filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}

const encodePath = (p: string) => p.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
function decodePath(p: string) {
  try {
    return decodeURI(p);
  } catch {
    return p;
  }
}

function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number) {
  let t: number | undefined;
  const d = (...a: A) => {
    clearTimeout(t);
    t = window.setTimeout(() => fn(...a), ms);
  };
  d.cancel = () => clearTimeout(t);
  return d;
}

let toastTimer: number | undefined;
function toast(text: string) {
  const el = $("toast");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), 3600);
}

// ---------- language ----------

type Lang = "en" | "sv";
const STRINGS = {
  en: {
    untitled: "Untitled",
    edited: "Edited",
    notSaved: "Not saved",
    files: "Files",
    outline: "Outline",
    noFolder: "No folder open",
    openFolderTip: "Open folder (⇧⌘O)",
    sidebarTip: "Sidebar (⇧⌘L)",
    sourceTip: "Source code mode (⌘/)",
    focusTip: "Focus mode (F8)",
    typewriterTip: "Typewriter mode (F9)",
    yamlTip: "This document has YAML front matter. It is kept as is and shown in source code mode.",
    theme: "Theme",
    themeNames: { auto: "System", light: "Light", dark: "Dark" },
    placeholder: "Start writing…",
    emptyHeading: "(empty heading)",
    noHeadings: "No headings yet.",
    noMarkdown: "No Markdown files here.",
    count: (w: number, c: number, m: number) => `${w} words · ${c} characters · ${m} min read`,
    discardConfirm: "Discard unsaved changes?",
    unsavedTitle: "Unsaved changes",
    unsavedAsk: (n: string) => `Do you want to save the changes you made to “${n}”?`,
    save: "Save",
    dontSave: "Don't Save",
    cancel: "Cancel",
    appOnly: "File handling only works in the Typerium app, not in a browser.",
    onlyMarkdown: "Typerium opens Markdown files (.md, .markdown).",
    changedTitle: "File changed",
    overwriteAsk: (n: string) =>
      `“${n}” was changed by another program after you opened it. Do you want to overwrite those changes?`,
    overwrite: "Overwrite",
    reloadAsk: (n: string) =>
      `“${n}” was changed by another program. Reload it? Your unsaved changes will be lost.`,
    reload: "Reload",
    keepMine: "Keep My Changes",
    movedAway: (n: string) => `“${n}” was moved or deleted. Save to choose a new location.`,
    imageDefault: "image",
    defaultSet: "Typerium is now the default app for Markdown files.",
    defaultFailed: (e: string) => `Could not make Typerium the default app: ${e}`,
  },
  sv: {
    untitled: "Namnlös",
    edited: "Redigerad",
    notSaved: "Inte sparad",
    files: "Filer",
    outline: "Disposition",
    noFolder: "Ingen mapp öppen",
    openFolderTip: "Öppna mapp (⇧⌘O)",
    sidebarTip: "Sidopanel (⇧⌘L)",
    sourceTip: "Källkodsläge (⌘/)",
    focusTip: "Fokusläge (F8)",
    typewriterTip: "Skrivmaskinsläge (F9)",
    yamlTip: "Dokumentet har YAML-frontmatter. Den bevaras och visas i källkodsläget.",
    theme: "Tema",
    themeNames: { auto: "System", light: "Ljust", dark: "Mörkt" },
    placeholder: "Börja skriva…",
    emptyHeading: "(tom rubrik)",
    noHeadings: "Inga rubriker än.",
    noMarkdown: "Inga markdown-filer här.",
    count: (w: number, c: number, m: number) => `${w} ord · ${c} tecken · ${m} min`,
    discardConfirm: "Kasta osparade ändringar?",
    unsavedTitle: "Osparade ändringar",
    unsavedAsk: (n: string) => `Vill du spara ändringarna i ”${n}”?`,
    save: "Spara",
    dontSave: "Spara inte",
    cancel: "Avbryt",
    appOnly: "Filhantering fungerar bara i Typerium-appen, inte i webbläsaren.",
    onlyMarkdown: "Typerium öppnar markdown-filer (.md, .markdown).",
    changedTitle: "Filen har ändrats",
    overwriteAsk: (n: string) =>
      `”${n}” har ändrats av ett annat program sedan du öppnade den. Vill du skriva över de ändringarna?`,
    overwrite: "Skriv över",
    reloadAsk: (n: string) =>
      `”${n}” har ändrats av ett annat program. Vill du ladda om filen? Dina osparade ändringar försvinner då.`,
    reload: "Ladda om",
    keepMine: "Behåll mina ändringar",
    movedAway: (n: string) => `”${n}” har flyttats eller tagits bort. Spara för att välja en ny plats.`,
    imageDefault: "bild",
    defaultSet: "Typerium är nu standardappen för markdown-filer.",
    defaultFailed: (e: string) => `Kunde inte göra Typerium till standardapp: ${e}`,
  },
};
let lang: Lang = "en";
const t = () => STRINGS[lang];
const tr = t;

/** Static labels in index.html carry data-i18n / data-i18n-title keys. */
function applyStaticStrings() {
  document.documentElement.lang = lang;
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    el.textContent = String(t()[el.dataset.i18n as keyof (typeof STRINGS)["en"]]);
  });
  document.querySelectorAll<HTMLElement>("[data-i18n-title]").forEach((el) => {
    el.title = String(t()[el.dataset.i18nTitle as keyof (typeof STRINGS)["en"]]);
  });
}

/**
 * Every operation that loads, mounts, saves or switches documents runs through this
 * queue, one at a time. That rules out a save writing one document's text to another
 * document's path, or two editors mounting over each other.
 */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T> | T): Promise<T | undefined> {
  const run = chain.then(fn).catch((e) => {
    toast(String(e));
    return undefined;
  });
  chain = run;
  return run;
}

// ---------- state ----------

type Mode = "wysiwyg" | "source";
interface Entry {
  name: string;
  path: string;
  dir: boolean;
  children: Entry[];
}
interface Doc {
  text: string;
  mtime: number | null;
}

const state = {
  path: null as string | null,
  mtime: null as number | null, // modification time of the file as we last read/wrote it
  folder: null as string | null,
  dirty: false,
  mode: "wysiwyg" as Mode,
  frontmatter: "", // YAML block kept verbatim; the rich editor only sees the body
  openDirs: new Set<string>(),
};

const editorEl = $("editor");
const sourceEl = $<HTMLTextAreaElement>("source");
const scroller = $("scroller");
const body = document.body;

let crepe: Crepe | null = null;
let lastMd = "";
let suppress = true;

/** Split a leading YAML front-matter block (plus the blank lines after it) from the body. */
function splitFrontmatter(text: string): [string, string] {
  const m = text.match(/^---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/);
  return m ? [m[0], text.slice(m[0].length)] : ["", text];
}

// ---------- images ----------

function resolveImage(url: string): string {
  if (!IS_TAURI || /^(https?:|data:|blob:|asset:)/i.test(url)) return url;
  let p = decodePath(url);
  if (p.startsWith("file://")) p = p.slice(7);
  if (!p.startsWith("/")) {
    if (!state.path) return url;
    p = joinPath(dirname(state.path), p);
  }
  return convertFileSrc(p);
}

function imageName(name: string, ext: string) {
  const base =
    name
      .replace(/\.[^.]+$/, "")
      .replace(/[^\w-]+/g, "-")
      .slice(0, 40) || t().imageDefault;
  return `assets/${base}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}.${ext}`;
}

const fileToDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

/** Pasted/uploaded image: next to the document in assets/, or inline until the first save. */
async function uploadImage(file: File): Promise<string> {
  if (!IS_TAURI || !state.path) return fileToDataUrl(file);
  const ext = (file.name.split(".").pop() || file.type.split("/")[1] || "png").toLowerCase();
  const rel = imageName(file.name, ext);
  const data = Array.from(new Uint8Array(await file.arrayBuffer()));
  await invoke("write_bytes", { path: joinPath(dirname(state.path), rel), data });
  return rel;
}

/** On first save, move inline (data:) images into assets/ beside the new file. */
async function externalizeDataImages(md: string, docDir: string): Promise<string> {
  const re = /!\[([^\]]*)\]\(data:image\/([a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)\)/g;
  const found = [...md.matchAll(re)];
  for (const m of found) {
    const sub = m[2].toLowerCase();
    const ext = sub === "jpeg" ? "jpg" : sub === "svg+xml" ? "svg" : sub.replace(/[^a-z0-9]/g, "");
    const rel = imageName(m[1] || t().imageDefault, ext);
    const bin = atob(m[3]);
    const data = Array.from(bin, (c) => c.charCodeAt(0));
    await invoke("write_bytes", { path: joinPath(docDir, rel), data });
    md = md.replace(m[0], () => `![${m[1]}](${rel})`);
  }
  return md;
}

/** After "Save as" into another folder, keep relative image links pointing at the same files. */
function rebaseImageLinks(md: string, fromDir: string, toDir: string): string {
  if (fromDir === toDir) return md;
  return md.replace(/(!\[[^\]]*\]\()(?!https?:|data:|blob:|\/|#|file:)([^)\s]+)/g, (_m, head, url) => {
    const abs = joinPath(fromDir, decodePath(url));
    return head + encodePath(relativePath(toDir, abs));
  });
}

async function insertImages(paths: string[]) {
  const parts: string[] = [];
  for (const p of paths) {
    let url = encodePath(p);
    if (state.path) {
      const rel = imageName(basename(p), (p.split(".").pop() || "png").toLowerCase());
      await invoke("copy_file", { from: p, to: joinPath(dirname(state.path), rel) });
      url = rel;
    }
    parts.push(`![${basename(p).replace(/\.[^.]+$/, "")}](${url})`);
  }
  const md = parts.join("\n\n");
  if (state.mode === "source") {
    sourceEl.focus();
    document.execCommand("insertText", false, md);
  } else {
    crepe?.editor.action(insert(md));
  }
}

// ---------- focus-mode decoration (marks the top-level block holding the caret) ----------

const focusPlugin = $prose(
  () =>
    new Plugin({
      key: new PluginKey("typerium-focus"),
      props: {
        decorations(s) {
          const { $from } = s.selection;
          if ($from.depth < 1) return null;
          const start = $from.before(1);
          const node = s.doc.nodeAt(start);
          if (!node) return null;
          return DecorationSet.create(s.doc, [Decoration.node(start, start + node.nodeSize, { class: "sk-focus" })]);
        },
      },
    }),
);

// ---------- editor ----------

async function mountEditor(md: string) {
  suppress = true;
  if (crepe) {
    const old = crepe;
    crepe = null;
    await old.destroy();
  }
  editorEl.innerHTML = "";
  const dark = isDark();
  editorDark = dark;
  const c = new Crepe({
    root: editorEl,
    defaultValue: md,
    featureConfigs: {
      [Crepe.Feature.ImageBlock]: {
        proxyDomURL: resolveImage,
        onUpload: uploadImage,
        inlineOnUpload: uploadImage,
        blockOnUpload: uploadImage,
      },
      [Crepe.Feature.Placeholder]: { text: t().placeholder, mode: "doc" },
      [Crepe.Feature.CodeMirror]: { theme: dark ? oneDark : [] },
    },
  });
  c.editor
    .config((ctx) =>
      // Keep files close to common hand-written markdown ("-" bullets, like Typora).
      ctx.update(remarkStringifyOptionsCtx, (prev) => ({ ...prev, bullet: "-" as const })),
    )
    .use(focusPlugin);
  c.on((l) => l.markdownUpdated((_ctx, markdown) => onEditorChange(markdown)));
  await c.create();
  crepe = c;
  lastMd = c.getMarkdown();
  suppress = false;
  refreshDerived();
}

function onEditorChange(md: string) {
  if (suppress || md === lastMd) return;
  lastMd = md;
  markEdited();
}

/** Milkdown reports changes with a short delay; catch edits made just before an action. */
function syncDirty() {
  if (state.mode !== "wysiwyg" || !crepe || suppress) return;
  const md = crepe.getMarkdown();
  if (md !== lastMd) {
    lastMd = md;
    setDirty(true);
    scheduleDerived();
  }
}

/** The full document text, including front matter. */
function getMarkdown(): string {
  return state.mode === "source" ? sourceEl.value : state.frontmatter + (crepe?.getMarkdown() ?? "");
}

/** Show `text` as the current document in whichever mode is active. */
async function showText(text: string) {
  if (state.mode === "source") {
    sourceEl.value = text;
    autosizeSource();
    refreshDerived();
  } else {
    const [fm, rest] = splitFrontmatter(text);
    state.frontmatter = fm;
    await mountEditor(rest);
  }
  updateFrontmatterBadge();
}

function updateFrontmatterBadge() {
  $("fm-badge").hidden = !(state.mode === "wysiwyg" && state.frontmatter);
}

function autosizeSource() {
  sourceEl.style.height = "auto";
  sourceEl.style.height = sourceEl.scrollHeight + "px";
}

async function setMode(mode: Mode) {
  if (mode === state.mode) return;
  if (mode === "source") {
    syncDirty();
    sourceEl.value = getMarkdown();
    state.mode = "source";
    editorEl.hidden = true;
    sourceEl.hidden = false;
    autosizeSource();
    sourceEl.focus();
    sourceEl.setSelectionRange(0, 0);
  } else {
    state.mode = "wysiwyg";
    sourceEl.blur(); // WebKit keeps focus in a hidden textarea; typing would vanish into it
    sourceEl.hidden = true;
    editorEl.hidden = false;
    const [fm, rest] = splitFrontmatter(sourceEl.value);
    state.frontmatter = fm;
    await mountEditor(rest);
  }
  body.classList.toggle("source-mode", mode === "source");
  $("btn-source").classList.toggle("on", mode === "source");
  updateFrontmatterBadge();
  focusEditor();
}

/** Put the caret in the visible editor so typing goes where the user is looking. */
function focusEditor() {
  if (state.mode === "source") sourceEl.focus();
  else editorEl.querySelector<HTMLElement>(".ProseMirror")?.focus();
}

sourceEl.addEventListener("input", () => {
  if (state.mode !== "source") return;
  autosizeSource();
  markEdited();
});
sourceEl.addEventListener("keydown", (e) => {
  if (e.key === "Tab" && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    document.execCommand("insertText", false, "  ");
  }
});

// ---------- dirty state, title, autosave ----------

function markEdited() {
  setDirty(true);
  scheduleDerived();
  scheduleAutosave();
}

function docName() {
  return state.path ? basename(state.path) : t().untitled;
}

function setDirty(d: boolean) {
  state.dirty = d;
  const title = `${docName()}${d ? ` — ${t().edited}` : ""}`;
  $("doc-title").textContent = title;
  $("doc-title").title = state.path ?? t().notSaved;
  document.title = title;
  if (IS_TAURI) getCurrentWindow().setTitle(title).catch(() => {});
}

// Autosave only applies to documents that already live on disk (like Typora on macOS).
const scheduleAutosave = debounce(() => {
  serial(async () => {
    syncDirty();
    if (state.dirty && state.path) await saveDoc();
  });
}, 1500);

// ---------- derived views: outline + word count ----------

interface Heading {
  level: number;
  text: string;
  line: number;
}

function parseHeadings(md: string): Heading[] {
  const out: Heading[] = [];
  const skip = splitFrontmatter(md)[0].split("\n").length - 1;
  let fence: string | null = null;
  md.split("\n").forEach((line, i) => {
    if (i < skip) return;
    const f = line.match(/^\s*(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1];
      else if (line.trim().startsWith(fence)) fence = null;
      return;
    }
    if (fence) return;
    const m = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (m) {
      const text = m[2].replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`~]/g, "");
      out.push({ level: m[1].length, text: text || t().emptyHeading, line: i });
    }
  });
  return out;
}

function renderOutline(md: string) {
  const nav = $("outline");
  const hs = parseHeadings(md);
  if (!hs.length) {
    nav.replaceChildren(emptyNote(t().noHeadings));
    return;
  }
  const min = Math.min(...hs.map((h) => h.level));
  nav.replaceChildren(
    ...hs.map((h, idx) => {
      const b = document.createElement("button");
      b.className = "ol-item";
      b.style.paddingLeft = `${12 + (h.level - min) * 14}px`;
      b.textContent = h.text;
      b.addEventListener("click", () => jumpToHeading(idx, h.line));
      return b;
    }),
  );
}

function jumpToHeading(idx: number, line: number) {
  if (state.mode === "wysiwyg") {
    const hs = editorEl.querySelectorAll(".ProseMirror :is(h1,h2,h3,h4,h5,h6)");
    hs[idx]?.scrollIntoView({ block: "start", behavior: "smooth" });
  } else {
    const lines = sourceEl.value.split("\n");
    const offset = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0);
    sourceEl.focus();
    sourceEl.setSelectionRange(offset, offset);
    const lh = parseFloat(getComputedStyle(sourceEl).lineHeight) || 24;
    scroller.scrollTo({ top: sourceEl.offsetTop + line * lh - 40, behavior: "smooth" });
  }
}

function renderCount(md: string) {
  const text = splitFrontmatter(md)[1]
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`~|-]/g, " ");
  const words = (text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) || []).length;
  const chars = text.replace(/\s/g, "").length;
  const mins = Math.max(1, Math.round(words / 200));
  $("st-count").textContent = t().count(words, chars, mins);
}

function refreshDerived() {
  const md = getMarkdown();
  renderOutline(md);
  renderCount(md);
}
const scheduleDerived = debounce(refreshDerived, 250);

// ---------- documents (call these only from inside serial()) ----------

async function loadDocument(path: string | null, doc: Doc) {
  scheduleAutosave.cancel();
  state.path = path;
  state.mtime = doc.mtime;
  await showText(doc.text);
  setDirty(false);
  scroller.scrollTop = 0;
  store.set("lastFile", path);
  markActiveFile();
}

async function confirmLeave(): Promise<boolean> {
  if (!state.dirty) return true;
  if (!IS_TAURI) return window.confirm(t().discardConfirm);
  const s = t();
  const r = await message(s.unsavedAsk(docName()), {
    title: s.unsavedTitle,
    kind: "warning",
    buttons: { yes: s.save, no: s.dontSave, cancel: s.cancel },
  });
  if (r === s.save || r === "Yes") return saveDoc();
  if (r === s.dontSave || r === "No") {
    setDirty(false);
    return true;
  }
  return false;
}

/** Save silently when the document already lives on disk (autosave semantics);
 *  only untitled work, or a failed save, needs a question. */
async function prepareToLeave(): Promise<boolean> {
  scheduleAutosave.cancel();
  syncDirty();
  if (!state.dirty) return true;
  if (IS_TAURI && state.path && (await saveDoc())) return true;
  return confirmLeave();
}

function requireApp(): boolean {
  if (!IS_TAURI) toast(t().appOnly);
  return IS_TAURI;
}

async function newDoc() {
  if (!(await prepareToLeave())) return;
  await loadDocument(null, { text: "", mtime: null });
  focusEditor();
}

async function openPath(path: string) {
  if (!requireApp()) return;
  if (await invoke<boolean>("is_dir", { path })) {
    await openFolder(path);
    return;
  }
  if (path === state.path) return;
  if (!isMarkdown(path)) {
    toast(t().onlyMarkdown);
    return;
  }
  if (!(await prepareToLeave())) return;
  const doc = await invoke<Doc>("read_text", { path });
  await loadDocument(path, doc);
  if (!state.folder || !path.startsWith(state.folder + "/")) await openFolder(dirname(path));
  else revealInTree(path);
  focusEditor();
}

async function openFileDialog() {
  if (!requireApp()) return;
  const p = await open({
    multiple: false,
    directory: false,
    defaultPath: state.folder ?? undefined,
    filters: [{ name: "Markdown", extensions: ["md", "markdown", "mdown"] }],
  });
  if (typeof p === "string") await openPath(p);
}

async function askOverwrite(): Promise<boolean> {
  const s = t();
  const r = await message(s.overwriteAsk(docName()), {
    title: s.changedTitle,
    kind: "warning",
    buttons: { ok: s.overwrite, cancel: s.cancel },
  });
  return r === s.overwrite || r === "Ok";
}

async function saveDoc(saveAs = false): Promise<boolean> {
  if (!requireApp()) return false;
  scheduleAutosave.cancel();
  syncDirty();
  const oldPath = state.path;
  let path = oldPath;
  if (!path || saveAs) {
    const picked = await save({
      defaultPath: oldPath ?? `${state.folder ? state.folder + "/" : ""}${t().untitled}.md`,
      filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
    });
    if (!picked) return false;
    path = isMarkdown(picked) ? picked : picked + ".md";
  } else {
    // Someone else changed the file since we read it: never overwrite silently.
    const now = await invoke<number | null>("file_mtime", { path });
    if (now !== null && state.mtime !== null && now !== state.mtime && !(await askOverwrite())) return false;
  }

  let text = getMarkdown();
  const original = text;
  if (path !== oldPath) {
    text = await externalizeDataImages(text, dirname(path));
    if (oldPath) text = rebaseImageLinks(text, dirname(oldPath), dirname(path));
  }
  try {
    state.mtime = await invoke<number | null>("write_text", { path, content: text });
  } catch (e) {
    toast(String(e));
    return false;
  }
  state.path = path;
  if (text !== original) await showText(text); // image links were rewritten
  setDirty(false);
  if (path !== oldPath) {
    store.set("lastFile", path);
    if (state.folder && path.startsWith(state.folder + "/")) await refreshTree();
    else await openFolder(dirname(path));
    revealInTree(path);
  }
  return true;
}

/** When the window regains focus: pick up edits made in other programs. */
async function checkExternalChange() {
  if (!IS_TAURI || !state.path) return;
  const now = await invoke<number | null>("file_mtime", { path: state.path });
  if (now === state.mtime) return;
  if (now === null) {
    toast(t().movedAway(docName()));
    state.path = null;
    state.mtime = null;
    setDirty(true);
    markActiveFile();
    return;
  }
  syncDirty();
  if (state.dirty) {
    const s = t();
    const r = await message(s.reloadAsk(docName()), {
      title: s.changedTitle,
      kind: "warning",
      buttons: { ok: s.reload, cancel: s.keepMine },
    });
    if (r !== s.reload && r !== "Ok") {
      state.mtime = now; // the user chose their version; the next save overwrites on purpose
      return;
    }
  }
  const top = scroller.scrollTop;
  const doc = await invoke<Doc>("read_text", { path: state.path });
  await loadDocument(state.path, doc);
  scroller.scrollTop = top;
}

async function closeWindow() {
  if (IS_TAURI) await getCurrentWindow().close(); // continues in onCloseRequested
}

async function quitApp() {
  if (!IS_TAURI) return;
  if (await prepareToLeave()) await invoke("quit_app");
  else await invoke("cancel_quit");
}

// ---------- folder tree ----------

async function openFolder(dir?: string) {
  if (!requireApp()) return;
  if (!dir) {
    const d = await open({ directory: true, multiple: false, defaultPath: state.folder ?? undefined });
    if (typeof d !== "string") return;
    dir = d;
  }
  state.folder = dir;
  store.set("lastFolder", dir);
  $("folder-name").textContent = basename(dir) || dir;
  $("folder-name").title = dir;
  await refreshTree();
  if (state.path) revealInTree(state.path);
  showTab("files");
}

let lastTreeKey = "";
async function refreshTree() {
  if (!state.folder || !IS_TAURI) return;
  const folder = state.folder;
  try {
    const entries = await invoke<Entry[]>("list_tree", { dir: folder });
    if (folder !== state.folder) return; // another folder was opened meanwhile
    // Re-rendering replaces the buttons; skip it when nothing changed so a click that
    // also focuses the window (and triggers this refresh) is not swallowed.
    const key = folder + "\n" + JSON.stringify(entries);
    if (key === lastTreeKey) {
      markActiveFile();
      return;
    }
    lastTreeKey = key;
    $("tree").replaceChildren(entries.length ? renderEntries(entries, 0) : emptyNote(t().noMarkdown));
    markActiveFile();
  } catch (e) {
    toast(String(e));
  }
}

function emptyNote(text: string) {
  const p = document.createElement("p");
  p.className = "empty";
  p.textContent = text;
  return p;
}

function renderEntries(entries: Entry[], depth: number): HTMLUListElement {
  const ul = document.createElement("ul");
  for (const e of entries) {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.className = e.dir ? "tr-dir" : "tr-file";
    b.style.paddingLeft = `${10 + depth * 14}px`;
    b.dataset.path = e.path;
    b.title = e.path;
    if (e.dir) {
      const isOpen = state.openDirs.has(e.path);
      const caret = document.createElement("span");
      caret.className = "caret";
      caret.textContent = isOpen ? "▾" : "▸";
      b.append(caret, e.name);
      const child = renderEntries(e.children, depth + 1);
      child.hidden = !isOpen;
      b.addEventListener("click", () => {
        const nowOpen = child.hidden;
        child.hidden = !nowOpen;
        caret.textContent = nowOpen ? "▾" : "▸";
        if (nowOpen) state.openDirs.add(e.path);
        else state.openDirs.delete(e.path);
      });
      li.append(b, child);
    } else {
      b.textContent = e.name.replace(/\.(md|markdown|mdown)$/i, "");
      b.addEventListener("click", () => serial(() => openPath(e.path)));
      li.append(b);
    }
    ul.append(li);
  }
  return ul;
}

function markActiveFile() {
  document.querySelectorAll("#tree .tr-file.active").forEach((el) => el.classList.remove("active"));
  if (!state.path) return;
  document.querySelector(`#tree .tr-file[data-path="${CSS.escape(state.path)}"]`)?.classList.add("active");
}

function revealInTree(path: string) {
  if (!state.folder) return;
  let changed = false;
  for (let d = dirname(path); d.startsWith(state.folder + "/"); d = dirname(d)) {
    if (!state.openDirs.has(d)) {
      state.openDirs.add(d);
      changed = true;
    }
  }
  const scroll = () =>
    requestAnimationFrame(() => document.querySelector("#tree .tr-file.active")?.scrollIntoView({ block: "nearest" }));
  if (changed) {
    lastTreeKey = "";
    refreshTree().then(scroll);
  } else {
    markActiveFile();
    scroll();
  }
}

// ---------- sidebar, modes, theme, zoom ----------

function showTab(tab: "files" | "outline") {
  document.querySelectorAll<HTMLElement>(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === tab));
  $("panel-files").hidden = tab !== "files";
  $("panel-outline").hidden = tab !== "outline";
  toggleSidebar(true);
}
document
  .querySelectorAll<HTMLElement>(".tab")
  .forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab as "files" | "outline")));

function toggleSidebar(force?: boolean) {
  const show = force ?? body.classList.contains("no-sidebar");
  body.classList.toggle("no-sidebar", !show);
  store.set("sidebar", show ? "1" : "0");
}

function toggleFlag(cls: string, btn: string) {
  const on = body.classList.toggle(cls);
  $(btn).classList.toggle("on", on);
  store.set(cls, on ? "1" : "0");
  if (cls === "typewriter" && on) centerCaret();
}

const THEMES = ["auto", "light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
function isDark() {
  const t = document.documentElement.dataset.theme;
  return t === "dark" || (t !== "light" && darkQuery.matches);
}
let editorDark: boolean | null = null;

function applyTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
  $("btn-theme").title = `${tr().theme}: ${tr().themeNames[t]}`;
  store.set("theme", t);
  syncEditorTheme();
}

// Code blocks are CodeMirror views with their own theme; rebuild the editor when the
// effective light/dark appearance changes so they follow.
function syncEditorTheme() {
  serial(async () => {
    if (editorDark === null || editorDark === isDark() || state.mode !== "wysiwyg" || !crepe) return;
    syncDirty();
    const top = scroller.scrollTop;
    await mountEditor(crepe.getMarkdown());
    scroller.scrollTop = top;
  });
}
darkQuery.addEventListener("change", syncEditorTheme);

function cycleTheme() {
  const cur = (document.documentElement.dataset.theme as Theme) || "auto";
  applyTheme(THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length]);
}

let fontSize = Number(store.get("fontSize")) || 17;
function setFontSize(px: number) {
  fontSize = Math.min(28, Math.max(12, px));
  document.documentElement.style.setProperty("--sk-font-size", fontSize + "px");
  store.set("fontSize", String(fontSize));
  if (state.mode === "source") autosizeSource();
}

// Typewriter mode: keep the caret line vertically centred.
function centerCaret() {
  if (!body.classList.contains("typewriter") || state.mode !== "wysiwyg") return;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !editorEl.contains(sel.anchorNode)) return;
  const range = sel.getRangeAt(0);
  let rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
  if (!rect || (rect.top === 0 && rect.height === 0)) {
    const el = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement;
    if (!el) return;
    rect = el.getBoundingClientRect();
  }
  const box = scroller.getBoundingClientRect();
  const delta = rect.top + rect.height / 2 - (box.top + box.height / 2);
  if (Math.abs(delta) > 6) scroller.scrollBy({ top: delta, behavior: "smooth" });
}
document.addEventListener("selectionchange", debounce(centerCaret, 30));

// ---------- language switching & default app ----------

async function setLanguage(l: Lang) {
  if (l === lang) {
    // Re-selecting the active language un-ticks its menu item; rebuild the menu.
    if (IS_TAURI) await invoke("set_language", { lang: l }).catch(() => {});
    return;
  }
  lang = l;
  store.set("lang", l);
  if (IS_TAURI) await invoke("set_language", { lang: l }).catch((e) => toast(String(e)));
  applyStaticStrings();
  applyTheme((document.documentElement.dataset.theme as Theme) || "auto");
  setDirty(state.dirty);
  if (state.folder) {
    $("folder-name").textContent = basename(state.folder) || state.folder;
    lastTreeKey = "";
    refreshTree();
  }
  refreshDerived();
  // The editor placeholder is set when the editor is created.
  serial(async () => {
    if (state.mode !== "wysiwyg" || !crepe) return;
    syncDirty();
    const top = scroller.scrollTop;
    await mountEditor(crepe.getMarkdown());
    scroller.scrollTop = top;
  });
}

async function makeDefaultApp() {
  if (!requireApp()) return;
  try {
    await invoke("make_default_app");
    toast(t().defaultSet);
  } catch (e) {
    toast(t().defaultFailed(String(e)));
  }
}

// ---------- commands: native menu + keyboard (Typora-style shortcuts) ----------

const docCommands: Record<string, () => Promise<unknown>> = {
  new: newDoc,
  open: openFileDialog,
  "open-folder": () => openFolder(),
  save: () => saveDoc(),
  "save-as": () => saveDoc(true),
  quit: quitApp,
  source: () => setMode(state.mode === "source" ? "wysiwyg" : "source"),
};
const uiCommands: Record<string, () => unknown> = {
  close: closeWindow,
  "lang-en": () => setLanguage("en"),
  "lang-sv": () => setLanguage("sv"),
  "make-default": makeDefaultApp,
  sidebar: () => toggleSidebar(),
  outline: () => showTab("outline"),
  files: () => showTab("files"),
  focus: () => toggleFlag("focus-mode", "btn-focus"),
  typewriter: () => toggleFlag("typewriter", "btn-typewriter"),
  theme: cycleTheme,
  "zoom-in": () => setFontSize(fontSize + 1),
  "zoom-out": () => setFontSize(fontSize - 1),
  "zoom-reset": () => setFontSize(17),
};

// A shortcut can reach us both as a keydown and as a native menu event (which one
// wins depends on the keyboard layout and WebKit), so run each command once per press.
type Source = "key" | "menu" | "ui";
let lastCommand = { id: "", source: "ui" as Source, at: 0 };
function runCommand(id: string, source: Source = "ui") {
  const now = performance.now();
  const sameKeyPress = id === lastCommand.id && source !== lastCommand.source && source !== "ui" && lastCommand.source !== "ui";
  if (sameKeyPress && now - lastCommand.at < 250) return;
  lastCommand = { id, source, at: now };
  if (docCommands[id]) serial(docCommands[id]);
  else Promise.resolve(uiCommands[id]?.()).catch((e) => toast(String(e)));
}

function shortcutFor(e: KeyboardEvent): string | null {
  if (e.key === "F8") return "focus";
  if (e.key === "F9") return "typewriter";
  // ⌘ only: Ctrl+letter are macOS text-editing keys (Ctrl+N = next line, …).
  if (!e.metaKey || e.ctrlKey || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (e.shiftKey) {
    if (e.code === "Digit1") return "outline";
    if (e.code === "Digit3") return "files";
    if (k === "o") return "open-folder";
    if (k === "s") return "save-as";
    if (k === "l") return "sidebar";
  }
  // ⌘/ — on Nordic layouts "/" is ⇧7, which WebKit may report as "7" while ⌘ is held.
  if (k === "/" || (e.shiftKey && e.code === "Digit7")) return "source";
  if (e.shiftKey) return null;
  const map: Record<string, string> = {
    n: "new",
    o: "open",
    s: "save",
    w: "close",
    q: "quit",
    "=": "zoom-in",
    "+": "zoom-in",
    "-": "zoom-out",
    "0": "zoom-reset",
  };
  return map[k] ?? null;
}

window.addEventListener(
  "keydown",
  (e) => {
    const id = shortcutFor(e);
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    // Holding a key must not fire toggles or file actions over and over.
    if (e.repeat && !id.startsWith("zoom")) return;
    runCommand(id, "key");
  },
  true,
);

$("btn-sidebar").addEventListener("click", () => runCommand("sidebar"));
$("btn-source").addEventListener("click", () => runCommand("source"));
$("btn-focus").addEventListener("click", () => runCommand("focus"));
$("btn-typewriter").addEventListener("click", () => runCommand("typewriter"));
$("btn-theme").addEventListener("click", () => runCommand("theme"));
$("btn-open-folder").addEventListener("click", () => runCommand("open-folder"));
$("fm-badge").addEventListener("click", () => runCommand("source"));

// Links: never navigate the app window. ⌘-click opens web links in the browser
// and relative .md links inside Typerium (like Typora).
document.addEventListener(
  "click",
  (e) => {
    const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a || !editorEl.contains(a)) return;
    e.preventDefault();
    if (!e.metaKey) return;
    const href = a.getAttribute("href") ?? "";
    if (/^(https?:|mailto:)/i.test(href)) {
      if (IS_TAURI) openUrl(href).catch((err) => toast(String(err)));
      else window.open(href, "_blank");
    } else if (state.path && href && !href.startsWith("#")) {
      const target = joinPath(dirname(state.path), decodePath(href.split("#")[0]));
      if (isMarkdown(target)) serial(() => openPath(target));
    }
  },
  true,
);

// ---------- startup ----------

const SAMPLE = `# Welcome to Typerium

Typerium is a **local** Markdown editor where formatting shows *as you type*.

## Try it

- Type \`#\` + space for a heading
- \`>\` for a quote, \`-\` for a list, \`1.\` for a numbered list
- Press \`/\` on an empty line for the block menu

> Select text to get the toolbar.

\`\`\`js
console.log("Code block with syntax highlighting");
\`\`\`

| Feature | Shortcut |
| --- | --- |
| Source code mode | ⌘/ |
| Focus mode | F8 |
| Typewriter mode | F9 |

Math: $E = mc^2$
`;

async function restore() {
  const lastFolder = store.get("lastFolder");
  if (lastFolder) {
    if (await invoke<boolean>("is_dir", { path: lastFolder })) await openFolder(lastFolder);
    else store.set("lastFolder", null);
  }

  const pending = await invoke<string[]>("take_pending");
  const candidates = [pending[pending.length - 1], store.get("lastFile")].filter((p): p is string => !!p);
  for (const p of candidates) {
    try {
      if (await invoke<boolean>("is_dir", { path: p })) {
        await openFolder(p);
        continue;
      }
      const doc = await invoke<Doc>("read_text", { path: p });
      await loadDocument(p, doc);
      if (!state.folder || !p.startsWith(state.folder + "/")) await openFolder(dirname(p));
      revealInTree(p);
      focusEditor();
      return;
    } catch {
      if (p === store.get("lastFile")) store.set("lastFile", null);
    }
  }
  await loadDocument(null, { text: "", mtime: null });
  focusEditor();
}

async function start() {
  const saved = IS_TAURI ? await invoke<string>("get_language").catch(() => null) : store.get("lang");
  lang = saved === "sv" ? "sv" : "en";
  applyStaticStrings();
  applyTheme((store.get("theme") as Theme) || "auto");
  setFontSize(fontSize);
  if (store.get("sidebar") === "0") body.classList.add("no-sidebar");
  if (store.get("focus-mode") === "1") toggleFlag("focus-mode", "btn-focus");
  if (store.get("typewriter") === "1") toggleFlag("typewriter", "btn-typewriter");

  if (!IS_TAURI) {
    await serial(() => loadDocument(null, { text: SAMPLE, mtime: null }));
    return;
  }

  const win = getCurrentWindow();
  await win.onCloseRequested(async (e) => {
    if (await serial(prepareToLeave)) await invoke("allow_exit");
    else e.preventDefault();
  });
  await win.onFocusChanged(({ payload: focused }) => {
    if (focused) {
      refreshTree();
      serial(checkExternalChange);
    } else {
      serial(async () => {
        syncDirty();
        if (state.dirty && state.path) await saveDoc();
      });
    }
  });
  await getCurrentWebview().onDragDropEvent((ev) => {
    if (ev.payload.type !== "drop") return;
    const paths = ev.payload.paths;
    const images = paths.filter(isImage);
    if (images.length) {
      serial(() => insertImages(images));
      return;
    }
    const p = paths.find((x) => isMarkdown(x) || !hasExtension(x));
    if (p) serial(() => openPath(p));
  });
  await listen<string>("menu", (e) => runCommand(e.payload, "menu"));
  await listen("open-files", () =>
    serial(async () => {
      const files = await invoke<string[]>("take_pending");
      if (files.length) await openPath(files[files.length - 1]);
    }),
  );

  await serial(restore);
}

start().catch((e) => toast(String(e)));
