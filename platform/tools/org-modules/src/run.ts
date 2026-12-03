import {
  effectiveModules,
  type Industry,
  type Module,
  type ModuleOverrides,
} from '@trackify/domain/industry';
import type { OrgModulesArguments } from './arguments';

interface Organisation {
  tenantId: string;
  name: string;
  industries?: Industry[];
  moduleOverrides?: ModuleOverrides;
}

export interface OrgModulesDeps {
  listOrganisations(): Promise<Organisation[]>;
  organisation(tenantId: string): Promise<Organisation | undefined>;
  setIndustries(
    tenantId: string,
    industries: Industry[],
    overrides: ModuleOverrides,
  ): Promise<Organisation | undefined>;
  audit(tenantId: string, actor: string, at: number): Promise<void>;
  print(line: string): void;
  now(): number;
}

const describe = (organisation: Organisation) => {
  const industries = organisation.industries?.length ? organisation.industries : ['general'];
  const overrides = organisation.moduleOverrides;
  const changes = [
    ...(overrides?.add ?? []).map((module) => `+${module}`),
    ...(overrides?.remove ?? []).map((module) => `-${module}`),
  ];
  return [
    `industries: ${industries.join(', ')}`,
    changes.length ? `overrides: ${changes.join(' ')}` : '',
    `modules: ${effectiveModules(organisation).join(', ') || 'none'}`,
  ]
    .filter(Boolean)
    .join(' · ');
};

/** Returns the process exit code. */
export async function run(args: OrgModulesArguments, deps: OrgModulesDeps): Promise<number> {
  if (args.command === 'list') {
    const organisations = await deps.listOrganisations();
    if (!organisations.length) deps.print('No organisations found.');
    for (const organisation of organisations)
      deps.print(`${organisation.tenantId}  ${organisation.name}  ·  ${describe(organisation)}`);
    return 0;
  }

  const current = await deps.organisation(args.tenantId);
  if (!current) {
    deps.print(`No organisation ${args.tenantId} in this table.`);
    return 1;
  }
  const overrides: { add: Module[]; remove: Module[] } = { add: args.add, remove: args.remove };
  const next = { ...current, industries: args.industries, moduleOverrides: overrides };
  deps.print(`${current.name} (${current.tenantId})`);
  deps.print(`  now:   ${describe(current)}`);
  deps.print(`  after: ${describe(next)}`);
  if (!args.apply) {
    deps.print('Dry run: nothing changed. Add --apply to save.');
    return 0;
  }
  const saved = await deps.setIndustries(args.tenantId, args.industries, overrides);
  if (!saved) {
    deps.print('The organisation disappeared before saving; nothing changed.');
    return 1;
  }
  await deps.audit(args.tenantId, args.actor, deps.now());
  deps.print(`Saved. ${describe(saved)}`);
  deps.print('The dashboard and driver app pick this up within a minute.');
  return 0;
}
