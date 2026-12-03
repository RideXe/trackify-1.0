import type { CollegeProfile, RunView } from '@trackify/api-client';

export const clockTime = (ms: number | undefined) =>
  ms === undefined
    ? '—'
    : new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });

export function shiftLabel(
  shift: string,
  college?: Pick<CollegeProfile, 'dismissalBatches'> | null,
) {
  if (shift === 'morning') return 'Morning';
  const batch = college?.dismissalBatches.find((item) => `evening:${item.batchId}` === shift);
  return batch ? `Evening · ${batch.time}` : 'Evening';
}

export type RunTone = 'success' | 'warning' | 'error' | 'info' | 'default';

/** What a run's status chip says, and its colour. */
export function runStatus(run: RunView, now: number): { label: string; tone: RunTone } {
  switch (run.status) {
    case 'completed':
      return run.endReason === 'gate'
        ? { label: `Reached campus ${clockTime(run.endedAt)}`, tone: 'success' }
        : { label: `Ended ${clockTime(run.endedAt)}`, tone: 'success' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'default' };
    case 'missed':
      return { label: 'Missed', tone: 'error' };
    case 'live':
      return run.lateMin >= 2
        ? { label: `Late ${run.lateMin} min`, tone: 'warning' }
        : { label: 'On time', tone: 'success' };
    default:
      return now > run.scheduledStart
        ? { label: 'Not started', tone: 'error' }
        : { label: `Starts ${clockTime(run.scheduledStart)}`, tone: 'info' };
  }
}

export function progress(run: Pick<RunView, 'stops'>) {
  const done = run.stops.filter((stop) => stop.state === 'left' || stop.state === 'arrived').length;
  return `${done} of ${run.stops.length}`;
}

/** The next stop the bus is heading to, with its ETA. */
export function nextStop(run: RunView) {
  const index = run.stops.findIndex((stop) => stop.state === 'pending');
  if (index < 0 || run.status !== 'live') return undefined;
  return { name: run.stops[index]!.name, eta: run.etas[index] };
}

/** The five totals on top of Today's runs. */
export function runTotals(runs: RunView[], now: number) {
  const totals = { scheduled: runs.length, onTheWay: 0, reached: 0, late: 0, notStarted: 0 };
  for (const run of runs) {
    if (run.status === 'live') {
      totals.onTheWay++;
      if (run.lateMin >= 2) totals.late++;
    } else if (run.status === 'completed') totals.reached++;
    else if (run.status === 'scheduled' && now > run.scheduledStart) totals.notStarted++;
  }
  return totals;
}

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  );

/** A printable A4 poster for inside the bus and the notice board. */
export function posterHtml({
  college,
  busName,
  qrDataUrl,
}: {
  college: string;
  busName: string;
  qrDataUrl: string;
}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(busName)} · bus tracking</title>
<style>
  body { font: 18px/1.4 system-ui, sans-serif; color: #111827; text-align: center; margin: 0; padding: 40px; }
  h1 { font-size: 34px; margin: 0 0 6px; } h2 { font-size: 22px; font-weight: 500; color: #475467; margin: 0 0 28px; }
  img { width: 360px; height: 360px; } ol { text-align: left; display: inline-block; margin: 28px auto 0; font-size: 20px; }
  footer { margin-top: 32px; font-size: 14px; color: #667085; }
  @media print { body { padding: 20mm; } }
</style></head><body>
<h1>${escape(college)}</h1>
<h2>${escape(busName)} · See your bus live</h2>
<img alt="QR code" src="${qrDataUrl}">
<ol>
  <li>Scan this code with your phone camera.</li>
  <li>Enter your USN and the last 4 digits of your phone.</li>
  <li>Tap “Add to Home Screen” to open it like an app.</li>
</ol>
<footer>Any bus code of this college works. The bus is shown only during your run times.</footer>
</body></html>`;
}
