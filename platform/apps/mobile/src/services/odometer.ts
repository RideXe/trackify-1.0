import { DisconnectedError, phoneRequest, RejectedError, uploadPhoto } from './phone-api';
import * as SecureStore from './secure-store';
import { addTrackerLog, updateTrackerConfig, type TrackerConfig } from './storage';

/**
 * Start trip and End trip with odometer readings (module `odometer`). Everything is saved on the
 * phone first and sent in order when there is signal: a reading, then its photo. A photo that
 * cannot upload never holds up the trip; the server marks it missing until it arrives. Every
 * request carries the trip's client id, so resending is always safe.
 */

export interface LocalDutyTrip {
  clientId: string;
  startTime: number;
  startKm: number;
}

type QueuedItem =
  | {
      deviceId: string;
      kind: 'reading';
      body: {
        clientId: string;
        kind: 'start' | 'end';
        readingKm: number;
        takenAt: number;
        startTime?: number;
        latitude?: number;
        longitude?: number;
      };
    }
  | {
      deviceId: string;
      kind: 'photo';
      clientId: string;
      startTime: number;
      photoKind: 'start' | 'end';
      uri: string;
    };

const queueKey = 'odometer-queue-v1';
const maxQueued = 100;

async function read(): Promise<QueuedItem[]> {
  const value = await SecureStore.getItemAsync(queueKey);
  if (!value) return [];
  try {
    return JSON.parse(value) as QueuedItem[];
  } catch {
    return [];
  }
}

async function write(items: QueuedItem[]) {
  await SecureStore.setItemAsync(queueKey, JSON.stringify(items.slice(-maxQueued)));
}

function newClientId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Why a reading cannot be used, or undefined when it is fine. */
export function readingProblem(
  value: string,
  minimum: number | undefined,
): { key: 'odometerInvalid' } | { key: 'odometerLower'; km: number } | undefined {
  const reading = Number(value.trim());
  if (!value.trim() || !Number.isFinite(reading) || reading < 0 || reading > 9_999_999)
    return { key: 'odometerInvalid' };
  if (minimum !== undefined && reading < minimum) return { key: 'odometerLower', km: minimum };
  return undefined;
}

let flushing: Promise<boolean> | undefined;

/** Sends queued readings and photos in order. Resolves true when nothing is left waiting. */
export function flushOdometer(config: TrackerConfig): Promise<boolean> {
  flushing ??= (async () => {
    try {
      let items = await read();
      while (items.length) {
        const [next] = items;
        if (next.deviceId === config.deviceId) {
          try {
            if (next.kind === 'reading') {
              await phoneRequest(config, '/phone/odometer', { method: 'POST', body: next.body });
            } else {
              const photoKey = await uploadPhoto(config, next.uri);
              await phoneRequest(config, `/phone/odometer/${encodeURIComponent(next.clientId)}`, {
                method: 'PATCH',
                body: { startTime: next.startTime, kind: next.photoKind, photoKey },
              });
            }
          } catch (error) {
            if (error instanceof DisconnectedError) throw error;
            if (!(error instanceof RejectedError)) return false;
            await addTrackerLog(`Odometer entry not accepted: ${error.message}`);
          }
        }
        items = (await read()).slice(1);
        await write(items);
      }
      return true;
    } finally {
      flushing = undefined;
    }
  })();
  return flushing;
}

async function enqueue(config: TrackerConfig, ...added: QueuedItem[]) {
  await flushing?.catch(() => undefined);
  await write([...(await read()), ...added]);
  void flushOdometer(config).catch(() => undefined);
}

export async function startDutyTrip(
  config: TrackerConfig,
  readingKm: number,
  photoUri: string,
  position?: { latitude: number; longitude: number },
): Promise<LocalDutyTrip> {
  const trip: LocalDutyTrip = {
    clientId: newClientId(),
    startTime: Date.now(),
    startKm: readingKm,
  };
  await updateTrackerConfig((current) => ({ ...current, localDutyTrip: trip }));
  await enqueue(
    config,
    {
      deviceId: config.deviceId,
      kind: 'reading',
      body: {
        clientId: trip.clientId,
        kind: 'start',
        readingKm,
        takenAt: trip.startTime,
        ...position,
      },
    },
    {
      deviceId: config.deviceId,
      kind: 'photo',
      clientId: trip.clientId,
      startTime: trip.startTime,
      photoKind: 'start',
      uri: photoUri,
    },
  );
  return trip;
}

export async function endDutyTrip(
  config: TrackerConfig,
  trip: LocalDutyTrip,
  readingKm: number,
  photoUri: string,
  position?: { latitude: number; longitude: number },
) {
  await updateTrackerConfig((current) => ({
    ...current,
    localDutyTrip: undefined,
    lastEndReadingKm: readingKm,
  }));
  await enqueue(
    config,
    {
      deviceId: config.deviceId,
      kind: 'reading',
      body: {
        clientId: trip.clientId,
        kind: 'end',
        startTime: trip.startTime,
        readingKm,
        takenAt: Date.now(),
        ...position,
      },
    },
    {
      deviceId: config.deviceId,
      kind: 'photo',
      clientId: trip.clientId,
      startTime: trip.startTime,
      photoKind: 'end',
      uri: photoUri,
    },
  );
}

export async function pendingOdometerCount() {
  return (await read()).length;
}

/**
 * Merges what the server knows into the phone's view. The phone's own open trip wins (its start
 * may still be queued); the server's is adopted when the phone has none (e.g. after reinstall).
 */
export function mergeDutyState(
  local: Pick<TrackerConfig, 'localDutyTrip' | 'lastEndReadingKm'>,
  server: { openDutyTrip?: LocalDutyTrip; lastEndReadingKm?: number },
  pendingEnd: boolean,
) {
  const lastEndReadingKm = Math.max(local.lastEndReadingKm ?? 0, server.lastEndReadingKm ?? 0);
  const localDutyTrip = local.localDutyTrip ?? (pendingEnd ? undefined : server.openDutyTrip);
  return { localDutyTrip, lastEndReadingKm: lastEndReadingKm || undefined };
}

/** Whether an End trip for this trip is still waiting in the queue. */
export async function endQueuedFor(clientId: string | undefined) {
  if (!clientId) return false;
  return (await read()).some(
    (item) =>
      item.kind === 'reading' && item.body.kind === 'end' && item.body.clientId === clientId,
  );
}
