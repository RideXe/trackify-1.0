import { describe, expect, it } from 'vitest';
import { parseArguments } from '../src/arguments';

describe('bootstrap tenant arguments', () => {
  it('parses required values with the Mumbai default region', () => {
    expect(
      parseArguments([
        '--email',
        'admin@example.com',
        '--tenant-name',
        'Example Fleet',
        '--user-pool-id',
        'ap-south-1_example',
        '--core-table',
        'CoreTable',
      ]),
    ).toMatchObject({ email: 'admin@example.com', region: 'ap-south-1' });
  });

  it('rejects incomplete input', () => {
    expect(() => parseArguments(['--email', 'invalid'])).toThrow('usage');
  });
});

describe('bootstrap tenant industries', () => {
  const base = [
    '--email',
    'admin@example.com',
    '--tenant-name',
    'Example Fleet',
    '--user-pool-id',
    'ap-south-1_example',
    '--core-table',
    'CoreTable',
  ];

  it('defaults to general and has no profile unless given', () => {
    expect(parseArguments(base)).toMatchObject({ industries: ['general'], profile: undefined });
  });

  it('accepts several industries and a profile', () => {
    expect(
      parseArguments([
        ...base,
        '--industries',
        'cabOperator,collegeTransport,cabOperator',
        '--profile',
        'bgt',
      ]),
    ).toMatchObject({ industries: ['cabOperator', 'collegeTransport'], profile: 'bgt' });
  });

  it('rejects unknown industries', () => {
    expect(() => parseArguments([...base, '--industries', 'school'])).toThrow('usage');
  });
});
