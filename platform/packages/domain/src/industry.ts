/**
 * Industries and modules. Every organisation gets the core (live map, vehicles, drivers, trips,
 * alerts, reports). Modules are optional features; an industry is a preset list of modules, and an
 * organisation with several industries gets all of their modules. See
 * docs/industry-modules-plan.md, section 3.
 *
 * No zod import here: the dashboard imports this file directly.
 */

export const industries = ['general', 'cabOperator', 'collegeTransport'] as const;
export type Industry = (typeof industries)[number];

export const modules = ['documents', 'odometer', 'collegeTransport', 'studentAccess'] as const;
export type Module = (typeof modules)[number];

export const defaultIndustry: Industry = 'general';

export const industryModules: Record<Industry, readonly Module[]> = {
  general: ['documents'],
  cabOperator: ['documents', 'odometer'],
  collegeTransport: ['documents', 'collegeTransport', 'studentAccess'],
};

/** A module only works when these are also on; removing one removes what needs it. */
export const moduleRequires: Partial<Record<Module, readonly Module[]>> = {
  studentAccess: ['collegeTransport'],
};

/** Platform-owner changes on top of the industry presets. */
export interface ModuleOverrides {
  add: Module[];
  remove: Module[];
}

export function isIndustry(value: unknown): value is Industry {
  return typeof value === 'string' && (industries as readonly string[]).includes(value);
}

export function isModule(value: unknown): value is Module {
  return typeof value === 'string' && (modules as readonly string[]).includes(value);
}

/** Known industries in list order, without duplicates; unknown names are dropped. */
export function toIndustries(value: unknown): Industry[] {
  if (!Array.isArray(value)) return [];
  const known = new Set(value.filter(isIndustry));
  return industries.filter((industry) => known.has(industry));
}

export function toModuleOverrides(value: unknown): ModuleOverrides {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const list = (items: unknown) =>
    Array.isArray(items) ? modules.filter((module) => items.includes(module)) : [];
  return { add: list(record.add), remove: list(record.remove) };
}

/**
 * The modules an organisation can use: the union of its industries' presets, plus overrides, with
 * dependencies applied. Organisations saved before industries existed count as general.
 */
export function effectiveModules(organisation: {
  industries?: readonly string[];
  moduleOverrides?: Partial<ModuleOverrides>;
}): Module[] {
  const chosen = toIndustries(organisation.industries);
  const overrides = toModuleOverrides(organisation.moduleOverrides);
  const enabled = new Set<Module>(
    (chosen.length ? chosen : [defaultIndustry]).flatMap((industry) => industryModules[industry]),
  );
  for (const module of overrides.add) enabled.add(module);
  for (const module of overrides.remove) enabled.delete(module);
  // Repeat until stable so chains of requirements resolve.
  let changed = true;
  while (changed) {
    changed = false;
    for (const module of [...enabled]) {
      if ((moduleRequires[module] ?? []).some((required) => !enabled.has(required))) {
        enabled.delete(module);
        changed = true;
      }
    }
  }
  return modules.filter((module) => enabled.has(module));
}

export function hasModule(enabled: readonly string[] | undefined, module: Module): boolean {
  return enabled?.includes(module) ?? false;
}
