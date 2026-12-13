#![recursion_limit = "256"]

mod bridge;
mod cover;
mod db;
mod desktop_windows;
mod lyrics;
mod player;
mod scanner;
mod settings;
mod sortkey;
mod subsonic;
mod webdav;

use bridge::AppPaths;
use db::LibraryDb;
use player::{emit_bridge, PlayerState};
use settings::AppSettings;
use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::http::{Response, StatusCode};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_carminium_audio::{CarminiumAudioExt, NativeAudioEvent};

#[cfg(target_os = "macos")]
static QUIT_REQUESTED: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
pub fn apply_mac_vibrancy<R: tauri::Runtime>(win: &tauri::WebviewWindow<R>, enabled: bool) -> bool {
    if enabled {
        window_vibrancy::apply_vibrancy(
            win,
            window_vibrancy::NSVisualEffectMaterial::UnderWindowBackground,
            None,
            None,
        )
        .is_ok()
    } else {
        let _ = window_vibrancy::clear_vibrancy(win);
        false
    }
}

#[cfg(target_os = "macos")]
fn build_macos_menu(app: &tauri::App) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};

    let settings_item = MenuItemBuilder::with_id("open_settings", "设置…")
        .accelerator("Cmd+,")
        .build(app)?;
    let quit_item = MenuItemBuilder::with_id("app_quit", "退出 Project Carminium")
        .accelerator("Cmd+Q")
        .build(app)?;

    let app_submenu = SubmenuBuilder::new(app, "Project Carminium")
        .about(None)
        .separator()
        .item(&settings_item)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit_item)
        .build()?;

    let edit_submenu = SubmenuBuilder::new(app, "编辑")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let play_pause = MenuItemBuilder::with_id("play_pause", "播放 / 暂停")
        .accelerator("Cmd+P")
        .build(app)?;
    let prev_track = MenuItemBuilder::with_id("prev_track", "上一首")
        .accelerator("Cmd+Left")
        .build(app)?;
    let next_track = MenuItemBuilder::with_id("next_track", "下一首")
        .accelerator("Cmd+Right")
        .build(app)?;
    let seek_back = MenuItemBuilder::with_id("seek_back_5", "快退 5 秒")
        .accelerator("Cmd+Shift+Left")
        .build(app)?;
    let seek_fwd = MenuItemBuilder::with_id("seek_fwd_5", "快进 5 秒")
        .accelerator("Cmd+Shift+Right")
        .build(app)?;
    let toggle_like = MenuItemBuilder::with_id("toggle_like", "喜欢 / 取消喜欢")
        .accelerator("Cmd+L")
        .build(app)?;
    let toggle_shuffle = MenuItemBuilder::with_id("toggle_shuffle", "切换随机播放")
        .accelerator("Cmd+S")
        .build(app)?;
    let cycle_repeat = MenuItemBuilder::with_id("cycle_repeat", "切换循环模式")
        .accelerator("Cmd+R")
        .build(app)?;
    let vol_up = MenuItemBuilder::with_id("vol_up", "增大音量")
        .accelerator("Cmd+Up")
        .build(app)?;
    let vol_down = MenuItemBuilder::with_id("vol_down", "减小音量")
        .accelerator("Cmd+Down")
        .build(app)?;

    let playback_submenu = SubmenuBuilder::new(app, "播放")
        .item(&play_pause)
        .item(&prev_track)
        .item(&next_track)
        .separator()
        .item(&seek_back)
        .item(&seek_fwd)
        .separator()
        .item(&toggle_like)
        .item(&toggle_shuffle)
        .item(&cycle_repeat)
        .separator()
        .item(&vol_up)
        .item(&vol_down)
        .build()?;

    let nav_roam = MenuItemBuilder::with_id("nav_roam", "开始漫游").build(app)?;
    let nav_your_mix = MenuItemBuilder::with_id("nav_your_mix", "精选").build(app)?;
    let nav_music = MenuItemBuilder::with_id("nav_music", "音乐库").build(app)?;
    let nav_albums = MenuItemBuilder::with_id("nav_albums", "专辑").build(app)?;
    let nav_artists = MenuItemBuilder::with_id("nav_artists", "艺术家").build(app)?;
    let nav_playlists = MenuItemBuilder::with_id("nav_playlists", "歌单").build(app)?;
    let nav_liked = MenuItemBuilder::with_id("nav_liked", "我喜欢").build(app)?;
    let nav_yearly = MenuItemBuilder::with_id("nav_yearly", "年度报告").build(app)?;
    let toggle_mini = MenuItemBuilder::with_id("toggle_mini", "迷你小窗")
        .accelerator("Cmd+Shift+M")
        .build(app)?;
    let toggle_lyrics = MenuItemBuilder::with_id("toggle_desktop_lyrics", "桌面歌词")
        .accelerator("Cmd+Shift+L")
        .build(app)?;

    let view_submenu = SubmenuBuilder::new(app, "视图")
        .item(&nav_roam)
        .separator()
        .item(&nav_your_mix)
        .item(&nav_music)
        .item(&nav_albums)
        .item(&nav_artists)
        .item(&nav_playlists)
        .item(&nav_liked)
        .item(&nav_yearly)
        .separator()
        .item(&toggle_mini)
        .item(&toggle_lyrics)
        .build()?;

    let window_submenu = SubmenuBuilder::new(app, "窗口")
        .minimize()
        .maximize()
        .item(&PredefinedMenuItem::fullscreen(app, Some("切换全屏幕"))?)
        .separator()
        .close_window()
        .build()?;

    MenuBuilder::new(app)
        .item(&app_submenu)
        .item(&edit_submenu)
        .item(&playback_submenu)
        .item(&view_submenu)
        .item(&window_submenu)
        .build()
}

fn push_window_states(win: &tauri::WebviewWindow) {
    let is_max = win.is_maximized().unwrap_or(false);
    let is_fs = win.is_fullscreen().unwrap_or(false);
    let _ = win.eval(&format!(
        "window.__updateMaximizedState && window.__updateMaximizedState({is_max}); \
         window.__updateFullscreenState && window.__updateFullscreenState({is_fs});"
    ));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_carminium_audio::init())
        .register_asynchronous_uri_scheme_protocol("carminium", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let uri = request.uri().clone();
            tauri::async_runtime::spawn(async move {
                let path = uri.path();
                let query = uri.query().unwrap_or("");
                let size_param: Option<u32> = query.split('&').find_map(|pair| {
                    let (k, v) = pair.split_once('=')?;
                    if k == "size" {
                        v.parse::<u32>().ok()
                    } else {
                        None
                    }
                });

                let db = app.state::<Arc<LibraryDb>>().inner().clone();

                if let Some(raw_id) = path.strip_prefix("/cover/") {
                    let track_id = urlencoding::decode(raw_id)
                        .map(|c| c.into_owned())
                        .unwrap_or_else(|_| raw_id.to_string());
                    if let Some((bytes, mime)) =
                        cover::resolve_cover_bytes(&db, &track_id, size_param).await
                    {
                        if let Ok(resp) = Response::builder()
                            .status(StatusCode::OK)
                            .header("Content-Type", mime)
                            .header("Cache-Control", "public, max-age=86400")
                            .header("Access-Control-Allow-Origin", "*")
                            .body(bytes)
                        {
                            responder.respond(resp);
                            return;
                        }
                    }
                } else if let Some(raw_name) = path.strip_prefix("/artist-image/") {
                    let artist_name = urlencoding::decode(raw_name)
                        .map(|c| c.into_owned())
                        .unwrap_or_else(|_| raw_name.to_string());
                    let key = db::md5_hex(&artist_name.trim().to_lowercase());
                    let cache_jpg = db.artist_image_dir.join(format!("{key}.jpg"));
                    let miss_file = db.artist_image_dir.join(format!("{key}.miss"));

                    // 1. User-uploaded local override
                    if let Ok(ov) = db.get_artist_override(&artist_name) {
                        if let Some(img_path) = ov["image_path"].as_str() {
                            if !img_path.is_empty() {
                                if let Ok(bytes) = fs::read(img_path) {
                                    if let Ok(resp) = Response::builder()
                                        .status(StatusCode::OK)
                                        .header("Content-Type", "image/jpeg")
                                        .header("Access-Control-Allow-Origin", "*")
                                        .body(bytes)
                                    {
                                        responder.respond(resp);
                                        return;
                                    }
                                }
                            }
                        }
                    }

                    // 2. Disk cache
                    if let Ok(bytes) = fs::read(&cache_jpg) {
                        if !bytes.is_empty() {
                            if let Ok(resp) = Response::builder()
                                .status(StatusCode::OK)
                                .header("Content-Type", "image/jpeg")
                                .header("Cache-Control", "public, max-age=86400")
                                .header("Access-Control-Allow-Origin", "*")
                                .body(bytes)
                            {
                                responder.respond(resp);
                                return;
                            }
                        }
                    }

                    // 3. Online fetch via native URLSession (skip if fresh negative cache < 6h)
                    let recent_miss = fs::metadata(&miss_file)
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|t| t.elapsed().ok())
                        .map(|el| el.as_secs() < 6 * 3600)
                        .unwrap_or(false);
                    if !recent_miss {
                        if let Some(bytes) =
                            lyrics::fetch_artist_image_online(&app, &artist_name).await
                        {
                            let _ = fs::write(&cache_jpg, &bytes);
                            let _ = fs::remove_file(&miss_file);
                            if let Ok(resp) = Response::builder()
                                .status(StatusCode::OK)
                                .header("Content-Type", "image/jpeg")
                                .header("Cache-Control", "public, max-age=86400")
                                .header("Access-Control-Allow-Origin", "*")
                                .body(bytes)
                            {
                                responder.respond(resp);
                                return;
                            }
                        } else {
                            let _ = fs::write(&miss_file, b"");
                        }
                    }
                } else if let Some(raw_name) = path.strip_prefix("/artist-bio/") {
                    let artist_name = urlencoding::decode(raw_name)
                        .map(|c| c.into_owned())
                        .unwrap_or_else(|_| raw_name.to_string());
                    let key = db::md5_hex(&artist_name.trim().to_lowercase());
                    let cache_bio = db.artist_image_dir.join(format!("{key}.bio.txt"));

                    let mut bio_text: Option<String> = None;
                    if let Ok(ov) = db.get_artist_override(&artist_name) {
                        if let Some(b) = ov["bio"].as_str() {
                            if !b.trim().is_empty() {
                                bio_text = Some(b.to_string());
                            }
                        }
                    }
                    if bio_text.is_none() {
                        if let Ok(cached) = fs::read_to_string(&cache_bio) {
                            if !cached.trim().is_empty() {
                                bio_text = Some(cached);
                            }
                        }
                    }
                    if bio_text.is_none() {
                        if let Some(fetched) =
                            lyrics::fetch_artist_bio_online(&app, &artist_name).await
                        {
                            let _ = fs::write(&cache_bio, &fetched);
                            bio_text = Some(fetched);
                        }
                    }
                    if let Some(text) = bio_text {
                        if let Ok(resp) = Response::builder()
                            .status(StatusCode::OK)
                            .header("Content-Type", "text/plain; charset=utf-8")
                            .header("Access-Control-Allow-Origin", "*")
                            .body(text.into_bytes())
                        {
                            responder.respond(resp);
                            return;
                        }
                    }
                } else if let Some(raw_name) = path.strip_prefix("/artist-aliases/") {
                    let artist_name = urlencoding::decode(raw_name)
                        .map(|c| c.into_owned())
                        .unwrap_or_else(|_| raw_name.to_string());
                    let key = db::md5_hex(&artist_name.trim().to_lowercase());
                    let cache_alias = db.artist_image_dir.join(format!("{key}.alias.json"));

                    let mut aliases: Vec<String> = Vec::new();
                    if let Ok(ov) = db.get_artist_override(&artist_name) {
                        if let Some(arr) = ov["aliases"].as_array() {
                            for item in arr {
                                if let Some(s) = item.as_str() {
                                    if !s.trim().is_empty() {
                                        aliases.push(s.trim().to_string());
                                    }
                                }
                            }
                        }
                    }
                    if aliases.is_empty() {
                        if let Ok(raw) = fs::read_to_string(&cache_alias) {
                            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                                if let Some(arr) = v["aliases"].as_array() {
                                    aliases = arr
                                        .iter()
                                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                                        .collect();
                                }
                            }
                        } else {
                            let fetched =
                                lyrics::fetch_artist_aliases_online(&app, &artist_name).await;
                            let payload = serde_json::json!({ "aliases": fetched }).to_string();
                            let _ = fs::write(&cache_alias, &payload);
                            aliases = fetched;
                        }
                    }
                    let body = serde_json::json!({ "aliases": aliases }).to_string();
                    if let Ok(resp) = Response::builder()
                        .status(StatusCode::OK)
                        .header("Content-Type", "application/json; charset=utf-8")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(body.into_bytes())
                    {
                        responder.respond(resp);
                        return;
                    }
                }

                let not_found = Response::builder()
                    .status(StatusCode::NOT_FOUND)
                    .header("Access-Control-Allow-Origin", "*")
                    .body(Vec::new())
                    .unwrap();
                responder.respond(not_found);
            });
        })
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("carminium_data"));
            let cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("carminium_cache"));
            #[cfg(any(target_os = "ios", target_os = "android"))]
            let (doc_dir, public_music_dir) = {
                let d = app
                    .path()
                    .document_dir()
                    .unwrap_or_else(|_| data_dir.clone());
                let m = d.join("Music");
                let _ = fs::create_dir_all(&m);
                (d, m)
            };
            #[cfg(not(any(target_os = "ios", target_os = "android")))]
            let (doc_dir, public_music_dir) = {
                let m = app
                    .path()
                    .audio_dir()
                    .unwrap_or_else(|_| data_dir.join("Music"));
                (m.clone(), m)
            };
            let private_libraries_dir = data_dir.join("libraries");

            let _ = fs::create_dir_all(&data_dir);
            let _ = fs::create_dir_all(&cache_dir);
            let _ = fs::create_dir_all(&private_libraries_dir);

            let db = Arc::new(
                LibraryDb::open(&data_dir, &cache_dir).unwrap_or_else(|e| {
                    log::error!("primary LibraryDb::open failed: {e}, falling back to temp dir");
                    let fb_data = std::env::temp_dir().join("carminium_data_fb");
                    let fb_cache = std::env::temp_dir().join("carminium_cache_fb");
                    LibraryDb::open(&fb_data, &fb_cache)
                        .expect("failed to initialize fallback Carminium SQLite library")
                }),
            );
            #[cfg(target_os = "ios")]
            {
                match db.migrate_ios_container_paths(&doc_dir, &data_dir) {
                    Ok((tracks_n, folders_n)) if tracks_n > 0 || folders_n > 0 => {
                        log::info!(
                            "[ios-migration] migrated {tracks_n} track(s) and cleaned {folders_n} stale container folder(s)"
                        );
                    }
                    Err(e) => {
                        log::warn!("[ios-migration] failed: {e}");
                    }
                    _ => {}
                }
            }
            let app_settings = Arc::new(AppSettings::load(&data_dir));
            let player_state = Arc::new(PlayerState::new(&app_settings));
            let app_paths = Arc::new(AppPaths {
                data_dir,
                cache_dir,
                doc_dir: doc_dir.clone(),
                music_dir: public_music_dir,
                private_libraries_dir,
            });

            app.manage(db.clone());
            app.manage(app_settings.clone());
            app.manage(player_state.clone());
            app.manage(app_paths);
            let dw_state = Arc::new(desktop_windows::DesktopWindowsState::new());
            app.manage(dw_state.clone());

            if app_settings.get_bool("desktop_lyrics", false) {
                desktop_windows::sync_desktop_lyrics_window(
                    app.handle(),
                    &player_state,
                    &app_settings,
                    &dw_state,
                );
            }

            #[cfg(target_os = "macos")]
            {
                if let Ok(menu) = build_macos_menu(app) {
                    let _ = app.set_menu(menu);
                }
                if let Some(win) = app.get_webview_window("main") {
                    let acrylic = app_settings
                        .all()
                        .get("acrylic_background")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    if acrylic {
                        apply_mac_vibrancy(&win, true);
                    }
                    let win_for_ev = win.clone();
                    win.on_window_event(move |event| match event {
                        WindowEvent::Resized(_) => {
                            push_window_states(&win_for_ev);
                        }
                        WindowEvent::CloseRequested { api, .. } => {
                            if !QUIT_REQUESTED.load(Ordering::SeqCst) {
                                api.prevent_close();
                                let _ = win_for_ev.hide();
                            }
                        }
                        _ => {}
                    });
                }
            }

            // Bind native audio events -> Rust PlayerState via Tauri Channel.
            let app_handle = app.handle().clone();
            let db_for_events = db.clone();
            let player_for_events = player_state.clone();
            let native_channel = Channel::new(move |body: InvokeResponseBody| {
                if let InvokeResponseBody::Json(raw_json) = body {
                    if let Ok(ev) = serde_json::from_str::<NativeAudioEvent>(&raw_json) {
                        player_for_events.handle_native_event(&app_handle, &db_for_events, ev);
                    }
                }
                Ok(())
            });
            if let Err(e) = app.carminium_audio().set_event_channel(native_channel) {
                log::warn!("failed to bind native audio channel: {e}");
            }

            // On mobile: scan default app Documents folder; on desktop: only rescan user-added folders.
            let scan_app = app.handle().clone();
            let scan_db = db.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    #[cfg(any(target_os = "ios", target_os = "android"))]
                    {
                        let _ = scanner::scan_local_folder(&scan_db, &doc_dir);
                    }
                    #[cfg(not(any(target_os = "ios", target_os = "android")))]
                    {
                        let _ = &doc_dir;
                        if let Ok(folders) = scan_db.get_folders() {
                            for f in folders {
                                if let Some(p) = f.get("path").and_then(|v| v.as_str()) {
                                    let pb = std::path::PathBuf::from(p);
                                    if pb.exists() && pb.is_dir() {
                                        let _ = scanner::scan_local_folder(&scan_db, &pb);
                                    }
                                }
                            }
                        }
                    }
                    #[cfg(target_os = "android")]
                    {
                        let android_music = std::path::PathBuf::from("/storage/emulated/0/Music");
                        if android_music.exists() && android_music.is_dir() {
                            if let Ok(mut rd) = fs::read_dir(&android_music) {
                                if rd.next().is_some() {
                                    let _ = scan_db.ensure_folder(&android_music.to_string_lossy());
                                    let _ = scanner::scan_local_folder(&scan_db, &android_music);
                                }
                            }
                        }
                    }
                    let folders_json =
                        serde_json::to_string(&scan_db.get_folders().unwrap_or_default())
                            .unwrap_or_else(|_| "[]".to_string());
                    emit_bridge(&scan_app, "folders_updated", serde_json::json!(folders_json));
                    emit_bridge(&scan_app, "library_updated", serde_json::json!(""));
                })
                .await;
            });

            Ok(())
        })
        .on_menu_event(|app_handle, event| {
            let id = event.id().as_ref();
            match id {
                "open_settings" => {
                    if let Some(win) = app_handle.get_webview_window("main") {
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                    emit_bridge(
                        app_handle,
                        "tray_navigate",
                        serde_json::json!(serde_json::json!({ "page": "settings" }).to_string()),
                    );
                }
                "app_quit" => {
                    #[cfg(target_os = "macos")]
                    QUIT_REQUESTED.store(true, Ordering::SeqCst);
                    app_handle.exit(0);
                }
                "play_pause" => {
                    let player = app_handle.state::<Arc<PlayerState>>();
                    let db = app_handle.state::<Arc<LibraryDb>>();
                    let snap = player.snapshot();
                    if snap.get("state").and_then(|v| v.as_str()) == Some("playing") {
                        player.pause(app_handle);
                    } else {
                        player.play(app_handle, &db);
                    }
                }
                "prev_track" => {
                    let player = app_handle.state::<Arc<PlayerState>>();
                    let db = app_handle.state::<Arc<LibraryDb>>();
                    player.prev_track(app_handle, &db);
                }
                "next_track" => {
                    let player = app_handle.state::<Arc<PlayerState>>();
                    let db = app_handle.state::<Arc<LibraryDb>>();
                    player.next_track(app_handle, &db, false);
                }
                "seek_back_5" | "seek_fwd_5" => {
                    let player = app_handle.state::<Arc<PlayerState>>();
                    let pos = player.snapshot().get("position_ms").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let delta = if id == "seek_fwd_5" { 5000.0 } else { -5000.0 };
                    player.seek(app_handle, (pos + delta).max(0.0));
                }
                "toggle_like" => {
                    let player = app_handle.state::<Arc<PlayerState>>();
                    let db = app_handle.state::<Arc<LibraryDb>>();
                    if let Some(tid) = player.snapshot().pointer("/track/id").and_then(|v| v.as_str()).map(|s| s.to_string()) {
                        let liked = db.toggle_liked_track(&tid).unwrap_or(false);
                        emit_bridge(app_handle, "liked_changed", serde_json::json!(liked));
                    }
                }
                "toggle_shuffle" => {
                    let player = app_handle.state::<Arc<PlayerState>>();
                    let cur = player.snapshot().get("shuffle").and_then(|v| v.as_bool()).unwrap_or(false);
                    player.set_shuffle(app_handle, !cur);
                }
                "cycle_repeat" => {
                    let player = app_handle.state::<Arc<PlayerState>>();
                    let cur = player.snapshot().get("repeat").and_then(|v| v.as_str()).unwrap_or("off").to_string();
                    let next = match cur.as_str() {
                        "off" => "all",
                        "all" => "one",
                        _ => "off",
                    };
                    player.set_repeat(app_handle, next);
                }
                "vol_up" | "vol_down" => {
                    let player = app_handle.state::<Arc<PlayerState>>();
                    let vol = player.snapshot().get("volume").and_then(|v| v.as_i64()).unwrap_or(80);
                    let next = if id == "vol_up" { (vol + 10).min(100) } else { (vol - 10).max(0) };
                    player.set_volume(app_handle, next);
                }
                "toggle_mini" => {
                    desktop_windows::toggle_floating_window(app_handle);
                }
                "toggle_desktop_lyrics" => {
                    let settings = app_handle.state::<Arc<AppSettings>>();
                    let player = app_handle.state::<Arc<PlayerState>>();
                    let dw = app_handle.state::<Arc<desktop_windows::DesktopWindowsState>>();
                    let next = !settings.get_bool("desktop_lyrics", false);
                    settings.set("desktop_lyrics", serde_json::json!(next));
                    desktop_windows::sync_desktop_lyrics_window(app_handle, &player, &settings, &dw);
                    let all_json = serde_json::to_string(&settings.all()).unwrap_or_else(|_| "{}".to_string());
                    emit_bridge(app_handle, "settings_changed", serde_json::json!(all_json));
                }
                "nav_roam" => {
                    if let Some(win) = app_handle.get_webview_window("main") {
                        let _ = win.show();
                        let _ = win.set_focus();
                        let _ = win.eval("window.App && App.roam && App.roam.start && App.roam.start();");
                    }
                }
                "nav_your_mix" | "nav_music" | "nav_albums" | "nav_artists" | "nav_playlists" | "nav_liked" | "nav_yearly" => {
                    let page = match id {
                        "nav_your_mix" => "your_mix",
                        "nav_music" => "music",
                        "nav_albums" => "albums",
                        "nav_artists" => "artists",
                        "nav_playlists" => "playlists",
                        "nav_liked" => "liked",
                        _ => "yearly_report",
                    };
                    if let Some(win) = app_handle.get_webview_window("main") {
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                    emit_bridge(
                        app_handle,
                        "tray_navigate",
                        serde_json::json!(serde_json::json!({ "page": page }).to_string()),
                    );
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            bridge::dispatch_bridge,
            bridge::register_playback_channel,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Project Carminium");

    app.run(|app_handle, event| {
        #[cfg(target_os = "macos")]
        match event {
            RunEvent::Reopen { .. } => {
                if let Some(win) = app_handle.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }
            RunEvent::ExitRequested { .. } => {
                QUIT_REQUESTED.store(true, Ordering::SeqCst);
            }
            _ => {}
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app_handle, event);
    });
}
