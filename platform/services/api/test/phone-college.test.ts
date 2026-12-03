import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import type { FleetDevice } from '@trackify/data';
import type { Run } from '@trackify/domain';
import { describe, expect, it, vi } from 'vitest';
import { collegeConfig, handlePhoneCollege } from '../src/phone-college';

const NOW = Date.UTC(2026, 11, 4, 2, 0);
const device = { deviceId: 'bus7', name: 'Bus 7' } as FleetDevice;
const run = (extra: Partial<Run> = {}): Run => ({
  runId: '2026-12-04#morning#r7',
  routeId: 'r7',
  routeName: 'Route 7',
  date: '2026-12-04',
  shift: 'morning',
  deviceId: 'bus7',
  status: 'scheduled',
  scheduledStart: NOW + 10 * 60_000,
  scheduledEnd: NOW + 70 * 60_000,
  stops: [],
  absentStudentIds: [],
  notices: [],
  ...extra,
});
const post = (path: string) =>
  ({
    rawPath: path,
    requestContext: { http: { method: 'POST' } },
  }) as unknown as APIGatewayProxyEventV2;

function deps(stored = run()) {
  return {
    ensureRuns: vi.fn().mockResolvedValue([stored, run({ runId: 'other', deviceId: 'bus9' })]),
    getRun: vi.fn().mockResolvedValue(stored),
    startRun: vi.fn().mockResolvedValue(true),
    endRun: vi.fn().mockResolvedValue(true),
    scheduleRunCheck: vi.fn().mockResolvedValue(undefined),
    qrSecret: vi.fn().mockResolvedValue('secret'),
    busQrVersion: vi.fn().mockResolvedValue(1),
    putBusQr: vi.fn().mockResolvedValue(undefined),
  };
}
const context = (modules = ['collegeTransport', 'studentAccess']) => ({
  tenantId: 't',
  device,
  now: NOW,
  modules,
});

describe('bus phone runs', () => {
  it("tells the phone this bus's next run and its QR link", async () => {
    const config = await collegeConfig(
      deps(),
      't',
      device,
      NOW,
      'Asia/Kolkata',
      'https://track.example',
      true,
    );
    expect(config.run).toMatchObject({ runId: '2026-12-04#morning#r7', routeName: 'Route 7' });
    expect(config.busLink).toMatch(/^https:\/\/track\.example\/b#/);
    const noLink = await collegeConfig(
      deps(),
      't',
      device,
      NOW,
      'Asia/Kolkata',
      'https://x',
      false,
    );
    expect(noLink.busLink).toBeUndefined();
  });

  it('starts the run and starts watching it', async () => {
    const d = deps();
    const result = await handlePhoneCollege(
      d,
      context(),
      post(`/phone/runs/${encodeURIComponent(run().runId)}/start`),
    );
    expect(result?.statusCode).toBe(200);
    expect(d.startRun.mock.calls[0]?.[1]).toMatchObject({
      status: 'live',
      startedAt: NOW,
      autoStarted: false,
    });
    expect(d.scheduleRunCheck).toHaveBeenCalledWith('t', run().runId, NOW + 60_000);
  });

  it("refuses another bus's run and a bus already on a run", async () => {
    const other = deps(run({ deviceId: 'bus9' }));
    expect(
      (await handlePhoneCollege(other, context(), post('/phone/runs/x/start')))?.statusCode,
    ).toBe(404);
    const busy = deps();
    busy.startRun.mockResolvedValue(false);
    expect(
      (await handlePhoneCollege(busy, context(), post('/phone/runs/x/start')))?.statusCode,
    ).toBe(409);
    expect(
      (await handlePhoneCollege(deps(), context(['documents']), post('/phone/runs/x/start')))
        ?.statusCode,
    ).toBe(403);
  });

  it('ends a live run from the phone', async () => {
    const d = deps(run({ status: 'live' }));
    await handlePhoneCollege(d, context(), post('/phone/runs/x/end'));
    expect(d.endRun.mock.calls[0]?.[1]).toMatchObject({ status: 'completed', endReason: 'driver' });
    expect(d.scheduleRunCheck).toHaveBeenCalledWith('t', run().runId, undefined);
  });
});
