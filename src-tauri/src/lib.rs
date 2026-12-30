mod observability;
mod data;
mod classifier;
mod live;
mod burnin;
mod phenotype;
mod recipe;
mod updates;
// Science modules — compiled so their invariants/tests are enforced, but not
// yet wired into any runtime command path (Phase 3 work).
mod invariant;
mod openpom;
mod validations;

// Streaming output (Phase 2.1): local TCP server emitting normalized
// per-channel readings ([0,1] + clipping flags) for OPU/robot consumers.
mod streaming;

use data::{
    count_numeric_fields, parse_osm_line, recordings_dir, now_secs, CsvRecorder, SessionIndex,
    SessionRecord, SampleValidator, MAX_CHANNELS,
};
use data::osmell::{
    phase_color, phase_instruction, phase_label,
    OsmellRecorder, PhaseSnapshot,
};

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager, State};
use std::thread;
use tokio::sync::mpsc;
use tokio::io::AsyncReadExt;

use crate::observability::audit_rig;

use opensmell::{
    AdaptiveAnomalyDetector, FailSafeSystem, LabelingSystem, PoisoningDetector,
    DetectionResult, AccuracyImprovement, DetectorState, LabelingStats,
    FailSafeResult, LabelRecord, SensorHealthConfig,
    protocol::{OsmProtocol, OsmMessage},
};

/// The bundled no-hardware recording (SmellNet, MIT — see
/// `examples/playground/NOTICE.md`). It is compiled into the binary so the
/// playground works offline and on a fresh machine.
const PLAYGROUND_SAMPLE_FILE: &str = "playground_smellnet_apple_6.csv";
const PLAYGROUND_SAMPLE_CSV: &str = include_str!("../examples/playground/smellnet_apple_6.csv");

pub struct AppState {
    pub detector: Arc<Mutex<AdaptiveAnomalyDetector>>,
    pub fail_safe: Arc<Mutex<FailSafeSystem>>,
    pub labeling: Arc<Mutex<LabelingSystem>>,
    pub poisoning: Arc<Mutex<PoisoningDetector>>,
    pub serial_connected: Arc<Mutex<bool>>,
    pub serial_port_name: Arc<Mutex<Option<String>>>,
    pub baud_rate: Arc<Mutex<u32>>,
    pub channel_count: Arc<Mutex<usize>>,
    pub current_readings: Arc<Mutex<Vec<Vec<f64>>>>,
    pub session_start: Arc<Mutex<Option<f64>>>,
    pub session_recording: Arc<Mutex<bool>>,
    pub recorder: Arc<Mutex<Option<CsvRecorder>>>,
    pub phase_recorder: Arc<Mutex<Option<OsmellRecorder>>>,
    pub recordings_dir: Arc<Mutex<std::path::PathBuf>>,
    pub session_index: Arc<Mutex<SessionIndex>>,
    pub csv_summaries: Arc<Mutex<std::collections::HashMap<std::path::PathBuf, CsvSummarySnapshot>>>,
    pub wifi_connected: Arc<Mutex<bool>>,
    pub wifi_host: Arc<Mutex<Option<String>>>,
    pub ble_connected: Arc<Mutex<bool>>,
    pub ble_device_address: Arc<Mutex<Option<String>>>,
    pub oled_config: Arc<Mutex<OledConfig>>,
    pub buzzer_config: Arc<Mutex<BuzzerConfig>>,
    pub detection_config: Arc<Mutex<opensmell::DetectionConfig>>,
    /// One host-owned detector per open Vial. A Vial's manifest profile is
    /// applied here, so two Vials can watch the same array with different
    /// persistence, hysteresis, and escalation without changing each other.
    pub vial_detectors: Arc<Mutex<HashMap<String, FailSafeSystem>>>,
    /// Per-Vial wall-clock gates for the dt-aware detector path.
    pub vial_sample_times: Arc<Mutex<HashMap<String, Option<f64>>>>,
    pub last_alert_level: Arc<Mutex<u8>>,
    /// Wall-clock (epoch seconds) of the last reading fed to the detectors, so
    /// the dt-aware fail-safe path scores with the *real* inter-sample gap
    /// instead of a nominal sample period.
    pub last_sample_time: Arc<Mutex<Option<f64>>>,
    pub fleet: Arc<Mutex<Vec<FleetDeviceState>>>,
    pub last_channels: Arc<Mutex<Vec<f64>>>,
    pub live_classifier: Arc<Mutex<opensmell::LiveClassifier>>,
    /// In-flight dataset downloads keyed by filename, so the UI can pause/cancel.
    pub dataset_downloads: Arc<Mutex<std::collections::HashMap<String, Arc<data::dataset_io::DownloadControl>>>>,
    /// Streaming output state (Phase 2.1): TCP listener, port, clients, seq.
    pub streaming: Arc<Mutex<streaming::StreamingState>>,
    /// Shutdown broadcast channel for the streaming listener task.
    pub streaming_shutdown: Arc<Mutex<streaming::StreamingShutdown>>,
}

impl Default for AppState {
    fn default() -> Self {
        let n = 6;
        let rec_dir = recordings_dir();
        Self {
            detector: Arc::new(Mutex::new(AdaptiveAnomalyDetector::new(n, 0.05))),
            fail_safe: Arc::new(Mutex::new(FailSafeSystem::new(n))),
            labeling: Arc::new(Mutex::new(LabelingSystem::new())),
            poisoning: Arc::new(Mutex::new(PoisoningDetector::new(n, SensorHealthConfig::default()))),
            serial_connected: Arc::new(Mutex::new(false)),
            serial_port_name: Arc::new(Mutex::new(None)),
            baud_rate: Arc::new(Mutex::new(data::DEFAULT_BAUD)),
            channel_count: Arc::new(Mutex::new(MAX_CHANNELS)),
            current_readings: Arc::new(Mutex::new(Vec::new())),
            session_start: Arc::new(Mutex::new(None)),
            session_recording: Arc::new(Mutex::new(false)),
            recorder: Arc::new(Mutex::new(None)),
            phase_recorder: Arc::new(Mutex::new(None)),
            recordings_dir: Arc::new(Mutex::new(rec_dir.clone())),
            session_index: Arc::new(Mutex::new(SessionIndex::load(&rec_dir))),
            csv_summaries: Arc::new(Mutex::new(std::collections::HashMap::new())),
            wifi_connected: Arc::new(Mutex::new(false)),
            wifi_host: Arc::new(Mutex::new(None)),
            ble_connected: Arc::new(Mutex::new(false)),
            ble_device_address: Arc::new(Mutex::new(None)),
            oled_config: Arc::new(Mutex::new(OledConfig::default())),
            buzzer_config: Arc::new(Mutex::new(BuzzerConfig::default())),
            detection_config: Arc::new(Mutex::new(opensmell::DetectionConfig::default())),
            vial_detectors: Arc::new(Mutex::new(HashMap::new())),
            vial_sample_times: Arc::new(Mutex::new(HashMap::new())),
            last_alert_level: Arc::new(Mutex::new(0)),
            last_sample_time: Arc::new(Mutex::new(None)),
            fleet: Arc::new(Mutex::new(Vec::new())),
            last_channels: Arc::new(Mutex::new(Vec::new())),
            live_classifier: Arc::new(Mutex::new(opensmell::LiveClassifier::new())),
            dataset_downloads: Arc::new(Mutex::new(std::collections::HashMap::new())),
            streaming: Arc::new(Mutex::new(streaming::StreamingState::default())),
            streaming_shutdown: Arc::new(Mutex::new(streaming::StreamingShutdown::default())),
        }
    }
}

// === Serial ===

#[tauri::command]
fn list_serial_ports() -> Result<Vec<SerialPortInfo>, String> {
    let mut ports = Vec::new();
    if let Ok(serial_ports) = serialport::available_ports() {
        for p in serial_ports {
            // Only surface USB & Bluetooth serial devices — actual connectable
            // e-nose candidates. Onboard legacy UARTs (ttyS* exposed as
            // PciPort/Unknown) are not real devices and just add noise.
            let (kind, desc) = match &p.port_type {
                serialport::SerialPortType::UsbPort(info) => {
                    let board = classify_vid_pid(info.vid, info.pid);
                    let kind = if board == "esp32" {
                        "osmograph-e-nose".to_string()
                    } else if board != "unknown" {
                        board
                    } else {
                        "unknown-usb".to_string()
                    };
                    (kind, info.product.clone().unwrap_or_default())
                }
                serialport::SerialPortType::BluetoothPort => {
                    ("bluetooth".to_string(), String::new())
                }
                _ => continue,
            };
            ports.push(SerialPortInfo {
                name: p.port_name.clone(),
                description: desc,
                kind,
                hw_type: format!("{:?}", p.port_type),
                manufacturer: match &p.port_type {
                    serialport::SerialPortType::UsbPort(info) => {
                        info.manufacturer.clone().unwrap_or_default()
                    }
                    _ => String::new(),
                },
            });
        }
    }
    Ok(ports)
}

#[derive(Serialize, Deserialize)]
pub struct SerialPortInfo {
    pub name: String,
    pub description: String,
    /// Label from classify_vid_pid: "osmograph-e-nose" (recognised ESP32),
    /// or "arduino_uno"/"raspberry_pi_pico"/"unknown-usb".
    pub kind: String,
    pub hw_type: String,
    /// USB manufacturer string (e.g. "Arduino", "wch.cn") — helps label boards
    /// whose VID:PID isn't in the known map, so any controller is identifiable.
    pub manufacturer: String,
}

/// Number of consecutive data lines with the same field count needed before we
/// trust it as the device's real channel layout (10 Hz stream → ~1.2 s).
const DETECT_STABLE: usize = 12;

/// Auto-detects the connected device's channel count from its stream.
///
/// Python parity for *every* controller: our firmware announces `INFO`,... and
/// per-preset firmwares stream exactly their channel count, but a plain Arduino
/// or third-party board that just dumps comma-separated numbers is equally
/// detected from the width of its own stream — the user never has to pick.
#[derive(Default)]
struct ChannelDetector {
    seen: usize,
    last: Option<usize>,
    stable: Option<usize>,
}

impl ChannelDetector {
    fn feed(&mut self, n: usize) -> Option<usize> {
        if self.stable.is_some() {
            return None;
        }
        if self.last == Some(n) {
            self.seen += 1;
            if self.seen >= DETECT_STABLE {
                self.stable = Some(n);
                return Some(n);
            }
        } else {
            self.last = Some(n);
            self.seen = 1;
        }
        None
    }

    /// Best width known so far: the confirmed one, else the latest candidate.
    fn current(&self) -> Option<usize> {
        self.stable.or(self.last)
    }
}

/// Process a single line from a data connection (serial, WiFi, or BLE).
///
/// Matches the Python reader semantics: lenient OSM parsing (drop non-numeric
/// tokens, require >= 3 values), per-sample DataValidator gating, bootloader
/// line detection, and rich INFO/CAL/ERR/PING handling as a desktop extra.
///
/// Channel count is auto-derived from the stream itself (not a user setting):
/// an explicit `INFO` line wins immediately; otherwise the stable width of the
/// data is sniffed and applied. The parsed width then follows the detected
/// count so `serial-data` events carry exactly the channels the device sends.
fn handle_reader_line(
    line: &str,
    protocol: &OsmProtocol,
    expected_channels: usize,
    validator: &mut SampleValidator,
    app: &tauri::AppHandle,
    last_channels: &Arc<Mutex<Vec<f64>>>,
    channel_count: &Arc<Mutex<usize>>,
    detector: &mut ChannelDetector,
) {
    let line = line.trim();
    if line.is_empty() {
        return;
    }

    if SampleValidator::is_bootloader_line(line) {
        let _ = app.emit("bootloader-detected", line.to_string());
    }

    // A complete `.osmell` record is one JSON object per line. Route it to the
    // frontend intact so per-slot QC runs against the locked schema instead of
    // being reconstructed from a numeric channel array. Invalid JSON falls
    // through to the normal OSM / lenient numeric parse below.
    let trimmed = line.trim_start();
    if trimmed.starts_with('{') {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(line) {
            if value.is_object() {
                let _ = app.emit("serial-record", SerialRecordEvent { raw_line: line.to_string() });
                return;
            }
        }
    }

    let now = now_secs();
    let detect_and_publish = |n: usize, source: &str| {
        if (1..=MAX_CHANNELS).contains(&n) {
            if let Ok(mut cc) = channel_count.lock() {
                if *cc != n {
                    *cc = n;
                    let _ = app.emit("serial-auto", SerialAutoEvent {
                        n_channels: n,
                        source: source.to_string(),
                    });
                }
            }
        }
    };

    // Sniff the raw field count so the parsed width matches what the device
    // actually streams (an Arduino sending 3 CSV columns → 3 channels, not 6).
    if let Some(raw_n) = count_numeric_fields(line) {
        if let Some(stable) = detector.feed(raw_n) {
            detect_and_publish(stable, "stream");
        }
    }

    let expected = detector.current().unwrap_or(expected_channels);

    let mut emit_data = |channels: Vec<f64>| {
        if let Some(valid) = validator.validate(&channels) {
            if let Ok(mut last) = last_channels.lock() {
                *last = valid.clone();
            }
            let _ = app.emit("serial-data", SerialDataEvent {
                channels: valid,
                timestamp: now,
                raw_line: line.to_string(),
            });
        }
    };

    match protocol.parse_line(line, now) {
        Ok(OsmMessage::Data { channels, .. }) => {
            emit_data(channels);
        }
        Ok(OsmMessage::Info { device_id, firmware_version, n_sensors }) => {
            detect_and_publish(n_sensors, "info");
            let _ = app.emit("serial-info", SerialInfoEvent {
                device_id,
                firmware_version,
                n_sensors,
            });
        }
        Ok(OsmMessage::Calibration { channel, r0_value }) => {
            let _ = app.emit("serial-cal", SerialCalEvent { channel, r0_value });
        }
        Ok(OsmMessage::Error { code, message }) => {
            let _ = app.emit("serial-error", SerialErrorEvent { code, message });
        }
        Ok(OsmMessage::Kinds { kinds }) => {
            let kinds: Vec<String> = kinds.iter().map(|k| k.as_str().to_string()).collect();
            let _ = app.emit("serial-kinds", SerialKindsEvent { kinds });
        }
        Ok(OsmMessage::Env { temperature, humidity }) => {
            let _ = app.emit("serial-env", SerialEnvEvent { temperature, humidity });
        }
        Ok(OsmMessage::Event { label, sample_index, t_ms }) => {
            // A boundary precedes the sample it annotates, so the frontend can
            // attach it to the next data event rather than interpolating.
            let _ = app.emit("serial-phase-event", SerialPhaseEvent { label, sample_index, t_ms });
        }
        Ok(OsmMessage::Ping) => {}
        Ok(OsmMessage::Unknown(_)) => {
            if let Some(channels) = parse_osm_line(line, expected) {
                emit_data(channels);
            }
        }
        Err(_) => {
            // Strict parse failed; fall back to the Python-style lenient parse.
            if let Some(channels) = parse_osm_line(line, expected) {
                emit_data(channels);
            }
        }
    }
}

#[tauri::command]
fn connect_serial(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    port: String,
    baud_rate: u32,
    n_channels: usize,
) -> Result<String, String> {
    {
        let connected = state.serial_connected.lock().map_err(|e| e.to_string())?;
        if *connected {
            return Err("Already connected. Disconnect first.".to_string());
        }
    }

    let port_handle = serialport::new(&port, baud_rate)
        .timeout(Duration::from_millis(50))
        .open()
        .map_err(|e| {
            let msg = match e.kind() {
                serialport::ErrorKind::Io(std::io::ErrorKind::PermissionDenied) => {
                    "Permission denied. Add your user to the 'dialout' group:\n  sudo usermod -a -G dialout $USER\nThen log out and back in.".to_string()
                }
                serialport::ErrorKind::Io(std::io::ErrorKind::NotFound) => {
                    format!("Port {} not found. Is the device plugged in and in work mode (not bootloader)?", port)
                }
                _ => format!("Failed to open {}: {}", port, e),
            };
            emit_error_dialogue(&app, "Serial connect failed", msg.clone());
            msg
        })?;

    *state.serial_port_name.lock().map_err(|e| e.to_string())? = Some(port.clone());
    *state.baud_rate.lock().map_err(|e| e.to_string())? = baud_rate;
    // `n_channels` of 0 means "auto-detect": don't force a fixed count here —
    // the reader's ChannelDetector refines it from the device's own stream.
    *state.channel_count.lock().map_err(|e| e.to_string())? =
        if n_channels >= 1 { n_channels } else { MAX_CHANNELS };
    *state.serial_connected.lock().map_err(|e| e.to_string())? = true;
    state.current_readings.lock().map_err(|e| e.to_string())?.clear();

    let connected_flag = state.serial_connected.clone();
    let last_channels = state.last_channels.clone();
    let channel_count = state.channel_count.clone();
    let app_handle = app.clone();

    thread::spawn(move || {
        let mut reader = port_handle;
        let protocol = OsmProtocol::new(MAX_CHANNELS);
        let mut validator = SampleValidator::new();
        let mut detector = ChannelDetector::default();
        let mut buffer: Vec<u8> = Vec::with_capacity(1024);
        let mut chunk = [0u8; 512];

        loop {
            if !*connected_flag.lock().unwrap() {
                break;
            }
            match reader.read(&mut chunk) {
                Ok(0) => break, // EOF — port is gone.
                Ok(n) => buffer.extend_from_slice(&chunk[..n]),
                Err(e) => {
                    // A read timeout is NOT a disconnect — it just means the device
                    // paused for a moment (Python's reader treats it the same way:
                    // `if not raw: time.sleep(0.01); continue`). Only break on a real
                    // I/O error (device unplugged, port closed).
                    match e.kind() {
                        std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock => continue,
                        _ => break,
                    }
                }
            }

            // Drain every complete newline-terminated line; keep the trailing
            // partial line in `buffer` so a line split across reads is never lost.
            let mut handled = 0usize;
            while let Some(rel) = buffer[handled..].iter().position(|&b| b == b'\n') {
                let end = handled + rel + 1;
                // NOTE: no system on connect-newline count here. Healthy boards
                // print the ROM banner ("boot mode:..."), match bootloader
                // keywords, then fall silent for ~30 s collecting their
                // baseline — a newline-count heuristic would fire the
                // bootloader diagnosis on every healthy connect. Only the
                // keyword match inside `handle_reader_line` (is_bootloader_line)
                // emits `bootloader-detected`, and the frontend additionally
                // requires a stall well past the baseline window with no valid
                // data received before it offers the re-flash path.
                let line = String::from_utf8_lossy(&buffer[handled..end]);
                handle_reader_line(
                    &line,
                    &protocol,
                    MAX_CHANNELS,
                    &mut validator,
                    &app_handle,
                    &last_channels,
                    &channel_count,
                    &mut detector,
                );
                handled = end;
            }
            if handled > 0 {
                buffer.drain(..handled);
            } else if buffer.len() > 8192 {
                // Guard against unbounded growth from a binary/garble stream with
                // no newlines (e.g. a magstripe-style bootloader dump).
                buffer.drain(..4096);
            }
        }

        *connected_flag.lock().unwrap() = false;
        let _ = app_handle.emit("serial-disconnected", ());
    });

    Ok(format!("Connected to {} at {} baud, {} channels", port, baud_rate, n_channels))
}

/// A complete `.osmell` live record emitted by the Smell Monitor firmware as a
/// single newline-terminated JSON object. Routed straight to the frontend so
/// Osmograph can run per-slot QC against the locked schema rather than
/// reconstructing structure from a numeric channel array.
#[derive(Clone, Serialize)]
struct SerialRecordEvent {
    raw_line: String,
}

#[derive(Clone, Serialize)]
struct SerialDataEvent {
    channels: Vec<f64>,
    timestamp: f64,
    raw_line: String,
}

#[derive(Clone, Serialize)]
struct SerialInfoEvent {
    device_id: String,
    firmware_version: String,
    n_sensors: usize,
}

#[derive(Clone, Serialize)]
struct SerialAutoEvent {
    n_channels: usize,
    source: String,
}

#[derive(Clone, Serialize)]
struct SerialCalEvent {
    channel: usize,
    r0_value: f64,
}

#[derive(Clone, Serialize)]
struct SerialErrorEvent {
    code: i32,
    message: String,
}

#[derive(Clone, Serialize)]
struct SerialKindsEvent {
    kinds: Vec<String>,
}

#[derive(Clone, Serialize)]
struct SerialEnvEvent {
    temperature: f64,
    humidity: f64,
}

#[derive(Clone, Serialize)]
struct SerialPhaseEvent {
    label: String,
    sample_index: i64,
    t_ms: Option<i64>,
}

#[tauri::command]
fn disconnect_serial(state: State<'_, AppState>) -> Result<String, String> {
    *state.serial_connected.lock().map_err(|e| e.to_string())? = false;
    *state.serial_port_name.lock().map_err(|e| e.to_string())? = None;
    Ok("Disconnected".to_string())
}

#[tauri::command]
fn get_serial_status(state: State<AppState>) -> Result<SerialStatus, String> {
    let connected = state.serial_connected.lock().map_err(|e| e.to_string())?;
    let port = state.serial_port_name.lock().map_err(|e| e.to_string())?;
    let baud = state.baud_rate.lock().map_err(|e| e.to_string())?;
    let n_ch = state.channel_count.lock().map_err(|e| e.to_string())?;
    let last = state.last_channels.lock().map_err(|e| e.to_string())?;
    Ok(SerialStatus {
        connected: *connected,
        port: port.clone().unwrap_or_default(),
        baud_rate: *baud,
        channel_count: *n_ch,
        last_channels: last.clone(),
    })
}

#[derive(Serialize, Deserialize)]
pub struct SerialStatus {
    pub connected: bool,
    pub port: String,
    pub baud_rate: u32,
    pub channel_count: usize,
    pub last_channels: Vec<f64>,
}

// === Board detection (mirrors Python `board/detector.py`) ===

#[derive(Serialize, Deserialize, Clone)]
pub struct BoardReport {
    pub board_type: String,
    pub port: String,
    pub vid_pid: String,
    pub serial_number: String,
    pub manufacturer: String,
    pub label: String,
    pub is_known: bool,
}

fn board_label(board_type: &str) -> &'static str {
    match board_type {
        "esp32" => "ESP32",
        "arduino_uno" => "Arduino Uno",
        "raspberry_pi_pico" => "Raspberry Pi Pico",
        "ch340" => "CH340 USB Adapter (board unknown)",
        _ => "Unknown Board",
    }
}

/// Classify a USB serial port by VID:PID (parity with `board/detector.py::VID_PID_MAP`).
///
/// Returns the *board* only where the VID:PID is definitive:
/// - CP2102 / CP2105 → ESP32 dev boards.
/// - 0x303A native USB → ESP32-S2/S3.
/// - 0x2341 → genuine Arduino Uno/Nano.
/// - 0x2E8A → Raspberry Pi Pico.
///
/// CH340 (0x1A86:0x7523) is deliberately ambiguous: it bridges BOTH ESP32 dev
/// boards and Arduino Nano clones, which are electrically incompatible. Calling
/// it "esp32" risks flashing ESP32 firmware at an AVR or erasing a Nano's
/// bootloader. It is returned as `"ch340"` so the UI forces an explicit board
/// confirmation before any flash/erase is allowed.
fn classify_vid_pid(vid: u16, pid: u16) -> String {
    match (vid, pid) {
        (0x10C4, 0xEA60) => "esp32".to_string(), // CP2102
        (0x10C4, 0xEA70) => "esp32".to_string(), // CP2105
        (0x1A86, 0x7523) => "ch340".to_string(), // CH340 — ESP32 dev board OR Arduino Nano clone
        (0x2E8A, 0x0005) => "raspberry_pi_pico".to_string(),
        (0x2341, 0x0043) => "arduino_uno".to_string(),
        (0x2341, 0x0001) => "arduino_uno".to_string(),
        (0x303A, 0x0002) => "esp32".to_string(), // ESP32-S2/S3 (desktop extra)
        (0x303A, 0x1001) => "esp32".to_string(), // ESP32-S3 native USB
        _ => "unknown".to_string(),
    }
}

/// List connected boards, mirroring `BoardDetector.detect()` plus the Rust hint
/// for ESP32-S2/S3 VID 0x303A. Returns one report per USB serial port.
#[tauri::command]
fn detect_board() -> Result<Vec<BoardReport>, String> {
    Ok(serial_port_reports())
}

/// Non-command helper: enumerate USB serial ports into BoardReport structs.
fn serial_port_reports() -> Vec<BoardReport> {
    let mut boards = Vec::new();
    if let Ok(ports) = serialport::available_ports() {
        for p in ports {
            if let serialport::SerialPortType::UsbPort(info) = p.port_type {
                let board_type = classify_vid_pid(info.vid, info.pid);
                boards.push(BoardReport {
                    board_type: board_type.clone(),
                    port: p.port_name,
                    vid_pid: format!("{:04x}:{:04x}", info.vid, info.pid),
                    serial_number: info.serial_number.unwrap_or_default(),
                    manufacturer: info.manufacturer.unwrap_or_default(),
                    is_known: board_type != "unknown",
                    label: board_label(&board_type).to_string(),
                });
            }
        }
    }
    boards
}

/// Build a labelled fleet entry for a serial port, classifying it by VID:PID.
///
/// Only USB & Bluetooth serial devices are returned (connectable e-nose
/// candidates). Onboard legacy UARTs (ttyS* → PciPort/Unknown) are skipped so
/// a scan doesn't flood the fleet with 30+ non-devices. Unknown USB devices are
/// still listed (never hidden) so DIY/indie e-nose builders are not locked out —
/// they're just clearly marked as not-yet-recognised.
fn serial_fleet_entry(index: usize, name: &str, description: &str) -> Option<FleetDeviceState> {
    let mut kind = "unknown-usb".to_string();
    let mut is_recognized = false;
    let mut n_channels = 6usize;
    let mut found = false;

    if let Ok(ports) = serialport::available_ports() {
        for p in ports {
            if p.port_name != name {
                continue;
            }
            found = true;
            match p.port_type {
                serialport::SerialPortType::UsbPort(info) => {
                    let board = classify_vid_pid(info.vid, info.pid);
                    if board == "esp32" {
                        kind = "osmograph-e-nose".to_string();
                        is_recognized = true;
                        n_channels = 6;
                    } else if board != "unknown" {
                        kind = board; // e.g. arduino_uno / raspberry_pi_pico
                        is_recognized = false;
                    } else {
                        kind = "unknown-usb".to_string();
                        is_recognized = false;
                    }
                }
                serialport::SerialPortType::BluetoothPort => {
                    kind = "bluetooth".to_string();
                    is_recognized = false;
                }
                // Onboard PCI/unknown UARTs (ttyS*) are not real connectable
                // devices — filter them out of the fleet scan.
                _ => return None,
            }
            break;
        }
    }

    if !found {
        return None;
    }

    Some(FleetDeviceState {
        id: format!("device-{}", index),
        name: if description.is_empty() {
            format!("Serial /dev {}", name)
        } else {
            description.to_string()
        },
        status: "offline".to_string(),
        port: name.to_string(),
        n_channels,
        firmware_version: "unknown".to_string(),
        uptime_seconds: 0.0,
        ip: String::new(),
        kind,
        is_recognized,
        sensors: default_sensors(n_channels),
    })
}

#[derive(Serialize, Deserialize)]
pub struct FlashToolchain {
    pub platformio: bool,
    pub arduino_cli: bool,
    pub esptool: bool,
    pub message: String,
}

fn command_exists(cmd: &str) -> bool {
    std::process::Command::new(cmd)
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Report which ESP32 flashing toolchains are available on this machine.
#[tauri::command]
fn check_flash_toolchain() -> Result<FlashToolchain, String> {
    let platformio = command_exists("pio");
    let arduino_cli = command_exists("arduino-cli");
    let esptool = command_exists("esptool");
    let message = if platformio {
        "PlatformIO (pio) available".to_string()
    } else if arduino_cli {
        "Arduino CLI available".to_string()
    } else if esptool {
        "esptool available but no compiler toolchain. Install PlatformIO or arduino-cli to rebuild firmware.".to_string()
    } else {
        "No ESP32 toolchain found. Install PlatformIO (pip install platformio) or arduino-cli, then retry.".to_string()
    };
    Ok(FlashToolchain { platformio, arduino_cli, esptool, message })
}

/// Ordered, analog-capable (ADC) GPIO list available on the ESP32 for MOX/MQ
/// sensors. ADC1 (32,33,34,35,36,39) is preferred because it cannot be
/// contended by the WiFi radio; ADC2 (25,26,27,14,12,13) is used once ADC1 is
/// exhausted. The ordering keeps the original 3/4/6-sensor pinouts stable for
/// existing rigs.
fn sensor_pins_for(n_channels: usize) -> Vec<u8> {
    // Ordering is chosen to keep the original 3/4/6-sensor pinouts stable for
    // existing rigs ([32,33,34,35,25,26]), then extends with the remaining
    // ADC1 pins (36,39) before ADC2 (27,14,12,13) so WiFi-heavy configs avoid
    // ADC2 contention where possible.
    const PINS: [u8; 12] = [32, 33, 34, 35, 25, 26, 36, 39, 27, 14, 12, 13];
    PINS[..n_channels.min(PINS.len())].to_vec()
}

/// Arduino Uno / Nano analog pin names (A0–A5) — 6 analog inputs max.
fn avr_pins_for(n_channels: usize) -> Vec<String> {
    const PINS: [&str; 6] = ["A0", "A1", "A2", "A3", "A4", "A5"];
    PINS[..n_channels.min(PINS.len())]
        .iter()
        .map(|s| s.to_string())
        .collect()
}

/// Return the arduino-cli Fully Qualified Board Name for a board type.
fn board_fqbn(board: &str) -> &'static str {
    match board {
        "arduino_uno" => "arduino:avr:uno",
        _ => "esp32:esp32:esp32",
    }
}

/// Return the PlatformIO `[env:*]` settings for a board type.
fn board_pio_env(board: &str) -> String {
    match board {
        "arduino_uno" => "[env:uno]\nplatform = atmelavr\nboard = uno\nframework = arduino\nupload_speed = 115200\n".to_string(),
        _ => "[env:esp32]\nplatform = espressif32\nboard = esp32dev\nframework = arduino\nupload_speed = 921600\n".to_string(),
    }
}

fn channels_for(preset: &str) -> usize {
    match preset {
        "3-sensor-food" | "3-sensor-safety" => 3,
        "4-sensor-food" | "4-sensor-safety" => 4,
        "6-sensor-full" => 6,
        "8-sensor-max" => 8,
        _ => 6,
    }
}

fn run_upload(last: Result<std::process::Output, std::io::Error>, tool: &str, port: &str, preset: &str, n_channels: usize) -> Result<String, String> {
    match last {
        Ok(o) => {
            if o.status.success() {
                Ok(format!("Firmware '{}' flashed to {} ({} channels) via {}", preset, port, n_channels, tool))
            } else {
                let stderr = String::from_utf8_lossy(&o.stderr);
                let stdout = String::from_utf8_lossy(&o.stdout);
                Err(format!("Flash failed ({}): {}{}", tool, stdout, stderr))
            }
        }
        Err(e) => Err(format!("Failed to run {}: {}", tool, e)),
    }
}

/// Create a NEW file at `path` with `contents`, failing (never following a
/// symlink) if anything already exists there. Used for the firmware build
/// scratch so a shared /tmp directory can't redirect the write to a victim
/// file via a pre-seeded symlink.
fn write_new(path: &std::path::Path, contents: &str) -> Result<(), String> {
    use std::io::Write as _;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("Failed to create {}: {}", path.display(), e))
        .and_then(|mut f| {
            f.write_all(contents.as_bytes())
                .map_err(|e| format!("Failed to write {}: {}", path.display(), e))
        })
}

/// Only ever hand esptool a real ESP32-family chip string; anything else is a
/// caller bug that should fail loudly instead of guessing a chip.
fn validate_esp_chip(chip: &str) -> Result<String, String> {
    const ESP32_CHIPS: [&str; 7] =
        ["esp32", "esp32s2", "esp32s3", "esp32c3", "esp32c6", "esp32h2", "esp32p4"];
    if ESP32_CHIPS.contains(&chip) {
        Ok(chip.to_string())
    } else {
        Err(format!("Unsupported ESP chip '{chip}'. Choose one of: {}", ESP32_CHIPS.join(", ")))
    }
}

/// Generate, compile (if possible), and flash the OpenSmell firmware.
///
/// Supports ESP32 (WiFi + TCP OSM + mDNS) and AVR (Arduino Uno/Nano, serial
/// only). Uses PlatformIO if available, else Arduino CLI. Empty
/// `wifi_ssid`/`wifi_password` produce an ESP32 that boots into SoftAP mode.
/// `board` must be `esp32` or `arduino_uno`; it is never guessed from context.
#[tauri::command]
fn flash_firmware(
    port: String,
    preset: String,
    n_channels: usize,
    sensor_pins: Vec<u8>,
    wifi_ssid: String,
    wifi_password: String,
    board: Option<String>,
) -> Result<String, String> {
    // No defaulting: a missing board (older build, hand-invoked call, devtools
    // mutation) must fail loudly instead of guessing ESP32 and flashing ESP32
    // firmware at a CH340-bridged Arduino nano clone.
    let board = board
        .ok_or_else(|| "Board not specified — pick ESP32 or Arduino Uno before flashing.".to_string())?;
    if board != "esp32" && board != "arduino_uno" {
        return Err(format!(
            "Board '{board}' isn't a supported flash target. Choose ESP32 or Arduino Uno."
        ));
    }
    let is_avr = board == "arduino_uno";

    // Reject out-of-range channel requests before any pin array silently caps
    // them: ESP32 supports 12 analog CSVs, AVR 6 (A0-A5). Never flash firmware
    // whose sensor count can contradict what the user asked for.
    let max_channels = if is_avr { 6 } else { 12 };
    let requested_n = if !sensor_pins.is_empty() {
        sensor_pins.len()
    } else if n_channels > 0 {
        n_channels
    } else {
        channels_for(&preset)
    };
    if requested_n > max_channels {
        return Err(format!(
            "Requested {requested_n} channels exceeds the {max_channels} analog inputs available on {board}. Pick a smaller rig preset."
        ));
    }

    // An explicit pin list wins (custom presets). Otherwise derive a board
    // pinout from the requested channel count; the preset name nudges a default.
    let (n_channels, sensor_pins) = if !sensor_pins.is_empty() {
        if is_avr {
            for &p in &sensor_pins {
                if !(100..=105).contains(&p) {
                    return Err(format!(
                        "Invalid Arduino pin code {p}: only the 6 analog inputs A0..A5 are supported on AVR."
                    ));
                }
            }
        }
        (n_channels.max(1), sensor_pins)
    } else {
        let n = if n_channels > 0 { n_channels } else { channels_for(&preset) };
        if is_avr {
            // AVR: cap at 6 analog inputs; convert to pin-name strings.
            let names = avr_pins_for(n);
            // Re-encode the names as numeric placeholders via a dedicated path
            // below — AVR uses a string pin list, so handle it before sketches.
            let mut pins = Vec::with_capacity(names.len());
            for name in names {
                match name.as_str() {
                    "A0" => pins.push(100),
                    "A1" => pins.push(101),
                    "A2" => pins.push(102),
                    "A3" => pins.push(103),
                    "A4" => pins.push(104),
                    _ => pins.push(105),
                }
            }
            (pins.len().max(1), pins)
        } else {
            (n.max(1), sensor_pins_for(n))
        }
    };

    // Per-run, freshly-created scratch dir. A predictable shared path (e.g.
    // /tmp/osmograph_firmware) is writable by other local users who could
    // pre-seed it with symlinks; `fs::write` follows symlinks and would
    // overwrite an arbitrary victim file. PID-scoping plus create_new writes
    // (write_new) make the build site both private and symlink-safe.
    let temp_dir = std::env::temp_dir().join(format!("osmograph_firmware_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&temp_dir);
    let _ = std::fs::create_dir_all(&temp_dir);

    // Pick the firmware source + note the toolchain requirements up front.
    let (sketch, toolchain_hint): (String, String) = if is_avr {
        let names = sensor_pins
            .iter()
            .map(|&p| match p {
                100 => "A0",
                101 => "A1",
                102 => "A2",
                103 => "A3",
                104 => "A4",
                _ => "A5",
            }.to_string())
            .collect::<Vec<_>>();
        let sketch = opensmell::protocol::generate_avr_sketch(&names.iter().map(|s| s.as_str()).collect::<Vec<_>>());
        (sketch, "Install the Arduino AVR core: arduino-cli core install arduino:avr".to_string())
    } else {
        let sketch = opensmell::protocol::generate_arduino_sketch(&sensor_pins, &wifi_ssid, &wifi_password);
        (sketch, "Is the esp32 core installed? Try: arduino-cli core install esp32:esp32".to_string())
    };

    // PlatformIO project layout
    let pio_board = if is_avr { "arduino_uno" } else { "esp32" };
    let pio_dir = temp_dir.join("pio");
    let _ = std::fs::create_dir_all(pio_dir.join("src"));
    write_new(&pio_dir.join("platformio.ini"), &board_pio_env(pio_board))?;
    write_new(&pio_dir.join("src").join("main.cpp"), &sketch)?;

    // Arduino CLI project layout (sketch must live in a folder with its own name)
    let ino_dir = temp_dir.join("osmograph_firmware");
    let _ = std::fs::create_dir_all(&ino_dir);
    write_new(&ino_dir.join("osmograph_firmware.ino"), &sketch)?;

    let fqbn = board_fqbn(pio_board);
    let board_name = if is_avr { "Arduino Uno" } else { "ESP32" };

    if command_exists("pio") {
        let out = std::process::Command::new("pio")
            .args(["run", "-t", "upload", "--upload-port", &port])
            .current_dir(&pio_dir)
            .output();
        return run_upload(out, "PlatformIO", &port, &preset, n_channels);
    }

    if command_exists("arduino-cli") {
        let build_dir = temp_dir.join("build");
        let _ = std::fs::create_dir_all(&build_dir);
        let ino = ino_dir.to_str().ok_or_else(|| "Temp path invalid".to_string())?;
        let out_dir = build_dir.to_str().ok_or_else(|| "Temp path invalid".to_string())?;
        let compile = std::process::Command::new("arduino-cli")
            .args(["compile", "--fqbn", fqbn, "--output-dir", out_dir, ino])
            .output()
            .map_err(|e| format!("Failed to run arduino-cli: {}", e))?;
        if !compile.status.success() {
            let stderr = String::from_utf8_lossy(&compile.stderr);
            return Err(format!("Compile failed for {board_name}. {toolchain_hint}\n{}", stderr));
        }
        let upload = std::process::Command::new("arduino-cli")
            .args(["upload", "-p", &port, "--fqbn", fqbn, ino])
            .output();
        return run_upload(upload, "arduino-cli", &port, &preset, n_channels);
    }

    Err(format!(
        "No {board_name} flashing toolchain found. Install PlatformIO (pip install platformio) or Arduino CLI ({toolchain_hint})."
    ))
}

// === esptool device operations (mirrors Python `board/flasher.py`) ===

fn esptool_cmd() -> String {
    if command_exists("esptool.py") {
        "esptool.py".to_string()
    } else if command_exists("esptool") {
        "esptool".to_string()
    } else {
        "esptool.py".to_string()
    }
}

fn esptool_available() -> bool {
    command_exists("esptool") || command_exists("esptool.py") || command_exists("python3")
}

fn run_esptool(args: &[&str]) -> Result<(bool, String), String> {
    let cmd = esptool_cmd();
    let output = std::process::Command::new(&cmd)
        .args(args)
        .output()
        .map_err(|e| format!("Failed to run esptool ({}): {}", cmd, e))?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    Ok((output.status.success(), text))
}

/// Erase the entire flash of a connected ESP32 (parity: `FlashingService.erase_flash`).
#[tauri::command]
fn erase_flash(port: String, chip: Option<String>) -> Result<String, String> {
    if !esptool_available() {
        return Err("esptool not found. Install with: pip install esptool".to_string());
    }
    let chip = validate_esp_chip(&chip.unwrap_or_else(|| "esp32".to_string()))?;
    match run_esptool(&["--chip", &chip, "--port", &port, "erase_flash"])? {
        (true, _) => Ok(format!("Flash erased on {}", port)),
        (false, out) => Err(format!("Erase failed: {}", out)),
    }
}

/// Read the base MAC address of the connected ESP32 (parity: `FlashingService.read_mac`).
#[tauri::command]
fn read_mac(port: String, chip: Option<String>) -> Result<String, String> {
    if !esptool_available() {
        return Err("esptool not found. Install with: pip install esptool".to_string());
    }
    let chip = validate_esp_chip(&chip.unwrap_or_else(|| "esp32".to_string()))?;
    let (ok, out) = run_esptool(&["--chip", &chip, "--port", &port, "read_mac"])?;
    if !ok {
        return Err(format!("read_mac failed: {}", out));
    }
    for line in out.lines() {
        if line.to_uppercase().contains("MAC") {
            return Ok(line.trim().to_string());
        }
    }
    Err("No MAC line in esptool output".to_string())
}

// === Detection ===

/// Advance the wall-clock gate and return the inter-sample gap `dt_s` elapsed
/// since the previous reading. The first reading has no predecessor, so a fixed
/// reference period is returned and `last_sample_time` becomes defined — this
/// makes the dt-aware detectors cadence-correct on a real stream while keeping
/// callers (and the first sample) well-defined.
fn advance_sample_gate(
    last_sample_time: &mut Option<f64>,
    reference_dt_s: f64,
) -> f64 {
    let now = now_secs();
    let dt_s = match *last_sample_time {
        Some(last) if now > last => (now - last).min(60.0),
        _ => reference_dt_s,
    };
    *last_sample_time = Some(now);
    dt_s.max(1e-4)
}

#[tauri::command]
fn ingest_reading(state: State<AppState>, reading: Vec<f64>) -> Result<DetectionResult, String> {
    {
        let mut readings = state.current_readings.lock().map_err(|e| e.to_string())?;
        readings.push(reading.clone());
        if readings.len() > 10000 { readings.remove(0); }
    }
    let detector = state.detector.lock().map_err(|e| e.to_string())?;
    detector.detect(&reading).map_err(|e| e.to_string())
}

#[tauri::command]
fn ingest_reading_with_failsafe(
    state: State<AppState>,
    app: tauri::AppHandle,
    reading: Vec<f64>,
) -> Result<FailSafeResult, String> {
    {
        let mut readings = state.current_readings.lock().map_err(|e| e.to_string())?;
        readings.push(reading.clone());
        if readings.len() > 10000 { readings.remove(0); }
    }

    // Sole recorder feed point: live (serial/WiFi) and demo samples all converge
    // here through the frontend, so the phase/.osmell and CSV recorders see both.
    {
        let mut rec = state.recorder.lock().map_err(|e| e.to_string())?;
        if let Some(r) = rec.as_mut() {
            r.write_sample(&reading);
        }
    }
    {
        let mut rec = state.phase_recorder.lock().map_err(|e| e.to_string())?;
        if let Some(r) = rec.as_mut() {
            r.write_sample(&reading);
        }
    }

    {
        let mut poisoning = state.poisoning.lock().map_err(|e| e.to_string())?;
        for (ch, &val) in reading.iter().enumerate() {
            let _ = poisoning.update_channel(ch, &[val]);
        }
    }

    // Live classifier feed (mirrors `RealtimeClassifier.add_sample`): every
    // validated sample enters the rolling window; a prediction is emitted once
    // the buffer fills (and periodically while streams continue).
    {
        let mut live = state.live_classifier.lock().map_err(|e| e.to_string())?;
        if live.add_sample(&reading).is_some() {
            let snapshot = live.snapshot();
            let _ = app.emit("live-classification", snapshot);
        }
    }

    let mut fail_safe = state.fail_safe.lock().map_err(|e| e.to_string())?;
    // Score with the real wall-clock gap so a jittery/irregular serial stream
    // (or a demo replayed at a different rate) is treated at its true cadence.
    let dt_s = advance_sample_gate(
        &mut *state.last_sample_time.lock().map_err(|e| e.to_string())?,
        fail_safe.sample_period_s(),
    );
    let result = fail_safe.detect_with_dt(&reading, dt_s).map_err(|e| e.to_string())?;

    // Escalation emits a buzzer-alert event (level 1 warning / 2 critical /
    // 3 emergency) carrying the operator's programmed pattern, volume and
    // frequency, so the frontend can trigger the alert mechanism. Emitted once
    // per level change to avoid flooding at stream rate.
    if result.alert_level > 0 && result.alert_level != *state.last_alert_level.lock().map_err(|e| e.to_string())? {
        let buzzer = state.buzzer_config.lock().map_err(|e| e.to_string())?;
        let pattern = match result.alert_level {
            1 => buzzer.warning_pattern.clone(),
            2 => buzzer.critical_pattern.clone(),
            _ => buzzer.emergency_pattern.clone(),
        };
        let _ = app.emit(
            "buzzer-alert",
            BuzzerAlertEvent {
                alert_level: result.alert_level,
                alert_name: result.alert_name.clone(),
                consecutive_anomalies: result.consecutive_anomalies,
                pattern,
                volume: buzzer.volume,
                frequency_hz: buzzer.frequency_hz,
            },
        );
        *state.last_alert_level.lock().map_err(|e| e.to_string())? = result.alert_level;
    }
    // Escalation down to normal clears the armed alert.
    if result.alert_level == 0 {
        let mut armed = state.last_alert_level.lock().map_err(|e| e.to_string())?;
        if *armed != 0 {
            *armed = 0;
            let _ = app.emit("buzzer-alert-clear", ());
        }
    }

    // Broadcast the reading to all connected streaming clients (OPU, robots,
    // any real-time consumer). This runs on every sample so external systems
    // see the same live data the desktop app visualizes.
    {
        let t_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_millis() as u64;
        let mut streaming = state.streaming.lock().map_err(|e| e.to_string())?;
        let clipped: Vec<bool> = reading.iter().map(|&v| v >= 4095.0).collect(); // 12-bit ADC rail
        streaming::broadcast_reading(&mut *streaming, &reading, &clipped, t_ms, 10.0);
    }

    Ok(result)
}

// === Streaming output (Phase 2.1) ===

/// Start the TCP streaming listener on the given port. All live readings are
/// broadcast as newline-delimited JSON to connected clients.
#[tauri::command]
fn streaming_start(
    state: State<AppState>,
    port: u16,
) -> Result<String, String> {
    let mut streaming = state.streaming.lock().map_err(|e| e.to_string())?;
    if streaming.listener.is_some() {
        return Ok(format!("streaming already running on port {}", streaming.port.unwrap_or(0)));
    }

        // Fresh shutdown channel for this session.
    let shutdown = streaming::StreamingShutdown::default();
    let shutdown_rx = shutdown.tx.subscribe();

    // Clone the streaming state Arc so the listener task can lock it to push
    // new clients and read existing ones (same vec broadcast_reading uses).
    let state_streaming_clone = state.streaming.clone();
    let mut shutdown_for_task = shutdown_rx;

    let handle = tokio::spawn(async move {
        // Run the accept loop inline (no separate start_listener needed for now).
        let addr = std::net::SocketAddr::from(([0, 0, 0, 0], port));
        let listener = match tokio::net::TcpListener::bind(addr).await {
            Ok(l) => l,
            Err(_e) => {
                let _ = state_streaming_clone.lock().map_err(|_| ()).map(|mut s| {
                    s.listener = None;
                    s.port = None;
                });
                return;
            }
        };

        loop {
            tokio::select! {
                _ = shutdown_for_task.recv() => {
                    return;
                }
                result = listener.accept() => {
                    match result {
                        Ok((stream, addr)) => {
                            let _ = stream.set_nodelay(true);
                            let (tx, _rx) = mpsc::unbounded_channel::<String>();
                            {
                                let mut s = match state_streaming_clone.lock() {
                                    Ok(s) => s,
                                    Err(_) => return,
                                };
                                s.clients.push(streaming::StreamingClient { tx, addr });
                            }
                            let state_for_read = state_streaming_clone.clone();
                            let client_addr = addr;
                            tokio::spawn(async move {
                                let mut buf = [0u8; 1024];
                                let mut stream = stream;
                                loop {
                                    match stream.read(&mut buf).await {
                                        Ok(0) => break,
                                        Ok(_) => {}
                                        Err(_) => break,
                                    }
                                }
                                let mut s = match state_for_read.lock() {
                                    Ok(s) => s,
                                    Err(_) => return,
                                };
                                s.clients.retain(|c| c.addr != client_addr);
                            });
                        }
                        Err(_) => continue,
                    }
                }
            }
        }
    });

    streaming.listener = Some(handle.abort_handle());
    streaming.port = Some(port);
    streaming.seq = 0;

    // Store the shutdown sender so stop can trigger it.
    {
        let mut shutdown_guard = state.streaming_shutdown.lock().map_err(|e| e.to_string())?;
        *shutdown_guard = streaming::StreamingShutdown { tx: shutdown.tx };
    }

    Ok(format!("streaming started on port {port}"))
}

/// Stop the TCP streaming listener and disconnect all clients.
#[tauri::command]
fn streaming_stop(state: State<AppState>) -> Result<String, String> {
    let mut streaming = state.streaming.lock().map_err(|e| e.to_string())?;
    if let Some(handle) = streaming.listener.take() {
        handle.abort();
    }
    streaming.port = None;
    streaming.clients.clear();
    streaming.seq = 0;

    // Signal shutdown to the listener task.
    {
        let shutdown_guard = state.streaming_shutdown.lock().map_err(|e| e.to_string())?;
        let _ = shutdown_guard.tx.send(());
    }

    Ok("streaming stopped".to_string())
}

/// Return streaming status: enabled, port, client count.
#[tauri::command]
fn streaming_status(state: State<AppState>) -> Result<serde_json::Value, String> {
    let streaming = state.streaming.lock().map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "enabled": streaming.listener.is_some(),
        "port": streaming.port,
        "clients": streaming.clients.len(),
        "seq": streaming.seq,
    }))
}

// === User Feedback ===

#[tauri::command]
fn label_sample(state: State<AppState>, reading: Vec<f64>, is_anomaly: bool, note: String) -> Result<LabelRecord, String> {
    {
        let mut detector = state.detector.lock().map_err(|e| e.to_string())?;
        detector.update_with_feedback(&reading, is_anomaly, &note).map_err(|e| e.to_string())?;
    }
    {
        let mut fail_safe = state.fail_safe.lock().map_err(|e| e.to_string())?;
        fail_safe.update_feedback(is_anomaly, &note).map_err(|e| e.to_string())?;
    }
    let mut labeling = state.labeling.lock().map_err(|e| e.to_string())?;
    Ok(labeling.label_sample(&reading, is_anomaly, &note, 1.0))
}

#[tauri::command]
fn get_labeling_stats(state: State<AppState>) -> Result<LabelingStats, String> {
    let labeling = state.labeling.lock().map_err(|e| e.to_string())?;
    Ok(labeling.get_statistics())
}

#[tauri::command]
fn get_detector_state(state: State<AppState>) -> Result<DetectorState, String> {
    let detector = state.detector.lock().map_err(|e| e.to_string())?;
    Ok(detector.export_state())
}

#[tauri::command]
fn get_learning_progress(state: State<AppState>) -> Result<AccuracyImprovement, String> {
    let detector = state.detector.lock().map_err(|e| e.to_string())?;
    Ok(detector.get_accuracy_improvement())
}

#[tauri::command]
fn calibrate_baseline(state: State<AppState>, samples: Vec<Vec<f64>>) -> Result<String, String> {
    let mut detector = state.detector.lock().map_err(|e| e.to_string())?;
    detector.calibrate_baseline(&samples).map_err(|e| e.to_string())?;
    Ok(format!("Calibrated with {} samples", samples.len()))
}

// === Session ===

#[tauri::command]
fn start_session(
    state: State<'_, AppState>,
    label: Option<String>,
    duration_sec: Option<f64>,
) -> Result<String, String> {
    let now = now_secs();
    {
        let mut recorder = state.recorder.lock().map_err(|e| e.to_string())?;
        if let Some(r) = recorder.as_ref() {
            if r.is_recording() {
                return Err("Already recording a session".to_string());
            }
        }
        if let Some(label) = label {
            if !label.trim().is_empty() {
                let save_dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
                let n = *state.channel_count.lock().map_err(|e| e.to_string())?;
                let mut rec = CsvRecorder::new(save_dir);
                rec.start(&label, duration_sec.unwrap_or(0.0), n)
                    .map_err(|e| e.to_string())?;
                *recorder = Some(rec);
            }
        }
    }
    *state.session_start.lock().map_err(|e| e.to_string())? = Some(now);
    *state.session_recording.lock().map_err(|e| e.to_string())? = true;
    state.current_readings.lock().map_err(|e| e.to_string())?.clear();
    Ok(format!("Session started at {}", now))
}

#[tauri::command]
fn stop_session(state: State<'_, AppState>) -> Result<SessionSummary, String> {
    let start = state.session_start.lock().map_err(|e| e.to_string())?.take();
    *state.session_recording.lock().map_err(|e| e.to_string())? = false;
    let duration = start
        .map(|s| now_secs() - s)
        .unwrap_or(0.0);

    let mut substance = String::from("unknown");
    let mut record_path: Option<String> = None;
    let mut sensor_count = 0usize;
    {
        let mut recorder = state.recorder.lock().map_err(|e| e.to_string())?;
        if let Some(rec) = recorder.as_mut() {
            if rec.is_recording() {
                substance = rec.label().to_string();
                sensor_count = 0;
                if let Some(p) = rec.stop() {
                    record_path = Some(p.to_string_lossy().to_string());
                }
            }
        }
    }

    let n_readings = state.current_readings.lock().map_err(|e| e.to_string())?.len();
    let quality_score = SessionIndex::provision_quality(duration, n_readings);

    let mut file_id = None;
    if let Some(path) = record_path.clone() {
        if std::path::Path::new(&path).exists() {
            let now_local = chrono::Local::now();
            let fid = SessionIndex::make_file_id(now_local);
            let preset = current_preset_name(&state);
            let (own_substance, own_preparation) =
                data::collections::split_preparation(&substance);
            let own_mixture = data::collections::plus_mixture(&own_substance);
            let record = SessionRecord {
                file_id: fid.clone(),
                role: data::collections::recording_role(&own_substance),
                substance: own_substance,
                preparation: own_preparation,
                label: "Recorded".to_string(),
                csv_path: path.clone(),
                timestamp: now_secs(),
                duration_sec: duration,
                sensor_count,
                preset_name: preset,
                notes: String::new(),
                opensmell_result: None,
                quality_report: None,
                quality: quality_score,
                collection_id: "own".to_string(),
                collection_name: "Own rig".to_string(),
                split: String::new(),
                condition: String::new(),
                mixture: own_mixture,
            };
            let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
            {
                let mut index = state.session_index.lock().map_err(|e| e.to_string())?;
                index.upsert(record);
                let _ = index.save(&dir);
            }
            file_id = Some(fid);
        }
    }

    Ok(SessionSummary {
        duration_seconds: duration,
        n_readings,
        start_time: start.unwrap_or(0.0),
        record_path,
        file_id,
        substance,
        quality_score,
    })
}

// === Phase Recording (.osmell) ===

#[derive(Serialize, Deserialize)]
pub struct PhaseRecorderState {
    pub active: bool,
    pub label: String,
    pub current_phase: String,
    pub current_phase_label: String,
    pub current_phase_color: String,
    pub current_phase_instruction: String,
    pub phase_elapsed: f64,
    pub phase_duration: f64,
    pub phase_progress: f64,
    pub total_elapsed: f64,
    pub total_duration: f64,
    pub total_progress: f64,
    pub phases: Vec<PhaseSnapshot>,
    pub saved_path: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct PhaseRecordingSummary {
    pub label: String,
    pub path: Option<String>,
    pub file_id: Option<String>,
    pub total_duration: f64,
    pub n_samples: usize,
    pub quality_score: f64,
    pub phases: Vec<PhaseSnapshot>,
}

pub(crate) fn phase_recorder_state(rec: &OsmellRecorder) -> PhaseRecorderState {
    let phase = rec.current_phase().unwrap_or("");
    PhaseRecorderState {
        active: rec.is_recording(),
        label: rec.label().to_string(),
        current_phase: phase.to_string(),
        current_phase_label: phase_label(phase).to_string(),
        current_phase_color: phase_color(phase).to_string(),
        current_phase_instruction: phase_instruction(phase).to_string(),
        phase_elapsed: rec.current_phase_elapsed(),
        phase_duration: rec.current_phase_duration(),
        phase_progress: rec.phase_progress(),
        total_elapsed: rec.total_elapsed(),
        total_duration: rec.total_duration(),
        total_progress: rec.total_progress(),
        phases: rec.phase_snapshots(),
        saved_path: rec.file_path().map(|p| p.to_string_lossy().to_string()),
    }
}

/// Begin a before/during/after phase recording (Python `OsmellRecorder.start`).
#[tauri::command]
fn start_phase_recording(
    state: State<'_, AppState>,
    substance: Option<String>,
    baseline_sec: Option<f64>,
    exposure_sec: Option<f64>,
    recovery_sec: Option<f64>,
    preset_name: Option<String>,
    channel_names: Option<Vec<String>>,
) -> Result<PhaseRecorderState, String> {
    let label = substance.unwrap_or_default();
    if label.trim().is_empty() {
        return Err("Substance name required".to_string());
    }

    {
        let slot = state.phase_recorder.lock().map_err(|e| e.to_string())?;
        if let Some(rec) = slot.as_ref() {
            if rec.is_recording() {
                return Err("A phase recording is already active".to_string());
            }
        }
    }

    let save_dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let n = *state.channel_count.lock().map_err(|e| e.to_string())?;
    let preset = preset_name
        .filter(|s| !s.trim().is_empty())
        .or_else(|| Some(current_preset_name(&state)))
        .unwrap_or_default();

    let mut rec = OsmellRecorder::new(save_dir);
    rec.configure(
        baseline_sec.unwrap_or(data::osmell::DEFAULT_BASELINE_SEC),
        exposure_sec.unwrap_or(data::osmell::DEFAULT_EXPOSURE_SEC),
        recovery_sec.unwrap_or(data::osmell::DEFAULT_RECOVERY_SEC),
        n,
        &preset,
    );
    if let Some(names) = channel_names {
        rec.set_channel_names(&names);
    } else {
        let defaults: Vec<String> = (0..n).map(|i| format!("CH{}", i + 1)).collect();
        rec.set_channel_names(&defaults);
    }
    rec.start(&label);
    let snapshot = phase_recorder_state(&rec);
    let mut slot = state.phase_recorder.lock().map_err(|e| e.to_string())?;
    *slot = Some(rec);
    Ok(snapshot)
}

/// Force-finish early, or settle a naturally-completed recording. In both
/// cases the `.osmell` (or CSV fallback) path is indexed in the library.
#[tauri::command]
fn stop_phase_recording(state: State<AppState>) -> Result<PhaseRecordingSummary, String> {
    let mut slot = state.phase_recorder.lock().map_err(|e| e.to_string())?;
    let rec = match slot.as_mut() {
        Some(r) => r,
        None => return Err("No phase recording active".to_string()),
    };

    let label = rec.label().to_string();
    let snapshots = rec.phase_snapshots();
    if rec.is_recording() {
        rec.stop_and_save();
    }
    let path = rec.file_path().map(|p| p.to_string_lossy().to_string());
    let n_samples: usize = rec.phase_snapshots().iter().map(|p| p.sample_count).sum();
    let total_duration = rec.total_elapsed();
    let quality_score = SessionIndex::provision_quality(total_duration, n_samples);

    // Index the recording in the persistent library (`.osmell` path).
    let mut file_id = None;
    if let Some(p) = path.clone() {
        if std::path::Path::new(&p).exists() {
            let fid = SessionIndex::make_file_id(chrono::Local::now());
            let (own_substance, own_preparation) =
                data::collections::split_preparation(&label);
            let own_mixture = data::collections::plus_mixture(&own_substance);
            let record = SessionRecord {
                file_id: fid.clone(),
                role: data::collections::recording_role(&own_substance),
                substance: own_substance,
                preparation: own_preparation,
                label: "Recorded".to_string(),
                csv_path: p.clone(),
                timestamp: now_secs(),
                duration_sec: total_duration,
                sensor_count: 0,
                preset_name: rec.preset_name().to_string(),
                notes: String::new(),
                opensmell_result: None,
                quality_report: None,
                quality: quality_score,
                collection_id: "own".to_string(),
                collection_name: "Own rig".to_string(),
                split: String::new(),
                condition: String::new(),
                mixture: own_mixture,
            };
            let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
            let mut index = state.session_index.lock().map_err(|e| e.to_string())?;
            index.upsert(record);
            let _ = index.save(&dir);
            file_id = Some(fid);
        }
    }

    *slot = None;
    Ok(PhaseRecordingSummary {
        label,
        path,
        file_id,
        total_duration,
        n_samples,
        quality_score,
        phases: snapshots,
    })
}

/// Abort a phase recording without saving.
#[tauri::command]
fn cancel_phase_recording(state: State<AppState>) -> Result<(), String> {
    let mut slot = state.phase_recorder.lock().map_err(|e| e.to_string())?;
    if let Some(rec) = slot.as_mut() {
        rec.cancel();
    }
    *slot = None;
    Ok(())
}

/// List crash-left-over recording journals in the recordings dir, so the UI can
/// offer to recover sessions that were interrupted before save.
#[tauri::command]
fn recover_phase_sessions(state: State<AppState>) -> Result<Vec<data::osmell::RecoveredSession>, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    Ok(data::osmell::recover_sessions(&dir))
}

/// Rebuild one leftover journal into a `.osmell` and index it in the library.
#[tauri::command]
fn recover_phase_session(
    state: State<AppState>,
    journal_path: String,
) -> Result<String, String> {
    let path = std::path::PathBuf::from(&journal_path);
    let session = data::journal::recover(&path)?;
    let new_path = data::osmell::build_osmell_from_journal(&session)?;

    let label = session.label.clone();
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let n_samples = session.rows.len();
    let total_duration = if session.rows.len() > 1 {
        (session.rows[session.rows.len() - 1].0 - session.rows[0].0) / 1000.0
    } else {
        0.0
    };
    let quality = SessionIndex::provision_quality(total_duration, n_samples);
    let fid = SessionIndex::make_file_id(chrono::Local::now());
    let (own_substance, own_preparation) = data::collections::split_preparation(&label);
    let own_mixture = data::collections::plus_mixture(&own_substance);
    let record = SessionRecord {
        file_id: fid.clone(),
        role: data::collections::recording_role(&own_substance),
        substance: own_substance,
        preparation: own_preparation,
        label: "Recovered".to_string(),
        csv_path: new_path.to_string_lossy().to_string(),
        timestamp: now_secs(),
        duration_sec: total_duration,
        sensor_count: 0,
        preset_name: session.preset.clone(),
        notes: "Recovered after an interruption".to_string(),
        opensmell_result: None,
        quality_report: None,
        quality,
        collection_id: "own".to_string(),
        collection_name: "Own rig".to_string(),
        split: String::new(),
        condition: String::new(),
        mixture: own_mixture,
    };
    let mut index = state.session_index.lock().map_err(|e| e.to_string())?;
    index.upsert(record);
    let _ = index.save(&dir);
    Ok(new_path.to_string_lossy().to_string())
}

/// Poll the recorder; advances phases on the wall-clock base and returns state.
#[tauri::command]
fn get_phase_recorder_state(state: State<AppState>) -> Result<PhaseRecorderState, String> {
    let mut slot = state.phase_recorder.lock().map_err(|e| e.to_string())?;
    if let Some(rec) = slot.as_mut() {
        rec.check_phase_advance();
    }
    match slot.as_ref() {
        Some(rec) => Ok(phase_recorder_state(rec)),
        None => Ok(PhaseRecorderState {
            active: false,
            label: String::new(),
            current_phase: String::new(),
            current_phase_label: String::new(),
            current_phase_color: String::new(),
            current_phase_instruction: String::new(),
            phase_elapsed: 0.0,
            phase_duration: 0.0,
            phase_progress: 0.0,
            total_elapsed: 0.0,
            total_duration: 0.0,
            total_progress: 0.0,
            phases: Vec::new(),
            saved_path: None,
        }),
    }
}

// === WiFi Reader ===

#[tauri::command]
fn connect_wifi(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    host: String,
    port: u16,
    n_channels: usize,
) -> Result<String, String> {
    {
        let serial = state.serial_connected.lock().map_err(|e| e.to_string())?;
        if *serial {
            return Err("Serial connection active. Disconnect first.".to_string());
        }
        let wifi = state.wifi_connected.lock().map_err(|e| e.to_string())?;
        if *wifi {
            return Err("Already connected over WiFi. Disconnect first.".to_string());
        }
    }

    let stream = std::net::TcpStream::connect(format!("{}:{}", host, port))
        .map_err(|e| format!("Failed to connect to {}:{}: {}", host, port, e))?;
    stream
        .set_read_timeout(Some(Duration::from_millis(100)))
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_millis(100)))
        .map_err(|e| e.to_string())?;

    *state.wifi_connected.lock().map_err(|e| e.to_string())? = true;
    *state.wifi_host.lock().map_err(|e| e.to_string())? =
        Some(format!("{}:{}", host, port));
    // `n_channels` of 0 means "auto-detect" — same handling as the serial path.
    *state.channel_count.lock().map_err(|e| e.to_string())? =
        if n_channels >= 1 { n_channels } else { MAX_CHANNELS };
    *state.serial_connected.lock().map_err(|e| e.to_string())? = false;
    state.current_readings.lock().map_err(|e| e.to_string())?.clear();

    let peer = stream.try_clone().map_err(|e| e.to_string())?;
    let connected_flag = state.wifi_connected.clone();
    let last_channels = state.last_channels.clone();
    let channel_count = state.channel_count.clone();
    let app_handle = app.clone();

    thread::spawn(move || {
        let mut reader = peer;
        let protocol = OsmProtocol::new(MAX_CHANNELS);
        let mut validator = SampleValidator::new();
        let mut detector = ChannelDetector::default();
        let mut buffer: Vec<u8> = Vec::with_capacity(1024);
        let mut chunk = [0u8; 512];
        loop {
            if !*connected_flag.lock().unwrap() {
                break;
            }
            match reader.read(&mut chunk) {
                Ok(0) => break, // EOF — stream closed.
                Ok(n) => buffer.extend_from_slice(&chunk[..n]),
                Err(e) => {
                    // Socket read timeouts/backpressure (WouldBlock) are normal
                    // pauses, NOT disconnects. Only break on real I/O errors.
                    if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) {
                        continue;
                    }
                    break;
                }
            }
            let mut handled = 0usize;
            while let Some(rel) = buffer[handled..].iter().position(|&b| b == b'\n') {
                let end = handled + rel + 1;
                let line = String::from_utf8_lossy(&buffer[handled..end]);
                handle_reader_line(
                    &line,
                    &protocol,
                    MAX_CHANNELS,
                    &mut validator,
                    &app_handle,
                    &last_channels,
                    &channel_count,
                    &mut detector,
                );
                handled = end;
            }
            if handled > 0 {
                buffer.drain(..handled);
            } else if buffer.len() > 8192 {
                buffer.drain(..4096);
            }
        }
        *connected_flag.lock().unwrap() = false;
        let _ = app_handle.emit("wifi-disconnected", ());
    });

    Ok(format!("Connected to {}:{} over WiFi", host, port))
}

#[tauri::command]
fn disconnect_wifi(state: State<AppState>) -> Result<String, String> {
    *state.wifi_connected.lock().map_err(|e| e.to_string())? = false;
    Ok("Disconnected".to_string())
}

#[derive(Serialize, Deserialize)]
pub struct WifiStatus {
    pub connected: bool,
    pub host: String,
    pub channel_count: usize,
}

#[tauri::command]
fn get_wifi_status(state: State<AppState>) -> Result<WifiStatus, String> {
    let connected = *state.wifi_connected.lock().map_err(|e| e.to_string())?;
    let host = state.wifi_host.lock().map_err(|e| e.to_string())?.clone().unwrap_or_default();
    let channel_count = *state.channel_count.lock().map_err(|e| e.to_string())?;
    Ok(WifiStatus { connected, host, channel_count })
}

// === BLE Reader ===

/// Python `ble_reader.py` constants (Osmograph-BLE GATT service).
const BLE_SERVICE_UUID: &str = "4fafc201-1fb5-459e-8fcc-c5c9c331914b";
const BLE_CHARACTERISTIC_UUID: &str = "beb5483e-36e1-4688-b7f5-ea07361b26a8";
const BLE_DEVICE_NAME: &str = "Osmograph-BLE";

#[derive(Serialize, Deserialize, Clone)]
pub struct BleDeviceInfo {
    pub name: String,
    pub address: String,
}

#[derive(Serialize, Deserialize)]
pub struct BleStatus {
    pub connected: bool,
    pub address: String,
    pub channel_count: usize,
}

/// Scan for Osmograph-BLE devices (Python `BleReader._scan_for_device`, timeout default 5s).
#[tauri::command]
fn list_ble_devices(timeout_sec: Option<u64>) -> Result<Vec<BleDeviceInfo>, String> {
    let timeout = timeout_sec.unwrap_or(5);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    runtime.block_on(scan_ble_devices(timeout))
}

async fn scan_ble_devices(timeout: u64) -> Result<Vec<BleDeviceInfo>, String> {
    use btleplug::api::{Central as _, Manager as _, Peripheral as _, ScanFilter};
    let manager = btleplug::platform::Manager::new()
        .await
        .map_err(|e| e.to_string())?;
    let adapter = manager
        .adapters()
        .await
        .map_err(|e| e.to_string())?
        .into_iter()
        .next()
        .ok_or_else(|| "No BLE adapter available".to_string())?;

    adapter
        .start_scan(ScanFilter::default())
        .await
        .map_err(|e| e.to_string())?;
    tokio::time::sleep(std::time::Duration::from_secs(timeout)).await;
    let _ = adapter.stop_scan().await;

    // Identify OpenSmell e-noses by the advertised GATT service UUID first —
    // that's a reliable identity. Local-name match is a fallback for boards
    // that broadcast a human-readable name but no service in the scan
    // response, and for firmware whose name prefix differs slightly.
    let service_uuid: Option<uuid::Uuid> = BLE_SERVICE_UUID.parse().ok();

    let mut found = Vec::new();
    for p in adapter.peripherals().await.map_err(|e| e.to_string())? {
        if let Ok(Some(props)) = p.properties().await {
            let mut is_osmograph = false;
            if let Some(svc) = &service_uuid {
                if props.services.iter().any(|u| *u == *svc) {
                    is_osmograph = true;
                }
            }
            if !is_osmograph {
                if let Some(name) = props.local_name.as_deref() {
                    if name.contains(BLE_DEVICE_NAME) || name.to_lowercase().contains("osmograph") {
                        is_osmograph = true;
                    }
                }
            }
            if is_osmograph {
                let name = props.local_name.unwrap_or_else(|| "Osmograph-BLE".to_string());
                found.push(BleDeviceInfo {
                    name,
                    address: p.address().to_string(),
                });
            }
        }
    }
    Ok(found)
}

/// Connect and stream OSM readings over BLE notifications (Python `BleReader._stream`).
#[tauri::command]
fn connect_ble(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    address: String,
) -> Result<String, String> {
    {
        let serial = state.serial_connected.lock().map_err(|e| e.to_string())?;
        if *serial {
            return Err("Serial connection active. Disconnect first.".to_string());
        }
        let wifi = state.wifi_connected.lock().map_err(|e| e.to_string())?;
        if *wifi {
            return Err("WiFi connection active. Disconnect first.".to_string());
        }
        let ble = state.ble_connected.lock().map_err(|e| e.to_string())?;
        if *ble {
            return Err("Already connected over BLE. Disconnect first.".to_string());
        }
    }

    *state.ble_connected.lock().map_err(|e| e.to_string())? = true;
    *state.ble_device_address.lock().map_err(|e| e.to_string())? = Some(address.clone());
    *state.channel_count.lock().map_err(|e| e.to_string())? = MAX_CHANNELS;
    state.current_readings.lock().map_err(|e| e.to_string())?.clear();

    let bind_addr = address.clone();
    let connected_flag = state.ble_connected.clone();
    let last_channels = state.last_channels.clone();
    let channel_count = state.channel_count.clone();
    let app_handle = app.clone();
    let ok_msg = format!("Connecting to BLE device {}", address);

    thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string());
        let rt = match runtime {
            Ok(rt) => rt,
            Err(e) => {
                log::error!("BLE runtime error: {}", e);
                *connected_flag.lock().unwrap() = false;
                let _ = app_handle.emit("ble-error", e);
                return;
            }
        };
        if let Err(e) = rt.block_on(stream_ble(&bind_addr, &connected_flag, &app_handle, &last_channels, &channel_count))
        {
            log::warn!("BLE stream error: {}", e);
        }
        *connected_flag.lock().unwrap() = false;
        let _ = app_handle.emit("ble-disconnected", ());
    });

    Ok(ok_msg)
}

async fn stream_ble(
    address: &str,
    connected_flag: &Arc<Mutex<bool>>,
    app: &tauri::AppHandle,
    last_channels: &Arc<Mutex<Vec<f64>>>,
    channel_count: &Arc<Mutex<usize>>,
) -> Result<(), String> {
    use btleplug::api::{Central as _, Manager as _, Peripheral as _};
    use futures::StreamExt;

    let service_uuid: uuid::Uuid = BLE_SERVICE_UUID
        .parse()
        .map_err(|e: uuid::Error| e.to_string())?;
    let char_uuid: uuid::Uuid = BLE_CHARACTERISTIC_UUID
        .parse()
        .map_err(|e: uuid::Error| e.to_string())?;

    let manager = btleplug::platform::Manager::new()
        .await
        .map_err(|e| e.to_string())?;
    let adapter = manager
        .adapters()
        .await
        .map_err(|e| e.to_string())?
        .into_iter()
        .next()
        .ok_or_else(|| "No BLE adapter available".to_string())?;

    let peripheral = adapter
        .peripherals()
        .await
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|p| p.address().to_string().eq_ignore_ascii_case(address))
        .ok_or_else(|| format!("BLE device {} not found — scan first", address))?;

    peripheral
        .connect()
        .await
        .map_err(|e| format!("BLE connect failed: {}", e))?;
    peripheral
        .discover_services()
        .await
        .map_err(|e| e.to_string())?;

    let characteristic = peripheral
        .services()
        .iter()
        .find(|s| s.uuid == service_uuid)
        .and_then(|s| s.characteristics.iter().find(|c| c.uuid == char_uuid).cloned())
        .ok_or_else(|| "Osmograph-BLE service/characteristic not found".to_string())?;

    peripheral
        .subscribe(&characteristic)
        .await
        .map_err(|e| e.to_string())?;

    let mut notifications = peripheral
        .notifications()
        .await
        .map_err(|e| e.to_string())?;

    let _ = app.emit("ble-connected", address.to_string());
    log::info!("BLE connected: {}", address);
    let protocol = OsmProtocol::new(MAX_CHANNELS);
    let mut validator = SampleValidator::new();
    let mut detector = ChannelDetector::default();
    let mut buffer: Vec<u8> = Vec::new();

    loop {
        if !*connected_flag.lock().map_err(|e| e.to_string())? {
            break;
        }
        match tokio::time::timeout(Duration::from_millis(50), notifications.next()).await {
            Ok(Some(notif)) => {
                if notif.uuid != char_uuid {
                    continue;
                }
                buffer.extend_from_slice(&notif.value);
                while let Some(pos) = buffer.iter().position(|&b| b == b'\n') {
                    let raw: Vec<u8> = buffer.drain(..=pos).collect();
                    let line = String::from_utf8_lossy(&raw);
                    handle_reader_line(&line, &protocol, MAX_CHANNELS, &mut validator, app, last_channels, channel_count, &mut detector);
                }
                if buffer.len() > 65536 {
                    buffer.clear();
                }
            }
            Ok(None) => break,
            Err(_elapsed) => {}
        }
    }

    let _ = peripheral.unsubscribe(&characteristic).await;
    let _ = peripheral.disconnect().await;
    let _ = app.emit("ble-disconnected", ());
    Ok(())
}

#[tauri::command]
fn disconnect_ble(state: State<AppState>) -> Result<String, String> {
    *state.ble_connected.lock().map_err(|e| e.to_string())? = false;
    *state.ble_device_address.lock().map_err(|e| e.to_string())? = None;
    Ok("Disconnected".to_string())
}

#[tauri::command]
fn get_ble_status(state: State<AppState>) -> Result<BleStatus, String> {
    let connected = *state.ble_connected.lock().map_err(|e| e.to_string())?;
    let address = state.ble_device_address.lock().map_err(|e| e.to_string())?.clone().unwrap_or_default();
    let channel_count = *state.channel_count.lock().map_err(|e| e.to_string())?;
    Ok(BleStatus { connected, address, channel_count })
}

// === Recordings / Library Index ===

#[derive(Serialize, Deserialize)]
pub struct RecordingFile {
    pub path: String,
    pub name: String,
    pub substance: String,
    pub preparation: String,
    pub role: String,
    pub label: String,
    pub collection_id: String,
    pub collection_name: String,
    pub split: String,
    pub condition: String,
    pub mixture: Vec<data::collections::MixtureComponent>,
    pub duration_sec: f64,
    pub sensor_count: usize,
    pub rows: usize,
    pub file_id: String,
    pub mtime: f64,
}

#[tauri::command]
fn get_recordings_dir(state: State<AppState>) -> Result<String, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

/// The folder every dataset download lands in, created on demand.
#[tauri::command]
fn dataset_dir(state: State<AppState>) -> Result<String, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let d = data::dataset_io::datasets_dir(&dir);
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d.to_string_lossy().to_string())
}

/// Reveal a local file/folder in the OS file manager.
#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    let cmd = "xdg-open";
    #[cfg(target_os = "macos")]
    let cmd = "open";
    #[cfg(target_os = "windows")]
    let cmd = "explorer";
    std::process::Command::new(cmd)
        .arg(&path)
        .spawn()
        .map_err(|e| format!("Could not open {path}: {e}"))?;
    Ok(())
}

#[tauri::command]
fn list_recordings(state: State<AppState>) -> Result<Vec<RecordingFile>, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let files = {
        let mut cache = state.csv_summaries.lock().map_err(|e| e.to_string())?;
        scan_recordings(&dir, &mut cache)?
    };
    Ok(files)
}

fn scan_recordings(
    dir: &std::path::Path,
    cache: &mut std::collections::HashMap<std::path::PathBuf, CsvSummarySnapshot>,
) -> Result<Vec<RecordingFile>, String> {
    let mut out = Vec::new();
    let entries = std::fs::read_dir(dir).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        if matches_file_ext(&path) {
            if let Some(rf) = recording_from_path(&path, cache, dir) {
                out.push(rf);
            }
        }
    }
    out.sort_by(|a, b| b.mtime.partial_cmp(&a.mtime).unwrap());
    Ok(out)
}

#[derive(Clone, Copy)]
pub struct CsvSummarySnapshot {
    mtime_nanos: u128,
    len: u64,
    rows: usize,
    sensor_count: usize,
    duration_sec: f64,
}

/// Stat-keyed parse cache: while a file's (mtime, size) are unchanged, reuse the
/// previously parsed summary instead of re-reading the whole CSV on every
/// library reload. `import_recordings` runs on each reload, so this turns a
/// full-file rescan into one O(1) lookup per recording.
fn parse_csv_summary_cached(
    path: &std::path::Path,
    cache: &mut std::collections::HashMap<std::path::PathBuf, CsvSummarySnapshot>,
) -> (usize, usize, f64) {
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(_) => return (0, 0, 0.0),
    };
    let mtime = meta.modified().ok().and_then(|m| m.duration_since(UNIX_EPOCH).ok());
    let key = (mtime.map(|d| d.as_nanos()).unwrap_or(0), meta.len());
    if let Some(c) = cache.get(path) {
        if c.mtime_nanos == key.0 && c.len == key.1 {
            return (c.rows, c.sensor_count, c.duration_sec);
        }
    }
    let (rows, sensor_count, duration_sec) = parse_csv_summary(path);
    cache.insert(
        path.to_path_buf(),
        CsvSummarySnapshot { mtime_nanos: key.0, len: key.1, rows, sensor_count, duration_sec },
    );
    (rows, sensor_count, duration_sec)
}

/// Best-effort header/rows/duration scan of a recorded CSV (Python library import parity).
///
/// This is the *cheap* summary used to paint the library, so it must agree with
/// the real parser (`csv_parse::parse_session_csv`) on the two numbers a user
/// reads: how many sensor channels there are, and how long the recording is.
/// A naive column count got both wrong for any CSV that is not the recorder's
/// own `timestamp_ms,CHn` shape — i.e. for essentially every public dataset in
/// the catalog (environment columns counted as sensors; no time column read as
/// if the first gas channel were time). Both are fixed here by sharing the
/// parser's column semantics.
fn parse_csv_summary(path: &std::path::Path) -> (usize, usize, f64) {
    if path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("osmell"))
        .unwrap_or(false)
    {
        return match data::osmell_read::read_osmell(path) {
            Ok(b) => {
                let duration = match (b.time.first(), b.time.last()) {
                    (Some(a), Some(z)) => ((z - a) / 1000.0).max(0.0),
                    _ => 0.0,
                };
                (b.time.len(), b.channels.len(), duration)
            }
            Err(_) => (0, 0, 0.0),
        };
    }
    let file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(_) => return (0, 0, 0.0),
    };
    let reader = std::io::BufReader::new(file);
    let mut rows = 0usize;
    let mut sensor_count = 0usize;
    let mut time_col: Option<usize> = None;
    let mut header_done = false;
    let mut first_ts: Option<f64> = None;
    let mut last_ts: Option<f64> = None;
    for line in reader.lines().flatten() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if !header_done {
            header_done = true;
            let headers: Vec<String> = line
                .split(',')
                .map(|h| h.trim().trim_matches('"').trim().to_string())
                .collect();
            if let Some((name, _unit)) = data::csv_parse::detect_time_column_info(&headers) {
                time_col = headers.iter().position(|h| *h == name);
            }
            // Sensor channels = named, non-time, non-context columns. Mirrors the
            // parser's ruling that environmental metadata is never a sensor.
            sensor_count = headers
                .iter()
                .enumerate()
                .filter(|(i, _)| Some(*i) != time_col)
                .filter(|(_, h)| !h.is_empty() && !data::csv_parse::is_context_column(h))
                .count();
            continue;
        }
        rows += 1;
        if let Some(idx) = time_col {
            if let Some(cell) = line.split(',').nth(idx) {
                if let Ok(v) = cell.trim().parse::<f64>() {
                    if first_ts.is_none() {
                        first_ts = Some(v);
                    }
                    last_ts = Some(v);
                }
            }
        }
    }
    let duration = match (first_ts, last_ts) {
        (Some(a), Some(b)) => ((b - a) / 1000.0).max(0.0),
        // No time column: the parser synthesises a uniform grid, so the honest
        // duration is rows / assumed rate — not zero.
        _ => rows as f64 / data::csv_parse::DEFAULT_SYNTHETIC_RATE_HZ,
    };
    (rows, sensor_count, duration)
}

/// `{YYYYMMDD_HHMMSS}_{safe_label}.csv` -> substance label (Python `suggest_label`-lite).
fn recording_stem(name: &str) -> &str {
    for ext in [".csv", ".CSV", ".osmell", ".OSMELL"] {
        if let Some(stem) = name.strip_suffix(ext) {
            return stem;
        }
    }
    name
}

fn substance_from_filename(name: &str) -> String {
    let stem = recording_stem(name);
    let mut parts = stem.splitn(3, '_');
    let _date = parts.next();
    let _time = parts.next();
    let label = parts.next().unwrap_or("").replace(['_', '-'], " ").trim().to_string();
    let lower = label.to_lowercase();
    if ["room air", "air", "fresh", "baseline", "unknown", "empty", "blank", "clean"]
        .iter()
        .any(|k| lower.contains(k))
    {
        "unknown".to_string()
    } else {
        label
    }
}

fn file_id_from_filename(name: &str) -> String {
    let stem = recording_stem(name);
    let mut parts = stem.splitn(3, '_');
    let date = parts.next().unwrap_or("");
    let time = parts.next().unwrap_or("");
    format!("{}_{}_000000", date, time)
}

#[tauri::command]
fn import_recordings(state: State<AppState>) -> Result<Vec<SessionRecord>, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let files = {
        let mut cache = state.csv_summaries.lock().map_err(|e| e.to_string())?;
        let mut files = scan_recordings(&dir, &mut cache)?;
        // Downloaded corpora live under <recordings>/datasets/. Scan them too so
        // a finished download is in the library without a second manual import,
        // and so files dropped by a partial import are picked up.
        let datasets = data::dataset_io::datasets_dir(&dir);
        if datasets.is_dir() {
            collect_recordings_in_tree(&datasets, &mut files, &mut cache, &dir);
        }
        files.sort_by(|a, b| b.mtime.partial_cmp(&a.mtime).unwrap());
        files
    };
    let mut imported = Vec::new();
    let mut index = state.session_index.lock().map_err(|e| e.to_string())?;
    // The index is provisional and filesystem-derived. Drop rows whose file was
    // deleted or moved, and rows that were never gas recordings. Without this,
    // a deleted corpus folder leaves phantom sessions that cannot be opened.
    let before = index.records.len();
    index.records.retain(|r| {
        let path = std::path::Path::new(&r.csv_path);
        path.is_file() && !data::collections::is_known_non_recording(path)
    });
    let pruned = index.records.len() != before;
    for f in files {
        if index.hidden_collections.iter().any(|id| id == &f.collection_id) {
            continue;
        }
        let exists = index
            .records
            .iter()
            .any(|r| r.csv_path == f.path || r.file_id == f.file_id);
        if exists {
            continue;
        }
        let record = build_record_from_file(&f);
        index.upsert(record.clone());
        imported.push(record);
    }
    if !imported.is_empty() || pruned {
        let _ = index.save(&dir);
    }
    Ok(imported)
}

/// Build a `SessionRecord` (unanalyzed) from a scanned `RecordingFile`.
fn build_record_from_file(f: &RecordingFile) -> SessionRecord {
    SessionRecord {
        file_id: f.file_id.clone(),
        substance: f.substance.clone(),
        preparation: f.preparation.clone(),
        role: f.role.clone(),
        label: f.label.clone(),
        csv_path: f.path.clone(),
        timestamp: f.mtime,
        duration_sec: f.duration_sec,
        sensor_count: f.sensor_count,
        preset_name: String::new(),
        notes: String::new(),
        opensmell_result: None,
        quality_report: None,
        quality: SessionIndex::provision_quality(f.duration_sec, f.rows),
        collection_id: f.collection_id.clone(),
        collection_name: f.collection_name.clone(),
        split: f.split.clone(),
        condition: f.condition.clone(),
        mixture: f.mixture.clone(),
    }
}

fn path_is_inside(path: &std::path::Path, root: &std::path::Path) -> bool {
    let path = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let root = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    path.starts_with(root)
}

fn unique_import_dest(base: std::path::PathBuf) -> std::path::PathBuf {
    if !base.exists() {
        return base;
    }
    let stem = base
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "import".to_string());
    let ext = base.extension().map(|e| e.to_string_lossy().to_string());
    for n in 2..1000 {
        let name = match &ext {
            Some(ext) => format!("{stem}-{n}.{ext}"),
            None => format!("{stem}-{n}"),
        };
        let candidate = base.with_file_name(name);
        if !candidate.exists() {
            return candidate;
        }
    }
    base
}

fn copy_supported_tree(src: &std::path::Path, dest: &std::path::Path) -> Result<usize, String> {
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    let mut entries: Vec<_> = std::fs::read_dir(src)
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    entries.sort_by_key(|e| e.file_name());
    let mut copied = 0usize;
    for entry in entries {
        let path = entry.path();
        let file_type = entry.file_type().map_err(|e| e.to_string())?;
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name();
        let nested = dest.join(&name);
        if file_type.is_dir() {
            if name.to_string_lossy().starts_with('.') {
                continue;
            }
            copied += copy_supported_tree(&path, &nested)?;
        } else if data::collections::is_supported_recording(&path) {
            std::fs::copy(&path, &nested).map_err(|e| e.to_string())?;
            copied += 1;
        }
    }
    Ok(copied)
}

/// Copy an external import into the managed library so the row cannot point at
/// a Downloads folder the user later cleans out. External folders keep their
/// own name under `datasets/Imported/`.
fn copy_external_import(
    src: &std::path::Path,
    recordings_dir: &std::path::Path,
) -> Result<std::path::PathBuf, String> {
    let imported = data::dataset_io::datasets_dir(recordings_dir).join("Imported");
    std::fs::create_dir_all(&imported).map_err(|e| e.to_string())?;
    let name = src
        .file_name()
        .map(|n| n.to_owned())
        .ok_or_else(|| format!("Cannot import a path without a name: {}", src.display()))?;
    let dest = unique_import_dest(imported.join(name));
    if src.is_dir() {
        let copied = copy_supported_tree(src, &dest)?;
        if copied == 0 {
            let _ = std::fs::remove_dir_all(&dest);
            return Err(format!("No .csv or .osmell recordings found in {}", src.display()));
        }
    } else {
        std::fs::copy(src, &dest).map_err(|e| e.to_string())?;
    }
    Ok(dest)
}

/// Import user-chosen files/folders from anywhere (not just the recordings dir).
/// External evidence is copied into `datasets/Imported/` first; paths already
/// inside the recordings directory are indexed in place. Deduplicates against
/// the existing index.
#[tauri::command]
fn import_paths(state: State<AppState>, paths: Vec<String>) -> Result<Vec<SessionRecord>, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let mut files: Vec<RecordingFile> = Vec::new();
    {
        let mut cache = state.csv_summaries.lock().map_err(|e| e.to_string())?;
        for p in paths {
            let path = std::path::PathBuf::from(&p);
            let meta = std::fs::metadata(&path).map_err(|e| format!("{}: {}", p, e))?;
            if !meta.is_dir() && !matches_file_ext(&path) {
                continue;
            }
            let scan_path = if path_is_inside(&path, &dir) {
                path
            } else {
                copy_external_import(&path, &dir)?
            };
            if meta.is_dir() {
                collect_recordings_in_tree(&scan_path, &mut files, &mut cache, &dir);
            } else if let Some(rf) = recording_from_path(&scan_path, &mut cache, &dir) {
                files.push(rf);
            }
        }
    }
    // Keep newest-first, dedupe by absolute path.
    files.sort_by(|a, b| b.mtime.partial_cmp(&a.mtime).unwrap());

    let mut imported = Vec::new();
    let mut index = state.session_index.lock().map_err(|e| e.to_string())?;
    let mut seen: std::collections::HashSet<String> = index
        .records
        .iter()
        .map(|r| r.csv_path.clone())
        .collect();
    for f in files {
        if !seen.insert(f.path.clone()) {
            continue;
        }
        let record = build_record_from_file(&f);
        index.upsert(record.clone());
        imported.push(record);
    }
    if !imported.is_empty() {
        // Explicitly importing a path is also how a hidden collection comes
        // back, so it cannot be re-hidden on the next reload.
        let shown: std::collections::HashSet<&str> = imported
            .iter()
            .map(|r| r.collection_id.as_str())
            .collect();
        index
            .hidden_collections
            .retain(|id| !shown.contains(id.as_str()));
    }
    let _ = index.save(&dir);
    Ok(imported)
}

fn matches_file_ext(path: &std::path::Path) -> bool {
    data::collections::is_supported_recording(path)
}

/// Read a single file into a `RecordingFile` (generalizes `scan_recordings`).
fn recording_from_path(
    path: &std::path::Path,
    cache: &mut std::collections::HashMap<std::path::PathBuf, CsvSummarySnapshot>,
    recordings_dir: &std::path::Path,
) -> Option<RecordingFile> {
    let meta = std::fs::metadata(path).ok()?;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let path_str = path.to_string_lossy().to_string();
    let c = data::collections::classify(path, recordings_dir);
    let (rows, sensor_count, duration_sec) = parse_csv_summary_cached(path, cache);
    // Own timestamped files keep the historical id shape; everything imported
    // gets a path hash so two labels sharing a prefix cannot collide.
    let own_timestamped = c.collection_id == "own"
        && data::collections::has_timestamp_prefix(&name);
    let file_id = if own_timestamped {
        file_id_from_filename(&name)
    } else {
        data::collections::stable_import_id(&path_str)
    };
    let substance = if c.substance.trim().is_empty() {
        substance_from_filename(&name)
    } else {
        c.substance.clone()
    };
    let label = if own_timestamped {
        "Recorded".to_string()
    } else {
        data::collections::display_label(&c)
    };
    Some(RecordingFile {
        path: path_str,
        name,
        substance,
        preparation: c.preparation.clone(),
        role: c.role.clone(),
        label,
        collection_id: c.collection_id,
        collection_name: c.collection_name,
        split: c.split,
        condition: c.condition,
        mixture: c.mixture,
        duration_sec,
        sensor_count,
        rows,
        file_id,
        mtime: meta
            .modified()
            .ok()
            .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs_f64())
            .unwrap_or(0.0),
    })
}

/// Recursively scan a directory tree for recording files.
fn collect_recordings_in_tree(
    dir: &std::path::Path,
    out: &mut Vec<RecordingFile>,
    cache: &mut std::collections::HashMap<std::path::PathBuf, CsvSummarySnapshot>,
    recordings_dir: &std::path::Path,
) {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let meta = match std::fs::metadata(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.is_dir() {
            collect_recordings_in_tree(&path, out, cache, recordings_dir);
        } else if matches_file_ext(&path) {
            // Split indexes, GC-MS tables, and TADI's anemometer are not
            // e-nose recordings, even though they live in the corpus folder.
            if data::collections::is_known_non_recording(&path) {
                continue;
            }
            if let Some(rf) = recording_from_path(&path, cache, recordings_dir) {
                out.push(rf);
            }
        }
    }
}

#[tauri::command]
fn get_session_index(state: State<AppState>) -> Result<Vec<SessionRecord>, String> {
    let index = state.session_index.lock().map_err(|e| e.to_string())?;
    Ok(index.records.clone())
}

/// One real recording ships with the app so a machine with no rig still has
/// something true to explore. It is copied into the recordings directory and
/// indexed like any other session — the replay surfaces stamp it REPLAY and the
/// detector never sees it.
#[tauri::command]
fn install_playground_sample(state: State<AppState>) -> Result<SessionRecord, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let mut cache = state.csv_summaries.lock().map_err(|e| e.to_string())?;
    let mut index = state.session_index.lock().map_err(|e| e.to_string())?;
    install_playground_into(&dir, &mut cache, &mut index)
}

/// The filesystem half of `install_playground_sample`, with explicit locks so a
/// test can prove the bundled recording is written, parsed and indexed — the
/// path the mock harness cannot exercise.
fn install_playground_into(
    dir: &std::path::Path,
    cache: &mut std::collections::HashMap<std::path::PathBuf, CsvSummarySnapshot>,
    index: &mut SessionIndex,
) -> Result<SessionRecord, String> {
    std::fs::create_dir_all(dir)
        .map_err(|e| format!("cannot create the recordings folder: {e}"))?;
    let path = dir.join(PLAYGROUND_SAMPLE_FILE);
    if !path.exists() {
        std::fs::write(&path, PLAYGROUND_SAMPLE_CSV)
            .map_err(|e| format!("cannot write the playground recording: {e}"))?;
    }
    let file = recording_from_path(&path, cache, dir)
        .ok_or_else(|| "the bundled playground recording could not be read".to_string())?;
    let mut record = build_record_from_file(&file);
    record.label = "SmellNet apple · playground".to_string();
    record.notes = "Bundled SmellNet recording (MIT). Replay only — not a live rig.".to_string();
    index.upsert(record.clone());
    let _ = index.save(dir);
    Ok(record)
}

#[tauri::command]
fn remove_session(state: State<AppState>, file_id: String) -> Result<(), String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let mut index = state.session_index.lock().map_err(|e| e.to_string())?;
    index.remove_record_and_file(&dir, &file_id);
    let _ = index.save(&dir);
    Ok(())
}

/// Rename a recorded session from the library: updates the substance/label in
/// the index AND renames the on-disk file (keeping its `YYYYMMDD_HHMMSS_`
/// timestamp prefix) so the library always matches what is stored.
#[tauri::command]
fn rename_session(state: State<AppState>, file_id: String, new_name: String) -> Result<(), String> {
    let new_name = new_name.trim().to_string();
    if new_name.is_empty() {
        return Err("Enter a name before renaming.".to_string());
    }
    if new_name.contains('/') || new_name.contains('\\') || new_name.contains(':') {
        return Err("Keep the name simple — no / \\ or : characters.".to_string());
    }
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let mut index = state.session_index.lock().map_err(|e| e.to_string())?;
    let Some(record) = index.records.iter_mut().find(|r| r.file_id == file_id) else {
        return Err("Session not found in the library.".to_string());
    };

    // Preserve the canonical timestamp prefix; fall back to the original stem.
    let old_path = std::path::PathBuf::from(&record.csv_path);
    let old_stem = old_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let ext = old_path
        .extension()
        .map(|e| e.to_string_lossy().to_string())
        .unwrap_or_else(|| "csv".to_string());
    let mut parts = old_stem.splitn(3, '_');
    let (date, time, rest) = (
        parts.next().unwrap_or(""),
        parts.next().unwrap_or(""),
        parts.next(),
    );
    let slug = new_name.replace(' ', "_");
    let new_stem = if !date.is_empty() && !time.is_empty() && rest.is_some() {
        format!("{}_{}_{}", date, time, slug)
    } else {
        format!("{}_{}", old_stem, slug)
    };
    let new_path = old_path.with_file_name(format!("{}.{}", new_stem, ext));

    if new_path != old_path {
        std::fs::rename(&old_path, &new_path)
            .map_err(|e| format!("Rename failed: {} (file may be open elsewhere).", e))?;
    }
    record.label = new_name.clone();
    record.substance = new_name.clone();
    record.csv_path = new_path.to_string_lossy().to_string();
    let _ = index.save(&dir);
    Ok(())
}

/// Update user notes on a recorded session. Notes are persisted in the
/// session index and do not rename files or change the substance label.
#[tauri::command]
fn update_session_notes(state: State<AppState>, file_id: String, notes: String) -> Result<(), String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let mut index = state.session_index.lock().map_err(|e| e.to_string())?;
    let Some(record) = index.records.iter_mut().find(|r| r.file_id == file_id) else {
        return Err("Session not found in the library.".to_string());
    };
    record.notes = notes;
    let _ = index.save(&dir);
    Ok(())
}

/// Delete every recorded session from disk and reset the library index.
/// Used by the "Reset & Forget" flow so a user can wipe the local library
/// without hunting individual files.
#[tauri::command]
fn clear_recordings(state: State<AppState>) -> Result<usize, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let mut index = state.session_index.lock().map_err(|e| e.to_string())?;
    let removed = clear_recordings_files(&dir, &mut index);
    state
        .csv_summaries
        .lock()
        .map_err(|e| e.to_string())?
        .clear();
    Ok(removed)
}

/// Testable core of `clear_recordings`: drop every indexed record, delete its
/// on-disk CSV, and persist the emptied index.
fn clear_recordings_files(dir: &std::path::Path, index: &mut crate::data::SessionIndex) -> usize {
    let mut removed = 0usize;
    for record in std::mem::take(&mut index.records) {
        if std::fs::remove_file(&record.csv_path).is_ok() {
            removed += 1;
        }
    }
    let _ = index.save(dir);
    removed
}

fn current_preset_name(state: &State<'_, AppState>) -> String {
    match *state.channel_count.lock().unwrap_or_else(|e| e.into_inner()) {
        3 => "3-sensor",
        4 => "4-sensor",
        _ => "6-sensor-full",
    }
    .to_string()
}

/// Score one indexed recording with the opensmell quality scorer and stash the
/// report (`quality_report`) on its `SessionRecord`. Mirrors the Python app's
/// `.osmell`/CSV import analysis (`app.py`). Dispatches on extension so an
/// indexed `.osmell` phase recording (whose `csv_path` is the bundle) is
/// analyzed from its manifest rather than misread as CSV.
fn analyze_session_file(path: &str) -> Result<opensmell::quality::QualityReport, String> {
    let p = std::path::Path::new(path);
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if ext == "osmell" {
        return analyze_osmell_file(p);
    }

    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read {}: {}", path, e))?;
    let parsed = data::csv_parse::parse_session_csv(&text)?;
    let channels: Vec<opensmell::ChannelSeries> = parsed
        .channels
        .iter()
        .map(|(id, values)| opensmell::ChannelSeries::new(id.clone(), values.clone()))
        .collect();
    let params = opensmell::QualityParams {
        adc_max: None,
        sampling_rate_hz: None,
        guess_sampling_rate_hz: parsed.guess_sampling_rate_hz,
        role: "single".to_string(),
        baseline_source: "none".to_string(),
        r0_samples: None,
        unsorted_rows: parsed.unsorted,
        non_finite_samples: parsed.non_finite,
    };
    let mut report = opensmell::compute_quality(&parsed.time, &channels, &params);
    // Surface the tolerant-parser warnings (order/delimiter/rate heuristics) so
    // they reach the quality report instead of being silently dropped. Mirrors
    // `app.py` merging parser warnings into the report notes.
    report.notes.extend(
        parsed
            .warnings
            .iter()
            .map(|w| format!("CSV parser: {}", w)),
    );
    Ok(report)
}

/// Analyze a `.osmell` bundle: carry the manifest's declared calibration
/// parameters (ADC max, sampling rate, role, baseline source, R0) into the
/// quality scorer instead of guessing them from a raw CSV.
fn analyze_osmell_file(p: &std::path::Path) -> Result<opensmell::quality::QualityReport, String> {
    let b = data::osmell_read::read_osmell(p)?;
    Ok(data::osmell_read::score_bundle(&b))
}

#[tauri::command]
fn analyze_recording(state: State<AppState>, file_id: String) -> Result<String, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let mut index = state.session_index.lock().map_err(|e| e.to_string())?;
    let path = index
        .records
        .iter()
        .find(|r| r.file_id == file_id)
        .map(|r| r.csv_path.clone())
        .ok_or_else(|| format!("No session with file_id \"{}\"", file_id))?;

    let report = analyze_session_file(&path)?;
    let json = serde_json::to_string(&report).map_err(|e| e.to_string())?;

    if let Some(r) = index.records.iter_mut().find(|r| r.file_id == file_id) {
        r.quality_report = Some(json.clone());
        if let Some(total) = report.total {
            r.quality = total;
        }
    }
    let _ = index.save(&dir);
    Ok(json)
}

/// Per-channel series for a session, time relative to the first sample (s).
/// Mirrors the Python compare panel's `_load_csv` / `_load_osmell` (viz/compare_panel.py).
#[derive(Serialize)]
pub struct SessionSeries {
    pub label: String,
    pub channels: Vec<String>,
    pub time: Vec<f64>,
    pub values: Vec<Vec<f64>>,
}

#[tauri::command]
fn export_session_copy(state: State<AppState>, file_id: String, output_path: String) -> Result<String, String> {
    let index = state.session_index.lock().map_err(|e| e.to_string())?;
    data::export::export_session_copy(&index, &file_id, std::path::Path::new(&output_path))
}

#[tauri::command]
fn export_session_osmell(state: State<AppState>, file_id: String, output_path: String) -> Result<String, String> {
    let index = state.session_index.lock().map_err(|e| e.to_string())?;
    data::export::export_session_osmell(&index, &file_id, std::path::Path::new(&output_path))
}

fn relative_seconds(ms: &[f64]) -> Vec<f64> {
    let mut out = Vec::with_capacity(ms.len());
    if let Some(t0) = ms.first() {
        for t in ms {
            out.push((t - t0) / 1000.0);
        }
    }
    out
}

fn load_session_series_for(path: &str) -> Result<SessionSeries, String> {
    let p = std::path::Path::new(path);
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "osmell" {
        let b = data::osmell_read::read_osmell(p)?;
        Ok(SessionSeries {
            label: String::new(),
            channels: b.channels.iter().map(|(id, _)| id.clone()).collect(),
            time: relative_seconds(&b.time),
            values: b.channels.iter().map(|(_, vals)| vals.clone()).collect(),
        })
    } else {
        let text = std::fs::read_to_string(p)
            .map_err(|e| format!("Failed to read {}: {}", path, e))?;
        let parsed = data::csv_parse::parse_session_csv(&text)?;
        Ok(SessionSeries {
            label: String::new(),
            channels: parsed.channels.iter().map(|(id, _)| id.clone()).collect(),
            time: relative_seconds(&parsed.time),
            values: parsed.channels.iter().map(|(_, vals)| vals.clone()).collect(),
        })
    }
}

#[tauri::command]
fn load_session_series(state: State<AppState>, file_id: String) -> Result<SessionSeries, String> {
    let index = state.session_index.lock().map_err(|e| e.to_string())?;
    let rec = index
        .records
        .iter()
        .find(|r| r.file_id == file_id)
        .ok_or_else(|| format!("No session with file_id \"{}\"", file_id))?;
    let name = std::path::Path::new(&rec.csv_path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let label = if !rec.substance.trim().is_empty() && rec.substance.trim() != "unknown" {
        rec.substance.trim().to_string()
    } else if !rec.label.trim().is_empty() {
        rec.label.trim().to_string()
    } else {
        name
    };
    let mut series = load_session_series_for(&rec.csv_path)?;
    series.label = label;
    Ok(series)
}

/// Run a saved recipe on one indexed session. The source is resolved here, not
/// in the UI, so a run can never silently use a different recording.
#[tauri::command]
fn recipe_run(
    state: State<AppState>,
    file_id: String,
    steps: Vec<recipe::RecipeStep>,
) -> Result<recipe::RecipeRun, String> {
    let index = state.session_index.lock().map_err(|e| e.to_string())?;
    let rec = index
        .records
        .iter()
        .find(|r| r.file_id == file_id)
        .ok_or_else(|| format!("No session with file_id \"{}\"", file_id))?;
    let series = load_session_series_for(&rec.csv_path)?;
    recipe::run_pipeline(&series.channels, &series.time, &series.values, &steps)
}

/// Run a recipe and save the transformed result as a `.osmell` record. The
/// bundle carries the source file, recipe id/version, content hash, and units.
#[tauri::command]
fn recipe_export_osmell(
    state: State<AppState>,
    file_id: String,
    steps: Vec<recipe::RecipeStep>,
    output_path: String,
    recipe_id: String,
    recipe_name: String,
    recipe_version: String,
) -> Result<String, String> {
    let index = state.session_index.lock().map_err(|e| e.to_string())?;
    let rec = index
        .records
        .iter()
        .find(|r| r.file_id == file_id)
        .ok_or_else(|| format!("No session with file_id \"{}\"", file_id))?;
    let series = load_session_series_for(&rec.csv_path)?;
    let run = recipe::run_pipeline(&series.channels, &series.time, &series.values, &steps)?;
    data::export::export_recipe_run_osmell(
        &index,
        &file_id,
        &run,
        data::export::RecipeExportMeta {
            id: &recipe_id,
            name: &recipe_name,
            version: &recipe_version,
            steps: &steps,
        },
        std::path::Path::new(&output_path),
    )
}

#[derive(Serialize, Deserialize)]
pub struct SessionSummary {
    pub duration_seconds: f64,
    pub n_readings: usize,
    pub start_time: f64,
    pub record_path: Option<String>,
    pub file_id: Option<String>,
    pub substance: String,
    pub quality_score: f64,
}

// === Sensor Health ===

#[tauri::command]
fn get_sensor_health(state: State<AppState>) -> Result<Vec<SensorHealthInfo>, String> {
    let readings = state.current_readings.lock().map_err(|e| e.to_string())?;
    if readings.is_empty() { return Ok(vec![]); }

    let n_channels = readings[0].len().min(8);
    // Health is assessed over a rolling ~30 s window (up to 300 @ 10 Hz) so the
    // verdict reflects the *recent* behaviour of the sensor, not hours-old data.
    let tail = readings.len().min(300);
    let start = readings.len() - tail;
    let mut health = Vec::new();

    for ch in 0..n_channels {
        let values: Vec<f64> = readings[start..].iter().filter_map(|r| r.get(ch).copied()).collect();
        if values.is_empty() { continue; }
        health.push(assess_channel_health(ch, &values));
    }
    Ok(health)
}

/// Per-channel health assessment from a rolling window of live readings.
/// Combines coefficient-of-variation stability (baseline), a first-difference
/// noise floor, and half-window drift rate, plus explicit stuck-at-zero
/// detection — a perfectly flat trace is NOT healthy, it is unresponsive.
fn assess_channel_health(channel: usize, values: &[f64]) -> SensorHealthInfo {
    let n = values.len() as f64;
    let mean = values.iter().sum::<f64>() / n;
    let std = (values.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / n).sqrt();
    let cv = if mean.abs() > 1e-9 { std / mean.abs() } else { 0.0 };

    // Noise floor: RMS of successive differences (temporal resolution).
    let noise_floor = if values.len() > 1 {
        (values.windows(2).map(|w| (w[1] - w[0]).powi(2)).sum::<f64>() / (values.len() - 1) as f64).sqrt()
    } else { 0.0 };

    // Drift rate: relative change between the first and second halves.
    let half = values.len() / 2;
    let drift_rate = if half > 0 {
        let first: f64 = values[..half].iter().sum::<f64>() / half as f64;
        let second: f64 = values[half..].iter().sum::<f64>() / (values.len() - half) as f64;
        if first.abs() > 1e-10 { (second - first).abs() / first.abs() } else { 0.0 }
    } else { 0.0 };

    // Anything with zero variance is stuck/unresponsive, whatever its level.
    let stuck = std <= 1e-9;
    let (health_score, status, recommendation) = if stuck {
        (0.0, "FAILED".to_string(),
         "No signal change — sensor unresponsive. Check wiring, power and the MQ heater.".to_string())
    } else if cv >= 0.3 || drift_rate > 0.15 {
        (0.1, "CRITICAL".to_string(),
         format!("High drift ({:.0}%) or noise — recalibrate, or replace the sensor.", drift_rate * 100.0))
    } else if cv >= 0.2 || drift_rate > 0.08 {
        (0.4, "WARNING".to_string(),
         format!("Drift rising ({:.0}%) — recalibrate the baseline soon.", drift_rate * 100.0))
    } else if cv >= 0.1 {
        (0.7, "WARNING".to_string(),
         "Elevated noise floor — monitor, baseline may need a refresh.".to_string())
    } else {
        (1.0, "OK".to_string(), "Operating normally.".to_string())
    };

    SensorHealthInfo {
        channel,
        health_score,
        mean,
        std,
        cv,
        noise_floor,
        drift_rate,
        stuck,
        status,
        recommendation,
    }
}

#[derive(Serialize, Deserialize)]
pub struct SensorHealthInfo {
    pub channel: usize,
    pub health_score: f64,
    pub mean: f64,
    pub std: f64,
    pub cv: f64,
    pub noise_floor: f64,
    pub drift_rate: f64,
    pub stuck: bool,
    pub status: String,
    pub recommendation: String,
}

/// Per-channel health of a *saved* recording — the same verdict the live monitor
/// gives, applied to a file. This is how a rig gets checked after the fact:
/// record for a minute, then ask whether the array was actually sane.
///
/// Judged on the *opening baseline*, not the whole trace: the response itself is
/// the measurement, not a fault, and scoring it would label every real exposure
/// "drift". Resting stability is what tells you whether a channel is poisoned.
#[tauri::command]
fn assess_recording_health(
    state: State<AppState>,
    file_id: String,
) -> Result<Vec<SensorHealthInfo>, String> {
    let series = load_session_series(state, file_id)?;
    Ok(series
        .values
        .iter()
        .enumerate()
        .map(|(ch, values)| {
            let n = values.len();
            let window = if n > 60 { (n / 5).clamp(30, 300) } else { n };
            assess_channel_health(ch, &values[..window.min(n)])
        })
        .collect())
}

// === Data Export ===

#[tauri::command]
fn export_labeled_data(state: State<AppState>, output_dir: String) -> Result<String, String> {
    let labeling = state.labeling.lock().map_err(|e| e.to_string())?;
    let path = std::path::Path::new(&output_dir);
    labeling.export_for_commons(path).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_readings_buffer(state: State<AppState>) -> Result<Vec<Vec<f64>>, String> {
    let readings = state.current_readings.lock().map_err(|e| e.to_string())?;
    Ok(readings.clone())
}

#[tauri::command]
fn save_session_csv(
    state: State<AppState>,
    output_path: String,
    channel_names: Option<Vec<String>>,
) -> Result<String, String> {
    let readings = state.current_readings.lock().map_err(|e| e.to_string())?;
    if readings.is_empty() {
        return Err("No readings to save".to_string());
    }

    let mut wtr = csv::Writer::from_path(&output_path).map_err(|e| e.to_string())?;
    let n_channels = readings[0].len();
    let header: Vec<String> = channel_names
        .filter(|v| v.len() == n_channels)
        .unwrap_or_else(|| (0..n_channels).map(|i| format!("CH{}", i + 1)).collect());
    wtr.write_record(&header).map_err(|e| e.to_string())?;

    for row in readings.iter() {
        let record: Vec<String> = row.iter().map(|v| format!("{:.6}", v)).collect();
        wtr.write_record(&record).map_err(|e| e.to_string())?;
    }
    wtr.flush().map_err(|e| e.to_string())?;
    Ok(format!("Saved {} readings to {}", readings.len(), output_path))
}

/// Write an image (as a `data:image/png;base64,...` URL produced by a canvas
/// `toDataURL`) to a user-chosen path. Powers the "Export PNG" actions so
/// fingerprints, traces and compare views can be shared without a screenshot.
#[tauri::command]
fn save_png_data_url(path: String, data_url: String) -> Result<String, String> {
    use base64::Engine as _;
    let b64 = data_url
        .split_once(',')
        .map(|(_, d)| d)
        .unwrap_or(&data_url);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| format!("Invalid image data: {}", e))?;
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(format!("Saved image to {}", path))
}

// === Dataset catalog download (fetched straight from the source; never rehosted) ===

#[derive(Serialize, Clone)]
struct DatasetProgress {
    filename: String,
    received: u64,
    total: Option<u64>,
    paused: bool,
}

#[derive(Serialize, Clone)]
struct DatasetBatchProgress {
    filename: String,
    files_done: usize,
    files_total: usize,
    received: u64,
    total: Option<u64>,
    paused: bool,
}

#[derive(serde::Deserialize, Clone)]
struct BatchSpec {
    url: String,
    filename: String,
}

/// Async + off-thread: a download must never block the UI event loop.
#[tauri::command]
async fn dataset_download(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    url: String,
    filename: String,
) -> Result<data::dataset_io::DownloadOutcome, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let dest_dir = data::dataset_io::datasets_dir(&dir);
    let control = Arc::new(data::dataset_io::DownloadControl::default());
    {
        let mut map = state.dataset_downloads.lock().map_err(|e| e.to_string())?;
        map.insert(filename.clone(), control.clone());
    }

    let tname = filename.clone();
    let app2 = app.clone();
    let ctl = control.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        data::dataset_io::download_url(
            &dest_dir,
            &url,
            &tname,
            None,
            &ctl,
            |received, total, paused| {
                let _ = app2.emit(
                    "dataset-download-progress",
                    DatasetProgress { filename: tname.clone(), received, total, paused },
                );
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?;

    if let Ok(mut map) = state.dataset_downloads.lock() {
        map.remove(&filename);
    }
    result
}

/// Fetch an explicit list of files into one corpus folder. Used by sources such
/// as Zenodo that expose a handful of CSVs instead of a single archive.
#[tauri::command]
async fn dataset_download_batch(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    dest_name: String,
    files: Vec<BatchSpec>,
) -> Result<data::dataset_io::BatchOutcome, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let safe_dest = data::dataset_io::safe_relative(&dest_name)?;
    let dest = data::dataset_io::datasets_dir(&dir).join(safe_dest);
    let control = Arc::new(data::dataset_io::DownloadControl::default());
    {
        let mut map = state.dataset_downloads.lock().map_err(|e| e.to_string())?;
        map.insert(dest_name.clone(), control.clone());
    }
    let key = dest_name.clone();
    let app2 = app.clone();
    let ctl = control.clone();
    let files: Vec<data::dataset_io::BatchFile> = files
        .into_iter()
        .map(|f| data::dataset_io::BatchFile {
            url: f.url,
            path: f.filename,
            expected_size: None,
        })
        .collect();
    let result = tauri::async_runtime::spawn_blocking(move || {
        data::dataset_io::download_batch(&dest, &files, &ctl, |done, total, received, total_bytes, paused| {
            let _ = app2.emit(
                "dataset-batch-progress",
                DatasetBatchProgress {
                    filename: key.clone(),
                    files_done: done,
                    files_total: total,
                    received,
                    total: total_bytes,
                    paused,
                },
            );
        })
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Ok(mut map) = state.dataset_downloads.lock() {
        map.remove(&dest_name);
    }
    result
}

/// Download a filtered subtree from a public Hugging Face dataset repo. The
/// source is still Hugging Face; we only fetch the requested paths and write
/// them under the local corpus folder. No data is mirrored or rehosted.
#[tauri::command]
async fn dataset_download_tree(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    repo: String,
    include: String,
    exclude: Vec<String>,
    dest_name: String,
) -> Result<data::dataset_io::BatchOutcome, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let safe_dest = data::dataset_io::safe_relative(&dest_name)?;
    let dest = data::dataset_io::datasets_dir(&dir).join(safe_dest);
    let control = Arc::new(data::dataset_io::DownloadControl::default());
    {
        let mut map = state.dataset_downloads.lock().map_err(|e| e.to_string())?;
        map.insert(dest_name.clone(), control.clone());
    }
    let key = dest_name.clone();
    let app2 = app.clone();
    let ctl = control.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(std::time::Duration::from_secs(90)))
            .build()
            .into();
        let api = format!(
            "https://huggingface.co/api/datasets/{}/tree/main?recursive=true&expand=false",
            repo
        );
        let resp = agent
            .get(&api)
            .header("User-Agent", "Osmograph/0.1 dataset-import")
            .call()
            .map_err(|e| format!("Could not list the Hugging Face dataset: {e}"))?;
        let items: Vec<serde_json::Value> = serde_json::from_reader(resp.into_body().into_reader())
            .map_err(|e| format!("Could not read the Hugging Face file listing: {e}"))?;
        let mut files: Vec<data::dataset_io::BatchFile> = Vec::new();
        for item in items {
            if item.get("type").and_then(|v| v.as_str()) != Some("file") {
                continue;
            }
            let Some(path) = item.get("path").and_then(|v| v.as_str()) else { continue };
            if !path.starts_with(&include)
                || !path.to_ascii_lowercase().ends_with(".csv")
                || exclude.iter().any(|fragment| path.contains(fragment))
            {
                continue;
            }
            let encoded = path
                .split('/')
                .map(|part| urlencoding::encode(part).into_owned())
                .collect::<Vec<_>>()
                .join("/");
            files.push(data::dataset_io::BatchFile {
                url: format!("https://huggingface.co/datasets/{}/resolve/main/{}", repo, encoded),
                path: path.to_string(),
                expected_size: item.get("size").and_then(|v| v.as_u64()),
            });
        }
        if files.is_empty() {
            return Err(format!("No CSV files found under {include}."));
        }
        data::dataset_io::download_batch(&dest, &files, &ctl, |done, total, received, total_bytes, paused| {
            let _ = app2.emit(
                "dataset-batch-progress",
                DatasetBatchProgress {
                    filename: key.clone(),
                    files_done: done,
                    files_total: total,
                    received,
                    total: total_bytes,
                    paused,
                },
            );
        })
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Ok(mut map) = state.dataset_downloads.lock() {
        map.remove(&dest_name);
    }
    result
}

#[tauri::command]
fn dataset_control(state: State<AppState>, filename: String, action: String) -> Result<(), String> {
    let map = state.dataset_downloads.lock().map_err(|e| e.to_string())?;
    if let Some(c) = map.get(&filename) {
        match action.as_str() {
            "pause" => c.set_paused(true),
            "resume" => c.set_paused(false),
            "cancel" => c.cancel(),
            other => return Err(format!("Unknown action: {other}")),
        }
    }
    Ok(())
}

#[tauri::command]
fn dataset_extract(
    state: State<AppState>,
    path: String,
    dest_name: Option<String>,
) -> Result<Vec<String>, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let archive = std::path::Path::new(&path);
    let derived = archive
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .ok_or_else(|| "The archive has no filename to derive a folder from.".to_string())?;
    let safe_dest = data::dataset_io::safe_relative(
        dest_name.as_deref().unwrap_or(&derived),
    )?;
    let dest = data::dataset_io::datasets_dir(&dir).join(safe_dest);
    let csvs = data::dataset_io::extract_csvs(archive, &dest)?;
    Ok(csvs.into_iter().map(|p| p.to_string_lossy().into_owned()).collect())
}

#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ArchiveSpec {
    archive: String,
    dest_name: String,
}

#[derive(Serialize, Clone)]
struct ArchiveRecovery {
    archive: String,
    dest: String,
    files: Vec<String>,
    extracted: bool,
    error: Option<String>,
}

/// Finish archives that were downloaded but never extracted (for example after
/// an app update, a crash, or an older build that left the zip beside an empty
/// `datasets/extracted` directory). Only caller-listed archives are touched.
#[tauri::command]
fn dataset_recover_archives(
    state: State<AppState>,
    archives: Vec<ArchiveSpec>,
) -> Result<Vec<ArchiveRecovery>, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let datasets = data::dataset_io::datasets_dir(&dir);
    let mut out = Vec::new();
    for spec in archives {
        let name = std::path::Path::new(&spec.archive)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        if name.is_empty() || name != spec.archive {
            out.push(ArchiveRecovery {
                archive: spec.archive,
                dest: String::new(),
                files: Vec::new(),
                extracted: false,
                error: Some("Unsafe archive filename.".to_string()),
            });
            continue;
        }
        let archive = datasets.join(&name);
        if !archive.is_file() {
            continue;
        }
        let dest_name = data::dataset_io::safe_relative(&spec.dest_name)?;
        let dest = datasets.join(dest_name);
        let existing = data::manifest::recording_paths(&dest).unwrap_or_default();
        if !existing.is_empty() {
            out.push(ArchiveRecovery {
                archive: name,
                dest: dest.to_string_lossy().into_owned(),
                files: existing
                    .into_iter()
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect(),
                extracted: false,
                error: None,
            });
            continue;
        }
        match data::dataset_io::extract_csvs(&archive, &dest) {
            Ok(csvs) => out.push(ArchiveRecovery {
                archive: name,
                dest: dest.to_string_lossy().into_owned(),
                files: csvs
                    .into_iter()
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect(),
                extracted: true,
                error: None,
            }),
            Err(err) => out.push(ArchiveRecovery {
                archive: name,
                dest: dest.to_string_lossy().into_owned(),
                files: Vec::new(),
                extracted: false,
                error: Some(err),
            }),
        }
    }
    Ok(out)
}

/// Summaries for every non-empty corpus folder under `datasets/`.
#[tauri::command]
fn dataset_collections(
    state: State<AppState>,
) -> Result<Vec<data::manifest::CollectionSummary>, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    data::manifest::scan_collections(&dir)
}

/// Write or refresh `collection.json` for one on-disk corpus.
#[tauri::command]
fn dataset_write_manifest(
    state: State<AppState>,
    dest_name: String,
    meta: data::manifest::CollectionMeta,
    if_missing: Option<bool>,
) -> Result<data::manifest::CollectionSummary, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    data::manifest::write_manifest(&dir, &dest_name, &meta, if_missing.unwrap_or(false))
}

/// Re-hash a collection against its manifest and report missing, changed, or
/// unlisted recordings. Runs on demand so a 300-file corpus never stalls boot.
#[tauri::command]
fn dataset_verify(
    state: State<AppState>,
    dest_name: String,
) -> Result<data::manifest::ManifestVerification, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    data::manifest::verify_collection(&dir, &dest_name)
}

/// Hide or restore a collection without deleting a single downloaded file.
/// Hiding drops its rows from the index and records the collection id so the
/// filesystem scan cannot silently re-add them on the next launch.
#[tauri::command]
fn set_collection_hidden(
    state: State<AppState>,
    collection_id: String,
    hidden: bool,
) -> Result<(), String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let mut index = state.session_index.lock().map_err(|e| e.to_string())?;
    if collection_id.trim().is_empty() {
        return Err("Missing collection id.".to_string());
    }
    if hidden {
        index.records.retain(|r| r.collection_id != collection_id);
        if !index.hidden_collections.iter().any(|id| id == &collection_id) {
            index.hidden_collections.push(collection_id);
        }
    } else {
        index.hidden_collections.retain(|id| id != &collection_id);
    }
    index.save(&dir)
}

// === Fleet Management ===

#[derive(Serialize, Deserialize, Clone)]
pub struct FleetSensorState {
    pub name: String,
    pub value: f64,
    pub health: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct FleetDeviceState {
    pub id: String,
    pub name: String,
    pub status: String,
    pub port: String,
    pub n_channels: usize,
    pub firmware_version: String,
    pub uptime_seconds: f64,
    pub ip: String,
    /// Human/Machine label describing what the device is: "osmograph-e-nose"
    /// for a recognised ESP32 e-nose, or "unknown-usb" / "unknown-mdns" so the
    /// UI can clearly mark anything that is not (yet) confirmed to be an e-nose.
    pub kind: String,
    /// True when the device is a recognised ESP32-family e-nose (known VID:PID
    /// or advertises the _osmograph._tcp service). Unknown devices are still
    /// listed — never hidden — so DIY/indie builders are not locked out.
    pub is_recognized: bool,
    pub sensors: Vec<FleetSensorState>,
}

fn default_sensors(n: usize) -> Vec<FleetSensorState> {
    (1..=n.max(1))
        .map(|i| FleetSensorState {
            name: format!("CH{}", i),
            value: 0.0,
            health: "OK".to_string(),
        })
        .collect()
}

// --- Network discovery: mDNS `_osmograph._tcp` + OSM INFO probe ---

#[derive(Serialize, Deserialize, Clone)]
pub struct DiscoveredDevice {
    pub fullname: String,
    pub host: String,
    pub ip: String,
    pub port: u16,
    pub firmware_version: String,
    pub n_channels: usize,
}

/// Connect to an OSM TCP server and read its first line (INFO,<id>,<fw>,<n>).
fn probe_osm_info(host: &str, port: u16) -> Option<(String, usize)> {
    use std::net::ToSocketAddrs;
    let addr = (host, port).to_socket_addrs().ok()?.next()?;
    let mut stream = std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(1500)).ok()?;
    stream.set_read_timeout(Some(Duration::from_millis(1500))).ok()?;
    let mut line = String::new();
    BufReader::new(&mut stream).read_line(&mut line).ok()?;
    let parts: Vec<&str> = line.trim().split(',').collect();
    if parts.len() < 4 || parts[0] != "INFO" {
        return None;
    }
    let fw = parts[2].trim().to_string();
    let n = parts[3].trim().parse().unwrap_or(0);
    Some((fw, n))
}

/// Browse for `_osmograph._tcp.local.` services and resolve each to an OSM endpoint.
fn mdns_discover(timeout: Duration) -> Vec<DiscoveredDevice> {
    use mdns_sd::{ServiceDaemon, ServiceEvent};
    let daemon = match ServiceDaemon::new() {
        Ok(d) => d,
        Err(e) => {
            log::warn!("mDNS daemon failed: {}", e);
            return Vec::new();
        }
    };
    let receiver = match daemon.browse("_osmograph._tcp.local.") {
        Ok(r) => r,
        Err(e) => {
            log::warn!("mDNS browse failed: {}", e);
            let _ = daemon.shutdown();
            return Vec::new();
        }
    };
    let deadline = std::time::Instant::now() + timeout;
    let mut devices: Vec<DiscoveredDevice> = Vec::new();
    loop {
        let now = std::time::Instant::now();
        if now >= deadline {
            break;
        }
        match receiver.recv_timeout(deadline - now) {
            Ok(ServiceEvent::ServiceResolved(info)) => {
                let fullname = info.get_fullname().to_string();
                if devices.iter().any(|d| d.fullname == fullname) {
                    continue;
                }
                let host = info.get_hostname().trim_end_matches('.').to_string();
                let port = info.get_port();
                let addrs = info.get_addresses();
                let ip = addrs.iter().find(|a| a.is_ipv4()).or_else(|| addrs.iter().next())
                    .map(|a| a.to_string()).unwrap_or_default();
                let connect_host = if ip.is_empty() { host.as_str() } else { ip.as_str() };
                let (firmware_version, n_channels) = probe_osm_info(connect_host, port)
                    .unwrap_or(("unknown".to_string(), 0));
                devices.push(DiscoveredDevice {
                    fullname,
                    host,
                    ip,
                    port,
                    firmware_version,
                    n_channels,
                });
            }
            Ok(_) => continue,
            Err(_) => break,
        }
    }
    let _ = daemon.shutdown();
    devices
}

#[tauri::command]
fn find_osmograph_devices() -> Result<Vec<DiscoveredDevice>, String> {
    Ok(mdns_discover(Duration::from_secs(2)))
}

#[tauri::command]
fn fleet_scan(state: State<AppState>) -> Result<Vec<FleetDeviceState>, String> {
    let mut devices: Vec<FleetDeviceState> = Vec::new();

    for (i, p) in list_serial_ports()?.iter().enumerate() {
        if let Some(d) = serial_fleet_entry(i, &p.name, &p.description) {
            devices.push(d);
        }
    }

    for d in mdns_discover(Duration::from_secs(4)) {
        let n = if d.n_channels > 0 { d.n_channels } else { 6 };
        devices.push(FleetDeviceState {
            id: format!("mdns-{}", d.fullname),
            name: d.host.clone(),
            status: "online".to_string(),
            port: format!("TCP:{}", d.port),
            n_channels: n,
            firmware_version: d.firmware_version,
            uptime_seconds: 0.0,
            ip: d.ip,
            // Only _osmograph._tcp services are browsed, so every mDNS hit is a
            // confirmed Osmograph e-nose advertising over the network.
            kind: "osmograph-e-nose".to_string(),
            is_recognized: true,
            sensors: default_sensors(n),
        });
    }

    let mut fleet = state.fleet.lock().map_err(|e| e.to_string())?;
    *fleet = devices.clone();
    Ok(devices)
}

#[tauri::command]
fn fleet_add_device(state: State<AppState>, name: String, port: String) -> Result<FleetDeviceState, String> {
    // Manual add — the target may not be a physically-present USB/BT device, so
    // always create an offline, unverified manual entry rather than requiring it
    // to be enumerated (unlike the auto-scan path).
    let device = FleetDeviceState {
        id: format!("device-{}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis()),
        name,
        status: "offline".to_string(),
        port,
        n_channels: 6,
        firmware_version: "unknown".to_string(),
        uptime_seconds: 0.0,
        ip: String::new(),
        kind: "manual-add".to_string(),
        is_recognized: false,
        sensors: default_sensors(6),
    };
    let mut fleet = state.fleet.lock().map_err(|e| e.to_string())?;
    fleet.push(device.clone());
    Ok(device)
}

#[tauri::command]
fn fleet_remove_device(state: State<AppState>, device_id: String) -> Result<(), String> {
    let mut fleet = state.fleet.lock().map_err(|e| e.to_string())?;
    fleet.retain(|d| d.id != device_id);
    Ok(())
}

#[tauri::command]
fn fleet_get_all(state: State<AppState>) -> Result<Vec<FleetDeviceState>, String> {
    let fleet = state.fleet.lock().map_err(|e| e.to_string())?;
    Ok(fleet.clone())
}

// === OLED Configuration ===

#[derive(Serialize, Deserialize, Clone)]
pub struct OledConfig {
    pub screen_size: String,
    pub layout: String,
    pub rotation: u16,
    pub cycle_interval_secs: u16,
}

impl Default for OledConfig {
    fn default() -> Self {
        Self {
            screen_size: "128x64".into(),
            layout: "overview".into(),
            rotation: 0,
            cycle_interval_secs: 5,
        }
    }
}

#[tauri::command]
fn oled_get_config(state: State<AppState>) -> Result<OledConfig, String> {
    let cfg = state.oled_config.lock().map_err(|e| e.to_string())?;
    Ok(cfg.clone())
}

#[tauri::command]
fn oled_set_config(state: State<AppState>, config: OledConfig) -> Result<OledConfig, String> {
    let mut cfg = state.oled_config.lock().map_err(|e| e.to_string())?;
    *cfg = config.clone();
    Ok(config)
}

// === Buzzer Configuration ===

#[derive(Serialize, Deserialize, Clone)]
pub struct BuzzerConfig {
    pub warning_pattern: String,
    pub critical_pattern: String,
    pub emergency_pattern: String,
    pub volume: u8,
    pub frequency_hz: u16,
}

impl Default for BuzzerConfig {
    fn default() -> Self {
        Self {
            warning_pattern: "double".into(),
            critical_pattern: "continuous".into(),
            emergency_pattern: "continuous".into(),
            volume: 70,
            frequency_hz: 2000,
        }
    }
}

#[tauri::command]
fn buzzer_get_config(state: State<AppState>) -> Result<BuzzerConfig, String> {
    let cfg = state.buzzer_config.lock().map_err(|e| e.to_string())?;
    Ok(cfg.clone())
}

#[tauri::command]
fn buzzer_set_config(state: State<AppState>, config: BuzzerConfig) -> Result<BuzzerConfig, String> {
    let mut cfg = state.buzzer_config.lock().map_err(|e| e.to_string())?;
    *cfg = config.clone();
    Ok(config)
}

/// Buzzer alert payload forwarded to the frontend on anomaly escalation.
#[derive(Serialize, Deserialize, Clone)]
pub struct BuzzerAlertEvent {
    pub alert_level: u8,
    pub alert_name: String,
    pub consecutive_anomalies: usize,
    pub pattern: String,
    pub volume: u8,
    pub frequency_hz: u16,
}

#[derive(Clone, serde::Serialize)]
pub struct ErrorDialogueEvent {
    pub title: String,
    pub message: String,
}

fn emit_error_dialogue(app: &tauri::AppHandle, title: impl Into<String>, message: impl Into<String>) {
    let _ = app.emit(
        "error-dialogue",
        ErrorDialogueEvent {
            title: title.into(),
            message: message.into(),
        },
    );
}

// === Detection Configuration ===

#[tauri::command]
fn detection_get_config(state: State<AppState>) -> Result<opensmell::DetectionConfig, String> {
    let cfg = state.detection_config.lock().map_err(|e| e.to_string())?;
    Ok(cfg.clone())
}

#[tauri::command]
fn detection_set_config(
    state: State<AppState>,
    config: opensmell::DetectionConfig,
) -> Result<opensmell::DetectionConfig, String> {
    {
        let mut fail_safe = state.fail_safe.lock().map_err(|e| e.to_string())?;
        fail_safe.set_config(config.clone());
    }
    {
        let mut detector = state.detector.lock().map_err(|e| e.to_string())?;
        detector.set_config(config.clone());
    }
    {
        let mut cfg = state.detection_config.lock().map_err(|e| e.to_string())?;
        *cfg = config.clone();
    }
    Ok(config)
}

/// Apply a Vial's declared anomaly profile to that Vial's own detector.
/// The detector is created on first use and kept for the session; the base
/// app's detector is untouched.
#[tauri::command]
fn vial_detection_set_config(
    state: State<AppState>,
    vial_id: String,
    channels: usize,
    config: opensmell::DetectionConfig,
) -> Result<(), String> {
    let n = channels.max(1);
    let mut detectors = state.vial_detectors.lock().map_err(|e| e.to_string())?;
    let detector = detectors
        .entry(vial_id.clone())
        .or_insert_with(|| FailSafeSystem::new(n));
    // Channel count is fixed at construction. A layout change (a different rig
    // or a replay with a different width) starts a fresh detector rather than
    // scoring a 6-channel profile against a 2-channel array.
    if detector.n_channels != n {
        *detector = FailSafeSystem::new(n);
    }
    detector.set_config(config);
    state
        .vial_sample_times
        .lock()
        .map_err(|e| e.to_string())?
        .insert(vial_id, None);
    Ok(())
}

/// Feed one live reading to a Vial's detector and return its own verdict.
#[tauri::command]
fn vial_detection_ingest(
    state: State<AppState>,
    vial_id: String,
    reading: Vec<f64>,
) -> Result<FailSafeResult, String> {
    let mut detectors = state.vial_detectors.lock().map_err(|e| e.to_string())?;
    let detector = detectors
        .get_mut(&vial_id)
        .ok_or_else(|| "This Vial has no detector; open its workspace first.".to_string())?;
    let mut times = state.vial_sample_times.lock().map_err(|e| e.to_string())?;
    let last = times.entry(vial_id).or_insert(None);
    let dt_s = advance_sample_gate(last, detector.sample_period_s());
    detector.detect_with_dt(&reading, dt_s).map_err(|e| e.to_string())
}

/// Drop a Vial's detector when its workspace closes.
#[tauri::command]
fn vial_detection_reset(state: State<AppState>, vial_id: String) -> Result<(), String> {
    state
        .vial_detectors
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&vial_id);
    state
        .vial_sample_times
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&vial_id);
    Ok(())
}

// === Data Commons ===

#[tauri::command]
fn commons_submit(csv_path: String, metadata_path: String, data_dir: String) -> Result<ContributionInfo, String> {
    let pipeline = data_commons::VerificationPipeline::new(std::path::Path::new(&data_dir));
    let contribution = pipeline.submit(
        std::path::Path::new(&csv_path),
        std::path::Path::new(&metadata_path),
    ).map_err(|e| e.to_string())?;
    Ok(ContributionInfo {
        id: contribution.id,
        substance: contribution.substance,
        quality_score: contribution.quality_score,
        status: format!("{:?}", contribution.status),
        n_samples: contribution.n_samples,
        n_channels: contribution.n_channels,
        verification_log: contribution.verification_log,
    })
}

#[tauri::command]
fn export_and_submit_commons(
    state: State<AppState>,
    data_dir: String,
) -> Result<Vec<ContributionInfo>, String> {
    let dir = std::path::Path::new(&data_dir);
    // Export labeled data — writes session_*.csv / session_*.json into dir.
    {
        let labeling = state.labeling.lock().map_err(|e| e.to_string())?;
        labeling.export_for_commons(dir).map_err(|e| e.to_string())?;
    }
    // Submit every exported session pair.
    let pipeline = data_commons::VerificationPipeline::new(dir);
    let mut results = Vec::new();
    let mut entries: Vec<_> = std::fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in &entries {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("csv") {
            continue;
        }
        let mut json_p = p.clone();
        json_p.set_extension("json");
        if !json_p.exists() {
            continue;
        }
        let contribution = pipeline
            .submit(&p, &json_p)
            .map_err(|e| e.to_string())?;
        results.push(ContributionInfo {
            id: contribution.id,
            substance: contribution.substance,
            quality_score: contribution.quality_score,
            status: format!("{:?}", contribution.status),
            n_samples: contribution.n_samples,
            n_channels: contribution.n_channels,
            verification_log: contribution.verification_log,
        });
    }
    if results.is_empty() {
        return Err("No labeled sessions exported for submission".into());
    }
    Ok(results)
}

#[derive(Serialize, Deserialize)]
pub struct ContributionInfo {
    pub id: String,
    pub substance: String,
    pub quality_score: f64,
    pub status: String,
    pub n_samples: usize,
    pub n_channels: usize,
    pub verification_log: Vec<String>,
}

fn to_contribution_info(c: &data_commons::Contribution) -> ContributionInfo {
    ContributionInfo {
        id: c.id.clone(),
        substance: c.substance.clone(),
        quality_score: c.quality_score,
        status: format!("{:?}", c.status),
        n_samples: c.n_samples,
        n_channels: c.n_channels,
        verification_log: c.verification_log.clone(),
    }
}

// === Data Hub ===

#[derive(Serialize, Deserialize)]
pub struct HubEntry {
    pub id: String,
    pub contributor: String,
    pub substance: String,
    pub device_id: String,
    pub submitted_at: String,
    pub quality_score: f64,
    pub status: String,
    pub n_samples: usize,
    pub n_channels: usize,
    pub verification_log: Vec<String>,
    pub data_path: String,
}

#[tauri::command]
fn hub_list(data_dir: String) -> Result<Vec<HubEntry>, String> {
    let pipeline = data_commons::VerificationPipeline::new(std::path::Path::new(&data_dir));
    let all = pipeline.list_all().map_err(|e| e.to_string())?;
    Ok(all
        .into_iter()
        .map(|c| HubEntry {
            id: c.id.clone(),
            contributor: c.contributor.clone(),
            substance: c.substance.clone(),
            device_id: c.device_id.clone(),
            submitted_at: c.submitted_at.to_rfc3339(),
            quality_score: c.quality_score,
            status: format!("{:?}", c.status),
            n_samples: c.n_samples,
            n_channels: c.n_channels,
            verification_log: c.verification_log,
            data_path: c.data_path.to_string_lossy().to_string(),
        })
        .collect())
}

#[tauri::command]
fn hub_approve(data_dir: String, id: String) -> Result<ContributionInfo, String> {
    let pipeline = data_commons::VerificationPipeline::new(std::path::Path::new(&data_dir));
    let c = pipeline.approve(&id).map_err(|e| e.to_string())?;
    Ok(to_contribution_info(&c))
}

#[tauri::command]
fn hub_reject(data_dir: String, id: String, reason: String) -> Result<ContributionInfo, String> {
    let pipeline = data_commons::VerificationPipeline::new(std::path::Path::new(&data_dir));
    let reason = if reason.trim().is_empty() {
        "Rejected by reviewer"
    } else {
        reason.trim()
    };
    let c = pipeline.reject(&id, reason).map_err(|e| e.to_string())?;
    Ok(to_contribution_info(&c))
}

#[tauri::command]
fn hub_publish(data_dir: String, id: String) -> Result<ContributionInfo, String> {
    let pipeline = data_commons::VerificationPipeline::new(std::path::Path::new(&data_dir));
    let c = pipeline.publish(&id).map_err(|e| e.to_string())?;
    Ok(to_contribution_info(&c))
}

/// Import an external/research CSV into the library and recordings directory.
#[tauri::command]
fn hub_import_csv(state: State<'_, AppState>, path: String) -> Result<data::SessionRecord, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let mut index = state.session_index.lock().map_err(|e| e.to_string())?;
    data::hub::import_external_csv(&dir, &mut index, std::path::Path::new(&path))
}

// === Hugging Face community sync ===

#[tauri::command]
fn hf_list(repo: String) -> Result<Vec<data::hub::HfFile>, String> {
    data::hub::hf_list_dataset_files(&repo)
}

#[tauri::command]
fn hf_download(
    state: State<'_, AppState>,
    repo: String,
    filename: String,
) -> Result<String, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let dest = data::hub::hf_download_file(&dir, &repo, &filename)?;
    let ext = data::hub::download_extension(&filename);
    if ext == "csv" {
        let mut index = state.session_index.lock().map_err(|e| e.to_string())?;
        let rec = data::hub::import_external_csv(&dir, &mut index, std::path::Path::new(&dest))?;
        Ok(format!(
            "Downloaded and imported '{}' as session '{}' (file_id {}).",
            filename, rec.substance, rec.file_id
        ))
    } else {
        Ok(format!("Downloaded '{}' to {}", filename, dest))
    }
}

#[tauri::command]
fn hf_set_token(token: String) -> Result<String, String> {
    data::hub::set_hf_token(&token)?;
    Ok("Hugging Face write token held in memory for this session (never written to disk)".to_string())
}

#[tauri::command]
fn hf_has_token() -> Result<bool, String> {
    Ok(data::hub::has_hf_token())
}

#[tauri::command]
fn hf_clear_token() -> Result<(), String> {
    data::hub::clear_hf_token();
    Ok(())
}

/// Upload a `Published` contribution's data to a HF dataset. Only
/// human-vetted (approved + published) contributions are eligible. The write
/// token is taken from the in-memory session value (set via `hf_set_token`
/// from the user's prompt); it is never read from disk or embedded.
#[tauri::command]
fn hf_upload(
    data_dir: String,
    repo: String,
    id: String,
    commit_message: Option<String>,
) -> Result<String, String> {
    let pipeline = data_commons::VerificationPipeline::new(std::path::Path::new(&data_dir));
    let c = pipeline.get(&id).map_err(|e| e.to_string())?;
    if !matches!(c.status, data_commons::ContributionStatus::Published) {
        return Err(format!(
            "Contribution {} must be human-reviewed and Published before upload (status {:?}). Approve then Publish it in the Data Hub first.",
            id, c.status
        ));
    }
    let csv = if c.data_path.is_file() {
        c.data_path.clone()
    } else {
        // Fall back to the file next to the metadata if paths moved.
        c.metadata_path.with_extension("csv")
    };
    if !csv.is_file() {
        return Err(format!("Data file missing for contribution {}: {}", id, csv.display()));
    }
    let default_msg = format!("OpenSmell session {} ({})", c.substance, c.id.chars().take(8).collect::<String>());
    let msg = commit_message.filter(|m| !m.trim().is_empty()).unwrap_or(default_msg);
    let committed = data::hub::hf_upload_csv(&repo, &csv, &msg)?;
    Ok(format!("Uploaded {} as '{}'", csv.file_name().unwrap_or_default().to_string_lossy(), committed))
}
// === Burn-In tracker ===

/// Path next to the recordings dir that persists `.burnin.json`.
fn burnin_dir(state: &State<'_, AppState>) -> std::path::PathBuf {
    state
        .recordings_dir
        .lock()
        .map(|d| d.clone())
        .unwrap_or_else(|_| std::env::temp_dir().join("osmograph"))
}

#[tauri::command]
fn burnin_get_status(state: State<'_, AppState>) -> Result<burnin::BurnInStatus, String> {
    burnin::get_status(&burnin_dir(&state))
}

#[tauri::command]
fn burnin_start(state: State<'_, AppState>, hours: Option<f64>) -> Result<burnin::BurnInStatus, String> {
    burnin::start(&burnin_dir(&state), hours)
}

#[tauri::command]
fn burnin_reset(state: State<'_, AppState>, hours: Option<f64>) -> Result<burnin::BurnInStatus, String> {
    burnin::reset(&burnin_dir(&state), hours)
}

// === Tauri Entry ===

/// Open an HTTPS URL in the user's default browser. There is exactly one
/// opener in the app (release pages, Vial submission, issue reports); it
/// refuses every other scheme so a payload can never hand the OS a hostile URL.
#[tauri::command]
fn open_https_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("Refusing to open a non-HTTPS URL.".to_string());
    }
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", "", &url]);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(&url);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&url);
        c
    };
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open your browser: {e}"))
}

#[tauri::command]
fn get_data_dir() -> Result<String, String> {
    let dir = dirs::data_local_dir()
        .unwrap_or_else(|| std::env::temp_dir())
        .join("osmograph");
    let _ = std::fs::create_dir_all(&dir);
    Ok(dir.to_string_lossy().to_string())
}

/// Smellability (MOX feasibility) check for a substance id.
///
/// Runs the thermodynamic feasibility chain (identity -> volatility ->
/// headspace concentration -> MOX redox) against the `opensmell` Rust SDK's
/// bundled reference compound dataset. Returns `None` when the substance is not
/// in the bundled set (the full catalogue lives in the Python/TypeScript
/// reference).
#[tauri::command]
fn run_smellability_check(
    entity_id: String,
    kind: String,
    sensor_count: Option<usize>,
    library_substances: Option<Vec<String>>,
) -> Result<Option<opensmell::smellability::FeasibilityVerdict>, String> {
    let opts = opensmell::smellability::ChainOptions {
        sensor_count,
        library_substances,
        temp_c: None,
    };
    Ok(opensmell::smellability::resolve_and_run(&entity_id, &kind, &opts))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {    env_logger::init();
    let state = AppState::default();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // A second launch (regular shortcut reopen, or right-clicking the
            // icon) must focus the existing window instead of spawning a
            // second, oversized one that covers the screen and blocks the
            // current flash popup/modal.
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            list_serial_ports,
            connect_serial,
            disconnect_serial,
            get_serial_status,
            connect_wifi,
            disconnect_wifi,
            get_wifi_status,
            list_ble_devices,
            connect_ble,
            disconnect_ble,
            get_ble_status,
            detect_board,
            flash_firmware,
            check_flash_toolchain,
            erase_flash,
            read_mac,
            ingest_reading,
            ingest_reading_with_failsafe,
            streaming_start,
            streaming_stop,
            streaming_status,
            label_sample,
            get_labeling_stats,
            get_detector_state,
            get_learning_progress,
            calibrate_baseline,
            start_session,
            stop_session,
            start_phase_recording,
            stop_phase_recording,
            cancel_phase_recording,
            get_phase_recorder_state,
            get_readings_buffer,
            run_smellability_check,
            get_sensor_health,
            assess_recording_health,
            export_labeled_data,
            save_session_csv,
            get_recordings_dir,
            dataset_dir,
            audit_rig,
            open_path,
            list_recordings,
            import_recordings,
            import_paths,
            save_png_data_url,
            dataset_download,
            dataset_download_batch,
            dataset_download_tree,
            dataset_control,
            dataset_extract,
            dataset_recover_archives,
            dataset_collections,
            dataset_write_manifest,
            dataset_verify,
            get_session_index,
            install_playground_sample,
            remove_session,
            set_collection_hidden,
            rename_session,
            update_session_notes,
            clear_recordings,
            analyze_recording,
            export_session_copy,
            export_session_osmell,
            load_session_series,
            fleet_scan,
            fleet_add_device,
            fleet_remove_device,
            fleet_get_all,
            find_osmograph_devices,
            oled_get_config,
            oled_set_config,
            buzzer_get_config,
            buzzer_set_config,
            detection_get_config,
            detection_set_config,
            vial_detection_set_config,
            vial_detection_ingest,
            vial_detection_reset,
            commons_submit,
            export_and_submit_commons,
            get_data_dir,
            hub_list,
            hub_approve,
            hub_reject,
            hub_publish,
            hub_import_csv,
            hf_list,
            hf_download,
            hf_set_token,
            hf_has_token,
            hf_clear_token,
            hf_upload,
            burnin_get_status,
            burnin_start,
            burnin_reset,
            recover_phase_sessions,
            recover_phase_session,
            recipe::recipe_list,
            recipe::recipe_save,
            recipe::recipe_load,
            recipe::recipe_delete,
            recipe::recipe_ops,
            recipe_run,
            recipe_export_osmell,
            recipe::provenance_stamp,
            classifier::train_classifier,
            classifier::list_classifiers,
            classifier::delete_classifier,
            classifier::get_classifier,
            live::load_live_classifier,
            live::unload_live_classifier,
            live::get_live_classification,
            phenotype::compute_phenotype,
            updates::check_for_updates,
            updates::update_install_support,
            updates::install_update,
            updates::restart_app,
            vial_log_event,
            vial_get_journal,
            vial_clear_journal,
            vial_export_journal,
            open_https_url,
        ])
        .setup(|app| {
            // Size the window to the monitor's *logical* work area before it
            // is shown. Monitor dimensions are physical pixels; Tauri window
            // sizes are logical. On a 1366×768 Windows laptop at 125% the
            // configured 1100×700 logical window becomes 1375×875 physical
            // and hangs off a 1366×768 screen. This keeps the first paint inside the
            // usable area and leaves room for the taskbar.
            if let Some(window) = app.get_webview_window("main") {
                let monitor = window.current_monitor().ok().flatten()
                    .or_else(|| app.primary_monitor().ok().flatten());
                if let Some(monitor) = monitor {
                    let scale = monitor.scale_factor();
                    let work = monitor.work_area().size.to_logical::<f64>(scale);
                    // Leave a margin for the taskbar and window chrome. The
                    // floor is the smallest layout the app supports; the min
                    // size follows the actual size so a small work area can
                    // still shrink the window instead of forcing it off-screen.
                    let width = (work.width - 32.0).max(640.0).min(1320.0);
                    let height = (work.height - 64.0).max(360.0).min(880.0);
                    let min_w = width.min(820.0);
                    let min_h = height.min(480.0);
                    let _ = window.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
                    let _ = window.set_size(tauri::LogicalSize::new(width, height));
                    let _ = window.center();
                }
                let _ = window.show();
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// Vial journals live under the recordings root, beside the evidence they
/// describe, so a reinstall does not erase the record and an export is just a
/// copy of a real file.
fn vial_journal_path(dir: &std::path::Path, vial_id: &str) -> Result<std::path::PathBuf, String> {
    let safe = !vial_id.is_empty()
        && vial_id.len() <= 128
        && vial_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_');
    if !safe {
        return Err("Invalid vial id.".to_string());
    }
    Ok(dir.join("vials").join(vial_id).join("journal.jsonl"))
}

fn validate_vial_event(event: &serde_json::Value) -> Result<(), String> {
    let size = serde_json::to_string(event).map_err(|e| e.to_string())?.len();
    if size > 32_768 {
        return Err("Vial event is too large.".to_string());
    }
    let object = event.as_object().ok_or_else(|| "Vial event must be an object.".to_string())?;
    let kind = object.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let message = object.get("message").and_then(|v| v.as_str()).unwrap_or("");
    if kind.is_empty() || kind.len() > 40 || message.len() > 400 {
        return Err("Vial event type/message is invalid.".to_string());
    }
    Ok(())
}

#[tauri::command]
fn vial_log_event(
    state: State<AppState>,
    vial_id: String,
    event: serde_json::Value,
) -> Result<(), String> {
    validate_vial_event(&event)?;
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let path = vial_journal_path(&dir, &vial_id)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    let line = serde_json::to_string(&event).map_err(|e| e.to_string())?;
    writeln!(file, "{line}").map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn vial_get_journal(
    state: State<AppState>,
    vial_id: String,
    limit: Option<usize>,
) -> Result<Vec<serde_json::Value>, String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let path = vial_journal_path(&dir, &vial_id)?;
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err.to_string()),
    };
    let take = limit.unwrap_or(2000).clamp(1, 5000);
    let mut events: Vec<serde_json::Value> = text
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .collect();
    if events.len() > take {
        events = events.split_off(events.len() - take);
    }
    Ok(events)
}

#[tauri::command]
fn vial_clear_journal(state: State<AppState>, vial_id: String) -> Result<(), String> {
    let dir = state.recordings_dir.lock().map_err(|e| e.to_string())?.clone();
    let path = vial_journal_path(&dir, &vial_id)?;
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.to_string()),
    }
}

#[tauri::command]
fn vial_export_journal(
    state: State<AppState>,
    vial_id: String,
    format: Option<String>,
) -> Result<String, String> {
    let events = vial_get_journal(state, vial_id, Some(5000))?;
    if format.as_deref() == Some("csv") {
        let mut out = String::from("id,type,message,timestamp,data\n");
        for event in events {
            let cell = |value: String| format!("\"{}\"", value.replace('"', "\"\""));
            let id = cell(event.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string());
            let kind = cell(event.get("type").and_then(|v| v.as_str()).unwrap_or("").to_string());
            let message = cell(event.get("message").and_then(|v| v.as_str()).unwrap_or("").to_string());
            let timestamp = event.get("timestamp").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let data = cell(
                event
                    .get("data")
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "null".to_string()),
            );
            out.push_str(&format!("{id},{kind},{message},{timestamp},{data}\n"));
        }
        return Ok(out);
    }
    serde_json::to_string_pretty(&events).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::{avr_pins_for, board_fqbn, board_label, board_pio_env, channels_for, classify_vid_pid, clear_recordings_files, assess_channel_health, sensor_pins_for};
    use crate::data::{SessionIndex, SessionRecord};

    #[test]
    fn preset_channel_counts_match_frontend_presets() {
        // The UI advertises these sensor counts; the backend must agree —
        // 8-sensor-max used to silently fall through to 6 channels.
        assert_eq!(channels_for("3-sensor-food"), 3);
        assert_eq!(channels_for("4-sensor-safety"), 4);
        assert_eq!(channels_for("6-sensor-full"), 6);
        assert_eq!(channels_for("8-sensor-max"), 8);
    }

    #[test]
    fn sensor_health_detects_stuck_unresponsive_channel() {
        // A perfectly flat trace means "no signal": FAILED, not a healthy 1.0.
        let flat = assess_channel_health(0, &vec![1000.0; 120]);
        assert!(flat.stuck, "flat trace must be flagged as stuck");
        assert_eq!(flat.status, "FAILED");
        assert!(flat.health_score < 0.1);
        assert!(flat.recommendation.to_lowercase().contains("unresponsive"));

        // A gentle noisy-but-stable baseline around a mean is healthy.
        let mut noisy = Vec::new();
        for i in 0..120 {
            let v = 1000.0 + (i % 5) as f64;
            noisy.push(v);
        }
        let ok = assess_channel_health(1, &noisy);
        assert_eq!(ok.status, "OK");
        assert!(!ok.stuck);

        // Rapidly rising readings (sensor response / strong drift) earn a warning.
        let mut ramping = Vec::new();
        for i in 0..120 {
            ramping.push(1000.0 + i as f64 * 4.0);
        }
        let warn = assess_channel_health(2, &ramping);
        assert_eq!(warn.status, "CRITICAL");
        assert!(warn.drift_rate > 0.15);
    }

    #[test]
    fn clear_recordings_removes_files_and_index() {
        let tmp = std::env::temp_dir().join(format!("osm-tst-clear-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let csv = tmp.join("20260101_000000_000000_garlic.csv");
        std::fs::write(&csv, "timestamp,VOC,CO\n0,1000,20\n").unwrap();
        let mut index = SessionIndex::default();
        index.upsert(SessionRecord {
            file_id: "20260101_000000_000000".to_string(),
            substance: "garlic".to_string(),
            preparation: String::new(),
            role: String::new(),
            label: "garlic".to_string(),
            csv_path: csv.to_string_lossy().to_string(),
            timestamp: 0.0,
            duration_sec: 1.0,
            sensor_count: 2,
            preset_name: String::new(),
            notes: String::new(),
            opensmell_result: None,
            quality_report: None,
            quality: 0.0,
            collection_id: "own".to_string(),
            collection_name: "Own rig".to_string(),
            split: String::new(),
            condition: String::new(),
            mixture: Vec::new(),
        });
        let removed = clear_recordings_files(&tmp, &mut index);
        assert_eq!(removed, 1, "one indexed recording should be removed");
        assert!(index.records.is_empty(), "index must be emptied");
        assert!(!csv.exists(), "on-disk CSV must be deleted");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Explicit maintenance hook: prove the recursive dataset scan finds every
    /// valid recording and gives it a unique id. Run with
    /// `OSMO_SCAN_DATASETS=~/Osmograph_Recordings cargo test --lib \
    ///  scans_every_dataset_csv_with_a_unique_id -- --ignored --nocapture`.
    #[test]
    #[ignore = "scans OSMO_SCAN_DATASETS; run explicitly"]
    fn scans_every_dataset_csv_with_a_unique_id() {
        let Ok(dir) = std::env::var("OSMO_SCAN_DATASETS") else {
            return;
        };
        let dir = std::path::PathBuf::from(dir);
        let datasets = dir.join("datasets");
        let mut cache = std::collections::HashMap::new();
        let mut files = Vec::new();
        super::collect_recordings_in_tree(&datasets, &mut files, &mut cache, &dir);
        let mut ids = std::collections::HashSet::new();
        let mut problems = Vec::new();
        for f in &files {
            if !ids.insert(f.file_id.clone()) {
                problems.push(format!("duplicate id {} ({})", f.file_id, f.path));
            }
            if f.substance.trim().is_empty() {
                problems.push(format!("empty substance ({})", f.path));
            }
        }
        println!(
            "scanned {} dataset recordings, {} unique ids",
            files.len(),
            ids.len()
        );
        assert!(problems.is_empty(), "{problems:#?}");
    }

    /// Explicit maintenance hook: add any dataset recordings the old importer
    /// dropped, using the same scan/build/upsert path as `import_recordings`.
    /// Run with `OSMO_MIGRATE_DIR=~/Osmograph_Recordings cargo test --lib \
    ///  import_real_datasets_by_env -- --ignored --nocapture`.
    #[test]
    #[ignore = "mutates the index at OSMO_MIGRATE_DIR; run explicitly"]
    fn import_real_datasets_by_env() {
        let Ok(dir) = std::env::var("OSMO_MIGRATE_DIR") else {
            return;
        };
        let dir = std::path::PathBuf::from(dir);
        let mut index = SessionIndex::load(&dir);
        let datasets = dir.join("datasets");
        let mut cache = std::collections::HashMap::new();
        let mut files = Vec::new();
        super::collect_recordings_in_tree(&datasets, &mut files, &mut cache, &dir);
        let mut added = 0;
        for f in files {
            if index
                .records
                .iter()
                .any(|r| r.csv_path == f.path || r.file_id == f.file_id)
            {
                continue;
            }
            index.upsert(super::build_record_from_file(&f));
            added += 1;
        }
        if added > 0 {
            index.save(&dir).unwrap();
        }
        let unique: std::collections::HashSet<_> =
            index.records.iter().map(|r| r.file_id.as_str()).collect();
        println!(
            "imported {} new dataset recordings; total {} ({} unique ids)",
            added,
            index.records.len(),
            unique.len()
        );
        assert_eq!(unique.len(), index.records.len(), "ids must stay unique");
        assert!(
            index.records.iter().all(|r| !r.substance.trim().is_empty()),
            "every record needs a substance"
        );
    }

    #[test]
    fn sensor_pinout_is_ordered_and_unbounded() {
        assert_eq!(sensor_pins_for(3), vec![32, 33, 34]);
        assert_eq!(sensor_pins_for(4), vec![32, 33, 34, 35]);
        // 6-sensor keeps the historical pinout: [32,33,34,35,25,26].
        assert_eq!(sensor_pins_for(6), vec![32, 33, 34, 35, 25, 26]);
        assert_eq!(sensor_pins_for(8).len(), 8);
        assert_eq!(sensor_pins_for(5).len(), 5);
        // Aliased / duplicated pins would break the firmware; every pin unique.
        let eight = sensor_pins_for(8);
        let mut dedup = eight.clone();
        dedup.sort_unstable();
        dedup.dedup();
        assert_eq!(dedup.len(), eight.len());
    }


    #[test]
    fn classify_known_usb_bridges() {
        assert_eq!(classify_vid_pid(0x10C4, 0xEA60), "esp32"); // CP2102
        assert_eq!(classify_vid_pid(0x10C4, 0xEA70), "esp32"); // CP2105
        assert_eq!(classify_vid_pid(0x303A, 0x0002), "esp32"); // ESP32-S2/S3
        assert_eq!(classify_vid_pid(0x303A, 0x1001), "esp32"); // ESP32-S3
    }

    #[test]
    fn ch340_is_ambiguous_not_esp32() {
        // CH340 bridges ESP32 dev boards AND Arduino Nano clones — a VID:PID
        // alone can't tell them apart, so it must NOT auto-resolve to "esp32".
        assert_eq!(classify_vid_pid(0x1A86, 0x7523), "ch340");
    }

    #[test]
    fn classify_known_dev_boards() {
        assert_eq!(classify_vid_pid(0x2E8A, 0x0005), "raspberry_pi_pico");
        assert_eq!(classify_vid_pid(0x2341, 0x0043), "arduino_uno");
        assert_eq!(classify_vid_pid(0x2341, 0x0001), "arduino_uno");
    }

    #[test]
    fn classify_unknown_vid_pid() {
        assert_eq!(classify_vid_pid(0xDEAD, 0xBEEF), "unknown");
        assert_eq!(classify_vid_pid(0x2341, 0x9999), "unknown");
    }

    #[test]
    fn smellability_check_reference_compound() {
        let v = super::run_smellability_check(
            "ethanol".into(),
            "chemical".into(),
            None,
            None,
        )
        .unwrap()
        .expect("ethanol is in the reference set");
        assert_eq!(v.entity_name, "Ethanol");
        assert_eq!(v.verdict, opensmell::smellability::Verdict::Green);
        assert_eq!(v.confidence, opensmell::smellability::VerdictConfidence::High);
        assert_eq!(v.signal_strength, opensmell::smellability::SignalStrength::Strong);
        assert_eq!(v.steps.len(), 4);
    }

    #[test]
    fn smellability_check_unknown_returns_none() {
        let v = super::run_smellability_check(
            "not-a-real-chemical".into(),
            "chemical".into(),
            None,
            None,
        )
        .unwrap();
        assert!(v.is_none());
    }

    #[test]
    fn board_labels() {
        assert_eq!(board_label("esp32"), "ESP32");
        assert_eq!(board_label("arduino_uno"), "Arduino Uno");
        assert_eq!(board_label("raspberry_pi_pico"), "Raspberry Pi Pico");
        assert_eq!(board_label("unknown"), "Unknown Board");
    }

    #[test]
    fn analyze_csv_session_report() {
        use std::io::Write;
        let dir = std::env::temp_dir().join("osm_test_analyze");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("20260828_120000_test sample.csv");
        let mut file = std::fs::File::create(&path).unwrap();
        file.write_all(b"timestamp_ms,VOC\n").unwrap();
        for (i, t) in [0, 100, 200, 300, 400, 500, 600, 700, 800, 5000].iter().enumerate() {
            file.write_all(format!("{t},{}\n", 1000.0 + 10.0 * i as f64).as_bytes()).unwrap();
        }
        drop(file);
        let report = super::analyze_session_file(path.to_str().unwrap()).unwrap();
        // 38.0 reflects the R0 window contract (clamp(floor(0.15*N), 5, 30)),
        // resolved in opensmell-rs 88c62cd and cross-validated against Python/JS.
        assert_eq!(report.total, Some(38.0));
        assert_eq!(report.badge, "Poor");
        assert_eq!(report.flags.used_default_adc_max, true);
        assert_eq!(report.flags.used_median_sampling_rate, true);
        assert_eq!(report.flags.no_baseline, true);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_csv_session_series() {
        use std::io::Write;
        let dir = std::env::temp_dir().join("osm_test_series");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("20260828_120000_coffee.csv");
        let mut file = std::fs::File::create(&path).unwrap();
        file.write_all(b"timestamp_ms,VOC,CO\n0,1000.0,20.0\n100,1100.0,25.0\n200,1300.0,30.0\n500,1600.0,40.0\n").unwrap();
        drop(file);
        let s = super::load_session_series_for(path.to_str().unwrap()).unwrap();
        assert_eq!(s.channels, vec!["VOC", "CO"]);
        assert_eq!(s.time, vec![0.0, 0.1, 0.2, 0.5]);
        assert_eq!(s.values[0], vec![1000.0, 1100.0, 1300.0, 1600.0]);
        assert_eq!(s.values[1], vec![20.0, 25.0, 30.0, 40.0]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn avr_pins_for_channel_counts() {
        assert_eq!(avr_pins_for(3), vec!["A0", "A1", "A2"]);
        assert_eq!(avr_pins_for(6), vec!["A0", "A1", "A2", "A3", "A4", "A5"]);
        assert_eq!(avr_pins_for(8), vec!["A0", "A1", "A2", "A3", "A4", "A5"]);
    }

    #[test]
    fn playground_installs_once_and_indexes_the_real_recording() {
        let dir = std::env::temp_dir()
            .join(format!("osmograph-playground-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut cache = std::collections::HashMap::new();
        let mut index = SessionIndex::default();

        let first = super::install_playground_into(&dir, &mut cache, &mut index).expect("installs");
        // The bundled bytes are copied verbatim: attribution travels with them.
        let on_disk = std::fs::read_to_string(dir.join(super::PLAYGROUND_SAMPLE_FILE)).unwrap();
        assert_eq!(on_disk, super::PLAYGROUND_SAMPLE_CSV);
        assert_eq!(first.sensor_count, 6, "SmellNet apple_6 carries six channels");
        assert!(first.duration_sec > 0.0, "a real recording has a duration");
        assert_eq!(first.label, "SmellNet apple · playground");
        assert!(first.notes.contains("Replay only"));
        assert_eq!(index.records.len(), 1);

        // Calling it again is idempotent: one record, not a duplicate per click.
        let second = super::install_playground_into(&dir, &mut cache, &mut index).expect("reinstalls");
        assert_eq!(second.file_id, first.file_id);
        assert_eq!(index.records.len(), 1);

        // The index on disk can be read back by the normal load path.
        let reloaded = SessionIndex::load(&dir);
        assert_eq!(reloaded.records.len(), 1);
        assert_eq!(reloaded.records[0].sensor_count, 6);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn board_fqbn_and_pio_env() {
        assert_eq!(board_fqbn("esp32"), "esp32:esp32:esp32");
        assert_eq!(board_fqbn("arduino_uno"), "arduino:avr:uno");
        assert!(board_pio_env("arduino_uno").contains("atmelavr"));
        assert!(board_pio_env("esp32").contains("espressif32"));
    }

}
