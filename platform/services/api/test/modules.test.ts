import { describe, expect, it, vi } from 'vitest';
import { createModuleCheck, moduleDisabledMessage } from '../src/modules';

describe('module check', () => {
  it('refuses a module the organisation does not have', async () => {
    const check = createModuleCheck(() => Promise.resolve({ industries: ['cabOperator'] }));
    expect(await check.require('t', 'odometer')).toBeUndefined();
    const blocked = await check.require('t', 'collegeTransport');
    expect(blocked?.statusCode).toBe(403);
    expect(JSON.parse(blocked!.body)).toEqual({ message: moduleDisabledMessage });
  });

  it('treats a missing organisation as general', async () => {
    const check = createModuleCheck(() => Promise.resolve(undefined));
    expect((await check.of('t')).modules).toEqual(['documents']);
    expect((await check.require('t', 'studentAccess'))?.statusCode).toBe(403);
  });

  it('caches per organisation and reloads after the time limit', async () => {
    let time = 0;
    const load = vi.fn((tenantId: string) =>
      Promise.resolve(tenantId === 'college' ? { industries: ['collegeTransport'] } : {}),
    );
    const check = createModuleCheck(load, () => time, 30_000);
    await check.of('college');
    await check.of('college');
    await check.of('other');
    expect(load).toHaveBeenCalledTimes(2);
    time = 30_001;
    await check.of('college');
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('applies overrides', async () => {
    const check = createModuleCheck(() =>
      Promise.resolve({
        industries: ['general'],
        moduleOverrides: { add: ['odometer' as const], remove: [] },
      }),
    );
    expect((await check.of('t')).modules).toEqual(['documents', 'odometer']);
  });
});
