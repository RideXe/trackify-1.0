import { describe, expect, it } from 'vitest';
import type { PositionMessage } from '@trackify/domain';
import { evaluatePosition, tripReview, TRIP_GAP_REVIEW_MS } from '../src/index';

const base = {
  v: 1,
  ingestId: 'i',
  messageId: '0123456789abcdef',
  tenantId: '01J9ZQ3V5X8K2M4N6P7R8S9T0V',
  deviceId: '01J9ZQ3W1A2B3C4D5E6F7G8H9J',
  uniqueId: '12345',
  protocol: 'gt06',
  source: 'gateway',
  retentionDays: 90,
  receivedAt: 1_000,
  fixTime: 1_000,
  valid: true,
  latitude: 12.9716,
  longitude: 77.5946,
  speedKmh: 30,
  attributes: { motion: true, ignition: true },
} satisfies PositionMessage;

const at = (fixTime: number, latitude: number, moving = true): PositionMessage => ({
  ...base,
  messageId: `m${fixTime}`.padEnd(16, '0'),
  fixTime,
  receivedAt: fixTime,
  latitude,
  speedKmh: moving ? 30 : 0,
  attributes: { motion: moving, ignition: true },
});

function drive(points: PositionMessage[]) {
  let state: ReturnType<typeof evaluatePosition>['state'] | undefined;
  let completed: ReturnType<typeof evaluatePosition>['completedTrip'];
  for (const point of points) {
    const next = evaluatePosition(state, point, { geofences: [] });
    state = next.state;
    completed = next.completedTrip ?? completed;
  }
  return { state, completed };
}

describe('trip review', () => {
  it('passes a normal trip', () => {
    const { completed } = drive([
      at(0, 12.9716),
      at(60_000, 12.9766),
      at(120_000, 12.9816),
      at(180_000, 12.9816, false),
      at(180_000 + 5 * 60_000, 12.9816, false),
    ]);
    expect(completed).toBeDefined();
    expect(completed?.needsReview).toBeUndefined();
  });

  it('flags a trip with a long silence while moving', () => {
    const { completed } = drive([
      at(0, 12.9716),
      at(60_000, 12.9766),
      at(60_000 + TRIP_GAP_REVIEW_MS + 1, 13.0016),
      at(60_000 + TRIP_GAP_REVIEW_MS + 60_000, 13.0016, false),
      at(60_000 + TRIP_GAP_REVIEW_MS + 60_000 + 5 * 60_000, 13.0016, false),
    ]);
    expect(completed?.needsReview).toBe(true);
    expect(completed?.reviewReasons).toContain('trackingGap');
  });

  it('does not count parking time as a gap', () => {
    const { state } = drive([at(0, 12.9716), at(60_000, 12.9766), at(120_000, 12.9766, false)]);
    const parkedLong = evaluatePosition(state, at(120_000 + 4 * 60_000, 12.9766, false), {
      geofences: [],
    });
    expect(parkedLong.state.trip?.maxGapMs ?? 0).toBeLessThanOrEqual(60_000);
  });

  it('works out the reasons from the trip numbers', () => {
    const trip = { startTime: 0, endTime: 3_600_000, distanceM: 30_000, maxSpeedKmh: 60 };
    expect(tripReview(trip)).toEqual([]);
    expect(tripReview({ ...trip, rejectedFixes: 2 })).toEqual(['gpsJumps']);
    expect(tripReview({ ...trip, distanceM: 120_000 })).toEqual(['impossibleSpeed']);
    expect(tripReview({ ...trip, maxGapMs: TRIP_GAP_REVIEW_MS + 1 })).toEqual(['trackingGap']);
    // No speed readings at all (some phones): average speed cannot be judged.
    expect(tripReview({ ...trip, maxSpeedKmh: 0, distanceM: 120_000 })).toEqual([]);
  });
});
