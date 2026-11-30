use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::{
    menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    Emitter, Manager,
};

/// Files handed to the app (CLI args or Finder "Open With") before the UI asked for them.
#[derive(Default)]
struct Pending(Mutex<Vec<String>>);

/// Set by the UI once unsaved work has been dealt with and the app may exit.
#[derive(Default)]
struct AllowExit(AtomicBool);

#[derive(Serialize)]
struct Entry {
    name: String,
    path: String,
    dir: bool,
    children: Vec<Entry>,
}

#[derive(Serialize)]
struct Document {
    text: String,
    mtime: Option<u64>,
}

const MD_EXT: [&str; 3] = ["md", "markdown", "mdown"];
const MAX_DEPTH: usize = 8;
/// Upper bound on directory entries inspected per scan, so opening a file that lives
/// directly in a huge folder (e.g. the home directory) cannot stall the app.
const MAX_VISITED: usize = 20_000;
const SKIP_DIRS: [&str; 5] = ["node_modules", "target", "Library", "build", "dist"];

fn is_markdown(p: &Path) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| MD_EXT.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn walk(dir: &Path, depth: usize, budget: &mut usize) -> Vec<Entry> {
    let Ok(rd) = fs::read_dir(dir) else { return vec![] };
    let mut out = Vec::new();
    for e in rd.flatten() {
        if *budget == 0 {
            break;
        }
        *budget -= 1;
        let path = e.path();
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_dir() {
            if depth >= MAX_DEPTH || SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            let children = walk(&path, depth + 1, budget);
            // Only show folders that (eventually) contain markdown.
            if !children.is_empty() {
                out.push(Entry {
                    name,
                    path: path.to_string_lossy().into_owned(),
                    dir: true,
                    children,
                });
            }
        } else if is_markdown(&path) {
            out.push(Entry {
                name,
                path: path.to_string_lossy().into_owned(),
                dir: false,
                children: vec![],
            });
        }
    }
    out.sort_by(|a, b| {
        b.dir
            .cmp(&a.dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    out
}

fn mtime_of(path: &Path) -> Option<u64> {
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    let d = modified.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(d.as_millis() as u64)
}

// File-system commands are async so they run off the main thread and never freeze the UI.

#[tauri::command]
async fn list_tree(dir: String) -> Result<Vec<Entry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(&dir);
        if !p.is_dir() {
            return Err(format!("Not a folder: {dir}"));
        }
        let mut budget = MAX_VISITED;
        Ok(walk(&p, 0, &mut budget))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn is_dir(path: String) -> bool {
    Path::new(&path).is_dir()
}

#[tauri::command]
async fn file_mtime(path: String) -> Option<u64> {
    mtime_of(Path::new(&path))
}

#[tauri::command]
async fn read_text(path: String) -> Result<Document, String> {
    let text = fs::read_to_string(&path).map_err(|e| format!("Could not read {path}: {e}"))?;
    Ok(Document { text, mtime: mtime_of(Path::new(&path)) })
}

/// Write via a temp file + rename so a crash never leaves a half-written document.
/// Symlinks are followed (the link stays a link) and file permissions are kept.
fn atomic_write(path: &Path, data: &[u8]) -> Result<(), String> {
    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Could not create the folder: {e}"))?;
    }
    let file_name = target
        .file_name()
        .ok_or("Invalid file name")?
        .to_string_lossy()
        .into_owned();
    let tmp = target.with_file_name(format!(".{file_name}.typerium-tmp"));
    fs::write(&tmp, data).map_err(|e| format!("Could not write: {e}"))?;
    if let Ok(meta) = fs::metadata(&target) {
        let _ = fs::set_permissions(&tmp, meta.permissions());
    }
    fs::rename(&tmp, &target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Could not save: {e}")
    })
}

/// Returns the file's new modification time so the UI can detect outside edits.
#[tauri::command]
async fn write_text(path: String, content: String) -> Result<Option<u64>, String> {
    let p = Path::new(&path);
    atomic_write(p, content.as_bytes())?;
    Ok(mtime_of(p))
}

#[tauri::command]
async fn write_bytes(path: String, data: Vec<u8>) -> Result<(), String> {
    atomic_write(Path::new(&path), &data)
}

#[tauri::command]
async fn copy_file(from: String, to: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&to).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::copy(&from, &to)
        .map(|_| ())
        .map_err(|e| format!("Could not copy the image: {e}"))
}

#[tauri::command]
fn take_pending(state: tauri::State<Pending>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap())
}

/// Called by the UI when the window may close without further questions.
#[tauri::command]
fn allow_exit(state: tauri::State<AllowExit>) {
    state.0.store(true, Ordering::SeqCst);
}

/// Called by the UI once unsaved work has been handled.
#[tauri::command]
fn quit_app(app: tauri::AppHandle, state: tauri::State<AllowExit>) {
    state.0.store(true, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    if mac_quit::reply(&app, true) {
        return; // a Dock/system quit was waiting; let it continue
    }
    app.exit(0);
}

/// Called by the UI when the user cancelled quitting (e.g. "Avbryt" in the save prompt).
#[tauri::command]
fn cancel_quit(_app: tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    mac_quit::reply(&_app, false);
}

/// tao answers "Quit" from the Dock, AppleScript or logout by terminating at once.
/// Add `applicationShouldTerminate:` to its app delegate so the UI can save or ask
/// first (NSTerminateLater), then answer through `quit_app` / `cancel_quit`.
#[cfg(target_os = "macos")]
mod mac_quit {
    use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
    use objc2::{class, msg_send, sel};
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        OnceLock,
    };
    use tauri::{AppHandle, Emitter, Manager};

    static APP: OnceLock<AppHandle> = OnceLock::new();
    static PENDING: AtomicBool = AtomicBool::new(false);

    const TERMINATE_CANCEL: usize = 0;
    const TERMINATE_NOW: usize = 1;
    const TERMINATE_LATER: usize = 2;

    unsafe extern "C-unwind" fn should_terminate(
        _this: *mut AnyObject,
        _cmd: Sel,
        _sender: *mut AnyObject,
    ) -> usize {
        let Some(app) = APP.get() else { return TERMINATE_NOW };
        let allowed = app.state::<super::AllowExit>().0.load(Ordering::SeqCst);
        if allowed || app.webview_windows().is_empty() {
            return TERMINATE_NOW;
        }
        if PENDING.swap(true, Ordering::SeqCst) {
            return TERMINATE_CANCEL; // an earlier request is still waiting for the UI
        }
        let _ = app.emit("menu", "quit");
        TERMINATE_LATER
    }

    pub fn install(app: &AppHandle) {
        let _ = APP.set(app.clone());
        let Some(cls) = AnyClass::get(c"TaoAppDelegateParent") else {
            return;
        };
        let f: unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize = should_terminate;
        unsafe {
            let imp: Imp = std::mem::transmute(f);
            objc2::ffi::class_addMethod(
                cls as *const AnyClass as *mut AnyClass,
                sel!(applicationShouldTerminate:),
                imp,
                c"Q@:@".as_ptr(),
            );
        }
    }

    /// Answer a pending system quit; returns false when none was pending.
    pub fn reply(app: &AppHandle, quit: bool) -> bool {
        if !PENDING.swap(false, Ordering::SeqCst) {
            return false;
        }
        let _ = app.run_on_main_thread(move || unsafe {
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![ns_app, replyToApplicationShouldTerminate: Bool::new(quit)];
        });
        true
    }
}

/// Menu labels in the two supported UI languages.
fn labels(lang: &str) -> std::collections::HashMap<&'static str, &'static str> {
    let en = [
        ("about", "About Typerium"), ("services", "Services"), ("hide", "Hide Typerium"),
        ("hide_others", "Hide Others"), ("show_all", "Show All"), ("quit", "Quit Typerium"),
        ("make-default", "Make Default Markdown App"),
        ("file", "File"), ("new", "New"), ("open", "Open…"), ("open-folder", "Open Folder…"),
        ("save", "Save"), ("save-as", "Save As…"), ("close", "Close Window"),
        ("edit", "Edit"), ("undo", "Undo"), ("redo", "Redo"), ("cut", "Cut"), ("copy", "Copy"),
        ("paste", "Paste"), ("select_all", "Select All"),
        ("view", "View"), ("source", "Source Code Mode"), ("sidebar", "Sidebar"), ("outline", "Outline"),
        ("files", "Files"), ("focus", "Focus Mode"), ("typewriter", "Typewriter Mode"),
        ("theme", "Switch Theme (System/Light/Dark)"), ("language", "Language"),
        ("zoom-in", "Bigger Text"), ("zoom-out", "Smaller Text"), ("zoom-reset", "Actual Size"),
        ("fullscreen", "Enter Full Screen"), ("window", "Window"), ("minimize", "Minimize"), ("zoom", "Zoom"),
    ];
    let sv = [
        ("about", "Om Typerium"), ("services", "Tjänster"), ("hide", "Göm Typerium"),
        ("hide_others", "Göm övriga"), ("show_all", "Visa alla"), ("quit", "Avsluta Typerium"),
        ("make-default", "Gör till standardapp för Markdown"),
        ("file", "Arkiv"), ("new", "Nytt"), ("open", "Öppna…"), ("open-folder", "Öppna mapp…"),
        ("save", "Spara"), ("save-as", "Spara som…"), ("close", "Stäng fönster"),
        ("edit", "Redigera"), ("undo", "Ångra"), ("redo", "Gör om"), ("cut", "Klipp ut"), ("copy", "Kopiera"),
        ("paste", "Klistra in"), ("select_all", "Markera allt"),
        ("view", "Visa"), ("source", "Källkodsläge"), ("sidebar", "Sidopanel"), ("outline", "Disposition"),
        ("files", "Filer"), ("focus", "Fokusläge"), ("typewriter", "Skrivmaskinsläge"),
        ("theme", "Byt tema (system/ljust/mörkt)"), ("language", "Språk"),
        ("zoom-in", "Större text"), ("zoom-out", "Mindre text"), ("zoom-reset", "Normal textstorlek"),
        ("fullscreen", "Helskärm"), ("window", "Fönster"), ("minimize", "Minimera"), ("zoom", "Zooma"),
    ];
    (if lang == "sv" { &sv[..] } else { &en[..] }).iter().copied().collect()
}

fn build_menu(app: &tauri::AppHandle, lang: &str) -> tauri::Result<Menu<tauri::Wry>> {
    let l = labels(lang);
    let item = |id: &str, accel: Option<&str>| {
        let mut b = MenuItemBuilder::with_id(id, l[id]);
        if let Some(a) = accel {
            b = b.accelerator(a);
        }
        b.build(app)
    };

    let app_menu = SubmenuBuilder::new(app, "Typerium")
        .about_with_text(l["about"], None)
        .separator()
        .item(&item("make-default", None)?)
        .separator()
        .services_with_text(l["services"])
        .separator()
        .hide_with_text(l["hide"])
        .hide_others_with_text(l["hide_others"])
        .show_all_with_text(l["show_all"])
        .separator()
        // Custom quit so the UI can save or ask about unsaved work first.
        .item(&item("quit", Some("CmdOrCtrl+Q"))?)
        .build()?;

    let file_menu = SubmenuBuilder::new(app, l["file"])
        .item(&item("new", Some("CmdOrCtrl+N"))?)
        .item(&item("open", Some("CmdOrCtrl+O"))?)
        .item(&item("open-folder", Some("CmdOrCtrl+Shift+O"))?)
        .separator()
        .item(&item("save", Some("CmdOrCtrl+S"))?)
        .item(&item("save-as", Some("CmdOrCtrl+Shift+S"))?)
        .separator()
        .item(&item("close", Some("CmdOrCtrl+W"))?)
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, l["edit"])
        .undo_with_text(l["undo"])
        .redo_with_text(l["redo"])
        .separator()
        .cut_with_text(l["cut"])
        .copy_with_text(l["copy"])
        .paste_with_text(l["paste"])
        .select_all_with_text(l["select_all"])
        .build()?;

    let language_menu = SubmenuBuilder::new(app, l["language"])
        .item(&CheckMenuItemBuilder::with_id("lang-en", "English").checked(lang != "sv").build(app)?)
        .item(&CheckMenuItemBuilder::with_id("lang-sv", "Svenska").checked(lang == "sv").build(app)?)
        .build()?;

    let view_menu = SubmenuBuilder::new(app, l["view"])
        .item(&item("source", Some("CmdOrCtrl+/"))?)
        .separator()
        .item(&item("sidebar", Some("CmdOrCtrl+Shift+L"))?)
        .item(&item("outline", Some("CmdOrCtrl+Shift+1"))?)
        .item(&item("files", Some("CmdOrCtrl+Shift+3"))?)
        .separator()
        .item(&item("focus", Some("F8"))?)
        .item(&item("typewriter", Some("F9"))?)
        .item(&item("theme", None)?)
        .item(&language_menu)
        .separator()
        .item(&item("zoom-in", Some("CmdOrCtrl+="))?)
        .item(&item("zoom-out", Some("CmdOrCtrl+-"))?)
        .item(&item("zoom-reset", Some("CmdOrCtrl+0"))?)
        .separator()
        .fullscreen_with_text(l["fullscreen"])
        .build()?;

    let window_menu = SubmenuBuilder::new(app, l["window"])
        .minimize_with_text(l["minimize"])
        .maximize_with_text(l["zoom"])
        .build()?;

    MenuBuilder::new(app)
        .items(&[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu])
        .build()
}

// ---------- UI language (English by default, Swedish optional) ----------

fn language_file(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("language"))
}

fn read_language(app: &tauri::AppHandle) -> String {
    language_file(app)
        .and_then(|p| fs::read_to_string(p).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| s == "sv")
        .unwrap_or_else(|| "en".into())
}

#[tauri::command]
fn get_language(app: tauri::AppHandle) -> String {
    read_language(&app)
}

#[tauri::command]
fn set_language(app: tauri::AppHandle, lang: String) -> Result<(), String> {
    let lang = if lang == "sv" { "sv" } else { "en" };
    if let Some(p) = language_file(&app) {
        if let Some(dir) = p.parent() {
            let _ = fs::create_dir_all(dir);
        }
        fs::write(&p, lang).map_err(|e| e.to_string())?;
    }
    let menu = build_menu(&app, lang).map_err(|e| e.to_string())?;
    app.set_menu(menu).map_err(|e| e.to_string())?;
    Ok(())
}

// ---------- "Make Default Markdown App" ----------

#[tauri::command]
fn make_default_app(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let id = app.config().identifier.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(mac_default::set_markdown_handler(&id));
        })
        .map_err(|e| e.to_string())?;
        rx.recv().map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("Only supported on macOS".into())
    }
}

#[cfg(target_os = "macos")]
mod mac_default {
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use std::ffi::{c_void, CString};

    #[link(name = "CoreServices", kind = "framework")]
    unsafe extern "C" {
        fn LSSetDefaultRoleHandlerForContentType(
            content_type: *const c_void,
            role: u32,
            handler_bundle_id: *const c_void,
        ) -> i32;
    }
    const ROLES_ALL: u32 = 0xFFFF_FFFF;

    fn ns_string(s: &str) -> *mut AnyObject {
        let c = CString::new(s).unwrap_or_default();
        unsafe { msg_send![class!(NSString), stringWithUTF8String: c.as_ptr()] }
    }

    /// Register Typerium as the handler for Markdown (.md, .markdown).
    pub fn set_markdown_handler(bundle_id: &str) -> Result<(), String> {
        let handler = ns_string(bundle_id);
        for uti in ["net.daringfireball.markdown"] {
            let status = unsafe {
                LSSetDefaultRoleHandlerForContentType(ns_string(uti) as *const c_void, ROLES_ALL, handler as *const c_void)
            };
            if status != 0 {
                return Err(format!("Launch Services error {status}"));
            }
        }
        Ok(())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(Pending::default())
        .manage(AllowExit::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            list_tree,
            is_dir,
            read_text,
            write_text,
            write_bytes,
            take_pending,
            file_mtime,
            copy_file,
            allow_exit,
            quit_app,
            cancel_quit,
            get_language,
            set_language,
            make_default_app
        ])
        .menu(|app| build_menu(app, &read_language(app)))
        .on_menu_event(|app, event| {
            let _ = app.emit("menu", event.id().0.clone());
        })
        .setup(|app| {
            #[cfg(target_os = "macos")]
            mac_quit::install(app.handle());
            let args: Vec<String> = std::env::args()
                .skip(1)
                .filter(|a| !a.starts_with('-'))
                .filter_map(|a| fs::canonicalize(a).ok())
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            app.state::<Pending>().0.lock().unwrap().extend(args);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Typerium");

    app.run(|_handle, _event| {
        // Quit from the Dock or the system (not our own quit_app, which passes a code):
        // let the UI save first. With no window left there is nothing to save.
        if let tauri::RunEvent::ExitRequested { api, code: None, .. } = &_event {
            let allowed = _handle.state::<AllowExit>().0.load(Ordering::SeqCst);
            if !allowed && !_handle.webview_windows().is_empty() {
                api.prevent_exit();
                let _ = _handle.emit("menu", "quit");
            }
            return;
        }
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = _event {
            let paths: Vec<String> = urls
                .iter()
                .filter_map(|u| u.to_file_path().ok())
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            _handle
                .state::<Pending>()
                .0
                .lock()
                .unwrap()
                .extend(paths.clone());
            let _ = _handle.emit("open-files", paths);
        }
    });
}
