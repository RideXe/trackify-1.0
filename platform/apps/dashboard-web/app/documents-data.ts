import type { DocumentType, FleetDocuments, VehicleDocument } from '@trackify/api-client';

export type CellState = 'expired' | 'soon' | 'expiring' | 'valid' | 'lifetime' | 'missing' | 'na';

/** Whole days from today to a calendar day; negative once it has passed. */
export function daysUntil(day: string, today: string) {
  return Math.round(
    (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000,
  );
}

export function shortDate(day: string) {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** One grid cell: what to show for a document type on a vehicle. */
export function cellFor(
  document: VehicleDocument | undefined,
  applies: boolean,
  today: string,
): { state: CellState; label: string } {
  if (!applies) return { state: 'na', label: 'Not needed' };
  if (!document) return { state: 'missing', label: 'Not uploaded' };
  if (document.lifetime || !document.validUntil) return { state: 'lifetime', label: 'Lifetime' };
  const days = daysUntil(document.validUntil, today);
  if (days < 0) return { state: 'expired', label: `Expired ${shortDate(document.validUntil)}` };
  if (days <= 7) return { state: 'soon', label: days === 0 ? 'Expires today' : `${days} d left` };
  if (days <= 30)
    return { state: 'expiring', label: `${shortDate(document.validUntil)} · ${days} d` };
  return { state: 'valid', label: shortDate(document.validUntil) };
}

export const cellColors: Record<CellState, { fg: string; bg: string }> = {
  expired: { fg: '#B42318', bg: '#FEF3F2' },
  soon: { fg: '#B54708', bg: '#FFFAEB' },
  expiring: { fg: '#B54708', bg: '#FFFCF5' },
  valid: { fg: '#067647', bg: '#ECFDF3' },
  lifetime: { fg: '#067647', bg: '#ECFDF3' },
  missing: { fg: '#475467', bg: '#F2F4F7' },
  na: { fg: '#98A2B3', bg: 'transparent' },
};

/** The four totals on top of the Documents page. */
export function fleetSummary(fleet: Pick<FleetDocuments, 'vehicles' | 'today'>) {
  const totals = { expired: 0, within7: 0, within30: 0, missing: 0 };
  for (const vehicle of fleet.vehicles)
    for (const type of vehicle.applies) {
      const cell = cellFor(
        vehicle.documents.find((document) => document.type === type),
        true,
        fleet.today,
      );
      if (cell.state === 'expired') totals.expired++;
      else if (cell.state === 'soon') totals.within7++;
      else if (cell.state === 'expiring') totals.within30++;
      // RC, insurance and PUC are always expected; the rest only count once uploaded.
      else if (
        cell.state === 'missing' &&
        (['rc', 'insurance', 'puc'] as DocumentType[]).includes(type)
      )
        totals.missing++;
    }
  return totals;
}

/** Comma list of day thresholds, e.g. "30, 15, 7, 1" → [30, 15, 7, 1]; undefined if invalid. */
export function parseDays(value: string): number[] | undefined {
  const days = value
    .split(/[,\s]+/)
    .filter(Boolean)
    .map(Number);
  if (!days.length || days.length > 6) return undefined;
  if (!days.every((day) => Number.isInteger(day) && day >= 1 && day <= 365)) return undefined;
  return [...new Set(days)].sort((a, b) => b - a);
}
