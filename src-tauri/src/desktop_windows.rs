use crate::db::LibraryDb;
use crate::player::{emit_bridge, PlayerState};
use crate::settings::AppSettings;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder, WindowEvent};

pub struct DesktopWindowsState {
    pub palette: Mutex<Option<Value>>,
    last_line: Mutex<(String, isize)>,
}

impl DesktopWindowsState {
    pub fn new() -> Self {
        Self {
            palette: Mutex::new(None),
            last_line: Mutex::new((String::new(), -2)),
        }
    }
}

pub fn toggle_floating_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(win) = app.get_webview_window("floating") {
        let _ = win.close();
        emit_bridge(app, "floating_window_closed", Value::Null);
        return;
    }

    let app_clone = app.clone();
    let mut builder = WebviewWindowBuilder::new(app, "floating", WebviewUrl::App("floating.html".into()))
        .title("Mini Window | Project Carminium")
        .inner_size(420.0, 191.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .always_on_top(true)
        .center();

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .decorations(true)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(14.0, 14.0))
            .transparent(false);
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.decorations(false).transparent(true);
    }

    match builder.build() {
        Ok(win) => {
            let _ = win.show();
            win.on_window_event(move |event| {
                if let WindowEvent::Destroyed = event {
                    emit_bridge(&app_clone, "floating_window_closed", Value::Null);
                }
            });
        }
        Err(e) => eprintln!("[desktop_windows] floating build failed: {e}"),
    }
}

pub fn close_floating_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(win) = app.get_webview_window("floating") {
        let _ = win.close();
        emit_bridge(app, "floating_window_closed", Value::Null);
    }
}

pub fn sync_desktop_lyrics_window<R: Runtime>(
    app: &AppHandle<R>,
    player: &Arc<PlayerState>,
    settings: &Arc<AppSettings>,
    state: &DesktopWindowsState,
) {
    let enabled = settings.get_bool("desktop_lyrics", false);
    if !enabled {
        if let Some(win) = app.get_webview_window("desktop_lyrics") {
            let _ = win.close();
        }
        return;
    }

    let locked = settings.get_bool("desktop_lyrics_locked", false);
    if let Some(win) = app.get_webview_window("desktop_lyrics") {
        let _ = win.set_ignore_cursor_events(locked);
        push_desktop_lyrics_state(app, player, settings, state);
        return;
    }

    let width = settings.get_f64("desktop_lyrics_width", 760.0).clamp(320.0, 1600.0);
    let mut builder = WebviewWindowBuilder::new(
        app,
        "desktop_lyrics",
        WebviewUrl::App("desktop_lyrics.html".into()),
    )
    .title("Desktop Lyrics")
    .inner_size(width, 140.0)
    .min_inner_size(320.0, 84.0)
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .shadow(false)
    .skip_taskbar(true)
    .visible(true)
    .center();

    #[cfg(target_os = "macos")]
    {
        builder = builder.shadow(false);
    }

    match builder.build() {
        Ok(win) => {
            let _ = win.show();
            let _ = win.set_always_on_top(true);
            let _ = win.set_ignore_cursor_events(locked);
            push_desktop_lyrics_state(app, player, settings, state);
        }
        Err(e) => eprintln!("[desktop_windows] desktop_lyrics build failed: {e}"),
    }
}

#[derive(Clone)]
struct LyricWord {
    text: String,
    start: f64,
    end: f64,
}

#[derive(Clone)]
struct LyricLine {
    time: f64,
    end: f64,
    text: String,
    translation: String,
    words: Option<Vec<LyricWord>>,
}

fn parse_ts_ms(tag: &str) -> Option<f64> {
    let parts: Vec<&str> = tag.split(':').collect();
    if parts.len() != 2 {
        return None;
    }
    let mins: f64 = parts[0].trim().parse().ok()?;
    let sec_parts: Vec<&str> = parts[1].split(&['.', ':'][..]).collect();
    let secs: f64 = sec_parts[0].trim().parse().ok()?;
    let ms: f64 = if sec_parts.len() > 1 {
        let frac = sec_parts[1].trim();
        let val: f64 = frac.parse().ok()?;
        if frac.len() <= 2 {
            val * 10.0
        } else if frac.len() == 3 {
            val
        } else {
            val / 10_f64.powi((frac.len() as i32) - 3)
        }
    } else {
        0.0
    };
    Some(mins * 60_000.0 + secs * 1000.0 + ms)
}

fn parse_word_tokens(raw: &str, line_start: f64) -> (String, Option<Vec<LyricWord>>) {
    if !raw.contains('<') {
        return (raw.trim().to_string(), None);
    }
    let mut words: Vec<LyricWord> = Vec::new();
    let mut plain = String::new();
    let mut rest = raw;
    while let Some(lt) = rest.find('<') {
        let before = &rest[..lt];
        if !before.is_empty() && words.is_empty() {
            plain.push_str(before);
        }
        let after_lt = &rest[lt + 1..];
        let Some(gt) = after_lt.find('>') else {
            plain.push_str(&rest[lt..]);
            break;
        };
        let tag = &after_lt[..gt];
        let after_gt = &after_lt[gt + 1..];
        let next_lt = after_gt.find('<').unwrap_or(after_gt.len());
        let wtext = &after_gt[..next_lt];
        if let Some(ts) = parse_ts_ms(tag) {
            if let Some(prev) = words.last_mut() {
                if prev.end <= prev.start {
                    prev.end = ts;
                }
            }
            if !wtext.is_empty() {
                words.push(LyricWord {
                    text: wtext.to_string(),
                    start: ts,
                    end: ts,
                });
                plain.push_str(wtext);
            }
        } else {
            plain.push_str(wtext);
        }
        rest = &after_gt[next_lt..];
    }
    if let Some(last) = words.last_mut() {
        if last.end <= last.start {
            last.end = last.start + 400.0;
        }
    }
    if words.is_empty() {
        (raw.trim().to_string(), None)
    } else {
        let _ = line_start;
        (plain.trim().to_string(), Some(words))
    }
}

fn parse_lrc_lines(raw: &str, duration_ms: f64) -> Vec<LyricLine> {
    let mut raw_entries: Vec<(f64, String, Option<Vec<LyricWord>>)> = Vec::new();
    for line in raw.lines() {
        let mut s = line.trim();
        let mut times: Vec<f64> = Vec::new();
        while s.starts_with('[') {
            if let Some(end_b) = s.find(']') {
                let tag = &s[1..end_b];
                if let Some(ms) = parse_ts_ms(tag) {
                    times.push(ms);
                    s = s[end_b + 1..].trim();
                    continue;
                }
            }
            break;
        }
        if times.is_empty() {
            continue;
        }
        for t in times {
            let (plain, words) = parse_word_tokens(s, t);
            if !plain.is_empty() {
                raw_entries.push((t, plain, words));
            }
        }
    }

    raw_entries.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut lines: Vec<LyricLine> = Vec::new();
    for (time, text, words) in raw_entries {
        if let Some(prev) = lines.last_mut() {
            if (prev.time - time).abs() < 15.0 {
                if prev.translation.is_empty() && prev.text != text {
                    prev.translation = text;
                }
                continue;
            }
        }
        lines.push(LyricLine {
            time,
            end: time + 5000.0,
            text,
            translation: String::new(),
            words,
        });
    }

    for i in 0..lines.len() {
        let next_t = if i + 1 < lines.len() {
            lines[i + 1].time
        } else if duration_ms > lines[i].time {
            duration_ms
        } else {
            lines[i].time + 5000.0
        };
        lines[i].end = next_t.max(lines[i].time + 200.0);
    }
    lines
}

fn find_active_line(lines: &[LyricLine], pos_ms: f64) -> isize {
    if lines.is_empty() {
        return -1;
    }
    let mut idx: isize = -1;
    for (i, l) in lines.iter().enumerate() {
        if l.time <= pos_ms + 80.0 {
            idx = i as isize;
        } else {
            break;
        }
    }
    idx
}

fn build_state_payload(
    player: &Arc<PlayerState>,
    settings: &Arc<AppSettings>,
    state: &DesktopWindowsState,
) -> (Value, String, isize) {
    let snap = player.snapshot();
    let track = snap.get("track").cloned().unwrap_or(Value::Null);
    let track_id = track
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let pos = snap.get("position_ms").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let dur = snap.get("duration_ms").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let playing = snap.get("state").and_then(|v| v.as_str()) == Some("playing");

    let double_line = settings.get_bool("desktop_lyrics_double_line", true);
    let show_translation = settings.get_bool("desktop_lyrics_show_translation", true);
    let word_by_word = settings.get_bool("desktop_lyrics_word_by_word", true);
    let font_size = settings.get_f64("desktop_lyrics_font_size", 40.0);
    let opacity = settings.get_f64("desktop_lyrics_opacity", 100.0);
    let locked = settings.get_bool("desktop_lyrics_locked", false);
    let align = settings.get_str("desktop_lyrics_align", "left");
    let theme = settings.get_str("theme", "system");
    let is_dark = theme != "light";
    let ui_font = settings.get_str("ui_font", "");
    let lyrics_font = settings.get_str("lyrics_font", "");
    let jp_font = settings.get_str("lyrics_jp_font", "");

    let raw_lyrics = track
        .get("lyrics")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let lines = parse_lrc_lines(raw_lyrics, dur);
    let line_idx = find_active_line(&lines, pos);

    let mut items: Vec<Value> = Vec::new();
    if !track_id.is_empty() && line_idx >= 0 && (line_idx as usize) < lines.len() {
        let idx = line_idx as usize;
        let line = &lines[idx];
        let words_val = line.words.as_ref().map(|ws| {
            Value::Array(
                ws.iter()
                    .map(|w| json!({ "text": w.text, "start": w.start, "end": w.end }))
                    .collect(),
            )
        });
        items.push(json!({
            "role": "primary",
            "kind": "line",
            "text": line.text,
            "words": words_val,
            "start": line.time,
            "end": line.end,
        }));
        if double_line {
            if show_translation && !line.translation.is_empty() {
                items.push(json!({
                    "role": "secondary",
                    "kind": "translation",
                    "text": line.translation,
                    "words": Value::Null,
                    "start": line.time,
                    "end": line.end,
                }));
            } else if idx + 1 < lines.len() {
                let nxt = &lines[idx + 1];
                items.push(json!({
                    "role": "secondary",
                    "kind": "next",
                    "text": nxt.text,
                    "words": Value::Null,
                    "start": nxt.time,
                    "end": nxt.end,
                }));
            }
        }
    } else if !track_id.is_empty() {
        let title = track.get("title").and_then(|v| v.as_str()).unwrap_or("");
        let artist = track.get("artist").and_then(|v| v.as_str()).unwrap_or("");
        let label = if artist.is_empty() {
            title.to_string()
        } else {
            format!("{title} — {artist}")
        };
        items.push(json!({
            "role": "primary",
            "kind": "empty",
            "text": label,
            "words": Value::Null,
            "start": 0.0,
            "end": 0.0,
        }));
    }

    let palette = state.palette.lock().unwrap().clone();
    let mut payload = json!({
        "config": {
            "fontSize": font_size,
            "lyricsFontFamily": lyrics_font,
            "uiFontFamily": ui_font,
            "jpFontFamily": jp_font,
            "align": align,
            "doubleLine": double_line,
            "showTranslation": show_translation,
            "wordByWord": word_by_word,
            "opacity": opacity,
            "locked": locked,
            "isDark": is_dark,
        },
        "track": if track_id.is_empty() { Value::Null } else { track },
        "position": pos,
        "playing": playing,
        "items": items,
    });
    if let Some(p) = palette {
        payload["palette"] = p;
    }
    (payload, track_id, line_idx)
}

pub fn push_desktop_lyrics_state<R: Runtime>(
    app: &AppHandle<R>,
    player: &Arc<PlayerState>,
    settings: &Arc<AppSettings>,
    state: &DesktopWindowsState,
) {
    if app.get_webview_window("desktop_lyrics").is_none() {
        return;
    }
    let (payload, track_id, line_idx) = build_state_payload(player, settings, state);
    *state.last_line.lock().unwrap() = (track_id, line_idx);
    let _ = app.emit("desktop_lyrics:state", payload);
}

pub fn push_desktop_lyrics_position<R: Runtime>(
    app: &AppHandle<R>,
    player: &Arc<PlayerState>,
    settings: &Arc<AppSettings>,
    state: &DesktopWindowsState,
) {
    if app.get_webview_window("desktop_lyrics").is_none() {
        return;
    }
    let (payload, track_id, line_idx) = build_state_payload(player, settings, state);
    let mut last = state.last_line.lock().unwrap();
    if last.0 == track_id && last.1 == line_idx {
        let pos = payload.get("position").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let playing = payload.get("playing").and_then(|v| v.as_bool()).unwrap_or(false);
        let _ = app.emit(
            "desktop_lyrics:state",
            json!({
                "type": "position",
                "position": pos,
                "playing": playing,
            }),
        );
    } else {
        *last = (track_id, line_idx);
        let _ = app.emit("desktop_lyrics:state", payload);
    }
}

pub fn handle_desktop_lyrics_command<R: Runtime>(
    app: &AppHandle<R>,
    db: &Arc<LibraryDb>,
    player: &Arc<PlayerState>,
    settings: &Arc<AppSettings>,
    state: &DesktopWindowsState,
    cmd: &str,
) {
    if cmd == "prev" {
        player.prev_track(app, db);
    } else if cmd == "next" {
        player.next_track(app, db, false);
    } else if cmd == "toggle" {
        let playing = player.snapshot().get("state").and_then(|v| v.as_str()) == Some("playing");
        if playing {
            player.pause(app);
        } else {
            player.play(app, db);
        }
    } else if cmd == "close" {
        settings.set("desktop_lyrics", json!(false));
        sync_desktop_lyrics_window(app, player, settings, state);
        emit_bridge(app, "settings_changed", json!(serde_json::to_string(&settings.all()).unwrap_or_else(|_| "{}".to_string())));
    } else if cmd == "lock" {
        let locked = !settings.get_bool("desktop_lyrics_locked", false);
        settings.set("desktop_lyrics_locked", json!(locked));
        sync_desktop_lyrics_window(app, player, settings, state);
        emit_bridge(app, "settings_changed", json!(serde_json::to_string(&settings.all()).unwrap_or_else(|_| "{}".to_string())));
    } else if let Some(val_str) = cmd.strip_prefix("font_size:") {
        if let Ok(fs) = val_str.trim().parse::<f64>() {
            settings.set("desktop_lyrics_font_size", json!(fs.clamp(24.0, 72.0)));
            push_desktop_lyrics_state(app, player, settings, state);
            emit_bridge(app, "settings_changed", json!(serde_json::to_string(&settings.all()).unwrap_or_else(|_| "{}".to_string())));
        }
    } else if let Some(align) = cmd.strip_prefix("align:") {
        let a = align.trim();
        if matches!(a, "left" | "center" | "right") {
            settings.set("desktop_lyrics_align", json!(a));
            push_desktop_lyrics_state(app, player, settings, state);
            emit_bridge(app, "settings_changed", json!(serde_json::to_string(&settings.all()).unwrap_or_else(|_| "{}".to_string())));
        }
    } else if cmd == "settings" {
        if let Some(main_win) = app.get_webview_window("main") {
            let _ = main_win.show();
            let _ = main_win.set_focus();
        }
        emit_bridge(app, "navigate", json!("settings"));
    }
}
