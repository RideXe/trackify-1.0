import { describe, expect, it } from 'vitest';
import { missingKeys } from '../src/backfill';

describe('trip month backfill', () => {
  it('adds month keys to old trips only', () => {
    const trip = {
      pk: 'p',
      sk: 's',
      tenantId: 't',
      deviceId: 'd',
      tripId: 'x',
      startTime: Date.UTC(2026, 10, 5),
    };
    expect(missingKeys(trip)).toEqual({
      tenantMonthPk: 't#2026-11',
      tenantMonthSk: `${String(Date.UTC(2026, 10, 5)).padStart(13, '0')}#d#x`,
    });
    expect(missingKeys({ ...trip, tenantMonthPk: 'already' })).toBeUndefined();
    expect(missingKeys({ pk: 'p', sk: 's' })).toBeUndefined();
  });
});
