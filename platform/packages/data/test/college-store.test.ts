import { describe, expect, it, vi } from 'vitest';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { DynamoCollegeStore, runCheckShard, tokenHash, type Student } from '../src/college-store';

function storeWith(send: ReturnType<typeof vi.fn>) {
  return new DynamoCollegeStore({ send } as unknown as DynamoDBDocumentClient, 'core');
}
const input = (send: ReturnType<typeof vi.fn>, call = 0) =>
  (send.mock.calls[call]?.[0] as { input: Record<string, unknown> }).input;
const cancelled = () => Object.assign(new Error('x'), { name: 'TransactionCanceledException' });
const student: Student = {
  studentId: 'st',
  tenantId: 't',
  name: 'A',
  usn: '1XX22CS014',
  createdAt: 1,
};

describe('college store', () => {
  it('claims the USN together with the student, and refuses a taken one', async () => {
    const send = vi.fn().mockResolvedValue({});
    expect(await storeWith(send).createStudent(student)).toBe(true);
    const items = input(send).TransactItems as Array<{ Put: { Item: Record<string, unknown> } }>;
    expect(items[0]!.Put.Item.pk).toBe('USN#t#1XX22CS014');
    expect(await storeWith(vi.fn().mockRejectedValue(cancelled())).createStudent(student)).toBe(
      false,
    );
  });

  it('deletes the student, their USN and every token', async () => {
    const send = vi.fn().mockResolvedValue({});
    await storeWith(send).deleteStudent('t', { ...student, tokenHashes: ['h1', 'h2'] });
    const requests = (
      input(send).RequestItems as Record<string, Array<{ DeleteRequest: { Key: { pk: string } } }>>
    ).core!;
    expect(requests.map((request) => request.DeleteRequest.Key.pk)).toEqual([
      'TENANT#t',
      'USN#t#1XX22CS014',
      'STOKEN#h1',
      'STOKEN#h2',
    ]);
  });

  it('starts a run only if the bus is free, and reports a lost race', async () => {
    const send = vi.fn().mockResolvedValue({});
    const run = { runId: 'r', deviceId: 'bus7', status: 'live', startedAt: 5 } as never;
    expect(await storeWith(send).startRun('t', run)).toBe(true);
    const items = input(send).TransactItems as Array<{ Update: { ConditionExpression: string } }>;
    expect(items[1]!.Update.ConditionExpression).toContain('attribute_not_exists(activeRun)');
    expect(await storeWith(vi.fn().mockRejectedValue(cancelled())).startRun('t', run)).toBe(false);
  });

  it('plans a run once, on its check shard', async () => {
    const send = vi.fn().mockResolvedValue({});
    const run = { runId: '2026-12-04#morning#r7', scheduledStart: 1_800_000_000_000 } as never;
    await storeWith(send).planRun('t', run, 123);
    expect(input(send)).toMatchObject({
      ConditionExpression: 'attribute_not_exists(pk)',
      Item: { dueKey: runCheckShard('2026-12-04#morning#r7'), dueAt: 123 },
    });
  });

  it('treats an expired attempt counter as zero', async () => {
    const send = vi.fn().mockResolvedValue({ Item: { attempts: 9, expiresAt: 1 } });
    expect(await storeWith(send).attempts('usn:t:X', 10_000)).toBe(0);
  });

  it('hashes tokens', () => {
    expect(tokenHash('abc')).toHaveLength(64);
    expect(tokenHash('abc')).not.toBe(tokenHash('abd'));
  });
});
