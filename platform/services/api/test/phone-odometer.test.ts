import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import type { DutyTrip, FleetDevice } from '@trackify/data';
import { describe, expect, it, vi } from 'vitest';
import { handlePhoneOdometer } from '../src/phone-odometer';

const NOW = 1_800_000_000_000;
const request = (method: string, rawPath: string, body: unknown) =>
  ({
    rawPath,
    body: JSON.stringify(body),
    requestContext: { http: { method } },
  }) as unknown as APIGatewayProxyEventV2;

const device = (extra: Partial<FleetDevice> = {}): FleetDevice => ({
  tenantId: 't',
  deviceId: 'd',
  name: 'VIN_1053',
  uniqueId: 'u',
  protocol: 'osmand',
  retentionDays: 90,
  enabled: true,
  groupId: 'UNGROUPED',
  vehicleType: 'taxi',
  ...extra,
});

function setup(trip?: DutyTrip) {
  const odometer = {
    getTrip: vi.fn().mockResolvedValue(trip),
    start: vi.fn().mockResolvedValue(true),
    end: vi.fn().mockResolvedValue(true),
    update: vi.fn((_t: string, _k: object, changes: object) =>
      Promise.resolve({ ...trip, ...changes } as DutyTrip),
    ),
  };
  // A straight 13 km drive: positions every minute along a line.
  const positionsWindow = vi.fn().mockResolvedValue(
    Array.from({ length: 14 }, (_, index) => ({
      fixTime: NOW - 60 * 60_000 + index * 60_000,
      latitude: 12.9 + index * 0.009,
      longitude: 77.6,
      valid: true,
    })),
  );
  const createSystemAlert = vi.fn().mockResolvedValue({ alertId: 'a' });
  return { deps: { odometer, positionsWindow, createSystemAlert }, odometer, createSystemAlert };
}

const context = (extra: Partial<Parameters<typeof handlePhoneOdometer>[1]> = {}) => ({
  tenantId: 't',
  device: device(),
  driver: { driverId: 'dr', driverName: 'vinod' },
  photoPrefix: 'photos/t/d/',
  now: NOW,
  modules: ['documents', 'odometer'],
  ...extra,
});

const openTrip: DutyTrip = {
  tenantId: 't',
  deviceId: 'd',
  clientId: 'trip-0001',
  status: 'open',
  startTime: NOW - 60 * 60_000,
  startKm: 48_102,
  startPhotoKey: 'photos/t/d/a.jpg',
  reviewReasons: [],
};

describe('odometer start', () => {
  it('opens a trip with the reading, photo and driver', async () => {
    const { deps, odometer } = setup();
    const result = await handlePhoneOdometer(
      deps,
      context({ device: device({ lastEndReadingKm: 48_089 }) }),
      request('POST', '/phone/odometer', {
        clientId: 'trip-0001',
        kind: 'start',
        readingKm: 48_102,
        photoKey: 'photos/t/d/a.jpg',
        takenAt: NOW - 1000,
      }),
    );
    expect(result?.statusCode).toBe(201);
    expect(odometer.start.mock.calls[0]?.[0]).toMatchObject({
      status: 'open',
      startKm: 48_102,
      driverName: 'vinod',
      reviewReasons: [],
    });
  });

  it('refuses a reading below the last end, and other modules or vehicle types', async () => {
    const { deps } = setup();
    const body = { clientId: 'trip-0001', kind: 'start', readingKm: 48_000, takenAt: NOW };
    await expect(
      handlePhoneOdometer(
        deps,
        context({ device: device({ lastEndReadingKm: 48_089 }) }),
        request('POST', '/phone/odometer', body),
      ),
    ).rejects.toThrow('lower than');
    expect(
      (
        await handlePhoneOdometer(
          deps,
          context({ modules: ['documents'] }),
          request('POST', '/phone/odometer', body),
        )
      )?.statusCode,
    ).toBe(403);
    expect(
      (
        await handlePhoneOdometer(
          deps,
          context({ device: device({ vehicleType: 'scooter' }) }),
          request('POST', '/phone/odometer', body),
        )
      )?.statusCode,
    ).toBe(400);
  });

  it('is safe to retry and closes a trip the driver never ended', async () => {
    const { deps, odometer } = setup(openTrip);
    const retry = await handlePhoneOdometer(
      deps,
      context({
        device: device({
          openDutyTrip: { clientId: 'trip-0001', startTime: openTrip.startTime, startKm: 48_102 },
        }),
      }),
      request('POST', '/phone/odometer', {
        clientId: 'trip-0001',
        kind: 'start',
        readingKm: 48_102,
        takenAt: NOW,
      }),
    );
    expect(retry?.statusCode).toBe(200);
    expect(odometer.start).not.toHaveBeenCalled();
    await handlePhoneOdometer(
      deps,
      context({
        device: device({
          openDutyTrip: { clientId: 'trip-0001', startTime: openTrip.startTime, startKm: 48_102 },
        }),
      }),
      request('POST', '/phone/odometer', {
        clientId: 'trip-0002',
        kind: 'start',
        readingKm: 48_200,
        takenAt: NOW,
      }),
    );
    expect(odometer.start.mock.calls[0]?.[1]).toMatchObject({ clientId: 'trip-0001' });
  });

  it('flags a missing photo and replaces a phone clock that runs ahead', async () => {
    const { deps, odometer } = setup();
    await handlePhoneOdometer(
      deps,
      context(),
      request('POST', '/phone/odometer', {
        clientId: 'trip-0003',
        kind: 'start',
        readingKm: 10,
        takenAt: NOW + 3_600_000,
      }),
    );
    const trip = odometer.start.mock.calls[0]?.[0] as DutyTrip;
    expect(trip.startTime).toBe(NOW);
    expect(trip.reviewReasons).toEqual(['photoMissing', 'clockAdjusted']);
  });

  it('refuses photos from other phones', async () => {
    const { deps } = setup();
    await expect(
      handlePhoneOdometer(
        deps,
        context(),
        request('POST', '/phone/odometer', {
          clientId: 'trip-0004',
          kind: 'start',
          readingKm: 10,
          takenAt: NOW,
          photoKey: 'photos/x/y/a.jpg',
        }),
      ),
    ).rejects.toThrow('photoKey');
  });
});

describe('odometer end', () => {
  const end = (readingKm: number, extra: object = {}) =>
    request('POST', '/phone/odometer', {
      clientId: 'trip-0001',
      kind: 'end',
      startTime: openTrip.startTime,
      readingKm,
      takenAt: NOW,
      photoKey: 'photos/t/d/b.jpg',
      ...extra,
    });

  it('compares odometer with tracked km and passes a match', async () => {
    const { deps, odometer, createSystemAlert } = setup(openTrip);
    const result = await handlePhoneOdometer(deps, context(), end(48_115));
    expect(result?.statusCode).toBe(200);
    const ended = odometer.end.mock.calls[0]?.[1] as DutyTrip;
    expect(ended).toMatchObject({
      status: 'completed',
      odometerKm: 13,
      kmMismatch: false,
      reviewReasons: [],
    });
    expect(ended.trackedKm).toBeGreaterThan(12);
    expect(createSystemAlert).not.toHaveBeenCalled();
  });

  it('flags and alerts the office when km do not match', async () => {
    const { deps, odometer, createSystemAlert } = setup(openTrip);
    await handlePhoneOdometer(deps, context(), end(48_124));
    expect((odometer.end.mock.calls[0]?.[1] as DutyTrip).reviewReasons).toContain('kmMismatch');
    expect(createSystemAlert.mock.calls[0]?.[1]).toBe('odo:d:trip-0001');
  });

  it('refuses an end below the start and returns finished trips on retry', async () => {
    const { deps } = setup(openTrip);
    await expect(handlePhoneOdometer(deps, context(), end(48_000))).rejects.toThrow(
      'lower than the start',
    );
    const done = setup({ ...openTrip, status: 'completed', endKm: 48_115 });
    const retry = await handlePhoneOdometer(done.deps, context(), end(48_115));
    expect(retry?.statusCode).toBe(200);
    expect(done.odometer.end).not.toHaveBeenCalled();
  });
});

describe('late photos', () => {
  it('attaches a photo that uploaded after the reading and clears the flag', async () => {
    const { deps, odometer } = setup({
      ...openTrip,
      startPhotoKey: undefined,
      reviewReasons: ['photoMissing'],
    });
    const result = await handlePhoneOdometer(
      deps,
      context(),
      request('PATCH', '/phone/odometer/trip-0001', {
        startTime: openTrip.startTime,
        kind: 'start',
        photoKey: 'photos/t/d/late.jpg',
      }),
    );
    expect(result?.statusCode).toBe(200);
    expect(odometer.update.mock.calls[0]?.[2]).toEqual({
      startPhotoKey: 'photos/t/d/late.jpg',
      reviewReasons: [],
    });
  });
});
