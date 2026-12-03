import { describe, expect, it } from 'vitest';
import {
  effectiveModules,
  hasModule,
  industryModules,
  isIndustry,
  isModule,
  modules,
  toIndustries,
  toModuleOverrides,
} from '../src/index';

describe('industries', () => {
  it('treats organisations without industries as general', () => {
    expect(effectiveModules({})).toEqual(['documents']);
    expect(effectiveModules({ industries: [] })).toEqual(['documents']);
  });

  it('gives each industry its preset', () => {
    expect(effectiveModules({ industries: ['cabOperator'] })).toEqual(['documents', 'odometer']);
    expect(effectiveModules({ industries: ['collegeTransport'] })).toEqual([
      'documents',
      'collegeTransport',
      'studentAccess',
    ]);
  });

  it('joins the presets of several industries', () => {
    expect(effectiveModules({ industries: ['cabOperator', 'collegeTransport'] })).toEqual([
      'documents',
      'odometer',
      'collegeTransport',
      'studentAccess',
    ]);
  });

  it('ignores unknown industries and falls back to general when none are left', () => {
    expect(effectiveModules({ industries: ['spaceAgency'] })).toEqual(['documents']);
    expect(toIndustries(['collegeTransport', 'nope', 'cabOperator', 'cabOperator'])).toEqual([
      'cabOperator',
      'collegeTransport',
    ]);
    expect(toIndustries('cabOperator')).toEqual([]);
  });

  it('applies overrides', () => {
    expect(
      effectiveModules({
        industries: ['general'],
        moduleOverrides: { add: ['odometer'], remove: ['documents'] },
      }),
    ).toEqual(['odometer']);
  });

  it('drops modules whose requirements are missing', () => {
    expect(
      effectiveModules({
        industries: ['collegeTransport'],
        moduleOverrides: { add: [], remove: ['collegeTransport'] },
      }),
    ).toEqual(['documents']);
    expect(
      effectiveModules({ industries: ['general'], moduleOverrides: { add: ['studentAccess'] } }),
    ).toEqual(['documents']);
  });

  it('cleans stored overrides', () => {
    expect(toModuleOverrides({ add: ['odometer', 'x'], remove: 'documents' })).toEqual({
      add: ['odometer'],
      remove: [],
    });
    expect(toModuleOverrides(undefined)).toEqual({ add: [], remove: [] });
  });

  it('only lists known modules in presets', () => {
    for (const preset of Object.values(industryModules))
      for (const module of preset) expect(isModule(module)).toBe(true);
    expect(new Set(modules).size).toBe(modules.length);
    expect(isIndustry('cabOperator')).toBe(true);
    expect(isIndustry('CabOperator')).toBe(false);
  });

  it('checks a module in a list', () => {
    expect(hasModule(['documents'], 'documents')).toBe(true);
    expect(hasModule(['documents'], 'odometer')).toBe(false);
    expect(hasModule(undefined, 'documents')).toBe(false);
  });
});
