import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type { DutyTrip } from '@trackify/data';
import { describe, expect, it, vi } from 'vitest';
import { createModuleCheck } from '../src/modules';
import { createOdometerRoutes } from '../src/odometer-routes';

const NOW = 1_800_000_000_000;
const request = (method: string, rawPath: string, body?: unknown, query?: Record<string, string>) =>
  ({
    rawPath,
    body: body === undefined ? undefined : JSON.stringify(body),
    queryStringParameters: query,
    requestContext: { http: { method } },
  }) as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
const membership = (role: 'admin' | 'viewer' = 'admin', groupIds: string[] = []) => ({
  tenantId: 't',
  userId: 'u',
  email: 'a@b.c',
  role,
  groupIds,
});

const trip = (extra: Partial<DutyTrip> = {}): DutyTrip => ({
  tenantId: 't',
  deviceId: 'd',
  clientId: 'trip-0001',
  status: 'completed',
  startTime: NOW - 3_600_000,
  endTime: NOW - 3_000_000,
  startKm: 31_540,
  endKm: 31_562,
  odometerKm: 22,
  trackedKm: 14.9,
  trackedComputedAt: NOW - 2_000_000,
  kmMismatch: true,
  reviewReasons: ['kmMismatch'],
  ...extra,
});

function setup(industries = ['cabOperator'], stored = trip()) {
  const data = {
    list: vi.fn().mockResolvedValue({ items: [stored], truncated: false }),
    getTrip: vi.fn().mockResolvedValue(stored),
    update: vi.fn((_t: string, _k: object, changes: object) =>
      Promise.resolve({ ...stored, ...changes }),
    ),
    resetOdometer: vi.fn().mockResolvedValue(true),
  };
  const fleet = {
    listDevices: vi.fn().mockResolvedValue([{ deviceId: 'd', name: 'San_1052', groupId: 'north' }]),
    sees: (m: { groupIds: string[] }, groupId?: string) =>
      !m.groupIds.length || (groupId !== undefined && m.groupIds.includes(groupId)),
    positionsWindow: vi.fn().mockResolvedValue([]),
  };
  const photos = { uploadUrl: vi.fn(), viewUrl: vi.fn().mockResolvedValue('https://photo') };
  const routes = createOdometerRoutes(
    data,
    fleet,
    photos,
    createModuleCheck(() => Promise.resolve({ industries })),
    () => NOW,
  );
  return { routes, data, fleet };
}

describe('odometer office routes', () => {
  it('needs the odometer module', async () => {
    const { routes } = setup(['collegeTransport']);
    expect((await routes(request('GET', '/odometer-trips'), membership()))?.statusCode).toBe(403);
    expect(await routes(request('GET', '/devices'), membership())).toBeUndefined();
  });

  it('lists duty trips with vehicle names, only for visible vehicles', async () => {
    const { routes } = setup();
    const result = await routes(request('GET', '/odometer-trips'), membership());
    expect(JSON.parse(result!.body)).toMatchObject({
      items: [{ deviceName: 'San_1052', odometerKm: 22 }],
    });
    const limited = await routes(
      request('GET', '/odometer-trips'),
      membership('viewer', ['south']),
    );
    expect(JSON.parse(limited!.body)).toMatchObject({ items: [] });
  });

  it('re-measures tracked km once, after late positions could have arrived', async () => {
    const stale = trip({ trackedComputedAt: NOW - 3_000_000 });
    const { routes, data, fleet } = setup(['cabOperator'], stale);
    await routes(request('GET', '/odometer-trips'), membership());
    expect(fleet.positionsWindow).toHaveBeenCalled();
    expect(data.update.mock.calls[0]?.[2]).toMatchObject({ trackedKm: 0, trackedComputedAt: NOW });
    const fresh = setup();
    await fresh.routes(request('GET', '/odometer-trips'), membership());
    expect(fresh.fleet.positionsWindow).not.toHaveBeenCalled();
  });

  it('lets admins choose billed km and correct a reading with a reason', async () => {
    const { routes, data } = setup();
    const base = '/odometer-trips/d/' + String(NOW - 3_600_000) + '/trip-0001';
    expect(
      (await routes(request('POST', `${base}/billing`, { source: 'tracked' }), membership()))
        ?.statusCode,
    ).toBe(200);
    expect(data.update.mock.calls[0]?.[2]).toMatchObject({
      billedKmSource: 'tracked',
      billedBy: 'a@b.c',
    });
    await routes(
      request('POST', `${base}/correct`, {
        field: 'endKm',
        value: 31_555,
        reason: 'Typo, photo shows 31,555',
      }),
      membership(),
    );
    const correction = data.update.mock.calls[1]?.[2] as Partial<DutyTrip>;
    expect(correction).toMatchObject({ odometerKm: 15, kmMismatch: false, reviewReasons: [] });
    expect(correction.corrections?.[0]).toMatchObject({ field: 'endKm', from: 31_562, to: 31_555 });
    await expect(
      routes(
        request('POST', `${base}/correct`, { field: 'endKm', value: 31_000, reason: 'oops' }),
        membership(),
      ),
    ).rejects.toThrow('lower than the start');
    expect(
      (
        await routes(
          request('POST', `${base}/billing`, { source: 'tracked' }),
          membership('viewer'),
        )
      )?.statusCode,
    ).toBe(403);
  });

  it('resets the odometer baseline only with a reason', async () => {
    const { routes, data } = setup();
    await expect(
      routes(request('POST', '/devices/d/odometer-reset', { readingKm: 100 }), membership()),
    ).rejects.toThrow('reason');
    await routes(
      request('POST', '/devices/d/odometer-reset', { readingKm: 100, reason: 'Meter replaced' }),
      membership(),
    );
    expect(data.resetOdometer).toHaveBeenCalledWith('t', 'd', 100);
  });

  it('signs photo links for a trip', async () => {
    const { routes } = setup(['cabOperator'], trip({ startPhotoKey: 'photos/t/d/a.jpg' }));
    const result = await routes(
      request('GET', `/odometer-trips/d/${NOW - 3_600_000}/trip-0001/photos`),
      membership('viewer'),
    );
    expect(JSON.parse(result!.body)).toEqual({ start: 'https://photo' });
  });
});
