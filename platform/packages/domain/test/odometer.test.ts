import { describe, expect, it } from 'vitest';
import { isOdometerReading, kmGap, odometerRequired, trackedKm } from '../src/index';

describe('odometer rules', () => {
  it('asks cars and taxis by default, and follows the vehicle setting', () => {
    expect(odometerRequired({ vehicleType: 'taxi' })).toBe(true);
    expect(odometerRequired({ vehicleType: 'scooter' })).toBe(false);
    expect(odometerRequired({ vehicleType: 'bus', odometerRequired: true })).toBe(true);
    expect(odometerRequired({ vehicleType: 'car', odometerRequired: false })).toBe(false);
  });

  it('flags a gap only over 15% and over 2 km', () => {
    expect(kmGap(22, 14.9)).toMatchObject({ gapKm: 7.1, mismatch: true });
    expect(kmGap(13, 12.4).mismatch).toBe(false);
    // Short trip: 50% off but under 2 km, so GPS drift is forgiven.
    expect(kmGap(3, 2).mismatch).toBe(false);
    expect(kmGap(5, 0).mismatch).toBe(true);
  });

  it('accepts real readings only', () => {
    expect(isOdometerReading(48102)).toBe(true);
    expect(isOdometerReading(48102.5)).toBe(true);
    expect(isOdometerReading(48102.55)).toBe(false);
    expect(isOdometerReading(-1)).toBe(false);
    expect(isOdometerReading('48102')).toBe(false);
  });

  it('measures km from accepted positions in the window only', () => {
    const point = (fixTime: number, latitude: number, extra: object = {}) => ({
      fixTime,
      latitude,
      longitude: 77.6,
      valid: true,
      ...extra,
    });
    const km = trackedKm(
      [
        point(0, 12.9),
        point(60_000, 12.91),
        point(90_000, 13.5, { attributes: { rejectedReason: 'jump' } }),
        point(120_000, 12.92),
        point(999_999, 14),
      ],
      0,
      200_000,
    );
    expect(km).toBeCloseTo(2.2, 1);
    expect(trackedKm([], 0, 1)).toBe(0);
  });
});
