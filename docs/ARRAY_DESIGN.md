# The array problem — a sensing-system design system (draft for review)

Status: **draft for review, 2026-12-29.** Not settled, no UI built against it.
This document proposes a system that solves "what sensing system do I need?"
once, for any modality and any point in time — MOX arrays, incumbent
instruments, and sensors that do not exist yet — and then separates the parts
that belong in software from the parts that do not.

The question is bigger than *olfaction*. The object is a **chemical decision**:
tell X from Y, measure X, monitor X over time, flag an unknown. Digital
olfaction is the gas-phase instance; digital chemistry covers the rest. The
system below never assumes a transduction principle.

---

## 1. Why "pick an array" cannot be solved by a selector

Five facts break the naive approach (sensor database → recommend a list):

1. **An array is a whole measurement chain, not a list of chips.** Front end
   (sampling, headspace, preconcentration, humidity/temperature control,
   filters, flow path, separation, modulation), sensing elements, readout,
   calibration/decision model, protocol, and action all shape the result.
2. **Form factor and airflow are chemistry inputs.** Geometry sets residence
   time, boundary-layer transport, drying, saturation and response/recovery
   kinetics. A sensor is a different instrument in a different fixture. Array,
   fixture, airflow and protocol must be designed together.
3. **No universal optimum.** Optimality is conditional on task, sample and
   environment distributions, error costs, and constraints (size, power, cost,
   time, lifetime, calibration burden, maintenance). More channels can help,
   do nothing, or hurt (collinearity, noise, drift surface, cost, training).
   Optimal means *minimum cost/complexity that clears the task with evidence*,
   not *maximum information*.
4. **Datasheets are not capability.** They are sparse lab claims under stated
   conditions. Real selectivity is emergent (mixtures, humidity, temperature,
   aging, flow, history). Cross-condition comparison is not evidence —
   the platform already treats it as an invariant violation.
5. **A catalog ages instantly.** Incumbent systems are whole systems, not
   sensor parts; future transducers are absent from any catalog. A durable
   asset is an open representation plus an evidence protocol plus a repeatable
   decision loop — not a product database.

So the system is not an answer engine. It is a **design-and-evidence loop**
that can absorb any present or future sensor, and that outputs a decision with
its uncertainty and the cheapest next test, rather than a false-precision
"best array".

---

## 2. The system: four records and one loop

```
Task Record ──▶ chemistry / physics decomposition
      │                    │
      │                    ▼
      │            Design space (architectures + fixture + protocol)
      │                    │
      │                    ▼
      └────────▶ Capability Records (evidence-tiered, conditions attached)
                           │
                           ▼
                  Cheapest experiment that can change the decision
                           │
                           ▼
                 Decision Record (frontier + next test + risks)
                           │
                    field evidence feeds back
```

The durable nouns are four records. They are storage formats and thinking
tools first; software is a later, optional consumer.

### 2.1 Task Record — what decision, under what conditions

- Decision(s): classify / quantify / monitor / detect unknown / localise.
- Target states or quantities; sample distribution; phase; concentration
  regime; matrix and interferents; sample preparation.
- Environment distribution: temperature, humidity, pressure, flow, background
  chemistry, vibration, power quality.
- Required performance **per metric**, as bounds (e.g. 95% lower bound on
  held-out accuracy ≥ τ; quantification error within ±δ; false-alarm rate ≤ α;
  latency ≤ t), not "accurate".
- Constraints: form factor and airflow envelope, power, size, cost (BOM,
  calibration, consumables, service), time-to-result, lifetime, duty cycle,
  safety/regulatory, deployment mode (lab / handheld / fixed / inline /
  wearable).
- Cost of each error direction (false positive vs false negative vs missed
  event).
- Explicit **unknowns**: any field not yet known stays unknown with what would
  settle it. A design cannot be evaluated against a missing requirement; the
  system says so instead of inventing one.

### 2.2 Capability Record — one honest declaration for anything

One schema for a sensor element, a front-end component (preconcentrator,
column, dryer, filter), a composite architecture, a whole incumbent
instrument, or a future device. Modality-neutral fields:

- **Identity & provenance:** what it is, transduction principle, what it
  measures, source/version/licence.
- **Operating coupling:** flow, temperature, humidity, pressure, preconditioning, warm-up, response and recovery time constants, saturation,
  power, size, lifetime, drift/aging, poisoning, cross-sensitivities to
  environment. *(This is where airflow/form-factor coupling is expressed and
  where driver-level specs plug in.)*
- **Response claims:** for each analyte / confounder / condition class — what
  is claimed, measured, or unknown; uncertainty; conditions of record.
- **Evidence tier** on every claim:
  - **L0 — mechanism hypothesis** (physics/chemistry expectation; nothing
    measured; useful for future sensors)
  - **L1 — vendor specification** (declared, not independently verified)
  - **L2 — independent published measurement** (with conditions and citation)
  - **L3 — own bench characterisation** in the nominated fixture / conditions
  - **L4 — on-sample or field validation** with a reproducibility manifest
- **Known unknowns** and refusal conditions.
- **Interface:** optional link to a driver contract when hardware is real.

Rules: every number carries a tier, conditions and a manifest; numbers from
different conditions are never compared without an explicit transfer record;
unknown stays unknown. Same six invariants as the rest of the platform.

### 2.3 Design Record — an architecture, not a shopping list

A composition with explicit coupling:

`front end (sampling, prep, flow, humidity/temperature, preconcentration,
separation/modulation) + element set + readout + protocol + decision model`

- Element sets are described by **principle and role**, not brand.
- Composition rules that must be visible, e.g.: a separator adds latency and
  needs a clean carrier; a preconcentrator changes kinetics and saturation;
  two chemiresistors that respond to the same latent factor are not two
  channels of information; increasing flow can shorten response time and
  reduce sensitivity simultaneously.
- Fixture and airflow are design variables inside the record, alongside the
  elements — never assumed away.

### 2.4 Evidence & Decision Record — the output

For a Task Record and one or more Design Records:

- **Status per candidate:** meets on current evidence / plausible pending
  test X (cost, time) / ruled out (reason + evidence tier) / unknown.
- **Pareto frontier** over performance bounds, latency, cost, size/power,
  robustness, maintenance, not a single winner.
- **Rejected set and why**, tied to evidence or explicit test.
- **Next experiment:** the cheapest one that can change the decision.
- **Residual risks** (confounds, drift, matrix effects, transfer limits).
- **Manifest** tying every number to its source and tier.

Acceptance maths belongs to the task type, not to the template: classification
reuses the existing reproducibility gate (Wilson lower bound on held-out
leave-one-session-out accuracy, permutation p, held-out count, manifest);
quantification needs calibration error/interval coverage; monitoring needs
false-alarm/miss rates and latency; open-set/anomaly needs negative controls.
These must be defined per task type before any comparison is called a verdict.

---

## 3. The procedure — how the system is used

0. **Check the chemical premise.** Does the decision rest on a difference in
   the sampled phase that some transduction can physically observe? If not
   (e.g. same substance, different label), no array fixes it — stop truthfully.
1. **Write the Task Record.** Fill what is known; mark the rest unknown. Fix
   acceptance bounds and constraints only where real.
2. **Decompose the target.** Which species or properties differ, in what
   concentration regime, against which matrix and confounders, in which phase?
   If unknown, the first experiment is an analytical reference measurement
   (e.g. GC-MS or a wet-lab method), not sensor shopping.
3. **Enumerate principles and architectures.** List transduction mechanisms
   that can respond to that difference across all modalities. Map them to
   candidate Design Records (including incumbent whole systems) and co-design
   sampling/fixture/airflow.
4. **Collect Capability Records.** Mark tiers and unknowns; drop what hard
   constraints or physics already rule out; never fill a gap with a guess.
5. **Run the cheapest discriminating experiment.** Only tests that can change
   the design decision. Typical order: reference chemistry → fixture/airflow
   characterisation in your real geometry → noise, drift and cross-sensitivity
   probe → task-level evidence with independent sessions → blind on-sample or
   field validation. Task-level outputs reuse the platform's gate maths and
   manifests unchanged.
6. **Decide and record.** Frontier + evidence tier per claim + one next test.
   If nothing is feasible, state which requirement or constraint must change.
   If evidence is missing, state what would settle it.
7. **Feed back.** Deployment drift, confound and field data become L4
   evidence; Capability Records and protocols improve. This loop is the asset.

---

## 4. Scope: every modality, incumbents, future sensors, all of chemistry

- **Modality-neutral by construction.** Separation (micro-GC, IMS/FAIMS),
  spectroscopy (NDIR, NIR, Raman, colorimetric), gravimetric (QCM/SAW),
  electrochemical (amperometric, potentiometric, solid-electrolyte),
  chemiresistive/FET (MOX, graphene/CNT, organic), affinity/bio (enzymes,
  antibodies, aptamers, imprinted polymers), mass spectrometry and hybrids all
  fill the same Capability Record through the same fields. MOX is one row,
  never the model.
- **Incumbent systems** enter as whole-system Design Records with cost,
  consumables, size and evidence; they compete on the same Task Record as
  anything else.
- **Future sensors** enter as L0 hypothesis records: principle + expected
  interaction + known unknowns. The system immediately says what to measure
  first — directly useful for developing your own sensors before a catalog
  exists.
- **Digital chemistry beyond olfaction.** The Task Record names the chemical
  decision variable and sampled phase (gas, headspace, liquid, inline, open
  air). Differences in physics live in the operating-coupling fields; the
  loop does not change.

---

## 5. What belongs in software — and what does not

Criterion: software only when it makes evidence **computable, comparable, or
reusable**. Everything else is a template, protocol, document or lab practice.

**App-worthy (candidates, in likely order, none approved yet):**

1. **Capability Record schema + validator.** Import/export, tier and
   condition validation, provenance manifests. Ties directly to the day-one
   open driver contract: any hardware, present or future, can declare itself
   in the same format.
2. **Task Brief.** A guided way to write a Task Record — open vocabulary,
   explicit unknowns, no recommendation without evidence. Output is a portable
   file, not a walled garden.
3. **Experiment brief.** Protocol, conditions, required metadata, and minimal
   sample-size arithmetic derived from the task's gate. Mostly deterministic
   logic and templates.
4. **Gated comparison / Decision Record.** Extend the Separability machinery
   from "which channel carries this pair" to "which candidate design meets
   this Task Record" using real rows: Wilson/leave-one-out/permutation gates,
   Pareto from declared bounds, explicit evidence tiers. Subset testing
   already exists and is the right primitive.
5. **What-if evaluation** only where data exists (e.g. dropping a channel,
   adding a candidate with L3 evidence). Never speculative scoring.

**Not app, or not hardcoded:**

- A product catalog, vendor rankings or "best sensor for X" claims.
- Physics simulation of arbitrary devices; CAD/electronics/mechanical design.
- Lab automation/execution; procurement; safety-critical decisions.
- Static market/spec numbers without provenance.

No static "optimal array database". Shared evidence lands as files importable
by anyone, like Vials and reproducibility manifests.

---

## 6. First steps (no software until they hold)

1. Turn the four records into one-page schemas with a field list and rules
   (this document is the frame; the schemas are the artifact).
2. Run **two contrasting worked examples** end-to-end to expose gaps:
   - a reversible gas-phase array task from our real replicate library
     (including fixture/airflow constraints and the cheapest bench test);
   - a non-MOX candidate / incumbent or a future L0 sensor (e.g. micro-GC +
     detector, NDIR + electrochemical, or a graphene-FET hypothesis), showing
     it uses the same records with no special mode.
3. Define acceptance maths for the other task types (quantification,
   monitoring, open-set) beside the existing classification gate.
4. Only then choose which single artifact (if any) deserves app UX, and
   design it against a real consumer.
5. Keep `src/capability/planner.ts`, `compute.ts`, `sensing.ts` unwired until
   the representation has survived the examples.

---

## 7. Open questions for review

1. Is the object the co-designed **sensing system** (elements + sampling/
   fixture/airflow + protocol + model), with "array" only one case? (Proposed
   yes.)
2. Should output always be frontier + evidence tier + next experiment (never a
   single "buy this")? (Proposed yes.)
3. Which task types are in v1: classification only, or quantification and
   monitoring from the start? Records can be shared from day one, but
   acceptance maths must exist before a verdict.
4. Do we accept the L0–L4 evidence tiers and reuse the platform's invariant /
   driver-capability contract as the interface?
5. How much should the app compute versus merely store, validate and compare
   with real rows?
6. Which worked example should pressure-test the system first — MOX task or
   one of your own sensor ideas?
7. Confirm: no product recommendations without L3/L4 evidence for the stated
   task and conditions.
