import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import {
  createDocumentClient,
  DynamoActivityStore,
  DynamoCollegeStore,
  DynamoFleetStore,
  tokenHash,
  type Student,
} from '@trackify/data';
import {
  addDays,
  dayIn,
  effectiveModules,
  lateMinutes,
  phoneLast4,
  shiftBatch,
  stopEtas,
  studentCanSee,
  STUDENT_AFTER_MS,
  RUN_TIMEOUT_MS,
  type BusRoute,
  type CollegeProfile,
  type Run,
} from '@trackify/domain';
import {
  busTokenHash,
  newStudentToken,
  pinHash,
  readViewKey,
  viewKey,
  viewKeyTenant,
} from './college-tokens';
import { InputError, jsonObject, requiredEnv, response } from './http';

/**
 * The public student page's API (module `studentAccess`), on its own capped Lambda behind
 * CloudFront so a flood can never take capacity from tracking. Students open a bus QR, sign in once
 * with their USN and the last 4 digits of their phone, and then see their own bus during their own
 * run times. Nothing here ever returns other students or phone numbers. See
 * docs/industry-modules-plan.md, sections 9.7 and 11.2.
 */

export interface StudentApiDeps {
  getBusQr(hash: string): Promise<{ tenantId: string; deviceId: string } | undefined>;
  getCollege(tenantId: string): Promise<CollegeProfile | undefined>;
  getRoute(tenantId: string, routeId: string): Promise<BusRoute | undefined>;
  findStudentByUsn(tenantId: string, usn: string): Promise<Student | undefined>;
  getStudent(tenantId: string, studentId: string): Promise<Student | undefined>;
  updateStudent(tenantId: string, current: Student, changes: Partial<Student>): Promise<unknown>;
  putToken(hash: string, tenantId: string, studentId: string, expiresAtMs: number): Promise<void>;
  getToken(hash: string): Promise<{ tenantId: string; studentId: string } | undefined>;
  deleteToken(hash: string): Promise<void>;
  countAttempt(key: string, windowSeconds: number): Promise<number>;
  attempts(key: string): Promise<number>;
  clearAttempts(key: string): Promise<void>;
  ensureRuns(tenantId: string, date: string, timeZone: string): Promise<Run[]>;
  getRun(tenantId: string, runId: string): Promise<Run | undefined>;
  updateRun(tenantId: string, runId: string, changes: Partial<Run>): Promise<unknown>;
  qrSecret(tenantId: string): Promise<string>;
  organisation(
    tenantId: string,
  ): Promise<
    | { name?: string; timeZone?: string; industries?: string[]; moduleOverrides?: object }
    | undefined
  >;
  device(
    tenantId: string,
    deviceId: string,
  ): Promise<{ name?: string; driverId?: string } | undefined>;
  driverName(tenantId: string, driverId: string): Promise<string | undefined>;
  busState(
    tenantId: string,
    deviceId: string,
  ): Promise<
    { latitude?: number; longitude?: number; lastSeenAt?: number; speedKmh?: number } | undefined
  >;
  now(): number;
}

/** Failed sign-ins: per USN and per network address, in a 15-minute window. */
export const MAX_USN_TRIES = 5;
export const MAX_IP_TRIES = 20;
const TRY_WINDOW_S = 15 * 60;
const TOKEN_DAYS = 180;
const MAX_TOKENS = 3;
export const CONSENT_VERSION = '2026-12-v1';
/** "Opened" is recorded at most this often, so polling does not write every time. */
const OPENED_EVERY_MS = 10 * 60_000;

const tooMany = () =>
  response(429, {
    message: 'Too many tries. Try again in 15 minutes or contact the transport office.',
  });
const noMatch = () => response(401, { message: 'The USN or the digits do not match.' });

function cached(body: unknown, seconds: number) {
  return {
    statusCode: 200,
    headers: {
      'content-type': 'application/json',
      'cache-control': `public, max-age=${seconds}`,
    },
    body: JSON.stringify(body),
  };
}

function clientAddress(event: APIGatewayProxyEventV2) {
  // Behind CloudFront the viewer's address is in this header ("ip:port").
  const viewer = event.headers['cloudfront-viewer-address'];
  if (viewer) return viewer.replace(/:\d+$/, '');
  return event.requestContext.http.sourceIp ?? 'unknown';
}

/** Whether a run is one this student rides, and their stop on it. */
export function studentStop(student: Student, run: Run, college: CollegeProfile | undefined) {
  if (run.shift === 'morning') {
    if (student.morning?.routeId !== run.routeId) return undefined;
    const index = run.stops.findIndex((stop) => stop.stopId === student.morning?.stopId);
    return index >= 0 ? index : undefined;
  }
  const routeId = student.evening?.routeId ?? student.morning?.routeId;
  if (routeId !== run.routeId) return undefined;
  const batch = student.evening?.batchId ?? college?.dismissalBatches[0]?.batchId;
  if (batch && shiftBatch(run.shift) !== batch) return undefined;
  const wanted =
    student.evening?.stopId ?? (student.morning ? `${student.morning.stopId}-e` : undefined);
  const index = run.stops.findIndex((stop) => stop.stopId === wanted);
  return index >= 0 ? index : undefined;
}

export function createStudentApi(deps: StudentApiDeps) {
  async function signedIn(event: APIGatewayProxyEventV2) {
    const token = event.headers['x-student-token'];
    if (!token || token.length < 20 || token.length > 100) return undefined;
    const hash = tokenHash(token);
    const found = await deps.getToken(hash);
    if (!found) return undefined;
    const student = await deps.getStudent(found.tenantId, found.studentId);
    if (!student) return undefined;
    const organisation = await deps.organisation(found.tenantId);
    if (!effectiveModules(organisation ?? {}).includes('studentAccess')) return undefined;
    return { student, hash, organisation, tenantId: found.tenantId };
  }

  return async (event: APIGatewayProxyEventV2) => {
    try {
      const method = event.requestContext.http.method;
      const path = event.rawPath;
      const now = deps.now();

      const busMatch = path.match(/^\/p\/bus\/([\w-]{20,64})(\/verify)?$/);
      if (busMatch?.[1]) {
        const qr = await deps.getBusQr(busTokenHash(busMatch[1]));
        const organisation = qr && (await deps.organisation(qr.tenantId));
        if (!qr || !effectiveModules(organisation ?? {}).includes('studentAccess'))
          return response(404, {
            message: 'This QR code is not active. Ask the transport office.',
          });
        const college = await deps.getCollege(qr.tenantId);
        if (!busMatch[2] && method === 'GET') {
          const bus = await deps.device(qr.tenantId, qr.deviceId);
          return cached({ college: college?.name ?? organisation?.name, bus: bus?.name }, 300);
        }
        if (!busMatch[2] || method !== 'POST')
          return response(405, { message: 'method not allowed' });

        const body = jsonObject(event.body);
        const usn =
          typeof body.usn === 'string' ? body.usn.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
        const digits = typeof body.digits === 'string' ? body.digits.replace(/\D/g, '') : '';
        if (usn.length < 4 || usn.length > 20 || digits.length !== 4)
          throw new InputError('Enter your USN and the last 4 digits of your phone.');
        const ipKey = `ip:${clientAddress(event)}`;
        const usnKey = `usn:${qr.tenantId}:${usn}`;
        if (
          (await deps.attempts(usnKey)) >= MAX_USN_TRIES ||
          (await deps.attempts(ipKey)) >= MAX_IP_TRIES
        )
          return tooMany();
        const student = await deps.findStudentByUsn(qr.tenantId, usn);
        const matches =
          student !== undefined &&
          (phoneLast4(student.phone) === digits ||
            (student.accessPinHash !== undefined &&
              student.accessPinHash === pinHash(qr.tenantId, student.studentId, digits)));
        if (!student || !matches) {
          await deps.countAttempt(usnKey, TRY_WINDOW_S);
          await deps.countAttempt(ipKey, TRY_WINDOW_S);
          // The same answer whether or not the USN exists, so nobody can find out which do.
          return noMatch();
        }
        const timeZone = organisation?.timeZone ?? 'Asia/Kolkata';
        const today = dayIn(now, timeZone);
        if (student.passValidUntil && student.passValidUntil < today)
          return response(403, {
            message: 'Your transport pass has ended. Ask the transport office.',
          });
        if (!student.morning && !student.evening)
          return response(403, { message: 'You have no stop yet. Ask the transport office.' });
        await deps.clearAttempts(usnKey);
        const changes: Partial<Student> = {};
        if (!student.consentAt) {
          if (body.consent !== true)
            return response(200, {
              needsConsent: true,
              firstName: student.name.split(' ')[0],
              college: college?.name ?? organisation?.name,
              consentVersion: CONSENT_VERSION,
            });
          changes.consentAt = now;
          changes.consentVersion = CONSENT_VERSION;
        }
        const token = newStudentToken();
        const hash = tokenHash(token);
        const passEnd = student.passValidUntil
          ? Date.parse(`${addDays(student.passValidUntil, 1)}T00:00:00Z`)
          : Infinity;
        const expiresAt = Math.min(now + TOKEN_DAYS * 86_400_000, passEnd);
        await deps.putToken(hash, qr.tenantId, student.studentId, expiresAt);
        const hashes = [...(student.tokenHashes ?? []), hash];
        // A fourth device signs the oldest one out.
        for (const old of hashes.slice(0, Math.max(0, hashes.length - MAX_TOKENS)))
          await deps.deleteToken(old);
        changes.tokenHashes = hashes.slice(-MAX_TOKENS);
        changes.firstOpenedAt = student.firstOpenedAt ?? now;
        changes.lastOpenedAt = now;
        await deps.updateStudent(qr.tenantId, student, changes);
        return response(200, { token, expiresAt });
      }

      const liveMatch = path.match(/^\/p\/live\/([\w.-]{20,300})$/);
      if (liveMatch?.[1] && method === 'GET') {
        const tenantId = viewKeyTenant(liveMatch[1]);
        if (!tenantId) return response(404, { message: 'not found' });
        const key = readViewKey(await deps.qrSecret(tenantId), liveMatch[1], now);
        if (!key) return response(404, { message: 'This link has ended. Open the page again.' });
        const run = await deps.getRun(key.tenantId, key.runId);
        if (!run || !studentCanSee(run, now)) return cached({ status: 'ended' }, 30);
        const state =
          run.deviceId && run.status === 'live'
            ? await deps.busState(key.tenantId, run.deviceId)
            : undefined;
        const bus =
          state?.latitude !== undefined && state.longitude !== undefined
            ? { latitude: state.latitude, longitude: state.longitude }
            : undefined;
        const etas = stopEtas(run, now, bus);
        return cached(
          {
            status: run.status,
            routeName: run.routeName,
            lateMin: lateMinutes(run),
            stops: run.stops.map((stop, index) => ({
              name: stop.name,
              state: stop.state,
              plannedAt: stop.plannedAt,
              arrivedAt: stop.arrivedAt,
              leftAt: stop.leftAt,
              eta: etas[index],
            })),
            bus: bus && { ...bus, updatedAt: state?.lastSeenAt, speedKmh: state?.speedKmh },
            notices: run.notices.map(({ text, at }) => ({ text, at })),
            endedAt: run.endedAt,
          },
          5,
        );
      }

      const session = await signedIn(event);
      if (path.startsWith('/p/') && !session)
        return response(401, { message: 'Please sign in again.' });
      if (!session) return response(404, { message: 'route not found' });
      const { student, tenantId, organisation } = session;
      const timeZone = organisation?.timeZone ?? 'Asia/Kolkata';

      if (method === 'POST' && path === '/p/logout') {
        await deps.deleteToken(session.hash);
        await deps.updateStudent(tenantId, student, {
          tokenHashes: (student.tokenHashes ?? []).filter((hash) => hash !== session.hash),
        });
        return response(204, undefined);
      }

      if (method === 'GET' && path === '/p/me') {
        const college = await deps.getCollege(tenantId);
        const today = dayIn(now, timeZone);
        if (student.passValidUntil && student.passValidUntil < today)
          return response(403, { message: 'Your transport pass has ended.' });
        if (!student.lastOpenedAt || now - student.lastOpenedAt > OPENED_EVERY_MS)
          await deps.updateStudent(tenantId, student, { lastOpenedAt: now });
        const secret = await deps.qrSecret(tenantId);
        const describe = async (run: Run) => {
          const stopIndex = studentStop(student, run, college);
          if (stopIndex === undefined) return undefined;
          const bus = run.deviceId ? await deps.device(tenantId, run.deviceId) : undefined;
          const driver = bus?.driverId ? await deps.driverName(tenantId, bus.driverId) : undefined;
          const visible = studentCanSee(run, now);
          const end = (run.endedAt ?? run.scheduledEnd + RUN_TIMEOUT_MS) + STUDENT_AFTER_MS;
          return {
            runId: run.runId,
            shift: run.shift,
            routeName: run.routeName,
            status: run.status,
            scheduledStart: run.scheduledStart,
            scheduledEnd: run.scheduledEnd,
            stopIndex,
            stopName: run.stops[stopIndex]?.name,
            stopPlannedAt: run.stops[stopIndex]?.plannedAt,
            busName: bus?.name,
            driverName: driver,
            notices: run.notices.map(({ text, at }) => ({ text, at })),
            cancelReason: run.cancelReason,
            absent: run.absentStudentIds.includes(student.studentId),
            viewKey: visible ? viewKey(secret, tenantId, run.runId, end) : undefined,
          };
        };
        const runs = (
          await Promise.all((await deps.ensureRuns(tenantId, today, timeZone)).map(describe))
        ).filter((run) => run !== undefined);
        const later = runs.some((run) => run.scheduledEnd > now && run.status !== 'cancelled');
        const tomorrow = later
          ? []
          : (
              await Promise.all(
                (await deps.ensureRuns(tenantId, addDays(today, 1), timeZone)).map(describe),
              )
            ).filter((run) => run !== undefined);
        return response(200, {
          firstName: student.name.split(' ')[0],
          college: college?.name ?? organisation?.name,
          officePhone: college?.inChargePhone,
          arrivingSoonMin: college?.rules.arrivingSoonMin ?? 5,
          runs,
          next: tomorrow[0],
        });
      }

      const absentMatch = path.match(/^\/p\/runs\/([^/]+)\/absent$/);
      if (method === 'POST' && absentMatch?.[1]) {
        const run = await deps.getRun(tenantId, decodeURIComponent(absentMatch[1]));
        const college = await deps.getCollege(tenantId);
        if (!run || studentStop(student, run, college) === undefined)
          return response(404, { message: 'run not found' });
        if (run.status === 'completed' || run.status === 'cancelled' || run.status === 'missed')
          return response(409, { message: 'this run is over' });
        if (!run.absentStudentIds.includes(student.studentId))
          await deps.updateRun(tenantId, run.runId, {
            absentStudentIds: [...run.absentStudentIds, student.studentId],
          });
        return response(204, undefined);
      }

      return response(404, { message: 'route not found' });
    } catch (error) {
      if (error instanceof InputError) return response(400, { message: error.message });
      console.error('student api failed', error);
      return response(503, { message: 'Temporarily unavailable. Try again in a minute.' });
    }
  };
}

function depsFromEnvironment(): StudentApiDeps {
  const client = createDocumentClient();
  const core = requiredEnv('CORE_TABLE');
  const college = new DynamoCollegeStore(client, core);
  const activity = new DynamoActivityStore(client, core);
  const fleet = new DynamoFleetStore(client, core, requiredEnv('DEVICE_STATE_TABLE'), 'unused');
  return {
    getBusQr: (hash) => college.getBusQr(hash),
    getCollege: (tenantId) => college.getCollege(tenantId),
    getRoute: (tenantId, routeId) => college.getRoute(tenantId, routeId),
    findStudentByUsn: (tenantId, usn) => college.findStudentByUsn(tenantId, usn),
    getStudent: (tenantId, studentId) => college.getStudent(tenantId, studentId),
    updateStudent: (tenantId, current, changes) =>
      college.updateStudent(tenantId, current, changes),
    putToken: (hash, tenantId, studentId, expiresAt) =>
      college.putToken(hash, tenantId, studentId, expiresAt),
    getToken: (hash) => college.getToken(hash),
    deleteToken: (hash) => college.deleteToken(hash),
    countAttempt: (key, window) => college.countAttempt(key, window),
    attempts: (key) => college.attempts(key),
    clearAttempts: (key) => college.clearAttempts(key),
    ensureRuns: (tenantId, date, timeZone) => college.ensureRuns(tenantId, date, timeZone),
    getRun: (tenantId, runId) => college.getRun(tenantId, runId),
    updateRun: (tenantId, runId, changes) => college.updateRun(tenantId, runId, changes),
    qrSecret: (tenantId) => college.qrSecret(tenantId),
    organisation: (tenantId) => activity.organisation(tenantId),
    device: (tenantId, deviceId) => fleet.getDevice(tenantId, deviceId),
    driverName: async (tenantId, driverId) => (await fleet.getDriver(tenantId, driverId))?.name,
    busState: async (tenantId, deviceId) => await fleet.deviceState(tenantId, deviceId),
    now: () => Date.now(),
  };
}

let api: ReturnType<typeof createStudentApi> | undefined;
export const handler = (event: APIGatewayProxyEventV2) =>
  (api ??= createStudentApi(depsFromEnvironment()))(event);
