import { describe, expect, it } from 'vitest';
import {
  busPosition,
  currentRun,
  shouldNotify,
  stopHeadline,
  type LiveView,
  type MyRun,
} from './student-data';

const NOW = 1_800_000_000_000;
const live = (states: string[], eta?: number): LiveView => ({
  status: 'live',
  stops: states.map((state, index) => ({
    name: `S${index}`,
    state,
    plannedAt: NOW,
    eta: state === 'pending' ? eta : undefined,
  })),
});

describe('student page', () => {
  it('picks the run with a live key, else the next one', () => {
    const run = (extra: Partial<MyRun>): MyRun => ({
      runId: 'r',
      shift: 'morning',
      routeName: 'R',
      status: 'scheduled',
      scheduledStart: NOW,
      scheduledEnd: NOW + 1,
      stopIndex: 0,
      notices: [],
      absent: false,
      ...extra,
    });
    expect(currentRun([run({ runId: 'a' }), run({ runId: 'b', viewKey: 'k' })], NOW)?.runId).toBe(
      'b',
    );
    expect(
      currentRun([run({ runId: 'a', scheduledEnd: NOW - 1 }), run({ runId: 'b' })], NOW)?.runId,
    ).toBe('b');
  });

  it('says how far the bus is', () => {
    expect(stopHeadline(live(['left', 'pending'], NOW + 6 * 60_000), 1, NOW).title).toBe(
      '6 min away',
    );
    expect(stopHeadline(live(['left', 'arrived']), 1, NOW).title).toBe('The bus is at your stop');
    expect(stopHeadline(live(['left', 'skipped']), 1, NOW).tone).toBe('bad');
    expect(stopHeadline({ status: 'ended' }, 0, NOW).title).toBe('This run has ended');
    expect(busPosition(live(['left', 'pending', 'pending']), 2)).toBe(
      'Near S0 · 2 stops before yours',
    );
    expect(busPosition(live(['left', 'left']), 1)).toBeUndefined();
  });

  it('notifies once when the bus is close', () => {
    expect(shouldNotify(NOW + 4 * 60_000, NOW, 5, false)).toBe(true);
    expect(shouldNotify(NOW + 4 * 60_000, NOW, 5, true)).toBe(false);
    expect(shouldNotify(NOW + 9 * 60_000, NOW, 5, false)).toBe(false);
  });
});
