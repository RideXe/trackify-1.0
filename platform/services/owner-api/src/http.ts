/** Responses and request helpers for the owner API (same shapes as the customer API). */

/** A bad request from the caller: answered with 400 and the message, never logged as a fault. */
export class InputError extends Error {}

export function response(statusCode: number, body: unknown) {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json',
      // Owner answers describe customers and owners; no browser or proxy may keep a copy.
      'cache-control': 'no-store',
    },
    body: JSON.stringify(body),
  };
}

export type JsonResponse = ReturnType<typeof response>;

export function requiredEnv(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`${key} is required`);
  return value;
}
