import { isOwnerRole, OWNER_ROLES, type OwnerRole } from '@trackify/domain/owner';

export interface OwnerAdminArguments {
  command: 'create';
  /** Lower-cased: the owner pool treats addresses case-insensitively. */
  email: string;
  role: OwnerRole;
  /** The owner pool (stack output OwnerUserPoolId), never the customer pool. */
  userPoolId: string;
  coreTable: string;
  profile: string;
  region: string;
  apply: boolean;
}

const usageText = `usage:
  npm start -w @trackify/owner-admin -- create --email you@example.com \\
    --role ${OWNER_ROLES.join('|')} --user-pool-id OWNER_POOL_ID --core-table TABLE \\
    --profile PROFILE --region ap-south-1 [--apply]

--user-pool-id is the OwnerUserPoolId output of the Trackify-<env>-Owner stack.
Without --apply nothing is created; the steps are only shown.`;

export function usage() {
  return new Error(usageText);
}

export function parseArguments(values: string[]): OwnerAdminArguments {
  const [command, ...rest] = values;
  const options = new Map<string, string>();
  let apply = false;
  for (let index = 0; index < rest.length; index++) {
    const key = rest[index];
    if (key === '--apply') {
      apply = true;
      continue;
    }
    const value = rest[index + 1];
    if (!key?.startsWith('--') || !value || value.startsWith('--')) throw usage();
    options.set(key.slice(2), value);
    index++;
  }
  if (command !== 'create') throw usage();

  const email = options.get('email')?.trim().toLowerCase();
  const role = options.get('role');
  const userPoolId = options.get('user-pool-id');
  const coreTable = options.get('core-table');
  // No defaults for profile or region: several AWS accounts and regions live on one machine, and
  // creating an owner in the wrong one would be quietly wrong.
  const profile = options.get('profile');
  const region = options.get('region');
  if (role !== undefined && !isOwnerRole(role))
    throw new Error(`unknown role: ${role} (use ${OWNER_ROLES.join(', ')})\n\n${usageText}`);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw usage();
  if (!role || !coreTable || !profile) throw usage();
  if (!region || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) throw usage();
  // Cognito pool ids start with their region, which catches a pool from the wrong region early.
  if (!userPoolId || !userPoolId.startsWith(`${region}_`)) throw usage();
  return { command, email, role, userPoolId, coreTable, profile, region, apply };
}
