// Sensor compatibility matrix for Osmograph domain packs and rig configuration.
// Each sensor part is described by what it can physically measure, with
// explicit cross-sensitivities, detection limits, and calibration requirements.
// This is used by the rig configurator to answer: "Can this rig detect X?"

export type SensorInterface = 'i2c' | 'uart' | 'analog' | 'spi';
export type SensorRole = 'aqi-primary' | 'ventilation-context' | 'change-detection' | 'covariate';
export type SensorRole = 'aqi-primary' | 'ventilation-context' | 'change-detection' | 'covariate';

// Re-export SensorType compatibility
import type { SensorType } from './base';

export interface SensorSpec {
  vendor: string;
  part: string;
  interface: SensorInterface;
  osm1Slot: 'qwiic' | 'gas-cell';
  outputs: string[];          // Output quantities this sensor produces
  aqiPollutants: Pollutant[]; // Criteria pollutants this sensor can feed (after calibration)
  role: SensorRole;
  identityVerified: boolean;  // Exact datasheet verified vs manufacturer page only
  sources: string[];          // Manufacturer datasheets/product pages
  caveats: string[];          // Cross-sensitivities, calibration needs, limitations
}

export const SENSORS: readonly SensorSpec[] = [
  {
    vendor: 'Sensirion',
    part: 'SPS30',
    interface: 'i2c',
    osm1Slot: 'qwiic',
    outputs: ['PM1.0', 'PM2.5', 'PM4.0', 'PM10 mass concentration (µg/m³)'],
    aqiPollutants: ['pm25', 'pm10'],
    role: 'aqi-primary',
    identityVerified: true,
    sources: ['https://sensirion.com/media/documents/8600FF88/64A3B8D6/Sensirion_PM_Sensors_Datasheet_SPS30.pdf'],
    caveats: [
      'Optical scattering, not a Federal Reference Method.',
      'Mass range 0–1000 µg/m³; PM1/PM2.5 error ±[5 µg/m³ + 5% of reading] from 0–100.',
      'Best performance 10–40 °C and 20–80 %RH.',
      'Co-locate against a reference monitor before quantitative use.',
    ],
  },
  {
    vendor: 'Plantower',
    part: 'PMS5003',
    interface: 'uart',
    osm1Slot: 'gas-cell',
    outputs: ['PM1.0', 'PM2.5', 'PM10 mass concentration (µg/m³)'],
    aqiPollutants: ['pm25', 'pm10'],
    role: 'aqi-primary',
    identityVerified: true,
    sources: ['https://www.plantower.com/en/products_33/74.html'],
    caveats: [
      'Effective PM2.5 range 0–500 µg/m³; ±10 µg/m³ from 0–100 and ±10% from 100–500.',
      'UART protocol and baud rate not verified from official page.',
      'Cross-sensitivity not verified.',
      'Factory calibration is generic; co-locate before quantitative reporting.',
    ],
  },
  {
    vendor: 'Honeywell',
    part: 'HPMA115S0',
    interface: 'uart',
    osm1Slot: 'gas-cell',
    outputs: ['PM2.5', 'PM10 mass concentration (µg/m³)'],
    aqiPollutants: ['pm25', 'pm10'],
    role: 'aqi-primary',
    identityVerified: true,
    sources: ['https://prod-edam.honeywell.com/content/dam/honeywell-edam/sps/siot/fr-ca/products/sensors/particulate-matter-sensors-hpm-series/documents/sps-siot-particulate-hpm-series-datasheet-32322550-ciid-165855.pdf'],
    caveats: [
      'Range 0–1000 µg/m³; at 25±5 °C PM2.5 error ±15 µg/m³ (0–100), ±15% (100–1000).',
      'Requires co-location calibration for quantitative reporting.',
    ],
  },
  {
    vendor: 'Sensirion',
    part: 'SCD41',
    interface: 'i2c',
    osm1Slot: 'qwiic',
    outputs: ['CO2 (ppm)', 'temperature', 'relative humidity'],
    aqiPollutants: [],
    role: 'ventilation-context',
    identityVerified: true,
    sources: ['https://sensirion.com/media/documents/48C4B7FB/64C134E7/Sensirion_SCD4x_Datasheet.pdf'],
    caveats: [
      'CO2 is not a US EPA AQI criteria pollutant; ventilation context only.',
      'Specified CO2 error ±(50 ppm + 2.5% of reading) from 400–1000 ppm.',
      'Automatic self-calibration needs weekly exposure to 400 ppm air.',
    ],
  },
  {
    vendor: 'Senseair',
    part: 'S8',
    interface: 'uart',
    osm1Slot: 'gas-cell',
    outputs: ['CO2 (ppm)'],
    aqiPollutants: [],
    role: 'ventilation-context',
    identityVerified: true,
    sources: ['https://senseair.com/product/s8'],
    caveats: [
      'NDIR CO2 is ventilation context only; does not produce an AQI.',
      'Range 400–10000 ppm; stated error ±40 ppm ±3% of reading.',
    ],
  },
  {
    vendor: 'Winsen',
    part: 'MH-Z19C',
    interface: 'uart',
    osm1Slot: 'gas-cell',
    outputs: ['CO2 (ppm)'],
    aqiPollutants: [],
    role: 'ventilation-context',
    identityVerified: true,
    sources: ['https://www.winsen-sensor.com/product/mh-z19c.html'],
    caveats: [
      'NDIR CO2 is ventilation context only; no AQI mapping exists.',
      'Optional ranges 400–2000 / 5000 / 10000 ppm; stated error ±(50 ppm + 5% of reading).',
    ],
  },
  {
    vendor: 'Alphasense',
    part: 'NO2-A43F',
    interface: 'analog',
    osm1Slot: 'gas-cell',
    outputs: ['NO2 concentration after zero/span calibration'],
    aqiPollutants: ['no2'],
    role: 'aqi-primary',
    identityVerified: true,
    sources: ['https://www.alphasense.com/-/media/project/oneweb/oneweb/alphasense/products/datasheets/alphasense_no2-a43f_datasheet_mar24.pdf?la=en&revision=cc422440-3403-4c4d-9373-e447b7e8e745'],
    caveats: [
      'Four-electrode electrochemical cell; needs analog front end and zero/span calibration.',
      'O3 filter capacity below 500 ppm·hours; H2S below −80%, Cl2 below −100%, SO2 and CO below −3% at stated test concentrations.',
    ],
  },
  {
    vendor: 'Alphasense',
    part: 'O3-A21F',
    interface: 'analog',
    osm1Slot: 'gas-cell',
    outputs: ['O3 concentration after zero/span calibration'],
    aqiPollutants: ['o3'],
    role: 'aqi-primary',
    identityVerified: false,
    sources: ['https://www.alphasense.com/products/view-by-target-gas/ozone-sensors-o3'],
    caveats: [
      'Exact-part datasheet not verified; official selector lists O3-AH, OX-A431, OX-B431 only.',
      'Do not substitute cross-sensitivity or range figures from other ozone parts.',
    ],
  },
  {
    vendor: 'Alphasense',
    part: 'SO2-A4',
    interface: 'analog',
    osm1Slot: 'gas-cell',
    outputs: ['SO2 concentration after zero/span calibration'],
    aqiPollutants: ['so2'],
    role: 'aqi-primary',
    identityVerified: true,
    sources: ['https://ametekcdn.azureedge.net/mediafiles/project/oneweb/oneweb/alphasense/products/datasheets/alphasense_so2-a4_datasheet_mar24_en_1.pdf'],
    caveats: [
      'Working-electrode current output with 10–47 Ω load resistor; needs analog front end and zero/span calibration.',
      'Linear error 0 to −5 ppb at 20 ppm SO₂ and noise 15 ppb (2σ) with recommended front end.',
    ],
  },
  {
    vendor: 'Alphasense',
    part: 'CO-A4',
    interface: 'analog',
    osm1Slot: 'gas-cell',
    outputs: ['CO concentration after zero/span calibration'],
    aqiPollutants: ['co'],
    role: 'aqi-primary',
    identityVerified: false,
    sources: ['https://www.alphasense.com/products/view-by-target-gas/carbon-monoxide-sensors-co'],
    caveats: [
      'Exact-part performance datasheet not verified; official selector lists CO-A4F, not substituted.',
      'Hydrogen interference plausible for this cell family but not verified for exact part.',
    ],
  },
  {
    vendor: 'Sensirion',
    part: 'SGP40',
    interface: 'i2c',
    osm1Slot: 'qwiic',
    outputs: ['VOC Index points', 'raw VOC ticks'],
    aqiPollutants: [],
    role: 'change-detection',
    identityVerified: true,
    sources: ['https://sensirion.com/media/documents/296373BB/6203C5DF/Sensirion_Gas_Sensors_Datasheet_SGP40.pdf'],
    caveats: [
      'VOC Index 1–500 is a vendor scale, not a concentration; cannot be mapped to any AQI.',
      'Humidity compensation requires actual RH/T input; do not expose to condensing conditions.',
    ],
  },
  {
    vendor: 'Bosch',
    part: 'BME680',
    interface: 'i2c',
    osm1Slot: 'qwiic',
    outputs: ['raw gas resistance', 'temperature', 'relative humidity', 'pressure'],
    aqiPollutants: [],
    role: 'change-detection',
    identityVerified: true,
    sources: ['https://www.bosch-sensortec.com/media/boschsensortec/downloads/datasheets/bst-bme680-ds001.pdf'],
    caveats: [
      'Raw gas resistance is not a concentration. BSEC IAQ outputs are derived, not directly measured.',
      'Gas sensor specified for 10–95 %r.H.; non-condensing environment required.',
    ],
  },
  {
    vendor: 'Winsen',
    part: 'MQ135',
    interface: 'analog',
    osm1Slot: 'gas-cell',
    outputs: ['broad reducing-gas resistance ratio'],
    aqiPollutants: [],
    role: 'change-detection',
    identityVerified: true,
    sources: ['https://www.winsen-sensor.com/product/mq135.html'],
    caveats: [
      'Catalogue range 10–1000 ppm for ammonia, toluene, H2 and smoke; no accuracy figure stated.',
      'Cross-sensitive to ammonia, sulfides, benzene-series vapours, H2 and smoke; never use as an AQI input.',
    ],
  },
  {
    vendor: 'Sensirion',
    part: 'SHT41',
    interface: 'i2c',
    osm1Slot: 'qwiic',
    outputs: ['temperature', 'relative humidity'],
    aqiPollutants: [],
    role: 'covariate',
    identityVerified: true,
    sources: ['https://sensirion.com/media/documents/33FD6951/6A7C10A0/HT_DS_Datasheet_SHT4x_V7.3.pdf'],
    caveats: ['No AQI mapping; used for compensation and context only.'],
  },
];

export function sensorsFor(pollutant: string): SensorSpec[] {
  return SENSORS.filter((sensor) => sensor.aqiPollutants.includes(pollutant as any));
}

export function assessSensor(part: string): SensorSpec | null {
  return SENSORS.find((entry) => entry.part.toLowerCase() === part.toLowerCase()) ?? null;
}

export function assessSensorReadiness(part: string): 'candidate' | 'calibrated' | null {
  const sensor = assessSensor(part);
  if (!sensor) return null;
  // A part is 'calibrated' only when it has a verified identity AND factory calibration data
  return sensor.identityVerified ? 'candidate' : 'not-verified';
}
