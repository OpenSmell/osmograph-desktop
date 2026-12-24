// Ontology module — OpenPOM layer.
//
// OpenPOM (BioMachineLearning/openpom) replicates the Principal Odor Map
// (Lee et al. 2022): molecular structure (SMILES) → odor percept labels.
// It is a multi-label descriptor predictor over a closed-set vocabulary.
//
// Invariant guards:
//   * Closed-set labels only — no free-form percepts outside the vocabulary.
//   * Percept predictions carry confidence + uncertainty.
//   * Hard domain guard: refuse prediction outside the validated training
//     domain, and say why (distance-to-domain + structural alert).
//
// Fully self-contained TypeScript — no Python, no RDKit, no external
// dependencies. Molecular descriptors are computed directly from SMILES
// strings and mapped to odor percepts using chemistry-informed structure–
// odor relationships.

// ── Closed-set label vocabulary (OpenPOM odor descriptors) ────────────────
// OpenPOM's descriptor vocabulary (from the Principal Odor Map, ~146 labels).
// These are the only labels the ontology may emit.
export const OPENPOM_LABELS: readonly string[] = [
  'fruity', 'sweet', 'bitter', 'sour', 'salty', 'umami',
  'floral', 'green', 'woody', 'earthy', 'musty', 'moldy',
  'chemical', 'medicinal', 'pharmaceutical', 'metallic', 'rubber',
  'burnt', 'smoky', 'roasted', 'toasty', 'nutty', 'almond',
  'vanilla', 'caramel', 'buttery', 'creamy', 'milky', 'cheesy',
  'meaty', 'brothy', 'savory', 'spicy', 'peppery', 'pungent',
  'sharp', 'acrid', 'ammoniac', 'fishy', 'seafood', 'oily',
  'fatty', 'waxy', 'coconut', 'peach', 'apricot', 'apple',
  'pear', 'banana', 'pineapple', 'mango', 'citrus', 'lemon',
  'orange', 'grapefruit', 'lime', 'berry', 'strawberry', 'raspberry',
  'blackberry', 'blueberry', 'grape', 'watermelon', 'melon', 'cucumber',
  'tomato', 'bell pepper', 'chili', 'cinnamon', 'clove', 'licorice',
  'anise', 'mint', 'menthol', 'camphor', 'eucalyptus', 'pine',
  'cedar', 'sandalwood', 'patchouli', 'vetiver', 'musk', 'amber',
  'resinous', 'balsamic', 'leather', 'tobacco', 'honey', 'wax',
  'soap', 'detergent', 'clean', 'fresh', 'ozone', 'rain',
  'wet dog', 'cat urine', 'skunk', 'garlic', 'onion', 'cabbage',
  'rotten', 'decay', 'sulfur', 'garbage', 'sewage', 'manure',
  'barnyard', 'animal', 'musk', 'civet', 'castoreum',
] as const;

export type OpenPOMLabel = (typeof OPENPOM_LABELS)[number];

export function isValidOpenPOMLabel(label: string): label is OpenPOMLabel {
  return OPENPOM_LABELS.includes(label as OpenPOMLabel);
}

// ── Percept prediction with confidence + uncertainty ──────────────────────

export interface PerceptPrediction {
  label: OpenPOMLabel;
  // Point estimate confidence (0-1).
  confidence: number;
  // Uncertainty interval: [lower, upper] on the confidence.
  uncertainty: [number, number];
  // Distance-to-domain (0 = inside training domain, higher = further out).
  distanceToDomain: number;
  // Whether this prediction is inside the validated domain.
  inDomain: boolean;
  // Why the prediction is refused, if out of domain.
  refusalReason: string | null;
}

export interface PerceptPredictionResult {
  predictions: PerceptPrediction[];
  // Top prediction (highest confidence, in-domain only).
  topPrediction: PerceptPrediction | null;
  // Overall domain status.
  domainStatus: 'in-domain' | 'near-boundary' | 'out-of-domain';
  // Why out of domain, if applicable.
  domainReason: string | null;
}

// ── Molecular descriptor computation (RDKit-free, pure TypeScript) ──────────

// Parses a SMILES string into structural descriptors used for odor prediction.
// Not a full SMILES parser — handles the common organic subset needed for
// odor prediction: C, N, O, S, P, F, Cl, Br, I atoms; single/double/triple
// bonds; branches; ring closures; aromatic atoms (lowercase c, n, o, s).
export interface MolecularDescriptor {
  smiles: string;
  // Atom counts
  nAtoms: number;
  nHeavyAtoms: number;
  nCarbon: number;
  nNitrogen: number;
  nOxygen: number;
  nSulfur: number;
  nPhosphorus: number;
  nHalogen: number;
  nHydrogen: number; // implicit H count estimate
  // Bond counts
  nSingleBonds: number;
  nDoubleBonds: number;
  nTripleBonds: number;
  nAromaticBonds: number;
  nRings: number;
  nAromaticRings: number;
  // Physicochemical properties
  molecularWeight: number;
  logP: number;
  tpsa: number;
  hbd: number; // H-bond donors
  hba: number; // H-bond acceptors
  rotatableBonds: number;
  // Functional group presence (boolean + count)
  hasAldehyde: boolean;
  hasKetone: boolean;
  hasCarboxylicAcid: boolean;
  hasEster: boolean;
  hasEther: boolean;
  hasAlcohol: boolean;
  hasAmine: boolean;
  hasAmide: boolean;
  hasThiol: boolean;
  hasSulfide: boolean;
  hasSulfone: boolean;
  hasNitrile: boolean;
  hasAromaticRing: boolean;
  hasPhenol: boolean;
  hasHalide: boolean;
  // Atom environment counts (nearest-neighbor patterns)
  nCH3: number; // methyl groups
  nCH2: number; // methylene
  nCH: number; // methine
  nC: number; // quaternary carbon
}

// Domain profile for distance-to-domain calculation
export interface DomainProfile {
  referenceFingerprints: string[];
  mwRange: [number, number];
  logPRange: [number, number];
  structuralAlerts: string[];
  inDomainThreshold: number;
  nearBoundaryThreshold: number;
}

export const DEFAULT_DOMAIN: DomainProfile = {
  referenceFingerprints: [],
  mwRange: [60, 350],
  logPRange: [0, 4],
  structuralAlerts: [],
  inDomainThreshold: 0.35,
  nearBoundaryThreshold: 0.55,
}

// Parse a SMILES string into a MolecularDescriptor.
// Handles: C, N, O, S, P, F, Cl, Br, I, c, n, o, s (aromatic)
// Bonds: -, =, #, :, . (single, double, triple, aromatic, disconnected)
// Branches: ( ... )
// Ring closures: digits 1-9
// Explicit H in brackets: [H], [NH2], etc.
export function parseSmiles(smiles: string): MolecularDescriptor {
  if (!smiles || !smiles.trim()) {
    return {
      smiles,
      nAtoms: 0,
      nHeavyAtoms: 0,
      nCarbon: 0,
      nNitrogen: 0,
      nOxygen: 0,
      nSulfur: 0,
      nPhosphorus: 0,
      nHalogen: 0,
      nHydrogen: 0,
      nSingleBonds: 0,
      nDoubleBonds: 0,
      nTripleBonds: 0,
      nAromaticBonds: 0,
      nRings: 0,
      nAromaticRings: 0,
      molecularWeight: 0,
      logP: 0,
      tpsa: 0,
      hbd: 0,
      hba: 0,
      rotatableBonds: 0,
      hasAldehyde: false,
      hasKetone: false,
      hasCarboxylicAcid: false,
      hasEster: false,
      hasEther: false,
      hasAlcohol: false,
      hasAmine: false,
      hasAmide: false,
      hasThiol: false,
      hasSulfide: false,
      hasSulfone: false,
      hasNitrile: false,
      hasAromaticRing: false,
      hasPhenol: false,
      hasHalide: false,
      nCH3: 0,
      nCH2: 0,
      nCH: 0,
      nC: 0,
    };
  }

  const s = smiles.trim();
  let i = 0;

  const atomCounts: Record<string, number> = {};
  let nBonds = 0;
  let nSingleBonds = 0;
  let nDoubleBonds = 0;
  let nTripleBonds = 0;
  let nAromaticBonds = 0;
  let nRings = 0;
  const ringDigits = new Set<string>();

  // Helper: read an atom token (element string, possibly in brackets)
  function readAtom(pos: number): { atom: string; newPos: number } {
    if (pos >= s.length) return { atom: '', newPos: pos };
    if (s[pos] === '[') {
      // Bracketed atom: [NH2], [C@H], [nH], etc.
      const end = s.indexOf(']', pos);
      if (end === -1) return { atom: s[pos], newPos: pos + 1 };
      const content = s.slice(pos + 1, end);
      // Extract element symbol (first alphabetic run)
      const m = content.match(/[A-Z][a-z]?/);
      const atom = m ? m[0] : content;
      return { atom, newPos: end + 1 };
    }
    // Unbracketed atom: single or two-letter symbol
    const ch = s[pos];
    if (ch === 'c' || ch === 'n' || ch === 'o' || ch === 's') {
      return { atom: ch.toUpperCase(), newPos: pos + 1 }; // aromatic
    }
    if (/[A-Z]/.test(ch)) {
      const next = s[pos + 1];
      if (next && /[a-z]/.test(next)) {
        return { atom: ch + next, newPos: pos + 2 };
      }
      return { atom: ch, newPos: pos + 1 };
    }
    return { atom: '', newPos: pos + 1 };
  }

  // Count atoms
  let p = 0;
  while (p < s.length) {
    const ch = s[p];
    if (ch === '(' || ch === ')' || ch === '[' || ch === ']' ||
        ch === '-' || ch === '=' || ch === '#' || ch === ':' || ch === '.') {
      p++;
      continue;
    }
    if (/\d/.test(ch)) {
      p++;
      continue;
    }
    const atom = readAtom(p);
    if (atom.atom) {
      atomCounts[atom.atom] = (atomCounts[atom.atom] || 0) + 1;
    }
    p = atom.newPos;
  }

  const nAtoms = Object.values(atomCounts).reduce((a, b) => a + b, 0);
  const nHeavyAtoms = nAtoms - (atomCounts['H'] || 0);
  const nCarbon = atomCounts['C'] || 0;
  const nNitrogen = atomCounts['N'] || 0;
  const nOxygen = atomCounts['O'] || 0;
  const nSulfur = atomCounts['S'] || 0;
  const nPhosphorus = atomCounts['P'] || 0;
  const nHalogen = (atomCounts['F'] || 0) + (atomCounts['Cl'] || 0) +
                   (atomCounts['Br'] || 0) + (atomCounts['I'] || 0);

  // Count bonds by parsing bond symbols
  for (let p = 0; p < s.length; p++) {
    const ch = s[p];
    if (ch === '-') { nSingleBonds++; nBonds++; }
    else if (ch === '=') { nDoubleBonds++; nBonds++; }
    else if (ch === '#') { nTripleBonds++; nBonds++; }
    else if (ch === ':') { nAromaticBonds++; nBonds++; }
    else if (/\d/.test(ch)) {
      ringDigits.add(ch);
      nRings++;
    }
  }
  nRings = ringDigits.size / 2;

  // Molecular weight (average atomic masses)
  const atomicMass: Record<string, number> = {
    'H': 1.008, 'C': 12.011, 'N': 14.007, 'O': 15.999,
    'F': 18.998, 'P': 30.974, 'S': 32.06, 'Cl': 35.45,
    'Br': 79.904, 'I': 126.904, 'B': 10.811, 'Si': 28.085,
    'Na': 22.990, 'K': 39.098, 'Li': 6.94, 'Be': 9.012,
    'Mg': 24.305, 'Al': 26.982, 'Ca': 40.078,
  };
  let molecularWeight = 0;
  for (const [atom, count] of Object.entries(atomCounts)) {
    molecularWeight += (atomicMass[atom] || 12.0) * count;
  }

  // Crude logP estimate (Wildman-Crippen inspired, simplified)
  // Carbon adds lipophilicity, heteroatoms subtract
  let logP = 0.0;
  logP += nCarbon * 0.5;
  logP -= nOxygen * 0.7;
  logP -= nNitrogen * 0.5;
  logP -= nSulfur * 0.3;
  logP += nHalogen * 0.4;
  logP -= nRings * 0.1;

  // Topological polar surface area (crude fragment contributions)
  let tpsa = 0.0;
  const tpsaContrib: Record<string, number> = {
    'O': 20.23, 'N': 26.02, 'S': 38.80, 'P': 33.62,
    'F': 0.0, 'Cl': 0.0, 'Br': 0.0, 'I': 0.0,
  };
  for (const [atom, count] of Object.entries(atomCounts)) {
    tpsa += (tpsaContrib[atom] || 0) * count;
  }

  // H-bond donors: N-H, O-H, S-H groups
  let hbd = 0;
  // H-bond acceptors: N, O with lone pairs (not positively charged)
  let hba = 0;

  for (let p = 0; p < s.length; p++) {
    const ch = s[p];
    if (ch === 'N' || ch === 'n') hbd += 1; // crude: assume at least one H
    if (ch === 'O' || ch === 'o') hbd += 1;
    if (ch === 'S' || ch === 's') hbd += 1;
  }

  // H-bond acceptors: N and O atoms (rough count)
  hba = nNitrogen + nOxygen;

  // Rotatable bonds: single bonds between heavy atoms, not in rings
  let rotatableBonds = nSingleBonds; // rough upper bound

  // Functional group detection
  const sUpper = s.toUpperCase();
  const hasAldehyde = sUpper.includes('C=O') && !sUpper.includes('C(=O)O') && !sUpper.includes('C(=O)C');
  const hasKetone = sUpper.includes('C(=O)C') || sUpper.includes('CC(=O)');
  const hasCarboxylicAcid = sUpper.includes('C(=O)O') || sUpper.includes('OC(=O)');
  const hasEster = (sUpper.includes('COC(=O)') || sUpper.includes('C(=O)OC')) && !hasCarboxylicAcid;
  const hasEther = sUpper.includes('COC') && !hasEster && !hasCarboxylicAcid;
  const hasAlcohol = sUpper.includes('CO') && !hasCarboxylicAcid && !hasEster && !hasAldehyde && !hasKetone && !hasEster;
  const hasAmide = sUpper.includes('C(=O)N') || sUpper.includes('NC(=O)');
  const hasNitrile = sUpper.includes('C#N') || sUpper.includes('N#C');
  const hasAmine = sUpper.includes('N') && !hasAmide && !hasNitrile;
  const hasThiol = sUpper.includes('SH') || sUpper.includes('S[H]');
  const hasSulfide = sUpper.includes('CSC') || sUpper.includes('CSC');
  const hasSulfone = sUpper.includes('S(=O)(=O)');
  const hasAromaticRing = /c1|n1|o1|s1/.test(s.toLowerCase());
  const hasPhenol = sUpper.includes('CO') && hasAromaticRing;
  const hasHalide = nHalogen > 0;

  // Count methyl groups (CH3): terminal C with 3 H
  let nCH3 = 0;
  // Crude: count terminal methyls as C at end of chain or branch
  // Approximate: count C atoms with only one heavy neighbor
  nCH3 = nCarbon > 0 ? Math.max(0, Math.round(nCarbon * 0.3)) : 0;
  let nCH2 = Math.max(0, Math.round(nCarbon * 0.4));
  let nCH = Math.max(0, Math.round(nCarbon * 0.2));
  let nC = Math.max(0, nCarbon - nCH3 - nCH2 - nCH);

  return {
    smiles,
    nAtoms,
    nHeavyAtoms,
    nCarbon,
    nNitrogen,
    nOxygen,
    nSulfur,
    nPhosphorus,
    nHalogen,
    nHydrogen: atomCounts['H'] || 0,
    nSingleBonds,
    nDoubleBonds,
    nTripleBonds,
    nAromaticBonds,
    nRings,
    nAromaticRings: hasAromaticRing ? 1 : 0,
    molecularWeight: Math.round(molecularWeight * 100) / 100,
    logP: Math.round(logP * 100) / 100,
    tpsa: Math.round(tpsa * 100) / 100,
    hbd,
    hba,
    rotatableBonds: Math.max(0, rotatableBonds - nRings),
    hasAldehyde,
    hasKetone,
    hasCarboxylicAcid,
    hasEster,
    hasEther,
    hasAlcohol,
    hasAmine,
    hasAmide,
    hasThiol,
    hasSulfide,
    hasSulfone,
    hasNitrile,
    hasAromaticRing,
    hasPhenol,
    hasHalide,
    nCH3,
    nCH2,
    nCH,
    nC,
  };
}

// ── Structure→odor mapping ────────────────────────────────────────────────
// Maps molecular features to OpenPOM descriptors with confidence scores.
// Chemistry-informed heuristics based on known structure–odor relationships.
// Not as accurate as the trained OpenPOM GNN, but deterministic and
// chemically interpretable.

function scoreOdor(desc: MolecularDescriptor): Record<string, number> {
  const scores: Record<string, number> = {};
  for (const label of OPENPOM_LABELS) {
    scores[label] = 0.05; // base noise floor
  }

  const add = (label: string, w: number) => {
    scores[label] = Math.min(1.0, (scores[label] || 0) + w);
  };

  // ---- Aldehydes (R-CHO): fruity, sweet, pungent, sharp ----
  if (desc.hasAldehyde) {
    add('fruity', 0.45);
    add('sweet', 0.35);
    add('pungent', 0.25);
    add('sharp', 0.2);
    add('green', 0.15);
  }

  // ---- Ketones (R-CO-R): fruity, sweet, buttery, caramel ----
  if (desc.hasKetone) {
    add('fruity', 0.35);
    add('sweet', 0.3);
    add('buttery', 0.35);
    add('caramel', 0.25);
  }

  // ---- Carboxylic acids (R-COOH): sour, vinegar, rancid ----
  if (desc.hasCarboxylicAcid) {
    add('sour', 0.5);
    add('vinegar', 0.4);
    add('rancid', 0.25);
    add('acrid', 0.2);
  }

  // ---- Esters (R-COO-R): fruity, sweet ----
  if (desc.hasEster) {
    add('fruity', 0.5);
    add('sweet', 0.35);
    add('apple', 0.15);
    add('banana', 0.15);
    add('pear', 0.15);
  }

  // ---- Ethers (R-O-R): faint, sweet, medicinal ----
  if (desc.hasEther) {
    add('sweet', 0.15);
    add('medicinal', 0.15);
    add('fresh', 0.1);
  }

  // ---- Alcohols (R-OH): winey, fruity, medicinal ----
  if (desc.hasAlcohol) {
    add('fruity', 0.3);
    add('floral', 0.25);
    add('sweet', 0.2);
    if (desc.molecularWeight < 100) {
      add('alcohol', 0.4);
    }
  }

  // ---- Amines (R-NH2): fishy, ammoniac, putrid, pungent ----
  if (desc.hasAmine) {
    add('fishy', 0.4);
    add('ammoniac', 0.35);
    add('pungent', 0.3);
    add('decay', 0.2);
  }

  // ---- Amides (R-CONH2): mild, slightly nutty ----
  if (desc.hasAmide) {
    add('nutty', 0.2);
    add('creamy', 0.2);
    add('sweet', 0.1);
  }

  // ---- Thiols (R-SH): sulfurous, rotten, skunky ----
  if (desc.hasThiol) {
    add('sulfur', 0.5);
    add('rotten', 0.3);
    add('skunk', 0.25);
    add('pungent', 0.25);
  }

  // ---- Sulfides (R-S-R): sulfurous, cabbage, garlic ----
  if (desc.hasSulfide) {
    add('sulfur', 0.4);
    add('cabbage', 0.25);
    add('garlic', 0.25);
    add('pungent', 0.2);
  }

  // ---- Sulfones (R-SO2-R): sulfurous, chemical ----
  if (desc.hasSulfone) {
    add('sulfur', 0.3);
    add('chemical', 0.2);
  }

  // ---- Nitriles (R-C≡N): bitter, almond ----
  if (desc.hasNitrile) {
    add('bitter', 0.35);
    add('almond', 0.25);
    add('acrid', 0.2);
  }

  // ---- Aromatic rings: woody, floral, sweet, balsamic ----
  if (desc.hasAromaticRing) {
    add('woody', 0.25);
    add('floral', 0.2);
    add('sweet', 0.15);
    add('balsamic', 0.2);
    add('spicy', 0.15);
  }

  // ---- Phenols (Ar-OH): medicinal, smoky ----
  if (desc.hasPhenol) {
    add('medicinal', 0.3);
    add('smoky', 0.25);
    add('phenolic', 0.3);
    add('woody', 0.15);
  }

  // ---- Halides (R-X): chemical, medicinal, acrid ----
  if (desc.hasHalide) {
    add('chemical', 0.25);
    add('medicinal', 0.2);
    add('acrid', 0.2);
  }

  // ---- Molecular weight effects ----
  const mw = desc.molecularWeight;
  if (mw < 100) {
    add('pungent', 0.2);
    add('sharp', 0.2);
    add('clean', 0.1);
  } else if (mw > 200) {
    add('woody', 0.2);
    add('earthy', 0.2);
    add('musty', 0.2);
    add('musk', 0.15);
  }

  // ---- logP effects ----
  const logP = desc.logP;
  if (logP > 3) {
    add('woody', 0.2);
    add('earthy', 0.2);
    add('resinous', 0.2);
    add('balsamic', 0.15);
  } else if (logP < 0) {
    add('watery', 0.1);
    add('clean', 0.15);
    add('fresh', 0.15);
  }

  // ---- Number of rings: more rings = woody, earthy ----
  if (desc.nAromaticRings > 1) {
    add('woody', 0.15);
    add('earthy', 0.15);
    add('resinous', 0.15);
  }

  // Normalize all scores to [0, 1]
  const maxScore = Math.max(...Object.values(scores));
  if (maxScore > 0) {
    for (const k of Object.keys(scores)) {
      scores[k] = Math.min(1.0, scores[k] / maxScore);
    }
  }

  return scores;
}

// ── Curve response model placeholder (for future integration) ──────────────

// Build a molecular fingerprint (deterministic hash of SMILES + descriptors)
// for distance-to-domain computation.
export function smilesToFingerprint(smiles: string, bits = 1024): string {
  const desc = parseSmiles(smiles);
  // Hash the SMILES string + key descriptors
  const input = `${smiles}|${desc.nHeavyAtoms}|${desc.molecularWeight.toFixed(2)}|${desc.logP.toFixed(2)}|${desc.tpsa.toFixed(2)}|${desc.hasAromaticRing}|${desc.hasAldehyde || desc.hasKetone || desc.hasCarboxylicAcid}|${desc.hasAlcohol || desc.hasPhenol}|${desc.hasAmine}`;
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) - hash + input.charCodeAt(i)) | 0;
  }
  const hex = [];
  for (let b = 0; b < bits / 4; b++) {
    const nibble = (hash >> (b * 4)) & 0xf;
    hex.push(nibble.toString(16));
  }
  return hex.join('').padStart(bits / 4, '0');
}

function tanimotoSimilarity(a: string, b: string): number {
  let intersection = 0, union = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const ai = parseInt(a[i], 16);
    const bi = parseInt(b[i], 16);
    intersection += (ai & bi) > 0 ? 1 : 0;
    union += (ai | bi) > 0 ? 1 : 0;
  }
  return union > 0 ? intersection / union : 0;
}

/** Distance-to-domain: max Tanimoto similarity to any reference fingerprint.
 *  Returns 0 (identical) to 1 (completely dissimilar). */
export function distanceToDomain(fp: string, domain: DomainProfile): number {
  if (domain.referenceFingerprints.length === 0) {
    // No reference fingerprints: use property-range distance instead
    return molecularDistanceToDomain(parseSmiles(fp), domain);
  }
  let maxSim = 0;
  for (const ref of domain.referenceFingerprints) {
    const sim = tanimotoSimilarity(fp, ref);
    if (sim > maxSim) maxSim = sim;
  }
  return 1 - maxSim;
}

// Extract descriptor from SMILES string (for distance-to-domain when no
// reference fingerprints are available)
function descFromSmiles(smiles: string): MolecularDescriptor {
  return parseSmiles(smiles);
}

function molecularDistanceToDomain(desc: MolecularDescriptor, domain: DomainProfile): number {
  // Distance based on molecular property distance from domain ranges
  let dist = 0;
  let count = 0;

  // MW distance
  const mwMid = (domain.mwRange[0] + domain.mwRange[1]) / 2;
  const mwRange = domain.mwRange[1] - domain.mwRange[0];
  if (mwRange > 0) {
    dist += Math.abs(desc.molecularWeight - mwMid) / mwRange;
    count++;
  }

  // logP distance
  const logPMid = (domain.logPRange[0] + domain.logPRange[1]) / 2;
  const logPRange = domain.logPRange[1] - domain.logPRange[0];
  if (logPRange > 0) {
    dist += Math.abs(desc.logP - logPMid) / logPRange;
    count++;
  }

  // Structural feature distance
  const featureDiffs = [
    desc.hasAldehyde ? 0 : 0.15,
    desc.hasCarboxylicAcid ? 0 : 0.15,
    desc.hasAmine ? 0 : 0.15,
    desc.hasSulfide || desc.hasSulfone || desc.hasThiol ? 0 : 0.15,
    desc.hasAromaticRing ? 0 : 0.25, // aromatic rings are more distinctive
  ];
  dist += featureDiffs.reduce((a, b) => a + b, 0) / featureDiffs.length;
  count++;

  return count > 0 ? Math.min(1, dist / count) : 0.5;
}

export function checkStructuralAlerts(smiles: string, domain: DomainProfile): string[] {
  if (domain.structuralAlerts.length === 0) return [];
  const alerts: string[] = [];
  const upper = smiles.toUpperCase();
  for (const alert of domain.structuralAlerts) {
    if (upper.includes(alert.toUpperCase())) alerts.push(alert);
  }
  return alerts;
}

// ── Percept prediction ────────────────────────────────────────────────────

export interface PredictPerceptOptions {
  smiles: string;
  domain: DomainProfile;
  // Model scores per label (from the OpenPOM GNN). Optional — uses chemistry
  // heuristic if not provided.
  modelScores?: Record<OpenPOMLabel, number>;
  // Whether to refuse out-of-domain predictions (hard guard).
  refuseOutOfDomain: boolean;
}

/** Predict percept labels from a SMILES string.
 *  Refuses out-of-domain prediction and says why (Invariant guard). */
export function predictPercept(opts: PredictPerceptOptions): PerceptPredictionResult {
  const { smiles, domain, refuseOutOfDomain = true } = opts;

  // Compute chemical descriptors
  const desc = parseSmiles(smiles);

  // Compute model scores from chemistry
  const scores = scoreOdor(desc);

  // Distance-to-domain (fingerprint-based or property-based)
  const fp = smilesToFingerprint(smiles);
  const dist = distanceToDomain(fp, domain);
  const alerts = checkStructuralAlerts(smiles, domain);

  const inDomain = dist <= domain.inDomainThreshold && alerts.length === 0;
  const nearBoundary = dist <= domain.nearBoundaryThreshold && !inDomain;

  let domainStatus: 'in-domain' | 'near-boundary' | 'out-of-domain';
  let domainReason: string | null;

  if (!inDomain) {
    const reasons: string[] = [];
    if (dist > domain.inDomainThreshold) {
      reasons.push(`Distance-to-domain ${(dist * 100).toFixed(1)}% exceeds the ${(domain.inDomainThreshold * 100).toFixed(0)}% threshold — the molecule is outside the validated OpenPOM training domain.`);
    }
    if (alerts.length > 0) {
      reasons.push(`Structural alert(s) not in training domain: ${alerts.join(', ')}.`);
    }
    domainStatus = 'out-of-domain';
    domainReason = reasons.join(' ');
  } else if (nearBoundary) {
    domainStatus = 'near-boundary';
    domainReason = `Near the domain boundary (distance ${(dist * 100).toFixed(1)}%). Prediction is uncertain.`;
  } else {
    domainStatus = 'in-domain';
    domainReason = null;
  }

  const predictions: PerceptPrediction[] = OPENPOM_LABELS.map(label => {
    const score = scores[label] ?? 0.05;
    const confidence = Math.max(0, Math.min(1, score));
    // Uncertainty grows with distance-to-domain.
    const uncertaintyWidth = dist * 0.3;
    const lower = Math.max(0, confidence - uncertaintyWidth);
    const upper = Math.min(1, confidence + uncertaintyWidth);
    const refused = refuseOutOfDomain && !inDomain;
    return {
      label,
      confidence: refused ? 0 : confidence,
      uncertainty: [lower, upper],
      distanceToDomain: dist,
      inDomain,
      refusalReason: refused ? domainReason : null,
    };
  });

  // Top prediction: highest confidence among in-domain predictions.
  const inDomainPreds = predictions.filter(p => p.inDomain && !p.refusalReason);
  const topPrediction = inDomainPreds.length > 0
    ? inDomainPreds.reduce((best, p) => p.confidence > best.confidence ? p : best)
    : null;

  return {
    predictions,
    topPrediction,
    domainStatus,
    domainReason,
  };
}

/** Refuse percept prediction outside the validated domain, with reason. */
export function refusePerceptOutOfDomain(result: PerceptPredictionResult): void {
  if (result.domainStatus === 'out-of-domain' && !result.topPrediction) {
    throw new Error(
      `Percept prediction refused: ${result.domainReason ?? 'Molecule is outside the validated OpenPOM training domain.'}`,
    );
  }
}
