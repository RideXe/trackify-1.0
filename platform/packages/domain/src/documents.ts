/**
 * Vehicle documents, service plans and renewal reminders (module `documents`). Plain TypeScript
 * with no zod, so the dashboard can import it. Dates are calendar days (YYYY-MM-DD) in the
 * organisation's time zone: a document valid until 2026-12-05 is valid for all of that day.
 * See docs/industry-modules-plan.md, section 7.
 */
import type { VehicleType } from './vehicle';

export const documentTypes = [
  'rc',
  'insurance',
  'puc',
  'permit',
  'fitness',
  'roadTax',
  'ais140',
  'other',
] as const;
export type DocumentType = (typeof documentTypes)[number];

export const documentTypeLabels: Record<DocumentType, string> = {
  rc: 'Registration (RC)',
  insurance: 'Insurance policy',
  puc: 'Pollution (PUC)',
  permit: 'Permit',
  fitness: 'Fitness certificate',
  roadTax: 'Road tax',
  ais140: 'AIS-140 tracker certificate',
  other: 'Other document',
};

/** Vehicles used for hire or goods: permit, fitness and AIS-140 apply only to these. */
export const commercialVehicleTypes: readonly VehicleType[] = [
  'taxi',
  'bus',
  'schoolBus',
  'truck',
  'van',
  'ambulance',
];
const commercialOnly: readonly DocumentType[] = ['permit', 'fitness', 'ais140'];

export function isDocumentType(value: unknown): value is DocumentType {
  return typeof value === 'string' && (documentTypes as readonly string[]).includes(value);
}

/** Whether a document type is asked for on this kind of vehicle. */
export function documentApplies(type: DocumentType, vehicleType: VehicleType | undefined) {
  if (!commercialOnly.includes(type)) return true;
  return vehicleType !== undefined && commercialVehicleTypes.includes(vehicleType);
}

/** Without these (when they apply), a vehicle is not road-legal. */
export const roadLegalDocuments: readonly DocumentType[] = ['insurance', 'puc', 'permit'];

/** Files a document upload may be. */
export const documentContentTypes = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export type DocumentContentType = (typeof documentContentTypes)[number];
export const maxDocumentBytes = 10 * 1024 * 1024;

export type DocumentStatus = 'valid' | 'expiring' | 'expired' | 'lifetime';

/** Days before expiry when a reminder goes out, per document type. Service is by date or km. */
export type ReminderRules = Record<DocumentType | 'service', number[]> & {
  /** Remind this many km before a service due by distance. */
  serviceKmBefore: number;
};

export const defaultReminderRules: ReminderRules = {
  rc: [30, 7],
  insurance: [30, 15, 7, 1],
  puc: [15, 7, 1],
  permit: [60, 30, 15, 7],
  fitness: [60, 30, 15, 7],
  roadTax: [30, 15, 7],
  ais140: [30, 7],
  other: [30, 7],
  service: [15, 7, 1],
  serviceKmBefore: 500,
};

/** Within this many days of expiry a document shows as expiring. */
export const EXPIRING_DAYS = 30;

const DAY_MS = 86_400_000;

export function isCalendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** The calendar day `ms` falls on in a time zone (default Asia/Kolkata). */
export function dayIn(ms: number, timeZone = 'Asia/Kolkata'): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (both calendar days); negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** The instant a wall-clock time happens on a calendar day in a time zone. */
export function zonedTime(
  day: string,
  hour: number,
  timeZone = 'Asia/Kolkata',
  minute = 0,
): number {
  const guess = Date.parse(
    `${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`,
  );
  // The zone's offset at that moment: format the guess in the zone and compare.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(guess));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const asIfUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return guess - (asIfUtc - guess);
}

/** Reminders go out at 9:00 in the organisation's time zone. */
export const REMINDER_HOUR = 9;

export function documentStatus(
  document: { validUntil?: string; lifetime?: boolean },
  today: string,
): DocumentStatus {
  if (document.lifetime || !document.validUntil) return 'lifetime';
  const left = daysBetween(today, document.validUntil);
  if (left < 0) return 'expired';
  return left <= EXPIRING_DAYS ? 'expiring' : 'valid';
}

export interface ReminderPoint {
  at: number;
  /** Unique per document and expiry date: "30d", or "expired:2026-12-06" for daily reminders. */
  label: string;
  daysLeft: number;
}

/** The next 9:00 (reminder time) strictly after `after` in a time zone. */
export function nextNineAm(after: number, timeZone = 'Asia/Kolkata'): number {
  const day = dayIn(after, timeZone);
  const todayNine = zonedTime(day, REMINDER_HOUR, timeZone);
  return todayNine > after ? todayNine : zonedTime(addDays(day, 1), REMINDER_HOUR, timeZone);
}

/**
 * The next reminder strictly after `after`. A document saved inside a reminder window (say, 5 days
 * before expiry with a 7-day rule) gets one catch-up reminder at the next 9:00, labelled with that
 * window; `lastSent` (the label of the reminder just sent) stops the catch-up repeating. Once
 * expired: every day at 9:00 until renewed.
 */
export function nextReminder(
  validUntil: string,
  daysBefore: readonly number[],
  after: number,
  timeZone = 'Asia/Kolkata',
  lastSent?: string,
): ReminderPoint {
  const thresholds = [...new Set(daysBefore.filter((days) => days > 0))].sort((a, b) => b - a);
  const day = dayIn(after, timeZone);
  const todayNine = zonedTime(day, REMINDER_HOUR, timeZone);
  const catchUpAt =
    todayNine > after ? todayNine : zonedTime(addDays(day, 1), REMINDER_HOUR, timeZone);
  const catchUpDay = dayIn(catchUpAt, timeZone);
  const leftAtCatchUp = daysBetween(catchUpDay, validUntil);
  if (leftAtCatchUp < 0)
    return { at: catchUpAt, label: `expired:${catchUpDay}`, daysLeft: leftAtCatchUp };

  const upcoming = thresholds
    .map((days) => ({
      at: zonedTime(addDays(validUntil, -days), REMINDER_HOUR, timeZone),
      label: `${days}d`,
      daysLeft: days,
    }))
    .filter((point) => point.at > after)
    .sort((a, b) => a.at - b.at);
  const first = upcoming[0];
  // The window the catch-up day falls in: the smallest threshold at or above the days left.
  const window = [...thresholds].reverse().find((days) => days >= leftAtCatchUp);
  const windowLabel = window === undefined ? undefined : `${window}d`;
  const windowMissed =
    windowLabel !== undefined && windowLabel !== lastSent && first?.label !== windowLabel;
  if (windowMissed && (!first || catchUpAt < first.at))
    return { at: catchUpAt, label: windowLabel, daysLeft: leftAtCatchUp };
  if (first) return first;
  // Every threshold has passed: the next reminder is the first day after expiry.
  const expiredDay = addDays(validUntil, 1);
  return {
    at: zonedTime(expiredDay, REMINDER_HOUR, timeZone),
    label: `expired:${expiredDay}`,
    daysLeft: -1,
  };
}

/**
 * Whether a vehicle may legally drive, and why not. Only documents that apply to the vehicle
 * type count; a missing road-legal document is not treated as expired (it may be on paper).
 */
export function roadLegal(
  documents: ReadonlyArray<{ type: DocumentType; validUntil?: string; lifetime?: boolean }>,
  vehicleType: VehicleType | undefined,
  today: string,
): { roadLegal: boolean; reasons: DocumentType[] } {
  const reasons = roadLegalDocuments.filter((type) => {
    if (!documentApplies(type, vehicleType)) return false;
    const document = documents.find((item) => item.type === type);
    return document !== undefined && documentStatus(document, today) === 'expired';
  });
  return { roadLegal: reasons.length === 0, reasons };
}

/** Rules as stored, with unknown keys dropped and bad values replaced by the defaults. */
export function toReminderRules(value: unknown): ReminderRules {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const rules = { ...defaultReminderRules };
  for (const key of [...documentTypes, 'service'] as const) {
    const days = record[key];
    if (
      Array.isArray(days) &&
      days.length <= 6 &&
      days.every((day) => Number.isInteger(day) && day >= 1 && day <= 365)
    )
      rules[key] = [...new Set(days as number[])].sort((a, b) => b - a);
  }
  const km = record.serviceKmBefore;
  if (Number.isInteger(km) && (km as number) >= 50 && (km as number) <= 5_000)
    rules.serviceKmBefore = km as number;
  return rules;
}

/**
 * A service plan's next check: its date reminders when a date is set, and a daily 9:00 odometer
 * check when a km reading is set (whichever comes first).
 */
export function servicePlanDueAt(
  plan: { nextDueDate?: string; nextDueKm?: number; lastReminderLabel?: string },
  rules: Pick<ReminderRules, 'service'>,
  after: number,
  timeZone = 'Asia/Kolkata',
): number | undefined {
  const byDate = plan.nextDueDate
    ? nextReminder(plan.nextDueDate, rules.service, after, timeZone, plan.lastReminderLabel).at
    : undefined;
  if (plan.nextDueKm === undefined) return byDate;
  const tomorrow = nextNineAm(after, timeZone);
  return byDate === undefined ? tomorrow : Math.min(byDate, tomorrow);
}
