import { describe, expect, it } from 'vitest';
import { withModules } from './nav-modules';

const items = [
  { label: 'Live map' },
  { label: 'Documents', module: 'documents' as const },
  { label: "Today's runs", module: 'collegeTransport' as const },
];

describe('menu by module', () => {
  it('always shows core entries', () => {
    expect(withModules(items, undefined).map((item) => item.label)).toEqual(['Live map']);
  });

  it('shows entries for enabled modules only', () => {
    expect(withModules(items, ['documents']).map((item) => item.label)).toEqual([
      'Live map',
      'Documents',
    ]);
    expect(withModules(items, ['documents', 'collegeTransport']).map((item) => item.label)).toEqual(
      ['Live map', 'Documents', "Today's runs"],
    );
  });
});
