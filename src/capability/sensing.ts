// Curated open-vocabulary guide: declared chemical difference → sensing
// principles → channels that plausibly cover them.
//
// This is deliberately a guide, not a specification: coefficients are not
// invented, prices are cost classes not quotes, and a channel name match is
// flagged as a heuristic. The user's own records or a measured response are
// the only evidence that a sensor responds to their sample. Unknown markers
// stay unmapped — no principle is guessed.

export type CostClass = '$' | '$$' | '$$$';

export interface SensingOption {
  principle: string;
  example: string;
  cost: CostClass;
  note: string;
}

export interface MarkerClass {
  id: string;
  label: string;
  aliases: string[];
  /** Substrings of channel names that plausibly cover this marker. */
  channelHints: string[];
  options: SensingOption[];
}

export const MARKER_CLASSES: MarkerClass[] = [
  {
    id: 'co2', label: 'CO₂', aliases: ['co2', 'carbon dioxide'],
    channelHints: ['co2', 'scd', 'ndir'],
    options: [
      { principle: 'NDIR (4.3 µm)', example: 'Sensirion SCD41, Senseair S8', cost: '$$', note: 'Selective for CO₂; humidity-corrected modules exist. Cross-talk from other gases is small.' },
      { principle: 'Photoacoustic CO₂', example: 'PAS CO₂ modules', cost: '$$$', note: 'Selective; calibration and drift need checking on the module datasheet.' },
    ],
  },
  {
    id: 'ch4', label: 'CH₄ / LPG', aliases: ['ch4', 'methane', 'lpg', 'natural gas', 'propane', 'butane'],
    channelHints: ['ch4', 'lpg', 'mq-4', 'mq-5', 'mq-6', 'mq-9', 'tgs2611'],
    options: [
      { principle: 'NDIR (3.3 µm)', example: 'NDIR CH₄ module', cost: '$$$', note: 'Selective for methane; water and other hydrocarbons can cross-talk.' },
      { principle: 'MOX / semiconductor', example: 'MQ-4, MQ-6, Figaro TGS2611', cost: '$', note: 'Cheap and sensitive but broad — responds to other combustibles and VOCs; needs baseline and humidity control.' },
      { principle: 'Photoacoustic CH₄', example: 'PAS CH₄ module', cost: '$$$', note: 'Selective; typically the most expensive option.' },
    ],
  },
  {
    id: 'co', label: 'CO', aliases: ['co', 'carbon monoxide'],
    channelHints: ['co'],
    options: [
      { principle: 'Electrochemical CO', example: 'Alphasense CO-A4', cost: '$$', note: 'Selective CO cell; cross-sensitivity to H₂ is declared by the cell datasheet.' },
      { principle: 'NDIR (4.6 µm)', example: 'NDIR CO module', cost: '$$$', note: 'Selective and stable; CO₂ and H₂O can interfere.' },
      { principle: 'MOX CO', example: 'MQ-7', cost: '$', note: 'Cheap; needs cycling/heater control and baseline compensation.' },
    ],
  },
  {
    id: 'h2s', label: 'H₂S / sulfur', aliases: ['h2s', 'hydrogen sulfide', 'sulphide', 'sulfide', 'sulfur', 'sulphur', 'rotten egg'],
    channelHints: ['h2s', 'sulfur', 'mq-136'],
    options: [
      { principle: 'Electrochemical H₂S', example: 'Alphasense H2S-A1', cost: '$$', note: 'Selective cell; SO₂ cross-sensitivity is listed in the datasheet.' },
      { principle: 'MOX sulfur', example: 'MQ-136', cost: '$', note: 'Broad; responds to other VOCs and needs clean-air baseline.' },
    ],
  },
  {
    id: 'nh3', label: 'NH₃ / amines', aliases: ['nh3', 'ammonia', 'amine', 'amines', 'trimethylamine', 'tma', 'fishy'],
    channelHints: ['nh3', 'ammonia', 'amine', 'mq-137'],
    options: [
      { principle: 'Electrochemical NH₃', example: 'Alphasense NH3 cell', cost: '$$', note: 'Selective for ammonia; amine cross-sensitivity depends on the cell — check its datasheet.' },
      { principle: 'MOX amine-sensitive', example: 'MQ-137', cost: '$', note: 'Broad; other amines and VOCs also respond.' },
    ],
  },
  {
    id: 'no2', label: 'NO₂ / NOx', aliases: ['no2', 'nox', 'nitrogen dioxide', 'nitrogen oxides'],
    channelHints: ['no2', 'nox'],
    options: [
      { principle: 'Electrochemical NO₂', example: 'Alphasense NO2-A1', cost: '$$', note: 'Selective NO₂ cell; O₃ cross-sensitivity is declared.' },
      { principle: 'MOX NOx', example: 'MQ-135 (broad)', cost: '$', note: 'Not selective — only useful as a total-VOC/NOx proxy.' },
    ],
  },
  {
    id: 'so2', label: 'SO₂', aliases: ['so2', 'sulfur dioxide', 'sulphur dioxide'],
    channelHints: ['so2'],
    options: [
      { principle: 'Electrochemical SO₂', example: 'Alphasense SO2-A1', cost: '$$', note: 'Selective SO₂ cell; H₂S cross-sensitivity is declared.' },
    ],
  },
  {
    id: 'ethanol', label: 'Ethanol / alcohols', aliases: ['ethanol', 'alcohol', 'alcohols', 'isopropanol', 'ipa', 'methanol', 'propanol', 'c2h5oh'],
    channelHints: ['alcohol', 'ethanol', 'c2h5oh', 'mq-3', 'tgs2620'],
    options: [
      { principle: 'MOX alcohol', example: 'MQ-3, Figaro TGS2620', cost: '$', note: 'Sensitive to alcohols but broad — other VOCs respond too.' },
      { principle: 'PID (10.6 eV)', example: 'PID lamp module', cost: '$$$', note: 'Total VOC response; cannot tell ethanol from other organics.' },
      { principle: 'Electrochemical alcohol', example: 'Alphasense alcohol-A1', cost: '$$', note: 'Selective for ethanol and other alcohols; check the datasheet for its cross-sensitivity.' },
    ],
  },
  {
    id: 'voc', label: 'VOC (total)', aliases: ['voc', 'vocs', 'tvoc', 'volatile organic compounds'],
    channelHints: ['voc', 'sgp40', 'sgp41', 'bme680', 'mq-135'],
    options: [
      { principle: 'MOX VOC index', example: 'Sensirion SGP40/SGP41, Bosch BME688', cost: '$', note: 'Humidity-dependent and broad; gives a VOC index, not a species or concentration.' },
      { principle: 'PID (10.6 eV)', example: 'PID lamp module', cost: '$$$', note: 'Responds to many VOCs; cannot separate compounds without additional separation.' },
      { principle: 'Photoacoustic VOC', example: 'PAS VOC module', cost: '$$', note: 'Broad VOC response; check the datasheet for its declared range.' },
    ],
  },
  {
    id: 'h2', label: 'H₂', aliases: ['h2', 'hydrogen'],
    channelHints: ['h2', 'mq-8'],
    options: [
      { principle: 'Electrochemical H₂', example: 'H₂ EC cell', cost: '$$', note: 'Selective H₂ cell; CO cross-sensitivity is common.' },
      { principle: 'Catalytic / MOX', example: 'MQ-8', cost: '$', note: 'Broad combustibles response; baseline drift is likely.' },
      { principle: 'Thermal conductivity', example: 'TCD', cost: '$$$', note: 'Responds to H₂ by thermal conductivity; needs a reference channel.' },
    ],
  },
  {
    id: 'o2', label: 'O₂', aliases: ['o2', 'oxygen'],
    channelHints: ['o2'],
    options: [
      { principle: 'Galvanic O₂ cell', example: 'O₂-A2', cost: '$', note: 'Consumable cell with a finite lifetime; needs calibration.' },
      { principle: 'Paramagnetic', example: 'Paramagnetic O₂ analyser', cost: '$$$', note: 'Stable, no consumable; larger instrument.' },
    ],
  },
  {
    id: 'aromatics', label: 'Aromatics (BTEX / toluene)', aliases: ['toluene', 'benzene', 'xylene', 'btex', 'aromatic', 'aromatics'],
    channelHints: ['pid', 'voc', 'toluene'],
    options: [
      { principle: 'PID (10.6 eV)', example: 'PID lamp module', cost: '$$$', note: 'Responds to aromatics, but cannot tell toluene from benzene on its own.' },
      { principle: 'MOX', example: 'MQ-135', cost: '$', note: 'Broad; other VOCs respond.' },
    ],
  },
  {
    id: 'ketones', label: 'Ketones (acetone)', aliases: ['acetone', 'ketone', 'ketones'],
    channelHints: ['voc', 'pid'],
    options: [
      { principle: 'PID (10.6 eV)', example: 'PID lamp module', cost: '$$$', note: 'Responds to ketones among other VOCs; not compound-specific.' },
      { principle: 'MOX', example: 'MQ-135 / SGP40', cost: '$', note: 'Broad; relies on baseline and pattern recognition.' },
    ],
  },
  {
    id: 'acids', label: 'Organic acids (acetic)', aliases: ['acetic', 'acid', 'acids', 'vinegar', 'organic acid'],
    channelHints: ['voc', 'pid'],
    options: [
      { principle: 'MOX', example: 'MQ-135 / SGP40', cost: '$', note: 'Broad response; small organic acids are often weak on PID lamps.' },
      { principle: 'Electrochemical acid', example: 'acid EC cell', cost: '$$', note: 'Selectivity depends on the cell; check the datasheet.' },
    ],
  },
  {
    id: 'humidity', label: 'Water vapour (RH)', aliases: ['humidity', 'water vapor', 'water vapour', 'moisture', 'rh'],
    channelHints: ['humidity', 'rh', 'sht', 'bme'],
    options: [
      { principle: 'Capacitive RH/T', example: 'SHT4x, BME680', cost: '$', note: 'Measure it to compensate — humidity is a confound for MOX sensors, not a smell.' },
    ],
  },
  {
    id: 'combustion', label: 'Smoke / combustion', aliases: ['smoke', 'combustion', 'fire', 'burning'],
    channelHints: ['smoke', 'mq-2', 'mq-135', 'voc'],
    options: [
      { principle: 'MOX smoke', example: 'MQ-2, MQ-135', cost: '$', note: 'Broad response to combustion products; not specific to smoke.' },
      { principle: 'PID', example: 'PID lamp module', cost: '$$$', note: 'Responds to many combustion VOCs; cannot identify the source.' },
    ],
  },
];

export const MARKER_SUGGESTIONS: string[] = MARKER_CLASSES.map(m => m.label);

const SUBSCRIPTS: Record<string, string> = {
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4',
  '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
};

function normalise(text: string): string {
  return text.toLowerCase().replace(/[₀-₉]/g, ch => SUBSCRIPTS[ch] ?? ch);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasAlias(haystack: string, alias: string): boolean {
  const a = normalise(alias).trim();
  if (!a) return false;
  return new RegExp(`(^|[^a-z0-9])${escapeRegex(a)}([^a-z0-9]|$)`).test(haystack);
}

function splitTokens(text: string): string[] {
  return text
    .split(/[,;+·\n]|\band\b/i)
    .map(s => s.trim())
    .filter(s => s.length > 0);
}

/** Map free text to known marker classes; anything unmatched stays explicit. */
export function matchMarkers(text: string): { matched: MarkerClass[]; unknown: string[] } {
  const matched: MarkerClass[] = [];
  const unknown: string[] = [];
  for (const token of splitTokens(text)) {
    const norm = normalise(token);
    const cls = MARKER_CLASSES.find(m => m.aliases.some(a => hasAlias(norm, a)));
    if (cls) {
      if (!matched.includes(cls)) matched.push(cls);
    } else {
      unknown.push(token);
    }
  }
  return { matched, unknown };
}

/** Does a channel name look like it covers a marker? A name heuristic only. */
export function channelLooksLike(channel: string, marker: MarkerClass): boolean {
  const name = normalise(channel);
  return marker.channelHints.some(hint => {
    const h = normalise(hint);
    if (h.length <= 2) return new RegExp(`(^|[^a-z0-9])${escapeRegex(h)}([^a-z0-9]|$)`).test(name);
    return name.includes(h);
  });
}

export interface MarkerCoverage {
  marker: MarkerClass;
  coveredBy: string[];
  /** Options to consider when no channel name covers the marker. */
  gap: boolean;
}

export function coverage(channels: string[], markers: MarkerClass[]): MarkerCoverage[] {
  return markers.map(marker => {
    const coveredBy = channels.filter(ch => channelLooksLike(ch, marker));
    return { marker, coveredBy, gap: coveredBy.length === 0 };
  });
}
