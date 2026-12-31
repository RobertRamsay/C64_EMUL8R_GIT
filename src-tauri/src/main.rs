// Tauri shell: window, file access, settings and ROM discovery. A port of
// src/main/main.ts (the Electron shell) with the same behaviour; the renderer
// reaches these commands through src/renderer/tauriHost.ts.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod window_fit;

use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

// ---------------------------------------------------------------- command line
/// Launch options. VICE's spellings are accepted so tools that drive x64sc
/// (e.g. C64 Dev Machine) can pass the same arguments.
#[derive(Serialize, Clone, Default, Debug)]
#[serde(rename_all = "camelCase")]
struct LaunchArgs {
    #[serde(skip_serializing_if = "Option::is_none")]
    file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reu: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reu_image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sid2: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ultimate_audio: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    warp: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attach_only: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rom_dirs: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    binmon: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    debug_start: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    entry: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    binmon_address: Option<String>,
}

fn num(s: Option<&String>) -> Option<i64> {
    let s = s?.as_str();
    let l = s.to_lowercase();
    if let Some(h) = l.strip_prefix("0x").or_else(|| l.strip_prefix('$')) {
        let h: String = h.chars().take_while(|c| c.is_ascii_hexdigit()).collect();
        i64::from_str_radix(&h, 16).ok()
    } else {
        let d: String = s.trim_start().chars().enumerate()
            .take_while(|(i, c)| c.is_ascii_digit() || (*i == 0 && (*c == '-' || *c == '+')))
            .map(|(_, c)| c).collect();
        d.parse().ok()
    }
}

fn parse_args(argv: &[String]) -> LaunchArgs {
    let media = RegexBuilder::new(r"\.(prg|p00|d64|g64|t64|tap|crt|sid|bin|c64s|zip|7z)$").case_insensitive(true).build().unwrap();
    let digits = Regex::new(r"^\d+$").unwrap();
    let mut a = LaunchArgs::default();
    let mut i = 0;
    while i < argv.len() {
        let t = &argv[i];
        if !t.starts_with('-') {
            if media.is_match(t) && Path::new(t).exists() { a.file = Some(t.clone()); }
            i += 1;
            continue;
        }
        let k = t.strip_prefix("--").or_else(|| t.strip_prefix('-')).unwrap_or(t).to_lowercase();
        let next = argv.get(i + 1);
        match k.as_str() {
            "autostart" => if let Some(n) = next { a.file = Some(n.clone()); i += 1; },
            "attach" => if let Some(n) = next { a.file = Some(n.clone()); a.attach_only = Some(true); i += 1; },
            "reu" => {
                if a.reu.is_none() { a.reu = Some(512); }
                if let Some(n) = next { if digits.is_match(n) { a.reu = num(Some(n)); i += 1; } }
            }
            "reusize" => { a.reu = num(next); i += 1; }
            "reuimage" | "reu-image" => { a.reu_image = next.cloned(); i += 1; if a.reu.is_none() { a.reu = Some(16384); } }
            "sid2" | "sid2address" => { a.sid2 = num(next); i += 1; }
            // the Ultimate's sample player at $DF20-$DFFF (C64 and Cartridge Settings > Map Ultimate Audio)
            "ultimateaudio" | "uaudio" => a.ultimate_audio = Some(true),
            "warp" => a.warp = Some(true),
            // debug start: load the PRG and jump to its code without typing SYS/RUN (which writes to the screen at $0400)
            "debugstart" => a.debug_start = Some(true),
            "entry" | "startaddress" => {
                if let Some(v) = num(next).filter(|v| (0..=0xffff).contains(v)) { a.entry = Some(v); a.debug_start = Some(true); }
                i += 1;
            }
            // VICE binary monitor: -binarymonitor [-binarymonitoraddress ip4://127.0.0.1:6502]
            "binarymonitor" => a.binmon = Some(true),
            "binarymonitoraddress" => { a.binmon_address = next.cloned(); a.binmon = Some(true); i += 1; }
            // VICE's ROM search path (';' on Windows, ':' elsewhere). The Dev Machine
            // passes its bundled vice folder here on macOS.
            "directory" | "romdir" => {
                let sep = if cfg!(windows) { ';' } else { ':' };
                a.rom_dirs = Some(next.map(|n| n.split(sep).filter(|s| !s.is_empty()).map(String::from).collect()).unwrap_or_default());
                i += 1;
            }
            _ => {} // unknown VICE options (e.g. -sidextra 1) are ignored
        }
        i += 1;
    }
    a
}

#[derive(Default)]
struct Shell {
    /// macOS hands files opened from Finder or `open -a C64EMUL8R x.prg` over as
    /// open-file events instead of argv; one that arrives before the page asks for
    /// its arguments waits here.
    opened_file: Mutex<Option<String>>,
    page_ready: Mutex<bool>,
    /// the window may close: the page has saved, or was asked to
    closing: Mutex<bool>,
    /// where the window is when it isn't maximized, minimized or fullscreen
    normal: Mutex<Option<window_fit::Rect>>,
}

fn cli_args(app: &AppHandle) -> LaunchArgs {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let mut a = parse_args(&argv);
    if a.file.is_none() { a.file = app.state::<Shell>().opened_file.lock().unwrap().clone(); }
    a
}

// ---------------------------------------------------------------- paths
/// Electron's userData folder, so settings and install-path.txt stay where they were:
/// %APPDATA%\c64emul8r, ~/Library/Application Support/c64emul8r, ~/.config/c64emul8r.
fn user_data(app: &AppHandle) -> PathBuf {
    app.path().config_dir().unwrap_or_else(|_| PathBuf::from(".")).join("c64emul8r")
}

fn home(app: &AppHandle) -> PathBuf {
    app.path().home_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// Node's path.join output style: native separators throughout.
fn show(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    if cfg!(windows) { s.replace('/', "\\") } else { s }
}

fn is_packaged() -> bool { !cfg!(debug_assertions) }

// ---------------------------------------------------------------- ROMs
fn rom_patterns() -> Vec<(&'static str, Regex, &'static [u64])> {
    let re = |s: &str| RegexBuilder::new(s).case_insensitive(true).build().unwrap();
    vec![
        ("basic", re(r"^(basic|basic[-_. ].*|.*901226-01.*)(\.bin|\.rom)?$"), &[8192]),
        ("kernal", re(r"^(kernal|kernal[-_. ].*|.*901227-0[1-3].*)(\.bin|\.rom)?$"), &[8192]),
        ("chargen", re(r"^(chargen|char|characters|chargen[-_. ].*|.*901225-01.*)(\.bin|\.rom)?$"), &[4096]),
        ("dos1541", re(r"^(dos1541|d1541ii|1541|dos1541[-_. ].*|.*325302-01.*|.*901229-0[3-6].*)(\.bin|\.rom)?$"), &[16384, 32768]),
    ]
}

/// VICE 3.6+ keeps every KERNAL and character set side by side by part number
/// (kernal-251104-04.bin is the SX-64's), so try the standard C64 ones first.
fn rom_rank(name: &str) -> u8 {
    let n = name.to_lowercase();
    if ["901227-03", "901226-01", "901225-01", "325302-01+901229-05"].iter().any(|p| n.contains(p)) { 0 } else { 1 }
}

fn read_names(d: &Path) -> Vec<String> {
    match fs::read_dir(d) {
        Ok(rd) => rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).collect(),
        Err(_) => vec![],
    }
}

/// Where a macOS app bundle keeps ROMs: VICE under share/vice, C64 Dev Machine
/// under vice (its Included Files), older VICE builds under ROM.
fn bundle_rom_dirs(bundle: &Path) -> Vec<PathBuf> {
    ["share/vice", "vice", "ROM", ""].iter().map(|d| bundle.join("Contents").join("Resources").join(d)).collect()
}

fn vice_dirs(app: &AppHandle) -> Vec<PathBuf> {
    let mut out = vec![];
    let home = home(app);
    let mac = cfg!(target_os = "macos");
    // Bundled with C64 Dev Machine (Windows): <dm>/c64emul8r/C64EMUL8R.exe next to <dm>/vice/win
    if is_packaged() && cfg!(windows) {
        if let Some(dm) = std::env::current_exe().ok().and_then(|e| e.parent()?.parent().map(Path::to_path_buf)) {
            out.push(dm.join("vice").join("win"));
            out.push(dm.join("vice"));
        }
    }
    let roots: Vec<PathBuf> = if mac {
        vec!["/Applications".into(), home.join("Applications"), home.join("Desktop"), home.join("Downloads")]
    } else if cfg!(windows) {
        vec!["C:/Program Files".into(), "C:/Program Files (x86)".into(), home.join("Desktop"), home.join("Downloads"), "C:/".into()]
    } else {
        vec!["/usr/share".into(), "/usr/local/share".into(), "/usr/lib".into(), "/usr/local/lib".into(), home.join("Desktop"), home.join("Downloads")]
    };
    let name = RegexBuilder::new("vice|c64|commodore").case_insensitive(true).build().unwrap();
    let vice = RegexBuilder::new("vice").case_insensitive(true).build().unwrap();
    let app_re = RegexBuilder::new(r"\.app$").case_insensitive(true).build().unwrap();
    let add = |out: &mut Vec<PathBuf>, d: PathBuf| {
        if mac && app_re.is_match(&d.to_string_lossy()) { out.extend(bundle_rom_dirs(&d)); } else { let v = d.join("vice"); out.push(d); out.push(v); }
    };
    for root in roots {
        if fs::read_dir(&root).is_err() { continue; }
        for e in read_names(&root) {
            if !name.is_match(&e) { continue; }
            let d = root.join(&e);
            add(&mut out, d.clone());
            // VICE's macOS download is a folder of apps (x64sc.app, vsid.app, ...)
            for sub in read_names(&d) {
                if vice.is_match(&sub) || (mac && app_re.is_match(&sub)) { add(&mut out, d.join(sub)); }
            }
        }
    }
    out
}

fn find_roms_in(dir: &Path, pats: &[(&'static str, Regex, &'static [u64])]) -> BTreeMap<String, String> {
    let mut found = BTreeMap::new();
    let mut search = vec![dir.to_path_buf(), dir.join("C64"), dir.join("DRIVES"), dir.join("roms"), dir.join("ROM")];
    // VICE's own C64 or DRIVES folder was chosen: the other ROMs are in the one beside it
    let own = dir.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    if let (true, Some(up)) = (own == "c64" || own == "drives", dir.parent()) { search.push(up.join("C64")); search.push(up.join("DRIVES")); }
    for d in search {
        let mut names = read_names(&d);
        names.sort_by_key(|n| rom_rank(n));
        for name in names {
            for (kind, re, sizes) in pats {
                if found.contains_key(*kind) || !re.is_match(&name) { continue; }
                let p = d.join(&name);
                if let Ok(m) = fs::metadata(&p) { if sizes.contains(&m.len()) { found.insert(kind.to_string(), show(&p)); } }
            }
        }
    }
    found
}

/// ROM paths only; the renderer reads the data with read_file.
#[tauri::command]
fn roms_find(app: AppHandle, preferred: Option<String>) -> BTreeMap<String, String> {
    let mut dirs: Vec<PathBuf> = vec![];
    if let Some(p) = preferred.filter(|p| !p.is_empty()) { dirs.push(p.into()); }
    for d in cli_args(&app).rom_dirs.unwrap_or_default() { if !d.is_empty() { dirs.push(d.into()); } }
    dirs.push(user_data(&app).join("roms"));
    dirs.extend(vice_dirs(&app));
    let pats = rom_patterns();
    let mut result = BTreeMap::new();
    for d in dirs {
        if !d.exists() { continue; }
        for (k, v) in find_roms_in(&d, &pats) { result.entry(k).or_insert(v); }
        if ["basic", "kernal", "chargen", "dos1541"].iter().all(|k| result.contains_key(*k)) { break; }
    }
    result
}

#[derive(Serialize)]
struct Palette { name: String, text: String }

#[tauri::command]
fn roms_palettes(rom_path: Option<String>) -> Vec<Palette> {
    let mut out = vec![];
    let Some(rp) = rom_path.filter(|p| !p.is_empty()) else { return out };
    let Some(d) = Path::new(&rp).parent() else { return out };
    for f in read_names(d) {
        if !f.to_lowercase().ends_with(".vpl") { continue; }
        if let Ok(text) = fs::read_to_string(d.join(&f)) {
            out.push(Palette { name: f.strip_suffix(".vpl").unwrap_or(&f).to_string(), text });
        }
    }
    out
}

// ---------------------------------------------------------------- files
#[derive(Deserialize)]
struct Filter { name: String, extensions: Vec<String> }

fn media_filters() -> Vec<Filter> {
    vec![
        Filter { name: "C64 media".into(), extensions: ["prg", "p00", "d64", "g64", "tap", "t64", "crt", "sid", "bin", "c64s", "reu", "zip", "7z"].iter().map(|s| s.to_string()).collect() },
        Filter { name: "All files".into(), extensions: vec!["*".into()] },
    ]
}

fn dialog_for(app: &AppHandle, filters: Vec<Filter>, default_path: Option<String>) -> tauri_plugin_dialog::FileDialogBuilder<tauri::Wry> {
    let mut d = app.dialog().file();
    if let Some(w) = app.get_webview_window("main") { d = d.set_parent(&w); }
    for f in &filters {
        let ext: Vec<&str> = f.extensions.iter().map(String::as_str).collect();
        d = d.add_filter(&f.name, &ext);
    }
    if let Some(p) = default_path.filter(|p| !p.is_empty()) {
        let p = PathBuf::from(p);
        if p.is_dir() { d = d.set_directory(&p); } else {
            if let Some(parent) = p.parent().filter(|q| !q.as_os_str().is_empty()) { d = d.set_directory(parent); }
            if let Some(n) = p.file_name() { d = d.set_file_name(n.to_string_lossy()); }
        }
    }
    d
}

#[derive(Serialize)]
struct Picked { path: String, name: String }

#[tauri::command]
async fn open_file(app: AppHandle, filters: Option<Vec<Filter>>, default_path: Option<String>) -> Option<Picked> {
    let p = dialog_for(&app, filters.unwrap_or_else(media_filters), default_path).blocking_pick_file()?.into_path().ok()?;
    Some(Picked { name: p.file_name()?.to_string_lossy().to_string(), path: show(&p) })
}

#[tauri::command]
async fn save_file(app: AppHandle, default_name: String, filters: Option<Vec<Filter>>) -> Option<String> {
    let p = dialog_for(&app, filters.unwrap_or_default(), Some(default_name)).blocking_save_file()?.into_path().ok()?;
    Some(show(&p))
}

#[tauri::command]
async fn choose_dir(app: AppHandle, default_path: Option<String>) -> Option<String> {
    let mut d = app.dialog().file();
    if let Some(w) = app.get_webview_window("main") { d = d.set_parent(&w); }
    if let Some(p) = default_path.filter(|p| !p.is_empty()) { d = d.set_directory(p); }
    Some(show(&d.blocking_pick_folder()?.into_path().ok()?))
}

#[tauri::command]
async fn read_file(path: String) -> Result<Response, String> {
    fs::read(&path).map(Response::new).map_err(|e| e.to_string())
}

#[tauri::command]
async fn read_text(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// Raw body = the file data, header x-path = the URI-encoded destination.
#[tauri::command]
async fn write_file(request: Request<'_>) -> Result<(), String> {
    let path = request.headers().get("x-path").and_then(|v| v.to_str().ok()).ok_or("missing x-path")?;
    let path = percent_decode(path);
    let InvokeBody::Raw(data) = request.body() else { return Err("expected raw data".into()) };
    if let Some(dir) = Path::new(&path).parent() { let _ = fs::create_dir_all(dir); }
    fs::write(&path, data).map_err(|e| e.to_string())
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) { out.push(v); i += 3; continue; }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DirEntry { name: String, is_dir: bool, size: u64 }

#[tauri::command]
async fn list_dir(path: String) -> Result<Vec<DirEntry>, String> {
    let mut out = vec![];
    for e in fs::read_dir(&path).map_err(|e| e.to_string())?.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') { continue; }
        let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let size = if is_dir { 0 } else { e.metadata().map(|m| m.len()).unwrap_or(0) };
        out.push(DirEntry { name, is_dir, size });
    }
    Ok(out)
}

// ---------------------------------------------------------------- project folders
#[tauri::command]
async fn make_dir(path: String) -> Result<(), String> { fs::create_dir_all(&path).map_err(|e| e.to_string()) }

/// Rename or move, never over another file (a change of capitals only is fine: it's the same file).
#[tauri::command]
async fn rename_path(from: String, to: String) -> Result<(), String> {
    let (a, b) = (Path::new(&from), Path::new(&to));
    if b.exists() {
        let same = from.to_lowercase() == to.to_lowercase()
            && matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(x), Ok(y)) if x == y);
        if !same { return Err(format!("{} is there already", b.file_name().unwrap_or_default().to_string_lossy())); }
    }
    if let Some(dir) = b.parent() { fs::create_dir_all(dir).map_err(|e| e.to_string())?; }
    fs::rename(a, b).map_err(|e| e.to_string())
}

/// To the Recycle Bin / Trash, never gone for good.
#[tauri::command]
async fn trash_path(path: String) -> Result<(), String> {
    // on a thread of its own: Windows' shell wants one it can set up its way
    std::thread::spawn(move || {
        let p: PathBuf = Path::new(&path).components().collect();
        #[allow(unused_mut)]
        let mut bin = trash::TrashContext::default();
        // through the system, not a script that drives Finder (which asks for permission first)
        #[cfg(target_os = "macos")]
        {
            use trash::macos::{DeleteMethod, TrashContextExtMacos};
            bin.set_delete_method(DeleteMethod::NsFileManager);
        }
        bin.delete(&p).map_err(|e| e.to_string())
    }).join().unwrap_or_else(|_| Err("the Recycle Bin didn't take it".into()))
}

/// An AppImage sets LD_LIBRARY_PATH, GTK_PATH, PYTHONHOME and more to its own files, and the programs it starts
/// get them too: the system's file manager or Java would load the wrong libraries. Take those out.
#[cfg(target_os = "linux")]
fn system_env(cmd: &mut std::process::Command) {
    let Some(own) = std::env::var("APPDIR").ok().filter(|d| d.len() > 1) else { return };
    for (name, value) in std::env::vars() {
        if name == "APPDIR" || !value.contains(&own) { continue; }
        // what's left of a list (PATH) stays
        match value.split(':').filter(|p| !p.is_empty() && !p.starts_with(&own)).collect::<Vec<_>>().join(":") {
            rest if rest.is_empty() => { cmd.env_remove(&name); }
            rest => { cmd.env(&name, rest); }
        }
    }
    cmd.env_remove("APPDIR");
}
#[cfg(not(target_os = "linux"))]
fn system_env(_cmd: &mut std::process::Command) {}

/// Start a program and don't wait for it.
fn launch(cmd: &mut std::process::Command) -> Result<(), String> {
    use std::process::Stdio;
    system_env(cmd);
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|e| e.to_string())?;
    std::thread::spawn(move || { let _ = child.wait(); });
    Ok(())
}

#[tauri::command]
async fn reveal(path: String) -> Result<(), String> {
    let p: PathBuf = Path::new(&path).components().collect();
    if !p.exists() { return Err("it isn't there any more".into()); }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Explorer reads its own command line: the quotes go round the path only
        launch(std::process::Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", p.display())))
    }
    #[cfg(target_os = "macos")]
    { launch(std::process::Command::new("open").arg("-R").arg(&p)) }
    #[cfg(not(any(windows, target_os = "macos")))]
    { launch(std::process::Command::new("xdg-open").arg(if p.is_dir() { p.as_path() } else { p.parent().unwrap_or(&p) })) }
}

#[tauri::command]
async fn open_url(url: String) -> Result<(), String> {
    let l = url.to_lowercase();
    if !(l.starts_with("http://") || l.starts_with("https://")) || url.chars().any(|c| c.is_control() || c == '"' || c == ' ') {
        return Err("not a web address".into());
    }
    #[cfg(windows)]
    { launch(std::process::Command::new("rundll32.exe").arg("url.dll,FileProtocolHandler").arg(&url)) }
    #[cfg(target_os = "macos")]
    { launch(std::process::Command::new("open").arg(&url)) }
    #[cfg(not(any(windows, target_os = "macos")))]
    { launch(std::process::Command::new("xdg-open").arg(&url)) }
}

#[derive(Serialize)]
struct ToolResult { code: i32, output: Vec<u8>, ms: u64 }

/// Run a program (an assembler) without a window and give back what it printed.
/// The words go to it as they are: no shell. `timeout` is in milliseconds.
#[tauri::command]
async fn run_tool(program: String, args: Vec<String>, cwd: String, timeout: u64) -> Result<ToolResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};
        let t = Instant::now();
        let mut cmd = Command::new(&program);
        system_env(&mut cmd);
        cmd.args(&args).current_dir(&cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        { use std::os::windows::process::CommandExt; cmd.creation_flags(0x0800_0000); } // CREATE_NO_WINDOW
        let mut child = cmd.spawn().map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => format!("{program} wasn't found"),
            _ => e.to_string(),
        })?;
        // both pipes are read all the time, or a program that prints a lot would wait for ever
        fn drain(mut r: impl Read + Send + 'static) -> std::thread::JoinHandle<Vec<u8>> {
            std::thread::spawn(move || {
                let (mut all, mut buf) = (Vec::new(), [0u8; 8192]);
                while let Ok(n) = r.read(&mut buf) {
                    if n == 0 { break; }
                    if all.len() < 1 << 20 { all.extend_from_slice(&buf[..n]); }
                }
                all
            })
        }
        let (out, err) = (drain(child.stdout.take().unwrap()), drain(child.stderr.take().unwrap()));
        let status = loop {
            if let Some(s) = child.try_wait().map_err(|e| e.to_string())? { break s; }
            if t.elapsed() > Duration::from_millis(timeout) {
                let _ = child.kill();
                let _ = child.wait();
                return Err("it took too long and was stopped".to_string());
            }
            std::thread::sleep(Duration::from_millis(10));
        };
        let mut output = out.join().unwrap_or_default();
        output.extend(err.join().unwrap_or_default());
        Ok(ToolResult { code: status.code().unwrap_or(-1), output, ms: t.elapsed().as_millis() as u64 })
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn join_path(parts: Vec<String>) -> String {
    let mut p = PathBuf::new();
    for s in parts { p.push(s); }
    show(&p)
}

#[tauri::command]
fn dirname(p: String) -> String {
    match Path::new(&p).parent() {
        Some(d) if !d.as_os_str().is_empty() => show(d),
        _ => ".".into(),
    }
}

#[tauri::command]
fn home_dir(app: AppHandle) -> String { show(&home(&app)) }
#[tauri::command]
fn user_data_dir(app: AppHandle) -> String { let d = user_data(&app); let _ = std::fs::create_dir_all(&d); show(&d) }

/// Where this copy is, as the user sees it: the .app on a Mac, the .AppImage on Linux.
#[tauri::command]
fn exe_path() -> Result<String, String> {
    if cfg!(target_os = "linux") { if let Ok(p) = std::env::var("APPIMAGE") { if !p.is_empty() { return Ok(p); } } }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let bundle = exe.ancestors().find(|p| p.extension().is_some_and(|x| x == "app"));
    Ok(show(if cfg!(target_os = "macos") { bundle.unwrap_or(&exe) } else { &exe }))
}

#[tauri::command]
fn app_args(app: AppHandle) -> LaunchArgs {
    *app.state::<Shell>().page_ready.lock().unwrap() = true;
    cli_args(&app)
}

// ---------------------------------------------------------------- settings
#[tauri::command]
fn settings_load(app: AppHandle) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(user_data(&app).join("settings.json")).ok()?).ok()
}

#[tauri::command]
fn settings_save(app: AppHandle, s: Value) -> Result<(), String> {
    let dir = user_data(&app);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(&s).map_err(|e| e.to_string())?;
    // through a second file: a crash halfway must not lose every setting
    let (file, new) = (dir.join("settings.json"), dir.join("settings.json.new"));
    fs::write(&new, &text).map_err(|e| e.to_string())?;
    fs::rename(&new, &file).or_else(|_| fs::write(&file, &text)).map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_fullscreen(window: WebviewWindow) {
    let on = window.is_fullscreen().unwrap_or(false);
    let _ = window.set_fullscreen(!on);
}

/// fullscreen on/off; returns whether it was fullscreen before
#[tauri::command]
fn set_fullscreen(window: WebviewWindow, on: bool) -> bool {
    let was = window.is_fullscreen().unwrap_or(false);
    if was != on { let _ = window.set_fullscreen(on); }
    was
}

#[tauri::command]
fn set_title(window: WebviewWindow, t: String) { let _ = window.set_title(&t); }

/// Close the window the way its title-bar button does (close-requested runs, then the app exits):
/// the toolbar's close button, for systems with no title bar (bare X displays, kiosks).
#[tauri::command]
fn close_window(window: WebviewWindow) {
    *window.state::<Shell>().closing.lock().unwrap() = true;
    let _ = window.close();
}

#[tauri::command]
fn toggle_devtools(window: WebviewWindow) {
    if window.is_devtools_open() { window.close_devtools(); } else { window.open_devtools(); }
}

// ---------------------------------------------------------------- capture hook
/// Developer aid: C64EMUL8R_CAPTURE="out.png|delayMs|js;;js" runs the JS steps,
/// saves the C64 screen canvas as a PNG and quits (see tauriHost.ts).
#[derive(Serialize)]
struct Capture { out: String, delay: u64, js: String }

#[tauri::command]
fn capture_config() -> Option<Capture> {
    let cap = std::env::var("C64EMUL8R_CAPTURE").ok().filter(|s| !s.is_empty())?;
    let mut it = cap.splitn(3, '|');
    let out = it.next().unwrap_or_default().to_string();
    let delay = it.next().and_then(|d| d.parse().ok()).unwrap_or(3000);
    Some(Capture { out, delay, js: it.next().unwrap_or_default().to_string() })
}

#[tauri::command]
fn capture_log(msg: String) { println!("{msg}"); }

/// Runs a capture step as a native script, outside the page's CSP.
#[tauri::command]
fn capture_eval(window: WebviewWindow, code: String) -> Result<(), String> {
    window.eval(&code).map_err(|e| e.to_string())
}

#[tauri::command]
fn capture_quit(app: AppHandle) { app.exit(0); }

// ---------------------------------------------------------------- window size and place
// Kept between runs. Not in settings.json (the page owns that one), nor in the Electron
// build's window.json (that one is in scaled pixels).
fn window_file(app: &AppHandle) -> PathBuf { user_data(app).join("window-tauri.json") }

/// Sizes the still hidden window to its display, or puts it where it was left, and shows it.
fn place_window(w: &WebviewWindow, capture: bool) {
    use tauri::{PhysicalPosition, PhysicalSize};
    use window_fit::{fit, min_size, Area, Rect};
    let main = w.primary_monitor().ok().flatten();
    let mut mons = w.available_monitors().unwrap_or_default();
    if let Some(m) = &main { mons.sort_by_key(|o| o.position() != m.position()); }
    let mut areas: Vec<Area> = mons.iter().map(|m| {
        let a = m.work_area();
        Area { rect: Rect { x: a.position.x, y: a.position.y, w: a.size.width as i32, h: a.size.height as i32 }, scale: m.scale_factor() }
    }).collect();
    // Developer aid: C64EMUL8R_WORKAREA="1280,680" opens the window as if the display had only that much room (scaled pixels)
    let room: Vec<i32> = std::env::var("C64EMUL8R_WORKAREA").unwrap_or_default().split(',').filter_map(|v| v.trim().parse().ok()).collect();
    if let ([aw, ah], Some(a)) = (room.as_slice(), areas.first().copied()) {
        areas = vec![Area { rect: Rect { x: 0, y: 0, w: (*aw as f64 * a.scale) as i32, h: (*ah as f64 * a.scale) as i32 }, scale: a.scale }];
    }
    let state: Option<Value> = if capture { None } else {
        fs::read_to_string(window_file(w.app_handle())).ok().and_then(|t| serde_json::from_str(&t).ok())
    };
    let saved = state.as_ref().and_then(|s| {
        let n = |k: &str| s.get(k)?.as_i64().and_then(|v| i32::try_from(v).ok()).filter(|v| v.abs() < 100_000);
        Some(Rect { x: n("x")?, y: n("y")?, w: n("width")?, h: n("height")? })
    });
    if let Some((r, area)) = fit(&areas, saved) {
        // onto its display first: that settles the scale, and with it the title bar's size
        let _ = w.set_position(PhysicalPosition::new(r.x, r.y));
        let (mut fw, mut fh) = (0, 0);
        if let (Ok(o), Ok(i)) = (w.outer_size(), w.inner_size()) {
            fw = o.width.saturating_sub(i.width) as i32;
            fh = o.height.saturating_sub(i.height) as i32;
        }
        // Linux only knows the title bar once the window shows
        if cfg!(target_os = "linux") && fh == 0 { fh = (40.0 * area.scale) as i32; }
        let min = min_size(&area);
        let _ = w.set_min_size(Some(PhysicalSize::new((min.0 - fw).max(1) as u32, (min.1 - fh).max(1) as u32)));
        let _ = w.set_size(PhysicalSize::new((r.w - fw).max(1) as u32, (r.h - fh).max(1) as u32));
        let _ = w.set_position(PhysicalPosition::new(r.x, r.y));
        *w.state::<Shell>().normal.lock().unwrap() = Some(r);
    }
    if state.as_ref().and_then(|s| s.get("maximized")?.as_bool()).unwrap_or(false) { let _ = w.maximize(); }
    let _ = w.show();
    let _ = w.set_focus();
}

fn is_zoomed(w: &tauri::Window) -> bool {
    // tao's own flag is set only after the move and resize events of maximizing
    #[cfg(windows)]
    if let Ok(h) = w.hwnd() {
        return unsafe { windows_sys::Win32::UI::WindowsAndMessaging::IsZoomed(h.0 as windows_sys::Win32::Foundation::HWND) != 0 };
    }
    w.is_maximized().unwrap_or(false)
}

fn note_window(w: &tauri::Window) {
    if !w.is_visible().unwrap_or(false) || is_zoomed(w) || w.is_minimized().unwrap_or(false) || w.is_fullscreen().unwrap_or(false) { return; }
    if let (Ok(p), Ok(s)) = (w.outer_position(), w.outer_size()) {
        *w.state::<Shell>().normal.lock().unwrap() = Some(window_fit::Rect { x: p.x, y: p.y, w: s.width as i32, h: s.height as i32 });
    }
}

fn save_window(w: &tauri::Window) {
    if std::env::var("C64EMUL8R_CAPTURE").map(|s| !s.is_empty()).unwrap_or(false) { return; }
    let Some(r) = *w.state::<Shell>().normal.lock().unwrap() else { return };
    let file = window_file(w.app_handle());
    if let Some(d) = file.parent() { let _ = fs::create_dir_all(d); }
    let _ = fs::write(file, serde_json::json!({ "x": r.x, "y": r.y, "width": r.w, "height": r.h, "maximized": is_zoomed(w) }).to_string());
}

// ---------------------------------------------------------------- startup
/// Tauri only sets the window's small icon (title bar). The taskbar and Alt+Tab
/// use the big one and otherwise show a generic icon, so set it from the icon
/// tauri-build embedded in the exe, sized for the window's DPI.
#[cfg(windows)]
fn set_taskbar_icon(window: &WebviewWindow) {
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::HiDpi::GetDpiForWindow;
    use windows_sys::Win32::UI::WindowsAndMessaging::{LoadImageW, SendMessageW, ICON_BIG, IMAGE_ICON, WM_SETICON};
    let Ok(hwnd) = window.hwnd() else { return };
    let hwnd = hwnd.0 as windows_sys::Win32::Foundation::HWND;
    unsafe {
        let dpi = GetDpiForWindow(hwnd).max(96);
        let size = (32 * dpi / 96) as i32;
        let id = tauri_utils_icon_id() as usize as *const u16;
        let icon = LoadImageW(GetModuleHandleW(std::ptr::null()), id, IMAGE_ICON, size, size, 0);
        if !icon.is_null() { SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, icon as isize); }
    }
}

/// WebView2's browser shortcuts take keys before the page sees them: F12 opens
/// DevTools instead of the debugger, and Ctrl+P/F/R print, find and reload.
/// Turn them off; Ctrl+Shift+F12 still opens DevTools through toggle_devtools.
#[cfg(windows)]
fn disable_browser_keys(window: &WebviewWindow) {
    let _ = window.with_webview(|wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
        use windows_core::Interface;
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let Ok(settings) = core.Settings() else { return };
        if let Ok(s3) = settings.cast::<ICoreWebView2Settings3>() { let _ = s3.SetAreBrowserAcceleratorKeysEnabled(false); }
    });
}

/// The resource ID tauri-build gives the app icon (tauri_utils WINDOWS_APP_ICON_RESOURCE_ID).
#[cfg(windows)]
const fn tauri_utils_icon_id() -> u16 { 32512 }

// ---------------------------------------------------------------- binary monitor
/// TCP side of the VICE binary monitor: bytes are relayed to the page, which
/// speaks the protocol (src/core/binmon.ts).
#[derive(Default)]
struct Binmon {
    conns: Mutex<HashMap<u32, TcpStream>>,
    next: Mutex<u32>,
    listening: Mutex<bool>,
}

#[derive(Serialize, Clone)]
struct BinmonEvent {
    conn: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    open: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    closed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<Vec<u8>>,
}

/// Listen on "ip4://host:port"; returns an error message, or None when listening.
#[tauri::command]
fn binmon_listen(app: AppHandle, address: String) -> Option<String> {
    let state = app.state::<Binmon>();
    if *state.listening.lock().unwrap() { return None; }
    let a = address.trim().trim_start_matches("ip4://");
    let (host, port) = match a.rsplit_once(':') {
        Some((h, p)) => (if h.is_empty() { "127.0.0.1" } else { h }, p.parse().unwrap_or(6502u16)),
        None => (if a.is_empty() { "127.0.0.1" } else { a }, 6502u16),
    };
    let listener = match TcpListener::bind((host, port)) { Ok(l) => l, Err(e) => return Some(e.to_string()) };
    *state.listening.lock().unwrap() = true;
    let app = app.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { continue };
            let Ok(mut reader) = stream.try_clone() else { continue };
            let _ = stream.set_nodelay(true);
            let st = app.state::<Binmon>();
            let id = { let mut n = st.next.lock().unwrap(); *n += 1; *n };
            st.conns.lock().unwrap().insert(id, stream);
            let _ = app.emit("binmon", BinmonEvent { conn: id, open: Some(true), closed: None, data: None });
            let app = app.clone();
            std::thread::spawn(move || {
                let mut buf = vec![0u8; 65536];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => { let _ = app.emit("binmon", BinmonEvent { conn: id, open: None, closed: None, data: Some(buf[..n].to_vec()) }); }
                    }
                }
                app.state::<Binmon>().conns.lock().unwrap().remove(&id);
                let _ = app.emit("binmon", BinmonEvent { conn: id, open: None, closed: Some(true), data: None });
            });
        }
    });
    None
}

#[tauri::command]
fn binmon_send(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let conn: u32 = request.headers().get("x-conn").and_then(|v| v.to_str().ok()).and_then(|s| s.parse().ok()).ok_or("missing x-conn")?;
    let InvokeBody::Raw(data) = request.body() else { return Err("expected raw data".into()) };
    let st = app.state::<Binmon>();
    let mut conns = st.conns.lock().unwrap();
    if let Some(s) = conns.get_mut(&conn) { s.write_all(data).map_err(|e| e.to_string())?; }
    Ok(())
}

#[derive(Serialize)]
struct HttpReply { status: u16, body: String }

/// The HTTP reply in what has been read so far, or None while there is more to
/// come. `ended`: nothing more will come, so make do with what there is.
fn http_reply(resp: &[u8], ended: bool) -> Option<HttpReply> {
    let split = resp.windows(4).position(|w| w == b"\r\n\r\n")?;
    let head = String::from_utf8_lossy(&resp[..split]).into_owned();
    let status: u16 = head.split_whitespace().nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    let header = |name: &str| head.lines().skip(1).filter_map(|l| l.split_once(':')).find(|(k, _)| k.trim().eq_ignore_ascii_case(name)).map(|(_, v)| v.trim().to_lowercase());
    let raw = &resp[split + 4..];
    let whole = |b: &[u8]| Some(HttpReply { status, body: String::from_utf8_lossy(b).into_owned() });
    if header("transfer-encoding").map_or(false, |v| v.contains("chunked")) {
        let (mut out, mut at) = (vec![], 0);
        loop {
            let Some(eol) = raw[at..].windows(2).position(|w| w == b"\r\n") else { break };
            let size = String::from_utf8_lossy(&raw[at..at + eol]).split(';').next().and_then(|n| usize::from_str_radix(n.trim(), 16).ok());
            let Some(size) = size else { break };
            if size == 0 { return whole(&out); }
            let from = at + eol + 2;
            // the chunk and the line end after it
            if size > raw.len() || from + size + 2 > raw.len() { break; }
            out.extend_from_slice(&raw[from..from + size]);
            at = from + size + 2;
        }
        return if ended { whole(&out) } else { None };
    }
    match header("content-length").and_then(|v| v.parse::<usize>().ok()) {
        Some(n) if raw.len() >= n => whole(&raw[..n]),
        _ if ended || status == 204 => whole(raw),
        _ => None,
    }
}

/// REST request to a C64 Ultimate on the network ("Send to C64 Ultimate"), plain
/// HTTP/1.1 over a socket. Mirrors 'c64u:request' in src/main/main.ts.
#[tauri::command]
async fn c64u_request(request: Request<'_>) -> Result<HttpReply, String> {
    let hd = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(percent_decode);
    let ip = hd("x-ip").ok_or("missing x-ip")?;
    let method = hd("x-method").unwrap_or_else(|| "GET".into());
    let path = hd("x-path").unwrap_or_else(|| "/".into());
    let password = hd("x-password");
    let ctype = hd("x-ctype");
    let timeout = std::time::Duration::from_millis(hd("x-timeout").and_then(|s| s.parse().ok()).unwrap_or(15000));
    let body: Vec<u8> = match request.body() { InvokeBody::Raw(d) => d.clone(), _ => vec![] };
    tauri::async_runtime::spawn_blocking(move || -> Result<HttpReply, String> {
        let host = ip.trim().trim_start_matches("http://").trim_end_matches('/').to_string();
        let addr = if host.contains(':') { host.clone() } else { format!("{host}:80") };
        let sa = std::net::ToSocketAddrs::to_socket_addrs(&addr).map_err(|e| e.to_string())?.next().ok_or("Bad address")?;
        let mut s = TcpStream::connect_timeout(&sa, timeout).map_err(|_| format!("No answer from {host}"))?;
        s.set_read_timeout(Some(timeout)).ok();
        s.set_write_timeout(Some(timeout)).ok();
        let mut head = format!("{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nContent-Length: {}\r\n", body.len());
        if let Some(c) = ctype { head += &format!("Content-Type: {c}\r\n"); }
        if let Some(p) = password { head += &format!("X-Password: {p}\r\n"); }
        head += "\r\n";
        s.write_all(head.as_bytes()).map_err(|e| e.to_string())?;
        s.write_all(&body).map_err(|e| e.to_string())?;
        // read until the reply is whole, not until the connection closes: a server may keep it open
        let mut resp = vec![];
        let mut tmp = [0u8; 4096];
        loop {
            if let Some(r) = http_reply(&resp, false) { return Ok(r); }
            match s.read(&mut tmp) {
                Ok(0) => break,
                Ok(n) => resp.extend_from_slice(&tmp[..n]),
                Err(e) => { if resp.is_empty() { return Err(format!("No answer from {host}: {e}")); } break; }
            }
        }
        http_reply(&resp, true).ok_or_else(|| "Bad reply".to_string())
    }).await.map_err(|e| e.to_string())?
}

/// Addresses on this computer's own network (the 254 next to its own) that have
/// a web server. Mirrors c64uScan in src/main/c64u.ts.
#[tauri::command]
async fn c64u_scan() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        // "connecting" a UDP socket sends nothing: it only picks the address this computer would use
        let s = std::net::UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
        s.connect("192.0.2.1:80").map_err(|_| "this computer has no network".to_string())?;
        let me = match s.local_addr().map_err(|e| e.to_string())?.ip() { std::net::IpAddr::V4(a) => a.octets(), _ => return Err("no IPv4 network".to_string()) };
        let next = std::sync::atomic::AtomicUsize::new(1);
        let found = Mutex::new(vec![]);
        std::thread::scope(|sc| {
            for _ in 0..64 {
                sc.spawn(|| loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    if i > 254 { break; }
                    let ip = std::net::Ipv4Addr::new(me[0], me[1], me[2], i as u8);
                    if TcpStream::connect_timeout(&(ip, 80).into(), std::time::Duration::from_millis(900)).is_ok() { found.lock().unwrap().push(ip); }
                });
            }
        });
        let mut found = found.into_inner().unwrap();
        found.sort();
        Ok(found.iter().map(|ip| ip.to_string()).collect())
    }).await.map_err(|e| e.to_string())?
}

/// FTP session with a C64 Ultimate (USER anonymous / PASS <network password>,
/// binary, passive mode). Used by c64u_ftp_put and c64u_ftp_clean; mirrors
/// ftpSession in src/main/c64u.ts.
struct Ftp { ctrl: TcpStream, rx: Vec<u8>, host: String, timeout: std::time::Duration }

impl Ftp {
    fn connect_to(host: &str, port: u16, timeout: std::time::Duration) -> Result<TcpStream, String> {
        let sa = std::net::ToSocketAddrs::to_socket_addrs(&(host, port)).map_err(|e| e.to_string())?.next().ok_or("Bad address")?;
        let s = TcpStream::connect_timeout(&sa, timeout).map_err(|e| format!("FTP: {e}"))?;
        s.set_read_timeout(Some(timeout)).ok();
        s.set_write_timeout(Some(timeout)).ok();
        Ok(s)
    }

    fn open(ip: &str, password: &str, timeout: std::time::Duration) -> Result<Ftp, String> {
        let host = ip.trim().trim_start_matches("http://").split(|c| c == ':' || c == '/').next().unwrap_or("").to_string();
        let ctrl = Ftp::connect_to(&host, 21, timeout)?;
        let mut f = Ftp { ctrl, rx: vec![], host, timeout };
        f.expect(&[220])?;
        let l = f.cmd("USER anonymous", &[230, 331])?;
        if Ftp::code(&l) == 331 { f.cmd(&format!("PASS {password}"), &[230, 202])?; }
        f.cmd("TYPE I", &[200])?;
        Ok(f)
    }

    fn code(l: &str) -> u32 { l.get(..3).and_then(|c| c.parse().ok()).unwrap_or(0) }

    /// the last line of the next reply ("nnn text")
    fn reply(&mut self) -> Result<String, String> {
        loop {
            while let Some(i) = self.rx.iter().position(|&b| b == b'\n') {
                let line: Vec<u8> = self.rx.drain(..=i).collect();
                let line = String::from_utf8_lossy(&line).trim_end().to_string();
                let b = line.as_bytes();
                if b.len() >= 4 && b[..3].iter().all(|c| c.is_ascii_digit()) && b[3] == b' ' { return Ok(line); }
            }
            let mut tmp = [0u8; 1024];
            let n = self.ctrl.read(&mut tmp).map_err(|_| "FTP: no answer".to_string())?;
            if n == 0 { return Err("FTP: connection closed".into()); }
            self.rx.extend_from_slice(&tmp[..n]);
        }
    }

    fn expect(&mut self, ok: &[u32]) -> Result<String, String> {
        let l = self.reply()?;
        if ok.contains(&Ftp::code(&l)) { Ok(l) } else { Err(format!("FTP: {l}")) }
    }

    fn send(&mut self, c: &str) -> Result<String, String> {
        self.ctrl.write_all(format!("{c}\r\n").as_bytes()).map_err(|e| e.to_string())?;
        self.reply()
    }

    fn cmd(&mut self, c: &str, ok: &[u32]) -> Result<String, String> {
        let l = self.send(c)?;
        if ok.contains(&Ftp::code(&l)) { Ok(l) } else { Err(format!("FTP: {l}")) }
    }

    fn pasv(&mut self) -> Result<TcpStream, String> {
        let p = self.cmd("PASV", &[227])?;
        let nums: Vec<u16> = p.split(|c| c == '(' || c == ')').nth(1).unwrap_or("").split(',').filter_map(|n| n.trim().parse().ok()).collect();
        if nums.len() != 6 { return Err("FTP: bad PASV reply".into()); }
        Ftp::connect_to(&self.host, nums[4] * 256 + nums[5], self.timeout)
    }

    /// Upload one file. The data socket is shut down for writing after it, so
    /// all of it is sent before the close (C64U answers 226 for a cut-short file
    /// too); SIZE checks it arrived whole.
    fn stor(&mut self, path: &str, data: &[u8]) -> Result<(), String> {
        let mut ds = self.pasv()?;
        self.cmd(&format!("STOR {path}"), &[150, 125])?;
        ds.write_all(data).map_err(|e| format!("FTP upload: {e}"))?;
        ds.shutdown(std::net::Shutdown::Write).ok();
        drop(ds);
        self.expect(&[226, 250])?;
        let size = self.send(&format!("SIZE {path}"))?;
        if Ftp::code(&size) == 213 {
            let have: usize = size[4..].trim().parse().unwrap_or(data.len());
            if have != data.len() { return Err(format!("FTP: {path} arrived short ({have} of {} bytes)", data.len())); }
        }
        Ok(())
    }

    /// Names in a folder (NLST).
    fn nlst(&mut self, dir: &str) -> Result<Vec<String>, String> {
        let mut ds = self.pasv()?;
        let l = self.send(&format!("NLST {dir}"))?;
        if Ftp::code(&l) == 550 { return Ok(vec![]); }   // no such folder: nothing there
        if ![150, 125].contains(&Ftp::code(&l)) { return Err(format!("FTP: {l}")); }
        let mut buf = vec![];
        ds.read_to_end(&mut buf).map_err(|e| format!("FTP list: {e}"))?;
        drop(ds);
        self.expect(&[226, 250])?;
        Ok(String::from_utf8_lossy(&buf).lines().map(|n| n.trim().rsplit('/').next().unwrap_or("").to_string()).filter(|n| !n.is_empty()).collect())
    }

    fn quit(mut self) { let _ = self.ctrl.write_all(b"QUIT\r\n"); }
}

fn ftp_headers(request: &Request<'_>) -> (Option<String>, String, std::time::Duration) {
    let hd = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(percent_decode);
    let timeout = std::time::Duration::from_millis(hd("x-timeout").and_then(|s| s.parse().ok()).unwrap_or(15000));
    (hd("x-ip"), hd("x-password").unwrap_or_default(), timeout)
}

/// FTP upload of files to a C64 Ultimate in one session. Raw body = the files
/// back to back, x-files = JSON [[path, length], ...]. Mirrors 'c64u:ftpPut'.
#[tauri::command]
async fn c64u_ftp_put(request: Request<'_>) -> Result<(), String> {
    let (ip, password, timeout) = ftp_headers(&request);
    let ip = ip.ok_or("missing x-ip")?;
    let files = request.headers().get("x-files").and_then(|v| v.to_str().ok()).map(percent_decode).ok_or("missing x-files")?;
    let list: Vec<(String, usize)> = serde_json::from_str(&files).map_err(|e| e.to_string())?;
    let body: Vec<u8> = match request.body() { InvokeBody::Raw(d) => d.clone(), _ => vec![] };
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let mut f = Ftp::open(&ip, &password, timeout)?;
        let mut off = 0;
        for (path, len) in list {
            let data = body.get(off..off + len).ok_or("bad file list")?;
            off += len;
            f.stor(&path, data)?;
        }
        f.quit();
        Ok(())
    }).await.map_err(|e| e.to_string())?
}

/// Delete the files in a folder whose names match the regex `match_` (case-
/// insensitive), except those in keep; resolves to how many. Mirrors 'c64u:ftpClean'.
#[tauri::command]
async fn c64u_ftp_clean(ip: String, password: Option<String>, dir: String, r#match: String, keep: Option<Vec<String>>, timeout_ms: Option<u64>) -> Result<u32, String> {
    let re = RegexBuilder::new(&r#match).case_insensitive(true).build().map_err(|e| e.to_string())?;
    let keep: Vec<String> = keep.unwrap_or_default().iter().map(|k| k.to_lowercase()).collect();
    let timeout = std::time::Duration::from_millis(timeout_ms.unwrap_or(15000));
    tauri::async_runtime::spawn_blocking(move || -> Result<u32, String> {
        let mut f = Ftp::open(&ip, &password.unwrap_or_default(), timeout)?;
        let mut n = 0;
        for name in f.nlst(&dir)? {
            if re.is_match(&name) && !keep.contains(&name.to_lowercase()) {
                f.cmd(&format!("DELE {}/{name}", dir.trim_end_matches('/')), &[250, 226, 200])?;
                n += 1;
            }
        }
        f.quit();
        Ok(n)
    }).await.map_err(|e| e.to_string())?
}

// ------------------------------------------------------------ native joysticks
// WebKit (the macOS web view) only hands gamepads it recognises to the page's
// Gamepad API, and generic USB joysticks such as DB9-to-USB adapters for C64
// joysticks are not among them. On macOS the host reads every joystick and
// gamepad itself (gilrs, IOKit HID) and sends snapshots to the page, which
// adds them to navigator.getGamepads() (src/renderer/tauriHost.ts).

/** One joystick, laid out like the web's standard gamepad: buttons 0-16 (12-15 = d-pad), then any others; axes 0/1 = stick, up/left negative. */
#[derive(Serialize, Clone, PartialEq, Default)]
struct NativePad { id: usize, name: String, vendor: Option<u16>, product: Option<u16>, axes: Vec<f32>, buttons: Vec<bool> }

#[derive(Default)]
struct NativePads(Mutex<Option<Vec<NativePad>>>);

/** The joysticks the host reads, or null where it doesn't (the web view's Gamepad API covers them there). */
#[tauri::command]
fn native_pads(state: tauri::State<NativePads>) -> Option<Vec<NativePad>> { state.0.lock().unwrap().clone() }

#[cfg(target_os = "macos")]
fn start_native_pads(app: AppHandle) {
    use gilrs::{Axis, Button, Gilrs};
    use std::time::Duration;
    const BUTTONS: [Button; 17] = [
        Button::South, Button::East, Button::West, Button::North, Button::LeftTrigger, Button::RightTrigger,
        Button::LeftTrigger2, Button::RightTrigger2, Button::Select, Button::Start, Button::LeftThumb, Button::RightThumb,
        Button::DPadUp, Button::DPadDown, Button::DPadLeft, Button::DPadRight, Button::Mode,
    ];
    *app.state::<NativePads>().0.lock().unwrap() = Some(Vec::new());
    std::thread::spawn(move || {
        let mut g = match Gilrs::new() { Ok(g) => g, Err(gilrs::Error::NotImplemented(g)) => g, Err(_) => return };
        // buttons with no standard name, per pad, in the order they were first seen (indices 17+)
        let mut extra: HashMap<usize, Vec<u32>> = HashMap::new();
        let mut last: Vec<NativePad> = Vec::new();
        loop {
            if g.next_event_blocking(Some(Duration::from_millis(500))).is_some() { while g.next_event().is_some() {} }
            let mut snap = Vec::new();
            for (gid, p) in g.gamepads() {
                if !p.is_connected() { continue; }
                let id = usize::from(gid);
                let mut buttons: Vec<bool> = BUTTONS.iter().map(|b| p.is_pressed(*b)).collect();
                let known: Vec<u32> = BUTTONS.iter().filter_map(|b| p.button_code(*b)).map(|c| c.into_u32()).collect();
                let order = extra.entry(id).or_default();
                let mut state: Vec<(u32, bool)> = p.state().buttons().map(|(c, d)| (c.into_u32(), d.is_pressed())).filter(|(c, _)| !known.contains(c)).collect();
                state.sort_by_key(|e| e.0);
                for (c, _) in &state { if !order.contains(c) { order.push(*c); } }
                buttons.extend(order.iter().map(|c| state.iter().any(|(k, down)| k == c && *down)));
                // a hat switch can arrive as d-pad axes instead of buttons
                let (dx, dy) = (p.value(Axis::DPadX), p.value(Axis::DPadY));
                if dy > 0.5 { buttons[12] = true; }
                if dy < -0.5 { buttons[13] = true; }
                if dx < -0.5 { buttons[14] = true; }
                if dx > 0.5 { buttons[15] = true; }
                // gilrs: stick up is positive; the web: up is negative
                let axes = vec![p.value(Axis::LeftStickX), -p.value(Axis::LeftStickY), p.value(Axis::RightStickX), -p.value(Axis::RightStickY)];
                snap.push(NativePad { id, name: p.name().to_string(), vendor: p.vendor_id(), product: p.product_id(), axes, buttons });
            }
            if snap != last {
                *app.state::<NativePads>().0.lock().unwrap() = Some(snap.clone());
                let _ = app.emit("native-pads", &snap);
                last = snap;
            }
        }
    });
}

fn send_launch(app: &AppHandle, a: LaunchArgs) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = w.emit("launch-args", a);
    }
}

fn main() {
    let capture = std::env::var("C64EMUL8R_CAPTURE").map(|s| !s.is_empty()).unwrap_or(false);
    let mut builder = tauri::Builder::default();
    // One window: launching again (e.g. after every build) hands the file to the
    // running emulator instead of starting a second copy.
    if !capture {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            send_launch(app, parse_args(argv.get(1..).unwrap_or(&[])));
        }));
    }
    // The stock Quit (Cmd+Q) ends the app on the spot. Ours closes the window, so the page saves first.
    #[cfg(target_os = "macos")]
    {
        use tauri::menu::{Menu, MenuItem, MenuItemKind};
        builder = builder
            .menu(|app| {
                let menu = Menu::default(app)?;
                if let Some(MenuItemKind::Submenu(first)) = menu.items()?.into_iter().next() {
                    let n = first.items()?.len();
                    if n > 0 { first.remove_at(n - 1)?; }
                    first.append(&MenuItem::with_id(app, "quit-saved", "Quit C64EMUL8R", true, Some("Cmd+Q"))?)?;
                }
                Ok(menu)
            })
            .on_menu_event(|app, e| {
                if e.id().as_ref() == "quit-saved" { if let Some(w) = app.get_webview_window("main") { let _ = w.close(); } }
            });
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(Shell::default())
        .manage(Binmon::default())
        .manage(NativePads::default())
        .setup(move |app| {
            if let Some(w) = app.get_webview_window("main") { place_window(&w, capture); }
            #[cfg(windows)]
            if let Some(w) = app.get_webview_window("main") { set_taskbar_icon(&w); disable_browser_keys(&w); }
            #[cfg(target_os = "macos")]
            if std::env::var_os("C64EMUL8R_NO_NATIVE_PADS").is_none() { start_native_pads(app.handle().clone()); }
            // Let other tools (C64 Dev Machine) find the installed executable.
            if is_packaged() {
                if let Ok(exe) = std::env::current_exe() {
                    let dir = user_data(app.handle());
                    let _ = fs::create_dir_all(&dir);
                    let _ = fs::write(dir.join("install-path.txt"), exe.to_string_lossy().as_bytes());
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // the page saves settings and a changed disk before the window goes; a second close, or 5 s, closes it anyway
            if matches!(event, tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)) { note_window(window); }
            let tauri::WindowEvent::CloseRequested { api, .. } = event else { return };
            save_window(window);
            let shell = window.state::<Shell>();
            if !*shell.page_ready.lock().unwrap() { return; }
            let mut closing = shell.closing.lock().unwrap();
            if *closing { return; }
            *closing = true;
            api.prevent_close();
            let _ = window.emit("app-closing", ());
            let w = window.clone();
            std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_secs(5)); let _ = w.destroy(); });
        })
        .invoke_handler(tauri::generate_handler![
            roms_find, roms_palettes, open_file, save_file, choose_dir, read_file, read_text, write_file,
            list_dir, make_dir, rename_path, trash_path, reveal, open_url, run_tool, join_path, dirname, home_dir, user_data_dir, exe_path, app_args, settings_load, settings_save,
            toggle_fullscreen, set_fullscreen, set_title, close_window, toggle_devtools, capture_config, capture_log, capture_eval, capture_quit,
            binmon_listen, binmon_send, c64u_request, c64u_scan, c64u_ftp_put, c64u_ftp_clean, native_pads
        ])
        .build(tauri::generate_context!())
        .expect("error while building C64EMUL8R")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &_event {
                for u in urls {
                    let Ok(p) = u.to_file_path() else { continue };
                    let path = p.to_string_lossy().to_string();
                    let shell = _app.state::<Shell>();
                    if *shell.page_ready.lock().unwrap() {
                        send_launch(_app, LaunchArgs { file: Some(path), ..Default::default() });
                    } else {
                        *shell.opened_file.lock().unwrap() = Some(path);
                    }
                }
            }
        });
}
