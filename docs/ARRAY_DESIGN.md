# Sensor selection — a working system

Status: **draft for review.** Scope: choosing which sensors (and specs) a test
needs. Not fixture or hardware design.

## What the problem is

Given: what must be told apart, measured, or monitored — the substances, the
matrix, and the practical limits. Produce: the required sensor channels by
role/spec, a candidate set, what is unknown, and the smallest test that would
confirm the choice.

Selection is over **response axes** (principle, chemistry, operating point),
not product names.

## How people do it today

There is no open, vendor-neutral, general sensor-selection system. What exists:

- **Commercial e-noses:** a fixed broad array plus vendor application tuning.
  You buy the box, then test your samples against it.
- **Research / lab practice:** characterise the sample chemistry (headspace
  GC-MS or known markers) → shortlist broad and selective sensors from
  datasheets/literature → measure the real classes and interferents with
  replicates → prune to the smallest set that still separates (PCA, feature
  importance, genetic/forward selection) → validate across sessions.
- **OpenSmell already has a crude MOX-only version:** the 12
  `opensmell/presets/*.yaml` files list sensors, targets, roles and a rationale
  per use case. Missing: non-MOX sensors, spec checks beyond target lists,
  data-driven pruning, and explicit unknowns.

## The method — five steps

### 1. State the test (one short brief)

- Goal: classify classes / quantify an analyte / monitor a state / alarm.
- Classes or target analytes, with approximate concentration ranges.
- Matrix and conditions that change sensor response: humidity, temperature,
  major interferents; headspace or direct sampling.
- Hard limits that restrict sensor choice: response time, continuous vs spot,
  drift/lifetime, calibration need, budget/power/interface.
- Mark anything unknown as unknown. No fixture design here.

### 2. Name the chemical difference

For every class/target, list the species or properties that actually
distinguish it and their concentration range, plus the main interferents.
Source: measured headspace (GC-MS / reference method) or cited literature.

If this is unknown, finding it is the first task — before sensor choice. If the
difference is not chemical/observable in the sampled phase, no array fixes it.

### 3. Map differences to response axes

For each marker and interferent, ask which transduction principles respond,
how broad they are, and the caveat. This table is general chemistry, not a
product claim; LOD/selectivity must come from sensor evidence.

| Need | Principles that respond | Role / caveat |
|---|---|---|
| Total oxidisable VOCs / unknown mixture fingerprint | MOX chemiresistive, PID, conducting polymer, QCM/SAW | Broad and cross-selective; good for patterns, not compound IDs; humidity/temperature sensitive |
| Specific reactive gases (CO, H2S, NH3, NO2, O3) | Electrochemical (amperometric), selective MOX | Selective channel; depends on cell chemistry; still cross-sensitive to some gases |
| CO2, CH4, N2O and other IR-active gases | NDIR, photoacoustic | Selective or quantifying; band-specific, not a VOC fingerprint |
| Aromatics / specific VOC classes | PID, electrochemical, separation (micro-GC) + detector | PID alone is a total signal; separation adds selectivity and time |
| Humidity / temperature | T/RH reference sensor | Needed for compensation when not controlled |
| Drift / baseline in monitoring | periodic clean-air reference, baseline channel | Stability and recalibration may outrank sensitivity |

### 4. Compose the array

- **Cover:** every distinguishing marker has at least one responsive channel
  whose LOD/range covers the expected concentration. Every serious interferent
  is either handled by a selective channel or tracked by a compensating
  reference channel.
- **Complement:** channels must differ along some response axis (principle,
  chemistry/material, operating point). Do not add near-identical channels; if
  only broad channels exist, pick the most chemically different ones available.
- **Reference:** T/RH when uncontrolled; baseline/zero channel when drift
  matters (monitoring).
- **Filter specs:** drop candidates that fail LOD/range, response/recovery
  time, operating T/RH range, known interferent, drift/lifetime/poisoning, or
  power/interface/budget constraints. One channel per job; keep the minimum set.

### 5. Test and prune on real samples

- Run blanks, each class/level, and the major interferents at realistic levels,
  with at least three independent sessions.
- Look at which channels separate which pairs. Drop channels with no unique
  contribution; keep the minimum set that clears the gate (reuse Separability's
  held-out gate when replicates exist). If a pair still fails, add a channel
  aimed at that pair's chemistry.
- For monitoring, repeat across time/aging: drift, lifetime and recalibration
  can override sensitivity.
- Output: selected channel roles and spec bounds, candidates that meet them
  (with source and date), rejected candidates and why, remaining unknowns, and
  the next test.

## The selection brief (the only artifact)

1. Test brief — the five lines from step 1.
2. Chemical axes — marker/confounder | range | source | responding principle | broad/selective.
3. Requirements — role (primary/supporting/reference) | principle | target | spec bounds | reason.
4. Candidates — model | principle | key specs | source/date | meets or missing.
5. Decision & gaps — selected set, rejected + why, unknowns, next test.

## What is worth putting in software later

Only after the method works on paper:

- A lean **Sensor plan**: takes the brief, returns required roles/spec bounds
  and what the library cannot answer yet.
- A small **sourced sensor library**, seeded from the existing presets and
  `opensmell.constants.sensors.json`, plus verified non-MOX entries (NDIR CO2,
  electrochemical CO/H2S/NH3/NO2, PID, T/RH, gravimetric as sourced). Missing
  specs show as missing — never invented.
- **Your own recordings** feed the empirical half: which channels carry which
  pairs, and what dropping one does (the existing Separability subset test).
- The chemistry→principle table lives as an editable data file, not code.

Not worth it: a product catalog with rankings, or a one-click "best sensor"
recommendation without evidence.

## Decisions to confirm

1. Output is required sensor specs + candidate set + unknowns + next test, not
   a single product. None of the candidates are ranked without evidence.
2. First library scope: gas-phase MOX + electrochemical + NDIR + PID + T/RH
   (+ gravimetric if sourced); other modalities enter as axes/spec rows without
   needing a full feature extractor.
3. Monitoring is the same method with drift/lifetime as a first-class filter.
4. Seed the library from `presets/*.yaml` and `sensors.json`.
5. Build the brief as a doc/data file first; add a "Sensor plan" surface only
   if it is actually better in the app.
