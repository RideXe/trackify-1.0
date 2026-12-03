import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import type {
  DutyTrip,
  DutyTripReviewReason,
  FleetAlert,
  FleetDevice,
  OpenDutyTrip,
} from '@trackify/data';
import {
  isOdometerReading,
  kmGap,
  odometerRequired,
  trackedKm,
  type SystemAlertKind,
} from '@trackify/domain';
import { InputError, isRecord, jsonObject, response } from './http';

/**
 * The driver app's odometer routes (module `odometer`): Start trip and End trip with a reading
 * and a camera photo, and attaching a photo that uploaded later. Every call is idempotent by the
 * trip's client id, so the phone can retry from its offline queue safely.
 */

export interface PhoneOdometerDeps {
  odometer: {
    getTrip(
      tenantId: string,
      key: { startTime: number; deviceId: string; clientId: string },
    ): Promise<DutyTrip | undefined>;
    start(trip: DutyTrip, leftOpen: OpenDutyTrip | undefined): Promise<boolean>;
    end(tenantId: string, trip: DutyTrip): Promise<boolean>;
    update(
      tenantId: string,
      key: { startTime: number; deviceId: string; clientId: string },
      changes: Partial<DutyTrip>,
    ): Promise<DutyTrip | undefined>;
  };
  positionsWindow(
    tenantId: string,
    deviceId: string,
    from: number,
    to: number,
  ): Promise<Array<Record<string, unknown>>>;
  createSystemAlert(
    alert: Omit<FleetAlert, 'alertId' | 'status' | 'type' | 'entryId'> & { kind: SystemAlertKind },
    dedupeKey: string,
  ): Promise<FleetAlert | undefined>;
}

/** A phone clock this far ahead is wrong; its times are replaced with the server's. */
const CLOCK_AHEAD_MS = 10 * 60_000;
/** Readings queued offline for longer than this are refused. */
const MAX_QUEUED_MS = 7 * 86_400_000;

function clientId(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(value))
    throw new InputError('clientId must be 8-64 letters, digits, - or _');
  return value;
}

function coordinate(value: unknown, limit: number) {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit
    ? value
    : undefined;
}

/** The phone's time, unless its clock is clearly ahead; then the server's. */
function takenAt(value: unknown, now: number) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new InputError('takenAt is required');
  if (value < now - MAX_QUEUED_MS) throw new InputError('this reading is too old to record');
  return value > now + CLOCK_AHEAD_MS
    ? { at: now, adjusted: true }
    : { at: value, adjusted: false };
}

function photoKey(value: unknown, prefix: string) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !value.startsWith(prefix) || value.includes('..'))
    throw new InputError('photoKey is not one of this phone’s photos');
  return value;
}

function withReasons(
  reasons: readonly DutyTripReviewReason[],
  add: Array<DutyTripReviewReason | false>,
  remove: DutyTripReviewReason[] = [],
) {
  const next = new Set(reasons.filter((reason) => !remove.includes(reason)));
  for (const reason of add) if (reason) next.add(reason);
  return [...next];
}

export async function handlePhoneOdometer(
  deps: PhoneOdometerDeps,
  context: {
    tenantId: string;
    device: FleetDevice;
    driver: { driverId?: string; driverName?: string };
    photoPrefix: string;
    now: number;
    modules: readonly string[];
  },
  event: APIGatewayProxyEventV2,
): Promise<ReturnType<typeof response> | undefined> {
  const method = event.requestContext.http.method;
  const path = event.rawPath;
  const photoMatch = path.match(/^\/phone\/odometer\/([^/]+)$/);
  if (!(method === 'POST' && path === '/phone/odometer') && !(method === 'PATCH' && photoMatch))
    return undefined;
  const { tenantId, device, now } = context;
  if (!context.modules.includes('odometer'))
    return response(403, { message: 'feature not enabled for this organisation' });
  if (!odometerRequired(device))
    return response(400, { message: 'odometer readings are off for this vehicle' });
  const body = jsonObject(event.body);

  if (photoMatch) {
    const id = clientId(photoMatch[1]);
    const startTime = Number(body.startTime);
    if (!Number.isInteger(startTime)) throw new InputError('startTime is required');
    const kind = body.kind === 'end' ? 'end' : body.kind === 'start' ? 'start' : undefined;
    if (!kind) throw new InputError('kind must be start or end');
    const key = { startTime, deviceId: device.deviceId, clientId: id };
    const trip = await deps.odometer.getTrip(tenantId, key);
    if (!trip) return response(404, { message: 'trip not found' });
    const photo = photoKey(body.photoKey, context.photoPrefix);
    if (!photo) throw new InputError('photoKey is required');
    const startPhotoKey = kind === 'start' ? photo : trip.startPhotoKey;
    const endPhotoKey = kind === 'end' ? photo : trip.endPhotoKey;
    const complete = Boolean(startPhotoKey) && (trip.status === 'open' || Boolean(endPhotoKey));
    const updated = await deps.odometer.update(tenantId, key, {
      ...(kind === 'start' ? { startPhotoKey: photo } : { endPhotoKey: photo }),
      reviewReasons: withReasons(trip.reviewReasons, [], complete ? ['photoMissing'] : []),
    });
    return response(200, updated);
  }

  const id = clientId(body.clientId);
  const reading = body.readingKm;
  if (!isOdometerReading(reading)) throw new InputError('readingKm must be a reading in km');
  const time = takenAt(body.takenAt, now);
  const photo = photoKey(body.photoKey, context.photoPrefix);
  const latitude = coordinate(body.latitude, 90);
  const longitude = coordinate(body.longitude, 180);

  if (body.kind === 'start') {
    const open = device.openDutyTrip;
    if (open?.clientId === id) {
      const existing = await deps.odometer.getTrip(tenantId, {
        ...open,
        deviceId: device.deviceId,
      });
      return response(200, existing ?? open);
    }
    if (device.lastEndReadingKm !== undefined && reading < device.lastEndReadingKm)
      throw new InputError(
        `the reading cannot be lower than the last trip's end (${device.lastEndReadingKm} km)`,
      );
    const trip: DutyTrip = {
      tenantId,
      deviceId: device.deviceId,
      clientId: id,
      status: 'open',
      startTime: time.at,
      startKm: reading,
      startPhotoKey: photo,
      startLatitude: latitude,
      startLongitude: longitude,
      reviewReasons: withReasons([], [!photo && 'photoMissing', time.adjusted && 'clockAdjusted']),
      ...context.driver,
    };
    const started = await deps.odometer.start(trip, open);
    if (!started) {
      // A retry of a start that already went through is fine; anything else is a race.
      const existing = await deps.odometer.getTrip(tenantId, trip);
      if (existing) return response(200, existing);
      return response(409, { message: 'another trip was started on this vehicle; refresh' });
    }
    return response(201, trip);
  }

  if (body.kind === 'end') {
    const startTime = Number(body.startTime);
    if (!Number.isInteger(startTime)) throw new InputError('startTime is required');
    const key = { startTime, deviceId: device.deviceId, clientId: id };
    const trip = await deps.odometer.getTrip(tenantId, key);
    if (!trip) return response(404, { message: 'trip not found' });
    if (trip.status !== 'open') return response(200, trip);
    if (reading < trip.startKm)
      throw new InputError(`the reading cannot be lower than the start (${trip.startKm} km)`);
    const endTime = Math.max(time.at, trip.startTime);
    const tracked = trackedKm(
      (await deps.positionsWindow(tenantId, device.deviceId, trip.startTime, endTime)).map(
        (item) => ({
          fixTime: Number(item.fixTime),
          latitude: Number(item.latitude),
          longitude: Number(item.longitude),
          valid: item.valid !== false,
          attributes: isRecord(item.attributes) ? item.attributes : undefined,
        }),
      ),
      trip.startTime,
      endTime,
    );
    const odometerKm = Math.round((reading - trip.startKm) * 10) / 10;
    const gap = kmGap(odometerKm, tracked);
    const ended: DutyTrip = {
      ...trip,
      status: 'completed',
      endTime,
      endKm: reading,
      endPhotoKey: photo,
      endLatitude: latitude,
      endLongitude: longitude,
      odometerKm,
      trackedKm: tracked,
      trackedComputedAt: now,
      gapKm: gap.gapKm,
      gapPct: gap.gapPct,
      kmMismatch: gap.mismatch,
      reviewReasons: withReasons(
        trip.reviewReasons,
        [
          gap.mismatch && 'kmMismatch',
          (!photo || !trip.startPhotoKey) && 'photoMissing',
          time.adjusted && 'clockAdjusted',
        ],
        photo && trip.startPhotoKey ? ['photoMissing'] : [],
      ),
    };
    if (!(await deps.odometer.end(tenantId, ended))) {
      const again = await deps.odometer.getTrip(tenantId, key);
      if (again && again.status !== 'open') return response(200, again);
      return response(409, { message: 'this trip is no longer open; refresh' });
    }
    if (gap.mismatch)
      await deps.createSystemAlert(
        {
          tenantId,
          deviceId: device.deviceId,
          deviceName: device.name,
          kind: 'km-mismatch',
          severity: 'warning',
          createdAt: now,
          note: `Odometer ${odometerKm} km vs tracked ${tracked} km (${gap.gapKm > 0 ? '+' : ''}${gap.gapKm} km). Check the photos.`,
          ...(latitude !== undefined && longitude !== undefined && { latitude, longitude }),
        },
        `odo:${device.deviceId}:${id}`,
      );
    return response(200, ended);
  }

  throw new InputError('kind must be start or end');
}
