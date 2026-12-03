import { describe, expect, it, vi } from 'vitest';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { DynamoOdometerStore, dutyTripKey, type DutyTrip } from '../src/odometer-store';

function storeWith(send: ReturnType<typeof vi.fn>) {
  return new DynamoOdometerStore({ send } as unknown as DynamoDBDocumentClient, 'core');
}
const input = (send: ReturnType<typeof vi.fn>, call = 0) =>
  (send.mock.calls[call]?.[0] as { input: Record<string, unknown> }).input;
type Items = Array<{ Put?: { Item: Record<string, unknown> }; Update?: Record<string, unknown> }>;

const trip: DutyTrip = {
  tenantId: 't',
  deviceId: 'd',
  clientId: 'trip-0001',
  status: 'open',
  startTime: 1_800_000_000_000,
  startKm: 48_102,
  reviewReasons: [],
};

describe('duty trips', () => {
  it('keys trips by start time first so the fleet list is one range query', () => {
    expect(dutyTripKey(trip)).toBe('ODOTRIP#1800000000000#d#trip-0001');
  });

  it('opens a trip and points the vehicle at it, refusing a second open trip', async () => {
    const send = vi.fn().mockResolvedValue({});
    expect(await storeWith(send).start(trip, undefined)).toBe(true);
    const items = input(send).TransactItems as Items;
    expect(items).toHaveLength(2);
    expect(items[1]!.Update?.ConditionExpression).toContain('attribute_not_exists(openDutyTrip)');
  });

  it('closes a trip left open as end missing in the same write', async () => {
    const send = vi.fn().mockResolvedValue({});
    await storeWith(send).start(
      { ...trip, clientId: 'trip-0002' },
      {
        clientId: 'trip-0001',
        startTime: 1,
        startKm: 1,
      },
    );
    const items = input(send).TransactItems as Items;
    expect(items).toHaveLength(3);
    expect(items[2]!.Update?.ExpressionAttributeValues).toMatchObject({ ':missing': 'endMissing' });
  });

  it('reports a lost race instead of throwing', async () => {
    const send = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('x'), { name: 'TransactionCanceledException' }));
    expect(await storeWith(send).start(trip, undefined)).toBe(false);
    expect(await storeWith(send).end('t', { ...trip, status: 'completed', endKm: 48_115 })).toBe(
      false,
    );
  });

  it('records the last reading on the vehicle when a trip ends', async () => {
    const send = vi.fn().mockResolvedValue({});
    await storeWith(send).end('t', { ...trip, status: 'completed', endKm: 48_115, odometerKm: 13 });
    const items = input(send).TransactItems as Items;
    expect(items[1]!.Update).toMatchObject({
      UpdateExpression: 'SET lastEndReadingKm = :km REMOVE openDutyTrip',
      ExpressionAttributeValues: { ':km': 48_115, ':client': 'trip-0001' },
    });
  });

  it('lists a time range newest first, filtered to one vehicle when asked', async () => {
    const send = vi.fn().mockResolvedValue({ Items: [{ pk: 'x', sk: 'y', ...trip }] });
    const result = await storeWith(send).list('t', 0, 10, 'd');
    expect(result.items[0]).not.toHaveProperty('pk');
    expect(input(send)).toMatchObject({
      ScanIndexForward: false,
      FilterExpression: 'deviceId = :device',
    });
  });
});
