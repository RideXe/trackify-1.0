import {
  createDocumentClient,
  DynamoActivityStore,
  DynamoCollegeStore,
  DynamoFleetStore,
  runCheckShards,
  type FleetAlert,
} from '@trackify/data';
import {
  addDays,
  dayIn,
  effectiveModules,
  RUN_TIMEOUT_MS,
  zonedTime,
  type Run,
  type SystemAlertKind,
} from '@trackify/domain';

/**
 * College runs, once a minute (module `collegeTransport`): plans each college's runs for today
 * and tomorrow every night, arms runs 30 minutes before they start (so a forgotten Start run
 * starts by itself), alerts when a run has not started, marks missed runs, closes live runs nobody
 * ended, and alerts when a bus phone stops tracking. Due work comes from the sharded byDueTime
 * index, so a quiet minute costs a few reads. See docs/industry-modules-plan.md, section 9.3.
 */

export interface RunMonitorDeps {
  duePlanning(now: number): Promise<string[]>;
  schedulePlanning(tenantId: string, dueAt: number): Promise<void>;
  ensureRuns(tenantId: string, date: string, timeZone: string): Promise<Run[]>;
  dueRunChecks(shard: string, now: number): Promise<Array<{ pk: string; sk: string }>>;
  getByKey(key: { pk: string; sk: string }): Promise<Record<string, unknown> | undefined>;
  scheduleRunCheck(tenantId: string, runId: string, dueAt: number | undefined): Promise<void>;
  updateRun(tenantId: string, runId: string, changes: Partial<Run>): Promise<unknown>;
  armRun(tenantId: string, run: Run): Promise<boolean>;
  disarmRun(tenantId: string, deviceId: string, runId: string): Promise<void>;
  endRun(tenantId: string, run: Run): Promise<boolean>;
  organisation(
    tenantId: string,
  ): Promise<{ timeZone?: string; industries?: string[]; moduleOverrides?: object } | undefined>;
  college(tenantId: string): Promise<{ rules: { notStartedAfterMin: number } } | undefined>;
  device(tenantId: string, deviceId: string): Promise<{ name?: string } | undefined>;
  lastSeenAt(tenantId: string, deviceId: string): Promise<number | undefined>;
  createSystemAlert(
    alert: Omit<FleetAlert, 'alertId' | 'status' | 'type' | 'entryId'> & { kind: SystemAlertKind },
    dedupeKey: string,
  ): Promise<FleetAlert | undefined>;
}

const MINUTE = 60_000;
/** A live bus phone silent this long raises an alert. */
export const PHONE_SILENT_MS = 3 * MINUTE;

export async function runMonitor(deps: RunMonitorDeps, now: number) {
  let planned = 0;
  for (const tenantId of await deps.duePlanning(now)) {
    try {
      const organisation = await deps.organisation(tenantId);
      const timeZone = organisation?.timeZone ?? 'Asia/Kolkata';
      const today = dayIn(now, timeZone);
      if (effectiveModules(organisation ?? {}).includes('collegeTransport'))
        for (const date of [today, addDays(today, 1)])
          planned += (await deps.ensureRuns(tenantId, date, timeZone)).length;
      // Again just after midnight tomorrow (local time).
      await deps.schedulePlanning(tenantId, zonedTime(addDays(today, 1), 0, timeZone, 5));
    } catch (error) {
      console.error('run planning failed', { tenantId, error });
    }
  }

  let checked = 0;
  for (const shard of runCheckShards) {
    for (const key of await deps.dueRunChecks(shard, now)) {
      checked++;
      try {
        await checkRun(deps, key, now);
      } catch (error) {
        console.error('run check failed', { key, error });
      }
    }
  }
  return { planned, checked };
}

async function checkRun(deps: RunMonitorDeps, key: { pk: string; sk: string }, now: number) {
  const item = await deps.getByKey(key);
  if (!item) return;
  const run = item as unknown as Run & { tenantId: string };
  const tenantId =
    typeof item.tenantId === 'string' ? item.tenantId : key.pk.replace(/^TENANT#/, '');
  const deviceName = run.deviceId
    ? ((await deps.device(tenantId, run.deviceId))?.name ?? 'Bus')
    : 'Bus';
  const alert = (kind: SystemAlertKind, note: string, dedupe: string) =>
    deps.createSystemAlert(
      {
        tenantId,
        deviceId: run.deviceId ?? 'none',
        deviceName,
        kind,
        severity: kind === 'run-not-started' || kind === 'run-missed' ? 'high' : 'warning',
        createdAt: now,
        note,
      },
      dedupe,
    );

  if (run.status === 'scheduled') {
    const rules = (await deps.college(tenantId))?.rules;
    const notStartedAt = run.scheduledStart + (rules?.notStartedAfterMin ?? 10) * MINUTE;
    if (now >= run.scheduledEnd) {
      await deps.updateRun(tenantId, run.runId, { status: 'missed' });
      if (run.deviceId) await deps.disarmRun(tenantId, run.deviceId, run.runId);
      await alert(
        'run-missed',
        `${run.routeName}: the run did not happen.`,
        `run:${run.runId}:missed`,
      );
      await deps.scheduleRunCheck(tenantId, run.runId, undefined);
    } else if (now >= notStartedAt) {
      await alert(
        'run-not-started',
        `${run.routeName}: not started, ${Math.round((now - run.scheduledStart) / MINUTE)} min after its first stop time.`,
        `run:${run.runId}:not-started`,
      );
      await deps.scheduleRunCheck(tenantId, run.runId, run.scheduledEnd);
    } else {
      // Armed from 30 minutes before: the bus leaving its first stop starts the run.
      await deps.armRun(tenantId, run);
      await deps.scheduleRunCheck(tenantId, run.runId, notStartedAt);
    }
    return;
  }

  if (run.status === 'live') {
    if (now >= run.scheduledEnd + RUN_TIMEOUT_MS) {
      await deps.endRun(tenantId, {
        ...run,
        status: 'completed',
        endedAt: now,
        endReason: 'timeout',
      });
      await deps.scheduleRunCheck(tenantId, run.runId, undefined);
      return;
    }
    if (run.deviceId) {
      const seen = await deps.lastSeenAt(tenantId, run.deviceId);
      if (seen !== undefined && now - seen >= PHONE_SILENT_MS)
        await alert(
          'run-phone-offline',
          `${run.routeName}: the bus phone has not reported for ${Math.round((now - seen) / MINUTE)} min.`,
          // One alert per silence: a new silence (later last-seen time) alerts again.
          `run:${run.runId}:offline:${seen}`,
        );
    }
    await deps.scheduleRunCheck(tenantId, run.runId, now + MINUTE);
    return;
  }

  // Completed, cancelled or missed: nothing more to watch.
  await deps.scheduleRunCheck(tenantId, run.runId, undefined);
}

function depsFromEnvironment(): RunMonitorDeps {
  const required = (name: string) => {
    const value = process.env[name];
    if (!value) throw new Error(`${name} is required`);
    return value;
  };
  const client = createDocumentClient();
  const core = required('CORE_TABLE');
  const college = new DynamoCollegeStore(client, core);
  const activity = new DynamoActivityStore(client, core);
  const fleet = new DynamoFleetStore(client, core, required('DEVICE_STATE_TABLE'), 'unused');
  return {
    duePlanning: (now) => college.duePlanning(now),
    schedulePlanning: (tenantId, dueAt) => college.schedulePlanning(tenantId, dueAt),
    ensureRuns: (tenantId, date, timeZone) => college.ensureRuns(tenantId, date, timeZone),
    dueRunChecks: (shard, now) => college.dueRunChecks(shard, now),
    getByKey: (key) => college.getByKey(key),
    scheduleRunCheck: (tenantId, runId, dueAt) => college.scheduleRunCheck(tenantId, runId, dueAt),
    updateRun: (tenantId, runId, changes) => college.updateRun(tenantId, runId, changes),
    armRun: (tenantId, run) => college.armRun(tenantId, run),
    disarmRun: (tenantId, deviceId, runId) => college.disarmRun(tenantId, deviceId, runId),
    endRun: (tenantId, run) => college.endRun(tenantId, run),
    organisation: (tenantId) => activity.organisation(tenantId),
    college: (tenantId) => college.getCollege(tenantId),
    device: (tenantId, deviceId) => fleet.getDevice(tenantId, deviceId),
    lastSeenAt: async (tenantId, deviceId) => {
      const state = await fleet.deviceState(tenantId, deviceId);
      const seen = (state as { lastSeenAt?: unknown } | undefined)?.lastSeenAt;
      return typeof seen === 'number' ? seen : undefined;
    },
    createSystemAlert: (alert, key) => activity.createSystemAlert(alert, key),
  };
}

export const handler = async () => {
  const result = await runMonitor(depsFromEnvironment(), Date.now());
  if (result.planned || result.checked) console.info('run monitor', result);
  return result;
};
