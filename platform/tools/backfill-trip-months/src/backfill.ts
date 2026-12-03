import { tripMonthKeys } from '@trackify/data';

export interface StoredTrip {
  pk: string;
  sk: string;
  tenantId?: unknown;
  deviceId?: unknown;
  tripId?: unknown;
  startTime?: unknown;
  tenantMonthPk?: unknown;
}

/** The index keys a stored trip is missing, or undefined when it needs nothing (or is broken). */
export function missingKeys(trip: StoredTrip) {
  if (trip.tenantMonthPk !== undefined) return undefined;
  if (
    typeof trip.tenantId !== 'string' ||
    typeof trip.deviceId !== 'string' ||
    typeof trip.tripId !== 'string' ||
    typeof trip.startTime !== 'number'
  )
    return undefined;
  return tripMonthKeys(trip.tenantId, trip.deviceId, {
    startTime: trip.startTime,
    tripId: trip.tripId,
  });
}
