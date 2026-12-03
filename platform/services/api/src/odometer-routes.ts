import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type { DutyTrip, Membership } from '@trackify/data';
import { billedKmSources, isOdometerReading, kmGap, trackedKm } from '@trackify/domain';
import type { PhotoStore } from './aws';
import { boundedNumber, InputError, isRecord, jsonObject, response } from './http';
import type { ModuleCheck } from './modules';

/**
 * The office's odometer routes (module `odometer`): duty trips with tracked and odometer km, the
 * photos, which km to bill, corrections and an odometer reset. Every change is audited by the
 * handler. See docs/industry-modules-plan.md, section 8.
 */

type TripKey = { startTime: number; deviceId: string; clientId: string };

export interface OdometerData {
  list(
    tenantId: string,
    from: number,
    to: number,
    deviceId?: string,
  ): Promise<{ items: DutyTrip[]; truncated: boolean }>;
  getTrip(tenantId: string, key: TripKey): Promise<DutyTrip | undefined>;
  update(tenantId: string, key: TripKey, changes: Partial<DutyTrip>): Promise<DutyTrip | undefined>;
  resetOdometer(tenantId: string, deviceId: string, readingKm: number): Promise<boolean>;
}

export interface OdometerFleet {
  listDevices(
    tenantId: string,
  ): Promise<Array<{ deviceId: string; name?: string; groupId?: string }>>;
  sees(membership: Membership, groupId: string | undefined): boolean;
  positionsWindow(
    tenantId: string,
    deviceId: string,
    from: number,
    to: number,
  ): Promise<Array<Record<string, unknown>>>;
}

/** Positions from an offline phone can arrive this long after the trip ended. */
const LATE_POSITIONS_MS = 15 * 60_000;
const MAX_RANGE_MS = 62 * 86_400_000;

export function createOdometerRoutes(
  data: OdometerData,
  fleet: OdometerFleet,
  photos: PhotoStore | undefined,
  modules: ModuleCheck,
  now: () => number = Date.now,
) {
  async function remeasure(tenantId: string, trip: DutyTrip): Promise<DutyTrip> {
    if (
      trip.status !== 'completed' ||
      trip.endTime === undefined ||
      trip.odometerKm === undefined ||
      (trip.trackedComputedAt ?? 0) >= trip.endTime + LATE_POSITIONS_MS ||
      now() < trip.endTime + LATE_POSITIONS_MS
    )
      return trip;
    const tracked = trackedKm(
      (await fleet.positionsWindow(tenantId, trip.deviceId, trip.startTime, trip.endTime)).map(
        (item) => ({
          fixTime: Number(item.fixTime),
          latitude: Number(item.latitude),
          longitude: Number(item.longitude),
          valid: item.valid !== false,
          attributes: isRecord(item.attributes) ? item.attributes : undefined,
        }),
      ),
      trip.startTime,
      trip.endTime,
    );
    const gap = kmGap(trip.odometerKm, tracked);
    const reasons = new Set<DutyTrip['reviewReasons'][number]>(
      trip.reviewReasons.filter((reason) => reason !== 'kmMismatch'),
    );
    if (gap.mismatch) reasons.add('kmMismatch');
    const changes: Partial<DutyTrip> = {
      trackedKm: tracked,
      trackedComputedAt: now(),
      gapKm: gap.gapKm,
      gapPct: gap.gapPct,
      kmMismatch: gap.mismatch,
      reviewReasons: [...reasons],
    };
    return (await data.update(tenantId, trip, changes)) ?? { ...trip, ...changes };
  }

  return async (
    event: APIGatewayProxyEventV2WithJWTAuthorizer,
    membership: Membership,
  ): Promise<ReturnType<typeof response> | undefined> => {
    const method = event.requestContext.http.method;
    const path = event.rawPath;
    const tripMatch = path.match(
      /^\/odometer-trips\/([^/]+)\/(\d{1,13})\/([A-Za-z0-9_-]{8,64})\/(photos|billing|correct)$/,
    );
    const resetMatch = path.match(/^\/devices\/([^/]+)\/odometer-reset$/);
    if (path !== '/odometer-trips' && !tripMatch && !resetMatch) return undefined;
    const blocked = await modules.require(membership.tenantId, 'odometer');
    if (blocked) return blocked;
    const { tenantId } = membership;
    const devices = await fleet.listDevices(tenantId);
    const visible = new Map(
      devices
        .filter((device) => fleet.sees(membership, device.groupId))
        .map((device) => [device.deviceId, device]),
    );
    const by = membership.email ?? membership.userId;

    if (method === 'GET' && path === '/odometer-trips') {
      const query = event.queryStringParameters ?? {};
      const to = boundedNumber(query.to, now(), 0, now() + 300_000);
      const from = boundedNumber(query.from, to - 86_400_000, Math.max(0, to - MAX_RANGE_MS), to);
      const deviceId = query.deviceId;
      if (deviceId && !visible.has(deviceId)) return response(200, { items: [], truncated: false });
      const listed = await data.list(tenantId, from, to, deviceId);
      const items = [];
      for (const trip of listed.items) {
        if (!visible.has(trip.deviceId)) continue;
        items.push({
          ...(await remeasure(tenantId, trip)),
          deviceName: visible.get(trip.deviceId)?.name,
        });
      }
      return response(200, { items, truncated: listed.truncated });
    }

    if (resetMatch?.[1] && method === 'POST') {
      if (membership.role !== 'admin') return response(403, { message: 'admin role required' });
      if (!visible.has(resetMatch[1])) return response(404, { message: 'device not found' });
      const body = jsonObject(event.body);
      if (!isOdometerReading(body.readingKm))
        throw new InputError('readingKm must be a reading in km');
      if (typeof body.reason !== 'string' || body.reason.trim().length < 3)
        throw new InputError('give a reason (odometer replaced, rolled over, …)');
      await data.resetOdometer(tenantId, resetMatch[1], body.readingKm);
      return response(200, { lastEndReadingKm: body.readingKm });
    }

    if (!tripMatch) return response(404, { message: 'route not found' });
    const [, deviceId, startText, clientId, action] = tripMatch as unknown as [
      string,
      string,
      string,
      string,
      string,
    ];
    if (!visible.has(deviceId)) return response(404, { message: 'trip not found' });
    const key = { deviceId, startTime: Number(startText), clientId };
    const trip = await data.getTrip(tenantId, key);
    if (!trip) return response(404, { message: 'trip not found' });

    if (action === 'photos' && method === 'GET') {
      if (!photos) return response(503, { message: 'photos unavailable' });
      return response(200, {
        start: trip.startPhotoKey ? await photos.viewUrl(trip.startPhotoKey) : undefined,
        end: trip.endPhotoKey ? await photos.viewUrl(trip.endPhotoKey) : undefined,
      });
    }

    if (method !== 'POST') return response(405, { message: 'method not allowed' });
    if (membership.role !== 'admin') return response(403, { message: 'admin role required' });
    const body = jsonObject(event.body);

    if (action === 'billing') {
      if (!(billedKmSources as readonly unknown[]).includes(body.source))
        throw new InputError('source must be tracked or odometer');
      const updated = await data.update(tenantId, key, {
        billedKmSource: body.source as DutyTrip['billedKmSource'],
        billedBy: by,
        billedAt: now(),
      });
      return response(200, updated);
    }

    // correct
    const field = body.field;
    if (field !== 'startKm' && field !== 'endKm')
      throw new InputError('field must be startKm or endKm');
    if (!isOdometerReading(body.value)) throw new InputError('value must be a reading in km');
    if (typeof body.reason !== 'string' || body.reason.trim().length < 3)
      throw new InputError('give a reason for the correction');
    const startKm = field === 'startKm' ? body.value : trip.startKm;
    const endKm = field === 'endKm' ? body.value : trip.endKm;
    if (endKm !== undefined && endKm < startKm)
      throw new InputError('the end reading cannot be lower than the start');
    const odometerKm = endKm === undefined ? undefined : Math.round((endKm - startKm) * 10) / 10;
    const gap =
      odometerKm !== undefined && trip.trackedKm !== undefined
        ? kmGap(odometerKm, trip.trackedKm)
        : undefined;
    const reasons = new Set<DutyTrip['reviewReasons'][number]>(
      trip.reviewReasons.filter((reason) => reason !== 'kmMismatch'),
    );
    if (gap?.mismatch) reasons.add('kmMismatch');
    const previous = field === 'startKm' ? trip.startKm : trip.endKm;
    const updated = await data.update(tenantId, key, {
      startKm,
      endKm,
      odometerKm,
      ...(gap && { gapKm: gap.gapKm, gapPct: gap.gapPct, kmMismatch: gap.mismatch }),
      reviewReasons: [...reasons],
      corrections: [
        ...(trip.corrections ?? []),
        {
          field,
          from: previous ?? 0,
          to: body.value,
          by,
          at: now(),
          reason: body.reason.trim().slice(0, 200),
        },
      ],
    });
    return response(200, updated);
  };
}
