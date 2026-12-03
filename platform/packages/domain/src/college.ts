/**
 * College transport (modules `collegeTransport` and `studentAccess`): routes and stops, daily runs,
 * automatic stop detection, ETAs and what students may see. Plain TypeScript with no zod, so the
 * dashboard and student page can import it. See docs/industry-modules-plan.md, section 9.
 */
import { addDays, dayIn, zonedTime } from './documents';

export interface Stop {
  stopId: string;
  name: string;
  latitude: number;
  longitude: number;
  radiusM: number;
  /** Planned time, HH:MM in the college's time zone. */
  time: string;
}

export interface CollegeRules {
  speedLimitKmh: number;
  lateAfterMin: number;
  arrivingSoonMin: number;
  notStartedAfterMin: number;
  deviationBufferM: number;
}

export interface CollegeProfile {
  name: string;
  inChargeName?: string;
  inChargePhone?: string;
  emergencyPhone?: string;
  gate?: { latitude: number; longitude: number; radiusM: number };
  /** 0 = Sunday … 6 = Saturday. */
  workingDays: number[];
  /** YYYY-MM-DD */
  holidays: string[];
  /** Buses reach campus by, HH:MM. */
  arrivalTime: string;
  dismissalBatches: Array<{ batchId: string; time: string }>;
  rules: CollegeRules;
}

export const defaultCollegeRules: CollegeRules = {
  speedLimitKmh: 40,
  lateAfterMin: 5,
  arrivingSoonMin: 5,
  notStartedAfterMin: 10,
  deviationBufferM: 1_000,
};

export interface BusRoute {
  routeId: string;
  name: string;
  /** The bus (vehicle) that runs it; routes without one get no runs. */
  deviceId?: string;
  morning: { stops: Stop[] };
  /** Evening runs, one per batch; stops usually the morning ones reversed. */
  evening: { batchIds: string[]; stops: Stop[] };
  active: boolean;
}

export type RunStatus = 'scheduled' | 'live' | 'completed' | 'cancelled' | 'missed';
export type StopState = 'pending' | 'arrived' | 'left' | 'skipped';

export interface RunStop extends Stop {
  plannedAt: number;
  state: StopState;
  arrivedAt?: number;
  leftAt?: number;
  /** Times worked out from a gap in GPS rather than seen directly. */
  estimated?: boolean;
}

export interface Run {
  runId: string;
  routeId: string;
  routeName: string;
  date: string;
  /** "morning" or "evening:<batchId>". */
  shift: string;
  deviceId?: string;
  status: RunStatus;
  scheduledStart: number;
  scheduledEnd: number;
  stops: RunStop[];
  /** Morning runs end at the campus gate; evening runs at the last stop. */
  gate?: { latitude: number; longitude: number; radiusM: number };
  startedAt?: number;
  endedAt?: number;
  endReason?: 'gate' | 'lastStop' | 'driver' | 'timeout' | 'office';
  autoStarted?: boolean;
  absentStudentIds: string[];
  notices: Array<{ text: string; at: number; by: string }>;
  cancelReason?: string;
  /** When the bus first went beyond the deviation buffer; cleared when back. */
  offRouteSince?: number;
  deviationAlerted?: boolean;
  lastFixTime?: number;
  lastLatitude?: number;
  lastLongitude?: number;
  /** Highest lateness already alerted, so each level alerts once. */
  lateAlertedMin?: number;
  /** Copied from the college rules when the run starts, so processing needs no extra read. */
  deviationBufferM?: number;
  lateAfterMin?: number;
  /** An armed run: when the bus was seen inside its first stop. */
  atFirstStopAt?: number;
}

const MINUTE = 60_000;

export function isClock(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/** The instant an HH:MM happens on a day in the college's time zone. */
export function clockOn(day: string, time: string, timeZone = 'Asia/Kolkata') {
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  return zonedTime(day, hour, timeZone, minute);
}

export function shiftBatch(shift: string) {
  return shift.startsWith('evening:') ? shift.slice('evening:'.length) : undefined;
}

export function runIdFor(date: string, shift: string, routeId: string) {
  return `${date}#${shift}#${routeId}`;
}

/** Runs for a day: one per active route with a bus, per shift, on working days only. */
export function plannedRuns(
  college: CollegeProfile,
  routes: readonly BusRoute[],
  date: string,
  timeZone = 'Asia/Kolkata',
): Run[] {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  if (!college.workingDays.includes(weekday) || college.holidays.includes(date)) return [];
  const runs: Run[] = [];
  for (const route of routes) {
    if (!route.active || !route.deviceId) continue;
    const base = {
      routeId: route.routeId,
      routeName: route.name,
      date,
      deviceId: route.deviceId,
      status: 'scheduled' as const,
      absentStudentIds: [],
      notices: [],
    };
    const toRunStops = (stops: Stop[], shiftOffset = 0) =>
      stops.map((stop) => ({
        ...stop,
        plannedAt: clockOn(date, stop.time, timeZone) + shiftOffset,
        state: 'pending' as const,
      }));
    if (route.morning.stops.length) {
      const stops = toRunStops(route.morning.stops);
      runs.push({
        ...base,
        runId: runIdFor(date, 'morning', route.routeId),
        shift: 'morning',
        stops,
        gate: college.gate,
        scheduledStart: stops[0]!.plannedAt,
        scheduledEnd: Math.max(
          clockOn(date, college.arrivalTime, timeZone),
          stops.at(-1)!.plannedAt,
        ),
      });
    }
    if (route.evening.stops.length)
      for (const batch of college.dismissalBatches) {
        if (route.evening.batchIds.length && !route.evening.batchIds.includes(batch.batchId))
          continue;
        // Evening stop times are for the first batch; later batches shift by the difference.
        const firstBatch = college.dismissalBatches[0]!;
        const offset =
          clockOn(date, batch.time, timeZone) - clockOn(date, firstBatch.time, timeZone);
        const stops = toRunStops(route.evening.stops, offset);
        const shift = `evening:${batch.batchId}`;
        runs.push({
          ...base,
          runId: runIdFor(date, shift, route.routeId),
          shift,
          stops,
          scheduledStart: clockOn(date, batch.time, timeZone),
          scheduledEnd: stops.at(-1)!.plannedAt,
        });
      }
  }
  return runs;
}

/** Evening stops from the morning ones: reversed, timed from the dismissal. */
export function eveningFromMorning(
  morning: readonly Stop[],
  arrivalTime: string,
  dismissal: string,
) {
  const minutes = (time: string) => {
    const [hour, minute] = time.split(':').map(Number) as [number, number];
    return hour * 60 + minute;
  };
  const clock = (total: number) => {
    const wrapped = ((total % 1440) + 1440) % 1440;
    return `${String(Math.floor(wrapped / 60)).padStart(2, '0')}:${String(wrapped % 60).padStart(2, '0')}`;
  };
  const arrival = minutes(arrivalTime);
  const leave = minutes(dismissal);
  return [...morning].reverse().map((stop) => ({
    ...stop,
    stopId: `${stop.stopId}-e`,
    time: clock(leave + Math.max(0, arrival - minutes(stop.time))),
  }));
}

const EARTH_M = 6_371_000;
const rad = (degrees: number) => (degrees * Math.PI) / 180;

export function metresBetween(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
) {
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Shortest distance from a point to the segment a→b, in metres (flat-earth, fine for a city). */
export function metresToSegment(
  point: { latitude: number; longitude: number },
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
) {
  const scale = Math.cos(rad(point.latitude)) * 111_320;
  const ax = a.longitude * scale;
  const ay = a.latitude * 110_574;
  const bx = b.longitude * scale;
  const by = b.latitude * 110_574;
  const px = point.longitude * scale;
  const py = point.latitude * 110_574;
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length));
  return { metres: Math.hypot(px - (ax + t * dx), py - (ay + t * dy)), t };
}

export interface RunFix {
  fixTime: number;
  latitude: number;
  longitude: number;
  accuracyM?: number;
}

export type RunEvent =
  | { type: 'arrived' | 'left' | 'skipped'; stopIndex: number }
  | { type: 'ended'; reason: 'gate' | 'lastStop' }
  | { type: 'offRoute' };

const inside = (fix: RunFix, zone: { latitude: number; longitude: number; radiusM: number }) =>
  metresBetween(fix, zone) <= zone.radiusM + Math.min(fix.accuracyM ?? 0, 50);

/** Off the route for this long (beyond the buffer) raises one alert per run. */
export const OFF_ROUTE_MS = 2 * MINUTE;

/**
 * Moves a live run on with one accepted position: stops arrived, left, passed during a GPS gap
 * (estimated) or skipped; the end at the campus gate or the last stop; and leaving the route.
 * Pure: returns the new run and what happened, for alerts.
 */
export function advanceRun(
  run: Run,
  fix: RunFix,
  deviationBufferM = defaultCollegeRules.deviationBufferM,
): { run: Run; events: RunEvent[] } {
  if (run.status !== 'live' || (run.lastFixTime !== undefined && fix.fixTime <= run.lastFixTime))
    return { run, events: [] };
  const events: RunEvent[] = [];
  const stops = run.stops.map((stop) => ({ ...stop }));
  const previous =
    run.lastLatitude !== undefined &&
    run.lastLongitude !== undefined &&
    run.lastFixTime !== undefined
      ? { latitude: run.lastLatitude, longitude: run.lastLongitude, fixTime: run.lastFixTime }
      : undefined;

  // Leaving the stop the bus is at.
  const atIndex = stops.findIndex((stop) => stop.state === 'arrived');
  if (atIndex >= 0 && !inside(fix, stops[atIndex]!)) {
    stops[atIndex]!.state = 'left';
    stops[atIndex]!.leftAt = fix.fixTime;
    events.push({ type: 'left', stopIndex: atIndex });
  }

  const firstPending = stops.findIndex((stop) => stop.state === 'pending');
  if (firstPending >= 0 && stops.every((stop) => stop.state !== 'arrived')) {
    const reached = stops.findIndex(
      (stop, index) => index >= firstPending && stop.state === 'pending' && inside(fix, stop),
    );
    const until = reached >= 0 ? reached : stops.length;
    // Stops before the one reached (or all pending, during a gap): passed on the way or skipped.
    for (let index = firstPending; index < until; index++) {
      const stop = stops[index]!;
      const passed =
        previous !== undefined &&
        metresToSegment(stop, previous, fix).metres <=
          stop.radiusM + Math.min(fix.accuracyM ?? 0, 50);
      if (passed) {
        const t = metresToSegment(stop, previous, fix).t;
        const at = Math.round(previous.fixTime + t * (fix.fixTime - previous.fixTime));
        Object.assign(stop, { state: 'left', arrivedAt: at, leftAt: at, estimated: true });
        events.push({ type: 'arrived', stopIndex: index }, { type: 'left', stopIndex: index });
      } else if (reached >= 0) {
        stop.state = 'skipped';
        events.push({ type: 'skipped', stopIndex: index });
      } else break;
    }
    if (reached >= 0) {
      stops[reached]!.state = 'arrived';
      stops[reached]!.arrivedAt = fix.fixTime;
      events.push({ type: 'arrived', stopIndex: reached });
    }
  }

  let next: Run = {
    ...run,
    stops,
    lastFixTime: fix.fixTime,
    lastLatitude: fix.latitude,
    lastLongitude: fix.longitude,
  };

  // The end: the campus gate (morning) or leaving the last stop (evening).
  if (run.gate && inside(fix, run.gate)) {
    for (const [index, stop] of stops.entries())
      if (stop.state === 'pending') {
        stop.state = 'skipped';
        events.push({ type: 'skipped', stopIndex: index });
      } else if (stop.state === 'arrived') {
        stop.state = 'left';
        stop.leftAt = fix.fixTime;
      }
    next = { ...next, status: 'completed', endedAt: fix.fixTime, endReason: 'gate' };
    events.push({ type: 'ended', reason: 'gate' });
    return { run: next, events };
  }
  if (!run.gate && stops.length && stops.at(-1)!.state === 'left') {
    next = { ...next, status: 'completed', endedAt: fix.fixTime, endReason: 'lastStop' };
    events.push({ type: 'ended', reason: 'lastStop' });
    return { run: next, events };
  }

  // Off the route: further than the buffer from every leg between stops (and the gate).
  const path = [...stops, ...(run.gate ? [run.gate] : [])];
  const distance =
    path.length < 2
      ? 0
      : Math.min(
          ...path.slice(1).map((point, index) => metresToSegment(fix, path[index]!, point).metres),
        );
  if (distance > deviationBufferM) {
    const since = run.offRouteSince ?? fix.fixTime;
    next = { ...next, offRouteSince: since };
    if (!run.deviationAlerted && fix.fixTime - since >= OFF_ROUTE_MS) {
      next.deviationAlerted = true;
      events.push({ type: 'offRoute' });
    }
  } else if (run.offRouteSince !== undefined) next = { ...next, offRouteSince: undefined };

  return { run: next, events };
}

/** Minutes behind plan at the last stop reached (0 before the first, never negative). */
export function lateMinutes(run: Pick<Run, 'stops'>) {
  const done = [...run.stops].reverse().find((stop) => stop.leftAt ?? stop.arrivedAt);
  if (!done) return 0;
  const actual = done.leftAt ?? done.arrivedAt!;
  return Math.max(0, Math.round((actual - done.plannedAt) / MINUTE));
}

/** The bus can never be faster than this to a stop when working out an ETA. */
const ETA_SPEED_MPS = 25_000 / 3600;

/**
 * Expected arrival at each remaining stop: its planned time plus how late the bus runs, but never
 * sooner than the straight-line distance allows. Stops already done get no ETA.
 */
export function stopEtas(
  run: Pick<Run, 'stops' | 'status'>,
  now: number,
  bus?: { latitude: number; longitude: number },
): Array<number | undefined> {
  const late = lateMinutes(run) * MINUTE;
  return run.stops.map((stop) => {
    if (stop.state !== 'pending' || run.status !== 'live') return undefined;
    const fromPlan = stop.plannedAt + late;
    const fastest = bus ? now + (metresBetween(bus, stop) / ETA_SPEED_MPS) * 1000 : now;
    return Math.max(fromPlan, fastest);
  });
}

/** Students see the bus from 30 minutes before their run until 10 minutes after it ends. */
export const STUDENT_BEFORE_MS = 30 * MINUTE;
export const STUDENT_AFTER_MS = 10 * MINUTE;
/** A run nobody ended is closed this long after its planned end. */
export const RUN_TIMEOUT_MS = 90 * MINUTE;

export function studentCanSee(
  run: Pick<Run, 'status' | 'scheduledStart' | 'scheduledEnd' | 'endedAt'>,
  now: number,
) {
  if (run.status === 'cancelled' || run.status === 'missed') return false;
  const end = (run.endedAt ?? run.scheduledEnd + RUN_TIMEOUT_MS) + STUDENT_AFTER_MS;
  return now >= run.scheduledStart - STUDENT_BEFORE_MS && now <= end;
}

export function normalizeUsn(value: string) {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** The local day a run belongs to, and the next day's, for planning. */
export function planningDays(now: number, timeZone = 'Asia/Kolkata') {
  const today = dayIn(now, timeZone);
  return [today, addDays(today, 1)];
}

/** Splits one CSV line, honouring quotes ("Nair, Priya"). */
export function csvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') {
        cell += '"';
        index++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      cells.push(cell.trim());
      cell = '';
    } else cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

export interface StudentRow {
  line: number;
  name: string;
  usn: string;
  phone?: string;
  route: string;
  stop: string;
  department?: string;
  year?: string;
  passValidUntil?: string;
  eveningRoute?: string;
  eveningStop?: string;
  batch?: string;
}

const columnNames: Record<string, keyof Omit<StudentRow, 'line'>> = {
  name: 'name',
  usn: 'usn',
  phone: 'phone',
  route: 'route',
  stop: 'stop',
  department: 'department',
  year: 'year',
  passvaliduntil: 'passValidUntil',
  eveningroute: 'eveningRoute',
  eveningstop: 'eveningStop',
  batch: 'batch',
};

/** Rows of a student CSV, with the problems found per line. Header names are matched loosely. */
export function parseStudentsCsv(text: string): {
  rows: StudentRow[];
  errors: Array<{ line: number; message: string }>;
} {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const header = csvLine(lines[0] ?? '').map(
    (cell) => columnNames[cell.toLowerCase().replace(/[^a-z]/g, '')],
  );
  const errors: Array<{ line: number; message: string }> = [];
  for (const required of ['name', 'usn', 'route', 'stop'] as const)
    if (!header.includes(required))
      errors.push({ line: 1, message: `Missing column: ${required}` });
  if (errors.length) return { rows: [], errors };
  const rows: StudentRow[] = [];
  const seen = new Map<string, number>();
  lines.slice(1).forEach((raw, index) => {
    const line = index + 2;
    if (!raw.trim()) return;
    const cells = csvLine(raw);
    const row: Partial<StudentRow> = { line };
    header.forEach((key, column) => {
      const value = cells[column]?.trim();
      if (key && value) (row as Record<string, string>)[key] = value;
    });
    if (!row.name || !row.usn) return errors.push({ line, message: 'Name and USN are required' });
    row.usn = normalizeUsn(row.usn);
    if (row.phone) row.phone = row.phone.replace(/[^\d+]/g, '');
    const earlier = seen.get(row.usn);
    if (earlier !== undefined)
      return errors.push({ line, message: `USN ${row.usn} is also on line ${earlier}` });
    seen.set(row.usn, line);
    if (!row.route || !row.stop)
      return errors.push({ line, message: 'Route and stop are required' });
    rows.push(row as StudentRow);
  });
  return { rows, errors };
}

/** The last 4 digits of a phone number, as students type them. */
export function phoneLast4(phone: string | undefined) {
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : undefined;
}

export type BusRunAlert =
  | { kind: 'stop-skipped'; stopIndex: number }
  | { kind: 'route-deviation' }
  | { kind: 'run-auto-started' }
  | { kind: 'run-late'; minutes: number };

/**
 * One accepted position for a bus with an armed or live run. An armed run starts by itself when
 * the bus leaves its first stop (or reaches a later one); a live run moves on through its stops.
 * Returns what to store and which alerts to raise; undefined fields mean "unchanged".
 */
export function stepBusRun(
  state: { activeRun?: Run; armedRun?: Run },
  fix: RunFix,
): {
  activeRun?: Run;
  armedRun?: Run;
  /** The armed run started on this position. */
  started?: boolean;
  /** The live run ended on this position. */
  ended?: boolean;
  /** Something a stop, status or alert depends on changed (worth writing the run item). */
  changed: boolean;
  alerts: BusRunAlert[];
} {
  const alerts: BusRunAlert[] = [];
  let run = state.activeRun;
  let started = false;
  if (!run && state.armedRun && state.armedRun.status === 'scheduled') {
    const armed = state.armedRun;
    const first = armed.stops[0];
    if (!first) return { changed: false, alerts };
    const atFirst = inside(fix, first);
    const atLater = armed.stops.slice(1).some((stop) => inside(fix, stop));
    if (atFirst && armed.atFirstStopAt === undefined)
      return { armedRun: { ...armed, atFirstStopAt: fix.fixTime }, changed: false, alerts };
    const leftFirst = armed.atFirstStopAt !== undefined && !atFirst;
    if (!leftFirst && !atLater) return { changed: false, alerts };
    const stops = armed.stops.map((stop, index) =>
      index === 0 && leftFirst
        ? { ...stop, state: 'left' as const, arrivedAt: armed.atFirstStopAt, leftAt: fix.fixTime }
        : { ...stop },
    );
    run = { ...armed, stops, status: 'live', startedAt: fix.fixTime, autoStarted: true };
    started = true;
    alerts.push({ kind: 'run-auto-started' });
  }
  if (!run || run.status !== 'live') return { changed: false, alerts };

  const result = advanceRun(run, fix, run.deviationBufferM);
  let next = result.run;
  for (const event of result.events) {
    if (event.type === 'skipped') alerts.push({ kind: 'stop-skipped', stopIndex: event.stopIndex });
    if (event.type === 'offRoute') alerts.push({ kind: 'route-deviation' });
  }
  const late = lateMinutes(next);
  const threshold = next.lateAfterMin ?? defaultCollegeRules.lateAfterMin;
  // Late alerts at the threshold and again at 15 minutes, once each.
  const level = late > 15 ? 15 : late > threshold ? threshold : 0;
  if (level > (next.lateAlertedMin ?? 0)) {
    next = { ...next, lateAlertedMin: level };
    alerts.push({ kind: 'run-late', minutes: late });
  }
  const meaningful = result.events.some((event) => event.type !== 'offRoute') || alerts.length > 0;
  return {
    activeRun: next,
    armedRun: started ? undefined : state.armedRun,
    started,
    ended: next.status === 'completed',
    changed: started || meaningful || next.status !== run.status,
    alerts,
  };
}
