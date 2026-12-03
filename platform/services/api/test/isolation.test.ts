import type { APIGatewayProxyEventV2, APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type { Student } from '@trackify/data';
import { describe, expect, it, vi } from 'vitest';
import { busToken, readViewKey, viewKey } from '../src/college-tokens';
import { createCollegeRoutes, type CollegeData } from '../src/college-routes';
import { createModuleCheck } from '../src/modules';
import { createStudentApi, type StudentApiDeps } from '../src/student-api';

/**
 * Phase 5 isolation checks: one organisation's tokens, keys and logins must never reach another
 * organisation's data. Each test tries it and expects a refusal.
 */

const NOW = 1_800_000_000_000;

describe('isolation between organisations', () => {
  it('a live view key made with one college’s secret does not open another college’s run', () => {
    const key = viewKey('secret-of-a', 'tenant-b', 'run-of-b', NOW + 60_000);
    // The key claims tenant B, so B's secret checks it: the tag does not match.
    expect(readViewKey('secret-of-b', key, NOW)).toBeUndefined();
    expect(readViewKey('secret-of-a', key, NOW)).toBeDefined();
  });

  it('bus QR tokens differ per college even for the same bus id and version', () => {
    expect(busToken('secret-of-a', 'tenant-a', 'bus-1', 1)).not.toBe(
      busToken('secret-of-b', 'tenant-b', 'bus-1', 1),
    );
  });

  it("a college's QR code only signs in that college's students", async () => {
    const findStudentByUsn = vi.fn().mockResolvedValue(undefined);
    const api = createStudentApi({
      getBusQr: vi.fn().mockResolvedValue({ tenantId: 'tenant-a', deviceId: 'bus' }),
      organisation: vi.fn().mockResolvedValue({ industries: ['collegeTransport'] }),
      getCollege: vi.fn().mockResolvedValue({ name: 'A' }),
      attempts: vi.fn().mockResolvedValue(0),
      countAttempt: vi.fn().mockResolvedValue(1),
      findStudentByUsn,
      now: () => NOW,
    } as unknown as StudentApiDeps);
    const token = busToken('s', 'tenant-a', 'bus', 1);
    const result = await api({
      rawPath: `/p/bus/${token}/verify`,
      body: JSON.stringify({ usn: '1XX22CS014', digits: '1234' }),
      headers: {},
      requestContext: { http: { method: 'POST', sourceIp: '1.1.1.1' } },
    } as unknown as APIGatewayProxyEventV2);
    expect(findStudentByUsn).toHaveBeenCalledWith('tenant-a', '1XX22CS014');
    expect(result.statusCode).toBe(401);
  });

  it("a student's token only reaches runs of their own college", async () => {
    const getRun = vi.fn((tenantId: string) =>
      Promise.resolve(tenantId === 'tenant-b' ? { runId: 'b' } : undefined),
    );
    const student: Student = {
      studentId: 's',
      tenantId: 'tenant-a',
      name: 'A',
      usn: 'U',
      createdAt: 1,
    };
    const api = createStudentApi({
      getToken: vi.fn().mockResolvedValue({ tenantId: 'tenant-a', studentId: 's' }),
      getStudent: vi.fn().mockResolvedValue(student),
      organisation: vi.fn().mockResolvedValue({ industries: ['collegeTransport'] }),
      getCollege: vi.fn().mockResolvedValue(undefined),
      getRun,
      now: () => NOW,
    } as unknown as StudentApiDeps);
    const result = await api({
      rawPath: '/p/runs/b/absent',
      headers: { 'x-student-token': 'x'.repeat(43) },
      requestContext: { http: { method: 'POST' } },
    } as unknown as APIGatewayProxyEventV2);
    expect(getRun).toHaveBeenCalledWith('tenant-a', 'b');
    expect(result.statusCode).toBe(404);
  });

  it('office routes only ever read and write the signed-in organisation', async () => {
    const calls: unknown[][] = [];
    const data = new Proxy(
      {},
      {
        get:
          (_target, name) =>
          (...args: unknown[]) => {
            calls.push([name, ...args]);
            if (name === 'ensureRuns' || name === 'listStudents' || name === 'listRoutes')
              return Promise.resolve([]);
            return Promise.resolve(undefined);
          },
      },
    ) as CollegeData;
    const routes = createCollegeRoutes(
      data,
      {
        listDevices: vi.fn().mockResolvedValue([]),
        getDevice: vi.fn().mockResolvedValue(undefined),
        sees: () => true,
        deviceState: vi.fn(),
        timeZone: vi.fn().mockResolvedValue('Asia/Kolkata'),
      },
      createModuleCheck(() => Promise.resolve({ industries: ['collegeTransport'] })),
      'https://x',
      () => NOW,
    );
    const membership = { tenantId: 'tenant-a', userId: 'u', role: 'admin' as const, groupIds: [] };
    const request = (method: string, rawPath: string, body?: unknown) =>
      ({
        rawPath,
        body: body === undefined ? undefined : JSON.stringify(body),
        requestContext: { http: { method } },
      }) as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
    for (const [method, path, body] of [
      ['GET', '/runs'],
      ['GET', '/students'],
      ['GET', '/bus-routes'],
      ['GET', '/college'],
      ['GET', '/runs/2026-12-04%23morning%23r7'],
      ['DELETE', '/students/00000000-0000-0000-0000-000000000000'],
    ] as Array<[string, string, unknown?]>)
      await routes(request(method, path, body), membership).catch(() => undefined);
    expect(calls.length).toBeGreaterThan(0);
    for (const [, tenant] of calls) expect(tenant).toBe('tenant-a');
  });
});
