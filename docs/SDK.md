# OpenSmell SDKs — audit and direction

Status: **working note, 2026-12-29.** No SDK code changed. Covers the three
in-repo SDKs: `opensmell/` (Python), `opensmell-rs/` (Rust), `opensmell-js/`
(TypeScript). Goal: builders can install one thing, get the right answer fast,
and use it in risky/live situations without silent lies.

## What exists now — the actual state

The three SDKs are three independent implementations, not bindings around one
engine. Rough source size: Python ~11.6k lines, Rust ~23k, JS ~6.2k. Each has
different capabilities, versions, and data shapes:

| | Python | Rust | JS |
|---|---|---|---|
| Version | `pyproject` 1.0.1 (README says v2/v3) | 0.1.0 | 1.0.0 |
| Sensor families | MOX only; electrochemical/MIRIS explicit stubs | 17-type enum; MOX feature path + modules | 17 types with per-family feature/quality extractors |
| Extras | presets, calibration, smellability, MCP | anomaly/adaptive/failsafe, poisoning, protocol, live, training, Vial, smellability, quality | ingest, quality, multi-type features |
| Featurization | 187-dim MOX framework (`28c + c(c-1)/2 + 4`) | same framework, plus older feature groups | 187-dim framework + separate per-type extractors |
| Training / inference | sklearn RF pipeline, `process/predict` | native `training`, `live` | none |

Concrete drift found in the code:

1. **Feature parity is not exact.** `opensmell-rs/tests/framework_parity.rs`
   shows Python's AUC (`da_auc`, `global_total_auc`) was unit-spaced while Rust
   returns a time integral; the test converts Python ground truth by `/ sr` to
   compare. 24 decay features (`a1,a2,tau1,tau2` per channel) are non-unique
   fits and the parity test only asserts finite/low residual, not agreement.
   A 187-feature model trained in Python therefore need not score the same in
   Rust/JS. JS has no cross-language golden-vector test against Python.
2. **`.osmell` data model drift.** JS `ChannelDescriptor` carries and writes
   `sensorType` and `interface`; Python's `ChannelDescriptor` only has
   `id/unit/target` and drops those fields on a load/write round trip.
   Separately, `opensmell/schemas/osmell.v1*.schema.json` describes a live
   record with `slots`, while the SDK's `.osmell` bundle is a zip with
   `manifest.sensor.channels` — two shapes under the same name.
3. **Capability split.** The same task (e.g. electrochemical ingestion or
   quality) works in JS, is partial/stubbed in Python, and has a different API
   in Rust. Docs claim "1:1 mirrored", which is not true today.
4. **No inference envelope.** Python `SmellResult` carries `substance`,
   `confidence` (max class probability), optional free-text `warning`, raw
   features — no provenance object, no uncertainty on measurements, no
   calibration/expiry state, no OOD/abstain flag, no "these two classes are
   indistinguishable" result, no model/feature version. `training` produces a
   python-only pickle-able sklearn pipeline; Rust has its own native model —
   no portable model format.
5. **Legacy API traps.** `SmellResult.chemoprint` returns zeros or the first
   29 of the 187 framework features — not the 29-dim Chemoprint model. Python
   also keeps old v2 names (`process`, `train`) beside the newer pipeline.

Apps are already paying for this: `osmograph-desktop/src` carries its own
TypeScript parity copies of some SDK pieces, and the desktop/Tauri side has a
separate Rust engine for live work.

## Qwen's note — agree, with a sharper frame

Agree with the core: `[0,1]` is a presentation transform, never the canonical
state; no per-session min-max normalization in canonical; bounded output is an
explicit reversible transform with parameters carried; clipping is visible;
provenance, uncertainty, abstain/cannot-distinguish, streaming, versioned
deterministic features, explicit baseline.

Refinements and additions:

1. **Canonical is a pipeline of typed stages**, not one value:
   - `RawReading` — device-native (counts, V, Hz, µA, ppm index) + units, ADC
     scale, channel map, device/session/firmware, environment (T/RH).
   - `CalibratedMeasurement` — physically grounded quantity with unit and
     reference (absorbance; ppm CO with calibration ID/date; or an explicitly
     declared relative ratio like ΔR/R0 with its stated R0). If no calibration
     exists, it is a relative signal, named as such — never dressed as ppm.
   - `Features` — named, versioned, deterministic definition IDs; every
     scaling/window parameter is in the payload. Current 187-feature vector
     should be versioned, and the 24 non-reproducible decay parameters should
     not be default inference features until they are deterministic.
   - `Inference` — a model output is a **claim**, not a measurement: task,
     class/value, score or interval, model ID/version, feature version,
     applicability domain / OOD, abstain flag, and pair-level
     `cannot_distinguish` when applicable.
2. **"Reversible" means recomputable, not invertible.** Lossy steps (feature
   extraction, windows) cannot be undone. Keep raw + reference state + version
   + transform manifest so any stage can be recomputed and audited; do not
   promise a mathematical inverse.
3. **Uncertainty is typed, not one sigma.** Carry measurement noise, calibration
   error/drift, and model interval separately; unknown → null with reason,
   never a fabricated number.
4. **"Cannot distinguish" is task-level, not just OOD.** OOD = "unknown sample";
   `cannot_distinguish` = "these two known classes are not separable by this
   array" (use the existing held-out gate). Both should be explicit results.
5. **Session baseline must be a declared input or an explicit derived field.**
   No hidden rolling state inside feature functions. A streaming object may own
   state, but it exposes baseline-lock time, warm-up, window boundaries and
   sample validity, and gives the same result as batch on the same inputs.
6. **Bounded output:** a separate `to_range(lo, hi, mode, params)` utility with
   the params and `clipped_fraction` / saturation flags in the result. Never a
   default inside calibration/features.
7. **Risky-use posture:** fail closed — missing/extra channels, saturation,
   out-of-range temperature/humidity, expired or absent calibration, out-of-
   domain input → refuse/abstain with a reason. Alarm thresholds are user
   policy layered over the result, never baked into the model. Every live
   decision is replayable from raw input + versions.
8. **No bare numbers at the boundary:** every public result carries a manifest
   (device, session, channel map, calibration state, environment, software /
   feature / model versions, deterministic seed/options).

## Languages and redundancy — the call

- **Python is essential** (research, notebooks, ML, data work) — but as a
  first-class binding, not a separate algorithm codebase.
- **Rust is the right single core** — it already holds the most complete engine
  (framework, quality, anomaly/live, training, Vial) and fits fast inference,
  embedded/firmware targets, and compilation to WASM. Keep deterministic math,
  validation, feature definitions, model runtime and manifest generation here.
- **JS/TS is useful, but only as a binding.** The Tauri app, browser demos,
  dashboards and Node services need JS. Maintain it as a thin TypeScript wrapper
  over a WASM build of the Rust core (types generated from the schema) — not an
  independent rewrite. The existing JS multi-type logic is useful as a reference
  while porting those definitions into core, then retire the duplicate.
- **C ABI** (`opensmell-ffi`) is the door for embedded/ESP32, C/C++, mobile,
  and any future language. Do not add Java/C#/Swift/... bindings until a real
  consumer exists; each binding is thin and tested against shared golden
  vectors.
- **Portable model runtime:** define a versioned model bundle (feature version,
  channel schema, preprocessing, model parameters/weights, labels, thresholds
  kept separate as policy). Train in Python with sklearn or in Rust; run the
  same bundle in core via Python/Rust/WASM/FFI. No cross-language model drift.

## Priority plan

**P0 — make one truth (before adding features)**
1. Freeze one `.osmell` schema and one set of generated types; remove the
   duplicate live-record vs bundle shapes or name them distinctly.
2. Fix feature determinism: unify AUC units/time base, version features, move
   or gate the undetermined decay fits, add golden-vector tests run in every
   binding. Align Python/Rust/JS versions and docs; delete "1:1 mirrored"
   claims until tests prove it.
3. Pull the per-family definitions (resistive, concentration, frequency, pH,
   MEMS) into the core as canonical signal models; remove Python stubs and
   ad-hoc JS maps in favour of that one table.

**P1 — the builder-facing API**
4. One typed pipeline API in every language: `raw → calibrated → features →
   infer`, with `Manifest` on every result, explicit baseline/calibration and
   typed uncertainty.
5. Streaming state machine with the same semantics as batch; replay test.
6. Refusal logic: OOD, `cannot_distinguish`, invalid/channel/saturation/expiry
   conditions; policy thresholds outside the model.
7. Portable model bundle + training/export path; scikit-learn interop in
   Python, native runtime in core.

**P2 — adoption**
8. Distribution: PyPI wheels via maturin, npm WASM package, crates.io, C header;
   one quickstart per language on the same public recording.
9. Conformance kit + public golden vectors; dataset loaders that link public
   data (no rehosting); optional CLI/MCP kept out of the core package.
10. Clean up legacy surface: `SmellResult.chemoprint`, old `process/train`
    aliases, stale README feature counts and version claims.

## Open decisions

- Approve Rust as the single core with Python/PyO3 + WASM/TS + C ABI bindings?
- Is JS allowed to become a generated WASM binding (existing TS algorithm code
  retired after parity), or does it need to stay standalone for some consumer?
- Which model bundle format/scope for v1 (linear/tree/MLP runtime in core vs
  ONNX)? Thresholds remain policy in both cases.
- How do we version the existing 187-feature vector without breaking current
  models — freeze v1 as legacy and define v2, or fix v1 with a migration?
