import {
  GetCommand,
  PutCommand,
  QueryCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import { isOwnerRole, isOwnerStatus, type OwnerRecord } from '@trackify/domain';
import { ownerSortKey, PLATFORM_PARTITION_KEY } from './keys';

/**
 * Platform owners (the Trackify team) in the Core table: `pk PLATFORM`, `sk OWNER#<sub>`. The owner
 * API reads the record on every request, so it is the source of truth for role and status; the
 * Cognito group only mirrors the role for the console. See docs/owner-console-plan.md, section 4.
 */
export class DynamoOwnerStore {
  constructor(
    private readonly client: DynamoDBDocumentClient,
    private readonly coreTable: string,
  ) {}

  /** Strongly consistent, so a disablement or role change is seen by the very next request. */
  async get(subject: string): Promise<OwnerRecord | undefined> {
    const result = await this.client.send(
      new GetCommand({
        TableName: this.coreTable,
        Key: { pk: PLATFORM_PARTITION_KEY, sk: ownerSortKey(subject) },
        ConsistentRead: true,
      }),
    );
    return result.Item ? toOwner(result.Item) : undefined;
  }

  /**
   * Saves the owner. With `onlyIfNew`, an existing record is never overwritten and false is
   * returned instead: the bootstrap tool must not silently change a live owner's role.
   */
  async put(owner: OwnerRecord, { onlyIfNew = false }: { onlyIfNew?: boolean } = {}) {
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.coreTable,
          Item: { pk: PLATFORM_PARTITION_KEY, sk: ownerSortKey(owner.subject), ...owner },
          ...(onlyIfNew && { ConditionExpression: 'attribute_not_exists(pk)' }),
        }),
      );
      return true;
    } catch (error) {
      if (onlyIfNew && error instanceof Error && error.name === 'ConditionalCheckFailedException')
        return false;
      throw error;
    }
  }

  /** Every owner, by subject. There are only a handful, so all pages are read. */
  async list(): Promise<OwnerRecord[]> {
    const owners: OwnerRecord[] = [];
    let startKey: Record<string, unknown> | undefined;
    do {
      const result = await this.client.send(
        new QueryCommand({
          TableName: this.coreTable,
          KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
          ExpressionAttributeValues: { ':pk': PLATFORM_PARTITION_KEY, ':prefix': ownerSortKey('') },
          ExclusiveStartKey: startKey,
        }),
      );
      for (const item of result.Items ?? []) {
        const owner = toOwner(item);
        if (owner) owners.push(owner);
      }
      startKey = result.LastEvaluatedKey;
    } while (startKey);
    return owners;
  }
}

/**
 * Only well-formed records count. A hand-edited item with a misspelt role or status is ignored
 * rather than guessed at, so the API treats that person as unknown (403) instead of letting them in.
 */
function toOwner(item: Record<string, unknown>): OwnerRecord | undefined {
  const { subject, email, role, status, createdAt, updatedAt, createdBy } = item;
  if (typeof subject !== 'string' || !subject || item.sk !== ownerSortKey(subject)) return;
  if (typeof email !== 'string' || !email) return;
  if (!isOwnerRole(role) || !isOwnerStatus(status)) return;
  if (!Number.isFinite(createdAt) || !Number.isFinite(updatedAt)) return;
  if (createdBy !== undefined && typeof createdBy !== 'string') return;
  return {
    subject,
    email,
    role,
    status,
    createdAt: createdAt as number,
    updatedAt: updatedAt as number,
    ...(createdBy !== undefined && { createdBy }),
  };
}
