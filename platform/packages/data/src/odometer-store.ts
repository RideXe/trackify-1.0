import {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import type { BilledKmSource } from '@trackify/domain';
import { tenantPartitionKey } from './keys';
import { updateItem } from './update-item';

/**
 * Duty trips with odometer readings (module `odometer`). A duty trip runs from the driver's Start
 * trip tap to their End trip tap; it is the billing unit for cab operators. Stored in the Core
 * table under the tenant, keyed by start time first so the fleet list is one range query. The
 * vehicle item holds the open trip and the last end reading. See docs/industry-modules-plan.md,
 * section 8.
 */

export type DutyTripStatus = 'open' | 'completed' | 'endMissing';
export type DutyTripReviewReason = 'kmMismatch' | 'endMissing' | 'photoMissing' | 'clockAdjusted';

export interface DutyTrip {
  tenantId: string;
  deviceId: string;
  clientId: string;
  status: DutyTripStatus;
  startTime: number;
  startKm: number;
  startPhotoKey?: string;
  startLatitude?: number;
  startLongitude?: number;
  endTime?: number;
  endKm?: number;
  endPhotoKey?: string;
  endLatitude?: number;
  endLongitude?: number;
  odometerKm?: number;
  trackedKm?: number;
  /** When tracked km was last worked out; positions can arrive late from offline phones. */
  trackedComputedAt?: number;
  gapKm?: number;
  gapPct?: number;
  kmMismatch?: boolean;
  reviewReasons: DutyTripReviewReason[];
  billedKmSource?: BilledKmSource;
  billedBy?: string;
  billedAt?: number;
  corrections?: Array<{
    field: 'startKm' | 'endKm';
    from: number;
    to: number;
    by: string;
    at: number;
    reason: string;
  }>;
  driverId?: string;
  driverName?: string;
}

/** What the vehicle item keeps about the trip in progress. */
export interface OpenDutyTrip {
  clientId: string;
  startTime: number;
  startKm: number;
}

const DAY_S = 86_400;
const pad = (time: number) => String(time).padStart(13, '0');

export function dutyTripKey(trip: Pick<DutyTrip, 'startTime' | 'deviceId' | 'clientId'>) {
  return `ODOTRIP#${pad(trip.startTime)}#${trip.deviceId}#${trip.clientId}`;
}

function toTrip(item: Record<string, unknown>): DutyTrip {
  const trip = { ...item };
  delete trip.pk;
  delete trip.sk;
  delete trip.expiresAt;
  return {
    ...(trip as unknown as DutyTrip),
    reviewReasons: Array.isArray(item.reviewReasons)
      ? (item.reviewReasons as DutyTripReviewReason[])
      : [],
  };
}

function isCancelled(error: unknown) {
  return (
    error instanceof Error &&
    (error.name === 'TransactionCanceledException' ||
      error.name === 'ConditionalCheckFailedException')
  );
}

export class DynamoOdometerStore {
  constructor(
    private readonly client: DynamoDBDocumentClient,
    private readonly coreTable: string,
  ) {}

  async getTrip(tenantId: string, key: Pick<DutyTrip, 'startTime' | 'deviceId' | 'clientId'>) {
    const result = await this.client.send(
      new GetCommand({
        TableName: this.coreTable,
        Key: { pk: tenantPartitionKey(tenantId), sk: dutyTripKey(key) },
      }),
    );
    return result.Item ? toTrip(result.Item) : undefined;
  }

  /**
   * Opens a duty trip and points the vehicle at it. A trip left open (the driver never tapped End)
   * is closed as "end missing" in the same write. False when another start won the race.
   */
  async start(trip: DutyTrip, leftOpen: OpenDutyTrip | undefined): Promise<boolean> {
    const pk = tenantPartitionKey(trip.tenantId);
    const open: OpenDutyTrip = {
      clientId: trip.clientId,
      startTime: trip.startTime,
      startKm: trip.startKm,
    };
    try {
      await this.client.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.coreTable,
                Item: {
                  pk,
                  sk: dutyTripKey(trip),
                  ...trip,
                  expiresAt: Math.floor(trip.startTime / 1000) + 730 * DAY_S,
                },
                ConditionExpression: 'attribute_not_exists(pk)',
              },
            },
            {
              Update: {
                TableName: this.coreTable,
                Key: { pk, sk: `DEVICE#${trip.deviceId}` },
                UpdateExpression: 'SET openDutyTrip = :open',
                ConditionExpression: leftOpen
                  ? 'openDutyTrip.clientId = :previous'
                  : 'attribute_exists(pk) AND attribute_not_exists(openDutyTrip)',
                ExpressionAttributeValues: {
                  ':open': open,
                  ...(leftOpen && { ':previous': leftOpen.clientId }),
                },
              },
            },
            ...(leftOpen
              ? [
                  {
                    Update: {
                      TableName: this.coreTable,
                      Key: {
                        pk,
                        sk: dutyTripKey({ ...leftOpen, deviceId: trip.deviceId }),
                      },
                      UpdateExpression:
                        'SET #status = :missing, reviewReasons = list_append(if_not_exists(reviewReasons, :empty), :reason)',
                      ConditionExpression: '#status = :open',
                      ExpressionAttributeNames: { '#status': 'status' },
                      ExpressionAttributeValues: {
                        ':missing': 'endMissing',
                        ':open': 'open',
                        ':empty': [],
                        ':reason': ['endMissing'],
                      },
                    },
                  },
                ]
              : []),
          ],
        }),
      );
      return true;
    } catch (error) {
      if (isCancelled(error)) return false;
      throw error;
    }
  }

  /** Closes the open trip and records the vehicle's last reading. False if it was not open. */
  async end(tenantId: string, trip: DutyTrip): Promise<boolean> {
    const pk = tenantPartitionKey(tenantId);
    const fields = Object.entries(trip).filter(
      ([key, value]) =>
        value !== undefined && !['tenantId', 'deviceId', 'clientId', 'startTime'].includes(key),
    );
    try {
      await this.client.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.coreTable,
                Key: { pk, sk: dutyTripKey(trip) },
                UpdateExpression: `SET ${fields.map(([key]) => `#${key} = :${key}`).join(', ')}`,
                ConditionExpression: '#status = :open',
                ExpressionAttributeNames: {
                  ...Object.fromEntries(fields.map(([key]) => [`#${key}`, key])),
                  '#status': 'status',
                },
                ExpressionAttributeValues: {
                  ...Object.fromEntries(fields.map(([key, value]) => [`:${key}`, value])),
                  ':open': 'open',
                },
              },
            },
            {
              Update: {
                TableName: this.coreTable,
                Key: { pk, sk: `DEVICE#${trip.deviceId}` },
                UpdateExpression: 'SET lastEndReadingKm = :km REMOVE openDutyTrip',
                ConditionExpression: 'openDutyTrip.clientId = :client',
                ExpressionAttributeValues: { ':km': trip.endKm, ':client': trip.clientId },
              },
            },
          ],
        }),
      );
      return true;
    } catch (error) {
      if (isCancelled(error)) return false;
      throw error;
    }
  }

  /** Office or photo changes on a stored trip; undefined when it does not exist. */
  async update(
    tenantId: string,
    key: Pick<DutyTrip, 'startTime' | 'deviceId' | 'clientId'>,
    changes: Partial<DutyTrip>,
  ): Promise<DutyTrip | undefined> {
    const attributes = await updateItem(
      this.client,
      this.coreTable,
      { pk: tenantPartitionKey(tenantId), sk: dutyTripKey(key) },
      changes,
    );
    return attributes ? toTrip(attributes) : undefined;
  }

  /** Duty trips that started in a time range, newest first; one vehicle when given. */
  async list(tenantId: string, from: number, to: number, deviceId?: string, limit = 1_000) {
    const items: DutyTrip[] = [];
    let startKey: Record<string, unknown> | undefined;
    do {
      const page = await this.client.send(
        new QueryCommand({
          TableName: this.coreTable,
          KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
          ExpressionAttributeValues: {
            ':pk': tenantPartitionKey(tenantId),
            ':from': `ODOTRIP#${pad(from)}`,
            ':to': `ODOTRIP#${pad(to)}#~`,
            ...(deviceId && { ':device': deviceId }),
          },
          ...(deviceId && { FilterExpression: 'deviceId = :device' }),
          ScanIndexForward: false,
          ExclusiveStartKey: startKey,
        }),
      );
      items.push(...(page.Items ?? []).map(toTrip));
      startKey = page.LastEvaluatedKey;
    } while (startKey && items.length < limit);
    return { items: items.slice(0, limit), truncated: Boolean(startKey) || items.length > limit };
  }

  /** An admin's new baseline after an odometer is replaced or rolls over. */
  async resetOdometer(tenantId: string, deviceId: string, readingKm: number) {
    const attributes = await updateItem(
      this.client,
      this.coreTable,
      { pk: tenantPartitionKey(tenantId), sk: `DEVICE#${deviceId}` },
      { lastEndReadingKm: readingKm },
    );
    return Boolean(attributes);
  }
}
