#![cfg_attr(not(debug_assertions), windows_subsystem = "console")]

use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use rand::Rng;
use rust_embed::RustEmbed;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
};

#[derive(RustEmbed)]
#[folder = "web"]
struct Assets;

#[derive(Serialize, Clone)]
struct AppEntry {
    id: String,
    name: String,
    #[serde(skip)]
    path: PathBuf,
}

#[derive(Serialize, Deserialize, Default)]
struct Store {
    tokens: Vec<String>,
    /// Ordered app ids pinned to the dock.
    layout: Vec<String>,
    per_page: u8,
}

struct Inner {
    pin: String,
    apps: Vec<AppEntry>,
    store: Store,
    dir: PathBuf,
}

type Shared = Arc<Mutex<Inner>>;

fn data_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into());
    let dir = PathBuf::from(base).join("AbxDock");
    let _ = std::fs::create_dir_all(dir.join("icons"));
    dir
}

fn load_store(dir: &PathBuf) -> Store {
    std::fs::read_to_string(dir.join("config.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Store { per_page: 6, ..Default::default() })
}

fn save_store(inner: &Inner) {
    if let Ok(s) = serde_json::to_string_pretty(&inner.store) {
        let _ = std::fs::write(inner.dir.join("config.json"), s);
    }
}

fn scan_start_menu() -> Vec<AppEntry> {
    let mut roots = Vec::new();
    if let Ok(p) = std::env::var("ProgramData") {
        roots.push(PathBuf::from(p).join(r"Microsoft\Windows\Start Menu\Programs"));
    }
    if let Ok(p) = std::env::var("APPDATA") {
        roots.push(PathBuf::from(p).join(r"Microsoft\Windows\Start Menu\Programs"));
    }
    let mut seen: HashMap<String, AppEntry> = HashMap::new();
    let mut stack = roots;
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.extension().and_then(|x| x.to_str()).map_or(false, |x| x.eq_ignore_ascii_case("lnk")) {
                let name = p.file_stem().unwrap().to_string_lossy().to_string();
                let low = name.to_lowercase();
                if low.contains("uninstall") || low.contains("readme") || low.contains("help") {
                    continue;
                }
                let id = format!("{:x}", fnv(&low));
                seen.entry(low).or_insert(AppEntry { id, name, path: p });
            }
        }
    }
    let mut v: Vec<_> = seen.into_values().collect();
    v.sort_by_key(|a| a.name.to_lowercase());
    v
}

fn fnv(s: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

// ---------- auth ----------

fn authed(state: &Shared, headers: &HeaderMap, q: &HashMap<String, String>) -> bool {
    let tok = headers
        .get("x-token")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .or_else(|| q.get("t").cloned());
    match tok {
        Some(t) => state.lock().unwrap().store.tokens.contains(&t),
        None => false,
    }
}

macro_rules! guard {
    ($s:expr, $h:expr, $q:expr) => {
        if !authed(&$s, &$h, &$q) {
            return StatusCode::UNAUTHORIZED.into_response();
        }
    };
}

// ---------- handlers ----------

#[derive(Deserialize)]
struct PairReq {
    pin: String,
}

async fn pair(State(s): State<Shared>, Json(r): Json<PairReq>) -> Response {
    let mut g = s.lock().unwrap();
    if r.pin != g.pin {
        return StatusCode::FORBIDDEN.into_response();
    }
    let token: String = (0..16).map(|_| format!("{:02x}", rand::thread_rng().gen::<u8>())).collect();
    g.store.tokens.push(token.clone());
    save_store(&g);
    Json(serde_json::json!({ "token": token })).into_response()
}

async fn apps(State(s): State<Shared>, h: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Response {
    guard!(s, h, q);
    let g = s.lock().unwrap();
    Json(&g.apps).into_response()
}

async fn get_layout(State(s): State<Shared>, h: HeaderMap, Query(q): Query<HashMap<String, String>>) -> Response {
    guard!(s, h, q);
    let g = s.lock().unwrap();
    Json(serde_json::json!({ "layout": g.store.layout, "per_page": g.store.per_page })).into_response()
}

#[derive(Deserialize)]
struct LayoutReq {
    layout: Vec<String>,
    per_page: u8,
}

async fn put_layout(
    State(s): State<Shared>,
    h: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    Json(r): Json<LayoutReq>,
) -> Response {
    guard!(s, h, q);
    let mut g = s.lock().unwrap();
    g.store.layout = r.layout;
    g.store.per_page = if [4, 6, 8].contains(&r.per_page) { r.per_page } else { 6 };
    save_store(&g);
    StatusCode::NO_CONTENT.into_response()
}

#[derive(Deserialize)]
struct LaunchReq {
    id: String,
}

async fn launch(
    State(s): State<Shared>,
    h: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    Json(r): Json<LaunchReq>,
) -> Response {
    guard!(s, h, q);
    let path = s.lock().unwrap().apps.iter().find(|a| a.id == r.id).map(|a| a.path.clone());
    let Some(path) = path else { return StatusCode::NOT_FOUND.into_response() };
    spawn_hidden("cmd", &["/C".into(), "start".into(), "".into(), path.to_string_lossy().to_string()]);
    StatusCode::NO_CONTENT.into_response()
}

fn spawn_hidden(prog: &str, args: &[String]) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new(prog).args(args).creation_flags(0x0800_0000).spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new(prog).args(args).spawn();
    }
}

async fn icon(
    State(s): State<Shared>,
    Path(id): Path<String>,
    h: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    guard!(s, h, q);
    let (path, dir) = {
        let g = s.lock().unwrap();
        (g.apps.iter().find(|a| a.id == id).map(|a| a.path.clone()), g.dir.clone())
    };
    let Some(path) = path else { return StatusCode::NOT_FOUND.into_response() };
    let png = dir.join("icons").join(format!("{id}.png"));
    if !png.exists() {
        let script = format!(
            "Add-Type -AssemblyName System.Drawing; \
             $i=[System.Drawing.Icon]::ExtractAssociatedIcon('{}'); \
             $b=$i.ToBitmap(); $b.Save('{}',[System.Drawing.Imaging.ImageFormat]::Png)",
            path.to_string_lossy().replace('\'', "''"),
            png.to_string_lossy().replace('\'', "''")
        );
        let mut cmd = tokio::process::Command::new("powershell");
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000);
        let _ = cmd.output().await;
    }
    match tokio::fs::read(&png).await {
        Ok(bytes) => (
            [(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "max-age=86400")],
            bytes,
        )
            .into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

#[derive(Deserialize)]
struct KeyReq {
    key: String,
}

#[cfg(windows)]
#[link(name = "user32")]
extern "system" {
    fn keybd_event(vk: u8, scan: u8, flags: u32, extra: usize);
}

async fn key(
    State(s): State<Shared>,
    h: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    Json(r): Json<KeyReq>,
) -> Response {
    guard!(s, h, q);
    let vk: u8 = match r.key.as_str() {
        "playpause" => 0xB3,
        "next" => 0xB0,
        "prev" => 0xB1,
        "mute" => 0xAD,
        "voldown" => 0xAE,
        "volup" => 0xAF,
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    #[cfg(windows)]
    unsafe {
        keybd_event(vk, 0, 0, 0);
        keybd_event(vk, 0, 2, 0);
    }
    let _ = vk;
    StatusCode::NO_CONTENT.into_response()
}

async fn static_file(path: Option<Path<String>>) -> Response {
    let p = path.map(|p| p.0).unwrap_or_default();
    let p = if p.is_empty() { "index.html".to_string() } else { p };
    match Assets::get(&p) {
        Some(f) => ([(header::CONTENT_TYPE, f.metadata.mimetype().to_string())], f.data.into_owned()).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

fn lan_ip() -> String {
    std::net::UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| s.connect("8.8.8.8:80").map(|_| s))
        .and_then(|s| s.local_addr())
        .map(|a| a.ip().to_string())
        .unwrap_or_else(|_| "127.0.0.1".into())
}

#[tokio::main]
async fn main() {
    let dir = data_dir();
    let store = load_store(&dir);
    let pin = format!("{:06}", rand::thread_rng().gen_range(0..1_000_000));
    let apps = scan_start_menu();
    println!("AbxDock host  |  {} apps found", apps.len());

    let state: Shared = Arc::new(Mutex::new(Inner { pin: pin.clone(), apps, store, dir }));

    let app = Router::new()
        .route("/api/pair", post(pair))
        .route("/api/apps", get(apps))
        .route("/api/layout", get(get_layout).put(put_layout))
        .route("/api/launch", post(launch))
        .route("/api/key", post(key))
        .route("/api/icon/:id", get(icon))
        .route("/", get(|| static_file(None)))
        .route("/*path", get(|p: Path<String>| static_file(Some(p))))
        .with_state(state);

    let port = 7878;
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await.expect("port 7878 in use");
    println!("Open on your phone:  http://{}:{}", lan_ip(), port);
    println!("Pairing PIN:         {pin}");
    axum::serve(listener, app).await.unwrap();
}
