# Sensor selection — use case → exact sensors

**Simple answer:** match the sensor chemistry to what actually changes in your sample, keep the principles diverse, test on your real items, and add only what Separability shows you still need.

There is no universal "best sensor." What changes per substance does change per use case. The table below gives exact starting picks, seeded from the project's presets and sensor constants (MQ-series constants converted from MQUnifiedSensorsLib; see `opensmell/opensmell/constants/sensors.json`). Anything not tabulated here is unknown — test it.

## If you're smelling food / produce / storage
*Spoilage chemistry is amines, sulfur, CO2, fermentation alcohol.*

| Slot | Sensor | Reads | Role |
|---|---|---|---|
| 1 | MQ-136 | H2S, NH3, CO | protein breakdown |
| 2 | MQ-135 | NH3, CO2, acetone, toluene | respiration / spoilage corroboration |
| 3 | MQ-2 | alcohol, CO, propane | fermentation / metabolism corroboration |
| 4 | MQ-8 | H2, CH4, alcohol | fermentation (most specific channel) |

**Note:** ethylene (the usual ripeness marker) is not tabulated for any of these models, so this array does not measure ripening itself — only catabolism/fermentation.

## If you're smelling breath
| Slot | Sensor | Reads |
|---|---|---|
| 1 | MQ-3 | alcohol, benzene, hexane, CO |
| 2 | MQ-8 | alcohol, H2, CH4 |
| 3 | MQ-2 | alcohol, CO, LPG, propane |
| 4 | MQ-135 | acetone, NH3, CO2, alcohol |

## Gas leak / fire / smoke
| Slot | Sensor | Reads |
|---|---|---|
| 1 | MQ-2 | LPG, propane, CO, alcohol |
| 2 | MQ-4 | CH4, LPG, smoke |
| 3 | MQ-7 | CO, H2, CH4 |
| 4 | MQ-5 | CO, LPG, CH4, H2 |

## VOC air quality / solvents / general purpose
| Slot | Sensor | Reads |
|---|---|---|
| 1 | MQ-135 | CO2, NH3, toluene, acetone, CO, alcohol |
| 2 | MQ-3 | alcohol, benzene, hexane, CO |
| 3 | MQ-7 | CO, H2, alcohol |
| 4 | MQ-2 | LPG, propane, alcohol |

## "I don't know yet" — household / hobbyist starter set
**4 sensors:** MQ-2, MQ-3, MQ-135, MQ-8. Cheap, different MOX chemistries, covers alcohol/CO/LPG/CO2/NH3/H2. Record your actual items a few times each, open Separability, and see which pairs separate. Add a fifth channel only for a pair that still confuses.

## When MOX alone is not enough
MOX is broad and cross-selective — good for patterns, not compound IDs, and humidity/temperature sensitive.

| Need | Add | Why |
|---|---|---|
| Quantify CO2 / CH4 / N2O | NDIR or photoacoustic | Band-specific, concentration-grade |
| CO / H2S / NH3 / NO2 with selectivity | electrochemical cell | Specific to a gas family |
| Aromatics / specific VOC classes | PID, or micro-GC + detector | PID is still a total signal alone |
| Humidity / temperature compensation | T/RH reference | Almost always worth it |

## One-line rule for anything else
1. Name the two things you must tell apart (or the one thing you must measure).
2. Find which chemical actually differs between them and at what concentration.
3. Pick sensors from the table whose tabulated gases match that difference.
4. Make them chemically different from each other (not four MQ-135s).
5. Add a T/RH reference unless your environment is controlled.
6. Test on your real items; if a pair still fails Separability, add one channel aimed at that pair's chemistry. Otherwise stop.

**Bottom line:** use the table for your use case, test on real samples, and let Separability tell you whether you need more — don't buy a bigger array "just in case."
