import { describe, expect, it, vi } from 'vitest';
import { parseArguments } from '../src/arguments';
import { run, type OrgModulesDeps } from '../src/run';

const tenantId = 'f6bee11b-4a98-4c91-aaff-247a2c6a1f48';
const common = ['--core-table', 'Core', '--profile', 'bgt'];

describe('org-modules arguments', () => {
  it('needs an explicit profile', () => {
    expect(() => parseArguments(['list', '--core-table', 'Core'])).toThrow('usage');
    expect(parseArguments(['list', ...common])).toMatchObject({
      command: 'list',
      profile: 'bgt',
      region: 'ap-south-1',
    });
  });

  it('parses a set command and stays a dry run without --apply', () => {
    const args = parseArguments([
      'set',
      ...common,
      '--tenant-id',
      tenantId,
      '--industries',
      'cabOperator, collegeTransport',
      '--add',
      'odometer',
      '--actor',
      'owner@example.com',
    ]);
    expect(args).toMatchObject({
      command: 'set',
      industries: ['cabOperator', 'collegeTransport'],
      add: ['odometer'],
      remove: [],
      apply: false,
    });
  });

  it('refuses unknown industries and modules by name', () => {
    const base = ['set', ...common, '--tenant-id', tenantId, '--actor', 'o@example.com'];
    expect(() => parseArguments([...base, '--industries', 'school'])).toThrow('unknown industry');
    expect(() => parseArguments([...base, '--industries', 'general', '--add', 'payments'])).toThrow(
      'unknown module',
    );
    expect(() => parseArguments([...base])).toThrow('usage');
  });
});

function deps(organisation = { tenantId, name: 'Trackify' }) {
  const lines: string[] = [];
  const findOrganisation = vi.fn().mockResolvedValue(organisation);
  const setIndustries = vi.fn((_t: string, industries: string[], moduleOverrides: object) =>
    Promise.resolve({ ...organisation, industries, moduleOverrides }),
  );
  const audit = vi.fn().mockResolvedValue(undefined);
  const fake = {
    listOrganisations: vi.fn().mockResolvedValue([organisation]),
    organisation: findOrganisation,
    setIndustries,
    audit,
    print: (line: string) => lines.push(line),
    now: () => 1_000,
  } as unknown as OrgModulesDeps;
  return { fake, lines, findOrganisation, setIndustries, audit };
}

describe('org-modules run', () => {
  const set = (apply: boolean) =>
    parseArguments([
      'set',
      ...common,
      '--tenant-id',
      tenantId,
      '--industries',
      'collegeTransport',
      '--actor',
      'owner@example.com',
      ...(apply ? ['--apply'] : []),
    ]);

  it('lists organisations with their modules', async () => {
    const { fake, lines } = deps();
    expect(await run(parseArguments(['list', ...common]), fake)).toBe(0);
    expect(lines[0]).toContain('industries: general · modules: documents');
  });

  it('changes nothing on a dry run', async () => {
    const { fake, lines, setIndustries } = deps();
    expect(await run(set(false), fake)).toBe(0);
    expect(setIndustries).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('modules: documents, collegeTransport, studentAccess');
  });

  it('saves and audits with --apply', async () => {
    const { fake, setIndustries, audit } = deps();
    expect(await run(set(true), fake)).toBe(0);
    expect(setIndustries).toHaveBeenCalledWith(tenantId, ['collegeTransport'], {
      add: [],
      remove: [],
    });
    expect(audit).toHaveBeenCalledWith(tenantId, 'owner@example.com', 1_000);
  });

  it('fails clearly for an unknown organisation', async () => {
    const { fake, lines, findOrganisation, setIndustries } = deps();
    findOrganisation.mockResolvedValue(undefined);
    expect(await run(set(true), fake)).toBe(1);
    expect(setIndustries).not.toHaveBeenCalled();
    expect(lines[0]).toContain('No organisation');
  });
});
