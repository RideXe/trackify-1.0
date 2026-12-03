import { isIndustry, isModule, type Industry, type Module } from '@trackify/domain/industry';

interface Common {
  coreTable: string;
  region: string;
  profile: string;
}

export type OrgModulesArguments =
  | (Common & { command: 'list' })
  | (Common & {
      command: 'set';
      tenantId: string;
      industries: Industry[];
      add: Module[];
      remove: Module[];
      apply: boolean;
      actor: string;
    });

const usageText = `usage:
  npm start -w @trackify/org-modules -- list --core-table TABLE --profile PROFILE [--region ap-south-1]
  npm start -w @trackify/org-modules -- set --core-table TABLE --profile PROFILE --tenant-id ID \\
    --industries cabOperator,collegeTransport [--add odometer] [--remove documents] \\
    --actor you@example.com [--apply] [--region ap-south-1]

Without --apply, "set" only shows what would change.`;

export function usage() {
  return new Error(usageText);
}

export function parseArguments(values: string[]): OrgModulesArguments {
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
  const coreTable = options.get('core-table');
  const profile = options.get('profile');
  const region = options.get('region') ?? 'ap-south-1';
  if (!coreTable || !profile || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) throw usage();
  const common = { coreTable, region, profile };
  if (command === 'list') return { command, ...common };
  if (command !== 'set') throw usage();

  const tenantId = options.get('tenant-id');
  const actor = options.get('actor');
  if (!tenantId || !/^[0-9a-f-]{36}$/.test(tenantId)) throw usage();
  if (!actor || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(actor)) throw usage();
  const industries = list(options.get('industries'), isIndustry, 'industry');
  const add = list(options.get('add'), isModule, 'module');
  const remove = list(options.get('remove'), isModule, 'module');
  if (!industries.length) throw usage();
  return { command, ...common, tenantId, industries, add, remove, apply, actor };
}

function list<T extends string>(
  value: string | undefined,
  valid: (v: unknown) => v is T,
  kind: string,
) {
  const items = (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const unknown = items.filter((item) => !valid(item));
  if (unknown.length) throw new Error(`unknown ${kind}: ${unknown.join(', ')}\n\n${usageText}`);
  return [...new Set(items)] as T[];
}
