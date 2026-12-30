// OpenSmell streaming output client (Phase 2.1).
//
// Connects the Tauri frontend to the Rust-side TCP streaming server. Commands:
//   streaming_start(port)   — open the local TCP listener
//   streaming_stop()        — close the listener and all clients
//   streaming_status()      — { enabled, port, clients, seq }
//
// The actual byte stream (newline-delimited JSON frames) is consumed by
// external consumers (Prima-Lux / OPU, robots, debug panel) connecting to the
// listening port. This module only exposes start/stop/status via Tauri invoke.

import { invoke } from '@tauri-apps/api/core';

export interface StreamFrame {
  t_ms: number;
  seq: number;
  channels: number[];
  clipped: boolean[];
  sample_rate_hz: number;
}

export interface StreamingStatus {
  enabled: boolean;
  port: number | null;
  clients: number;
  seq: number;
}

export async function streamingStart(port: number): Promise<string> {
  return invoke<string>('streaming_start', { port });
}

export async function streamingStop(): Promise<string> {
  return invoke<string>('streaming_stop');
}

export async function streamingStatus(): Promise<StreamingStatus> {
  return invoke<StreamingStatus>('streaming_status');
}
