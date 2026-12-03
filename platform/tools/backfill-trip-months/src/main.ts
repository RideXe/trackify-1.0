import { ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { createDocumentClient } from '@trackify/data';
import { missingKeys, type StoredTrip } from './backfill';

/**
 * npm start -w @trackify/backfill-trip-months -- --table <TripsTable> --profile <p> [--region ap-south-1] [--apply]
 * Run once after deploying the byTenantMonth index. A dry run unless --apply.
 */
const args = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const table = option('table');
const profile = option('profile');
const region = option('region') ?? 'ap-south-1';
const apply = args.includes('--apply');
if (!table || !profile)
  throw new Error(
    'usage: --table <TripsTable> --profile <profile> [--region ap-south-1] [--apply]',
  );
// Always an explicit profile and region: several AWS accounts live on one machine.
process.env.AWS_PROFILE = profile;
process.env.AWS_REGION = region;

const client = createDocumentClient();
let scanned = 0;
let updated = 0;
let startKey: Record<string, unknown> | undefined;
do {
  const page = await client.send(
    new ScanCommand({
      TableName: table,
      FilterExpression: 'attribute_not_exists(tenantMonthPk)',
      ExclusiveStartKey: startKey,
    }),
  );
  for (const item of (page.Items ?? []) as StoredTrip[]) {
    scanned++;
    const keys = missingKeys(item);
    if (!keys) continue;
    updated++;
    if (apply)
      await client.send(
        new UpdateCommand({
          TableName: table,
          Key: { pk: item.pk, sk: item.sk },
          UpdateExpression: 'SET tenantMonthPk = :pk, tenantMonthSk = :sk',
          ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(tenantMonthPk)',
          ExpressionAttributeValues: { ':pk': keys.tenantMonthPk, ':sk': keys.tenantMonthSk },
        }),
      );
  }
  startKey = page.LastEvaluatedKey;
} while (startKey);
console.info(
  apply
    ? `Done: ${updated} trips updated (${scanned} without index keys looked at).`
    : `Dry run: ${updated} trips would be updated. Add --apply to save.`,
);
