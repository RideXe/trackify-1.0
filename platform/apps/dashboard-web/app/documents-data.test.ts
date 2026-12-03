import { describe, expect, it } from 'vitest';
import type { VehicleDocument } from '@trackify/api-client';
import { cellFor, daysUntil, fleetSummary, parseDays } from './documents-data';

const doc = (extra: Partial<VehicleDocument>): VehicleDocument => ({
  deviceId: 'd',
  type: 'puc',
  updatedAt: 0,
  updatedBy: 'a',
  status: 'valid',
  ...extra,
});
const today = '2026-12-05';

describe('document grid cells', () => {
  it('shows each state', () => {
    expect(cellFor(undefined, false, today).state).toBe('na');
    expect(cellFor(undefined, true, today).state).toBe('missing');
    expect(cellFor(doc({ lifetime: true }), true, today).state).toBe('lifetime');
    expect(cellFor(doc({ validUntil: '2026-12-04' }), true, today).state).toBe('expired');
    expect(cellFor(doc({ validUntil: '2026-12-05' }), true, today).label).toBe('Expires today');
    expect(cellFor(doc({ validUntil: '2026-12-11' }), true, today)).toEqual({
      state: 'soon',
      label: '6 d left',
    });
    expect(cellFor(doc({ validUntil: '2026-12-30' }), true, today).state).toBe('expiring');
    expect(cellFor(doc({ validUntil: '2027-06-01' }), true, today).state).toBe('valid');
    expect(daysUntil('2026-12-31', today)).toBe(26);
  });

  it('counts the totals, with only core papers counted as missing', () => {
    expect(
      fleetSummary({
        today,
        vehicles: [
          {
            deviceId: 'd',
            vehicleType: 'taxi',
            applies: ['rc', 'insurance', 'puc', 'permit'],
            documents: [
              doc({ type: 'puc', validUntil: '2026-12-01' }),
              doc({ type: 'insurance', validUntil: '2026-12-09' }),
            ],
            roadLegal: false,
            reasons: ['puc'],
          },
        ],
      }),
    ).toEqual({ expired: 1, within7: 1, within30: 0, missing: 1 });
  });
});

describe('reminder day lists', () => {
  it('parses and sorts, refusing bad input', () => {
    expect(parseDays('7, 30 1')).toEqual([30, 7, 1]);
    expect(parseDays('0')).toBeUndefined();
    expect(parseDays('')).toBeUndefined();
    expect(parseDays('1,2,3,4,5,6,7')).toBeUndefined();
  });
});
