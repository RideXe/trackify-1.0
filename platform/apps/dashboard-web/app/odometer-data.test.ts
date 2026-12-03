import { describe, expect, it } from 'vitest';
import { dutyTripLabel, dutyTripTone } from './odometer-data';

describe('duty trip status', () => {
  it('names each state', () => {
    expect(dutyTripLabel({ status: 'open', reviewReasons: [] })).toBe('In progress');
    expect(dutyTripLabel({ status: 'endMissing', reviewReasons: ['endMissing'] })).toBe(
      'End missing',
    );
    expect(dutyTripLabel({ status: 'completed', reviewReasons: ['kmMismatch'] })).toBe(
      "Km don't match",
    );
    expect(
      dutyTripLabel({
        status: 'completed',
        reviewReasons: ['kmMismatch'],
        billedKmSource: 'tracked',
      }),
    ).toBe('Km checked');
    expect(dutyTripLabel({ status: 'completed', reviewReasons: ['photoMissing'] })).toBe(
      'Needs a look',
    );
    expect(dutyTripTone({ status: 'completed', reviewReasons: [] })).toBe('success');
  });
});
