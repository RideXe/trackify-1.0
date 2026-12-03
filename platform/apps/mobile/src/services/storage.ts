import type { Module } from '@trackify/api-client';
import {
  defaultPauseLimitMinutes,
  defaultTrackerIntervalSeconds,
  type DutyStatus,
  type PauseReason,
  type WarningKind,
} from '@trackify/api-client';
import * as SecureStore from './secure-store';

export interface Duty {
  status: DutyStatus;
  since?: number;
  reason?: PauseReason;
  /** While paused: when tracking resumes by itself. */
  until?: number;
}

export interface TrackerConfig {
  deviceId: string;
  uniqueId: string;
  /** The vehicle's name. */
  name: string;
  endpoint: string;
  credential: string;
  accuracy: 'balanced' | 'high' | 'highest';
  distanceMeters: number;
  /** Set by the administrator in the dashboard, never on the phone. */
  intervalSeconds: number;
  pauseLimitMinutes: number;
  heartbeatSeconds: number;
  buffer: boolean;
  organisation?: string;
  dispatcherPhone?: string;
  driverName?: string;
  duty: Duty;
  /** Warnings already sent for a problem that is still going on, so each is sent once. */
  sentWarnings: Partial<Record<WarningKind, boolean>>;
  /** The driver opened the phone maker's auto-start screen, so stop asking. */
  vendorScreenOpened?: boolean;
  lastReadMessageAt: number;
  /** When the setup code was redeemed; 0 for phones connected before this was recorded. */
  connectedAt: number;
  /** Last time the background task fetched settings (sync interval) from the server. */
  settingsCheckedAt: number;
  /** The organisation's modules, kept so module screens work offline. */
  modules?: Module[];
  /** False when insurance, PUC or permit has expired (module `documents`). */
  roadLegal?: boolean;
  roadLegalReasons?: string[];
  /** Odometer readings (module `odometer`): Start trip and End trip are shown. */
  odometerRequired?: boolean;
  /** The last End trip reading; a new start cannot be lower. */
  lastEndReadingKm?: number;
  /** College bus (module `collegeTransport`): the run now or next, and the student QR link. */
  college?: {
    run?: {
      runId: string;
      routeName: string;
      shift: string;
      status: string;
      scheduledStart: number;
      scheduledEnd: number;
      stops: Array<{ name: string; plannedAt: number; state: string }>;
    };
    busLink?: string;
  };
  /** The duty trip in progress, kept on the phone so End trip works offline. */
  localDutyTrip?: { clientId: string; startTime: number; startKm: number };
}

export const defaultTrackerConfig: TrackerConfig = {
  deviceId: '',
  uniqueId: '',
  name: 'My phone',
  endpoint: '',
  credential: '',
  accuracy: 'high',
  distanceMeters: 0,
  intervalSeconds: defaultTrackerIntervalSeconds,
  pauseLimitMinutes: defaultPauseLimitMinutes,
  heartbeatSeconds: 300,
  buffer: true,
  duty: { status: 'off' },
  sentWarnings: {},
  lastReadMessageAt: 0,
  connectedAt: 0,
  settingsCheckedAt: 0,
};

const configKey = 'tracker-config-v2';
const logsKey = 'tracker-logs-v2';

export async function loadTrackerConfig(): Promise<TrackerConfig> {
  const value = await SecureStore.getItemAsync(configKey);
  if (!value) return defaultTrackerConfig;
  try {
    const saved = JSON.parse(value) as Partial<TrackerConfig>;
    // Phones connected before shifts existed tracked whenever connected: that was "on duty".
    const duty: Duty = saved.duty ?? { status: saved.credential ? 'on' : 'off' };
    return { ...defaultTrackerConfig, ...saved, duty };
  } catch {
    return defaultTrackerConfig;
  }
}

/** Read-modify-write, so a change from the UI and one from the background task do not clash. */
export async function updateTrackerConfig(change: (config: TrackerConfig) => TrackerConfig) {
  const next = change(await loadTrackerConfig());
  await saveTrackerConfig(next);
  return next;
}

export async function clearTrackerConfig() {
  await SecureStore.deleteItemAsync(configKey);
}

export async function saveTrackerConfig(config: TrackerConfig) {
  await SecureStore.setItemAsync(configKey, JSON.stringify(config));
}

export async function readTrackerLogs() {
  const value = await SecureStore.getItemAsync(logsKey);
  return value ? (JSON.parse(value) as string[]) : [];
}

export async function addTrackerLog(message: string) {
  // Also to the system log (adb logcat | grep TrackifyLog), even in release builds, so support
  // can see what the phone did without opening the app.
  console.info(`TrackifyLog ${message}`);
  const current = await readTrackerLogs().catch(() => []);
  const next = [`${new Date().toLocaleString()}  ${message}`, ...current].slice(0, 100);
  await SecureStore.setItemAsync(logsKey, JSON.stringify(next));
}

/** Why the last attempt to reach the server sent no positions. */
export type SyncProblem = 'no-gps' | 'offline' | 'access' | 'server';

/** What actually reached the server; the home screen shows this instead of assuming. */
export interface SyncStatus {
  /** Last time the server accepted anything from this phone: positions or a check-in. */
  contactAt?: number;
  /** Last time it accepted positions. */
  positionsAt?: number;
  problem?: SyncProblem;
}

const syncKey = 'tracker-sync-v1';

export async function readSyncStatus(): Promise<SyncStatus> {
  try {
    const value = await SecureStore.getItemAsync(syncKey);
    return value ? (JSON.parse(value) as SyncStatus) : {};
  } catch {
    return {};
  }
}

/** Merges a change; `problem: undefined` clears the problem. */
export async function noteSync(change: SyncStatus) {
  const next: SyncStatus = { ...(await readSyncStatus()), ...change };
  if ('problem' in change && change.problem === undefined) delete next.problem;
  await SecureStore.setItemAsync(syncKey, JSON.stringify(next));
}

export async function clearSyncStatus() {
  await SecureStore.deleteItemAsync(syncKey);
}

export async function clearTrackerLogs() {
  await SecureStore.deleteItemAsync(logsKey);
}

// Keep each encrypted entry small; SecureStore is intended for small values.
// A bounded ring retains the newest 120 fixes across app restarts.
export interface PendingPosition {
  endpoint: string;
  deviceId: string;
  body: string;
}
const queueKey = 'tracker-upload-queue-v1';
export async function readPendingPositions(): Promise<PendingPosition[]> {
  const head = Number((await SecureStore.getItemAsync(queueKey)) ?? 0);
  const items: PendingPosition[] = [];
  for (let i = Math.max(0, head - 120); i < head; i += 1) {
    const raw = await SecureStore.getItemAsync(`${queueKey}-${i % 120}`);
    if (raw) items.push(JSON.parse(raw) as PendingPosition);
  }
  return items;
}
export async function appendPendingPosition(item: PendingPosition) {
  const head = Number((await SecureStore.getItemAsync(queueKey)) ?? 0);
  await SecureStore.setItemAsync(`${queueKey}-${head % 120}`, JSON.stringify(item));
  await SecureStore.setItemAsync(queueKey, String(head + 1));
}
export async function removeFirstPendingPosition() {
  const head = Number((await SecureStore.getItemAsync(queueKey)) ?? 0);
  for (let i = Math.max(0, head - 120); i < head; i += 1) {
    const key = `${queueKey}-${i % 120}`;
    if (await SecureStore.getItemAsync(key)) {
      await SecureStore.deleteItemAsync(key);
      return;
    }
  }
}
