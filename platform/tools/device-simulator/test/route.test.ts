import { describe, expect, it } from 'vitest';
import { routeFixes } from '../src/route';

const stops = [
  { latitude: 12.9, longitude: 77.6 },
  { latitude: 12.91, longitude: 77.6 },
  { latitude: 12.92, longitude: 77.6 },
];

describe('bus route simulation', () => {
  it('dwells at each stop and drives between them in time order', () => {
    const fixes = routeFixes(stops, { startMs: 0, intervalS: 15, dwellS: 30, speedKmh: 36 });
    expect(fixes[0]).toMatchObject({ latitude: 12.9, speedKmh: 0, fixTime: 0 });
    expect(fixes.at(-1)).toMatchObject({ latitude: 12.92, speedKmh: 0 });
    for (let index = 1; index < fixes.length; index++)
      expect(fixes[index]!.fixTime).toBeGreaterThan(fixes[index - 1]!.fixTime);
  });

  it('leaves a gap after a stop and can add one far-away jump', () => {
    const normal = routeFixes(stops, { startMs: 0 });
    const gap = routeFixes(stops, { startMs: 0, gapAfterStop: 0 });
    expect(gap.length).toBeLessThan(normal.length);
    const jump = routeFixes(stops, { startMs: 0, jumpAtFix: 5 });
    expect(jump[5]!.latitude - normal[5]!.latitude).toBeCloseTo(0.45);
  });
});
