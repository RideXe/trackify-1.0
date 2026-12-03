import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type { Student } from '@trackify/data';
import { defaultCollegeRules, type BusRoute, type Run } from '@trackify/domain';
import { describe, expect, it, vi } from 'vitest';
import { createCollegeRoutes, type CollegeData } from '../src/college-routes';
import { createModuleCheck } from '../src/modules';

const NOW = Date.UTC(2026, 11, 4, 2, 30); // 08:00 IST
const request = (method: string, rawPath: string, body?: unknown, query?: Record<string, string>) =>
  ({
    rawPath,
    body: body === undefined ? undefined : JSON.stringify(body),
    queryStringParameters: query,
    requestContext: { http: { method } },
  }) as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
const membership = (role: 'admin' | 'dispatcher' | 'viewer' = 'admin') => ({
  tenantId: 't',
  userId: 'u',
  email: 'office@college.in',
  role,
  groupIds: [],
});

const route: BusRoute = {
  routeId: 'route-7',
  name: 'Route 7',
  deviceId: 'bus7',
  morning: {
    stops: [
      {
        stopId: 's1',
        name: 'Begur Road',
        latitude: 12.88,
        longitude: 77.62,
        radiusM: 100,
        time: '07:40',
      },
      {
        stopId: 's2',
        name: 'Hongasandra',
        latitude: 12.89,
        longitude: 77.63,
        radiusM: 100,
        time: '07:48',
      },
    ],
  },
  evening: { batchIds: [], stops: [] },
  active: true,
};
const run: Run = {
  runId: '2026-12-04#morning#route-7',
  routeId: 'route-7',
  routeName: 'Route 7',
  date: '2026-12-04',
  shift: 'morning',
  deviceId: 'bus7',
  status: 'live',
  scheduledStart: NOW - 20 * 60_000,
  scheduledEnd: NOW + 45 * 60_000,
  stops: route.morning.stops.map((stop, index) => ({
    ...stop,
    plannedAt: NOW - (20 - index * 8) * 60_000,
    state: 'pending' as const,
  })),
  absentStudentIds: [],
  notices: [],
};

function setup(industries = ['collegeTransport']) {
  const data = {
    getCollege: vi.fn().mockResolvedValue({
      arrivalTime: '08:45',
      dismissalBatches: [{ batchId: 'b1', time: '16:15' }],
    }),
    saveCollege: vi.fn().mockResolvedValue(undefined),
    schedulePlanning: vi.fn().mockResolvedValue(undefined),
    listRoutes: vi.fn().mockResolvedValue([route]),
    getRoute: vi.fn().mockResolvedValue(route),
    saveRoute: vi.fn().mockResolvedValue(undefined),
    deleteRoute: vi.fn().mockResolvedValue(undefined),
    listStudents: vi.fn().mockResolvedValue([]),
    getStudent: vi.fn(),
    findStudentByUsn: vi.fn(),
    createStudent: vi.fn().mockResolvedValue(true),
    updateStudent: vi.fn((_t: string, current: Student, changes: object) =>
      Promise.resolve({ ...current, ...changes }),
    ),
    deleteStudent: vi.fn().mockResolvedValue(undefined),
    ensureRuns: vi.fn().mockResolvedValue([run]),
    getRun: vi.fn().mockResolvedValue(run),
    updateRun: vi.fn((_t: string, _id: string, changes: object) =>
      Promise.resolve({ ...run, ...changes }),
    ),
    endRun: vi.fn().mockResolvedValue(true),
    moveRun: vi.fn().mockResolvedValue(true),
    disarmRun: vi.fn().mockResolvedValue(undefined),
    scheduleRunCheck: vi.fn().mockResolvedValue(undefined),
    qrSecret: vi.fn().mockResolvedValue('secret'),
    busQrVersion: vi.fn().mockResolvedValue(1),
    setBusQrVersion: vi.fn().mockResolvedValue(undefined),
    putBusQr: vi.fn().mockResolvedValue(undefined),
    deleteBusQr: vi.fn().mockResolvedValue(undefined),
  };
  const fleet = {
    listDevices: vi.fn().mockResolvedValue([
      { deviceId: 'bus7', name: 'Bus 7' },
      { deviceId: 'bus9', name: 'Bus 9' },
    ]),
    getDevice: vi.fn((_t: string, deviceId: string) =>
      Promise.resolve(
        ['bus7', 'bus9'].includes(deviceId) ? { deviceId, name: deviceId } : undefined,
      ),
    ),
    sees: () => true,
    deviceState: vi
      .fn()
      .mockResolvedValue({ latitude: 12.885, longitude: 77.625, lastSeenAt: NOW - 5_000 }),
    timeZone: vi.fn().mockResolvedValue('Asia/Kolkata'),
  };
  const routes = createCollegeRoutes(
    data,
    fleet,
    createModuleCheck(() => Promise.resolve({ industries })),
    'https://track.example',
    () => NOW,
  );
  return { routes, data, fleet };
}

describe('college module gate', () => {
  it('refuses organisations without college transport', async () => {
    const { routes } = setup(['cabOperator']);
    expect((await routes(request('GET', '/runs'), membership()))?.statusCode).toBe(403);
    expect(await routes(request('GET', '/devices'), membership())).toBeUndefined();
  });
});

describe('college setup', () => {
  it('saves the profile with defaults and plans runs at once', async () => {
    const { routes, data } = setup();
    const result = await routes(
      request('PUT', '/college', {
        name: 'ABC College',
        arrivalTime: '08:45',
        dismissalBatches: [{ time: '16:15' }],
        gate: { latitude: 12.9, longitude: 77.6 },
      }),
      membership(),
    );
    expect(JSON.parse(result!.body)).toMatchObject({
      workingDays: [1, 2, 3, 4, 5, 6],
      gate: { radiusM: 100 },
      dismissalBatches: [{ batchId: 'b1', time: '16:15' }],
      rules: defaultCollegeRules,
    });
    expect(data.schedulePlanning).toHaveBeenCalledWith('t', NOW);
    expect(
      (await routes(request('PUT', '/college', {}), membership('dispatcher')))?.statusCode,
    ).toBe(403);
  });
});

describe('routes and stops', () => {
  it('validates stops and refuses times that go backwards', async () => {
    const { routes } = setup();
    const good = await routes(
      request('POST', '/bus-routes', { ...route, routeId: undefined }),
      membership(),
    );
    expect(good?.statusCode).toBe(201);
    await expect(
      routes(
        request('POST', '/bus-routes', {
          name: 'Bad',
          morning: { stops: [{ ...route.morning.stops[1] }, { ...route.morning.stops[0] }] },
        }),
        membership(),
      ),
    ).rejects.toThrow('go forward');
    await expect(
      routes(request('POST', '/bus-routes', { name: 'X', deviceId: 'other-bus' }), membership()),
    ).rejects.toThrow('not in your account');
  });

  it('makes the evening run from the morning one', async () => {
    const { routes, data } = setup();
    await routes(request('POST', '/bus-routes/route-7/evening-from-morning'), membership());
    const saved = data.saveRoute.mock.calls[0]?.[1] as BusRoute;
    expect(saved.evening.stops.map((stop) => stop.name)).toEqual(['Hongasandra', 'Begur Road']);
  });
});

describe('students', () => {
  it('imports a CSV, matching routes and stops by name, with a dry run first', async () => {
    const { routes, data } = setup();
    const csv =
      'Name,USN,Phone,Route,Stop\nAnanya,1xx22cs014,9876543221,route 7,hongasandra\nRahul,1XX22IS033,,Route 9,Somewhere';
    const dry = await routes(
      request('POST', '/students/import', { csv }, { dryRun: 'true' }),
      membership(),
    );
    expect(JSON.parse(dry!.body)).toMatchObject({
      ready: 2,
      errors: [{ line: 3, message: 'No route called "Route 9"' }],
    });
    expect(data.createStudent).not.toHaveBeenCalled();
    const real = await routes(request('POST', '/students/import', { csv }), membership());
    expect(JSON.parse(real!.body)).toMatchObject({ added: 2 });
    const first = data.createStudent.mock.calls[0]?.[0] as Student;
    expect(first).toMatchObject({
      usn: '1XX22CS014',
      morning: { routeId: 'route-7', stopId: 's2' },
    });
    // Unmatched students are added without a stop, to fix later.
    expect((data.createStudent.mock.calls[1]?.[0] as Student).morning).toBeUndefined();
  });

  it('refuses a duplicate USN and never shows PIN or token hashes', async () => {
    const { routes, data } = setup();
    data.createStudent.mockResolvedValue(false);
    expect(
      (await routes(request('POST', '/students', { name: 'A', usn: '1XX22CS014' }), membership()))
        ?.statusCode,
    ).toBe(409);
    data.listStudents.mockResolvedValue([
      {
        studentId: 'x',
        name: 'A',
        usn: 'U',
        accessPinHash: 'h',
        tokenHashes: ['t'],
        tenantId: 't',
        createdAt: 1,
      },
    ]);
    const listed = JSON.parse((await routes(request('GET', '/students'), membership()))!.body) as {
      items: Array<Record<string, unknown>>;
    };
    expect(listed.items[0]).toMatchObject({ hasPin: true });
    expect(listed.items[0]).not.toHaveProperty('accessPinHash');
    expect(listed.items[0]).not.toHaveProperty('tokenHashes');
  });
});

describe('runs', () => {
  it("lists today's runs with the bus position, riders and ETAs", async () => {
    const { routes, data } = setup();
    const result = await routes(request('GET', '/runs'), membership('viewer'));
    expect(data.ensureRuns).toHaveBeenCalledWith('t', '2026-12-04', 'Asia/Kolkata');
    const body = JSON.parse(result!.body) as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).toMatchObject({ busName: 'Bus 7', bus: { latitude: 12.885 } });
  });

  it('lets dispatchers post notices and move a run to a spare bus', async () => {
    const { routes, data } = setup();
    const notice = await routes(
      request('POST', `/runs/${encodeURIComponent(run.runId)}/notice`, {
        text: 'Bus 7 delayed by rain',
      }),
      membership('dispatcher'),
    );
    expect(notice?.statusCode).toBe(200);
    expect(data.updateRun.mock.calls[0]?.[2]).toMatchObject({
      notices: [{ text: 'Bus 7 delayed by rain' }],
    });
    const spare = await routes(
      request('POST', `/runs/${encodeURIComponent(run.runId)}/spare`, { deviceId: 'bus9' }),
      membership('dispatcher'),
    );
    expect(spare?.statusCode).toBe(200);
    expect(data.moveRun).toHaveBeenCalledWith('t', run, 'bus7', 'bus9');
    expect(
      (
        await routes(
          request('POST', `/runs/${encodeURIComponent(run.runId)}/notice`, { text: 'x' }),
          membership('viewer'),
        )
      )?.statusCode,
    ).toBe(403);
  });

  it('warns before moving a run to a spare whose phone is silent', async () => {
    const { routes, fleet } = setup();
    fleet.deviceState.mockResolvedValue({ lastSeenAt: NOW - 3_600_000 });
    const result = await routes(
      request('POST', `/runs/${encodeURIComponent(run.runId)}/spare`, { deviceId: 'bus9' }),
      membership(),
    );
    expect(result?.statusCode).toBe(409);
    expect(JSON.parse(result!.body)).toMatchObject({ canForce: true });
  });

  it('cancels a live run, ending it and taking it off the schedule', async () => {
    const { routes, data } = setup();
    await routes(
      request('POST', `/runs/${encodeURIComponent(run.runId)}/cancel`, { reason: 'Rain holiday' }),
      membership(),
    );
    expect(data.endRun.mock.calls[0]?.[1]).toMatchObject({ status: 'cancelled' });
    expect(data.updateRun.mock.calls[0]?.[2]).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Rain holiday',
    });
    expect(data.scheduleRunCheck).toHaveBeenCalledWith('t', run.runId, undefined);
  });
});

describe('bus QR codes', () => {
  it('gives a stable link per bus and rotates it on request', async () => {
    const { routes, data } = setup();
    const first = JSON.parse(
      (await routes(request('GET', '/devices/bus7/bus-qr'), membership('viewer')))!.body,
    ) as {
      link: string;
    };
    expect(first.link).toMatch(/^https:\/\/track\.example\/b#[\w-]{32}$/);
    data.busQrVersion.mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    const rotated = JSON.parse(
      (await routes(request('POST', '/devices/bus7/bus-qr/rotate'), membership()))!.body,
    ) as {
      link: string;
      version: number;
    };
    expect(data.deleteBusQr).toHaveBeenCalled();
    expect(data.setBusQrVersion).toHaveBeenCalledWith('t', 'bus7', 2);
    expect(rotated.link).not.toBe(first.link);
  });

  it('needs the student access module', async () => {
    const { routes } = setup();
    const noStudents = createCollegeRoutes(
      {} as CollegeData,
      {
        listDevices: vi.fn(),
        getDevice: vi.fn(),
        sees: () => true,
        deviceState: vi.fn(),
        timeZone: vi.fn(),
      },
      createModuleCheck(() =>
        Promise.resolve({
          industries: ['collegeTransport'],
          moduleOverrides: { add: [], remove: ['studentAccess' as const] },
        }),
      ),
      'https://x',
      () => NOW,
    );
    expect(
      (await noStudents(request('GET', '/devices/bus7/bus-qr'), membership()))?.statusCode,
    ).toBe(403);
    void routes;
  });
});
