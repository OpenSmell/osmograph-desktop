# Osmograph Platform Architecture

Status: **draft v0.5 — 2026-12-29.** Living document and alignment record
between sessions. Decisions are marked **SETTLED** (agreed, build against
them) or **OPEN** (strategic forks — decide before the phase that needs
them). Update this file whenever a decision lands or a phase completes.

## Purpose

**Make smell computable — honestly.** Digital olfaction has been stuck for
four decades not because sensors are bad, but because nobody built the trust
layer: the thing that makes a chemical signal comparable across devices,
days, and labs. Incumbents skip it because it is unglamorous and exposes
limits instead of hiding them. Osmograph becomes the de facto standard by
being exactly the part everyone else skips: the honest middle. The
instrument digitises the experiment around a smell — not the smell itself
(`README.md`) — and the platform extends that to the whole loop:
sense → know → act → share.

## Philosophy — the non-negotiables

1. **Honesty is the product.** Not sensors, not ML. A tool that states what
   it *cannot* do is the only tool worth trusting with what it can. The
   claim ladder (`GUIDE.md`) governs every feature, not just marketing.
2. **Host-owned truth.** The instrument owns measurement, baseline,
   detection, safety refusals, and every manifest. Apps interpret — never
   own. The sandbox cannot lie because it does not own the truth.
3. **Small, boring contracts.** MIDI won by being adoptable in a weekend.
   `.osmell`, `vial.json`, the driver descriptor, rules files — each must
   be implementable by a competent stranger from the docs alone, no help
   from us.
4. **Open formats, earned defaults.** Link datasets, never rehost
   (`NOTICE.md`). Publish every spec. Win by being the best default
   experience, never by lock-in. The project is MIT — the core and the
   contracts stay open forever; the moat lives in the default experience
   and the ecosystem.
5. **Bounded scope.** We do not build: cloud, social, universal smell
   identification, safety certifications, wet-lab synthesis. We build the
   place where those could plug in once someone proves them.
6. **Subtraction as practice.** Platforms die of accumulation. Every phase
   ends with a "what did we delete" review.

## Field problems → how every layer earns its existence

Anything that cannot be mapped to one of these problems does not ship.

1. **Sensors drift and cross-talk — signals aren't comparable.**
   → normalization, calibration, transfer with declared assumptions,
   capability analysis ("can this array separate X from Y at this noise?").
   (L1/L4)
2. **The field overclaims — demos work, deployments quietly fail.**
   → claim ladder, six invariants, quality gates, evidence-backed Vials,
   manifests on every number. (L2/L3/L6)
3. **Everything is bespoke — every lab rebuilds the plumbing.**
   → driver spec, `.osmell`, `vial.json`, rules-as-files: weekend adoption.
   (L1/L3)
4. **Domain experts are locked out.** → Vials: apps that speak the domain,
   written once by someone who knows it. (L6)
5. **E-noses can only watch.** → guarded actuation: automation, olfact
   display, closed-loop experiments. (L1-out/L5)

## Value governance — the five tests

Applied to every module, feature, and phase:

- **Consumer test:** a named consumer (a flow that uses it) or it doesn't
  ship. (This killed the ChemID panel.)
- **Stranger test:** implementable from the docs alone.
- **Evidence test:** features defend their claims the way Vials do —
  `EVIDENCE.md` as a pattern everywhere.
- **Real-data test:** must demo on a real recording/replay/live rig, never
  a synthetic happy path.
- **Subtraction test:** every phase deletes or merges something.

## The large-scale shape

Three planes, one symmetric core:

- **Truth plane** (Rust core): measure, calibrate, detect, guard, refuse,
  log. Slow, conservative, never compromised.
- **Meaning plane** (science + apps): cheminformatics, ontology, domain
  Vials, rules. Fast-moving, sandboxed, permissioned — always *over* the
  truth plane, never under it.
- **Market plane** (artifacts that leave the process): `.osmell` files,
  Vials, rules, reports, model cards. The things that circulate and make it
  a standard.

Sensing and actuation are symmetric doors through the same guarded core.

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

## Capability planner (target → array) — design

Status: **built as the Capability Brief in the Array Stage (2026-12-29, v0.5).**
First named consumer of the L4 science layer. The v1 spatial bench (draggable
σ-vectors, free-form geometry, `4fb4dea`) was rejected as an unusable toy:
invented geometry, disconnected from the library's real evidence. The rebuilt
Stage answers the same product question — *can an array make the distinction
I care about, and if not, what is the next experiment?* — from the user's own
recordings and the app's leave-one-recording-out gate, and falls back to an
executable protocol when no data exists.

The reductionist planner design below (Fisher-direction subset search, sensor
spec database, cost frontier) remains the north star for speculative "what
array should I buy" queries and lives as an unwired library in
`src/capability/planner.ts` + `src/capability/compute.ts`. It is not imported
by the UI.

**Task:** given a target (what the user wants to detect/tell apart/monitor),
tell them what array to buy — before they spend anything. Honest, actionable,
never a magic "optimal".

**Method (deliberately not subset-search):**

- **4-parameter sensor spec** — response model (beerLambert / resistive /
  amperometric / frequency / potentiometric / index) with curve parameters;
  sensitivity matrix (magnitude AND sign of cross-sensitivities); noise floor
  + std; dynamics (warm-up, response time); drift class; cost/power/warm-up
  class; nuisance coupling (pressure/T/RH — Dennler's coupling is already in
  `confounds`); **provenance** (spec sheet vs measured vs curated estimate vs
  unknown). Missing parameters stay unknown — never filled in.
- **Marginal gain on the discrimination direction** — increase in Fisher
  information along the user-weighted discrimination direction (equivalently,
  reduction in Cramér-Rao variance floor), i.e.:
  `gain(C) = ΔFisher(C) − redundancy(C) − cost(C)`.
  Redundancy = cosine similarity of the two sensors' sensitivity signatures
  along the discrimination direction — not generic correlation.
- **Greedy forward selection** — the direction recomputes after each add; a
  sensor that's weak alone can jump in when the frontier opens a gap nobody
  else covers. Greedy + recompute is the selection rule, not per-sensor
  ranking.
- **Leave-one-session-out validation** — honest, matches the session
  infrastructure. Held-out sessions must be independent (different rigs/time
  windows — not twin protocols). **< 4 sessions → report
  "unvalidated — single-session estimate", never a fabricated LOSO number.**
  No sessions at all → the honest output is the fixture plan: record N pairs
  of target vs control; this fixture tightens the estimate.
- **Cost as a vector** (price, power, warm-up, drift) — a vector, not a
  scalar. The output is the **frontier**: at each |S| = 1..n, separability
  vs cost. The knee is informational — nobody is handed "the answer"; the
  person picks the tradeoff.
- **Residual confusion** — named failures (which pairs still fail), which
  null-space direction remains, what's needed to kill it, with the next
  move attached. Honest limit, computed not asserted.

**Honesty contract (hard):** every number carries its source tier
(measured / spec-sheet / curated-estimate / unknown). Tiers never bridge
silently. "Unknown stays unknown" — missing data refuses to show a verdict
and says exactly what would change that.

**Goals ingestion — Socratic funnel, not a wizard:**
shape (detect X / tell X from Y / monitor X) → substance (defaults from
`ANALYTE_CONTEXT` vocabulary) → what you have (sessions / replay / import,
or "nothing yet" → fixture plan) → candidates + constraints (specificity
allowed, cost cap, drift ceiling, power, chip-pick, honest tier shown) →
curve + verdict + ranked channels + residual confusion.

**The Capability Brief (Array Stage, Analyse) — built:**

One page answers the contrast the user typed, with hairlines instead of card
boxes. Pure logic lives in `src/capability/brief.ts` (Wilson gate math,
minimum fixture, subset replicates, diagonal projection) and
`src/capability/sensing.ts` (open-vocabulary marker classes → curated sensing
principles with cost classes and honest notes).

1. **Contrast line (free text).** Two subject fields with `<datalist>`
   suggestions from `smellCards` — typing anything always works. Per-subject
   meta states `N recordings · M tested · K ch` from the library, or
   "not in library — protocol below". A `WHAT DIFFERS?` line takes marker
   compounds (open vocabulary, suggestions) — empty stays unknown.
2. **Evidence mode** when both subjects resolve to library cards with
   replicates on the same array. Reuses `smellReplicates` /
   `separationBetween` / `makeSeparationPair` unchanged, so the Stage and
   Separability can never disagree:
   - **Verdict word + gauge**: 95% Wilson lower bound as the conservative
     bar (30% / 55% zone boundaries drawn), observed held-out accuracy as an
     open ring above the track. Three gate checks with pass/fail marks —
     `95% lower ≥ 55%`, `best channel margin ≥ 1.2σ`, `shuffle p ≤ 0.05` —
     plus the held-out count.
   - **Evidence ridge**: real replicate rows projected onto the strongest
     selected channel features (diagonal Fisher score, descriptive only).
     One dot per saved recording, per-class densities, mean ticks, an
     `OVERLAP` band or `no overlap`. Labelled "descriptive axis", never a
     substitute for the verdict statistic.
   - **Channel anatomy**: every channel as a row with its best feature,
     effect size on a 0–3σ track with a 1.2σ gate tick, and colour class
     (good / under gate / silent-dead). **Click drops a channel from the
     test; shift-click solos it**; the subset is recomputed live through
     `subsetReplicateSet` → `makeSeparationPair`. Removing dead/duplicate
     channels legitimately lowers the shuffle p and can flip fragile →
     separable — shown, not hidden.
3. **Move column (right)**: `NOW` derives the next action from the actual
   numbers — e.g. `trialsToReachLower` says how many more recordings would
   lift the lower bound, and refuses when accuracy itself is below the gate
   ("more replicates will not fix this"); `WHY` reuses `separationLever`;
   `CHANNELS` names the carriers, dead weight and under-gate channels;
   `SENSING GAP` maps the declared markers against the included channels
   (name-match heuristic or curated principle suggestion; "unverified",
   "curated guidance, not a measurement"). Actions: **Open in Separability**
   (prefills the same pair), **Save brief**, **Copy summary** (plain-text
   manifest with verdict, gate, recordings, best channel, protocol, marker
   guidance). Saved briefs (`localStorage osmograph.stage.briefs.v1`) store
   contrast, markers, exclusions, verdict snapshot; reopen restores them,
   delete needs two clicks.
4. **Plan mode** when a subject is unrecorded, both are unrecorded, the
   subjects live on different arrays, or there is nothing to compare. A
   numbered typographic protocol: **(1) What differs** — marker→principle
   guidance; **(2) Array** — arrays present in the library (deduped channel
   signatures, sampled up to 24 recordings) or "none yet"; **(3) Fixture** —
   at least `minimalGateFixture()` = **3 sessions per subject, 6 total,
   alternating A/B**, because 2+2 permutation floor is 1/7 and Wilson lower
   at 4/4 is 51% — stated in the copy; **(4) Gate** — the pass rule, and
   how a failure separates "record more" from "change the array/preparation".
5. **Footer telemetry**: array channel list, channels included/dropped,
   method (`leave-one-out · shuffle p · Wilson 95% lower`), recordings tested,
   and "stays on this machine".

**Subtraction:** no vector dragging, no invented σ, no free geometry, no
fixed candidate chips, no separate planner gadget, no false precision.
Unknown stays unknown; the library's real rows and gates do all the talking.
**Unwired:** `computePlanner` import removed from `main.ts`; `planner.ts` /
`compute.ts` remain library code pending a real consumer.


## Settled decisions

**Platform direction**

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
   actions), E-stop that never depends on UI. Invariant 1/2 thinking
   extends to output: no actuation without a declared agent; rules may
   only reference what the invariants allow.
4. **SETTLED — Vials get actuation scopes.** Permission prompts + user-side
   nuance settings; requests always pass the guarded core.
5. **SETTLED — Science modules wire in as rule conditions / Analyse /
   reports**, not as their own UI panels. A module with no consumer is a
   gap, not a feature.
6. **SETTLED — Parked on purpose:** headless daemon, Vial signing,
   wet-chemistry/synthesis. Revisit when a real user needs them.
7. **SETTLED — Licensing:** MIT. Core and contracts stay open forever; the
   moat is the default experience + ecosystem.

**Implementation calls (2026-12-25, user-first rationale)**

8. **SETTLED — Rules authoring:** file-based YAML first; in-app form only
   after a real population asks. Files are shareable, reviewable,
   versionable, and work headless later; a form is UI debt implying a
   fixed feature set.
9. **SETTLED — Vial grants:** remember-and-revoke per Vial, re-prompt when
   the pinned hash changes. Per-session nagging trains reflexive consents
   (permission fatigue); hash change = new code = new consent.
10. **SETTLED — Confirmation classes (graduated trust):**
    (a) agentless environmental actions (purge/vent) — no confirmation;
    (b) agent emission within declared ceiling — first-run confirm,
    remembered;
    (c) new agent, envelope override, or ceiling breach — always confirm,
    prominent.
11. **SETTLED — Driver spec home:** `docs/` beside the reference
    implementation; extract to a standalone repo only when a third party
    actually adopts. Premature repos are tombstones.
12. **SETTLED — Registry boundary (fence, not merge):** `src/sensors/` is
    ingest interpretation (raw → feature); `src/channels/` is meaning
    declaration (specificity, physical model); the `VialHostSnapshot` is
    the single boundary object. Two registries with distinct jobs, one
    snapshot, no third registry.
13. **SETTLED — Headless:** parked, but hedged — keep the Rust core a lib,
    keep the Tauri layer thin, never let UI logic migrate into the core.
    Then headless is a build target away, not a rewrite away.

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
- **P6 Consolidation + SDK polish:** enforce the registry fence (decision
  12); docs/examples for external builders.

Every phase ends with a subtraction review (what did we delete/merge?).

## OPEN — strategic forks (the real discussion)

These shape everything downstream; decide before the phase that needs them.

1. **The wedge user.** Researchers + makers first (they produce the
   artifacts — Vials, drivers, datasets — that create platform density;
   industry follows density)? Or a different first user? *Lean:
   researchers + makers.*
2. **The chemistry boundary.** Informatics + smell I/O only
   (structure↔percept, target selection, scent dosing)? Wet-lab
   synthesis stays out — we let lab-automation platforms consume our
   contracts. *Lean: stay on our side of the line.*
3. **Standards strategy.** Emergent (best tool wins; recruit whoever
   shows up) vs evangelized (lobby hardware partners early). *Lean:
   emergent, with beautifully published specs.*
4. **The v1.0 moment.** Proposed definition of "the platform is real":
   a stranger connects a device we've never seen via the spec, writes a
   rule in a weekend, it does something real, and shares the result as
   files that work elsewhere. Agree on this target, and every phase gets
   judged by its distance to it.

## Gaps & debt (tracked, not scheduled)

- Actuation chain L1→L2→L5→L6 (the phases above).
- L4 science modules mostly have no UI consumers: `capability/brief.ts` and
  `capability/sensing.ts` back the Array Stage; `capability/planner.ts`,
  `capability/compute.ts`, `spectra/`, `cheminformatics/`, `ontology/`,
  `confounds/`, `report/`, `session/`, `transfer/`, `validate/`, `channels/`,
  `apps/` await real consumers.
- Registry/snapshot fence not yet enforced in code (decision 12 is the
  design; audit lands in P6).
- Debris to delete once confirmed: `tests/app.test.ts`,
  `playwright.config.ts` (rewrite-era Playwright test for UI that doesn't
  exist), `restore_css.py`, `update_css.py` (rewrite-era scripts).
- Pre-existing failing `data::` tests at HEAD: 5 mixture-naming tests expect
  `"Almond 20 + Orange 80"`; code produces `"Almond 20 Orange 80"`. Either
  the code gains the `+` joiner or the tests are corrected.

## Change log

- **2026-12-29 — v0.5:** Array Stage rebuilt as the **Capability Brief** (real evidence, not geometry). Evidence mode reuses the library's replicate loader and leave-one-out/permutation gate: verdict + Wilson-lower gauge + three explicit gate checks, descriptive replicate ridge, click-to-drop / shift-click-solo channel anatomy with live subset recomputation, a `NOW` move computed from `trialsToReachLower`, marker→sensing-principle coverage guide, local saved briefs + copyable summary, and prefill handoff to Separability. Plan mode gives the 3-per-class alternating fixture and the gate rule when no data exists. New modules: `src/capability/brief.ts` (+ tests), `src/capability/sensing.ts`; `computePlanner` no longer imported by the UI. SVG `#src-target`/`.cs-*` removed.
- **2026-12-28 — v0.4:** Array Stage built — replaced the rejected fixed-picker form with a free-form spatial contrast bench, draggable provenance-tagged response vectors, measured seeding from library recordings, open JSON/CSV spec import, and geometry-as-confusion. Planner engine wired in (`computePlanner`). (Rejected and removed in v0.5.)
- **2026-12-28 — v0.3:** capability planner design captured (target → array, Fisher-direction marginal estimator, 4-parameter sensor spec, LOSO with N<4 honesty, Pareto frontier + knee, residual confusion, Socratic goals ingestion). Implementation calls outstanding.

- **2026-12-25 — v0.2:** purpose, philosophy, problem→layer mapping, value
  governance tests, three-plane shape. All six implementation questions
  settled (decisions 8–13). OPEN list replaced with the four strategic
  forks. Licensing confirmed MIT.
- **2026-12-25 — v0.1:** initial capture of the platform discussion. Actuator
  layer settled (open contract, guarded core, rules-not-scripts, Vial scopes,
  hardline safety). Phases P1–P6 proposed.
