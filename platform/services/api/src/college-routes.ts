import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { randomUUID } from 'node:crypto';
import type { Membership, Student } from '@trackify/data';
import {
  dayIn,
  defaultCollegeRules,
  eveningFromMorning,
  isCalendarDay,
  isClock,
  lateMinutes,
  normalizeUsn,
  parseStudentsCsv,
  stopEtas,
  type BusRoute,
  type CollegeProfile,
  type Run,
  type Stop,
} from '@trackify/domain';
import { busLink, busToken, busTokenHash, pinHash } from './college-tokens';
import { InputError, isRecord, jsonObject, response } from './http';
import type { ModuleCheck } from './modules';
import { csv } from './reports';

/**
 * The transport office's college routes (module `collegeTransport`): setup, routes and stops,
 * students, today's runs and what can be done to a run, and bus QR codes (`studentAccess`).
 * Admins change setup; dispatchers run the day; viewers read. See
 * docs/industry-modules-plan.md, section 9.9.
 */

export interface CollegeData {
  getCollege(tenantId: string): Promise<CollegeProfile | undefined>;
  saveCollege(tenantId: string, college: CollegeProfile): Promise<void>;
  schedulePlanning(tenantId: string, dueAt: number): Promise<void>;
  listRoutes(tenantId: string): Promise<BusRoute[]>;
  getRoute(tenantId: string, routeId: string): Promise<BusRoute | undefined>;
  saveRoute(tenantId: string, route: BusRoute): Promise<void>;
  deleteRoute(tenantId: string, routeId: string): Promise<void>;
  listStudents(tenantId: string): Promise<Student[]>;
  getStudent(tenantId: string, studentId: string): Promise<Student | undefined>;
  findStudentByUsn(tenantId: string, usn: string): Promise<Student | undefined>;
  createStudent(student: Student): Promise<boolean>;
  updateStudent(
    tenantId: string,
    current: Student,
    changes: Partial<Student>,
  ): Promise<Student | undefined>;
  deleteStudent(tenantId: string, student: Student): Promise<void>;
  ensureRuns(tenantId: string, date: string, timeZone: string): Promise<Run[]>;
  getRun(tenantId: string, runId: string): Promise<Run | undefined>;
  updateRun(tenantId: string, runId: string, changes: Partial<Run>): Promise<Run | undefined>;
  endRun(tenantId: string, run: Run): Promise<boolean>;
  moveRun(tenantId: string, run: Run, fromDeviceId: string, toDeviceId: string): Promise<boolean>;
  disarmRun(tenantId: string, deviceId: string, runId: string): Promise<void>;
  scheduleRunCheck(tenantId: string, runId: string, dueAt: number | undefined): Promise<void>;
  qrSecret(tenantId: string): Promise<string>;
  busQrVersion(tenantId: string, deviceId: string): Promise<number>;
  setBusQrVersion(tenantId: string, deviceId: string, version: number): Promise<void>;
  putBusQr(hash: string, tenantId: string, deviceId: string, version: number): Promise<void>;
  deleteBusQr(hash: string): Promise<void>;
}

interface Vehicle {
  deviceId: string;
  name?: string;
  groupId?: string;
  activeRun?: unknown;
}

export interface CollegeFleet {
  listDevices(tenantId: string): Promise<Vehicle[]>;
  getDevice(tenantId: string, deviceId: string): Promise<Vehicle | undefined>;
  sees(membership: Membership, groupId: string | undefined): boolean;
  /** Latest position and when the phone was last heard. */
  deviceState(
    tenantId: string,
    deviceId: string,
  ): Promise<
    { latitude?: number; longitude?: number; lastSeenAt?: number; speedKmh?: number } | undefined
  >;
  timeZone(tenantId: string): Promise<string | undefined>;
}

const MAX_STOPS = 60;
const MAX_IMPORT = 3_000;

function string(value: unknown, name: string, max: number, required = false) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new InputError(`${name} is required`);
    return undefined;
  }
  if (typeof value !== 'string' || value.trim().length > max)
    throw new InputError(`${name} must be text up to ${max} characters`);
  return value.trim() || undefined;
}

function coordinate(value: unknown, name: string, limit: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > limit)
    throw new InputError(`${name} is not a valid coordinate`);
  return value;
}

function radius(value: unknown) {
  if (value === undefined) return 100;
  if (typeof value !== 'number' || value < 30 || value > 500)
    throw new InputError('radius must be 30 to 500 m');
  return Math.round(value);
}

function parseStops(value: unknown, name: string): Stop[] {
  if (!Array.isArray(value)) return [];
  if (value.length > MAX_STOPS) throw new InputError(`${name}: at most ${MAX_STOPS} stops`);
  const stops = value.map((raw, index) => {
    if (!isRecord(raw)) throw new InputError(`${name}: stop ${index + 1} is not valid`);
    if (!isClock(raw.time)) throw new InputError(`${name}: stop ${index + 1} needs a time (HH:MM)`);
    return {
      stopId:
        typeof raw.stopId === 'string' && /^[\w-]{1,40}$/.test(raw.stopId)
          ? raw.stopId
          : randomUUID().slice(0, 8),
      name: string(raw.name, 'stop name', 80, true)!,
      latitude: coordinate(raw.latitude, 'latitude', 90),
      longitude: coordinate(raw.longitude, 'longitude', 180),
      radiusM: radius(raw.radiusM),
      time: raw.time,
    };
  });
  for (let index = 1; index < stops.length; index++)
    if (stops[index]!.time < stops[index - 1]!.time)
      throw new InputError(`${name}: stop times must go forward (stop ${index + 1})`);
  return stops;
}

function parseCollege(body: Record<string, unknown>): CollegeProfile {
  const gate = isRecord(body.gate)
    ? {
        latitude: coordinate(body.gate.latitude, 'gate latitude', 90),
        longitude: coordinate(body.gate.longitude, 'gate longitude', 180),
        radiusM: radius(body.gate.radiusM),
      }
    : undefined;
  const workingDays = Array.isArray(body.workingDays)
    ? [
        ...new Set(
          body.workingDays.filter(
            (day): day is number => Number.isInteger(day) && day >= 0 && day <= 6,
          ),
        ),
      ]
    : [1, 2, 3, 4, 5, 6];
  const holidays = Array.isArray(body.holidays)
    ? [...new Set(body.holidays.filter(isCalendarDay))].sort().slice(-366)
    : [];
  if (!isClock(body.arrivalTime)) throw new InputError('arrivalTime must be HH:MM');
  const batches = Array.isArray(body.dismissalBatches) ? body.dismissalBatches : [];
  const dismissalBatches = batches.slice(0, 6).map((raw, index) => {
    if (!isRecord(raw) || !isClock(raw.time))
      throw new InputError('each dismissal batch needs a time');
    return {
      batchId:
        typeof raw.batchId === 'string' && /^[\w-]{1,20}$/.test(raw.batchId)
          ? raw.batchId
          : `b${index + 1}`,
      time: raw.time,
    };
  });
  const rules = isRecord(body.rules) ? body.rules : {};
  const bounded = (value: unknown, fallback: number, min: number, max: number) =>
    typeof value === 'number' && value >= min && value <= max ? Math.round(value) : fallback;
  return {
    name: string(body.name, 'name', 120, true)!,
    inChargeName: string(body.inChargeName, 'inChargeName', 80),
    inChargePhone: string(body.inChargePhone, 'inChargePhone', 20),
    emergencyPhone: string(body.emergencyPhone, 'emergencyPhone', 20),
    gate,
    workingDays,
    holidays,
    arrivalTime: body.arrivalTime,
    dismissalBatches,
    rules: {
      speedLimitKmh: bounded(rules.speedLimitKmh, defaultCollegeRules.speedLimitKmh, 10, 120),
      lateAfterMin: bounded(rules.lateAfterMin, defaultCollegeRules.lateAfterMin, 1, 60),
      arrivingSoonMin: bounded(rules.arrivingSoonMin, defaultCollegeRules.arrivingSoonMin, 1, 30),
      notStartedAfterMin: bounded(
        rules.notStartedAfterMin,
        defaultCollegeRules.notStartedAfterMin,
        1,
        60,
      ),
      deviationBufferM: bounded(
        rules.deviationBufferM,
        defaultCollegeRules.deviationBufferM,
        200,
        5_000,
      ),
    },
  };
}

function csvField(value: string | number | undefined) {
  const text = value === undefined ? '' : String(value);
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function createCollegeRoutes(
  data: CollegeData,
  fleet: CollegeFleet,
  modules: ModuleCheck,
  dashboardUrl: string,
  now: () => number = Date.now,
) {
  async function busQr(tenantId: string, deviceId: string) {
    const secret = await data.qrSecret(tenantId);
    const version = await data.busQrVersion(tenantId, deviceId);
    const token = busToken(secret, tenantId, deviceId, version);
    // Idempotent: the lookup always exists for the current version.
    await data.putBusQr(busTokenHash(token), tenantId, deviceId, version);
    return { link: busLink(dashboardUrl, token), version };
  }

  return async (
    event: APIGatewayProxyEventV2WithJWTAuthorizer,
    membership: Membership,
  ): Promise<ReturnType<typeof response> | ReturnType<typeof csv> | undefined> => {
    const method = event.requestContext.http.method;
    const path = decodeURIComponent(event.rawPath);
    const qrMatch = path.match(/^\/devices\/([^/]+)\/bus-qr(\/rotate)?$/);
    const ours =
      path === '/college' ||
      path.startsWith('/bus-routes') ||
      path.startsWith('/students') ||
      path === '/runs' ||
      path.startsWith('/runs/') ||
      qrMatch !== null;
    if (!ours) return undefined;
    const blocked = await modules.require(membership.tenantId, 'collegeTransport');
    if (blocked) return blocked;
    const { tenantId, role } = membership;
    const admin = role === 'admin';
    const dispatcher = role === 'admin' || role === 'dispatcher';
    const by = membership.email ?? membership.userId;
    const timeZone = (await fleet.timeZone(tenantId)) ?? 'Asia/Kolkata';
    const needAdmin = () => (admin ? undefined : response(403, { message: 'admin role required' }));

    // College setup
    if (path === '/college') {
      if (method === 'GET') return response(200, (await data.getCollege(tenantId)) ?? null);
      if (method === 'PUT') {
        const denied = needAdmin();
        if (denied) return denied;
        const college = parseCollege(jsonObject(event.body));
        await data.saveCollege(tenantId, college);
        // Plan today's and tomorrow's runs straight away, then every night.
        await data.schedulePlanning(tenantId, now());
        return response(200, college);
      }
    }

    // Routes and stops
    if (path === '/bus-routes') {
      if (method === 'GET') return response(200, { items: await data.listRoutes(tenantId) });
      if (method === 'POST') {
        const denied = needAdmin();
        if (denied) return denied;
        const route = await parseRoute(jsonObject(event.body), randomUUID().slice(0, 12));
        await data.saveRoute(tenantId, route);
        return response(201, route);
      }
    }
    const routeMatch = path.match(/^\/bus-routes\/([\w-]{1,40})(\/evening-from-morning)?$/);
    if (routeMatch?.[1]) {
      const current = await data.getRoute(tenantId, routeMatch[1]);
      if (!current) return response(404, { message: 'route not found' });
      if (method === 'GET' && !routeMatch[2]) return response(200, current);
      const denied = needAdmin();
      if (denied) return denied;
      if (method === 'POST' && routeMatch[2]) {
        const college = await data.getCollege(tenantId);
        if (!college?.dismissalBatches[0])
          throw new InputError('set the dismissal time in College setup first');
        const route = {
          ...current,
          evening: {
            ...current.evening,
            stops: eveningFromMorning(
              current.morning.stops,
              college.arrivalTime,
              college.dismissalBatches[0].time,
            ),
          },
        };
        await data.saveRoute(tenantId, route);
        return response(200, route);
      }
      if (method === 'PUT') {
        const route = await parseRoute(jsonObject(event.body), current.routeId);
        await data.saveRoute(tenantId, route);
        return response(200, route);
      }
      if (method === 'DELETE') {
        await data.deleteRoute(tenantId, current.routeId);
        return response(204, undefined);
      }
    }

    // Students
    if (path === '/students' && method === 'GET')
      return response(200, { items: (await data.listStudents(tenantId)).map(publicStudent) });
    if (path === '/students/export' && method === 'GET') {
      const [students, routes] = await Promise.all([
        data.listStudents(tenantId),
        data.listRoutes(tenantId),
      ]);
      const routeName = new Map(routes.map((route) => [route.routeId, route]));
      const header = [
        'Name',
        'USN',
        'Phone',
        'Route',
        'Stop',
        'Department',
        'Year',
        'Pass valid until',
        'Consent',
        'Opened',
      ];
      const rows = students.map((student) => {
        const route = student.morning ? routeName.get(student.morning.routeId) : undefined;
        const stop = route?.morning.stops.find((item) => item.stopId === student.morning?.stopId);
        return [
          student.name,
          student.usn,
          student.phone,
          route?.name,
          stop?.name,
          student.department,
          student.year,
          student.passValidUntil,
          student.consentAt ? 'Given' : 'Pending',
          student.lastOpenedAt
            ? new Date(student.lastOpenedAt).toISOString().slice(0, 10)
            : 'Not yet',
        ];
      });
      return csv(
        [header, ...rows].map((row) => row.map(csvField).join(',')).join('\r\n'),
        'students.csv',
      );
    }
    if (path === '/students' && method === 'POST') {
      const denied = needAdmin();
      if (denied) return denied;
      const student = await parseStudent(jsonObject(event.body));
      if (!(await data.createStudent(student)))
        return response(409, { message: `USN ${student.usn} is already on the list` });
      return response(201, publicStudent(student));
    }
    if (path === '/students/import' && method === 'POST') {
      const denied = needAdmin();
      if (denied) return denied;
      const body = jsonObject(event.body);
      if (typeof body.csv !== 'string' || body.csv.length > 2_000_000)
        throw new InputError('send the CSV text as csv (up to 2 MB)');
      const dryRun = event.queryStringParameters?.dryRun === 'true';
      const parsed = parseStudentsCsv(body.csv);
      if (parsed.rows.length > MAX_IMPORT)
        throw new InputError(`at most ${MAX_IMPORT} students per file`);
      const routes = await data.listRoutes(tenantId);
      const byName = new Map(routes.map((route) => [route.name.trim().toLowerCase(), route]));
      const errors = [...parsed.errors];
      const ready: Student[] = [];
      for (const row of parsed.rows) {
        const route = byName.get(row.route.trim().toLowerCase());
        const stop = route?.morning.stops.find(
          (item) => item.name.trim().toLowerCase() === row.stop.trim().toLowerCase(),
        );
        if (!route) errors.push({ line: row.line, message: `No route called "${row.route}"` });
        else if (!stop)
          errors.push({ line: row.line, message: `No stop "${row.stop}" on ${route.name}` });
        const eveningRoute = row.eveningRoute
          ? byName.get(row.eveningRoute.trim().toLowerCase())
          : undefined;
        const eveningStop = eveningRoute?.evening.stops.find(
          (item) => item.name.trim().toLowerCase() === row.eveningStop?.trim().toLowerCase(),
        );
        ready.push({
          studentId: randomUUID(),
          tenantId,
          name: row.name.slice(0, 120),
          usn: row.usn,
          phone: row.phone,
          department: row.department,
          year: row.year,
          passValidUntil:
            row.passValidUntil && isCalendarDay(row.passValidUntil)
              ? row.passValidUntil
              : undefined,
          // Students whose stop did not match are added without one, to fix on the Students page.
          morning: route && stop ? { routeId: route.routeId, stopId: stop.stopId } : undefined,
          evening:
            eveningRoute && eveningStop
              ? { routeId: eveningRoute.routeId, stopId: eveningStop.stopId, batchId: row.batch }
              : undefined,
          createdAt: now(),
        });
      }
      if (dryRun) return response(200, { ready: ready.length, errors });
      let added = 0;
      let existing = 0;
      for (const student of ready) {
        if (await data.createStudent(student)) added++;
        else existing++;
      }
      return response(200, { added, alreadyListed: existing, errors });
    }
    const studentMatch = path.match(/^\/students\/([0-9a-f-]{36})(\/pin)?$/);
    if (studentMatch?.[1]) {
      const current = await data.getStudent(tenantId, studentMatch[1]);
      if (!current) return response(404, { message: 'student not found' });
      const denied = needAdmin();
      if (denied) return denied;
      if (studentMatch[2] && method === 'POST') {
        const body = jsonObject(event.body);
        if (typeof body.pin !== 'string' || !/^\d{4}$/.test(body.pin))
          throw new InputError('pin must be 4 digits');
        await data.updateStudent(tenantId, current, {
          accessPinHash: pinHash(tenantId, current.studentId, body.pin),
        });
        return response(204, undefined);
      }
      if (method === 'PATCH') {
        const changes = await parseStudentChanges(jsonObject(event.body));
        const updated = await data.updateStudent(tenantId, current, changes);
        if (!updated) return response(409, { message: 'that USN is already on the list' });
        return response(200, publicStudent(updated));
      }
      if (method === 'DELETE') {
        await data.deleteStudent(tenantId, current);
        return response(204, undefined);
      }
    }

    // Runs
    if (path === '/runs' && method === 'GET') {
      const date = event.queryStringParameters?.date ?? dayIn(now(), timeZone);
      if (!isCalendarDay(date)) throw new InputError('date must be YYYY-MM-DD');
      const [runs, devices, students] = await Promise.all([
        data.ensureRuns(tenantId, date, timeZone),
        fleet.listDevices(tenantId),
        data.listStudents(tenantId),
      ]);
      const names = new Map(devices.map((device) => [device.deviceId, device.name]));
      const items = await Promise.all(runs.map((run) => withLive(run, names, students)));
      return response(200, { date, items });
    }
    const runMatch = path.match(/^\/runs\/([^/]+)(?:\/(spare|notice|cancel|end))?$/);
    if (runMatch?.[1]) {
      const run = await data.getRun(tenantId, runMatch[1]);
      if (!run) return response(404, { message: 'run not found' });
      const action = runMatch[2];
      if (!action && method === 'GET') {
        const [devices, students] = await Promise.all([
          fleet.listDevices(tenantId),
          data.listStudents(tenantId),
        ]);
        return response(
          200,
          await withLive(run, new Map(devices.map((d) => [d.deviceId, d.name])), students),
        );
      }
      if (method !== 'POST' || !action) return response(405, { message: 'method not allowed' });
      if (!dispatcher) return response(403, { message: 'dispatcher role required' });
      const body = jsonObject(event.body);
      if (action === 'notice') {
        const text = string(body.text, 'text', 200, true)!;
        const updated = await data.updateRun(tenantId, run.runId, {
          notices: [...run.notices, { text, at: now(), by }].slice(-10),
        });
        return response(200, updated);
      }
      if (action === 'cancel') {
        if (run.status === 'completed' || run.status === 'missed')
          throw new InputError('this run is already over');
        const reason = string(body.reason, 'reason', 200) ?? 'Cancelled by the transport office';
        if (run.status === 'live')
          await data.endRun(tenantId, {
            ...run,
            status: 'cancelled',
            endedAt: now(),
            endReason: 'office',
          });
        else if (run.deviceId) await data.disarmRun(tenantId, run.deviceId, run.runId);
        const updated = await data.updateRun(tenantId, run.runId, {
          status: 'cancelled',
          cancelReason: reason,
        });
        await data.scheduleRunCheck(tenantId, run.runId, undefined);
        return response(200, updated);
      }
      if (action === 'end') {
        if (run.status !== 'live') throw new InputError('only a live run can be ended');
        await data.endRun(tenantId, {
          ...run,
          status: 'completed',
          endedAt: now(),
          endReason: 'office',
        });
        await data.scheduleRunCheck(tenantId, run.runId, undefined);
        return response(200, await data.getRun(tenantId, run.runId));
      }
      // spare
      const toDeviceId = string(body.deviceId, 'deviceId', 64, true)!;
      if (toDeviceId === run.deviceId) throw new InputError('that is already the run’s bus');
      const spare = await fleet.getDevice(tenantId, toDeviceId);
      if (!spare) return response(404, { message: 'spare bus not found' });
      if (spare.activeRun)
        return response(409, { message: 'that bus is on another run right now' });
      const state = await fleet.deviceState(tenantId, toDeviceId);
      const silent = !state?.lastSeenAt || now() - state.lastSeenAt > 10 * 60_000;
      if (silent && body.force !== true)
        return response(409, {
          message: 'the spare bus phone has not reported in 10 minutes',
          canForce: true,
        });
      if (run.status === 'live' && run.deviceId) {
        if (!(await data.moveRun(tenantId, run, run.deviceId, toDeviceId)))
          return response(409, { message: 'the run changed meanwhile; refresh' });
      } else {
        if (run.deviceId) await data.disarmRun(tenantId, run.deviceId, run.runId);
        await data.updateRun(tenantId, run.runId, { deviceId: toDeviceId });
      }
      return response(200, await data.getRun(tenantId, run.runId));
    }

    // Bus QR codes (studentAccess)
    if (qrMatch?.[1]) {
      const blockedQr = await modules.require(tenantId, 'studentAccess');
      if (blockedQr) return blockedQr;
      const device = await fleet.getDevice(tenantId, qrMatch[1]);
      if (!device || !fleet.sees(membership, device.groupId))
        return response(404, { message: 'device not found' });
      if (!qrMatch[2] && method === 'GET')
        return response(200, await busQr(tenantId, device.deviceId));
      if (qrMatch[2] && method === 'POST') {
        const denied = needAdmin();
        if (denied) return denied;
        const secret = await data.qrSecret(tenantId);
        const version = await data.busQrVersion(tenantId, device.deviceId);
        // The old poster stops working; students already signed in are not affected.
        await data.deleteBusQr(busTokenHash(busToken(secret, tenantId, device.deviceId, version)));
        await data.setBusQrVersion(tenantId, device.deviceId, version + 1);
        return response(200, await busQr(tenantId, device.deviceId));
      }
    }

    return response(404, { message: 'route not found' });

    async function parseRoute(body: Record<string, unknown>, routeId: string): Promise<BusRoute> {
      const deviceId = string(body.deviceId, 'deviceId', 64);
      if (deviceId && !(await fleet.getDevice(tenantId, deviceId)))
        throw new InputError('that bus is not in your account');
      const evening = isRecord(body.evening) ? body.evening : {};
      return {
        routeId,
        name: string(body.name, 'name', 80, true)!,
        deviceId,
        morning: { stops: parseStops(isRecord(body.morning) ? body.morning.stops : [], 'Morning') },
        evening: {
          batchIds: Array.isArray(evening.batchIds)
            ? evening.batchIds.filter((id): id is string => typeof id === 'string').slice(0, 6)
            : [],
          stops: parseStops(evening.stops, 'Evening'),
        },
        active: body.active !== false,
      };
    }

    async function parseStudent(body: Record<string, unknown>): Promise<Student> {
      const usn = normalizeUsn(string(body.usn, 'usn', 20, true)!);
      if (usn.length < 4) throw new InputError('usn is too short');
      return {
        studentId: randomUUID(),
        tenantId,
        name: string(body.name, 'name', 120, true)!,
        usn,
        phone: string(body.phone, 'phone', 20)?.replace(/[^\d+]/g, ''),
        department: string(body.department, 'department', 40),
        year: string(body.year, 'year', 10),
        passValidUntil: isCalendarDay(body.passValidUntil) ? body.passValidUntil : undefined,
        ...(await assignment(body)),
        createdAt: now(),
      };
    }

    async function parseStudentChanges(body: Record<string, unknown>): Promise<Partial<Student>> {
      const changes: Partial<Student> = {};
      if (body.name !== undefined) changes.name = string(body.name, 'name', 120, true)!;
      if (body.usn !== undefined) changes.usn = normalizeUsn(string(body.usn, 'usn', 20, true)!);
      if (body.phone !== undefined)
        changes.phone = string(body.phone, 'phone', 20)?.replace(/[^\d+]/g, '');
      if (body.department !== undefined)
        changes.department = string(body.department, 'department', 40);
      if (body.year !== undefined) changes.year = string(body.year, 'year', 10);
      if (body.passValidUntil !== undefined)
        changes.passValidUntil = isCalendarDay(body.passValidUntil)
          ? body.passValidUntil
          : undefined;
      if (body.morning !== undefined || body.evening !== undefined)
        Object.assign(changes, await assignment(body));
      return changes;
    }

    async function assignment(body: Record<string, unknown>) {
      const result: Pick<Student, 'morning' | 'evening'> = {};
      for (const shift of ['morning', 'evening'] as const) {
        const value = body[shift];
        if (!isRecord(value)) continue;
        const route =
          typeof value.routeId === 'string'
            ? await data.getRoute(tenantId, value.routeId)
            : undefined;
        if (!route) throw new InputError(`${shift}: route not found`);
        const stops = shift === 'morning' ? route.morning.stops : route.evening.stops;
        if (!stops.some((stop) => stop.stopId === value.stopId))
          throw new InputError(`${shift}: stop not on that route`);
        result[shift] = {
          routeId: route.routeId,
          stopId: String(value.stopId),
          ...(shift === 'evening' &&
            typeof value.batchId === 'string' && { batchId: value.batchId }),
        };
      }
      return result;
    }

    async function withLive(run: Run, names: Map<string, string | undefined>, students: Student[]) {
      const state =
        run.deviceId && run.status === 'live'
          ? await fleet.deviceState(tenantId, run.deviceId)
          : undefined;
      const bus =
        state?.latitude !== undefined && state.longitude !== undefined
          ? { latitude: state.latitude, longitude: state.longitude }
          : undefined;
      const etas = stopEtas(run, now(), bus);
      const isEvening = run.shift.startsWith('evening');
      const riders = students.filter((student) =>
        isEvening
          ? (student.evening?.routeId ?? student.morning?.routeId) === run.routeId
          : student.morning?.routeId === run.routeId,
      ).length;
      return {
        ...run,
        busName: run.deviceId ? names.get(run.deviceId) : undefined,
        riders,
        lateMin: lateMinutes(run),
        etas,
        bus: bus && { ...bus, updatedAt: state?.lastSeenAt, speedKmh: state?.speedKmh },
      };
    }
  };
}

/** Never sends hashes of tokens or PINs to the dashboard. */
function publicStudent(student: Student) {
  const copy: Partial<Student> & { hasPin?: boolean } = {
    ...student,
    hasPin: Boolean(student.accessPinHash),
  };
  delete copy.accessPinHash;
  delete copy.tokenHashes;
  return copy;
}
