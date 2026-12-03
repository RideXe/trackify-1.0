import { beforeEach, describe, expect, it, vi } from 'vitest';

const { values } = vi.hoisted(() => ({ values: new Map<string, string>() }));
vi.mock('./secure-store', () => ({
  getItemAsync: (key: string) => Promise.resolve(values.get(key) ?? null),
  setItemAsync: (key: string, value: string) => {
    values.set(key, value);
    return Promise.resolve();
  },
  deleteItemAsync: (key: string) => {
    values.delete(key);
    return Promise.resolve();
  },
}));
vi.mock('./tracking', () => ({}));
vi.mock('../native/NativeTrackifyLocation', () => ({ default: {} }));

import {
  endDutyTrip,
  flushOdometer,
  mergeDutyState,
  pendingOdometerCount,
  readingProblem,
  startDutyTrip,
} from './odometer';
import { defaultTrackerConfig, loadTrackerConfig, type TrackerConfig } from './storage';

const config: TrackerConfig = {
  ...defaultTrackerConfig,
  deviceId: 'car-1',
  uniqueId: 'phone-1',
  endpoint: 'https://api.example/phone/positions',
  credential: 'secret',
  duty: { status: 'on' },
};

beforeEach(() => {
  values.clear();
  vi.unstubAllGlobals();
});

describe('odometer readings on the phone', () => {
  it('checks the reading before it is saved', () => {
    expect(readingProblem('48102', 48089)).toBeUndefined();
    expect(readingProblem('48000', 48089)).toEqual({ key: 'odometerLower', km: 48089 });
    expect(readingProblem('abc', undefined)).toEqual({ key: 'odometerInvalid' });
    expect(readingProblem('', undefined)).toEqual({ key: 'odometerInvalid' });
  });

  it("keeps the phone's open trip, adopts the server's after a reinstall", () => {
    const server = {
      openDutyTrip: { clientId: 's', startTime: 1, startKm: 10 },
      lastEndReadingKm: 5,
    };
    expect(
      mergeDutyState(
        { localDutyTrip: { clientId: 'l', startTime: 2, startKm: 20 } },
        server,
        false,
      ),
    ).toMatchObject({ localDutyTrip: { clientId: 'l' } });
    expect(mergeDutyState({}, server, false)).toMatchObject({
      localDutyTrip: { clientId: 's' },
      lastEndReadingKm: 5,
    });
    // An End trip still waiting to send: the server's open trip is about to close.
    expect(mergeDutyState({}, server, true).localDutyTrip).toBeUndefined();
    expect(mergeDutyState({ lastEndReadingKm: 30 }, server, false).lastEndReadingKm).toBe(30);
  });

  it('works offline: saves start and end on the phone and sends them in order later', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Network request failed'));
    vi.stubGlobal('fetch', fetchMock);
    const trip = await startDutyTrip(config, 48102, 'file:///start.jpg');
    expect((await loadTrackerConfig()).localDutyTrip).toMatchObject({ startKm: 48102 });
    await endDutyTrip(config, trip, 48115, 'file:///end.jpg');
    const saved = await loadTrackerConfig();
    expect(saved.localDutyTrip).toBeUndefined();
    expect(saved.lastEndReadingKm).toBe(48115);
    await vi.waitFor(async () => expect(await pendingOdometerCount()).toBe(4));

    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: { method?: string; body?: unknown }) => {
        calls.push(`${init?.method ?? 'GET'} ${url.replace('https://api.example', '')}`);
        if (url.endsWith('/phone/photos'))
          return Promise.resolve(
            new Response(JSON.stringify({ photoKey: 'photos/x.jpg', uploadUrl: 'https://s3/put' })),
          );
        if (url.startsWith('file://')) return Promise.resolve(new Response('jpeg'));
        return Promise.resolve(new Response('{}', { status: 200 }));
      }),
    );
    expect(await flushOdometer(config)).toBe(true);
    expect(await pendingOdometerCount()).toBe(0);
    const readings = calls.filter((call) => call.includes('/phone/odometer'));
    expect(readings[0]).toBe('POST /phone/odometer');
    expect(readings[1]).toMatch(/^PATCH \/phone\/odometer\//);
    expect(readings[2]).toBe('POST /phone/odometer');
  });

  it('drops an entry the server refuses instead of retrying it forever', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await startDutyTrip(config, 10, 'file:///a.jpg');
    // Let the background send started by Start trip finish (offline) first.
    await flushOdometer(config);
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ message: 'too old' }), { status: 400 })),
      ),
    );
    expect(await flushOdometer(config)).toBe(true);
    expect(await pendingOdometerCount()).toBe(0);
  });
});
