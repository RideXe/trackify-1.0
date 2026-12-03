import { hasModule, type Module } from '@trackify/api-client';

/**
 * Menu entries for the organisation's modules. Entries without a module are core and always
 * shown. Before /me answers, module entries stay hidden rather than flashing in and out.
 */
export function withModules<T extends { module?: Module }>(
  items: readonly T[],
  enabled: readonly Module[] | undefined,
): T[] {
  return items.filter((item) => !item.module || hasModule(enabled, item.module));
}
