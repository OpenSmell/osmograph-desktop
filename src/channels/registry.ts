// Channel registry — a channel is a response source, not a sensor.
//
// Declaring a MOX channel as `specific` raises (Invariant 1 + 2).
// Adding an unknown sensor requires filling its metadata — there are no
// defaults that hide specificity.

import {
  Channel,
  ChannelSpecificity,
  PhysicalModel,
  ResponseShape,
  SpecificityClass,
  NuisanceCoupling,
  ChannelLifecycle,
  DriftState,
  makeChannel,
  assertSpecificityClass,
} from '../invariant/spec';

export interface ChannelDeclaration {
  id: string;
  name: string;
  model: string | null;
  interface: Channel['interface'];
  specificity: ChannelSpecificity;
  shape: ResponseShape;
  axis: {
    kind: 'heaterTemperature' | 'wavelength' | 'time';
    unit: '°C' | 'nm' | 's';
    label: string;
    points: number[];
  } | null;
  physicalModel: PhysicalModel;
  nuisance: NuisanceCoupling[];
  lifecycle: ChannelLifecycle;
}

export interface ChannelRegistryEntry extends Channel {
  registeredAt: number;
  source: 'builtin' | 'user-declared' | 'auto-detected';
  hardwareId: string | null;   // EEPROM / I²C ID / serial number, if any
}

// ── Built-in specificity profiles ─────────────────────────────────────────

// MOX is broad by default. Declaring it `specific` is a hard error.
export function broadMOX(opts: {
  id: string; name: string; model: string | null; interface: Channel['interface'];
  axis: { kind: 'heaterTemperature' | 'wavelength' | 'time'; unit: '°C' | 'nm' | 's'; label: string; points: number[] } | null;
  nuisance: NuisanceCoupling[];
  lifecycle: ChannelLifecycle;
}): ChannelDeclaration {
  return {
    id: opts.id, name: opts.name, model: opts.model, interface: opts.interface,
    specificity: { class: 'broad', targetSpecies: null, crossSensitivity: {} as never },
    shape: opts.axis ? 'curve' : 'scalar',
    axis: opts.axis,
    physicalModel: 'resistive',
    nuisance: opts.nuisance,
    lifecycle: opts.lifecycle,
  };
}

// Electrochemical is selective with declared cross-sensitivities.
export function selectiveEC(opts: {
  id: string; name: string; model: string | null; interface: Channel['interface'];
  targetSpecies: string;
  crossSensitivity: Record<string, number>;
  axis: { kind: 'heaterTemperature' | 'wavelength' | 'time'; unit: '°C' | 'nm' | 's'; label: string; points: number[] } | null;
  nuisance: NuisanceCoupling[];
  lifecycle: ChannelLifecycle;
}): ChannelDeclaration {
  return {
    id: opts.id, name: opts.name, model: opts.model, interface: opts.interface,
    specificity: { class: 'selective', targetSpecies: opts.targetSpecies, crossSensitivity: opts.crossSensitivity },
    shape: opts.axis ? 'curve' : 'scalar',
    axis: opts.axis,
    physicalModel: 'amperometric',
    nuisance: opts.nuisance,
    lifecycle: opts.lifecycle,
  };
}

// NDIR / photoacoustic / IR band is specific.
export function specificNDIR(opts: {
  id: string; name: string; model: string | null; interface: Channel['interface'];
  targetSpecies: string;
  crossSensitivity: Record<string, number>;
  axis: { kind: 'heaterTemperature' | 'wavelength' | 'time'; unit: '°C' | 'nm' | 's'; label: string; points: number[] } | null;
  nuisance: NuisanceCoupling[];
  lifecycle: ChannelLifecycle;
}): ChannelDeclaration {
  return {
    id: opts.id, name: opts.name, model: opts.model, interface: opts.interface,
    specificity: { class: 'specific', targetSpecies: opts.targetSpecies, crossSensitivity: opts.crossSensitivity },
    shape: opts.axis ? 'curve' : 'scalar',
    axis: opts.axis,
    physicalModel: 'beerLambert',
    nuisance: opts.nuisance,
    lifecycle: opts.lifecycle,
  };
}

// ── Registry ──────────────────────────────────────────────────────────────

export class ChannelRegistry {
  private channels = new Map<string, ChannelRegistryEntry>();

  /** Register a channel. Throws InvariantViolation if specificity is invalid.
   *  Adding an unknown sensor requires full metadata — no defaults. */
  register(decl: ChannelDeclaration, source: ChannelRegistryEntry['source'], hardwareId: string | null = null): Channel {
    // Runtime guard: Invariant 1 + 2.
    assertSpecificityClass(decl.specificity);

    const entry: ChannelRegistryEntry = {
      ...makeChannel({
        id: decl.id,
        name: decl.name,
        model: decl.model,
        interface: decl.interface,
        specificity: decl.specificity,
        shape: decl.shape,
        axis: decl.axis,
        physicalModel: decl.physicalModel,
        nuisance: decl.nuisance,
        lifecycle: decl.lifecycle,
      }),
      registeredAt: Date.now(),
      source,
      hardwareId,
    };

    if (this.channels.has(decl.id)) {
      throw new Error(`Channel "${decl.id}" is already registered. Channel ids are never reused across swaps.`);
    }
    this.channels.set(decl.id, entry);
    return { ...entry };
  }

  get(id: string): Channel | null {
    const entry = this.channels.get(id);
    return entry ? { ...entry } : null;
  }

  has(id: string): boolean {
    return this.channels.has(id);
  }

  all(): Channel[] {
    return Array.from(this.channels.values()).map(e => ({ ...e }));
  }

  bySpecificity(className: SpecificityClass): Channel[] {
    return this.all().filter(c => c.specificity.class === className);
  }

  /** Channels allowed to emit compound IDs (specific/selective only — Invariant 2). */
  compoundIdChannels(): Channel[] {
    return this.all().filter(c => c.specificity.class !== 'broad');
  }

  /** Broad channels — change/magnitude/closed-set discrimination only (Invariant 2). */
  broadChannels(): Channel[] {
    return this.bySpecificity('broad');
  }

  remove(id: string): boolean {
    return this.channels.delete(id);
  }

  clear(): void {
    this.channels.clear();
  }
}

export const channelRegistry = new ChannelRegistry();
