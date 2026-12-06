import { describe, expect, it, vi } from 'vitest';
import {
  GetCommand,
  PutCommand,
  QueryCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import type { OwnerRecord } from '@trackify/domain';
import {
  DynamoOwnerStore,
  ownerAuditSortKey,
  ownerSortKey,
  planSortKey,
  PLATFORM_PARTITION_KEY,
} from '../src/index';

const SUB = '7f0c1d2e-3a4b-5c6d-7e8f-90a1b2c3d4e5';
const owner: OwnerRecord = {
  subject: SUB,
  email: 'owner@example.com',
  role: 'owner-super',
  status: 'active',
  createdAt: 1_000,
  updatedAt: 1_000,
  createdBy: 'tool:owner-admin',
};
const stored = { pk: 'PLATFORM', sk: `OWNER#${SUB}`, ...owner };

function storeWith(send: ReturnType<typeof vi.fn>) {
  return new DynamoOwnerStore({ send } as unknown as DynamoDBDocumentClient, 'core');
}

describe('platform keys', () => {
  it('keeps owner-console data in one PLATFORM partition with typed prefixes', () => {
    expect(PLATFORM_PARTITION_KEY).toBe('PLATFORM');
    expect(ownerSortKey('abc')).toBe('OWNER#abc');
    expect(planSortKey('basic')).toBe('PLAN#basic');
    expect(ownerAuditSortKey('01J9ZQ3V5X8K2M4N6P7R8S9T0V')).toBe(
      'OWNERAUDIT#01J9ZQ3V5X8K2M4N6P7R8S9T0V',
    );
  });
});

describe('owner store', () => {
  it('reads one owner with a consistent read so changes apply at once', async () => {
    const send = vi.fn().mockResolvedValue({ Item: stored });
    expect(await storeWith(send).get(SUB)).toEqual(owner);
    const command = send.mock.calls[0]![0] as GetCommand;
    expect(command).toBeInstanceOf(GetCommand);
    expect(command.input).toMatchObject({
      TableName: 'core',
      Key: { pk: 'PLATFORM', sk: `OWNER#${SUB}` },
      ConsistentRead: true,
    });
  });

  it('returns nothing for a missing owner', async () => {
    expect(await storeWith(vi.fn().mockResolvedValue({})).get(SUB)).toBeUndefined();
  });

  it('ignores malformed records instead of guessing', async () => {
    for (const broken of [
      { ...stored, role: 'admin' },
      { ...stored, status: 'Active' },
      { ...stored, email: 42 },
      { ...stored, createdAt: 'yesterday' },
      { ...stored, createdBy: 7 },
      { ...stored, sk: 'OWNER#someone-else' },
    ]) {
      expect(await storeWith(vi.fn().mockResolvedValue({ Item: broken })).get(SUB)).toBeUndefined();
    }
  });

  it('writes the owner under the platform partition, refusing to overwrite when asked', async () => {
    const send = vi.fn().mockResolvedValue({});
    expect(await storeWith(send).put(owner, { onlyIfNew: true })).toBe(true);
    const command = send.mock.calls[0]![0] as PutCommand;
    expect(command).toBeInstanceOf(PutCommand);
    expect(command.input).toMatchObject({
      Item: stored,
      ConditionExpression: 'attribute_not_exists(pk)',
    });

    await storeWith(send).put(owner);
    expect((send.mock.calls[1]![0] as PutCommand).input.ConditionExpression).toBeUndefined();
  });

  it('reports an existing owner instead of throwing when only new records are allowed', async () => {
    const error = Object.assign(new Error('exists'), { name: 'ConditionalCheckFailedException' });
    expect(await storeWith(vi.fn().mockRejectedValue(error)).put(owner, { onlyIfNew: true })).toBe(
      false,
    );
    await expect(
      storeWith(vi.fn().mockRejectedValue(new Error('down'))).put(owner),
    ).rejects.toThrow('down');
  });

  it('lists every page of owners and skips malformed ones', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({ Items: [stored], LastEvaluatedKey: { pk: 'PLATFORM', sk: 'x' } })
      .mockResolvedValueOnce({
        Items: [{ ...stored, subject: 'other', sk: 'OWNER#other', role: 'nobody' }],
      });
    expect(await storeWith(send).list()).toEqual([owner]);
    const first = send.mock.calls[0]![0] as QueryCommand;
    expect(first).toBeInstanceOf(QueryCommand);
    expect(first.input.ExpressionAttributeValues).toEqual({
      ':pk': 'PLATFORM',
      ':prefix': 'OWNER#',
    });
    expect((send.mock.calls[1]![0] as QueryCommand).input.ExclusiveStartKey).toEqual({
      pk: 'PLATFORM',
      sk: 'x',
    });
  });
});
