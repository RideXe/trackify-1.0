import { describe, expect, it } from 'vitest';
import {
  addDays,
  dayIn,
  daysBetween,
  documentApplies,
  documentStatus,
  isCalendarDay,
  nextNineAm,
  nextReminder,
  roadLegal,
  toReminderRules,
  zonedTime,
} from '../src/index';

const IST = 'Asia/Kolkata';
const nine = (day: string) => zonedTime(day, 9, IST);

describe('calendar days', () => {
  it('works in the organisation time zone', () => {
    // 20:00 UTC on 4 Dec is 01:30 on 5 Dec in India.
    expect(dayIn(Date.UTC(2026, 11, 4, 20, 0), IST)).toBe('2026-12-05');
    expect(zonedTime('2026-12-05', 9, IST)).toBe(Date.UTC(2026, 11, 5, 3, 30));
    expect(zonedTime('2026-07-01', 9, 'Europe/London')).toBe(Date.UTC(2026, 6, 1, 8, 0));
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(daysBetween('2026-12-01', '2026-12-08')).toBe(7);
    expect(isCalendarDay('2026-02-30')).toBe(false);
    expect(isCalendarDay('2026-02-28')).toBe(true);
  });
});

describe('document status and type', () => {
  it('shows expiring within 30 days and expired after the last valid day', () => {
    expect(documentStatus({ validUntil: '2026-12-05' }, '2026-12-05')).toBe('expiring');
    expect(documentStatus({ validUntil: '2026-12-05' }, '2026-12-06')).toBe('expired');
    expect(documentStatus({ validUntil: '2027-06-01' }, '2026-12-05')).toBe('valid');
    expect(documentStatus({ lifetime: true }, '2026-12-05')).toBe('lifetime');
  });

  it('asks for permit and fitness only on commercial vehicles', () => {
    expect(documentApplies('permit', 'taxi')).toBe(true);
    expect(documentApplies('permit', 'car')).toBe(false);
    expect(documentApplies('fitness', 'schoolBus')).toBe(true);
    expect(documentApplies('insurance', 'scooter')).toBe(true);
  });

  it('is not road-legal with an expired insurance, PUC or (commercial) permit', () => {
    const today = '2026-12-05';
    expect(roadLegal([{ type: 'puc', validUntil: '2026-12-01' }], 'car', today)).toEqual({
      roadLegal: false,
      reasons: ['puc'],
    });
    expect(roadLegal([{ type: 'permit', validUntil: '2026-12-01' }], 'car', today).roadLegal).toBe(
      true,
    );
    expect(
      roadLegal([{ type: 'permit', validUntil: '2026-12-01' }], 'taxi', today).reasons,
    ).toEqual(['permit']);
    // Missing papers are not "expired": they may be on paper only.
    expect(roadLegal([], 'taxi', today).roadLegal).toBe(true);
  });
});

describe('next reminder', () => {
  const rules = [30, 15, 7, 1];
  const validUntil = '2026-12-31';

  it('waits for the first threshold when saved early', () => {
    expect(nextReminder(validUntil, rules, Date.UTC(2026, 9, 1), IST)).toEqual({
      at: nine('2026-12-01'),
      label: '30d',
      daysLeft: 30,
    });
  });

  it('walks through the thresholds, then reminds daily after expiry', () => {
    let after = nine('2026-12-01');
    const labels: string[] = [];
    let lastSent: string | undefined = '30d';
    for (let index = 0; index < 5; index++) {
      const next = nextReminder(validUntil, rules, after, IST, lastSent);
      labels.push(next.label);
      after = next.at;
      lastSent = next.label;
    }
    expect(labels).toEqual(['15d', '7d', '1d', 'expired:2027-01-01', 'expired:2027-01-02']);
  });

  it('catches up once when saved inside a window, without repeating', () => {
    // 5 days left: the 7-day reminder already passed, so one goes out at the next 9:00.
    const saved = Date.UTC(2026, 11, 26, 6, 0); // 11:30 IST on 26 Dec
    const first = nextReminder(validUntil, rules, saved, IST);
    expect(first).toMatchObject({ at: nine('2026-12-27'), label: '7d' });
    const second = nextReminder(validUntil, rules, first.at, IST, first.label);
    expect(second).toMatchObject({ at: nine('2026-12-30'), label: '1d' });
  });

  it('uses the threshold itself when saved on its day before 9:00', () => {
    const early = Date.UTC(2026, 11, 24, 1, 0); // 06:30 IST on 24 Dec, 7 days left
    expect(nextReminder(validUntil, rules, early, IST)).toMatchObject({
      at: nine('2026-12-24'),
      label: '7d',
    });
  });

  it('starts daily reminders for a document saved already expired', () => {
    const saved = Date.UTC(2027, 0, 5, 6, 0);
    expect(nextReminder(validUntil, rules, saved, IST)).toMatchObject({
      at: nine('2027-01-06'),
      label: 'expired:2027-01-06',
    });
  });
});

describe('reminder rules', () => {
  it('keeps valid rules and falls back for bad ones', () => {
    const rules = toReminderRules({ puc: [1, 7, 7, 15], insurance: [0], serviceKmBefore: 10 });
    expect(rules.puc).toEqual([15, 7, 1]);
    expect(rules.insurance).toEqual([30, 15, 7, 1]);
    expect(rules.serviceKmBefore).toBe(500);
  });
});

describe('next 9:00', () => {
  it('is today before 9:00 and tomorrow after', () => {
    expect(nextNineAm(Date.UTC(2026, 11, 5, 2, 0), IST)).toBe(nine('2026-12-05'));
    expect(nextNineAm(Date.UTC(2026, 11, 5, 3, 30), IST)).toBe(nine('2026-12-06'));
  });
});
