import { createDocumentClient, DynamoActivityStore, DynamoAuditStore } from '@trackify/data';
import { parseArguments } from './arguments';
import { run } from './run';

const args = parseArguments(process.argv.slice(2));
// Always an explicit profile and region: several AWS accounts live on one machine.
process.env.AWS_PROFILE = args.profile;
process.env.AWS_REGION = args.region;

const client = createDocumentClient();
const activity = new DynamoActivityStore(client, args.coreTable);
const audit = new DynamoAuditStore(client, args.coreTable);

process.exitCode = await run(args, {
  listOrganisations: () => activity.listOrganisations(),
  organisation: (tenantId) => activity.organisation(tenantId),
  setIndustries: (tenantId, industries, overrides) =>
    activity.setIndustries(tenantId, industries, overrides),
  audit: (tenantId, actor, at) =>
    audit.record(tenantId, {
      at,
      userId: 'platform-owner',
      email: actor,
      method: 'TOOL',
      path: 'org-modules set industries',
      status: 200,
    }),
  print: (line) => console.info(line),
  now: () => Date.now(),
});
