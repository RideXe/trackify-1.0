import { describe, expect, it, vi } from 'vitest';
import { defaultReminderRules, zonedTime } from '@trackify/domain';
import { runRenewals, type RenewalDeps } from '../src/renewals';

const nine = (day: string) => zonedTime(day, 9, 'Asia/Kolkata');

function deps(
  item: Record<string, unknown>,
  options: { industries?: string[]; odometerKm?: number; device?: boolean } = {},
) {
  const key = { pk: 'TENANT#t', sk: String(item.sk) };
  const fake = {
    dueReminders: vi.fn((shard: string) => Promise.resolve(shard === 'RENEW#0' ? [key] : [])),
    dueItem: vi.fn().mockResolvedValue({ tenantId: 't', deviceId: 'd', ...item }),
    scheduleNext: vi.fn().mockResolvedValue(true),
    reminderRules: vi.fn().mockResolvedValue(defaultReminderRules),
    listDocuments: vi.fn().mockResolvedValue([{ type: 'puc', validUntil: item.validUntil }]),
    organisation: vi.fn().mockResolvedValue({ industries: options.industries ?? ['cabOperator'] }),
    getDevice: vi
      .fn()
      .mockResolvedValue(
        options.device === false ? undefined : { name: 'KA 01 AB 1234', vehicleType: 'taxi' },
      ),
    odometerKm: vi.fn().mockResolvedValue(options.odometerKm),
    setRoadLegal: vi.fn().mockResolvedValue(true),
    createSystemAlert: vi.fn<(alert: object, key: string) => Promise<object | undefined>>((alert) =>
      Promise.resolve({ ...alert, alertId: 'a' }),
    ),
    messageDriver: vi.fn().mockResolvedValue(undefined),
  };
  return { fake, deps: fake as unknown as RenewalDeps };
}

describe('renewal job: documents', () => {
  it('raises the 7-day reminder, tells the driver about PUC and schedules the 1-day one', async () => {
    const dueAt = nine('2026-12-24');
    const { fake, deps: d } = deps({
      sk: 'DOC#d#puc',
      type: 'puc',
      validUntil: '2026-12-31',
      dueAt,
      lastReminderLabel: '15d',
    });
    expect(await runRenewals(d, dueAt + 60_000)).toEqual({ checked: 1, sent: 1 });
    const [alert, key] = fake.createSystemAlert.mock.calls[0] as unknown as [
      { kind: string; note: string },
      string,
    ];
    expect(alert.kind).toBe('document-expiring');
    expect(alert.note).toContain('in 7 days');
    expect(key).toBe('doc:d:puc:2026-12-31:7d');
    expect(fake.messageDriver).toHaveBeenCalled();
    expect(fake.scheduleNext).toHaveBeenCalledWith(expect.anything(), dueAt, {
      dueAt: nine('2026-12-30'),
      lastReminderLabel: '7d',
    });
    expect(fake.setRoadLegal).not.toHaveBeenCalled();
  });

  it('marks the vehicle not road-legal once a road-legal document has expired', async () => {
    const dueAt = nine('2027-01-01');
    const { fake, deps: d } = deps({
      sk: 'DOC#d#puc',
      type: 'puc',
      validUntil: '2026-12-31',
      dueAt,
      lastReminderLabel: '1d',
    });
    await runRenewals(d, dueAt + 60_000);
    expect(fake.createSystemAlert.mock.calls[0]?.[0]).toMatchObject({
      kind: 'document-expired',
      severity: 'high',
    });
    expect(fake.setRoadLegal).toHaveBeenCalledWith('t', 'd', {
      roadLegal: false,
      roadLegalReasons: ['puc'],
    });
    expect(fake.scheduleNext.mock.calls[0]?.[2]).toEqual({
      dueAt: nine('2027-01-02'),
      lastReminderLabel: 'expired:2027-01-01',
    });
  });

  it('does not message the driver about insurance, and not twice for a repeated reminder', async () => {
    const dueAt = nine('2026-12-01');
    const { fake, deps: d } = deps({
      sk: 'DOC#d#insurance',
      type: 'insurance',
      validUntil: '2026-12-31',
      dueAt,
    });
    fake.createSystemAlert.mockResolvedValue(undefined);
    expect((await runRenewals(d, dueAt)).sent).toBe(0);
    expect(fake.messageDriver).not.toHaveBeenCalled();
    expect(fake.scheduleNext).toHaveBeenCalled();
  });

  it('pauses reminders while the module is off and stops them for removed vehicles', async () => {
    const dueAt = nine('2026-12-24');
    const off = deps(
      { sk: 'DOC#d#puc', type: 'puc', validUntil: '2026-12-31', dueAt },
      { industries: ['general'] },
    );
    off.fake.organisation.mockResolvedValue({
      industries: ['general'],
      moduleOverrides: { add: [], remove: ['documents'] },
    });
    await runRenewals(off.deps, dueAt + 1);
    expect(off.fake.createSystemAlert).not.toHaveBeenCalled();
    expect(off.fake.scheduleNext.mock.calls[0]?.[2]).toMatchObject({ dueAt: nine('2026-12-25') });
    const removed = deps(
      { sk: 'DOC#d#puc', type: 'puc', validUntil: '2026-12-31', dueAt },
      { device: false },
    );
    await runRenewals(removed.deps, dueAt + 1);
    expect(removed.fake.scheduleNext.mock.calls[0]?.[2]).not.toHaveProperty('dueAt');
  });

  it('keeps going when one item fails', async () => {
    const dueAt = nine('2026-12-24');
    const { fake, deps: d } = deps({
      sk: 'DOC#d#puc',
      type: 'puc',
      validUntil: '2026-12-31',
      dueAt,
    });
    fake.createSystemAlert.mockRejectedValue(new Error('boom'));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await runRenewals(d, dueAt)).toEqual({ checked: 1, sent: 0 });
    errors.mockRestore();
  });
});

describe('renewal job: service', () => {
  it('reminds by km when the vehicle is within the margin, then checks again tomorrow', async () => {
    const dueAt = nine('2026-12-05');
    const { fake, deps: d } = deps(
      { sk: 'SERVICEPLAN#d', nextDueKm: 10_000, dueAt },
      { odometerKm: 9_700 },
    );
    await runRenewals(d, dueAt + 1);
    const [alert, key] = fake.createSystemAlert.mock.calls[0] as unknown as [
      { kind: string; note: string },
      string,
    ];
    expect(alert.kind).toBe('service-due');
    expect(alert.note).toContain('300 km');
    expect(key).toBe('service:d:km:10000:soon');
    expect(fake.scheduleNext.mock.calls[0]?.[2]).toMatchObject({ dueAt: nine('2026-12-06') });
  });

  it('stays quiet while the vehicle is far from its service km', async () => {
    const dueAt = nine('2026-12-05');
    const { fake, deps: d } = deps(
      { sk: 'SERVICEPLAN#d', nextDueKm: 10_000, dueAt },
      { odometerKm: 5_000 },
    );
    await runRenewals(d, dueAt + 1);
    expect(fake.createSystemAlert).not.toHaveBeenCalled();
    expect(fake.messageDriver).not.toHaveBeenCalled();
  });

  it('reminds on service date thresholds', async () => {
    const dueAt = nine('2027-01-25');
    const { fake, deps: d } = deps({
      sk: 'SERVICEPLAN#d',
      nextDueDate: '2027-02-01',
      dueAt,
      lastReminderLabel: '15d',
    });
    await runRenewals(d, dueAt + 1);
    expect(fake.createSystemAlert.mock.calls[0]?.[1]).toBe('service:d:date:2027-02-01:7d');
  });
});
