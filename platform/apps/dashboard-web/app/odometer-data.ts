import type { DutyTrip, DutyTripReviewReason } from '@trackify/api-client';

export const reviewLabels: Record<DutyTripReviewReason, string> = {
  kmMismatch: "Km don't match",
  endMissing: 'The driver never tapped End trip',
  photoMissing: 'A photo is missing',
  clockAdjusted: "The phone's clock was wrong",
};

export function dutyTripLabel(trip: Pick<DutyTrip, 'status' | 'reviewReasons' | 'billedKmSource'>) {
  if (trip.status === 'open') return 'In progress';
  if (trip.status === 'endMissing') return 'End missing';
  if (trip.reviewReasons.includes('kmMismatch'))
    return trip.billedKmSource ? 'Km checked' : "Km don't match";
  if (trip.reviewReasons.length) return 'Needs a look';
  return 'Completed';
}

export function dutyTripTone(
  trip: Pick<DutyTrip, 'status' | 'reviewReasons' | 'billedKmSource'>,
): 'default' | 'warning' | 'success' | 'info' {
  const label = dutyTripLabel(trip);
  if (label === 'In progress') return 'info';
  if (label === 'Completed' || label === 'Km checked') return 'success';
  return 'warning';
}
