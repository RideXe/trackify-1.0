import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { defaultReminderRules, servicePlanDueAt } from '@trackify/domain';
import { describe, expect, it, vi } from 'vitest';
import { createDocumentRoutes, type DocumentData } from '../src/document-routes';
import { createModuleCheck } from '../src/modules';

// 5 Dec 2026, 12:00 IST.
const NOW = Date.UTC(2026, 11, 5, 6, 30);

function request(method: string, rawPath: string, body?: unknown, query?: Record<string, string>) {
  return {
    rawPath,
    body: body === undefined ? undefined : JSON.stringify(body),
    queryStringParameters: query,
    requestContext: { http: { method } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const membership = (
  role: 'admin' | 'dispatcher' | 'viewer' = 'admin',
  groupIds: string[] = [],
) => ({
  tenantId: 't',
  userId: 'u',
  email: 'admin@example.com',
  role,
  groupIds,
});

function setup(options: { industries?: string[]; vehicleType?: string } = {}) {
  const data = {
    listDocuments: vi.fn().mockResolvedValue([]),
    getDocument: vi.fn().mockResolvedValue(undefined),
    saveDocument: vi.fn().mockResolvedValue(undefined),
    deleteDocument: vi.fn().mockResolvedValue(true),
    documentHistory: vi.fn().mockResolvedValue([]),
    addService: vi.fn((_t: string, record: object) =>
      Promise.resolve({ ...record, serviceId: 's1' }),
    ),
    listServices: vi.fn().mockResolvedValue([]),
    getServicePlan: vi.fn().mockResolvedValue(undefined),
    saveServicePlan: vi.fn().mockResolvedValue(undefined),
    reminderRules: vi.fn().mockResolvedValue(defaultReminderRules),
    saveReminderRules: vi.fn().mockResolvedValue(undefined),
  };
  const fleet = {
    getDevice: vi.fn().mockResolvedValue({
      deviceId: 'd',
      name: 'Bus 7',
      vehicleType: options.vehicleType ?? 'taxi',
      groupId: 'north',
    }),
    listDevices: vi.fn().mockResolvedValue([
      { deviceId: 'd', name: 'Bus 7', vehicleType: 'taxi', groupId: 'north' },
      { deviceId: 'e', name: 'Car', vehicleType: 'car', groupId: 'south' },
    ]),
    sees: (m: { groupIds: string[] }, groupId?: string) =>
      !m.groupIds.length || (groupId !== undefined && m.groupIds.includes(groupId)),
    timeZone: vi.fn().mockResolvedValue('Asia/Kolkata'),
    setRoadLegal: vi.fn().mockResolvedValue(undefined),
  };
  const files = {
    uploadUrl: vi.fn().mockResolvedValue('https://upload'),
    head: vi.fn().mockResolvedValue({ sizeBytes: 1000, contentType: 'application/pdf' }),
    move: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
    viewUrl: vi.fn().mockResolvedValue('https://view'),
  };
  const modules = createModuleCheck(() =>
    Promise.resolve({ industries: options.industries ?? ['cabOperator'] }),
  );
  const routes = createDocumentRoutes(
    data as unknown as DocumentData,
    fleet,
    files,
    modules,
    () => NOW,
  );
  return { routes, data, fleet, files };
}

describe('documents module gate', () => {
  it('ignores other paths and refuses organisations without the module', async () => {
    const { routes } = setup({ industries: ['general'] });
    expect(await routes(request('GET', '/devices'), membership())).toBeUndefined();
    const general = await routes(request('GET', '/documents'), membership());
    expect(general?.statusCode).toBe(200);
    const off = setup();
    // An override can remove documents even from presets that include it.
    const removed = createDocumentRoutes(
      off.data as unknown as DocumentData,
      off.fleet,
      off.files,
      createModuleCheck(() =>
        Promise.resolve({
          industries: ['general'],
          moduleOverrides: { add: [], remove: ['documents' as const] },
        }),
      ),
      () => NOW,
    );
    expect((await removed(request('GET', '/documents'), membership()))?.statusCode).toBe(403);
  });
});

describe('saving documents', () => {
  const body = {
    type: 'puc',
    validUntil: '2026-12-31',
    number: 'PUC123',
    fileKey: 'pending/t/d/01ABC.pdf',
    fileName: 'puc.pdf',
  };

  it('moves the upload into place, schedules the first reminder and updates road-legal', async () => {
    const { routes, data, files, fleet } = setup();
    const result = await routes(request('POST', '/devices/d/documents', body), membership());
    expect(result?.statusCode).toBe(200);
    expect(files.move).toHaveBeenCalledWith(
      'pending/t/d/01ABC.pdf',
      'tenants/t/vehicles/d/01ABC.pdf',
    );
    const [saved, dueAt] = data.saveDocument.mock.calls[0] as [Record<string, unknown>, number];
    expect(saved).toMatchObject({
      type: 'puc',
      fileKey: 'tenants/t/vehicles/d/01ABC.pdf',
      updatedBy: 'admin@example.com',
    });
    // 26 days left, rule 15/7/1: first reminder at 9:00 IST on 16 Dec.
    expect(dueAt).toBe(Date.UTC(2026, 11, 16, 3, 30));
    expect(fleet.setRoadLegal).toHaveBeenCalled();
    expect(JSON.parse(result!.body)).toMatchObject({ status: 'expiring' });
  });

  it('only lets admins save', async () => {
    const { routes } = setup();
    expect(
      (await routes(request('POST', '/devices/d/documents', body), membership('dispatcher')))
        ?.statusCode,
    ).toBe(403);
  });

  it('rejects documents that do not apply, missing dates and foreign uploads', async () => {
    const car = setup({ vehicleType: 'car' });
    await expect(
      car.routes(
        request('POST', '/devices/d/documents', { ...body, type: 'permit' }),
        membership(),
      ),
    ).rejects.toThrow('does not apply');
    const { routes } = setup();
    await expect(
      routes(request('POST', '/devices/d/documents', { type: 'puc' }), membership()),
    ).rejects.toThrow('validUntil is required');
    await expect(
      routes(
        request('POST', '/devices/d/documents', { ...body, fileKey: 'pending/other/d/x.pdf' }),
        membership(),
      ),
    ).rejects.toThrow('not one of this vehicle');
  });

  it('deletes oversized or wrong-type uploads instead of keeping them', async () => {
    const { routes, files } = setup();
    files.head.mockResolvedValue({ sizeBytes: 20 * 1024 * 1024, contentType: 'application/pdf' });
    await expect(
      routes(request('POST', '/devices/d/documents', body), membership()),
    ).rejects.toThrow('under 10 MB');
    expect(files.remove).toHaveBeenCalledWith('pending/t/d/01ABC.pdf');
  });

  it('never replaces a newer document with an older one by accident', async () => {
    const { routes, data } = setup();
    data.getDocument.mockResolvedValue({
      type: 'puc',
      validUntil: '2027-06-30',
      fileKey: 'tenants/t/vehicles/d/new.pdf',
    });
    const result = await routes(request('POST', '/devices/d/documents', body), membership());
    expect(result?.statusCode).toBe(409);
    expect(data.saveDocument).not.toHaveBeenCalled();
  });

  it('keeps lifetime documents off the reminder schedule', async () => {
    const { routes, data } = setup({ vehicleType: 'car' });
    await routes(
      request('POST', '/devices/d/documents', { type: 'rc', lifetime: true }),
      membership(),
    );
    expect(data.saveDocument.mock.calls[0]?.[1]).toBeUndefined();
  });
});

describe('uploads and files', () => {
  it('gives a pending upload link for allowed files only', async () => {
    const { routes, files } = setup();
    const ok = await routes(
      request('POST', '/devices/d/documents/upload-url', { contentType: 'image/png', size: 5000 }),
      membership(),
    );
    expect(ok?.statusCode).toBe(201);
    expect(String(files.uploadUrl.mock.calls[0]?.[0])).toMatch(/^pending\/t\/d\/.+\.png$/);
    await expect(
      routes(
        request('POST', '/devices/d/documents/upload-url', { contentType: 'text/html', size: 10 }),
        membership(),
      ),
    ).rejects.toThrow('PDF, JPG and PNG');
    await expect(
      routes(
        request('POST', '/devices/d/documents/upload-url', {
          contentType: 'application/pdf',
          size: 11 * 1024 * 1024,
        }),
        membership(),
      ),
    ).rejects.toThrow('under 10 MB');
  });

  it('signs only this vehicle’s own files', async () => {
    const { routes } = setup();
    const own = await routes(
      request('GET', '/devices/d/files', undefined, { key: 'tenants/t/vehicles/d/x.pdf' }),
      membership('viewer'),
    );
    expect(own?.statusCode).toBe(200);
    for (const key of [
      'tenants/other/vehicles/d/x.pdf',
      'tenants/t/vehicles/e/x.pdf',
      'tenants/t/vehicles/d/../e/x.pdf',
    ])
      expect(
        (await routes(request('GET', '/devices/d/files', undefined, { key }), membership()))
          ?.statusCode,
      ).toBe(404);
  });
});

describe('fleet grid and visibility', () => {
  it('lists only vehicles the user can see, with what applies to each', async () => {
    const { routes } = setup();
    const result = await routes(request('GET', '/documents'), membership('viewer', ['south']));
    const body = JSON.parse(result!.body) as {
      vehicles: Array<{ deviceId: string; applies: string[] }>;
    };
    expect(body.vehicles.map((vehicle) => vehicle.deviceId)).toEqual(['e']);
    expect(body.vehicles[0]!.applies).not.toContain('permit');
  });

  it('hides vehicles outside the user’s groups', async () => {
    const { routes } = setup();
    const result = await routes(
      request('GET', '/devices/d/documents'),
      membership('viewer', ['south']),
    );
    expect(result?.statusCode).toBe(404);
  });
});

describe('service', () => {
  it('logs a service and refuses future dates', async () => {
    const { routes, data } = setup();
    const result = await routes(
      request('POST', '/devices/d/services', {
        date: '2026-12-01',
        work: 'General service',
        cost: 4500,
      }),
      membership(),
    );
    expect(result?.statusCode).toBe(201);
    expect(data.addService).toHaveBeenCalled();
    await expect(
      routes(
        request('POST', '/devices/d/services', { date: '2026-12-25', work: 'x' }),
        membership(),
      ),
    ).rejects.toThrow('future');
  });

  it('checks km-only plans every morning and date plans on their reminder days', () => {
    const tz = 'Asia/Kolkata';
    expect(servicePlanDueAt({ nextDueKm: 10_000 }, defaultReminderRules, NOW, tz)).toBe(
      Date.UTC(2026, 11, 6, 3, 30),
    );
    expect(servicePlanDueAt({ nextDueDate: '2027-02-01' }, defaultReminderRules, NOW, tz)).toBe(
      Date.UTC(2027, 0, 17, 3, 30),
    );
  });
});

describe('reminder rules', () => {
  it('lets admins change rules, keeping valid values only', async () => {
    const { routes, data } = setup();
    const result = await routes(
      request('PUT', '/settings/reminders', { puc: [10, 3], insurance: 'never' }),
      membership(),
    );
    expect(JSON.parse(result!.body)).toMatchObject({ puc: [10, 3], insurance: [30, 15, 7, 1] });
    expect(data.saveReminderRules).toHaveBeenCalled();
    expect(
      (await routes(request('PUT', '/settings/reminders', {}), membership('viewer')))?.statusCode,
    ).toBe(403);
  });
});
