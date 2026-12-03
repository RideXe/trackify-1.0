import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import type { Student } from '@trackify/data';
import type { Run } from '@trackify/domain';
import { describe, expect, it, vi } from 'vitest';
import { busToken, viewKey } from '../src/college-tokens';
import { createStudentApi, MAX_USN_TRIES } from '../src/student-api';

const NOW = Date.UTC(2026, 11, 4, 2, 0); // 07:30 IST
const TOKEN = busToken('secret', 't', 'bus7', 1);
const request = (
  method: string,
  rawPath: string,
  body?: unknown,
  headers: Record<string, string> = {},
) =>
  ({
    rawPath,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers,
    requestContext: { http: { method, sourceIp: '1.2.3.4' } },
  }) as unknown as APIGatewayProxyEventV2;

const student = (extra: Partial<Student> = {}): Student => ({
  studentId: 'st-1',
  tenantId: 't',
  name: 'Ananya R',
  usn: '1XX22CS014',
  phone: '9876543221',
  morning: { routeId: 'r7', stopId: 's2' },
  consentAt: 1,
  createdAt: 1,
  ...extra,
});
const run = (extra: Partial<Run> = {}): Run => ({
  runId: '2026-12-04#morning#r7',
  routeId: 'r7',
  routeName: 'Route 7',
  date: '2026-12-04',
  shift: 'morning',
  deviceId: 'bus7',
  status: 'live',
  scheduledStart: NOW - 5 * 60_000,
  scheduledEnd: NOW + 60 * 60_000,
  stops: [
    {
      stopId: 's1',
      name: 'Begur Road',
      latitude: 12.88,
      longitude: 77.62,
      radiusM: 100,
      time: '07:25',
      plannedAt: NOW - 5 * 60_000,
      state: 'left',
      leftAt: NOW - 2 * 60_000,
    },
    {
      stopId: 's2',
      name: 'Hongasandra',
      latitude: 12.89,
      longitude: 77.63,
      radiusM: 100,
      time: '07:33',
      plannedAt: NOW + 3 * 60_000,
      state: 'pending',
    },
  ],
  absentStudentIds: [],
  notices: [],
  ...extra,
});

function setup(options: { student?: Student; attempts?: number; industries?: string[] } = {}) {
  const tries = new Map<string, number>();
  const tokens = new Map<string, { tenantId: string; studentId: string }>();
  const fake = {
    getBusQr: vi.fn().mockResolvedValue({ tenantId: 't', deviceId: 'bus7' }),
    getCollege: vi.fn().mockResolvedValue({
      name: 'ABC College',
      inChargePhone: '+91 80 1',
      dismissalBatches: [],
      rules: { arrivingSoonMin: 5 },
    }),
    getRoute: vi.fn(),
    findStudentByUsn: vi.fn().mockResolvedValue(options.student ?? student()),
    getStudent: vi.fn().mockResolvedValue(options.student ?? student()),
    updateStudent: vi.fn().mockResolvedValue(undefined),
    putToken: vi.fn((hash: string, tenantId: string, studentId: string) => {
      tokens.set(hash, { tenantId, studentId });
      return Promise.resolve();
    }),
    getToken: vi.fn((hash: string) => Promise.resolve(tokens.get(hash))),
    deleteToken: vi.fn().mockResolvedValue(undefined),
    countAttempt: vi.fn((key: string) => {
      tries.set(key, (tries.get(key) ?? 0) + 1);
      return Promise.resolve(tries.get(key)!);
    }),
    attempts: vi.fn((key: string) => Promise.resolve(options.attempts ?? tries.get(key) ?? 0)),
    clearAttempts: vi.fn().mockResolvedValue(undefined),
    ensureRuns: vi.fn().mockResolvedValue([run()]),
    getRun: vi.fn().mockResolvedValue(run()),
    updateRun: vi.fn().mockResolvedValue(undefined),
    qrSecret: vi.fn().mockResolvedValue('secret'),
    organisation: vi
      .fn()
      .mockResolvedValue({ name: 'ABC', industries: options.industries ?? ['collegeTransport'] }),
    device: vi.fn().mockResolvedValue({ name: 'Bus 7', driverId: 'd1' }),
    driverName: vi.fn().mockResolvedValue('vinod'),
    busState: vi
      .fn()
      .mockResolvedValue({ latitude: 12.885, longitude: 77.625, lastSeenAt: NOW - 8_000 }),
    now: () => NOW,
  };
  return { api: createStudentApi(fake), fake };
}

async function signIn(api: ReturnType<typeof createStudentApi>) {
  const result = await api(
    request('POST', `/p/bus/${TOKEN}/verify`, { usn: '1xx22cs014', digits: '3221' }),
  );
  return (JSON.parse(result.body) as { token: string }).token;
}

describe('student sign-in', () => {
  it('shows the college and bus for a QR code, and refuses unknown or switched-off codes', async () => {
    const { api } = setup();
    const result = await api(request('GET', `/p/bus/${TOKEN}`));
    expect(JSON.parse(result.body)).toEqual({ college: 'ABC College', bus: 'Bus 7' });
    expect(result.headers['cache-control']).toBe('public, max-age=300');
    const off = setup({ industries: ['cabOperator'] });
    expect((await off.api(request('GET', `/p/bus/${TOKEN}`))).statusCode).toBe(404);
  });

  it('signs in with USN and the last 4 phone digits', async () => {
    const { api, fake } = setup();
    expect(await signIn(api)).toHaveLength(43);
    expect(fake.clearAttempts).toHaveBeenCalledWith('usn:t:1XX22CS014');
    expect(fake.updateStudent.mock.calls[0]?.[2]).toMatchObject({
      firstOpenedAt: NOW,
      lastOpenedAt: NOW,
    });
  });

  it('answers the same for a wrong USN and wrong digits, and counts both', async () => {
    const { api, fake } = setup();
    const wrongDigits = await api(
      request('POST', `/p/bus/${TOKEN}/verify`, { usn: '1XX22CS014', digits: '0000' }),
    );
    fake.findStudentByUsn.mockResolvedValue(undefined);
    const unknown = await api(
      request('POST', `/p/bus/${TOKEN}/verify`, { usn: '1XX99XX999', digits: '0000' }),
    );
    expect(wrongDigits.statusCode).toBe(401);
    expect(unknown.body).toBe(wrongDigits.body);
    expect(fake.countAttempt).toHaveBeenCalledWith('ip:1.2.3.4', 900);
  });

  it('locks a USN after too many wrong tries', async () => {
    const { api } = setup({ attempts: MAX_USN_TRIES });
    expect(
      (await api(request('POST', `/p/bus/${TOKEN}/verify`, { usn: '1XX22CS014', digits: '3221' })))
        .statusCode,
    ).toBe(429);
  });

  it('asks for consent first, then records it with the notice version', async () => {
    const { api, fake } = setup({ student: student({ consentAt: undefined }) });
    const first = await api(
      request('POST', `/p/bus/${TOKEN}/verify`, { usn: '1XX22CS014', digits: '3221' }),
    );
    expect(JSON.parse(first.body)).toMatchObject({ needsConsent: true, firstName: 'Ananya' });
    expect(fake.putToken).not.toHaveBeenCalled();
    await api(
      request('POST', `/p/bus/${TOKEN}/verify`, {
        usn: '1XX22CS014',
        digits: '3221',
        consent: true,
      }),
    );
    expect(fake.updateStudent.mock.calls[0]?.[2]).toMatchObject({
      consentAt: NOW,
      consentVersion: '2026-12-v1',
    });
  });

  it('refuses ended passes and students without a stop', async () => {
    const expired = setup({ student: student({ passValidUntil: '2026-11-30' }) });
    expect(
      (
        await expired.api(
          request('POST', `/p/bus/${TOKEN}/verify`, { usn: '1XX22CS014', digits: '3221' }),
        )
      ).statusCode,
    ).toBe(403);
    const noStop = setup({ student: student({ morning: undefined }) });
    expect(
      (
        await noStop.api(
          request('POST', `/p/bus/${TOKEN}/verify`, { usn: '1XX22CS014', digits: '3221' }),
        )
      ).statusCode,
    ).toBe(403);
  });

  it('accepts an office PIN for students without a phone', async () => {
    const { pinHash } = await import('../src/college-tokens');
    const { api } = setup({
      student: student({ phone: undefined, accessPinHash: pinHash('t', 'st-1', '4821') }),
    });
    const result = await api(
      request('POST', `/p/bus/${TOKEN}/verify`, { usn: '1XX22CS014', digits: '4821' }),
    );
    expect(result.statusCode).toBe(200);
  });

  it('keeps at most three signed-in devices', async () => {
    const { api, fake } = setup({ student: student({ tokenHashes: ['a', 'b', 'c'] }) });
    await signIn(api);
    expect(fake.deleteToken).toHaveBeenCalledWith('a');
    expect((fake.updateStudent.mock.calls[0]?.[2] as Partial<Student>).tokenHashes).toHaveLength(3);
  });
});

describe('student page', () => {
  it('shows only the student’s own run, with a live key during the run', async () => {
    const { api } = setup();
    const token = await signIn(api);
    const me = JSON.parse(
      (await api(request('GET', '/p/me', undefined, { 'x-student-token': token }))).body,
    ) as {
      runs: Array<Record<string, unknown>>;
    };
    expect(me.runs).toHaveLength(1);
    expect(me.runs[0]).toMatchObject({
      stopName: 'Hongasandra',
      busName: 'Bus 7',
      driverName: 'vinod',
    });
    expect(typeof me.runs[0]!.viewKey).toBe('string');
    expect(JSON.stringify(me)).not.toContain('9876543221');
  });

  it('needs a valid token', async () => {
    const { api } = setup();
    expect(
      (await api(request('GET', '/p/me', undefined, { 'x-student-token': 'x'.repeat(43) })))
        .statusCode,
    ).toBe(401);
  });

  it('serves the live bus from a cacheable key, and nothing after the run', async () => {
    const { api, fake } = setup();
    const key = viewKey('secret', 't', run().runId, NOW + 3_600_000);
    const live = await api(request('GET', `/p/live/${key}`));
    expect(live.headers['cache-control']).toBe('public, max-age=5');
    const body = JSON.parse(live.body) as {
      bus: { latitude: number };
      stops: Array<{ eta?: number }>;
    };
    expect(body.bus.latitude).toBe(12.885);
    expect(body.stops[1]!.eta).toBeGreaterThan(NOW);
    fake.getRun.mockResolvedValue(run({ status: 'completed', endedAt: NOW - 20 * 60_000 }));
    expect(JSON.parse((await api(request('GET', `/p/live/${key}`))).body)).toEqual({
      status: 'ended',
    });
    const forged = `${key.slice(0, -4)}AAAA`;
    expect((await api(request('GET', `/p/live/${forged}`))).statusCode).toBe(404);
  });

  it('records "not coming today" once, only for the student’s own run', async () => {
    const { api, fake } = setup();
    const token = await signIn(api);
    const path = `/p/runs/${encodeURIComponent(run().runId)}/absent`;
    expect(
      (await api(request('POST', path, undefined, { 'x-student-token': token }))).statusCode,
    ).toBe(204);
    expect(fake.updateRun.mock.calls[0]?.[2]).toEqual({ absentStudentIds: ['st-1'] });
    fake.getRun.mockResolvedValue(run({ routeId: 'r9' }));
    expect(
      (await api(request('POST', path, undefined, { 'x-student-token': token }))).statusCode,
    ).toBe(404);
  });
});
