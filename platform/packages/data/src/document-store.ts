import { createHash } from 'node:crypto';
import {
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import {
  isDocumentType,
  toReminderRules,
  type DocumentType,
  type ReminderRules,
} from '@trackify/domain';
import { ulid } from 'ulid';
import { tenantPartitionKey } from './keys';

/**
 * Vehicle documents, their upload history, service records and plans, and reminder rules (module
 * `documents`). Everything lives in the Core table under the tenant. Current documents and service
 * plans carry `dueKey`/`dueAt` for the sparse byDueTime index, so the hourly renewal job reads only
 * what is due. See docs/industry-modules-plan.md, section 7.
 */

export interface VehicleDocument {
  tenantId: string;
  deviceId: string;
  type: DocumentType;
  number?: string;
  issuer?: string;
  validFrom?: string;
  validUntil?: string;
  /** RC and road tax on private vehicles: no expiry, no reminders. */
  lifetime?: boolean;
  fileKey?: string;
  fileName?: string;
  contentType?: string;
  /** Insurance: premium in rupees and the cover. */
  premium?: number;
  cover?: 'comprehensive' | 'thirdParty';
  updatedAt: number;
  updatedBy: string;
  /** The label of the last reminder sent for the current expiry date. */
  lastReminderLabel?: string;
}

export interface DocumentFile {
  fileId: string;
  type: DocumentType;
  fileKey?: string;
  fileName?: string;
  validFrom?: string;
  validUntil?: string;
  lifetime?: boolean;
  number?: string;
  uploadedBy: string;
  uploadedAt: number;
}

export interface ServiceRecord {
  serviceId: string;
  deviceId: string;
  /** YYYY-MM-DD */
  date: string;
  odometerKm?: number;
  work: string;
  garage?: string;
  cost?: number;
  invoiceKey?: string;
  invoiceName?: string;
  createdBy: string;
  createdAt: number;
}

export interface ServicePlan {
  tenantId: string;
  deviceId: string;
  nextDueDate?: string;
  nextDueKm?: number;
  updatedAt: number;
  updatedBy: string;
  lastReminderLabel?: string;
}

/** A due reminder found through the byDueTime index. */
export interface DueReminder {
  pk: string;
  sk: string;
}

const SHARDS = 10;
const STORAGE_KEYS = new Set(['pk', 'sk', 'dueKey', 'dueAt', 'deletedAt']);

/** Spreads due items over a few index partitions so no one key gets hot. */
export function renewalShard(pk: string, sk: string) {
  const digest = createHash('sha256').update(`${pk}|${sk}`).digest();
  return `RENEW#${digest[0]! % SHARDS}`;
}
export const renewalShards = Array.from({ length: SHARDS }, (_, index) => `RENEW#${index}`);

const documentKey = (deviceId: string, type: DocumentType) => `DOC#${deviceId}#${type}`;
const planKey = (deviceId: string) => `SERVICEPLAN#${deviceId}`;

function strip(item: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(item).filter(([key]) => !STORAGE_KEYS.has(key)));
}

export class DynamoDocumentStore {
  constructor(
    private readonly client: DynamoDBDocumentClient,
    private readonly coreTable: string,
  ) {}

  /** Current documents of one vehicle, or of the whole fleet when no vehicle is given. */
  async listDocuments(tenantId: string, deviceId?: string): Promise<VehicleDocument[]> {
    const items = await this.prefix(tenantId, deviceId ? `DOC#${deviceId}#` : 'DOC#');
    return items
      .filter((item) => item.deletedAt === undefined && isDocumentType(item.type))
      .map((item) => strip(item) as unknown as VehicleDocument);
  }

  async getDocument(
    tenantId: string,
    deviceId: string,
    type: DocumentType,
  ): Promise<VehicleDocument | undefined> {
    const item = await this.get(tenantPartitionKey(tenantId), documentKey(deviceId, type));
    return item && item.deletedAt === undefined
      ? (strip(item) as unknown as VehicleDocument)
      : undefined;
  }

  /**
   * Saves the current document and adds the upload to its history, together. `dueAt` is the next
   * reminder; undefined for lifetime documents.
   */
  async saveDocument(document: VehicleDocument, dueAt: number | undefined): Promise<void> {
    const pk = tenantPartitionKey(document.tenantId);
    const sk = documentKey(document.deviceId, document.type);
    const fileId = ulid(document.updatedAt);
    const history: Record<string, unknown> = {
      pk,
      sk: `DOCFILE#${document.deviceId}#${document.type}#${fileId}`,
      fileId,
      type: document.type,
      fileKey: document.fileKey,
      fileName: document.fileName,
      validFrom: document.validFrom,
      validUntil: document.validUntil,
      lifetime: document.lifetime,
      number: document.number,
      uploadedBy: document.updatedBy,
      uploadedAt: document.updatedAt,
    };
    await this.client.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: this.coreTable,
              Item: {
                pk,
                sk,
                ...document,
                // A new expiry date starts its reminders afresh.
                lastReminderLabel: undefined,
                ...(dueAt !== undefined && { dueKey: renewalShard(pk, sk), dueAt }),
              },
            },
          },
          { Put: { TableName: this.coreTable, Item: history } },
        ],
      }),
    );
  }

  /** Soft delete: hidden and no more reminders; the history stays. */
  async deleteDocument(tenantId: string, deviceId: string, type: DocumentType, at: number) {
    return this.update(tenantPartitionKey(tenantId), documentKey(deviceId, type), {
      set: { deletedAt: at },
      remove: ['dueKey', 'dueAt'],
    });
  }

  async documentHistory(
    tenantId: string,
    deviceId: string,
    type: DocumentType,
  ): Promise<DocumentFile[]> {
    const items = await this.prefix(tenantId, `DOCFILE#${deviceId}#${type}#`, false);
    return items.map((item) => strip(item) as unknown as DocumentFile);
  }

  async addService(tenantId: string, record: Omit<ServiceRecord, 'serviceId'>) {
    const serviceId = ulid(record.createdAt);
    const stored: ServiceRecord = { ...record, serviceId };
    await this.client.send(
      new PutCommand({
        TableName: this.coreTable,
        Item: {
          pk: tenantPartitionKey(tenantId),
          sk: `SERVICE#${record.deviceId}#${serviceId}`,
          ...stored,
        },
      }),
    );
    return stored;
  }

  /** Newest first. */
  async listServices(tenantId: string, deviceId: string): Promise<ServiceRecord[]> {
    const items = await this.prefix(tenantId, `SERVICE#${deviceId}#`, false);
    return items.map((item) => strip(item) as unknown as ServiceRecord);
  }

  async getServicePlan(tenantId: string, deviceId: string): Promise<ServicePlan | undefined> {
    const item = await this.get(tenantPartitionKey(tenantId), planKey(deviceId));
    return item ? (strip(item) as unknown as ServicePlan) : undefined;
  }

  async saveServicePlan(plan: ServicePlan, dueAt: number | undefined): Promise<void> {
    const pk = tenantPartitionKey(plan.tenantId);
    const sk = planKey(plan.deviceId);
    await this.client.send(
      new PutCommand({
        TableName: this.coreTable,
        Item: {
          pk,
          sk,
          ...plan,
          lastReminderLabel: undefined,
          ...(dueAt !== undefined && { dueKey: renewalShard(pk, sk), dueAt }),
        },
      }),
    );
  }

  async reminderRules(tenantId: string): Promise<ReminderRules> {
    const item = await this.get(tenantPartitionKey(tenantId), 'REMINDERRULES');
    return toReminderRules(item?.rules);
  }

  async saveReminderRules(tenantId: string, rules: ReminderRules, by: string, at: number) {
    await this.client.send(
      new PutCommand({
        TableName: this.coreTable,
        Item: {
          pk: tenantPartitionKey(tenantId),
          sk: 'REMINDERRULES',
          rules,
          updatedBy: by,
          updatedAt: at,
        },
      }),
    );
  }

  /** Keys of documents and service plans whose next reminder is due, from one index shard. */
  async dueReminders(shard: string, now: number, limit = 200): Promise<DueReminder[]> {
    const result = await this.client.send(
      new QueryCommand({
        TableName: this.coreTable,
        IndexName: 'byDueTime',
        KeyConditionExpression: 'dueKey = :due AND dueAt <= :now',
        ExpressionAttributeValues: { ':due': shard, ':now': now },
        Limit: limit,
      }),
    );
    return (result.Items ?? []).map((item) => ({ pk: String(item.pk), sk: String(item.sk) }));
  }

  /** The full item behind a due key; undefined if it was deleted meanwhile. */
  async dueItem(key: DueReminder): Promise<Record<string, unknown> | undefined> {
    return this.get(key.pk, key.sk);
  }

  /**
   * Moves an item to its next reminder (or off the index when `dueAt` is undefined), recording
   * the label just sent. Only if `dueAt` is still what the job read, so a renewal saved meanwhile
   * is never overwritten.
   */
  async scheduleNext(
    key: DueReminder,
    expectedDueAt: number,
    next: { dueAt?: number; lastReminderLabel: string },
  ): Promise<boolean> {
    try {
      await this.client.send(
        new UpdateCommand({
          TableName: this.coreTable,
          Key: key,
          UpdateExpression:
            next.dueAt === undefined
              ? 'SET lastReminderLabel = :label REMOVE dueKey, dueAt'
              : 'SET lastReminderLabel = :label, dueAt = :next',
          ConditionExpression: 'dueAt = :expected',
          ExpressionAttributeValues: {
            ':label': next.lastReminderLabel,
            ':expected': expectedDueAt,
            ...(next.dueAt !== undefined && { ':next': next.dueAt }),
          },
        }),
      );
      return true;
    } catch (error) {
      if (error instanceof Error && error.name === 'ConditionalCheckFailedException') return false;
      throw error;
    }
  }

  private async get(pk: string, sk: string) {
    const result = await this.client.send(
      new GetCommand({ TableName: this.coreTable, Key: { pk, sk } }),
    );
    return result.Item;
  }

  private async prefix(tenantId: string, prefix: string, forward = true) {
    const items: Record<string, unknown>[] = [];
    let startKey: Record<string, unknown> | undefined;
    do {
      const page = await this.client.send(
        new QueryCommand({
          TableName: this.coreTable,
          KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
          ExpressionAttributeValues: { ':pk': tenantPartitionKey(tenantId), ':prefix': prefix },
          ScanIndexForward: forward,
          ExclusiveStartKey: startKey,
        }),
      );
      items.push(...(page.Items ?? []));
      startKey = page.LastEvaluatedKey;
    } while (startKey);
    return items;
  }

  private async update(
    pk: string,
    sk: string,
    change: { set: Record<string, unknown>; remove: string[] },
  ): Promise<boolean> {
    const names = Object.fromEntries(
      [...Object.keys(change.set), ...change.remove].map((field) => [`#${field}`, field]),
    );
    try {
      await this.client.send(
        new UpdateCommand({
          TableName: this.coreTable,
          Key: { pk, sk },
          UpdateExpression: [
            `SET ${Object.keys(change.set)
              .map((field) => `#${field} = :${field}`)
              .join(', ')}`,
            change.remove.length ? `REMOVE ${change.remove.map((f) => `#${f}`).join(', ')}` : '',
          ]
            .filter(Boolean)
            .join(' '),
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: Object.fromEntries(
            Object.entries(change.set).map(([field, value]) => [`:${field}`, value]),
          ),
        }),
      );
      return true;
    } catch (error) {
      if (error instanceof Error && error.name === 'ConditionalCheckFailedException') return false;
      throw error;
    }
  }
}
