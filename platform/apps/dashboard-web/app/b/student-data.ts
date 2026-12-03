/** What the student page shows, worked out from /p/me and /p/live. Kept free of React for tests. */

export interface MyRun {
  runId: string;
  shift: string;
  routeName: string;
  status: string;
  scheduledStart: number;
  scheduledEnd: number;
  stopIndex: number;
  stopName?: string;
  stopPlannedAt?: number;
  busName?: string;
  driverName?: string;
  notices: Array<{ text: string; at: number }>;
  cancelReason?: string;
  absent: boolean;
  viewKey?: string;
}

export interface LiveView {
  status: string;
  routeName?: string;
  lateMin?: number;
  stops?: Array<{
    name: string;
    state: string;
    plannedAt: number;
    arrivedAt?: number;
    leftAt?: number;
    eta?: number;
  }>;
  bus?: { latitude: number; longitude: number; updatedAt?: number };
  notices?: Array<{ text: string; at: number }>;
}

/** The run to show now: one with a live key first, else the next one still to come. */
export function currentRun(runs: MyRun[], now: number) {
  return (
    runs.find((run) => run.viewKey) ??
    runs.find((run) => run.scheduledEnd > now && run.status !== 'cancelled')
  );
}

export const timeOf = (ms: number | undefined) =>
  ms === undefined
    ? '—'
    : new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });

/** The headline for the student's stop. */
export function stopHeadline(live: LiveView, stopIndex: number, now: number) {
  const stop = live.stops?.[stopIndex];
  if (live.status === 'ended') return { title: 'This run has ended', tone: 'neutral' as const };
  if (live.status === 'scheduled')
    return { title: 'The bus has not started yet', tone: 'neutral' as const };
  if (!stop) return { title: 'On the way', tone: 'neutral' as const };
  if (stop.state === 'arrived') return { title: 'The bus is at your stop', tone: 'good' as const };
  if (stop.state === 'left')
    return { title: 'The bus has left your stop', tone: 'neutral' as const };
  if (stop.state === 'skipped') return { title: 'The bus skipped your stop', tone: 'bad' as const };
  if (stop.eta === undefined) return { title: 'On the way', tone: 'neutral' as const };
  const minutes = Math.max(0, Math.round((stop.eta - now) / 60_000));
  return {
    title: minutes <= 1 ? 'Arriving now' : `${minutes} min away`,
    detail: `Reaches ${stop.name} at about ${timeOf(stop.eta)}`,
    tone: minutes <= 5 ? ('good' as const) : ('neutral' as const),
  };
}

/** Where the bus is relative to the student's stop: "1 stop before yours". */
export function busPosition(live: LiveView, stopIndex: number) {
  const stops = live.stops ?? [];
  const lastDone = stops.reduce(
    (found, stop, index) => (stop.state !== 'pending' ? index : found),
    -1,
  );
  if (lastDone < 0) return undefined;
  const before = stopIndex - lastDone;
  if (before <= 0) return undefined;
  return `Near ${stops[lastDone]!.name} · ${before === 1 ? '1 stop' : `${before} stops`} before yours`;
}

/** "Notify me before my stop": true once, when the ETA comes within the warning time. */
export function shouldNotify(
  eta: number | undefined,
  now: number,
  minutes: number,
  alreadyNotified: boolean,
) {
  return (
    !alreadyNotified && eta !== undefined && eta - now <= minutes * 60_000 && eta - now > -60_000
  );
}
