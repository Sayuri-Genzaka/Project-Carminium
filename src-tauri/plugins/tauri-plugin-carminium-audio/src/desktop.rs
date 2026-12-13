use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Cursor, Read, Seek};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rodio::{Decoder, OutputStream, Sink, Source};
use serde::de::DeserializeOwned;
use souvlaki::{
    MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig,
    SeekDirection,
};
use tauri::{ipc::Channel, plugin::PluginApi, AppHandle, Runtime};

use crate::models::*;

enum AudioCmd {
    SetChannel(Channel<NativeAudioEvent>),
    /// Immediately silence current playback while a new track loads asynchronously.
    PreparePlay {
        track_id: String,
    },
    /// Start playing an already-opened/decoded source if `gen` still matches `play_gen`.
    StartLoaded {
        gen: u64,
        req: PlayRequest,
        source: Box<dyn Source<Item = i16> + Send>,
        base_position_ms: f64,
        duration_ms: f64,
        seekable_in_sink: bool,
    },
    LoadFailed {
        gen: u64,
        track_id: String,
        message: String,
    },
    Pause,
    Resume,
    Stop,
    Seek(f64),
    SetVolume(f32),
    SetRate(f32),
    UpdateMetadata(TrackMetadata),
}

type MainThreadRunner = Arc<dyn Fn(Box<dyn FnOnce() + Send>) + Send + Sync>;

#[cfg(target_os = "macos")]
unsafe fn set_macos_artwork_sync(path: &str) {
    use block::ConcreteBlock;
    use core_graphics::geometry::CGSize;
    use objc::{class, msg_send, runtime::Object, sel, sel_impl};

    unsafe extern "C" {
        static MPMediaItemPropertyArtwork: *mut Object;
    }

    let Ok(bytes) = std::fs::read(path) else {
        eprintln!("[desktop-audio] artwork file unreadable: {path}");
        return;
    };
    if bytes.is_empty() {
        return;
    }

    let ns_data: *mut Object = msg_send![
        class!(NSData),
        dataWithBytes: bytes.as_ptr() as *const std::ffi::c_void
        length: bytes.len()
    ];
    if ns_data.is_null() {
        return;
    }

    let image: *mut Object = msg_send![class!(NSImage), alloc];
    let image: *mut Object = msg_send![image, initWithData: ns_data];
    if image.is_null() {
        eprintln!("[desktop-audio] NSImage initWithData failed: {path}");
        return;
    }

    let size: CGSize = msg_send![image, size];
    if size.width <= 0.0 || size.height <= 0.0 {
        let _: () = msg_send![image, release];
        return;
    }

    let img_ptr = image as usize;
    let handler = ConcreteBlock::new(move |_requested: CGSize| -> *mut Object {
        img_ptr as *mut Object
    })
    .copy();

    let artwork: *mut Object = msg_send![class!(MPMediaItemArtwork), alloc];
    let artwork: *mut Object = msg_send![
        artwork,
        initWithBoundsSize: size
        requestHandler: &*handler
    ];
    if artwork.is_null() {
        let _: () = msg_send![image, release];
        return;
    }

    let media_center: *mut Object = msg_send![class!(MPNowPlayingInfoCenter), defaultCenter];
    let prev: *mut Object = msg_send![media_center, nowPlayingInfo];
    let dict: *mut Object = msg_send![class!(NSMutableDictionary), dictionary];
    if !prev.is_null() {
        let _: () = msg_send![dict, addEntriesFromDictionary: prev];
    }
    let _: () = msg_send![dict, setObject: artwork forKey: MPMediaItemPropertyArtwork];
    let _: () = msg_send![media_center, setNowPlayingInfo: dict];
    let _: () = msg_send![artwork, release];
}

fn push_os_metadata_and_playback(
    run_on_main: &MainThreadRunner,
    controls: &Arc<Mutex<Option<MediaControls>>>,
    meta: &TrackMetadata,
    duration_ms: f64,
    playback_state: Option<(&str, f64)>,
) {
    let controls = controls.clone();
    let meta = meta.clone();
    let state_owned = playback_state.map(|(s, p)| (s.to_string(), p));

    run_on_main(Box::new(move || {
        let Ok(mut guard) = controls.lock() else { return };
        let Some(ctrl) = guard.as_mut() else { return };

        let dur = if duration_ms > 0.0 {
            Some(Duration::from_secs_f64(duration_ms / 1000.0))
        } else {
            meta.duration_ms
                .filter(|&d| d > 0.0)
                .map(|d| Duration::from_secs_f64(d / 1000.0))
        };

        #[cfg(target_os = "macos")]
        {
            // Set text metadata synchronously on main thread (cover_url = None to bypass
            // souvlaki's async Queue::global race condition), then attach MPMediaItemArtwork
            // synchronously from NSData before updating playback state.
            let _ = ctrl.set_metadata(MediaMetadata {
                title: if meta.title.is_empty() { None } else { Some(meta.title.as_str()) },
                artist: if meta.artist.is_empty() { None } else { Some(meta.artist.as_str()) },
                album: if meta.album.is_empty() { None } else { Some(meta.album.as_str()) },
                duration: dur,
                cover_url: None,
            });
            if let Some(path) = meta.artwork_path.as_deref() {
                if !path.is_empty() {
                    unsafe { set_macos_artwork_sync(path) };
                }
            }
        }

        #[cfg(not(target_os = "macos"))]
        {
            let cover_url = meta.artwork_path.as_deref().and_then(|p| {
                if p.is_empty() {
                    None
                } else if p.starts_with("file://") || p.starts_with("http://") || p.starts_with("https://") {
                    Some(p.to_string())
                } else {
                    Some(format!("file://{p}"))
                }
            });
            let _ = ctrl.set_metadata(MediaMetadata {
                title: if meta.title.is_empty() { None } else { Some(meta.title.as_str()) },
                artist: if meta.artist.is_empty() { None } else { Some(meta.artist.as_str()) },
                album: if meta.album.is_empty() { None } else { Some(meta.album.as_str()) },
                duration: dur,
                cover_url: cover_url.as_deref(),
            });
        }

        if let Some((state, pos_ms)) = state_owned {
            let prog = Some(MediaPosition(Duration::from_secs_f64(pos_ms.max(0.0) / 1000.0)));
            let playback = match state.as_str() {
                "playing" => MediaPlayback::Playing { progress: prog },
                "paused" => MediaPlayback::Paused { progress: prog },
                _ => MediaPlayback::Stopped,
            };
            let _ = ctrl.set_playback(playback);
        }
    }));
}

fn push_os_playback(
    run_on_main: &MainThreadRunner,
    controls: &Arc<Mutex<Option<MediaControls>>>,
    state: &str,
    position_ms: f64,
) {
    let controls = controls.clone();
    let state = state.to_string();
    run_on_main(Box::new(move || {
        let Ok(mut guard) = controls.lock() else { return };
        let Some(ctrl) = guard.as_mut() else { return };
        let prog = Some(MediaPosition(Duration::from_secs_f64(position_ms.max(0.0) / 1000.0)));
        let playback = match state.as_str() {
            "playing" => MediaPlayback::Playing { progress: prog },
            "paused" => MediaPlayback::Paused { progress: prog },
            _ => MediaPlayback::Stopped,
        };
        let _ = ctrl.set_playback(playback);
    }));
}

trait ReadSeek: Read + Seek + Send + Sync {}
impl<T: Read + Seek + Send + Sync> ReadSeek for T {}

pub fn init<R: Runtime, C: DeserializeOwned>(
    app: &AppHandle<R>,
    _api: PluginApi<R, C>,
) -> crate::Result<CarminiumAudio<R>> {
    let (tx, rx) = mpsc::channel::<AudioCmd>();
    let play_gen = Arc::new(AtomicU64::new(0));
    let shared_channel: Arc<Mutex<Option<Channel<NativeAudioEvent>>>> = Arc::new(Mutex::new(None));
    let os_controls: Arc<Mutex<Option<MediaControls>>> = Arc::new(Mutex::new(None));

    // Initialize OS Media Controls (macOS Control Center / Now Playing / Media Keys,
    // Windows SMTC, Linux MPRIS).
    let config = PlatformConfig {
        dbus_name: "carminium",
        display_name: "Project Carminium",
        hwnd: None,
    };
    match MediaControls::new(config) {
        Ok(mut controls) => {
            let ch_for_cb = shared_channel.clone();
            if let Err(e) = controls.attach(move |event: MediaControlEvent| {
                let remote = match event {
                    MediaControlEvent::Play => Some(("play", None)),
                    MediaControlEvent::Pause => Some(("pause", None)),
                    MediaControlEvent::Toggle => Some(("toggle", None)),
                    MediaControlEvent::Next => Some(("next", None)),
                    MediaControlEvent::Previous => Some(("prev", None)),
                    MediaControlEvent::Stop => Some(("stop", None)),
                    MediaControlEvent::SetPosition(MediaPosition(dur)) => {
                        Some(("seek", Some(dur.as_secs_f64() * 1000.0)))
                    }
                    MediaControlEvent::SeekBy(dir, dur) => {
                        let ms = dur.as_secs_f64() * 1000.0;
                        let signed = match dir {
                            SeekDirection::Forward => ms,
                            SeekDirection::Backward => -ms,
                        };
                        Some(("seek_by", Some(signed)))
                    }
                    _ => None,
                };
                if let Some((action, position_ms)) = remote {
                    if let Ok(guard) = ch_for_cb.lock() {
                        if let Some(ch) = guard.as_ref() {
                            let _ = ch.send(NativeAudioEvent::Remote {
                                action: action.to_string(),
                                position_ms,
                            });
                        }
                    }
                }
            }) {
                eprintln!("[desktop-audio] failed to attach OS media controls: {e:?}");
            } else if let Ok(mut guard) = os_controls.lock() {
                *guard = Some(controls);
            }
        }
        Err(e) => {
            eprintln!("[desktop-audio] failed to initialize OS media controls: {e:?}");
        }
    }

    let app_for_main = app.clone();
    let run_on_main: MainThreadRunner = Arc::new(move |task: Box<dyn FnOnce() + Send>| {
        let _ = app_for_main.run_on_main_thread(task);
    });

    let tx_clone = tx.clone();
    let gen_clone = play_gen.clone();
    let ch_clone = shared_channel.clone();
    let ctrl_clone = os_controls.clone();

    std::thread::Builder::new()
        .name("carminium-desktop-audio".to_string())
        .spawn(move || audio_thread(rx, tx_clone, gen_clone, ch_clone, ctrl_clone, run_on_main))
        .expect("failed to spawn desktop audio thread");

    Ok(CarminiumAudio {
        _app: app.clone(),
        tx: Arc::new(Mutex::new(tx)),
        play_gen,
        _os_controls: os_controls,
    })
}

fn emit_event(ch: &Option<Channel<NativeAudioEvent>>, ev: NativeAudioEvent) {
    if let Some(c) = ch {
        let _ = c.send(ev);
    }
}

fn find_ffmpeg() -> Option<PathBuf> {
    // 1. Project bundled binaries (dev & packaged)
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("ffmpeg"));
            candidates.push(dir.join("../Resources/ffmpeg"));
            candidates.push(dir.join("../Resources/electron/bin/darwin/ffmpeg"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("electron/bin/darwin/ffmpeg"));
        candidates.push(cwd.join("../electron/bin/darwin/ffmpeg"));
    }
    if let Ok(home) = std::env::var("HOME") {
        candidates.push(PathBuf::from(&home).join(".local/bin/ffmpeg"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/ffmpeg"));
    candidates.push(PathBuf::from("/usr/local/bin/ffmpeg"));

    for c in candidates {
        if c.exists() && c.is_file() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if let Ok(meta) = std::fs::metadata(&c) {
                    let mode = meta.permissions().mode();
                    if mode & 0o111 == 0 {
                        let _ = std::fs::set_permissions(&c, std::fs::Permissions::from_mode(mode | 0o755));
                    }
                }
            }
            return Some(c);
        }
    }
    None
}

struct FfmpegStreamSource {
    child: Child,
    stdout: BufReader<ChildStdout>,
    buf: Vec<u8>,
    pos: usize,
    eof: bool,
}

impl FfmpegStreamSource {
    fn refill(&mut self) -> bool {
        if self.eof {
            return false;
        }
        let rem = self.buf.len().saturating_sub(self.pos);
        if rem > 0 {
            self.buf.copy_within(self.pos.., 0);
        }
        self.buf.resize(16384, 0);
        let mut total = rem;
        while total < 2 {
            match self.stdout.read(&mut self.buf[total..]) {
                Ok(0) => {
                    self.eof = true;
                    break;
                }
                Ok(n) => {
                    total += n;
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => {
                    self.eof = true;
                    break;
                }
            }
        }
        self.buf.truncate(total);
        self.pos = 0;
        self.buf.len() >= 2
    }
}

impl Iterator for FfmpegStreamSource {
    type Item = i16;

    fn next(&mut self) -> Option<Self::Item> {
        if self.pos + 2 > self.buf.len() && !self.refill() {
            return None;
        }
        let sample = i16::from_le_bytes([self.buf[self.pos], self.buf[self.pos + 1]]);
        self.pos += 2;
        Some(sample)
    }
}

impl Source for FfmpegStreamSource {
    fn current_frame_len(&self) -> Option<usize> {
        None
    }

    fn channels(&self) -> u16 {
        2
    }

    fn sample_rate(&self) -> u32 {
        44100
    }

    fn total_duration(&self) -> Option<Duration> {
        None
    }

    fn try_seek(&mut self, _pos: Duration) -> Result<(), rodio::source::SeekError> {
        Err(rodio::source::SeekError::NotSupported {
            underlying_source: "ffmpeg stream",
        })
    }
}

impl Drop for FfmpegStreamSource {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn decode_with_ffmpeg(
    input_path: &str,
    headers: &HashMap<String, String>,
    seek_ms: f64,
) -> Result<Box<dyn Source<Item = i16> + Send>, String> {
    let ffmpeg = find_ffmpeg().ok_or_else(|| "ffmpeg not found for fallback decode".to_string())?;
    let mut cmd = Command::new(&ffmpeg);
    cmd.arg("-hide_banner").arg("-loglevel").arg("error");

    if !headers.is_empty() && (input_path.starts_with("http://") || input_path.starts_with("https://")) {
        let mut hdr = String::new();
        for (k, v) in headers {
            hdr.push_str(&format!("{k}: {v}\r\n"));
        }
        cmd.arg("-headers").arg(hdr);
    }
    if seek_ms > 0.0 {
        cmd.arg("-ss").arg(format!("{:.3}", seek_ms / 1000.0));
    }
    cmd.arg("-i")
        .arg(input_path)
        .args(["-vn", "-acodec", "pcm_s16le", "-ar", "44100", "-ac", "2", "-f", "s16le", "pipe:1"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("ffmpeg ({}) spawn failed: {e}", ffmpeg.display()))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "ffmpeg stdout unavailable".to_string())?;

    let mut src = FfmpegStreamSource {
        child,
        stdout: BufReader::with_capacity(65536, stdout),
        buf: Vec::with_capacity(16384),
        pos: 0,
        eof: false,
    };

    if !src.refill() {
        let mut err_msg = String::new();
        if let Some(mut stderr) = src.child.stderr.take() {
            let _ = stderr.read_to_string(&mut err_msg);
        }
        let _ = src.child.wait();
        return Err(format!("ffmpeg decode failed: {}", err_msg.trim()));
    }

    Ok(Box::new(src))
}

fn resolve_local_path(url: &str) -> Option<String> {
    if let Some(raw_path) = url.strip_prefix("file://") {
        let decoded = urlencoding::decode(raw_path)
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| raw_path.to_string());
        Some(decoded)
    } else if !url.starts_with("http://") && !url.starts_with("https://") {
        Some(url.to_string())
    } else {
        None
    }
}

fn load_audio_source(
    req: &PlayRequest,
    seek_ms: f64,
    force_ffmpeg: bool,
) -> Result<(Box<dyn Source<Item = i16> + Send>, f64, f64, bool), String> {
    let meta_dur = req.metadata.duration_ms.unwrap_or(0.0);

    let ext_lower = resolve_local_path(&req.url)
        .and_then(|p| Path::new(&p).extension().and_then(|e| e.to_str()).map(|s| s.to_lowercase()))
        .unwrap_or_default();
    let prefer_ffmpeg = force_ffmpeg
        || (find_ffmpeg().is_some()
            && matches!(ext_lower.as_str(), "m4a" | "mp4" | "aac" | "alac" | "wma" | "ape" | "opus"));

    if prefer_ffmpeg {
        let input = resolve_local_path(&req.url).unwrap_or_else(|| req.url.clone());
        let src = decode_with_ffmpeg(&input, &req.headers, seek_ms)?;
        let dur = if meta_dur > 0.0 {
            meta_dur
        } else {
            src.total_duration()
                .map(|d| d.as_secs_f64() * 1000.0 + seek_ms)
                .unwrap_or(0.0)
        };
        return Ok((src, seek_ms, dur, false));
    }

    let reader_res: Result<Box<dyn ReadSeek>, String> = if let Some(local) = resolve_local_path(&req.url) {
        if !Path::new(&local).exists() {
            return Err(format!("Audio file not found: {local}"));
        }
        File::open(&local)
            .map(|f| Box::new(f) as Box<dyn ReadSeek>)
            .map_err(|e| format!("Failed to open {local}: {e}"))
    } else {
        let client = reqwest::blocking::Client::builder()
            .danger_accept_invalid_certs(true)
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| e.to_string())?;
        let mut rb = client.get(&req.url);
        for (k, v) in &req.headers {
            rb = rb.header(k, v);
        }
        rb.send()
            .and_then(|r| r.error_for_status())
            .and_then(|r| r.bytes())
            .map(|b| Box::new(Cursor::new(b.to_vec())) as Box<dyn ReadSeek>)
            .map_err(|e| format!("HTTP fetch failed: {e}"))
    };

    // Guard rodio 0.20's symphonia decoder against panicking on SeekError during init.
    let primary_decoded = reader_res.and_then(|r| {
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
            Decoder::new(BufReader::new(r))
        })) {
            Ok(Ok(dec)) => Ok(dec),
            Ok(Err(e)) => Err(format!("{e}")),
            Err(_) => Err("rodio symphonia decoder panicked during init".to_string()),
        }
    });

    match primary_decoded {
        Ok(dec) => {
            let dur = if meta_dur > 0.0 {
                meta_dur
            } else {
                dec.total_duration()
                    .map(|d| d.as_secs_f64() * 1000.0)
                    .unwrap_or(0.0)
            };
            Ok((Box::new(dec), 0.0, dur, true))
        }
        Err(primary_err) => {
            // Fall back to ffmpeg (handles ALAC, WMA, APE, exotic M4A/MP4 containers, etc.)
            let input = resolve_local_path(&req.url).unwrap_or_else(|| req.url.clone());
            let src = decode_with_ffmpeg(&input, &req.headers, seek_ms)
                .map_err(|ff_err| format!("Decode failed ({primary_err}; fallback: {ff_err})"))?;
            let dur = if meta_dur > 0.0 {
                meta_dur
            } else {
                src.total_duration()
                    .map(|d| d.as_secs_f64() * 1000.0 + seek_ms)
                    .unwrap_or(0.0)
            };
            Ok((src, seek_ms, dur, false))
        }
    }
}

fn spawn_loader(
    tx: Sender<AudioCmd>,
    play_gen: Arc<AtomicU64>,
    gen: u64,
    req: PlayRequest,
    seek_ms: f64,
    force_ffmpeg: bool,
) {
    std::thread::spawn(move || {
        if play_gen.load(Ordering::SeqCst) != gen {
            return;
        }
        match load_audio_source(&req, seek_ms, force_ffmpeg) {
            Ok((source, base_position_ms, duration_ms, seekable_in_sink)) => {
                if play_gen.load(Ordering::SeqCst) != gen {
                    return;
                }
                let _ = tx.send(AudioCmd::StartLoaded {
                    gen,
                    req,
                    source,
                    base_position_ms,
                    duration_ms,
                    seekable_in_sink,
                });
            }
            Err(err) => {
                eprintln!("[desktop-audio] load failed: {err}");
                if play_gen.load(Ordering::SeqCst) == gen {
                    let _ = tx.send(AudioCmd::LoadFailed {
                        gen,
                        track_id: req.metadata.track_id.clone(),
                        message: err,
                    });
                }
            }
        }
    });
}

fn audio_thread(
    rx: Receiver<AudioCmd>,
    tx_self: Sender<AudioCmd>,
    play_gen: Arc<AtomicU64>,
    shared_channel: Arc<Mutex<Option<Channel<NativeAudioEvent>>>>,
    os_controls: Arc<Mutex<Option<MediaControls>>>,
    run_on_main: MainThreadRunner,
) {
    let mut stream_pair = OutputStream::try_default().ok();
    let mut current_sink: Option<Sink> = None;
    let mut event_channel: Option<Channel<NativeAudioEvent>> = None;

    let mut current_req: Option<PlayRequest> = None;
    let mut current_track_id = String::new();
    let mut current_duration_ms: f64 = 0.0;
    let mut base_position_ms: f64 = 0.0;
    let mut seekable_in_sink = true;
    let mut current_volume: f32 = 1.0;
    let mut current_rate: f32 = 1.0;
    let mut is_playing = false;
    let mut is_paused = false;

    loop {
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(cmd) => match cmd {
                AudioCmd::SetChannel(ch) => {
                    if let Ok(mut guard) = shared_channel.lock() {
                        *guard = Some(ch.clone());
                    }
                    event_channel = Some(ch);
                }
                AudioCmd::PreparePlay { track_id } => {
                    if let Some(old) = current_sink.take() {
                        old.stop();
                    }
                    is_playing = false;
                    is_paused = false;
                    base_position_ms = 0.0;
                    current_track_id = track_id;
                }
                AudioCmd::StartLoaded {
                    gen,
                    req,
                    source,
                    base_position_ms: base_pos,
                    duration_ms,
                    seekable_in_sink: can_seek,
                } => {
                    if play_gen.load(Ordering::SeqCst) != gen {
                        continue;
                    }
                    if let Some(old) = current_sink.take() {
                        old.stop();
                    }

                    current_track_id = req.metadata.track_id.clone();
                    current_duration_ms = duration_ms;
                    base_position_ms = base_pos;
                    seekable_in_sink = can_seek;
                    let start_ms = req.start_position_ms.unwrap_or(0.0);
                    let auto_play = req.auto_play.unwrap_or(true);
                    let meta_for_os = req.metadata.clone();
                    current_req = Some(req);

                    if stream_pair.is_none() {
                        stream_pair = OutputStream::try_default().ok();
                    }
                    let Some((_stream, handle)) = stream_pair.as_ref() else {
                        emit_event(
                            &event_channel,
                            NativeAudioEvent::Error {
                                message: "No audio output device available".to_string(),
                                track_id: current_track_id.clone(),
                            },
                        );
                        continue;
                    };

                    let sink = match Sink::try_new(handle) {
                        Ok(s) => s,
                        Err(e) => {
                            emit_event(
                                &event_channel,
                                NativeAudioEvent::Error {
                                    message: format!("Sink creation failed: {e}"),
                                    track_id: current_track_id.clone(),
                                },
                            );
                            continue;
                        }
                    };

                    sink.set_volume(current_volume);
                    sink.set_speed(current_rate);
                    sink.append(source);

                    if start_ms > 0.0 && base_pos <= 0.0 && can_seek {
                        let _ = sink.try_seek(Duration::from_secs_f64(start_ms / 1000.0));
                    }

                    if !auto_play {
                        sink.pause();
                        is_playing = false;
                        is_paused = true;
                        push_os_metadata_and_playback(
                            &run_on_main,
                            &os_controls,
                            &meta_for_os,
                            duration_ms,
                            Some(("paused", start_ms.max(base_pos))),
                        );
                        emit_event(
                            &event_channel,
                            NativeAudioEvent::State {
                                status: "paused".to_string(),
                                track_id: current_track_id.clone(),
                            },
                        );
                    } else {
                        is_playing = true;
                        is_paused = false;
                        push_os_metadata_and_playback(
                            &run_on_main,
                            &os_controls,
                            &meta_for_os,
                            duration_ms,
                            Some(("playing", start_ms.max(base_pos))),
                        );
                        emit_event(
                            &event_channel,
                            NativeAudioEvent::State {
                                status: "playing".to_string(),
                                track_id: current_track_id.clone(),
                            },
                        );
                    }

                    current_sink = Some(sink);
                }
                AudioCmd::LoadFailed {
                    gen,
                    track_id,
                    message,
                } => {
                    if play_gen.load(Ordering::SeqCst) != gen {
                        continue;
                    }
                    is_playing = false;
                    is_paused = false;
                    emit_event(
                        &event_channel,
                        NativeAudioEvent::Error {
                            message,
                            track_id: track_id.clone(),
                        },
                    );
                    emit_event(
                        &event_channel,
                        NativeAudioEvent::State {
                            status: "stopped".to_string(),
                            track_id,
                        },
                    );
                }
                AudioCmd::Pause => {
                    if let Some(s) = current_sink.as_ref() {
                        s.pause();
                        is_playing = false;
                        is_paused = true;
                        let pos = base_position_ms + s.get_pos().as_secs_f64() * 1000.0;
                        push_os_playback(&run_on_main, &os_controls, "paused", pos);
                        emit_event(
                            &event_channel,
                            NativeAudioEvent::State {
                                status: "paused".to_string(),
                                track_id: current_track_id.clone(),
                            },
                        );
                    }
                }
                AudioCmd::Resume => {
                    if let Some(s) = current_sink.as_ref() {
                        s.play();
                        is_playing = true;
                        is_paused = false;
                        let pos = base_position_ms + s.get_pos().as_secs_f64() * 1000.0;
                        push_os_playback(&run_on_main, &os_controls, "playing", pos);
                        emit_event(
                            &event_channel,
                            NativeAudioEvent::State {
                                status: "playing".to_string(),
                                track_id: current_track_id.clone(),
                            },
                        );
                    }
                }
                AudioCmd::Stop => {
                    if let Some(s) = current_sink.take() {
                        s.stop();
                    }
                    is_playing = false;
                    is_paused = false;
                    base_position_ms = 0.0;
                    push_os_playback(&run_on_main, &os_controls, "stopped", 0.0);
                    emit_event(
                        &event_channel,
                        NativeAudioEvent::State {
                            status: "stopped".to_string(),
                            track_id: current_track_id.clone(),
                        },
                    );
                }
                AudioCmd::Seek(pos_ms) => {
                    let clamped = pos_ms.max(0.0);
                    let mut seek_ok = false;
                    if seekable_in_sink {
                        if let Some(s) = current_sink.as_ref() {
                            if s.try_seek(Duration::from_secs_f64(clamped / 1000.0)).is_ok() {
                                base_position_ms = 0.0;
                                seek_ok = true;
                                let pos = s.get_pos().as_secs_f64() * 1000.0;
                                push_os_playback(
                                    &run_on_main,
                                    &os_controls,
                                    if is_playing { "playing" } else { "paused" },
                                    pos,
                                );
                                emit_event(
                                    &event_channel,
                                    NativeAudioEvent::Tick {
                                        position_ms: pos,
                                        duration_ms: current_duration_ms,
                                        status: if is_playing { "playing" } else { "paused" }.to_string(),
                                        rate: current_rate as f64,
                                        track_id: current_track_id.clone(),
                                    },
                                );
                            }
                        }
                    }
                    // If rodio try_seek failed (e.g. non-seekable MP4/VBR or ffmpeg stream), re-open at target offset via ffmpeg
                    if !seek_ok {
                        if let Some(mut req) = current_req.clone() {
                            let new_gen = play_gen.fetch_add(1, Ordering::SeqCst) + 1;
                            req.start_position_ms = Some(clamped);
                            req.auto_play = Some(is_playing);
                            if let Some(old) = current_sink.take() {
                                old.stop();
                            }
                            spawn_loader(
                                tx_self.clone(),
                                play_gen.clone(),
                                new_gen,
                                req,
                                clamped,
                                true,
                            );
                        }
                    }
                }
                AudioCmd::SetVolume(vol) => {
                    current_volume = vol.clamp(0.0, 1.0);
                    if let Some(s) = current_sink.as_ref() {
                        s.set_volume(current_volume);
                    }
                }
                AudioCmd::SetRate(rate) => {
                    current_rate = rate.clamp(0.25, 4.0);
                    if let Some(s) = current_sink.as_ref() {
                        s.set_speed(current_rate);
                    }
                }
                AudioCmd::UpdateMetadata(meta) => {
                    push_os_metadata_and_playback(&run_on_main, &os_controls, &meta, current_duration_ms, None);
                }
            },
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }

        if let Some(s) = current_sink.as_ref() {
            if is_playing && s.empty() {
                is_playing = false;
                is_paused = false;
                current_sink = None;
                emit_event(
                    &event_channel,
                    NativeAudioEvent::Ended {
                        track_id: current_track_id.clone(),
                    },
                );
            } else if is_playing && !is_paused {
                let pos_ms = base_position_ms + s.get_pos().as_secs_f64() * 1000.0;
                emit_event(
                    &event_channel,
                    NativeAudioEvent::Tick {
                        position_ms: pos_ms,
                        duration_ms: current_duration_ms,
                        status: "playing".to_string(),
                        rate: current_rate as f64,
                        track_id: current_track_id.clone(),
                    },
                );
            }
        }
    }
}

pub struct CarminiumAudio<R: Runtime> {
    _app: AppHandle<R>,
    tx: Arc<Mutex<Sender<AudioCmd>>>,
    play_gen: Arc<AtomicU64>,
    _os_controls: Arc<Mutex<Option<MediaControls>>>,
}

impl<R: Runtime> CarminiumAudio<R> {
    fn send(&self, cmd: AudioCmd) -> crate::Result<()> {
        if let Ok(tx) = self.tx.lock() {
            let _ = tx.send(cmd);
        }
        Ok(())
    }

    pub fn set_event_channel(&self, channel: Channel<NativeAudioEvent>) -> crate::Result<()> {
        self.send(AudioCmd::SetChannel(channel))
    }

    pub fn play(&self, payload: PlayRequest) -> crate::Result<()> {
        let gen = self.play_gen.fetch_add(1, Ordering::SeqCst) + 1;
        let seek_ms = payload.start_position_ms.unwrap_or(0.0);
        let track_id = payload.metadata.track_id.clone();
        if let Ok(tx) = self.tx.lock() {
            let _ = tx.send(AudioCmd::PreparePlay { track_id });
            spawn_loader(tx.clone(), self.play_gen.clone(), gen, payload, seek_ms, false);
        }
        Ok(())
    }

    pub fn pause(&self) -> crate::Result<()> {
        self.send(AudioCmd::Pause)
    }

    pub fn resume(&self) -> crate::Result<()> {
        self.send(AudioCmd::Resume)
    }

    pub fn stop(&self) -> crate::Result<()> {
        self.play_gen.fetch_add(1, Ordering::SeqCst);
        self.send(AudioCmd::Stop)
    }

    pub fn seek(&self, position_ms: f64) -> crate::Result<()> {
        self.send(AudioCmd::Seek(position_ms))
    }

    pub fn set_volume(&self, level: f32) -> crate::Result<()> {
        self.send(AudioCmd::SetVolume(level))
    }

    pub fn set_rate(&self, rate: f32) -> crate::Result<()> {
        self.send(AudioCmd::SetRate(rate))
    }

    pub fn update_metadata(&self, metadata: TrackMetadata) -> crate::Result<()> {
        self.send(AudioCmd::UpdateMetadata(metadata))
    }

    pub fn open_airplay(&self) -> crate::Result<()> {
        Ok(())
    }

    pub async fn pick_audio_files(
        &self,
        _destination_dir: String,
    ) -> crate::Result<PickFilesResponse> {
        let picked = rfd::AsyncFileDialog::new().pick_folder().await;
        match picked {
            Some(folder) => Ok(PickFilesResponse {
                copied_paths: Vec::new(),
                imported_dir: Some(folder.path().to_string_lossy().to_string()),
                canceled: false,
            }),
            None => Ok(PickFilesResponse {
                copied_paths: Vec::new(),
                imported_dir: None,
                canceled: true,
            }),
        }
    }

    pub async fn http_fetch(
        &self,
        _payload: HttpFetchRequest,
    ) -> crate::Result<HttpFetchResponse> {
        Ok(HttpFetchResponse {
            status: 0,
            body: String::new(),
            error: Some("desktop_unavailable".to_string()),
        })
    }

    pub async fn get_diagnostics(&self) -> crate::Result<AudioDiagnosticsResponse> {
        let ff = find_ffmpeg()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| "not found".to_string());
        Ok(AudioDiagnosticsResponse {
            text: format!("Desktop CoreAudio (rodio + symphonia, ffmpeg fallback: {ff})."),
        })
    }

    pub async fn scan_device_music(&self) -> crate::Result<ScanDeviceMusicResponse> {
        let mut dirs = Vec::new();
        if let Ok(home) = std::env::var("HOME") {
            let music = PathBuf::from(home).join("Music");
            if music.exists() {
                dirs.push(music.to_string_lossy().to_string());
            }
        }
        Ok(ScanDeviceMusicResponse {
            music_dirs: dirs,
            permission_granted: true,
        })
    }

    pub async fn get_system_accent_color(&self) -> crate::Result<SystemAccentColorResponse> {
        #[cfg(target_os = "macos")]
        {
            let rgb = Command::new("defaults")
                .args(["read", "-g", "AppleAccentColor"])
                .output()
                .ok()
                .filter(|o| o.status.success())
                .and_then(|o| String::from_utf8_lossy(&o.stdout).trim().parse::<i32>().ok())
                .map(|code| match code {
                    -1 => [142, 142, 147], // Graphite
                    0 => [255, 59, 48],    // Red
                    1 => [255, 149, 0],    // Orange
                    2 => [255, 204, 0],    // Yellow
                    3 => [52, 199, 89],    // Green
                    4 => [0, 122, 255],    // Blue
                    5 => [175, 82, 222],   // Purple
                    6 => [255, 45, 85],    // Pink
                    _ => [0, 122, 255],
                })
                .unwrap_or([0, 122, 255]);
            return Ok(SystemAccentColorResponse { rgb: Some(rgb) });
        }
        #[cfg(not(target_os = "macos"))]
        {
            Ok(SystemAccentColorResponse { rgb: None })
        }
    }
}
