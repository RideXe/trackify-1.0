import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { tokenHash } from '@trackify/data';

/**
 * Tokens for the student page (module `studentAccess`). Each college has its own random secret,
 * kept only in the database and read only by the API. From it:
 * - bus QR tokens: HMAC(secret, tenant|device|version), regenerable for posters and the driver
 *   app without being stored (only their hash is, for lookup); rotating bumps the version;
 * - live view keys: tenant, run, expiry and an HMAC tag, checked without a database read so the
 *   live position can be cached at CloudFront for every student on the bus.
 */

export interface SecretStore {
  /** The college's secret, created on first use. */
  qrSecret(tenantId: string): Promise<string>;
}

const encode = (value: Buffer | string) => Buffer.from(value).toString('base64url');

export function busToken(secret: string, tenantId: string, deviceId: string, version: number) {
  return createHmac('sha256', secret)
    .update(`bus|${tenantId}|${deviceId}|${version}`)
    .digest('base64url')
    .slice(0, 32);
}

export function busTokenHash(token: string) {
  return tokenHash(`bus:${token}`);
}

/** The link the bus QR code opens. The token sits after #, so it never reaches server logs. */
export function busLink(baseUrl: string, token: string) {
  return `${baseUrl.replace(/\/$/, '')}/b#${token}`;
}

export function newStudentToken() {
  return randomBytes(32).toString('base64url');
}

export function viewKey(secret: string, tenantId: string, runId: string, expiresAt: number) {
  const body = `${encode(tenantId)}.${encode(runId)}.${expiresAt.toString(36)}`;
  const tag = createHmac('sha256', secret).update(`view|${body}`).digest('base64url').slice(0, 22);
  return `${body}.${tag}`;
}

/** The tenant a view key claims; the tag is checked afterwards with that tenant's secret. */
export function viewKeyTenant(key: string) {
  const [tenant] = key.split('.');
  try {
    return tenant ? Buffer.from(tenant, 'base64url').toString() : undefined;
  } catch {
    return undefined;
  }
}

export function readViewKey(secret: string, key: string, now: number) {
  const parts = key.split('.');
  if (parts.length !== 4) return undefined;
  const [tenant, run, expiry, tag] = parts as [string, string, string, string];
  const expected = createHmac('sha256', secret)
    .update(`view|${tenant}.${run}.${expiry}`)
    .digest('base64url')
    .slice(0, 22);
  if (tag.length !== expected.length || !timingSafeEqual(Buffer.from(tag), Buffer.from(expected)))
    return undefined;
  const expiresAt = parseInt(expiry, 36);
  if (!Number.isFinite(expiresAt) || expiresAt < now) return undefined;
  return {
    tenantId: Buffer.from(tenant, 'base64url').toString(),
    runId: Buffer.from(run, 'base64url').toString(),
    expiresAt,
  };
}

/** A 4-digit access code for a student without a phone, stored only as a hash. */
export function pinHash(tenantId: string, studentId: string, pin: string) {
  return tokenHash(`pin:${tenantId}:${studentId}:${pin}`);
}
