//! OpenSmell streaming output module.
//!
//! Emits normalized per-channel sensor readings ([0,1] + clipping flags) over
//! a local TCP socket as newline-delimited JSON, one JSON object per reading.
//! This is the integration point for Prima-Lux / OPU, robots, and any
//! real-time consumer. The TCP listener runs on the Rust side (the Tauri
//! frontend/webview cannot open listening sockets), and is started/stopped via
//! Tauri commands from the UI.
//!
//! Frame format (one JSON object per line):
//!   {"t_ms":1704067200000,"seq":42,"channels":[0.12,0.87,0.03,0.45,0.91,0.00],
//!    "clipped":[false,false,false,false,true,false],"sample_rate_hz":10}
//!
//! All readings that reach `ingest_reading_with_failsafe` (the sole recorder
//! feed point) are broadcast to every connected TCP client, so serial, WiFi,
//! BLE, and demo replays all stream without duplication.

use serde::Serialize;
use std::net::SocketAddr;
use tokio::sync::{mpsc, broadcast};
use tokio::task::AbortHandle;

/// One JSON frame sent to every streaming client.
#[derive(Clone, Debug, Serialize)]
pub struct StreamingFrame {
    /// Epoch milliseconds at reading time.
    pub t_ms: u64,
    /// Monotonically increasing sequence number for this stream session.
    pub seq: u64,
    /// Per-channel normalized values in [0,1] (or raw if no normalization
    /// configured yet — see `src/streaming/normalizer` in Phase 2.1b).
    pub channels: Vec<f64>,
    /// Per-channel clipping/saturation flags (true = reading at/above rail).
    pub clipped: Vec<bool>,
    /// Sample rate in Hz used to compute t_ms spacing.
    pub sample_rate_hz: f64,
}

/// Per-client sender + address. The sender is non-blocking (unbounded); if a
/// client can't keep up, the send fails and we drop the client.
pub struct StreamingClient {
    pub tx: mpsc::UnboundedSender<String>,
    pub addr: SocketAddr,
}

/// Mutable streaming state owned by AppState.
pub struct StreamingState {
    /// Abort handle for the TCP listener task (None when stopped).
    pub listener: Option<AbortHandle>,
    /// Configured listening port (None when stopped).
    pub port: Option<u16>,
    /// Connected client senders.
    pub clients: Vec<StreamingClient>,
    /// Monotonic sequence counter for frames.
    pub seq: u64,
}

impl Default for StreamingState {
    fn default() -> Self {
        Self {
            listener: None,
            port: None,
            clients: Vec::new(),
            seq: 0,
        }
    }
}

/// Shutdown signal broadcast to the listener task when the user stops streaming.
pub struct StreamingShutdown {
    pub tx: broadcast::Sender<()>,
}

impl Default for StreamingShutdown {
    fn default() -> Self {
        let (tx, _) = broadcast::channel(1);
        Self { tx }
    }
}

/// Serialize a reading to the streaming frame JSON string.
pub fn frame_to_json(frame: &StreamingFrame) -> String {
    serde_json::to_string(frame).unwrap_or_else(|_| "{}".to_string())
}

/// Broadcast a reading to all connected streaming clients, dropping any whose
/// send channel has closed (client disconnected).
pub fn broadcast_reading(
    state: &mut StreamingState,
    channels: &[f64],
    clipped: &[bool],
    t_ms: u64,
    sample_rate_hz: f64,
) {
    let frame = StreamingFrame {
        t_ms,
        seq: state.seq,
        channels: channels.to_vec(),
        clipped: clipped.to_vec(),
        sample_rate_hz,
    };
    let json = frame_to_json(&frame);
    state.seq += 1;

    // Retain only clients whose send channel is still open.
    state.clients.retain(|c| c.tx.send(json.clone()).is_ok());
}
