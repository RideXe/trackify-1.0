import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type { ActivityEntry } from '@trackify/domain';
import { describe, expect, it, vi } from 'vitest';

process.env.CORE_TABLE = 'core';
process.env.DEVICE_STATE_TABLE = 'state';
process.env.POSITIONS_TABLE = 'positions';
process.env.EVENTS_TABLE = 'events';
process.env.TRIPS_TABLE = 'trips';
process.env.DAILY_STATS_TABLE = 'daily';
process.env.COMMANDS_TABLE = 'commands';
process.env.ONBOARDING_TABLE = 'onboarding';
process.env.ONBOARDING_WEB_URL = 'https://trackify.example';
process.env.PHOTOS_BUCKET = 'photos';
process.env.USER_POOL_ID = 'pool';
const { createHandler } = await import('../src/handler');

function event(method: string, rawPath: string, sub = 'user-1') {
  return {
    rawPath,
    headers: {},
    requestContext: {
      http: { method },
      authorizer: { jwt: { claims: { sub }, scopes: [] } },
    },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

function eventWithBody(method: string, rawPath: string, body: unknown) {
  return { ...event(method, rawPath), body: JSON.stringify(body) };
}

function store(role: 'admin' | 'dispatcher' | 'viewer' = 'admin', groupIds: string[] = []) {
  return {
    membership: vi
      .fn()
      .mockResolvedValue({ tenantId: 'tenant-a', userId: 'user-1', role, groupIds }),
    listDevices: vi.fn().mockResolvedValue([{ deviceId: 'device-1' }]),
    createDevice: vi.fn().mockResolvedValue({
      deviceId: 'device-2',
      name: 'Demo Car',
      uniqueId: 'phone-demo-1',
      protocol: 'osmand',
      retentionDays: 90,
    }),
    getDevice: vi.fn().mockResolvedValue({
      deviceId: 'device-1',
      name: 'Demo Car',
      uniqueId: 'phone-demo-1',
      protocol: 'osmand',
      retentionDays: 90,
    }),
    positions: vi.fn().mockResolvedValue([{ fixTime: 1 }]),
    events: vi.fn().mockResolvedValue([]),
    trips: vi.fn().mockResolvedValue([]),
    setRoadLegal: vi.fn().mockResolvedValue(true),
    positionsWindow: vi.fn().mockResolvedValue([]),
    deviceState: vi.fn().mockResolvedValue(undefined),
    reviewTrip: vi.fn().mockResolvedValue({ tripId: 'trip-1', reviewedAt: 1 }),
    dailyStats: vi.fn().mockResolvedValue([]),
    tenantEvents: vi.fn().mockResolvedValue([]),
    createCommand: vi.fn().mockResolvedValue({ commandId: 'command-1' }),
    updateDevice: vi.fn().mockResolvedValue({ deviceId: 'device-1', vehicleType: 'bus' }),
    deleteDevice: vi.fn().mockResolvedValue(true),
    listDrivers: vi.fn().mockResolvedValue([{ driverId: 'driver-1', name: 'Ramesh Kumar' }]),
    getDriver: vi.fn().mockResolvedValue({ driverId: 'driver-1', name: 'Ramesh Kumar' }),
    createDriver: vi.fn().mockResolvedValue({ driverId: 'driver-2', name: 'New Driver' }),
    updateDriver: vi.fn().mockResolvedValue({ driverId: 'driver-1', name: 'Renamed Driver' }),
    deleteDriver: vi.fn().mockResolvedValue(true),
  };
}

describe('vehicle types', () => {
  const input = { name: 'School Bus 4', uniqueId: 'phone-bus-4', protocol: 'gt06' };

  it('saves a chosen type and defaults new vehicles to car', async () => {
    const dependencies = store();
    const handler = createHandler(dependencies);
    await handler(eventWithBody('POST', '/devices', { ...input, vehicleType: 'schoolBus' }));
    await handler(eventWithBody('POST', '/devices', input));
    expect(
      dependencies.createDevice.mock.calls.map(
        (call) => (call[1] as { vehicleType: string }).vehicleType,
      ),
    ).toEqual(['schoolBus', 'car']);
  });

  it('rejects a type that is not listed', async () => {
    const result = await createHandler(store())(
      eventWithBody('POST', '/devices', { ...input, vehicleType: 'spaceship' }),
    );
    expect(result.statusCode).toBe(400);
  });

  it('lets administrators change a vehicle type', async () => {
    const dependencies = store();
    const result = await createHandler(dependencies)(
      eventWithBody('PATCH', '/devices/device-1', { vehicleType: 'bus' }),
    );
    expect(result.statusCode).toBe(200);
    expect(dependencies.updateDevice).toHaveBeenCalledWith('tenant-a', 'device-1', {
      vehicleType: 'bus',
    });
  });

  it('keeps vehicle changes admin-only, validated and tenant-scoped', async () => {
    const viewer = store('viewer');
    const denied = await createHandler(viewer)(
      eventWithBody('PATCH', '/devices/device-1', { vehicleType: 'bus' }),
    );
    expect(denied.statusCode).toBe(403);
    expect(viewer.updateDevice).not.toHaveBeenCalled();

    const empty = await createHandler(store())(eventWithBody('PATCH', '/devices/device-1', {}));
    expect(empty.statusCode).toBe(400);

    const missing = store();
    missing.updateDevice.mockResolvedValue(undefined);
    const notFound = await createHandler(missing)(
      eventWithBody('PATCH', '/devices/other-tenant-device', { vehicleType: 'bus' }),
    );
    expect(notFound.statusCode).toBe(404);
  });
});

describe('vehicle details', () => {
  it('saves admin-entered details and clears a field sent as null', async () => {
    const dependencies = store();
    const result = await createHandler(dependencies)(
      eventWithBody('PATCH', '/devices/device-1', {
        model: 'Innova Crysta 2.4 GX',
        fuelType: 'diesel',
        purchasedOn: '2024-02-29',
        colour: null,
      }),
    );
    expect(result.statusCode).toBe(200);
    expect(dependencies.updateDevice).toHaveBeenCalledWith('tenant-a', 'device-1', {
      model: 'Innova Crysta 2.4 GX',
      fuelType: 'diesel',
      purchasedOn: '2024-02-29',
      colour: null,
    });
  });

  it('rejects an unknown fuel type and a date that is not on the calendar', async () => {
    for (const body of [{ fuelType: 'unleaded' }, { purchasedOn: '2026-02-30' }]) {
      const dependencies = store();
      const result = await createHandler(dependencies)(
        eventWithBody('PATCH', '/devices/device-1', body),
      );
      expect(result.statusCode).toBe(400);
      expect(dependencies.updateDevice).not.toHaveBeenCalled();
    }
  });
});

describe('assigning a driver', () => {
  it('assigns a driver that exists in the same tenant', async () => {
    const dependencies = store();
    const result = await createHandler(dependencies)(
      eventWithBody('PATCH', '/devices/device-1', { driverId: 'driver-1' }),
    );
    expect(result.statusCode).toBe(200);
    expect(dependencies.getDriver).toHaveBeenCalledWith('tenant-a', 'driver-1');
    expect(dependencies.updateDevice).toHaveBeenCalledWith('tenant-a', 'device-1', {
      driverId: 'driver-1',
    });
  });

  it('records the switch in the vehicle activity, naming both drivers', async () => {
    const dependencies = store();
    dependencies.getDevice.mockResolvedValue({
      deviceId: 'device-1',
      name: 'Demo Car',
      driverId: 'driver-0',
    });
    dependencies.getDriver.mockImplementation((_tenant: string, id: string) =>
      Promise.resolve({ driverId: id, name: id === 'driver-0' ? 'Suresh' : 'Ramesh Kumar' }),
    );
    const activity = activityStore();
    await createHandler(
      dependencies,
      undefined,
      undefined,
      activity,
    )(eventWithBody('PATCH', '/devices/device-1', { driverId: 'driver-1' }));
    expect(activity.append).toHaveBeenCalledWith(
      'tenant-a',
      expect.objectContaining({
        deviceId: 'device-1',
        type: 'driver-change',
        driverId: 'driver-1',
        driverName: 'Ramesh Kumar',
        previousDriverName: 'Suresh',
      }),
    );
  });

  it('does not record anything when the same driver is saved again', async () => {
    const dependencies = store();
    dependencies.getDevice.mockResolvedValue({
      deviceId: 'device-1',
      driverId: 'driver-1',
    });
    const activity = activityStore();
    await createHandler(
      dependencies,
      undefined,
      undefined,
      activity,
    )(eventWithBody('PATCH', '/devices/device-1', { driverId: 'driver-1' }));
    expect(activity.append).not.toHaveBeenCalled();
  });

  it('refuses a driver that does not exist, e.g. from another tenant', async () => {
    const dependencies = store();
    dependencies.getDriver.mockResolvedValue(undefined);
    const result = await createHandler(dependencies)(
      eventWithBody('PATCH', '/devices/device-1', { driverId: 'other-tenant-driver' }),
    );
    expect(result.statusCode).toBe(400);
    expect(dependencies.updateDevice).not.toHaveBeenCalled();
  });

  it('unassigns with null without looking up a driver', async () => {
    const dependencies = store();
    await createHandler(dependencies)(
      eventWithBody('PATCH', '/devices/device-1', { driverId: null }),
    );
    expect(dependencies.getDriver).not.toHaveBeenCalled();
    expect(dependencies.updateDevice).toHaveBeenCalledWith('tenant-a', 'device-1', {
      driverId: null,
    });
  });
});

describe('drivers', () => {
  it('lists drivers for the caller tenant, viewers included', async () => {
    const dependencies = store('viewer');
    const result = await createHandler(dependencies)(event('GET', '/drivers'));
    expect(result.statusCode).toBe(200);
    expect(dependencies.listDrivers).toHaveBeenCalledWith('tenant-a');
  });

  it('lets administrators add a driver with only the details they entered', async () => {
    const dependencies = store();
    const result = await createHandler(dependencies)(
      eventWithBody('POST', '/drivers', { name: 'Ramesh Kumar', phone: '+91 98450 12345' }),
    );
    expect(result.statusCode).toBe(201);
    expect(dependencies.createDriver).toHaveBeenCalledWith('tenant-a', {
      name: 'Ramesh Kumar',
      phone: '+91 98450 12345',
      licenceNumber: undefined,
    });
  });

  it('keeps driver changes admin-only and validated', async () => {
    const viewer = store('viewer');
    for (const request of [
      eventWithBody('POST', '/drivers', { name: 'Someone' }),
      eventWithBody('PATCH', '/drivers/driver-1', { name: 'Someone' }),
      event('DELETE', '/drivers/driver-1'),
    ]) {
      expect((await createHandler(viewer)(request)).statusCode).toBe(403);
    }
    expect(viewer.createDriver).not.toHaveBeenCalled();
    expect(viewer.updateDriver).not.toHaveBeenCalled();
    expect(viewer.deleteDriver).not.toHaveBeenCalled();

    const nameless = await createHandler(store())(eventWithBody('POST', '/drivers', {}));
    expect(nameless.statusCode).toBe(400);
    const empty = await createHandler(store())(eventWithBody('PATCH', '/drivers/driver-1', {}));
    expect(empty.statusCode).toBe(400);
  });

  it('clears an optional driver detail sent as null', async () => {
    const dependencies = store();
    const result = await createHandler(dependencies)(
      eventWithBody('PATCH', '/drivers/driver-1', { phone: null }),
    );
    expect(result.statusCode).toBe(200);
    expect(dependencies.updateDriver).toHaveBeenCalledWith('tenant-a', 'driver-1', {
      phone: null,
    });
  });

  it('unassigns a removed driver from only the vehicles they drove', async () => {
    const dependencies = store();
    dependencies.listDevices.mockResolvedValue([
      { deviceId: 'device-1', driverId: 'driver-1' },
      { deviceId: 'device-2', driverId: 'driver-9' },
      { deviceId: 'device-3' },
    ]);
    const result = await createHandler(dependencies)(event('DELETE', '/drivers/driver-1'));
    expect(result.statusCode).toBe(204);
    expect(dependencies.deleteDriver).toHaveBeenCalledWith('tenant-a', 'driver-1');
    expect(dependencies.updateDevice).toHaveBeenCalledTimes(1);
    expect(dependencies.updateDevice).toHaveBeenCalledWith('tenant-a', 'device-1', {
      driverId: null,
    });
  });

  it('reports a missing driver without touching any vehicle', async () => {
    const dependencies = store();
    dependencies.deleteDriver.mockResolvedValue(false);
    dependencies.updateDriver.mockResolvedValue(undefined);
    expect((await createHandler(dependencies)(event('DELETE', '/drivers/nope'))).statusCode).toBe(
      404,
    );
    expect(
      (
        await createHandler(dependencies)(
          eventWithBody('PATCH', '/drivers/nope', { name: 'Someone' }),
        )
      ).statusCode,
    ).toBe(404);
    expect(dependencies.updateDevice).not.toHaveBeenCalled();
  });
});

describe('deleting a vehicle', () => {
  it('lets an administrator remove a vehicle', async () => {
    const dependencies = store();
    const result = await createHandler(dependencies)(event('DELETE', '/devices/device-1'));
    expect(result.statusCode).toBe(204);
    expect(dependencies.deleteDevice).toHaveBeenCalledWith('tenant-a', 'device-1');
  });

  it('is admin-only and tenant-scoped, and reports a missing vehicle', async () => {
    const viewer = store('viewer');
    const denied = await createHandler(viewer)(event('DELETE', '/devices/device-1'));
    expect(denied.statusCode).toBe(403);
    expect(viewer.deleteDevice).not.toHaveBeenCalled();

    const missing = store();
    missing.deleteDevice.mockResolvedValue(false);
    const notFound = await createHandler(missing)(event('DELETE', '/devices/other-tenant-device'));
    expect(notFound.statusCode).toBe(404);
  });
});

describe('fleet API', () => {
  it('derives tenant scope from membership', async () => {
    const dependencies = store();
    const result = await createHandler(dependencies)(event('GET', '/devices'));
    expect(result.statusCode).toBe(200);
    expect(dependencies.listDevices).toHaveBeenCalledWith('tenant-a');
  });

  it('does not allow a viewer to create a device', async () => {
    const dependencies = store('viewer');
    const result = await createHandler(dependencies)(event('POST', '/devices'));
    expect(result.statusCode).toBe(403);
    expect(dependencies.createDevice).not.toHaveBeenCalled();
  });

  it('checks device ownership through the tenant-scoped store', async () => {
    const dependencies = store();
    const result = await createHandler(dependencies)(event('GET', '/devices/device-1/positions'));
    expect(result.statusCode).toBe(200);
    expect(dependencies.positions).toHaveBeenCalledWith(
      'tenant-a',
      'device-1',
      expect.any(Number),
      expect.any(Number),
      1_000,
    );
  });

  it('reads reports through the tenant-scoped store', async () => {
    const dependencies = store();
    const result = await createHandler(dependencies)(event('GET', '/devices/device-1/trips'));
    expect(result.statusCode).toBe(200);
    expect(dependencies.trips).toHaveBeenCalledWith(
      'tenant-a',
      'device-1',
      expect.any(Number),
      expect.any(Number),
      1_000,
    );
  });

  it('blocks viewers and non-admin engine commands', async () => {
    const viewer = store('viewer');
    const viewerResult = await createHandler(viewer)(
      eventWithBody('POST', '/devices/device-1/commands', { type: 'custom' }),
    );
    expect(viewerResult.statusCode).toBe(403);
    expect(viewer.createCommand).not.toHaveBeenCalled();

    const dispatcher = store('dispatcher');
    const engineResult = await createHandler(dispatcher)(
      eventWithBody('POST', '/devices/device-1/commands', { type: 'engineStop' }),
    );
    expect(engineResult.statusCode).toBe(400);
    expect(dispatcher.createCommand).not.toHaveBeenCalled();
  });

  it('queues short-lived commands for administrators', async () => {
    const dependencies = store();
    const result = await createHandler(dependencies)(
      eventWithBody('POST', '/devices/device-1/commands', {
        type: 'engineStop',
        ttlSeconds: 60,
      }),
    );
    expect(result.statusCode).toBe(202);
    expect(dependencies.createCommand).toHaveBeenCalledWith(
      'tenant-a',
      'device-1',
      'user-1',
      'engineStop',
      {},
      expect.any(Number),
    );
  });
});

function activityStore() {
  return {
    organisation: vi.fn().mockResolvedValue({ tenantId: 'tenant-a', name: 'Acme Travels' }),
    updateOrganisation: vi.fn().mockResolvedValue({ tenantId: 'tenant-a', name: 'Acme' }),
    append: vi.fn((_tenant: string, entry: object) =>
      Promise.resolve({ ...entry, entryId: 'entry-1', receivedAt: 1 } as ActivityEntry),
    ),
    list: vi.fn().mockResolvedValue([
      { entryId: 'e1', type: 'issue', photoKey: 'tenants/tenant-a/devices/device-1/p.jpg' },
      { entryId: 'e2', type: 'issue', photoKey: 'tenants/other/devices/device-1/p.jpg' },
    ]),
    listAlerts: vi.fn().mockResolvedValue([{ alertId: 'a1' }]),
    getAlert: vi.fn().mockResolvedValue({ alertId: 'a1', deviceId: 'device-1' }),
    acknowledgeAlert: vi.fn().mockResolvedValue({ alertId: 'a1', status: 'acknowledged' }),
  };
}
const photos = {
  uploadUrl: vi.fn(),
  viewUrl: vi.fn((key: string) => Promise.resolve(`https://signed/${key}`)),
};
const alertId = '01JABCDEFGHJKMNPQRSTVWXYZ0';

describe('tracker settings', () => {
  it('lets administrators choose the phone update interval and pause limit', async () => {
    const dependencies = store();
    const result = await createHandler(dependencies)(
      eventWithBody('PATCH', '/devices/device-1', {
        trackerIntervalSeconds: 60,
        pauseLimitMinutes: 45,
      }),
    );
    expect(result.statusCode).toBe(200);
    expect(dependencies.updateDevice).toHaveBeenCalledWith('tenant-a', 'device-1', {
      trackerIntervalSeconds: 60,
      pauseLimitMinutes: 45,
    });
  });

  it('only accepts the intervals the dashboard offers', async () => {
    for (const body of [{ trackerIntervalSeconds: 1 }, { pauseLimitMinutes: 600 }]) {
      const result = await createHandler(store())(
        eventWithBody('PATCH', '/devices/device-1', body),
      );
      expect(result.statusCode).toBe(400);
    }
  });
});

describe('organisation', () => {
  it('lets administrators set the name and dispatcher phone drivers see', async () => {
    const activity = activityStore();
    const handler = createHandler(store(), undefined, undefined, activity, photos);
    expect((await handler(event('GET', '/organisation'))).statusCode).toBe(200);
    await handler(
      eventWithBody('PATCH', '/organisation', { name: ' Acme ', dispatcherPhone: null }),
    );
    expect(activity.updateOrganisation).toHaveBeenCalledWith('tenant-a', {
      name: 'Acme',
      dispatcherPhone: null,
    });
    const viewer = createHandler(store('viewer'), undefined, undefined, activityStore(), photos);
    expect((await viewer(eventWithBody('PATCH', '/organisation', { name: 'X' }))).statusCode).toBe(
      403,
    );
  });
});

describe('alerts', () => {
  it('lists alerts and lets dispatchers acknowledge them, but not viewers', async () => {
    const activity = activityStore();
    const handler = createHandler(store(), undefined, undefined, activity, photos);
    expect((await handler(event('GET', '/alerts'))).statusCode).toBe(200);
    const acknowledged = await handler(
      eventWithBody('PATCH', `/alerts/${alertId}`, { status: 'acknowledged' }),
    );
    expect(acknowledged.statusCode).toBe(200);
    expect(activity.acknowledgeAlert).toHaveBeenCalledWith('tenant-a', alertId, 'user-1');

    const viewer = activityStore();
    const denied = await createHandler(
      store('viewer'),
      undefined,
      undefined,
      viewer,
      photos,
    )(eventWithBody('PATCH', `/alerts/${alertId}`, { status: 'acknowledged' }));
    expect(denied.statusCode).toBe(403);
    expect(viewer.acknowledgeAlert).not.toHaveBeenCalled();
  });
});

describe('driver activity and messages', () => {
  it('signs photo links only for photos under this vehicle', async () => {
    const result = await createHandler(
      store(),
      undefined,
      undefined,
      activityStore(),
      photos,
    )(event('GET', '/devices/device-1/activity'));
    const items = (JSON.parse(result.body) as { items: Array<{ photoUrl?: string }> }).items;
    expect(items[0]?.photoUrl).toBe('https://signed/tenants/tenant-a/devices/device-1/p.jpg');
    expect(items[1]?.photoUrl).toBeUndefined();
  });

  it('sends a trimmed message to the driver of a vehicle in the tenant', async () => {
    const activity = activityStore();
    const handler = createHandler(store(), undefined, undefined, activity, photos);
    const sent = await handler(
      eventWithBody('POST', '/devices/device-1/messages', { text: '  Go to depot  ' }),
    );
    expect(sent.statusCode).toBe(201);
    expect(activity.append).toHaveBeenCalledWith(
      'tenant-a',
      expect.objectContaining({ deviceId: 'device-1', type: 'message', text: 'Go to depot' }),
    );

    const assigned = store();
    assigned.getDevice.mockResolvedValue({
      deviceId: 'device-1',
      name: 'Demo Car',
      uniqueId: 'phone-demo-1',
      protocol: 'osmand',
      retentionDays: 90,
      driverId: 'driver-1',
    });
    const toDriver = activityStore();
    await createHandler(
      assigned,
      undefined,
      undefined,
      toDriver,
      photos,
    )(eventWithBody('POST', '/devices/device-1/messages', { text: 'Slow down' }));
    expect(toDriver.append).toHaveBeenCalledWith(
      'tenant-a',
      expect.objectContaining({ driverId: 'driver-1', driverName: 'Ramesh Kumar' }),
    );

    const missing = store();
    missing.getDevice.mockResolvedValue(undefined);
    const notFound = await createHandler(
      missing,
      undefined,
      undefined,
      activityStore(),
      photos,
    )(eventWithBody('POST', '/devices/other/messages', { text: 'hi' }));
    expect(notFound.statusCode).toBe(404);
  });
});

describe('fleet trips', () => {
  it('merges every vehicle trips newest first, named, without storage keys', async () => {
    const dependencies = store();
    dependencies.listDevices.mockResolvedValue([
      { deviceId: 'device-1', name: 'Van' },
      { deviceId: 'device-2', name: 'Bus' },
    ]);
    dependencies.trips.mockImplementation((_tenant: string, deviceId: string) =>
      Promise.resolve(
        deviceId === 'device-1'
          ? [{ pk: 'x', sk: 'y', tripId: 't1', startTime: 100, endTime: 200, distanceM: 5 }]
          : [{ pk: 'x', sk: 'y', tripId: 't2', startTime: 300, endTime: 400, distanceM: 7 }],
      ),
    );
    const result = await createHandler(dependencies)(event('GET', '/trips'));
    const body = JSON.parse(result.body) as {
      items: Array<Record<string, unknown>>;
      truncated: boolean;
    };
    expect(body.items.map((trip) => [trip.tripId, trip.deviceName])).toEqual([
      ['t2', 'Bus'],
      ['t1', 'Van'],
    ]);
    expect(body.items[0]).not.toHaveProperty('pk');
    expect(body.truncated).toBe(false);
    expect(dependencies.trips).toHaveBeenCalledWith(
      'tenant-a',
      'device-1',
      expect.any(Number),
      expect.any(Number),
      1_000,
    );
  });

  it('can narrow to one vehicle and refuses ranges over a month', async () => {
    const dependencies = store();
    dependencies.listDevices.mockResolvedValue([
      { deviceId: 'device-1', name: 'Van' },
      { deviceId: 'device-2', name: 'Bus' },
    ]);
    await createHandler(dependencies)({
      ...event('GET', '/trips'),
      queryStringParameters: { deviceId: 'device-2' },
    });
    expect(dependencies.trips).toHaveBeenCalledTimes(1);
    const tooLong = await createHandler(store())({
      ...event('GET', '/trips'),
      queryStringParameters: { from: '0', to: String(40 * 86_400_000) },
    });
    expect(tooLong.statusCode).toBe(400);
  });
});

describe('sync intervals and plans', () => {
  function activityWith(organisation: Record<string, unknown>) {
    return {
      ...activityStore(),
      organisation: vi
        .fn()
        .mockResolvedValue({ tenantId: 'tenant-a', name: 'Acme', ...organisation }),
      updateOrganisation: vi.fn((_t: string, changes: object) =>
        Promise.resolve({ tenantId: 'tenant-a', name: 'Acme', ...organisation, ...changes }),
      ),
    };
  }

  it('shows the plan and what vehicles really use', async () => {
    const result = await createHandler(
      store(),
      undefined,
      undefined,
      activityWith({ plan: 'premium', trackerIntervalSeconds: 10 }),
      photos,
    )(event('GET', '/organisation'));
    expect(JSON.parse(result.body)).toMatchObject({
      plan: 'premium',
      fastestTrackerIntervalSeconds: 5,
      effectiveTrackerIntervalSeconds: 10,
    });
  });

  it('lets an admin set a fleet default within the plan', async () => {
    const activity = activityWith({ plan: 'basic' });
    const handler = createHandler(store(), undefined, undefined, activity, photos);
    expect(
      (await handler(eventWithBody('PATCH', '/organisation', { trackerIntervalSeconds: 60 })))
        .statusCode,
    ).toBe(200);
    const tooFast = await handler(
      eventWithBody('PATCH', '/organisation', { trackerIntervalSeconds: 5 }),
    );
    expect(tooFast.statusCode).toBe(400);
    expect(JSON.parse(tooFast.body)).toEqual({
      message: 'your plan allows syncing every 30 seconds at the fastest',
    });
    expect(
      (await handler(eventWithBody('PATCH', '/organisation', { trackerIntervalSeconds: 7 })))
        .statusCode,
    ).toBe(400);
    expect(
      (await handler(eventWithBody('PATCH', '/organisation', { trackerIntervalSeconds: null })))
        .statusCode,
    ).toBe(200);
  });

  it('applies the plan limit to vehicle settings too', async () => {
    const handler = createHandler(
      store(),
      undefined,
      undefined,
      activityWith({ plan: 'standard' }),
      photos,
    );
    expect(
      (await handler(eventWithBody('PATCH', '/devices/device-1', { trackerIntervalSeconds: 5 })))
        .statusCode,
    ).toBe(400);
    expect(
      (await handler(eventWithBody('PATCH', '/devices/device-1', { trackerIntervalSeconds: 15 })))
        .statusCode,
    ).toBe(200);
  });

  it('lists each vehicle’s effective interval after the fleet default and plan', async () => {
    const dependencies = store();
    dependencies.listDevices.mockResolvedValue([
      { deviceId: 'fast', trackerIntervalSeconds: 5 },
      { deviceId: 'default' },
    ]);
    const result = await createHandler(
      dependencies,
      undefined,
      undefined,
      activityWith({ plan: 'basic', trackerIntervalSeconds: 60 }),
      photos,
    )(event('GET', '/devices'));
    expect(
      (
        JSON.parse(result.body) as { items: Array<{ effectiveTrackerIntervalSeconds: number }> }
      ).items.map((item) => item.effectiveTrackerIntervalSeconds),
    ).toEqual([30, 60]);
  });
});

describe('industries and modules', () => {
  const activityFor = (organisation: Record<string, unknown>) => ({
    ...activityStore(),
    organisation: vi
      .fn()
      .mockResolvedValue({ tenantId: 'tenant-a', name: 'Acme', ...organisation }),
  });

  it('tells the dashboard which modules the organisation has', async () => {
    const handler = createHandler(
      store(),
      undefined,
      undefined,
      activityFor({ industries: ['collegeTransport'] }),
      photos,
    );
    expect(JSON.parse((await handler(event('GET', '/me'))).body)).toMatchObject({
      industries: ['collegeTransport'],
      modules: ['documents', 'collegeTransport', 'studentAccess'],
    });
    expect(JSON.parse((await handler(event('GET', '/organisation'))).body)).toMatchObject({
      modules: ['documents', 'collegeTransport', 'studentAccess'],
    });
  });

  it('treats organisations without industries as general', async () => {
    const handler = createHandler(store(), undefined, undefined, activityFor({}), photos);
    expect(JSON.parse((await handler(event('GET', '/me'))).body)).toMatchObject({
      industries: [],
      modules: ['documents'],
    });
  });

  it('never lets an organisation admin change industries', async () => {
    const activity = activityFor({});
    const handler = createHandler(store(), undefined, undefined, activity, photos);
    await handler(
      eventWithBody('PATCH', '/organisation', { name: 'Acme', industries: ['cabOperator'] }),
    );
    for (const [, changes] of activity.updateOrganisation.mock.calls as Array<[string, object]>)
      expect(changes).not.toHaveProperty('industries');
  });
});

describe('trip review', () => {
  const trip = (tripId: string, extra: Record<string, unknown> = {}) => ({
    tripId,
    startTime: 1_000,
    endTime: 2_000,
    distanceM: 500,
    maxSpeedKmh: 30,
    ...extra,
  });

  it('lists review state and filters trips that still need a look', async () => {
    const dependencies = store();
    dependencies.trips.mockResolvedValue([
      trip('ok'),
      trip('flagged', { needsReview: true, reviewReasons: ['gpsJumps'] }),
      trip('checked', { needsReview: true, reviewedAt: 5, reviewedBy: 'a@b.c' }),
    ]);
    const handler = createHandler(dependencies);
    const list = async (status?: string) =>
      (
        JSON.parse(
          (
            await handler({
              ...event('GET', '/trips'),
              queryStringParameters: status ? { status } : {},
            })
          ).body,
        ) as { items: Array<{ tripId: string; reviewReasons: string[] }> }
      ).items.map((item) => item.tripId);
    expect(await list()).toEqual(['ok', 'flagged', 'checked']);
    expect(await list('needsReview')).toEqual(['flagged']);
    expect(await list('reviewed')).toEqual(['checked']);
    const bad = await handler({
      ...event('GET', '/trips'),
      queryStringParameters: { status: 'weird' },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('lets dispatchers mark a trip checked, with an optional note', async () => {
    const dependencies = store('dispatcher');
    const result = await createHandler(dependencies)(
      eventWithBody('POST', '/trips/device-1/1000/trip-1/review', { note: 'Tunnel, fine' }),
    );
    expect(result.statusCode).toBe(200);
    expect(dependencies.reviewTrip).toHaveBeenCalledWith(
      'tenant-a',
      'device-1',
      1000,
      'trip-1',
      expect.objectContaining({ reviewedBy: 'user-1', reviewNote: 'Tunnel, fine' }),
    );
  });

  it('refuses viewers, unknown vehicles and missing trips', async () => {
    const viewer = await createHandler(store('viewer'))(
      eventWithBody('POST', '/trips/device-1/1000/trip-1/review', {}),
    );
    expect(viewer.statusCode).toBe(403);
    const noDevice = store();
    noDevice.getDevice.mockResolvedValue(undefined);
    expect(
      (
        await createHandler(noDevice)(
          eventWithBody('POST', '/trips/device-9/1000/trip-1/review', {}),
        )
      ).statusCode,
    ).toBe(404);
    const noTrip = store();
    noTrip.reviewTrip.mockResolvedValue(undefined);
    expect(
      (await createHandler(noTrip)(eventWithBody('POST', '/trips/device-1/1000/x/review', {})))
        .statusCode,
    ).toBe(404);
  });
});

describe('fleet trips from the month index', () => {
  it('reads the whole fleet with one index query instead of every vehicle', async () => {
    const dependencies = {
      ...store(),
      tenantTrips: vi.fn().mockResolvedValue({
        items: [
          {
            tripId: 't1',
            deviceId: 'device-1',
            startTime: 2,
            endTime: 3,
            distanceM: 10,
            maxSpeedKmh: 5,
          },
          {
            tripId: 't2',
            deviceId: 'removed',
            startTime: 1,
            endTime: 2,
            distanceM: 10,
            maxSpeedKmh: 5,
          },
        ],
        truncated: false,
      }),
    };
    dependencies.listDevices.mockResolvedValue([{ deviceId: 'device-1', name: 'Van' }]);
    const body = JSON.parse((await createHandler(dependencies)(event('GET', '/trips'))).body) as {
      items: Array<{ tripId: string; deviceName?: string }>;
    };
    expect(dependencies.tenantTrips).toHaveBeenCalledTimes(1);
    expect(dependencies.trips).not.toHaveBeenCalled();
    expect(body.items.map((item) => [item.tripId, item.deviceName])).toEqual([
      ['t1', 'Van'],
      ['t2', undefined],
    ]);
  });

  it('hides other groups’ trips from group-limited users', async () => {
    const dependencies = {
      ...store('viewer', ['north']),
      tenantTrips: vi.fn().mockResolvedValue({
        items: [
          {
            tripId: 't1',
            deviceId: 'other',
            startTime: 1,
            endTime: 2,
            distanceM: 1,
            maxSpeedKmh: 1,
          },
        ],
        truncated: false,
      }),
    };
    dependencies.listDevices.mockResolvedValue([
      { deviceId: 'mine', name: 'Mine', groupId: 'north' },
    ]);
    const body = JSON.parse((await createHandler(dependencies)(event('GET', '/trips'))).body) as {
      items: unknown[];
    };
    expect(body.items).toEqual([]);
  });
});
