// Chemical property library for sensor interpretation.
//
// These are manufacturer-published and scientifically reported values for
// common indoor air pollutants and odorants. Used to answer: "What can this
// sensor rig actually detect?" and "Is this sensor appropriate for detecting X?"
//
// All values are sourced from manufacturer datasheets, EPA, WHO, NIOSH, and
// peer-reviewed odor threshold literature. Where a value is uncertain, it is
// marked as such rather than fabricated.

export type ChemicalRole = 'criteria-pollutant' | 'voc' | 'odorant' | 'combustion-product' | 'biological' | 'ventilation-marker';

export interface ChemicalSpec {
  id: string;                     // e.g. 'pm25', 'co2', 'co', 'no2', 'limonene'
  name: string;                   // Common name
  formula?: string;               // Chemical formula (e.g. 'CO₂', 'C₆H₆')
  cas?: string;                   // CAS registry number
  role: ChemicalRole;
  unit: 'ug/m3' | 'mg/m3' | 'ppm' | 'ppb' | 'ppbv' | 'counts/L';
  
  // WHO / EPA guideline values (for context, not regulatory claims)
  epaAqiBreakpoint?: number;      // µg/m³ or ppm at AQI=100 (Moderate threshold)
  whoAqg?: number;                // WHO 2021 guideline level (same units)
  
  // Odor detection threshold (ppb) - from literature, varies by study
  odorThresholdPpb?: number;
  odorDescription?: string;       // e.g. "pine-like", "rotten egg", "sweet"
  
  // Sources for verification
  sources: string[];
  
  caveats: string[];              // Limitations on detection or interpretation
}

export const CHEMICALS: ChemicalSpec[] = [
  // === Criteria pollutants (EPA AQI) ===
  {
    id: 'pm25',
    name: 'Fine particulate matter (PM2.5)',
    formula: 'PM2.5',
    role: 'criteria-pollutant',
    unit: 'ug/m3',
    epaAqiBreakpoint: 35.4,  // AQI=100 (Moderate boundary)
    whoAqg: 15.0,            // WHO 2021 24-hour guideline
    sources: ['https://www.ecfr.gov/current/title-40/chapter-I/subchapter-C/part-58/appendix-Appendix%20G%20to%20Part%2058', 'https://www.who.int/publications/i/item/9789240034228'],
    caveats: ['Requires optical particle counter (SPS30, PMS5003, HPMA115S0).', 'Does not distinguish particle composition.'],
  },
  {
    name: 'Fine particulate matter (PM10)',
    formula: 'PM10',
    role: 'criteria-pollutant',
    unit: 'ug/m3',
    epaAqiBreakpoint: 154.0,
    whoAqg: 45.0,
    sources: ['https://www.ecfr.gov/current/title-40/chapter-I/subchapter-C/part-58/appendix-Appendix%20G%20to%20Part%2058', 'https://www.who.int/publications/i/item/9789240034228'],
    caveats: ['Requires optical particle counter.', 'Does not distinguish particle composition.'],
  },
  {
    name: 'Carbon monoxide (CO)',
    formula: 'CO',
    role: 'criteria-pollutant',
    unit: 'ppm',
    epaAqiBreakpoint: 9.4,   // AQI=100 (8-hour)
    whoAqg: 10.0,            // WHO 2021 24-hour
    sources: ['https://www.ecfr.gov/current/title-40/chapter-I/subchapter-C/part-58/appendix-Appendix%20G%20to%20Part%2058', 'https://www.who.int/publications/i/item/9789240034228'],
    caveats: ['Requires electrochemical cell (Alphasense CO-A4).', 'Hydrogen cross-sensitivity possible.'],
  },
  {
    name: 'Ozone (O₃)',
    formula: 'O₃',
    role: 'criteria-pollutant',
    unit: 'ppm',
    epaAqiBreakpoint: 0.070, // AQI=100 (8-hour)
    whoAqg: 0.100,           // WHO 2021 8-hour peak season
    sources: ['https://www.ecfr.gov/current/title-40/chapter-I/subchapter-C/part-58/appendix-Appendix%20G%20to%20Part%2058', 'https://www.who.int/publications/i/item/9789240034228'],
    caveats: ['Requires electrochemical cell (Alphasense O3-A21F).', 'Exact-part datasheet not verified; exact-part performance unknown.'],
  },
  {
    name: 'Nitrogen dioxide (NO₂)',
    formula: 'NO₂',
    role: 'criteria-pollutant',
    unit: 'ppb',
    epaAqiBreakpoint: 53.0,  // AQI=100 (1-hour)
    whoAqg: 25.0,            // WHO 2021 24-hour
    sources: ['https://www.ecfr.gov/current/title-40/chapter-I/subchapter-C/part-58/appendix-Appendix%20G%20to%20Part%2058', 'https://www.who.int/publications/i/item/9789240034228'],
    caveats: ['Requires electrochemical cell (Alphasense NO2-A43F).', 'Cross-sensitive to ozone and other oxidizing gases.'],
  },
  {
    name: 'Sulfur dioxide (SO₂)',
    formula: 'SO₂',
    role: 'criteria-pollutant',
    unit: 'ppb',
    epaAqiBreakpoint: 75.0,  // AQI=100 (1-hour)
    whoAqg: 40.0,            // WHO 2021 24-hour
    sources: ['https://www.ecfr.gov/current/title-40/chapter-I/subchapter-C/part-58/appendix-Appendix%20G%20to%20Part%2058', 'https://www.who.int/publications/i/item/9789240034228'],
    caveats: ['Requires electrochemical cell (Alphasense SO2-A4).', 'Cross-sensitive to ozone and other oxidizing gases.'],
  },
  
  // === VOCs and odorants ===
  {
    name: 'Total VOCs (VOC index)',
    formula: 'VOC',
    role: 'voc',
    unit: 'index',
    epaAqiBreakpoint: null, // No EPA AQI for VOC index
    whoAqg: null,
    sources: ['Sensirion SGP40 datasheet'],
    caveats: ['Vendor index (1-500), not a concentration. Cannot be mapped to any AQI.', 'Change detection only, not quantitative.'],
  },
  {
    name: 'Carbon dioxide (CO₂)',
    formula: 'CO₂',
    role: 'ventilation-context',
    unit: 'ppm',
    epaAqiBreakpoint: null,
    whoAqg: null,
    sources: ['Sensirion SCD41 datasheet', 'Senseair S8 datasheet'],
    caveats: ['Ventilation context only, not an AQI criteria pollutant.', 'Factory calibrated; verify with reference instrument for quantitative use.'],
  },
  
  // === Common odorants and indoor pollutants ===
  {
    name: 'Ozone (O₃)',
    formula: 'O₃',
    role: 'criteria-pollutant',
    unit: 'ppm',
    epaAqiBreakpoint: 0.070,
    whoAqg: 0.100,
    sources: ['https://www.ecfr.gov/current/title-40/chapter-I/subchapter-C/part-58/appendix-Appendix%20G%20to%20Part%2058', 'https://www.who.int/publications/i/item/9789240034228'],
    caveats: ['Requires electrochemical cell (Alphasense O3-A21F). Exact-part datasheet not verified.'],
  },
  
  // Common odorants with odor thresholds
  {
    name: 'Ethanol',
    formula: 'C₂H₅OH',
    role: 'odorant',
    unit: 'ppm',
    odorThresholdPpb: 440,
    odorDescription: 'Alcoholic, medicinal',
    sources: ['Compiled from odor threshold literature'],
    caveats: ['Requires MOX or PID sensor for detection.', 'Not all MOX sensors respond to ethanol equally.'],
  },
  {
    name: 'Limonene',
    formula: 'C₁₀H₁₆',
    role: 'odorant',
    unit: 'ppm',
    odorThresholdPpb: 6.0,
    odorDescription: 'Citrus, orange peel',
    sources: ['Odor threshold literature'],
    caveats: ['Requires PID or sensitive MOX sensor.', 'Cross-reactive with other terpenes.'],
  },
  {
    name: 'Pinene',
    formula: 'C₁₀H₁₆',
    role: 'odorant',
    unit: 'ppm',
    odorThresholdPpb: 8.0,
    odorDescription: 'Pine, woody',
    sources: ['Odor threshold literature'],
    caveats: ['Requires PID or sensitive MOX sensor.', 'Common in cleaning products and air fresheners.'],
  },
  {
    name: 'Ammonia (NH₃)',
    formula: 'NH₃',
    role: 'criteria-pollutant',
    unit: 'ppm',
    odorThresholdPpb: 25,
    odorDescription: 'Pungent, urine-like',
    sources: ['Odor threshold literature'],
    caveats: ['Requires electrochemical or MOX sensor sensitive to ammonia.', 'Cross-sensitive with other nitrogen compounds.'],
  },
  {
    name: 'Hydrogen sulfide (H₂S)',
    formula: 'H₂S',
    role: 'criteria-pollutant',
    unit: 'ppm',
    odorThresholdPpb: 0.5,
    odorDescription: 'Rotten eggs',
    sources: ['Odor threshold literature'],
    caveats: ['Requires electrochemical H₂S sensor or highly sensitive MOX.', 'Cross-sensitive with other sulfur compounds.'],
  },
  {
    name: 'Carbon monoxide (CO)',
    formula: 'CO',
    role: 'criteria-pollutant',
    unit: 'ppm',
    epaAqiBreakpoint: 9.4,
    sources: ['https://www.ecfr.gov/current/title-40/chapter-I/subchapter-C/part-58/appendix-Appendix%20G%20to%20Part%2058'],
    caveats: ['Requires electrochemical cell (Alphasense CO-A4).', 'Hydrogen cross-sensitivity possible.'],
  },
  {
    name: 'Methane (CH₄)',
    formula: 'CH₄',
    role: 'criteria-pollutant',
    unit: 'ppm',
    epaAqiBreakpoint: null,
    sources: ['Natural gas monitoring literature'],
    caveats: ['Requires specific combustible gas sensor.', 'Not a criteria pollutant but relevant for indoor air safety.'],
  },
];

export function sensorsForPollutant(pollutantId: string): SensorSpec[] {
  // Map pollutant IDs to sensor parts that can detect them
  const mapping: Record<string, string[]> = {
    'pm25': ['SPS30', 'PMS5003', 'HPMA115S0'],
    'pm10': ['SPS30', 'PMS5003', 'HPMA115S0'],
    'co': ['CO-A4'],
    'o3': ['O3-A21F'],
    'no2': ['NO2-A43F'],
    'so2': ['SO2-A4'],
    'co2': ['SCD41', 'S8', 'MH-Z19C'],
    'voc': ['SGP40'],
  };
  const parts = sensorsFor(pollutant as any);
  if (parts.length > 0) return parts;
  
  // Fall back to manual mapping for VOCs and odorants
  const partNames = mapping[pollutantId] || [];
  return SENSORS.filter(s => partNames.includes(s.part));
}

export function sensorCanDetect(part: string, pollutantId: string): boolean {
  const sensor = SENSORS.find(s => s.part === part);
  if (!sensor) return false;
  return sensor.aqiPollutants.includes(pollutant as any);
}