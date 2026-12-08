import { MILES_TO_METERS, type DistanceUnit } from '@/lib/cardio';

// ============================================================
// Machine settings of a cardio exercise (issue #558, slice 3)
// ============================================================
// What the console of a cardio machine is set to: the belt speed and the
// incline of a treadmill, the resistance level of a bike, a rower or an
// elliptical. All three are optional, and they exist twice: as a plan on a
// programmed exercise (ProgramExercise.targetSpeedKmh, targetInclinePct,
// targetResistanceLevel) and as what was done on a logged cardio set
// (Set.speedKmh, inclinePct, resistanceLevel). These pure helpers keep the
// bounds, the unit conversion, the parsing of the typed fields and the text
// in one place for both.
//
// Storage is one canonical unit per value, whatever the reader's settings:
// - speed in kilometers per hour. It is typed and shown in km/h or in mph
//   following the user's distance unit (cardioDistanceUnit in lib/cardio),
//   the rule the distance of a cardio set already follows.
// - incline in percent of grade, negative for a decline.
// - resistance as the whole level number the console shows. It has no unit:
//   level 6 on one bike is not level 6 on another.
//
// The speed here is a machine setting, typed by the user. It is not the
// average speed derived from a duration and a distance (speedKmh, formatSpeed
// in lib/cardio), which the history keeps showing next to it.

// Bounds, shared by the Zod schemas, the backup import and the fields.
// Speed: above 0, up to 100 km/h (a sprint on an indoor bike stays well below).
export const MACHINE_SPEED_KMH_MAX = 100;
// Incline: treadmills go from a few percent of decline to 40% on an incline
// trainer.
export const MACHINE_INCLINE_PCT_MIN = -15;
export const MACHINE_INCLINE_PCT_MAX = 40;
// Resistance: consoles count from 1 to 8, 10, 20, 25, 32 or 100.
export const MACHINE_RESISTANCE_MIN = 1;
export const MACHINE_RESISTANCE_MAX = 100;

const KM_PER_MILE = MILES_TO_METERS / 1000;

// The three settings under neutral names: a logged set carries them as is, a
// programmed row under its target* names (machineTargetSettings in
// lib/cardio-target).
export interface MachineSettings {
  speedKmh?: number | null;
  inclinePct?: number | null;
  resistanceLevel?: number | null;
}

// The precision an incline is stored and shown with: one decimal, the step of
// a treadmill console. Every writer rounds through this (the Zod schema in
// lib/schemas/cardio-machine), so a stored incline always reads back as the
// text its field shows. + 0 turns a negative zero into zero, so a flat belt
// never reads "-0".
export function roundInclinePct(inclinePct: number): number {
  return +inclinePct.toFixed(1) + 0;
}

// --- Bounds ------------------------------------------------------------------

export function isMachineSpeedKmh(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value > 0 && value <= MACHINE_SPEED_KMH_MAX;
}

export function isMachineInclinePct(value: number | null | undefined): value is number {
  return (
    value != null &&
    Number.isFinite(value) &&
    value >= MACHINE_INCLINE_PCT_MIN &&
    value <= MACHINE_INCLINE_PCT_MAX
  );
}

export function isMachineResistanceLevel(value: number | null | undefined): value is number {
  return (
    value != null &&
    Number.isInteger(value) &&
    value >= MACHINE_RESISTANCE_MIN &&
    value <= MACHINE_RESISTANCE_MAX
  );
}

// True when at least one setting holds a usable value.
export function hasMachineSettings(settings: MachineSettings): boolean {
  return (
    isMachineSpeedKmh(settings.speedKmh) ||
    isMachineInclinePct(settings.inclinePct) ||
    isMachineResistanceLevel(settings.resistanceLevel)
  );
}

// --- Speed unit ----------------------------------------------------------------

// Stored km/h as a number of the user's speed unit, rounded to 2 decimals for
// display or for a field: 5 -> 5 (km), 9.66 -> 6 (mi). Two decimals keep the
// round trip exact: a speed typed with up to 2 decimals in mph is stored to
// the hundredth of a km/h, which is below half a hundredth of a mph.
export function speedInUnit(speedKmh: number, unit: DistanceUnit = 'km'): number {
  return +(unit === 'mi' ? speedKmh / KM_PER_MILE : speedKmh).toFixed(2);
}

// A speed typed in the user's unit to stored km/h, rounded to 2 decimals.
//
// `shownKmh` lists the stored speeds the field may have been filled from (the
// row's target, the previous set). A value that still reads as one of them is
// returned as stored instead of being converted again, the rule distanceToM
// (lib/cardio) applies to a distance: a 5 km/h target shows "3.11" to a miles
// user, and logging it untouched stores 5, not the 5.01 that 3.11 mph
// converts to.
export function speedToKmh(
  value: number,
  unit: DistanceUnit = 'km',
  shownKmh: readonly (number | null | undefined)[] = [],
): number {
  for (const stored of shownKmh) {
    if (stored != null && stored > 0 && speedInUnit(stored, unit) === value) return stored;
  }
  return +(unit === 'mi' ? value * KM_PER_MILE : value).toFixed(2);
}

// The largest speed a field accepts, as a whole number of the unit
// (100 km/h, 62 mph).
export function maxMachineSpeed(unit: DistanceUnit): number {
  return Math.floor(speedInUnit(MACHINE_SPEED_KMH_MAX, unit));
}

// --- Text ----------------------------------------------------------------------

export interface MachineSettingsFormatOptions {
  /** BCP 47 locale of the reader. Default "en". */
  locale?: string;
  /** The user's distance unit: km reads km/h, mi reads mph. Default km. */
  distanceUnit?: DistanceUnit;
  /**
   * Writes an incline in the reader's language ("2%" to "2% incline"): the
   * catalog entry common.units.incline. Default: the English text.
   */
  incline?: (value: string) => string;
  /**
   * Writes a resistance level in the reader's language ("6" to "level 6"):
   * the catalog entry common.units.level. Default: the English text.
   */
  level?: (value: string) => string;
}

const INTL_SPEED_UNIT: Record<DistanceUnit, string> = {
  km: 'kilometer-per-hour',
  mi: 'mile-per-hour',
};

// One formatter per locale and unit: a list formats one line per row.
const formats = new Map<string, Intl.NumberFormat>();

function unitFormat(locale: string, unit: string, digits: number): Intl.NumberFormat {
  const key = `${locale}|${unit}`;
  let format = formats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, {
      style: 'unit',
      unit,
      unitDisplay: 'short',
      maximumFractionDigits: digits,
    });
    formats.set(key, format);
  }
  return format;
}

// "5 km/h" or "3.11 mph", with the unit name and the decimal mark of the
// reader's language.
export function formatMachineSpeed(
  speedKmh: number,
  options: MachineSettingsFormatOptions = {},
): string {
  const { locale = 'en', distanceUnit = 'km' } = options;
  return unitFormat(locale, INTL_SPEED_UNIT[distanceUnit], 2).format(
    speedInUnit(speedKmh, distanceUnit),
  );
}

// The short name of the speed unit in the reader's language ("km/h", "mph"),
// for a field label.
export function speedUnitLabel(unit: DistanceUnit, locale = 'en'): string {
  const part = unitFormat(locale, INTL_SPEED_UNIT[unit], 2)
    .formatToParts(1)
    .find((p) => p.type === 'unit');
  return part ? part.value : unit === 'mi' ? 'mph' : 'km/h';
}

// "2% incline", "-1.5% incline".
export function formatMachineIncline(
  inclinePct: number,
  options: MachineSettingsFormatOptions = {},
): string {
  const { locale = 'en', incline = (value: string) => `${value} incline` } = options;
  return incline(unitFormat(locale, 'percent', 1).format(roundInclinePct(inclinePct)));
}

// "level 6".
export function formatMachineResistance(
  resistanceLevel: number,
  options: MachineSettingsFormatOptions = {},
): string {
  const { level = (value: string) => `level ${value}` } = options;
  return level(String(resistanceLevel));
}

// The settings in reading order, one text per setting that is set and in
// bounds: ["5 km/h", "2% incline", "level 6"]. An out-of-bounds value (which
// no writer stores) is left out rather than shown.
export function machineSettingsParts(
  settings: MachineSettings,
  options: MachineSettingsFormatOptions = {},
): string[] {
  const parts: string[] = [];
  if (isMachineSpeedKmh(settings.speedKmh)) {
    parts.push(formatMachineSpeed(settings.speedKmh, options));
  }
  if (isMachineInclinePct(settings.inclinePct)) {
    parts.push(formatMachineIncline(settings.inclinePct, options));
  }
  if (isMachineResistanceLevel(settings.resistanceLevel)) {
    parts.push(formatMachineResistance(settings.resistanceLevel, options));
  }
  return parts;
}

// The settings on one line, "5 km/h · 2% incline" or "level 6". Null when
// none is set.
export function formatMachineSettings(
  settings: MachineSettings,
  options: MachineSettingsFormatOptions = {},
): string | null {
  const parts = machineSettingsParts(settings, options);
  return parts.length > 0 ? parts.join(' · ') : null;
}

// --- Fields (raw strings typed, canonical values stored) -------------------------

// A speed typed in an optional field, in the user's unit, to stored km/h.
// Null means the field was left empty, which is allowed; `undefined` means
// the text is not a number above 0 with up to 2 decimals, or is over the
// bound. "5." and ".5" read as 5 and 0.5. `shownKmh`: see speedToKmh.
export function speedInputToKmh(
  input: string,
  unit: DistanceUnit = 'km',
  shownKmh: readonly (number | null | undefined)[] = [],
): number | null | undefined {
  const trimmed = input.trim().replace(',', '.');
  if (trimmed === '') return null;
  if (!/^(\d{1,3}(\.\d{0,2})?|\.\d{1,2})$/.test(trimmed)) return undefined;
  const kmh = speedToKmh(parseFloat(trimmed), unit, shownKmh);
  return isMachineSpeedKmh(kmh) ? kmh : undefined;
}

// An incline typed in an optional field, in percent with up to one decimal
// and an optional minus sign for a decline. Null for an empty field,
// `undefined` for anything else that is not in bounds.
export function inclineInputToPct(input: string): number | null | undefined {
  const trimmed = input.trim().replace(',', '.');
  if (trimmed === '') return null;
  if (!/^-?\d{1,2}(\.\d)?$/.test(trimmed)) return undefined;
  const pct = roundInclinePct(parseFloat(trimmed));
  return isMachineInclinePct(pct) ? pct : undefined;
}

// A resistance level typed in an optional field: a whole number in bounds.
// Null for an empty field, `undefined` for anything else.
export function resistanceInputToLevel(input: string): number | null | undefined {
  const trimmed = input.trim();
  if (trimmed === '') return null;
  if (!/^\d{1,3}$/.test(trimmed)) return undefined;
  const level = parseInt(trimmed, 10);
  return isMachineResistanceLevel(level) ? level : undefined;
}

// The three fields parsed together. `undefined` when one of them is invalid,
// else the settings to store, each null when its field is empty.
export function machineInputsToSettings(
  inputs: MachineSettingsInputs,
  unit: DistanceUnit = 'km',
  shownKmh: readonly (number | null | undefined)[] = [],
):
  | { speedKmh: number | null; inclinePct: number | null; resistanceLevel: number | null }
  | undefined {
  const speedKmh = speedInputToKmh(inputs.speedInput, unit, shownKmh);
  const inclinePct = inclineInputToPct(inputs.inclineInput);
  const resistanceLevel = resistanceInputToLevel(inputs.resistanceInput);
  if (speedKmh === undefined || inclinePct === undefined || resistanceLevel === undefined) {
    return undefined;
  }
  return { speedKmh, inclinePct, resistanceLevel };
}

export interface MachineSettingsInputs {
  speedInput: string;
  inclineInput: string;
  resistanceInput: string;
}

export const EMPTY_MACHINE_INPUTS: MachineSettingsInputs = {
  speedInput: '',
  inclineInput: '',
  resistanceInput: '',
};

// Stored settings as the text of their three fields, the speed in the user's
// unit. Empty strings for what is not set.
export function machineSettingsToInputs(
  settings: MachineSettings,
  unit: DistanceUnit = 'km',
): MachineSettingsInputs {
  return {
    speedInput: isMachineSpeedKmh(settings.speedKmh)
      ? String(speedInUnit(settings.speedKmh, unit))
      : '',
    inclineInput: isMachineInclinePct(settings.inclinePct)
      ? String(roundInclinePct(settings.inclinePct))
      : '',
    resistanceInput: isMachineResistanceLevel(settings.resistanceLevel)
      ? String(settings.resistanceLevel)
      : '',
  };
}
