import { isIndustry, type Industry } from '@trackify/domain/industry';

export interface BootstrapArguments {
  email: string;
  tenantName: string;
  userPoolId: string;
  coreTable: string;
  region: string;
  /** Empty means general. */
  industries: Industry[];
  /** Passed to every aws call when set; otherwise the shell's AWS_PROFILE is used. */
  profile?: string;
}

export function parseArguments(values: string[]): BootstrapArguments {
  const options = new Map<string, string>();
  for (let index = 0; index < values.length; index += 2) {
    const key = values[index];
    const value = values[index + 1];
    if (!key?.startsWith('--') || !value) throw usage();
    options.set(key.slice(2), value);
  }
  const email = options.get('email');
  const tenantName = options.get('tenant-name');
  const userPoolId = options.get('user-pool-id');
  const coreTable = options.get('core-table');
  const region = options.get('region') ?? 'ap-south-1';
  const profile = options.get('profile');
  const industryNames = (options.get('industries') ?? 'general')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  if (!industryNames.length || !industryNames.every(isIndustry)) throw usage();
  const industries = [...new Set(industryNames)] as Industry[];
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw usage();
  if (!tenantName || !userPoolId || !coreTable || !/^[a-z]{2}(-[a-z]+)+-\d$/.test(region))
    throw usage();
  return { email, tenantName, userPoolId, coreTable, region, industries, profile };
}

function usage() {
  return new Error(
    'usage: npm start -- --email admin@example.com --tenant-name "Fleet" --user-pool-id ID --core-table TABLE [--industries general|cabOperator|collegeTransport[,...]] [--profile PROFILE] [--region ap-south-1]',
  );
}
