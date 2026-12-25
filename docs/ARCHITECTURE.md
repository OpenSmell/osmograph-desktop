# Osmograph Platform Architecture

Status: **draft v0.1 — 2026-12-25.** Living document. Decisions are marked
**SETTLED** (agreed, build against them) or **OPEN** (needs a call before the
relevant phase starts). Update this file whenever a decision lands or a phase
completes; it is the alignment record between sessions.

## Thesis

Osmograph is the open platform for smell I/O: the honest instrument at the
center of a contract set that anyone's hardware, apps, and automations plug
into. **Sensing → knowing → acting → sharing**, under one trust model enforced
in the Rust core. The de facto standard wins on the smallest adoptable
contracts + the best default tooling + a trust story nobody else has
(host-owned truth, evidence-gated Vials, signed updates, invariants, and the
claim ladder's honesty — see `GUIDE.md`).

## Layer map

| Layer | What it is | Status |
|---|---|---|
| L0 Devices | Reference rigs + third-party hardware, sensors and actuators | Firmware exists (flashing, bootloader detect); actuation = firmware cycle phases (intake/hold/purge) only |
| L1 Driver contract | Device ↔ core: capability descriptor, transports, normalization | Sensor half done (16 type handlers, calibration, presets). Missing: published descriptor spec + the actuator half |
| L2 Core (Rust) | Trust envelope: ingest, detection, QC, invariants, **guarded actuation** | Input side strong; output side (guarded actuation) not built |
| L3 Open contracts | `.osmell`, `vial.json`, driver capability spec, rules artifact, model cards | `.osmell` + `vial.json` real (`AUTHORING.md`); driver spec + rules format not written |
| L4 Science ("know") | Invariants, capability, confounds, transfer, cheminformatics, ontology, spectra, reports | Built + test-enforced, **no consumers yet** (`src/{invariant,capability,confounds,transfer,cheminformatics,ontology,spectra,report,session,channels,apps}/`, `src-tauri/src/{invariant.rs,validations/}`) |
| L5 Automation ("act") | Rules: condition → guarded action, confirmations | Unbuilt |
| L6 Apps (Vials) | Sandboxed apps, permission scopes, registry | Strong (policy gate, hash-verified UI, evidence); missing actuation scopes |
| L7 Share | Data Hub (Pending → Approved → Published), Hugging Face sync, dataset catalog (link-only), reports | Partially exists |
| L8 Surfaces | Desktop cockpit today; headless daemon / CLI / SDK later | Desktop only, deliberately |

## Flows that define "smooth"

- **Hardware builder:** build per driver spec → capability descriptor →
  discovered → works without custom app code.
- **Newcomer:** no-hardware first run (replay / dataset / import / connect). ✅
- **Experimenter:** connect → baseline → record → quality → capability →
  train → model card → report → publish.
- **Automation user:** rule file → confirmations → guarded, manifest-logged.
- **App author:** scaffold (`scripts/create-vial.mjs`) → validate → host →
  install from URL. ✅ today (`AUTHORING.md`).

## Settled decisions

1. **SETTLED — Driver contract open from day one.** Anyone's sensors and
   actuators join by declaring typed capabilities; we implement narrowly
   (reference firmware first) but the spec is public from the start.
2. **SETTLED — Rules, not scripts.** Automation is declarative
   `condition → action` drawn from the host snapshot; versioned, shareable
   files. No scripting language, ever. Power users graduate to Vials (JS,
   sandboxed) or Rust drivers.
3. **SETTLED — Safety hardline from day one (output side).** Every actuator
   command passes the core: declared agent (what substance), declared
   ceilings/ranges, interlocks, manifest-logged (Invariant 5 applied to
   actions), E-stop that never depends on UI. Invariant 1/2 thinking extends
   to output: no actuation without a declared agent; rules may only
   reference what the invariants allow (broad channels can't trigger
   compound-ID rules).
4. **SETTLED — Vials get actuation scopes.** Permission prompts + user-side
   nuance settings; requests always pass the guarded core. Vials become
   closed-loop experiment programs.
5. **SETTLED — Science modules wire in as rule conditions / Analyse /
   reports**, not as their own UI panels. A module with no consumer is a gap,
   not a feature.
6. **SETTLED — Parked on purpose:** headless daemon, Vial signing,
   wet-chemistry/synthesis. No pull yet; revisit when a real user needs it.

## Phases (proposed order)

- **P1 Spec-writing (docs only):** driver capability descriptor, rules
  artifact format, Vial actuation scopes. Cheap, unblocks outsiders.
- **P2 Actuation core:** implement the descriptor for reference firmware
  actuators; guarded command path; output invariants; manifest logging;
  E-stop.
- **P3 Rules v1:** minimal engine in core consuming the host snapshot;
  file-based authoring; confirmation classes; minimal UI.
- **P4 Vial scopes:** permission model + prompts + revoke UX.
- **P5 Science wiring:** capability/confounds/transfer/report become rule
  conditions, Analyse features, publication exports.
- **P6 Consolidation + SDK polish:** one canonical channel registry (see
  open question), one host snapshot; docs/examples for external builders.

## Open questions (decide before the phase that needs them)

1. **Rules authoring:** file-based YAML first, in-app form later? (lean: yes)
2. **Vial grants:** remember-and-revoke per Vial, re-prompt when the pinned
   hash changes? (lean: yes)
3. **Driver spec home:** `docs/` now, split to a standalone spec repo when
   third parties adopt? (lean: yes)
4. **"Dangerous" default class:** anything emitting a declared agent or
   running past a duration ceiling needs explicit confirmation — is that
   the right line?
5. **Registry consolidation:** `src/channels/registry.ts` (specificity) vs
   `src/sensors/profiles.ts` (ingest) vs `vialHost.ts` snapshot — which is
   canonical? One registry, one snapshot; audit before merging.
6. **Headless daemon:** stay parked? (lean: park until a real headless rig
   exists)

## Gaps & debt (tracked, not scheduled)

- Actuation chain L1→L2→L5→L6 (the phases above).
- L4 science modules have zero consumers.
- Registry/snapshot duplication audit (open question 5).
- Debris to delete once confirmed: `tests/app.test.ts`,
  `playwright.config.ts` (rewrite-era Playwright test for UI that doesn't
  exist), `restore_css.py`, `update_css.py` (rewrite-era scripts).
- Pre-existing failing `data::` tests at HEAD: 5 mixture-naming tests expect
  `"Almond 20 + Orange 80"`; code produces `"Almond 20 Orange 80"`. Either
  the code gains the `+` joiner or the tests are corrected.

## Change log

- **2026-12-25 — v0.1:** initial capture of the platform discussion. Actuator
  layer settled (open contract, guarded core, rules-not-scripts, Vial scopes,
  hardline safety). Phases P1–P6 proposed. Six open questions recorded.
