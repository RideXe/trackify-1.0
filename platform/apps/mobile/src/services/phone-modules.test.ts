import { describe, expect, it } from 'vitest';
import { phoneHasModule } from './phone-api';

describe('driver app modules', () => {
  it('shows module screens only when the organisation has them', () => {
    expect(phoneHasModule({ modules: ['documents', 'odometer'] }, 'odometer')).toBe(true);
    expect(phoneHasModule({ modules: ['documents'] }, 'collegeTransport')).toBe(false);
  });

  it('hides module screens when an older server sends no modules', () => {
    expect(phoneHasModule({}, 'odometer')).toBe(false);
    expect(phoneHasModule(undefined, 'odometer')).toBe(false);
  });
});
