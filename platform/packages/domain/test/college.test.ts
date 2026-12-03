import { describe, expect, it } from 'vitest';
import {
  advanceRun,
  clockOn,
  csvLine,
  defaultCollegeRules,
  eveningFromMorning,
  lateMinutes,
  normalizeUsn,
  parseStudentsCsv,
  phoneLast4,
  plannedRuns,
  stepBusRun,
  stopEtas,
  studentCanSee,
  type BusRoute,
  type CollegeProfile,
  type Run,
  type Stop,
} from '../src/index';

const IST = 'Asia/Kolkata';
// Stops 0.01° of latitude apart (~1.1 km), heading north; the campus gate after the last one.
const stop = (index: number, time: string): Stop => ({
  stopId: `s${index}`,
  name: `Stop ${index}`,
  latitude: 12.9 + index * 0.01,
  longitude: 77.6,
  radiusM: 100,
  time,
});
const college: CollegeProfile = {
  name: 'ABC College',
  gate: { latitude: 12.95, longitude: 77.6, radiusM: 100 },
  workingDays: [1, 2, 3, 4, 5, 6],
  holidays: ['2026-12-25'],
  arrivalTime: '08:45',
  dismissalBatches: [
    { batchId: 'b1', time: '16:15' },
    { batchId: 'b2', time: '17:15' },
  ],
  rules: defaultCollegeRules,
};
const route: BusRoute = {
  routeId: 'r7',
  name: 'Route 7',
  deviceId: 'bus7',
  morning: { stops: [stop(0, '07:40'), stop(1, '07:48'), stop(2, '07:55'), stop(3, '08:03')] },
  evening: { batchIds: [], stops: [stop(3, '16:30'), stop(2, '16:38')] },
  active: true,
};

describe('planning runs', () => {
  it('plans a morning run and one evening run per batch on working days', () => {
    const runs = plannedRuns(college, [route], '2026-12-04', IST);
    expect(runs.map((run) => run.shift)).toEqual(['morning', 'evening:b1', 'evening:b2']);
    expect(runs[0]).toMatchObject({
      runId: '2026-12-04#morning#r7',
      status: 'scheduled',
      scheduledStart: clockOn('2026-12-04', '07:40', IST),
      scheduledEnd: clockOn('2026-12-04', '08:45', IST),
    });
    // The second batch shifts the evening times by an hour.
    expect(runs[2]!.stops[0]!.plannedAt - runs[1]!.stops[0]!.plannedAt).toBe(3_600_000);
    expect(runs[1]!.gate).toBeUndefined();
  });

  it('plans nothing on holidays, days off, or routes without a bus', () => {
    expect(plannedRuns(college, [route], '2026-12-25', IST)).toEqual([]);
    expect(plannedRuns(college, [route], '2026-12-06', IST)).toEqual([]); // Sunday
    expect(plannedRuns(college, [{ ...route, deviceId: undefined }], '2026-12-04', IST)).toEqual(
      [],
    );
  });

  it('makes the evening run from the morning one, reversed and timed from dismissal', () => {
    const evening = eveningFromMorning(route.morning.stops, '08:45', '16:15');
    expect(evening.map((item) => [item.name, item.time])).toEqual([
      ['Stop 3', '16:57'],
      ['Stop 2', '17:05'],
      ['Stop 1', '17:12'],
      ['Stop 0', '17:20'],
    ]);
  });
});

function liveRun(): Run {
  const run = plannedRuns(college, [route], '2026-12-04', IST)[0]!;
  return { ...run, status: 'live', startedAt: run.scheduledStart };
}
const at = (run: Run, minutes: number, latitude: number) => ({
  fixTime: run.scheduledStart + minutes * 60_000,
  latitude,
  longitude: 77.6,
});

describe('stop detection', () => {
  it('marks stops arrived and left as the bus drives through', () => {
    let run = liveRun();
    run = advanceRun(run, at(run, 0, 12.9)).run;
    expect(run.stops[0]!.state).toBe('arrived');
    const left = advanceRun(run, at(run, 2, 12.905));
    expect(left.events).toEqual([{ type: 'left', stopIndex: 0 }]);
    run = advanceRun(left.run, at(left.run, 9, 12.91)).run;
    expect(run.stops[1]!.state).toBe('arrived');
  });

  it('skips a stop the bus drives past without coming near it', () => {
    let run = liveRun();
    run = advanceRun(run, at(run, 0, 12.9)).run;
    run = advanceRun(run, at(run, 2, 12.905)).run;
    // Off to the side past stop 1, then straight into stop 2.
    run = advanceRun(run, { ...at(run, 6, 12.91), longitude: 77.62 }).run;
    const result = advanceRun(run, at(run, 14, 12.92));
    expect(result.events).toContainEqual({ type: 'skipped', stopIndex: 1 });
    expect(result.run.stops[2]!.state).toBe('arrived');
  });

  it('fills in a stop passed during a GPS gap instead of skipping it', () => {
    let run = liveRun();
    run = advanceRun(run, at(run, 0, 12.9)).run;
    run = advanceRun(run, at(run, 2, 12.905)).run;
    // No fixes near stop 1; the next one is already at stop 2, on the straight road through 1.
    const result = advanceRun(run, at(run, 15, 12.92));
    expect(result.run.stops[1]).toMatchObject({ state: 'left', estimated: true });
    expect(result.run.stops[2]!.state).toBe('arrived');
  });

  it('ends a morning run at the campus gate, skipping stops not reached', () => {
    let run = liveRun();
    run = advanceRun(run, at(run, 0, 12.9)).run;
    const result = advanceRun(
      { ...run, lastLatitude: undefined, lastLongitude: undefined },
      at(run, 50, 12.95),
    );
    expect(result.run).toMatchObject({ status: 'completed', endReason: 'gate' });
    expect(result.run.stops.slice(1).every((item) => item.state === 'skipped')).toBe(true);
  });

  it('ends an evening run when the bus leaves the last stop', () => {
    const evening = plannedRuns(college, [route], '2026-12-04', IST)[1]!;
    let run: Run = { ...evening, status: 'live' };
    run = advanceRun(run, at(run, 15, 12.93)).run;
    run = advanceRun(run, at(run, 22, 12.92)).run;
    const result = advanceRun(run, at(run, 25, 12.915));
    expect(result.run).toMatchObject({ status: 'completed', endReason: 'lastStop' });
  });

  it('alerts once when the bus stays off its route for two minutes', () => {
    let run = liveRun();
    run = advanceRun(run, at(run, 0, 12.9)).run;
    const far = (minutes: number) => ({ ...at(run, minutes, 12.905), longitude: 77.65 });
    run = advanceRun(run, far(3)).run;
    const alerted = advanceRun(run, far(6));
    expect(alerted.events).toEqual([{ type: 'offRoute' }]);
    expect(advanceRun(alerted.run, far(9)).events).toEqual([]);
  });

  it('ignores old or repeated fixes and runs that are not live', () => {
    const run = liveRun();
    const moved = advanceRun(run, at(run, 5, 12.9)).run;
    expect(advanceRun(moved, at(run, 4, 12.91)).events).toEqual([]);
    expect(advanceRun({ ...run, status: 'scheduled' }, at(run, 0, 12.9)).events).toEqual([]);
  });
});

describe('lateness and ETA', () => {
  it('runs late by how far behind plan the last stop was', () => {
    let run = liveRun();
    run = advanceRun(run, at(run, 0, 12.9)).run;
    run = advanceRun(run, at(run, 4, 12.905)).run; // left stop 0 four minutes late
    expect(lateMinutes(run)).toBe(4);
    const etas = stopEtas(run, at(run, 4, 12.905).fixTime, { latitude: 12.905, longitude: 77.6 });
    expect(etas[0]).toBeUndefined();
    expect(etas[1]).toBe(run.stops[1]!.plannedAt + 4 * 60_000);
  });
});

describe('what students see', () => {
  it('shows the bus only around the run', () => {
    const run = liveRun();
    expect(studentCanSee(run, run.scheduledStart - 31 * 60_000)).toBe(false);
    expect(studentCanSee(run, run.scheduledStart - 29 * 60_000)).toBe(true);
    expect(
      studentCanSee({ ...run, endedAt: run.scheduledStart }, run.scheduledStart + 11 * 60_000),
    ).toBe(false);
    expect(studentCanSee({ ...run, status: 'cancelled' }, run.scheduledStart)).toBe(false);
  });
});

describe('student import', () => {
  it('reads rows, normalising USNs and phones, and reports problems by line', () => {
    const csv = [
      'Name,USN,Phone,Route,Stop,Department',
      'Ananya R,1xx22cs014,98765 43221,Route 7,Hongasandra,CSE',
      '"Nair, Priya",1XX23AI022,+91 88000 11190,Route 4,Jayanagar 4th Block,',
      'Copy,1XX22CS014,1,Route 7,Hongasandra,',
      'No stop,1XX24ME009,,Route 3,,',
    ].join('\n');
    const { rows, errors } = parseStudentsCsv(csv);
    expect(rows.map((row) => [row.name, row.usn, row.phone])).toEqual([
      ['Ananya R', '1XX22CS014', '9876543221'],
      ['Nair, Priya', '1XX23AI022', '+918800011190'],
    ]);
    expect(errors).toEqual([
      { line: 4, message: 'USN 1XX22CS014 is also on line 2' },
      { line: 5, message: 'Route and stop are required' },
    ]);
  });

  it('refuses a file without the required columns', () => {
    expect(parseStudentsCsv('Name,Phone\nA,1').errors[0]?.message).toContain('usn');
  });

  it('helps with small pieces', () => {
    expect(csvLine('a,"b ""c""",d')).toEqual(['a', 'b "c"', 'd']);
    expect(normalizeUsn(' 1xx 22-cs014 ')).toBe('1XX22CS014');
    expect(phoneLast4('+91 98765 43221')).toBe('3221');
    expect(phoneLast4('12')).toBeUndefined();
  });
});

describe('bus run per position', () => {
  const armed = (): Run => plannedRuns(college, [route], '2026-12-04', IST)[0]!;

  it('auto-starts an armed run when the bus leaves its first stop', () => {
    const run = armed();
    const atStop = stepBusRun({ armedRun: run }, at(run, -2, 12.9));
    expect(atStop.armedRun?.atFirstStopAt).toBeDefined();
    expect(atStop.started).toBeUndefined();
    const left = stepBusRun({ armedRun: atStop.armedRun }, at(run, 1, 12.905));
    expect(left.started).toBe(true);
    expect(left.activeRun).toMatchObject({ status: 'live', autoStarted: true });
    expect(left.activeRun?.stops[0]?.state).toBe('left');
    expect(left.alerts).toContainEqual({ kind: 'run-auto-started' });
  });

  it('does nothing while an armed bus has not reached the route', () => {
    const run = armed();
    expect(stepBusRun({ armedRun: run }, at(run, -20, 12.8))).toEqual({
      changed: false,
      alerts: [],
    });
  });

  it('alerts when the bus runs late, once per level', () => {
    let run: Run = { ...armed(), status: 'live' };
    run = stepBusRun({ activeRun: run }, at(run, 0, 12.9)).activeRun!;
    const late = stepBusRun({ activeRun: run }, at(run, 7, 12.905));
    expect(late.alerts).toContainEqual({ kind: 'run-late', minutes: 7 });
    expect(late.activeRun?.lateAlertedMin).toBe(5);
    const again = stepBusRun({ activeRun: late.activeRun }, at(run, 8, 12.906));
    expect(again.alerts).toEqual([]);
  });
});
