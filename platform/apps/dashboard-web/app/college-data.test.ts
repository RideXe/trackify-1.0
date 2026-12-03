import { describe, expect, it } from 'vitest';
import type { RunView } from '@trackify/api-client';
import { nextStop, posterHtml, progress, runStatus, runTotals, shiftLabel } from './college-data';

const NOW = 1_800_000_000_000;
const run = (extra: Partial<RunView> = {}): RunView => ({
  runId: 'r',
  routeId: 'r7',
  routeName: 'Route 7',
  date: '2026-12-04',
  shift: 'morning',
  status: 'live',
  scheduledStart: NOW - 600_000,
  scheduledEnd: NOW + 3_000_000,
  stops: [
    {
      stopId: 'a',
      name: 'A',
      latitude: 0,
      longitude: 0,
      radiusM: 100,
      time: '07:40',
      plannedAt: 0,
      state: 'left',
    },
    {
      stopId: 'b',
      name: 'B',
      latitude: 0,
      longitude: 0,
      radiusM: 100,
      time: '07:48',
      plannedAt: 0,
      state: 'pending',
    },
  ],
  absentStudentIds: [],
  notices: [],
  riders: 46,
  lateMin: 0,
  etas: [undefined, NOW + 120_000],
  ...extra,
});

describe('run display', () => {
  it('labels each state', () => {
    expect(runStatus(run(), NOW)).toEqual({ label: 'On time', tone: 'success' });
    expect(runStatus(run({ lateMin: 4 }), NOW)).toEqual({ label: 'Late 4 min', tone: 'warning' });
    expect(runStatus(run({ status: 'scheduled' }), NOW).label).toBe('Not started');
    expect(runStatus(run({ status: 'scheduled', scheduledStart: NOW + 1 }), NOW).tone).toBe('info');
    expect(runStatus(run({ status: 'missed' }), NOW).tone).toBe('error');
    expect(
      runStatus(run({ status: 'completed', endReason: 'gate', endedAt: NOW }), NOW).label,
    ).toMatch(/^Reached campus/);
  });

  it('shows progress and the next stop', () => {
    expect(progress(run())).toBe('1 of 2');
    expect(nextStop(run())).toEqual({ name: 'B', eta: NOW + 120_000 });
    expect(nextStop(run({ status: 'completed' }))).toBeUndefined();
  });

  it('counts the totals', () => {
    expect(
      runTotals(
        [run(), run({ lateMin: 6 }), run({ status: 'completed' }), run({ status: 'scheduled' })],
        NOW,
      ),
    ).toEqual({ scheduled: 4, onTheWay: 2, reached: 1, late: 1, notStarted: 1 });
  });

  it('names shifts by batch time', () => {
    const college = { dismissalBatches: [{ batchId: 'b1', time: '16:15' }] };
    expect(shiftLabel('morning', college)).toBe('Morning');
    expect(shiftLabel('evening:b1', college)).toBe('Evening · 16:15');
  });

  it('escapes the poster text', () => {
    const html = posterHtml({
      college: '<x>',
      busName: 'Bus "7"',
      qrDataUrl: 'data:image/png;base64,AA',
    });
    expect(html).toContain('&lt;x&gt;');
    expect(html).toContain('Bus &quot;7&quot;');
  });
});
