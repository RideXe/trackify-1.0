import { effectiveModules, type Industry, type Module } from '@trackify/domain';
import { response } from './http';

interface OrganisationModules {
  industries?: readonly string[];
  moduleOverrides?: { add?: Module[]; remove?: Module[] };
}

export const moduleDisabledMessage = 'feature not enabled for this organisation';

/**
 * Which modules an organisation may use. The server is the real gate: the dashboard and driver
 * app only hide what is off. Results are cached briefly per Lambda instance so module routes do
 * not read the organisation on every call; a change applies within `ttlMs`.
 */
export function createModuleCheck(
  load: (tenantId: string) => Promise<OrganisationModules | undefined>,
  now: () => number = Date.now,
  ttlMs = 30_000,
) {
  const cache = new Map<string, { at: number; industries: Industry[]; modules: Module[] }>();

  async function of(tenantId: string) {
    const cached = cache.get(tenantId);
    if (cached && now() - cached.at < ttlMs) return cached;
    const organisation = await load(tenantId);
    const entry = {
      at: now(),
      industries: [...((organisation?.industries ?? []) as Industry[])],
      modules: effectiveModules(organisation ?? {}),
    };
    cache.set(tenantId, entry);
    return entry;
  }

  return {
    of,
    /** A 403 response when the module is off, otherwise undefined. */
    async require(tenantId: string, module: Module) {
      const { modules } = await of(tenantId);
      return modules.includes(module)
        ? undefined
        : response(403, { message: moduleDisabledMessage });
    },
  };
}

export type ModuleCheck = ReturnType<typeof createModuleCheck>;
