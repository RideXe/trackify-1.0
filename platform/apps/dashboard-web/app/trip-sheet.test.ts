import { describe, expect, it } from 'vitest';
import type { FleetTrip } from '@trackify/api-client';
import {
  billedKm,
  dutyTripSheetHtml,
  needsLook,
  tripSheetHtml,
  tripStatusLabel,
} from './trip-sheet';

const trip = (extra: Partial<FleetTrip> = {}): FleetTrip => ({
  tripId: 't',
  deviceId: 'd',
  deviceName: 'KA 01 AB 1234',
  startTime: Date.UTC(2026, 11, 3, 4, 0),
  endTime: Date.UTC(2026, 11, 3, 4, 41),
  distanceM: 14_900,
  maxSpeedKmh: 50,
  startLatitude: 12.84,
  startLongitude: 77.66,
  endLatitude: 12.91,
  endLongitude: 77.62,
  needsReview: false,
  reviewReasons: [],
  ...extra,
});

describe('trip review status', () => {
  it('needs a look until someone checks it', () => {
    expect(needsLook(trip({ needsReview: true }))).toBe(true);
    expect(needsLook(trip({ needsReview: true, reviewedAt: 5 }))).toBe(false);
    expect(tripStatusLabel(trip({ needsReview: true }))).toBe('Needs a look');
    expect(tripStatusLabel(trip({ needsReview: true, reviewedAt: 5 }))).toBe('Checked');
    expect(tripStatusLabel(trip())).toBe('Completed');
  });
});

describe('trip sheet', () => {
  it('lists trips with totals and falls back to coordinates without an address', () => {
    const html = tripSheetHtml({
      company: 'Acme Travels',
      title: 'December 2026',
      trips: [trip({ startAddress: 'Electronic City' }), trip({ tripId: 'u', distanceM: 100 })],
    });
    expect(html).toContain('Acme Travels');
    expect(html).toContain('2 trips · 15.0 km');
    expect(html).toContain('Electronic City');
    expect(html).toContain('12.91000, 77.62000');
    expect(html).toContain('41 min');
  });

  it('escapes everything that came from the API', () => {
    const html = tripSheetHtml({
      company: '<b>Co</b>',
      title: 'x',
      trips: [trip({ deviceName: '<script>alert(1)</script>', reviewNote: '"quoted" & more' })],
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&quot;quoted&quot; &amp; more');
    expect(html).toContain('&lt;b&gt;Co&lt;/b&gt;');
  });
});

describe('duty trip sheet', () => {
  const duty = {
    deviceId: 'd',
    deviceName: 'San_1052',
    driverName: 'santhosh',
    clientId: 'c',
    status: 'completed' as const,
    startTime: Date.UTC(2026, 9, 15, 3, 35),
    endTime: Date.UTC(2026, 9, 15, 4, 16),
    startKm: 31_540,
    endKm: 31_562,
    trackedKm: 14.9,
    odometerKm: 22,
    kmMismatch: true,
    reviewReasons: ['kmMismatch' as const],
  };

  it('bills what the office chose, and nothing until it chooses on a mismatch', () => {
    expect(billedKm(duty)).toEqual({ km: undefined, source: 'Not chosen yet' });
    expect(billedKm({ ...duty, billedKmSource: 'tracked' })).toEqual({
      km: 14.9,
      source: 'Tracked',
    });
    expect(billedKm({ ...duty, kmMismatch: false })).toEqual({ km: 22, source: 'Odometer' });
  });

  it('prints readings and the billed total, escaped', () => {
    const html = dutyTripSheetHtml({
      company: 'Acme <Cabs>',
      title: 'Oct',
      trips: [{ ...duty, billedKmSource: 'tracked' }],
    });
    expect(html).toContain('14.9 km billed');
    expect(html).toContain('31,540 km');
    expect(html).toContain('Acme &lt;Cabs&gt;');
  });
});
