import {
  createDocumentClient,
  DynamoActivityStore,
  DynamoDocumentStore,
  DynamoFleetStore,
  renewalShards,
  type DueReminder,
  type FleetAlert,
} from '@trackify/data';
import {
  dayIn,
  daysBetween,
  documentTypeLabels,
  effectiveModules,
  isDocumentType,
  nextNineAm,
  nextReminder,
  roadLegal,
  servicePlanDueAt,
  toReminderRules,
  toVehicleType,
  type DocumentType,
  type ReminderRules,
  type SystemAlertKind,
} from '@trackify/domain';

/**
 * Hourly renewal job (module `documents`): finds documents and service plans whose reminder is
 * due through the sharded byDueTime index, raises one in-app alert per reminder (never twice:
 * each has a dedupe key), tells the driver about PUC and service, refreshes the road-legal flag,
 * and moves each item to its next reminder. See docs/industry-modules-plan.md, section 7.
 */

export interface RenewalDeps {
  dueReminders(shard: string, now: number, limit: number): Promise<DueReminder[]>;
  dueItem(key: DueReminder): Promise<Record<string, unknown> | undefined>;
  scheduleNext(
    key: DueReminder,
    expectedDueAt: number,
    next: { dueAt?: number; lastReminderLabel: string },
  ): Promise<boolean>;
  reminderRules(tenantId: string): Promise<ReminderRules>;
  listDocuments(
    tenantId: string,
    deviceId: string,
  ): Promise<Array<{ type: DocumentType; validUntil?: string; lifetime?: boolean }>>;
  organisation(
    tenantId: string,
  ): Promise<{ timeZone?: string; industries?: string[]; moduleOverrides?: object } | undefined>;
  getDevice(
    tenantId: string,
    deviceId: string,
  ): Promise<{ name?: string; vehicleType?: string; driverId?: string } | undefined>;
  odometerKm(tenantId: string, deviceId: string): Promise<number | undefined>;
  setRoadLegal(
    tenantId: string,
    deviceId: string,
    value: { roadLegal: boolean; roadLegalReasons: string[] },
  ): Promise<unknown>;
  createSystemAlert(
    alert: Omit<FleetAlert, 'alertId' | 'status' | 'type' | 'entryId'> & { kind: SystemAlertKind },
    dedupeKey: string,
  ): Promise<FleetAlert | undefined>;
  messageDriver(tenantId: string, deviceId: string, text: string, at: number): Promise<void>;
}

const PAGE = 200;
/** Stops a backlog from running past the Lambda timeout; the rest go next hour. */
const MAX_PAGES_PER_SHARD = 10;
const driverTold: ReadonlySet<DocumentType | 'service'> = new Set(['puc', 'service']);

const longDate = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

function leftText(days: number) {
  if (days > 1) return `in ${days} days`;
  if (days === 1) return 'tomorrow';
  if (days === 0) return 'today';
  return days === -1 ? '1 day ago' : `${-days} days ago`;
}

export async function runRenewals(deps: RenewalDeps, now: number) {
  let sent = 0;
  let checked = 0;
  for (const shard of renewalShards) {
    for (let page = 0; page < MAX_PAGES_PER_SHARD; page++) {
      const due = await deps.dueReminders(shard, now, PAGE);
      for (const key of due) {
        checked++;
        try {
          if (await handleDue(deps, key, now)) sent++;
        } catch (error) {
          // One bad item must not stop the rest; it stays due and is retried next hour.
          console.error('renewal reminder failed', { key, error });
        }
      }
      if (due.length < PAGE) break;
    }
  }
  return { checked, sent };
}

async function handleDue(deps: RenewalDeps, key: DueReminder, now: number): Promise<boolean> {
  const item = await deps.dueItem(key);
  const dueAt = Number(item?.dueAt);
  if (!item || !Number.isFinite(dueAt) || item.deletedAt !== undefined) return false;
  const tenantId = String(item.tenantId);
  const deviceId = String(item.deviceId);
  const organisation = await deps.organisation(tenantId);
  const timeZone = organisation?.timeZone ?? 'Asia/Kolkata';
  const lastSent = typeof item.lastReminderLabel === 'string' ? item.lastReminderLabel : undefined;
  // Module switched off: check again tomorrow, so switching it back on resumes reminders.
  if (!effectiveModules(organisation ?? {}).includes('documents')) {
    await deps.scheduleNext(key, dueAt, {
      dueAt: nextNineAm(now, timeZone),
      lastReminderLabel: lastSent ?? '',
    });
    return false;
  }
  const device = await deps.getDevice(tenantId, deviceId);
  if (!device) {
    // The vehicle was removed: no more reminders.
    await deps.scheduleNext(key, dueAt, { lastReminderLabel: lastSent ?? 'removed' });
    return false;
  }
  const rules = toReminderRules(await deps.reminderRules(tenantId));
  const today = dayIn(now, timeZone);
  const vehicleName = device.name ?? 'Vehicle';
  const base = { tenantId, deviceId, deviceName: vehicleName, createdAt: now };

  if (key.sk.startsWith('DOC#')) {
    const type = item.type;
    const validUntil = typeof item.validUntil === 'string' ? item.validUntil : undefined;
    if (!isDocumentType(type) || !validUntil) {
      await deps.scheduleNext(key, dueAt, { lastReminderLabel: lastSent ?? '' });
      return false;
    }
    // The reminder this due time stands for.
    const point = nextReminder(validUntil, rules[type], dueAt - 1, timeZone, lastSent);
    const days = daysBetween(today, validUntil);
    const expired = days < 0;
    const label = documentTypeLabels[type];
    const note = expired
      ? `${label} expired ${leftText(days)} (${longDate(validUntil)}). Upload the renewal.`
      : `${label} expires ${leftText(days)} (${longDate(validUntil)}).`;
    const alert = await deps.createSystemAlert(
      {
        ...base,
        kind: expired ? 'document-expired' : 'document-expiring',
        severity: expired ? 'high' : 'warning',
        note,
      },
      `doc:${deviceId}:${type}:${validUntil}:${point.label}`,
    );
    if (alert && driverTold.has(type))
      await deps.messageDriver(tenantId, deviceId, `Trackify: ${vehicleName} · ${note}`, now);
    if (expired) {
      const documents = await deps.listDocuments(tenantId, deviceId);
      const legal = roadLegal(documents, toVehicleType(device.vehicleType), today);
      await deps.setRoadLegal(tenantId, deviceId, {
        roadLegal: legal.roadLegal,
        roadLegalReasons: legal.reasons,
      });
    }
    const next = nextReminder(validUntil, rules[type], dueAt, timeZone, point.label);
    await deps.scheduleNext(key, dueAt, { dueAt: next.at, lastReminderLabel: point.label });
    return alert !== undefined;
  }

  if (key.sk.startsWith('SERVICEPLAN#')) {
    const nextDueDate = typeof item.nextDueDate === 'string' ? item.nextDueDate : undefined;
    const nextDueKm = typeof item.nextDueKm === 'number' ? item.nextDueKm : undefined;
    let raised = false;
    let label = lastSent ?? '';
    if (nextDueDate) {
      const point = nextReminder(nextDueDate, rules.service, dueAt - 1, timeZone, lastSent);
      // Only when this due time is a date reminder (a km-only morning check is not).
      if (point.at === dueAt) {
        const days = daysBetween(today, nextDueDate);
        const created = await deps.createSystemAlert(
          {
            ...base,
            kind: 'service-due',
            severity: days < 0 ? 'high' : 'warning',
            note:
              days < 0
                ? `Service overdue since ${longDate(nextDueDate)}.`
                : `Service due ${leftText(days)} (${longDate(nextDueDate)}).`,
          },
          `service:${deviceId}:date:${nextDueDate}:${point.label}`,
        );
        raised ||= created !== undefined;
        label = point.label;
      }
    }
    if (nextDueKm !== undefined) {
      const odometer = await deps.odometerKm(tenantId, deviceId);
      if (odometer !== undefined && odometer >= nextDueKm - rules.serviceKmBefore) {
        const reached = odometer >= nextDueKm;
        const created = await deps.createSystemAlert(
          {
            ...base,
            kind: 'service-due',
            severity: reached ? 'high' : 'warning',
            note: reached
              ? `Service due at ${nextDueKm.toLocaleString('en-IN')} km; the vehicle is at ${Math.round(odometer).toLocaleString('en-IN')} km.`
              : `Service due in ${Math.round(nextDueKm - odometer).toLocaleString('en-IN')} km (at ${nextDueKm.toLocaleString('en-IN')} km).`,
          },
          `service:${deviceId}:km:${nextDueKm}:${reached ? 'due' : 'soon'}`,
        );
        raised ||= created !== undefined;
      }
    }
    if (raised)
      await deps.messageDriver(
        tenantId,
        deviceId,
        `Trackify: ${vehicleName} is due for service. Please tell the office.`,
        now,
      );
    const nextAt = servicePlanDueAt(
      { nextDueDate, nextDueKm, lastReminderLabel: label },
      rules,
      dueAt,
      timeZone,
    );
    await deps.scheduleNext(key, dueAt, { dueAt: nextAt, lastReminderLabel: label });
    return raised;
  }

  return false;
}

function depsFromEnvironment(): RenewalDeps {
  const required = (name: string) => {
    const value = process.env[name];
    if (!value) throw new Error(`${name} is required`);
    return value;
  };
  const client = createDocumentClient();
  const core = required('CORE_TABLE');
  const documents = new DynamoDocumentStore(client, core);
  const activity = new DynamoActivityStore(client, core);
  const fleet = new DynamoFleetStore(client, core, required('DEVICE_STATE_TABLE'), 'unused');
  return {
    dueReminders: (shard, now, limit) => documents.dueReminders(shard, now, limit),
    dueItem: (key) => documents.dueItem(key),
    scheduleNext: (key, expected, next) => documents.scheduleNext(key, expected, next),
    reminderRules: (tenantId) => documents.reminderRules(tenantId),
    listDocuments: (tenantId, deviceId) => documents.listDocuments(tenantId, deviceId),
    organisation: (tenantId) => activity.organisation(tenantId),
    getDevice: (tenantId, deviceId) => fleet.getDevice(tenantId, deviceId),
    odometerKm: async (tenantId, deviceId) => {
      const state = await fleet.deviceState(tenantId, deviceId);
      const metres = (state as { odometerM?: unknown } | undefined)?.odometerM;
      return typeof metres === 'number' ? metres / 1000 : undefined;
    },
    setRoadLegal: (tenantId, deviceId, value) => fleet.setRoadLegal(tenantId, deviceId, value),
    createSystemAlert: (alert, key) => activity.createSystemAlert(alert, key),
    messageDriver: async (tenantId, deviceId, text, at) => {
      await activity.append(tenantId, { deviceId, type: 'message', at, text, sentBy: 'Trackify' });
    },
  };
}

export const handler = async () => {
  const result = await runRenewals(depsFromEnvironment(), Date.now());
  console.info('renewals done', result);
  return result;
};
