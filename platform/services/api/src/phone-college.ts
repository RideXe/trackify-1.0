import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import type { FleetDevice } from '@trackify/data';
import { dayIn, type Run } from '@trackify/domain';
import { busLink, busToken, busTokenHash } from './college-tokens';
import { response } from './http';

/**
 * The bus phone's college routes (module `collegeTransport`). The phone stays in the bus, so it
 * always knows its bus: the config says which run is now or next, and Start run / End run act on
 * it. See docs/industry-modules-plan.md, section 9.1 (steps 2 and 3).
 */

export interface PhoneCollegeDeps {
  ensureRuns(tenantId: string, date: string, timeZone: string): Promise<Run[]>;
  getRun(tenantId: string, runId: string): Promise<Run | undefined>;
  startRun(tenantId: string, run: Run): Promise<boolean>;
  endRun(tenantId: string, run: Run): Promise<boolean>;
  scheduleRunCheck(tenantId: string, runId: string, dueAt: number | undefined): Promise<void>;
  qrSecret(tenantId: string): Promise<string>;
  busQrVersion(tenantId: string, deviceId: string): Promise<number>;
  putBusQr(hash: string, tenantId: string, deviceId: string, version: number): Promise<void>;
}

/** What the phone shows for a run. */
function phoneRun(run: Run) {
  return {
    runId: run.runId,
    routeName: run.routeName,
    shift: run.shift,
    status: run.status,
    scheduledStart: run.scheduledStart,
    scheduledEnd: run.scheduledEnd,
    stops: run.stops.map((stop) => ({
      name: stop.name,
      plannedAt: stop.plannedAt,
      state: stop.state,
    })),
  };
}

/** The phone-config part for a college bus: its run now (or next today) and its QR link. */
export async function collegeConfig(
  deps: PhoneCollegeDeps,
  tenantId: string,
  device: FleetDevice,
  now: number,
  timeZone: string,
  dashboardUrl: string,
  studentAccess: boolean,
) {
  const runs = (await deps.ensureRuns(tenantId, dayIn(now, timeZone), timeZone)).filter(
    (run) => run.deviceId === device.deviceId,
  );
  const live = runs.find((run) => run.status === 'live');
  const next = runs
    .filter((run) => run.status === 'scheduled' && run.scheduledEnd > now)
    .sort((a, b) => a.scheduledStart - b.scheduledStart)[0];
  const run = live ?? next;
  let link: string | undefined;
  if (studentAccess) {
    const secret = await deps.qrSecret(tenantId);
    const version = await deps.busQrVersion(tenantId, device.deviceId);
    const token = busToken(secret, tenantId, device.deviceId, version);
    await deps.putBusQr(busTokenHash(token), tenantId, device.deviceId, version);
    link = busLink(dashboardUrl, token);
  }
  return { run: run && phoneRun(run), busLink: link };
}

export async function handlePhoneCollege(
  deps: PhoneCollegeDeps,
  context: { tenantId: string; device: FleetDevice; now: number; modules: readonly string[] },
  event: APIGatewayProxyEventV2,
): Promise<ReturnType<typeof response> | undefined> {
  const match = event.rawPath.match(/^\/phone\/runs\/([^/]+)\/(start|end)$/);
  if (!match?.[1] || event.requestContext.http.method !== 'POST') return undefined;
  const { tenantId, device, now } = context;
  if (!context.modules.includes('collegeTransport'))
    return response(403, { message: 'feature not enabled for this organisation' });
  const run = await deps.getRun(tenantId, decodeURIComponent(match[1]));
  // A run of another bus is treated as not existing.
  if (!run || run.deviceId !== device.deviceId) return response(404, { message: 'run not found' });

  if (match[2] === 'start') {
    if (run.status === 'live') return response(200, phoneRun(run));
    if (run.status !== 'scheduled') return response(409, { message: `this run is ${run.status}` });
    const started: Run = { ...run, status: 'live', startedAt: now, autoStarted: false };
    if (!(await deps.startRun(tenantId, started)))
      return response(409, { message: 'this bus is already on another run' });
    await deps.scheduleRunCheck(tenantId, run.runId, now + 60_000);
    return response(200, phoneRun(started));
  }

  if (run.status !== 'live') return response(200, phoneRun(run));
  const ended: Run = { ...run, status: 'completed', endedAt: now, endReason: 'driver' };
  if (!(await deps.endRun(tenantId, ended)))
    return response(409, { message: 'this run changed meanwhile; refresh' });
  await deps.scheduleRunCheck(tenantId, run.runId, undefined);
  return response(200, phoneRun(ended));
}
