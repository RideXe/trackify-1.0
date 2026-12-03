import { describe, expect, it, vi } from 'vitest';
import { RUN_TIMEOUT_MS, type Run } from '@trackify/domain';
import { PHONE_SILENT_MS, runMonitor, type RunMonitorDeps } from '../src/run-monitor';

const START = 1_800_000_000_000;
const run = (extra: Partial<Run> = {}): Run & { tenantId: string } => ({
  tenantId: 't',
  runId: '2026-12-04#morning#r7',
  routeId: 'r7',
  routeName: 'Route 7',
  date: '2026-12-04',
  shift: 'morning',
  deviceId: 'bus7',
  status: 'scheduled',
  scheduledStart: START,
  scheduledEnd: START + 60 * 60_000,
  stops: [],
  absentStudentIds: [],
  notices: [],
  ...extra,
});

function setup(item: Run & { tenantId: string }, options: { seen?: number } = {}) {
  const fake = {
    duePlanning: vi.fn().mockResolvedValue([]),
    schedulePlanning: vi.fn().mockResolvedValue(undefined),
    ensureRuns: vi.fn().mockResolvedValue([run()]),
    dueRunChecks: vi.fn((shard: string) =>
      Promise.resolve(shard === 'RUNCHECK#0' ? [{ pk: 'TENANT#t', sk: `RUN#${item.runId}` }] : []),
    ),
    getByKey: vi.fn().mockResolvedValue(item),
    scheduleRunCheck: vi.fn().mockResolvedValue(undefined),
    updateRun: vi.fn().mockResolvedValue(undefined),
    armRun: vi.fn().mockResolvedValue(true),
    disarmRun: vi.fn().mockResolvedValue(undefined),
    endRun: vi.fn().mockResolvedValue(true),
    organisation: vi.fn().mockResolvedValue({ industries: ['collegeTransport'] }),
    college: vi.fn().mockResolvedValue({ rules: { notStartedAfterMin: 10 } }),
    device: vi.fn().mockResolvedValue({ name: 'Bus 7' }),
    lastSeenAt: vi.fn().mockResolvedValue(options.seen),
    createSystemAlert: vi.fn<(alert: object, key: string) => Promise<undefined>>(() =>
      Promise.resolve(undefined),
    ),
  };
  return { fake, deps: fake as unknown as RunMonitorDeps };
}

describe('run monitor', () => {
  it('arms a run before it starts and checks again when it should have started', async () => {
    const { fake, deps } = setup(run());
    await runMonitor(deps, START - 20 * 60_000);
    expect(fake.armRun).toHaveBeenCalled();
    expect(fake.scheduleRunCheck).toHaveBeenCalledWith('t', run().runId, START + 10 * 60_000);
  });

  it('alerts when a run has not started, then marks it missed', async () => {
    const late = setup(run());
    await runMonitor(late.deps, START + 12 * 60_000);
    expect(late.fake.createSystemAlert.mock.calls[0]?.[1]).toBe(`run:${run().runId}:not-started`);
    const missed = setup(run());
    await runMonitor(missed.deps, START + 61 * 60_000);
    expect(missed.fake.updateRun).toHaveBeenCalledWith('t', run().runId, { status: 'missed' });
    expect(missed.fake.disarmRun).toHaveBeenCalled();
    expect(missed.fake.scheduleRunCheck).toHaveBeenCalledWith('t', run().runId, undefined);
  });

  it('watches a live run each minute and alerts once per silence of the bus phone', async () => {
    const now = START + 20 * 60_000;
    const quiet = setup(run({ status: 'live' }), { seen: now - PHONE_SILENT_MS - 1 });
    await runMonitor(quiet.deps, now);
    expect(quiet.fake.createSystemAlert.mock.calls[0]?.[1]).toBe(
      `run:${run().runId}:offline:${now - PHONE_SILENT_MS - 1}`,
    );
    expect(quiet.fake.scheduleRunCheck).toHaveBeenCalledWith('t', run().runId, now + 60_000);
    const fine = setup(run({ status: 'live' }), { seen: now - 10_000 });
    await runMonitor(fine.deps, now);
    expect(fine.fake.createSystemAlert).not.toHaveBeenCalled();
  });

  it('closes a live run nobody ended', async () => {
    const { fake, deps } = setup(run({ status: 'live' }));
    await runMonitor(deps, START + 60 * 60_000 + RUN_TIMEOUT_MS);
    expect(fake.endRun.mock.calls[0]?.[1]).toMatchObject({
      status: 'completed',
      endReason: 'timeout',
    });
  });

  it('plans today and tomorrow for colleges, and reschedules for the next night', async () => {
    const { fake, deps } = setup(run({ status: 'completed' }));
    fake.duePlanning.mockResolvedValue(['t']);
    await runMonitor(deps, START);
    expect(fake.ensureRuns).toHaveBeenCalledTimes(2);
    expect(fake.schedulePlanning).toHaveBeenCalledWith('t', expect.any(Number));
    // A finished run leaves the schedule.
    expect(fake.scheduleRunCheck).toHaveBeenCalledWith('t', run().runId, undefined);
  });

  it('skips planning for organisations without the college module', async () => {
    const { fake, deps } = setup(run({ status: 'completed' }));
    fake.duePlanning.mockResolvedValue(['t']);
    fake.organisation.mockResolvedValue({ industries: ['cabOperator'] });
    await runMonitor(deps, START);
    expect(fake.ensureRuns).not.toHaveBeenCalled();
  });
});
