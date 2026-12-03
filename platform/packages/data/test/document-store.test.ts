import { describe, expect, it, vi } from 'vitest';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { DynamoDocumentStore, renewalShard, renewalShards } from '../src/document-store';

function storeWith(send: ReturnType<typeof vi.fn>) {
  return new DynamoDocumentStore({ send } as unknown as DynamoDBDocumentClient, 'core');
}
const input = (send: ReturnType<typeof vi.fn>, call = 0) =>
  (send.mock.calls[call]?.[0] as { input: Record<string, unknown> }).input;

const document = {
  tenantId: 't',
  deviceId: 'd',
  type: 'puc' as const,
  validUntil: '2026-12-31',
  fileKey: 'tenants/t/vehicles/d/docs/x.pdf',
  updatedAt: 1_800_000_000_000,
  updatedBy: 'a@b.c',
};

describe('documents', () => {
  it('saves the current document with its next reminder and adds it to history', async () => {
    const send = vi.fn().mockResolvedValue({});
    await storeWith(send).saveDocument(document, 1_800_000_500_000);
    const [current, history] = input(send).TransactItems as Array<{
      Put: { Item: Record<string, unknown> };
    }>;
    expect(current!.Put.Item).toMatchObject({
      pk: 'TENANT#t',
      sk: 'DOC#d#puc',
      dueAt: 1_800_000_500_000,
      dueKey: renewalShard('TENANT#t', 'DOC#d#puc'),
    });
    expect(String(history!.Put.Item.sk)).toMatch(/^DOCFILE#d#puc#/);
    expect(history!.Put.Item.uploadedBy).toBe('a@b.c');
  });

  it('keeps lifetime documents off the reminder index', async () => {
    const send = vi.fn().mockResolvedValue({});
    await storeWith(send).saveDocument(
      { ...document, validUntil: undefined, lifetime: true },
      undefined,
    );
    const [current] = input(send).TransactItems as Array<{
      Put: { Item: Record<string, unknown> };
    }>;
    expect(current!.Put.Item.dueKey).toBeUndefined();
  });

  it('hides deleted documents and storage fields', async () => {
    const send = vi.fn().mockResolvedValue({
      Items: [
        { pk: 'TENANT#t', sk: 'DOC#d#puc', ...document, dueKey: 'RENEW#1', dueAt: 5 },
        { pk: 'TENANT#t', sk: 'DOC#d#rc', ...document, type: 'rc', deletedAt: 9 },
      ],
    });
    const items = await storeWith(send).listDocuments('t', 'd');
    expect(items).toHaveLength(1);
    expect(items[0]).not.toHaveProperty('dueKey');
    expect(input(send).ExpressionAttributeValues).toMatchObject({ ':prefix': 'DOC#d#' });
  });

  it('soft-deletes and takes the document off the reminder index', async () => {
    const send = vi.fn().mockResolvedValue({});
    expect(await storeWith(send).deleteDocument('t', 'd', 'puc', 5)).toBe(true);
    expect(input(send).UpdateExpression).toBe('SET #deletedAt = :deletedAt REMOVE #dueKey, #dueAt');
  });
});

describe('renewal schedule', () => {
  it('spreads items over ten shards', () => {
    expect(renewalShards).toHaveLength(10);
    expect(renewalShards).toContain(renewalShard('TENANT#a', 'DOC#x#puc'));
  });

  it('reads only what is due from one shard', async () => {
    const send = vi.fn().mockResolvedValue({ Items: [{ pk: 'TENANT#t', sk: 'DOC#d#puc' }] });
    expect(await storeWith(send).dueReminders('RENEW#3', 100)).toEqual([
      { pk: 'TENANT#t', sk: 'DOC#d#puc' },
    ]);
    expect(input(send)).toMatchObject({
      IndexName: 'byDueTime',
      ExpressionAttributeValues: { ':due': 'RENEW#3', ':now': 100 },
    });
  });

  it('moves to the next reminder only if nothing changed meanwhile', async () => {
    const send = vi.fn().mockResolvedValue({});
    const key = { pk: 'TENANT#t', sk: 'DOC#d#puc' };
    expect(
      await storeWith(send).scheduleNext(key, 100, { dueAt: 200, lastReminderLabel: '7d' }),
    ).toBe(true);
    expect(input(send).ConditionExpression).toBe('dueAt = :expected');
    const changed = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' }),
      );
    expect(await storeWith(changed).scheduleNext(key, 100, { lastReminderLabel: '1d' })).toBe(
      false,
    );
  });

  it('falls back to default rules', async () => {
    const send = vi.fn().mockResolvedValue({});
    expect((await storeWith(send).reminderRules('t')).insurance).toEqual([30, 15, 7, 1]);
  });
});
