import { createHash, randomBytes } from 'node:crypto';
import {
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import {
  normalizeUsn,
  plannedRuns,
  type BusRoute,
  type CollegeProfile,
  type Run,
} from '@trackify/domain';
import { tenantPartitionKey } from './keys';
import { updateItem } from './update-item';

/**
 * College transport data (modules `collegeTransport`, `studentAccess`), all in the Core table.
 * Under the tenant: COLLEGE, ROUTE#, STUDENT#, RUN#<date>#<shift>#<route>. Top-level lookups:
 * USN# (unique per college), BUSQR# and STOKEN# (only hashes of tokens), TRY# (failed sign-ins).
 * A live run is copied onto the bus's vehicle item (`activeRun`), which processing already reads
 * for every position. See docs/industry-modules-plan.md, section 9.
 */

export interface Student {
  studentId: string;
  tenantId: string;
  name: string;
  usn: string;
  phone?: string;
  department?: string;
  year?: string;
  passValidUntil?: string;
  morning?: { routeId: string; stopId: string };
  evening?: { routeId: string; stopId: string; batchId?: string };
  consentAt?: number;
  consentVersion?: string;
  /** For students without a phone number: a 4-digit code the office gives them (hash only). */
  accessPinHash?: string;
  firstOpenedAt?: number;
  lastOpenedAt?: number;
  /** Hashes of this student's page tokens, newest last (at most 3). */
  tokenHashes?: string[];
  createdAt: number;
}

/** The part of a run processing needs, kept on the bus's vehicle item while it is live. */
export type RunMovement = Omit<Run, 'absentStudentIds' | 'notices' | 'cancelReason'>;

const SHARDS = 10;
export const runCheckShards = Array.from({ length: SHARDS }, (_, index) => `RUNCHECK#${index}`);

export function runCheckShard(runId: string) {
  return `RUNCHECK#${createHash('sha256').update(runId).digest()[0]! % SHARDS}`;
}

export function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export function movementOf(run: Run): RunMovement {
  const movement: Partial<Run> = { ...run };
  delete movement.absentStudentIds;
  delete movement.notices;
  delete movement.cancelReason;
  return movement as RunMovement;
}

const MOVEMENT_FIELDS = [
  'status',
  'stops',
  'startedAt',
  'endedAt',
  'endReason',
  'autoStarted',
  'lastFixTime',
  'lastLatitude',
  'lastLongitude',
  'offRouteSince',
  'deviationAlerted',
  'lateAlertedMin',
  'deviceId',
] as const;

function strip(item: Record<string, unknown>) {
  const copy = { ...item };
  for (const key of ['pk', 'sk', 'dueKey', 'dueAt', 'expiresAt']) delete copy[key];
  return copy;
}

function isCancelled(error: unknown) {
  return (
    error instanceof Error &&
    (error.name === 'TransactionCanceledException' ||
      error.name === 'ConditionalCheckFailedException')
  );
}

export class DynamoCollegeStore {
  constructor(
    private readonly client: DynamoDBDocumentClient,
    private readonly coreTable: string,
  ) {}

  // College profile

  async getCollege(tenantId: string): Promise<CollegeProfile | undefined> {
    const item = await this.get(tenantPartitionKey(tenantId), 'COLLEGE');
    return item ? (strip(item) as unknown as CollegeProfile) : undefined;
  }

  async saveCollege(tenantId: string, college: CollegeProfile) {
    await this.put({ pk: tenantPartitionKey(tenantId), sk: 'COLLEGE', ...college });
  }

  // Routes

  async listRoutes(tenantId: string): Promise<BusRoute[]> {
    return (await this.prefix(tenantPartitionKey(tenantId), 'ROUTE#')).map(
      (item) => strip(item) as unknown as BusRoute,
    );
  }

  async getRoute(tenantId: string, routeId: string): Promise<BusRoute | undefined> {
    const item = await this.get(tenantPartitionKey(tenantId), `ROUTE#${routeId}`);
    return item ? (strip(item) as unknown as BusRoute) : undefined;
  }

  async saveRoute(tenantId: string, route: BusRoute) {
    await this.put({ pk: tenantPartitionKey(tenantId), sk: `ROUTE#${route.routeId}`, ...route });
  }

  async deleteRoute(tenantId: string, routeId: string) {
    await this.client.send(
      new DeleteCommand({
        TableName: this.coreTable,
        Key: { pk: tenantPartitionKey(tenantId), sk: `ROUTE#${routeId}` },
      }),
    );
  }

  // Students

  async listStudents(tenantId: string): Promise<Student[]> {
    return (await this.prefix(tenantPartitionKey(tenantId), 'STUDENT#')).map(
      (item) => strip(item) as unknown as Student,
    );
  }

  async getStudent(tenantId: string, studentId: string): Promise<Student | undefined> {
    const item = await this.get(tenantPartitionKey(tenantId), `STUDENT#${studentId}`);
    return item ? (strip(item) as unknown as Student) : undefined;
  }

  async findStudentByUsn(tenantId: string, usn: string): Promise<Student | undefined> {
    const lookup = await this.get(`USN#${tenantId}#${normalizeUsn(usn)}`, 'KEY');
    if (!lookup) return undefined;
    return this.getStudent(tenantId, String(lookup.studentId));
  }

  /** Adds a student and claims the USN together. False when the USN is already taken. */
  async createStudent(student: Student): Promise<boolean> {
    try {
      await this.client.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.coreTable,
                Item: {
                  pk: `USN#${student.tenantId}#${student.usn}`,
                  sk: 'KEY',
                  studentId: student.studentId,
                },
                ConditionExpression: 'attribute_not_exists(pk)',
              },
            },
            {
              Put: {
                TableName: this.coreTable,
                Item: {
                  pk: tenantPartitionKey(student.tenantId),
                  sk: `STUDENT#${student.studentId}`,
                  ...student,
                },
                ConditionExpression: 'attribute_not_exists(pk)',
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

  /** Changes a student; a new USN moves the lookup in the same write. */
  async updateStudent(
    tenantId: string,
    current: Student,
    changes: Partial<Student>,
  ): Promise<Student | undefined> {
    const next = { ...current, ...changes };
    const usnChanged = changes.usn !== undefined && changes.usn !== current.usn;
    if (!usnChanged) {
      const attributes = await updateItem(
        this.client,
        this.coreTable,
        { pk: tenantPartitionKey(tenantId), sk: `STUDENT#${current.studentId}` },
        changes,
      );
      return attributes ? (strip(attributes) as unknown as Student) : undefined;
    }
    try {
      await this.client.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.coreTable,
                Item: {
                  pk: `USN#${tenantId}#${next.usn}`,
                  sk: 'KEY',
                  studentId: current.studentId,
                },
                ConditionExpression: 'attribute_not_exists(pk)',
              },
            },
            {
              Delete: {
                TableName: this.coreTable,
                Key: { pk: `USN#${tenantId}#${current.usn}`, sk: 'KEY' },
              },
            },
            {
              Put: {
                TableName: this.coreTable,
                Item: {
                  pk: tenantPartitionKey(tenantId),
                  sk: `STUDENT#${current.studentId}`,
                  ...next,
                },
              },
            },
          ],
        }),
      );
      return next;
    } catch (error) {
      if (isCancelled(error)) return undefined;
      throw error;
    }
  }

  /** Removes the student, their USN lookup and every page token (DPDP: nothing is kept). */
  async deleteStudent(tenantId: string, student: Student) {
    const keys = [
      { pk: tenantPartitionKey(tenantId), sk: `STUDENT#${student.studentId}` },
      { pk: `USN#${tenantId}#${student.usn}`, sk: 'KEY' },
      ...(student.tokenHashes ?? []).map((hash) => ({ pk: `STOKEN#${hash}`, sk: 'KEY' })),
    ];
    for (let index = 0; index < keys.length; index += 25)
      await this.client.send(
        new BatchWriteCommand({
          RequestItems: {
            [this.coreTable]: keys
              .slice(index, index + 25)
              .map((Key) => ({ DeleteRequest: { Key } })),
          },
        }),
      );
  }

  // Runs

  async runsForDate(tenantId: string, date: string): Promise<Run[]> {
    return (await this.prefix(tenantPartitionKey(tenantId), `RUN#${date}#`)).map(
      (item) => strip(item) as unknown as Run,
    );
  }

  async getRun(tenantId: string, runId: string): Promise<Run | undefined> {
    const item = await this.get(tenantPartitionKey(tenantId), `RUN#${runId}`);
    return item ? (strip(item) as unknown as Run) : undefined;
  }

  /** Writes a planned run unless it already exists; true when it was new. */
  async planRun(tenantId: string, run: Run, checkAt: number): Promise<boolean> {
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.coreTable,
          Item: {
            pk: tenantPartitionKey(tenantId),
            sk: `RUN#${run.runId}`,
            tenantId,
            ...run,
            dueKey: runCheckShard(run.runId),
            dueAt: checkAt,
            expiresAt: Math.floor(run.scheduledStart / 1000) + 730 * 86_400,
          },
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      );
      return true;
    } catch (error) {
      if (isCancelled(error)) return false;
      throw error;
    }
  }

  /**
   * Makes sure a day's runs exist (deterministic ids, conditional writes: safe to call again) and
   * returns them. Used by the nightly planner and, as a fallback, whenever runs are asked for.
   */
  async ensureRuns(tenantId: string, date: string, timeZone: string): Promise<Run[]> {
    const [college, routes, existing] = await Promise.all([
      this.getCollege(tenantId),
      this.listRoutes(tenantId),
      this.runsForDate(tenantId, date),
    ]);
    if (!college) return existing;
    const known = new Set(existing.map((run) => run.runId));
    const added: Run[] = [];
    for (const run of plannedRuns(college, routes, date, timeZone)) {
      if (known.has(run.runId)) continue;
      const withRules = {
        ...run,
        deviationBufferM: college.rules.deviationBufferM,
        lateAfterMin: college.rules.lateAfterMin,
      };
      if (await this.planRun(tenantId, withRules, run.scheduledStart - 30 * 60_000))
        added.push(withRules);
    }
    return [...existing, ...added].sort((a, b) => a.scheduledStart - b.scheduledStart);
  }

  /** Schedules the college's nightly planning through the byDueTime index. */
  async schedulePlanning(tenantId: string, dueAt: number) {
    await this.client.send(
      new UpdateCommand({
        TableName: this.coreTable,
        Key: { pk: tenantPartitionKey(tenantId), sk: 'COLLEGE' },
        UpdateExpression: 'SET dueKey = :due, dueAt = :at, tenantId = :tenant',
        ConditionExpression: 'attribute_exists(pk)',
        ExpressionAttributeValues: { ':due': 'COLLEGEPLAN', ':at': dueAt, ':tenant': tenantId },
      }),
    );
  }

  async duePlanning(now: number, limit = 100) {
    const result = await this.client.send(
      new QueryCommand({
        TableName: this.coreTable,
        IndexName: 'byDueTime',
        KeyConditionExpression: 'dueKey = :due AND dueAt <= :now',
        ExpressionAttributeValues: { ':due': 'COLLEGEPLAN', ':now': now },
        Limit: limit,
      }),
    );
    return (result.Items ?? []).map((item) => String(item.pk).replace(/^TENANT#/, ''));
  }

  async updateRun(tenantId: string, runId: string, changes: Partial<Run>) {
    const attributes = await updateItem(
      this.client,
      this.coreTable,
      { pk: tenantPartitionKey(tenantId), sk: `RUN#${runId}` },
      changes,
    );
    return attributes ? (strip(attributes) as unknown as Run) : undefined;
  }

  /** Runs whose next check (arm, not-started, timeout, phone-offline) is due, from one shard. */
  async dueRunChecks(shard: string, now: number, limit = 200) {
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

  async getByKey(key: { pk: string; sk: string }) {
    return this.get(key.pk, key.sk);
  }

  /** The next check for a run, or off the index when it needs none. */
  async scheduleRunCheck(tenantId: string, runId: string, dueAt: number | undefined) {
    await this.client.send(
      new UpdateCommand({
        TableName: this.coreTable,
        Key: { pk: tenantPartitionKey(tenantId), sk: `RUN#${runId}` },
        UpdateExpression:
          dueAt === undefined ? 'REMOVE dueKey, dueAt' : 'SET dueKey = :shard, dueAt = :due',
        ConditionExpression: 'attribute_exists(pk)',
        ...(dueAt !== undefined && {
          ExpressionAttributeValues: { ':shard': runCheckShard(runId), ':due': dueAt },
        }),
      }),
    );
  }

  /**
   * Puts a run on its bus as the live run and marks it live, together. False when the bus is on
   * another live run (or the run is no longer scheduled).
   */
  async startRun(tenantId: string, run: Run): Promise<boolean> {
    const pk = tenantPartitionKey(tenantId);
    try {
      await this.client.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.coreTable,
                Key: { pk, sk: `RUN#${run.runId}` },
                UpdateExpression:
                  'SET #status = :live, startedAt = :startedAt, autoStarted = :auto, deviceId = :device',
                ConditionExpression: '#status = :scheduled',
                ExpressionAttributeNames: { '#status': 'status' },
                ExpressionAttributeValues: {
                  ':live': 'live',
                  ':scheduled': 'scheduled',
                  ':startedAt': run.startedAt,
                  ':auto': run.autoStarted === true,
                  ':device': run.deviceId,
                },
              },
            },
            {
              Update: {
                TableName: this.coreTable,
                Key: { pk, sk: `DEVICE#${run.deviceId}` },
                UpdateExpression: 'SET activeRun = :run REMOVE armedRun',
                ConditionExpression:
                  'attribute_exists(pk) AND (attribute_not_exists(activeRun) OR activeRun.runId = :id)',
                ExpressionAttributeValues: { ':run': movementOf(run), ':id': run.runId },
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

  /** Ends a live run and frees its bus. */
  async endRun(tenantId: string, run: Run): Promise<boolean> {
    const pk = tenantPartitionKey(tenantId);
    try {
      await this.client.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.coreTable,
                Key: { pk, sk: `RUN#${run.runId}` },
                UpdateExpression:
                  'SET #status = :status, endedAt = :endedAt, endReason = :reason, stops = :stops',
                ConditionExpression: '#status = :live',
                ExpressionAttributeNames: { '#status': 'status' },
                ExpressionAttributeValues: {
                  ':status': run.status,
                  ':endedAt': run.endedAt,
                  ':reason': run.endReason,
                  ':stops': run.stops,
                  ':live': 'live',
                },
              },
            },
            ...(run.deviceId
              ? [
                  {
                    Update: {
                      TableName: this.coreTable,
                      Key: { pk, sk: `DEVICE#${run.deviceId}` },
                      UpdateExpression: 'REMOVE activeRun',
                      ConditionExpression: 'activeRun.runId = :id',
                      ExpressionAttributeValues: { ':id': run.runId },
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

  /** Moves a live run to a spare bus: off the broken one, onto the spare, together. */
  async moveRun(tenantId: string, run: Run, fromDeviceId: string, toDeviceId: string) {
    const pk = tenantPartitionKey(tenantId);
    const moved = { ...run, deviceId: toDeviceId };
    try {
      await this.client.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.coreTable,
                Key: { pk, sk: `DEVICE#${fromDeviceId}` },
                UpdateExpression: 'REMOVE activeRun',
                ConditionExpression: 'activeRun.runId = :id',
                ExpressionAttributeValues: { ':id': run.runId },
              },
            },
            {
              Update: {
                TableName: this.coreTable,
                Key: { pk, sk: `DEVICE#${toDeviceId}` },
                UpdateExpression: 'SET activeRun = :run',
                ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(activeRun)',
                ExpressionAttributeValues: {
                  // The spare's own last position must not count as the bus moving.
                  ':run': {
                    ...movementOf(moved),
                    lastFixTime: undefined,
                    lastLatitude: undefined,
                    lastLongitude: undefined,
                  },
                },
              },
            },
            {
              Update: {
                TableName: this.coreTable,
                Key: { pk, sk: `RUN#${run.runId}` },
                UpdateExpression: 'SET deviceId = :to',
                ExpressionAttributeValues: { ':to': toDeviceId },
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

  /** Lets processing auto-start a scheduled run when the bus leaves its first stop. */
  async armRun(tenantId: string, run: Run) {
    if (!run.deviceId) return false;
    try {
      await this.client.send(
        new UpdateCommand({
          TableName: this.coreTable,
          Key: { pk: tenantPartitionKey(tenantId), sk: `DEVICE#${run.deviceId}` },
          UpdateExpression: 'SET armedRun = :run',
          ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(activeRun)',
          ExpressionAttributeValues: { ':run': movementOf(run) },
        }),
      );
      return true;
    } catch (error) {
      if (isCancelled(error)) return false;
      throw error;
    }
  }

  async disarmRun(tenantId: string, deviceId: string, runId: string) {
    try {
      await this.client.send(
        new UpdateCommand({
          TableName: this.coreTable,
          Key: { pk: tenantPartitionKey(tenantId), sk: `DEVICE#${deviceId}` },
          UpdateExpression: 'REMOVE armedRun',
          ConditionExpression: 'armedRun.runId = :id',
          ExpressionAttributeValues: { ':id': runId },
        }),
      );
    } catch (error) {
      if (!isCancelled(error)) throw error;
    }
  }

  // Bus QR codes and student tokens

  /** The college's token secret, created once on first use (32 random bytes). */
  async qrSecret(tenantId: string): Promise<string> {
    const pk = tenantPartitionKey(tenantId);
    const existing = await this.get(pk, 'QRSECRET');
    if (typeof existing?.secret === 'string') return existing.secret;
    const secret = randomBytes(32).toString('base64url');
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.coreTable,
          Item: { pk, sk: 'QRSECRET', secret },
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      );
      return secret;
    } catch (error) {
      if (!isCancelled(error)) throw error;
      // Another request created it first: use theirs.
      return String((await this.get(pk, 'QRSECRET'))?.secret);
    }
  }

  /** The bus's current QR version (rotating bumps it); 1 when never rotated. */
  async busQrVersion(tenantId: string, deviceId: string): Promise<number> {
    const item = await this.get(tenantPartitionKey(tenantId), `DEVICE#${deviceId}`);
    return typeof item?.busQrVersion === 'number' ? item.busQrVersion : 1;
  }

  async setBusQrVersion(tenantId: string, deviceId: string, version: number) {
    await updateItem(
      this.client,
      this.coreTable,
      { pk: tenantPartitionKey(tenantId), sk: `DEVICE#${deviceId}` },
      { busQrVersion: version },
    );
  }

  async putBusQr(hash: string, tenantId: string, deviceId: string, version: number) {
    await this.put({ pk: `BUSQR#${hash}`, sk: 'KEY', tenantId, deviceId, version });
  }

  async getBusQr(hash: string) {
    const item = await this.get(`BUSQR#${hash}`, 'KEY');
    return item
      ? {
          tenantId: String(item.tenantId),
          deviceId: String(item.deviceId),
          version: Number(item.version),
        }
      : undefined;
  }

  async deleteBusQr(hash: string) {
    await this.client.send(
      new DeleteCommand({ TableName: this.coreTable, Key: { pk: `BUSQR#${hash}`, sk: 'KEY' } }),
    );
  }

  async putToken(hash: string, tenantId: string, studentId: string, expiresAtMs: number) {
    await this.put({
      pk: `STOKEN#${hash}`,
      sk: 'KEY',
      tenantId,
      studentId,
      expiresAtMs,
      expiresAt: Math.floor(expiresAtMs / 1000),
    });
  }

  async getToken(hash: string) {
    const item = await this.get(`STOKEN#${hash}`, 'KEY');
    if (!item || Number(item.expiresAtMs) < Date.now()) return undefined;
    return {
      tenantId: String(item.tenantId),
      studentId: String(item.studentId),
      expiresAtMs: Number(item.expiresAtMs),
    };
  }

  async deleteToken(hash: string) {
    await this.client.send(
      new DeleteCommand({ TableName: this.coreTable, Key: { pk: `STOKEN#${hash}`, sk: 'KEY' } }),
    );
  }

  /** Counts a failed sign-in; the counter expires on its own. Returns the count so far. */
  async countAttempt(key: string, windowSeconds: number, now = Date.now()): Promise<number> {
    const result = await this.client.send(
      new UpdateCommand({
        TableName: this.coreTable,
        Key: { pk: `TRY#${key}`, sk: 'KEY' },
        UpdateExpression: 'ADD attempts :one SET expiresAt = if_not_exists(expiresAt, :expires)',
        ExpressionAttributeValues: {
          ':one': 1,
          ':expires': Math.floor(now / 1000) + windowSeconds,
        },
        ReturnValues: 'ALL_NEW',
      }),
    );
    const attributes = result.Attributes ?? {};
    // DynamoDB deletes expired items lazily: a stale counter counts as zero.
    if (Number(attributes.expiresAt) * 1000 < now) {
      await this.clearAttempts(key);
      return 1;
    }
    return Number(attributes.attempts ?? 1);
  }

  async attempts(key: string, now = Date.now()): Promise<number> {
    const item = await this.get(`TRY#${key}`, 'KEY');
    if (!item || Number(item.expiresAt) * 1000 < now) return 0;
    return Number(item.attempts ?? 0);
  }

  async clearAttempts(key: string) {
    await this.client.send(
      new DeleteCommand({ TableName: this.coreTable, Key: { pk: `TRY#${key}`, sk: 'KEY' } }),
    );
  }

  private async get(pk: string, sk: string) {
    const result = await this.client.send(
      new GetCommand({ TableName: this.coreTable, Key: { pk, sk } }),
    );
    return result.Item;
  }

  private async put(item: Record<string, unknown>) {
    await this.client.send(new PutCommand({ TableName: this.coreTable, Item: item }));
  }

  private async prefix(pk: string, prefix: string) {
    const items: Record<string, unknown>[] = [];
    let startKey: Record<string, unknown> | undefined;
    do {
      const page = await this.client.send(
        new QueryCommand({
          TableName: this.coreTable,
          KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
          ExpressionAttributeValues: { ':pk': pk, ':prefix': prefix },
          ExclusiveStartKey: startKey,
        }),
      );
      items.push(...(page.Items ?? []));
      startKey = page.LastEvaluatedKey;
    } while (startKey);
    return items;
  }
}

export { MOVEMENT_FIELDS };
