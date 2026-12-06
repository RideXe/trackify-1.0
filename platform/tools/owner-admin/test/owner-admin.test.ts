import { describe, expect, it, vi } from 'vitest';
import { parseArguments } from '../src/arguments';
import { run, toolActor, type OwnerAdminDeps } from '../src/run';

const POOL = 'ap-south-1_AbCdEf123';
const base = [
  'create',
  '--email',
  'Owner@Example.com',
  '--role',
  'owner-super',
  '--user-pool-id',
  POOL,
  '--core-table',
  'Core',
  '--profile',
  'bgt',
  '--region',
  'ap-south-1',
];

describe('owner-admin arguments', () => {
  it('parses a create command, lower-cases the email and stays a dry run without --apply', () => {
    expect(parseArguments(base)).toEqual({
      command: 'create',
      email: 'owner@example.com',
      role: 'owner-super',
      userPoolId: POOL,
      coreTable: 'Core',
      profile: 'bgt',
      region: 'ap-south-1',
      apply: false,
    });
    expect(parseArguments([...base, '--apply']).apply).toBe(true);
  });

  it('needs an explicit profile and region', () => {
    const without = (flag: string) => {
      const values = [...base];
      values.splice(values.indexOf(flag), 2);
      return values;
    };
    expect(() => parseArguments(without('--profile'))).toThrow('usage');
    expect(() => parseArguments(without('--region'))).toThrow('usage');
  });

  it('refuses an unknown role by name', () => {
    const values = [...base];
    values[values.indexOf('owner-super')] = 'admin';
    expect(() => parseArguments(values)).toThrow('unknown role: admin');
  });

  it('refuses a bad email, a pool from another region, and other commands', () => {
    const swap = (from: string, to: string) => base.map((value) => (value === from ? to : value));
    expect(() => parseArguments(swap('Owner@Example.com', 'not-an-email'))).toThrow('usage');
    expect(() => parseArguments(swap(POOL, 'us-east-1_AbCdEf123'))).toThrow('usage');
    expect(() => parseArguments(swap('create', 'delete'))).toThrow('usage');
    expect(() => parseArguments([...base, '--email'])).toThrow('usage');
  });
});

type Step = 'createUser' | 'addToGroup' | 'deleteUser' | 'putOwner';

function deps(changes: Partial<Record<Step, ReturnType<typeof vi.fn>>> = {}) {
  const lines: string[] = [];
  const mocks = {
    createUser: vi.fn().mockResolvedValue('new-sub'),
    addToGroup: vi.fn().mockResolvedValue(undefined),
    deleteUser: vi.fn().mockResolvedValue(undefined),
    putOwner: vi.fn().mockResolvedValue(true),
    ...changes,
  };
  const fake = {
    ...mocks,
    print: (line: string) => lines.push(line),
    now: () => 5_000,
  } as unknown as OwnerAdminDeps;
  return { fake, mocks, lines };
}

describe('owner-admin run', () => {
  it('only describes the steps in a dry run', async () => {
    const { fake, mocks, lines } = deps();
    expect(await run(parseArguments(base), fake)).toBe(0);
    expect(mocks.createUser).not.toHaveBeenCalled();
    expect(mocks.addToGroup).not.toHaveBeenCalled();
    expect(mocks.putOwner).not.toHaveBeenCalled();
    expect(lines.join('\n')).toMatch(/Dry run: nothing changed/);
    expect(lines.join('\n')).toMatch(/OWNER#<sub> in Core/);
  });

  it('creates the user, adds the group and saves an active owner record', async () => {
    const { fake, mocks, lines } = deps();
    expect(await run(parseArguments([...base, '--apply']), fake)).toBe(0);
    expect(mocks.createUser).toHaveBeenCalledWith('owner@example.com');
    expect(mocks.addToGroup).toHaveBeenCalledWith('owner@example.com', 'owner-super');
    expect(mocks.putOwner).toHaveBeenCalledWith(
      {
        subject: 'new-sub',
        email: 'owner@example.com',
        role: 'owner-super',
        status: 'active',
        createdAt: 5_000,
        updatedAt: 5_000,
        createdBy: toolActor,
      },
      { onlyIfNew: true },
    );
    expect(mocks.deleteUser).not.toHaveBeenCalled();
    expect(lines.at(-2)).toMatch(/Saved/);
  });

  it('changes nothing when the Cognito user cannot be created', async () => {
    const { fake, mocks } = deps({ createUser: vi.fn().mockRejectedValue(new Error('exists')) });
    expect(await run(parseArguments([...base, '--apply']), fake)).toBe(1);
    expect(mocks.addToGroup).not.toHaveBeenCalled();
    expect(mocks.putOwner).not.toHaveBeenCalled();
    expect(mocks.deleteUser).not.toHaveBeenCalled();
  });

  it('removes the new user when the owner record cannot be saved', async () => {
    const { fake, mocks } = deps({ putOwner: vi.fn().mockRejectedValue(new Error('throttled')) });
    expect(await run(parseArguments([...base, '--apply']), fake)).toBe(1);
    expect(mocks.deleteUser).toHaveBeenCalledWith('owner@example.com');
  });

  it('removes the new user when the group or an existing record gets in the way', async () => {
    const grouped = deps({ addToGroup: vi.fn().mockRejectedValue(new Error('no group')) });
    expect(await run(parseArguments([...base, '--apply']), grouped.fake)).toBe(1);
    expect(grouped.mocks.deleteUser).toHaveBeenCalledOnce();
    expect(grouped.mocks.putOwner).not.toHaveBeenCalled();

    const existing = deps({ putOwner: vi.fn().mockResolvedValue(false) });
    expect(await run(parseArguments([...base, '--apply']), existing.fake)).toBe(1);
    expect(existing.mocks.deleteUser).toHaveBeenCalledOnce();
  });

  it('prints the exact clean-up command when removing the user also fails', async () => {
    const { fake, lines } = deps({
      putOwner: vi.fn().mockRejectedValue(new Error('throttled')),
      deleteUser: vi.fn().mockRejectedValue(new Error('denied')),
    });
    expect(await run(parseArguments([...base, '--apply']), fake)).toBe(1);
    expect(lines.join('\n')).toContain(
      `aws cognito-idp admin-delete-user --user-pool-id ${POOL} --username owner@example.com --profile bgt --region ap-south-1`,
    );
  });
});
