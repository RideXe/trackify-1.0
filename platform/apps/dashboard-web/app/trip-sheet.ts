import type { DutyTrip, FleetTrip, TripReviewReason } from '@trackify/api-client';

export const reviewReasonLabels: Record<TripReviewReason, string> = {
  gpsJumps: 'GPS jumped during the trip',
  trackingGap: 'Tracking stopped for a while',
  impossibleSpeed: 'Distance does not match the speed',
  phoneLeftVehicle: 'The phone left the vehicle during the trip',
};

/** Still needs someone to look at it: flagged and not yet checked. */
export function needsLook(trip: Pick<FleetTrip, 'needsReview' | 'reviewedAt'>) {
  return trip.needsReview && trip.reviewedAt === undefined;
}

export function tripStatusLabel(trip: FleetTrip) {
  if (trip.reviewedAt !== undefined) return 'Checked';
  return trip.needsReview ? 'Needs a look' : 'Completed';
}

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
  );

const when = (ms: number) =>
  new Date(ms).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

const place = (address: string | undefined, latitude: number, longitude: number) =>
  address ?? `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;

/**
 * A printable trip sheet for one trip or a list. The browser's "Save as PDF" makes the file, so
 * no PDF library or server is needed. Everything from the API is escaped.
 */
export function tripSheetHtml({
  company,
  title,
  trips,
  printedAt = Date.now(),
}: {
  company: string;
  title: string;
  trips: FleetTrip[];
  printedAt?: number;
}) {
  const totalKm = trips.reduce((sum, trip) => sum + trip.distanceM, 0) / 1000;
  const rows = trips
    .map((trip) => {
      const minutes = Math.round((trip.endTime - trip.startTime) / 60_000);
      return `<tr>
  <td>${escape(trip.deviceName ?? 'Removed vehicle')}</td>
  <td>${escape(when(trip.startTime))}<br><span class="muted">${escape(place(trip.startAddress, trip.startLatitude, trip.startLongitude))}</span></td>
  <td>${escape(when(trip.endTime))}<br><span class="muted">${escape(place(trip.endAddress, trip.endLatitude, trip.endLongitude))}</span></td>
  <td class="num">${minutes} min</td>
  <td class="num">${(trip.distanceM / 1000).toFixed(1)} km</td>
  <td>${escape(tripStatusLabel(trip))}${trip.reviewNote ? `<br><span class="muted">${escape(trip.reviewNote)}</span>` : ''}</td>
</tr>`;
    })
    .join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escape(title)}</title>
<style>
  body { font: 13px/1.45 system-ui, sans-serif; color: #111827; margin: 32px; }
  h1 { font-size: 20px; margin: 0; } h2 { font-size: 14px; margin: 4px 0 20px; color: #4B5563; font-weight: 500; }
  table { width: 100%; border-collapse: collapse; } th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid #E5E7EB; vertical-align: top; }
  th { font-size: 11px; text-transform: uppercase; color: #6B7280; } .num { text-align: right; white-space: nowrap; }
  .muted { color: #6B7280; font-size: 12px; } footer { margin-top: 20px; color: #6B7280; font-size: 11px; }
  @media print { body { margin: 12mm; } }
</style></head>
<body>
<h1>${escape(company)}</h1>
<h2>${escape(title)} · ${trips.length} trip${trips.length === 1 ? '' : 's'} · ${totalKm.toFixed(1)} km</h2>
<table>
<thead><tr><th>Vehicle</th><th>Start</th><th>End</th><th class="num">Duration</th><th class="num">Tracked</th><th>Status</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
<footer>Distances are tracked by GPS. Printed ${escape(when(printedAt))} from Trackify.</footer>
</body></html>`;
}

/** The km that goes on the sheet: the office's choice, else tracked when the km disagree. */
export function billedKm(
  trip: Pick<DutyTrip, 'billedKmSource' | 'trackedKm' | 'odometerKm' | 'kmMismatch'>,
) {
  if (trip.billedKmSource === 'odometer') return { km: trip.odometerKm, source: 'Odometer' };
  if (trip.billedKmSource === 'tracked') return { km: trip.trackedKm, source: 'Tracked' };
  return trip.kmMismatch
    ? { km: undefined, source: 'Not chosen yet' }
    : {
        km: trip.odometerKm ?? trip.trackedKm,
        source: trip.odometerKm !== undefined ? 'Odometer' : 'Tracked',
      };
}

/** A printable sheet of duty trips (cab operators): readings, tracked and billed km. */
export function dutyTripSheetHtml({
  company,
  title,
  trips,
  printedAt = Date.now(),
}: {
  company: string;
  title: string;
  trips: DutyTrip[];
  printedAt?: number;
}) {
  const km = (value: number | undefined) => (value === undefined ? '—' : `${value.toFixed(1)} km`);
  const billedTotal = trips.reduce((sum, trip) => sum + (billedKm(trip).km ?? 0), 0);
  const rows = trips
    .map((trip) => {
      const billed = billedKm(trip);
      return `<tr>
  <td>${escape(trip.deviceName ?? 'Removed vehicle')}<br><span class="muted">${escape(trip.driverName ?? 'No driver')}</span></td>
  <td>${escape(when(trip.startTime))}<br><span class="muted">${trip.startKm.toLocaleString('en-IN')} km</span></td>
  <td>${trip.endTime ? escape(when(trip.endTime)) : '—'}<br><span class="muted">${trip.endKm !== undefined ? `${trip.endKm.toLocaleString('en-IN')} km` : 'End missing'}</span></td>
  <td class="num">${km(trip.trackedKm)}</td>
  <td class="num">${km(trip.odometerKm)}</td>
  <td class="num"><strong>${km(billed.km)}</strong><br><span class="muted">${escape(billed.source)}</span></td>
</tr>`;
    })
    .join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escape(title)}</title>
<style>
  body { font: 13px/1.45 system-ui, sans-serif; color: #111827; margin: 32px; }
  h1 { font-size: 20px; margin: 0; } h2 { font-size: 14px; margin: 4px 0 20px; color: #4B5563; font-weight: 500; }
  table { width: 100%; border-collapse: collapse; } th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid #E5E7EB; vertical-align: top; }
  th { font-size: 11px; text-transform: uppercase; color: #6B7280; } .num { text-align: right; white-space: nowrap; }
  .muted { color: #6B7280; font-size: 12px; } footer { margin-top: 20px; color: #6B7280; font-size: 11px; }
  @media print { body { margin: 12mm; } }
</style></head>
<body>
<h1>${escape(company)}</h1>
<h2>${escape(title)} · ${trips.length} trip${trips.length === 1 ? '' : 's'} · ${billedTotal.toFixed(1)} km billed</h2>
<table>
<thead><tr><th>Vehicle · driver</th><th>Start</th><th>End</th><th class="num">Tracked</th><th class="num">Odometer</th><th class="num">Billed</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
<footer>Odometer readings were entered by the driver with a photo. Printed ${escape(when(printedAt))} from Trackify.</footer>
</body></html>`;
}

/** Opens a generated sheet in a new tab and asks the browser to print it. */
export function printHtml(html: string) {
  const page = window.open('', '_blank');
  if (!page) return false;
  page.document.open();
  page.document.write(html);
  page.document.close();
  page.focus();
  window.setTimeout(() => page.print(), 300);
  return true;
}

/** Opens the sheet in a new tab and asks the browser to print (or save as PDF). */
export function openTripSheet(sheet: Parameters<typeof tripSheetHtml>[0]) {
  return printHtml(tripSheetHtml(sheet));
}
