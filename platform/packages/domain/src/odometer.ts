/**
 * Odometer readings at the start and end of a duty trip (module `odometer`, cab operators). The
 * driver taps Start trip and End trip with a reading and a camera photo; the server compares the
 * odometer km with the km tracked by GPS. Plain TypeScript, no zod. See
 * docs/industry-modules-plan.md, section 8.
 */
import type { VehicleType } from './vehicle';

/** Vehicle types that ask for readings unless the vehicle says otherwise. */
export const odometerDefaultTypes: readonly VehicleType[] = ['car', 'taxi'];

export function odometerRequired(device: {
  vehicleType?: VehicleType;
  odometerRequired?: boolean;
}): boolean {
  if (typeof device.odometerRequired === 'boolean') return device.odometerRequired;
  return device.vehicleType !== undefined && odometerDefaultTypes.includes(device.vehicleType);
}

/** Flag when odometer and tracked km differ by more than both of these. */
export const MISMATCH_PCT = 0.15;
export const MISMATCH_MIN_KM = 2;

export function kmGap(odometerKm: number, trackedKm: number) {
  const gapKm = odometerKm - trackedKm;
  const gapPct = trackedKm > 0 ? gapKm / trackedKm : odometerKm > 0 ? 1 : 0;
  return {
    gapKm: Math.round(gapKm * 10) / 10,
    gapPct: Math.round(gapPct * 1000) / 1000,
    mismatch: Math.abs(gapKm) > MISMATCH_MIN_KM && Math.abs(gapPct) > MISMATCH_PCT,
  };
}

export const odometerReadingKinds = ['start', 'end'] as const;
export type OdometerReadingKind = (typeof odometerReadingKinds)[number];

/** A reading must be a whole or tenth km within what real odometers show. */
export function isOdometerReading(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 9_999_999 &&
    Math.round(value * 10) === value * 10
  );
}

const EARTH_M = 6_371_000;
const rad = (degrees: number) => (degrees * Math.PI) / 180;

function haversine(a: { latitude: number; longitude: number }, b: typeof a) {
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Km driven between two moments, from stored positions: valid fixes not rejected by processing,
 * in time order. A phone's own filtered path distance is used when it sent one.
 */
export function trackedKm(
  positions: ReadonlyArray<{
    fixTime: number;
    latitude: number;
    longitude: number;
    valid?: boolean;
    attributes?: { rejectedReason?: unknown; pathDistanceM?: unknown };
  }>,
  from: number,
  to: number,
): number {
  const accepted = positions
    .filter(
      (point) =>
        point.fixTime >= from &&
        point.fixTime <= to &&
        point.valid !== false &&
        point.attributes?.rejectedReason === undefined &&
        !(point.latitude === 0 && point.longitude === 0),
    )
    .sort((a, b) => a.fixTime - b.fixTime);
  let metres = 0;
  for (let index = 1; index < accepted.length; index++) {
    const point = accepted[index]!;
    const path = point.attributes?.pathDistanceM;
    metres +=
      typeof path === 'number' && Number.isFinite(path) && path >= 0
        ? path
        : haversine(accepted[index - 1]!, point);
  }
  return Math.round(metres / 100) / 10;
}

export const billedKmSources = ['tracked', 'odometer'] as const;
export type BilledKmSource = (typeof billedKmSources)[number];
