import { describe, expect, it, vi } from 'vitest';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { decodeTime } from 'ulid';
import { DynamoActivityStore } from '../src/activity-store';

function storeWith(send: ReturnType<typeof vi.fn>) {
  return new DynamoActivityStore({ send } as unknown as DynamoDBDocumentClient, 'core');
}
const input = (send: ReturnType<typeof vi.fn>, call = 0) =>
  (send.mock.calls[call]?.[0] as { input: Record<string, unknown> }).input;

describe('driver activity log', () => {
  it('files entries under the vehicle, keyed by arrival time', async () => {
    const send = vi.fn().mockResolvedValue({});
    const entry = await storeWith(send).append(
      't',
      { deviceId: 'd', type: 'sos', at: 1_000 },
      1_800_000_000_000,
    );
    const item = input(send).Item as Record<string, unknown>;
    expect(item.pk).toBe('TENANT#t#DEVICE#d');
    expect(item.sk).toBe(`LOG#${entry.entryId}`);
    expect(decodeTime(entry.entryId)).toBe(1_800_000_000_000);
    expect(entry.at).toBe(1_000);
  });

  it('reads a time window newest first and strips storage keys', async () => {
    const send = vi.fn().mockResolvedValue({
      Items: [{ pk: 'x', sk: 'y', tenantId: 't', entryId: 'e', type: 'message', text: 'hi' }],
    });
    const items = await storeWith(send).list('t', 'd', 0, 1_800_000_000_000, 50, 'message');
    const query = input(send);
    expect(query.ScanIndexForward).toBe(false);
    expect(query.FilterExpression).toBe('#type = :type');
    expect(items).toEqual([{ entryId: 'e', type: 'message', text: 'hi' }]);
  });
});

describe('duty state', () => {
  it('clears the pause fields when a driver resumes', async () => {
    const send = vi.fn().mockResolvedValue({ Attributes: { pk: 'p' } });
    await storeWith(send).setDuty('t', 'd', {
      dutyStatus: 'on',
      dutySince: 5,
      pauseReason: null,
      pauseUntil: null,
    });
    expect(input(send).UpdateExpression).toBe(
      'SET #dutyStatus = :dutyStatus, #dutySince = :dutySince REMOVE #pauseReason, #pauseUntil',
    );
  });
});

describe('organisation industries', () => {
  it('reads organisations saved before industries existed', async () => {
    const send = vi.fn().mockResolvedValue({ Item: { tenantId: 't', name: 'Fleet' } });
    expect(await storeWith(send).organisation('t')).toMatchObject({
      industries: [],
      moduleOverrides: { add: [], remove: [] },
    });
  });

  it('drops unknown names when reading', async () => {
    const send = vi.fn().mockResolvedValue({
      Item: {
        tenantId: 't',
        name: 'College',
        industries: ['collegeTransport', 'unknown'],
        moduleOverrides: { add: ['odometer', 'bogus'] },
      },
    });
    expect(await storeWith(send).organisation('t')).toMatchObject({
      industries: ['collegeTransport'],
      moduleOverrides: { add: ['odometer'], remove: [] },
    });
  });

  it('saves only known industries and modules on the organisation item', async () => {
    const send = vi.fn().mockResolvedValue({ Attributes: { tenantId: 't', name: 'Fleet' } });
    await storeWith(send).setIndustries('t', ['cabOperator', 'nope' as never], {
      add: ['studentAccess'],
      remove: [],
    });
    const update = input(send);
    expect(update.Key).toEqual({ pk: 'TENANT#t', sk: 'META' });
    expect(update.ExpressionAttributeValues).toEqual({
      ':industries': ['cabOperator'],
      ':moduleOverrides': { add: ['studentAccess'], remove: [] },
    });
  });
});

describe('listing organisations', () => {
  it('reads every page of organisation items, sorted by name', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        Items: [{ tenantId: 'b', name: 'Zeta' }],
        LastEvaluatedKey: { pk: 'x', sk: 'y' },
      })
      .mockResolvedValueOnce({ Items: [{ tenantId: 'a', name: 'Alpha' }] });
    const organisations = await storeWith(send).listOrganisations();
    expect(organisations.map((organisation) => organisation.name)).toEqual(['Alpha', 'Zeta']);
    expect(input(send, 1).ExclusiveStartKey).toEqual({ pk: 'x', sk: 'y' });
    expect(input(send).FilterExpression).toBe('sk = :meta AND begins_with(pk, :tenant)');
  });
});

describe('system alerts', () => {
  const alert = {
    tenantId: 't',
    deviceId: 'd',
    deviceName: 'Bus 7',
    kind: 'document-expiring' as const,
    severity: 'warning' as const,
    createdAt: 1_800_000_000_000,
    note: 'PUC expires in 7 days',
  };

  it('writes the alert and a once-only key together', async () => {
    const send = vi.fn().mockResolvedValue({});
    const stored = await storeWith(send).createSystemAlert(alert, 'doc:d:puc:2026-12-31:7d');
    expect(stored).toMatchObject({
      type: 'system',
      status: 'open',
      entryId: 'doc:d:puc:2026-12-31:7d',
    });
    const items = input(send).TransactItems as Array<{ Put: { Item: Record<string, unknown> } }>;
    expect(items[0]!.Put.Item.pk).toBe('ALERTKEY#t#doc:d:puc:2026-12-31:7d');
    expect(items[1]!.Put.Item.sk).toBe(`ALERT#${stored!.alertId}`);
  });

  it('skips an alert whose key was already used', async () => {
    const cancelled = Object.assign(new Error('cancelled'), {
      name: 'TransactionCanceledException',
    });
    const send = vi.fn().mockRejectedValue(cancelled);
    expect(await storeWith(send).createSystemAlert(alert, 'k')).toBeUndefined();
  });
});
