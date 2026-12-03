import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type {
  DocumentFile,
  Membership,
  ServicePlan,
  ServiceRecord,
  VehicleDocument,
} from '@trackify/data';
import {
  dayIn,
  defaultReminderRules,
  documentApplies,
  documentContentTypes,
  documentStatus,
  documentTypes,
  isCalendarDay,
  isDocumentType,
  maxDocumentBytes,
  nextReminder,
  roadLegal,
  servicePlanDueAt,
  toReminderRules,
  toVehicleType,
  type DocumentType,
  type ReminderRules,
  type VehicleType,
} from '@trackify/domain';
import { ulid } from 'ulid';
import type { VehicleFileStore } from './aws';
import { InputError, jsonObject, response } from './http';
import type { ModuleCheck } from './modules';

export interface DocumentData {
  listDocuments(tenantId: string, deviceId?: string): Promise<VehicleDocument[]>;
  getDocument(
    tenantId: string,
    deviceId: string,
    type: DocumentType,
  ): Promise<VehicleDocument | undefined>;
  saveDocument(document: VehicleDocument, dueAt: number | undefined): Promise<void>;
  deleteDocument(
    tenantId: string,
    deviceId: string,
    type: DocumentType,
    at: number,
  ): Promise<boolean>;
  documentHistory(tenantId: string, deviceId: string, type: DocumentType): Promise<DocumentFile[]>;
  addService(tenantId: string, record: Omit<ServiceRecord, 'serviceId'>): Promise<ServiceRecord>;
  listServices(tenantId: string, deviceId: string): Promise<ServiceRecord[]>;
  getServicePlan(tenantId: string, deviceId: string): Promise<ServicePlan | undefined>;
  saveServicePlan(plan: ServicePlan, dueAt: number | undefined): Promise<void>;
  reminderRules(tenantId: string): Promise<ReminderRules>;
  saveReminderRules(tenantId: string, rules: ReminderRules, by: string, at: number): Promise<void>;
}

interface Vehicle {
  deviceId: string;
  name?: string;
  vehicleType?: string;
  groupId?: string;
}

export interface DocumentFleet {
  getDevice(tenantId: string, deviceId: string): Promise<Vehicle | undefined>;
  listDevices(tenantId: string): Promise<Vehicle[]>;
  /** Whether this user may see the vehicle (group-limited dispatchers and viewers). */
  sees(membership: Membership, groupId: string | undefined): boolean;
  timeZone(tenantId: string): Promise<string | undefined>;
  /** Stores the road-legal flag on the vehicle so the map and driver app can show it. */
  setRoadLegal(
    tenantId: string,
    deviceId: string,
    value: { roadLegal: boolean; roadLegalReasons: DocumentType[] },
  ): Promise<void>;
}

export const filePrefix = (tenantId: string, deviceId: string) =>
  `tenants/${tenantId}/vehicles/${deviceId}/`;
export const pendingPrefix = (tenantId: string, deviceId: string) =>
  `pending/${tenantId}/${deviceId}/`;

const extensions: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

function optionalString(value: unknown, name: string, max: number) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > max) throw new InputError(`${name} is too long`);
  return value.trim() || undefined;
}

function optionalDay(value: unknown, name: string) {
  if (value === undefined || value === null || value === '') return undefined;
  if (!isCalendarDay(value)) throw new InputError(`${name} must be a date (YYYY-MM-DD)`);
  return value;
}

function optionalAmount(value: unknown, name: string, max: number) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max)
    throw new InputError(`${name} must be a number from 0 to ${max}`);
  return Math.round(value * 100) / 100;
}

/** Routes for documents, service and reminder rules. Returns undefined for other paths. */
export function createDocumentRoutes(
  data: DocumentData,
  fleet: DocumentFleet,
  files: VehicleFileStore | undefined,
  modules: ModuleCheck,
  now: () => number = Date.now,
) {
  return async (
    event: APIGatewayProxyEventV2WithJWTAuthorizer,
    membership: Membership,
  ): Promise<ReturnType<typeof response> | undefined> => {
    const method = event.requestContext.http.method;
    const path = event.rawPath;
    const isOurs =
      path === '/documents' ||
      path === '/settings/reminders' ||
      /^\/devices\/[^/]+\/(documents|services|service-plan|files)(\/|$)/.test(path);
    if (!isOurs) return undefined;
    const blocked = await modules.require(membership.tenantId, 'documents');
    if (blocked) return blocked;
    const { tenantId } = membership;
    const admin = membership.role === 'admin';
    const by = membership.email ?? membership.userId;
    const timeZone = (await fleet.timeZone(tenantId)) ?? 'Asia/Kolkata';
    const today = dayIn(now(), timeZone);

    if (path === '/settings/reminders') {
      if (method === 'GET') return response(200, await data.reminderRules(tenantId));
      if (method === 'PUT') {
        if (!admin) return response(403, { message: 'admin role required' });
        const body = jsonObject(event.body);
        const rules = toReminderRules({ ...defaultReminderRules, ...body });
        await data.saveReminderRules(tenantId, rules, by, now());
        return response(200, rules);
      }
      return response(405, { message: 'method not allowed' });
    }

    if (method === 'GET' && path === '/documents') {
      const [devices, documents] = await Promise.all([
        fleet.listDevices(tenantId),
        data.listDocuments(tenantId),
      ]);
      const visible = devices.filter((device) => fleet.sees(membership, device.groupId));
      const ids = new Set(visible.map((device) => device.deviceId));
      return response(200, {
        today,
        types: documentTypes,
        vehicles: visible.map((device) => {
          const vehicleType = toVehicleType(device.vehicleType);
          const own = documents.filter((document) => document.deviceId === device.deviceId);
          return {
            deviceId: device.deviceId,
            name: device.name,
            vehicleType,
            applies: documentTypes.filter((type) => documentApplies(type, vehicleType)),
            documents: own.map((document) => withStatus(document, today)),
            ...roadLegal(own, vehicleType, today),
          };
        }),
        orphanCount: documents.filter((document) => !ids.has(document.deviceId)).length,
      });
    }

    const match = path.match(
      /^\/devices\/([^/]+)\/(documents|services|service-plan|files)(?:\/([^/]+))?(?:\/(history))?$/,
    );
    if (!match?.[1]) return response(404, { message: 'route not found' });
    const [, deviceId, area, item, history] = match as unknown as [
      string,
      string,
      string,
      string | undefined,
      string | undefined,
    ];
    const device = await fleet.getDevice(tenantId, deviceId);
    if (!device || !fleet.sees(membership, device.groupId))
      return response(404, { message: 'device not found' });
    const vehicleType = toVehicleType(device.vehicleType);

    if (area === 'documents' && !item && method === 'GET') {
      const [documents, plan, services] = await Promise.all([
        data.listDocuments(tenantId, deviceId),
        data.getServicePlan(tenantId, deviceId),
        data.listServices(tenantId, deviceId),
      ]);
      return response(200, {
        today,
        applies: documentTypes.filter((type) => documentApplies(type, vehicleType)),
        documents: documents.map((document) => withStatus(document, today)),
        servicePlan: plan,
        services,
        ...roadLegal(documents, vehicleType, today),
      });
    }

    if (area === 'documents' && item === 'upload-url' && method === 'POST') {
      if (!admin) return response(403, { message: 'admin role required' });
      if (!files) return response(503, { message: 'file storage unavailable' });
      const body = jsonObject(event.body);
      const contentType = body.contentType;
      if (!(documentContentTypes as readonly unknown[]).includes(contentType))
        throw new InputError('only PDF, JPG and PNG files are accepted');
      const size = body.size;
      if (typeof size !== 'number' || size <= 0 || size > maxDocumentBytes)
        throw new InputError('files must be under 10 MB');
      const key = `${pendingPrefix(tenantId, deviceId)}${ulid(now())}.${extensions[contentType as string]}`;
      return response(201, {
        fileKey: key,
        uploadUrl: await files.uploadUrl(key, contentType as string),
      });
    }

    if (area === 'documents' && !item && method === 'POST') {
      if (!admin) return response(403, { message: 'admin role required' });
      const body = jsonObject(event.body);
      const type = body.type;
      if (!isDocumentType(type)) throw new InputError('type is not a known document type');
      if (!documentApplies(type, vehicleType))
        throw new InputError('this document does not apply to this vehicle type');
      const lifetime = body.lifetime === true;
      const validFrom = optionalDay(body.validFrom, 'validFrom');
      const validUntil = optionalDay(body.validUntil, 'validUntil');
      if (!lifetime && !validUntil) throw new InputError('validUntil is required');
      if (validFrom && validUntil && validFrom > validUntil)
        throw new InputError('validFrom must be before validUntil');
      const current = await data.getDocument(tenantId, deviceId, type);
      // Filling in history must never replace a newer current document.
      if (
        current?.validUntil &&
        validUntil &&
        validUntil < current.validUntil &&
        body.replaceNewer !== true
      )
        return response(409, {
          message: 'a newer document is already on file; it was not replaced',
          current: withStatus(current, today),
        });
      const fileKey = await confirmUpload(files, body.fileKey, tenantId, deviceId, current);
      const rules = await data.reminderRules(tenantId);
      const document: VehicleDocument = {
        tenantId,
        deviceId,
        type,
        number: optionalString(body.number, 'number', 60),
        issuer: optionalString(body.issuer, 'issuer', 120),
        validFrom,
        validUntil: lifetime ? undefined : validUntil,
        lifetime: lifetime || undefined,
        fileKey,
        fileName: optionalString(body.fileName, 'fileName', 200) ?? current?.fileName,
        contentType: fileKey === current?.fileKey ? current?.contentType : undefined,
        premium: optionalAmount(body.premium, 'premium', 10_000_000),
        cover:
          body.cover === 'comprehensive' || body.cover === 'thirdParty' ? body.cover : undefined,
        updatedAt: now(),
        updatedBy: by,
      };
      const dueAt = document.validUntil
        ? nextReminder(document.validUntil, rules[type], now(), timeZone).at
        : undefined;
      await data.saveDocument(document, dueAt);
      await refreshRoadLegal(data, fleet, tenantId, deviceId, vehicleType, today);
      return response(200, withStatus(document, today));
    }

    if (area === 'documents' && item && isDocumentType(item) && history && method === 'GET')
      return response(200, { items: await data.documentHistory(tenantId, deviceId, item) });

    if (area === 'documents' && item && isDocumentType(item) && !history && method === 'DELETE') {
      if (!admin) return response(403, { message: 'admin role required' });
      const removed = await data.deleteDocument(tenantId, deviceId, item, now());
      if (!removed) return response(404, { message: 'document not found' });
      await refreshRoadLegal(data, fleet, tenantId, deviceId, vehicleType, today);
      return response(204, undefined);
    }

    if (area === 'files' && method === 'GET') {
      if (!files) return response(503, { message: 'file storage unavailable' });
      const key = event.queryStringParameters?.key;
      // Only this vehicle's own files: a key from another tenant or vehicle is never signed.
      if (!key || !key.startsWith(filePrefix(tenantId, deviceId)) || key.includes('..'))
        return response(404, { message: 'file not found' });
      const name = event.queryStringParameters?.name;
      return response(200, { url: await files.viewUrl(key, name) });
    }

    if (area === 'services' && !item && method === 'GET')
      return response(200, { items: await data.listServices(tenantId, deviceId) });

    if (area === 'services' && !item && method === 'POST') {
      if (!admin) return response(403, { message: 'admin role required' });
      const body = jsonObject(event.body);
      const date = optionalDay(body.date, 'date');
      if (!date) throw new InputError('date is required');
      if (date > today) throw new InputError('a service cannot be in the future');
      const work = optionalString(body.work, 'work', 300);
      if (!work) throw new InputError('work is required');
      const invoiceKey = await confirmUpload(files, body.invoiceKey, tenantId, deviceId);
      const record = await data.addService(tenantId, {
        deviceId,
        date,
        work,
        odometerKm: optionalAmount(body.odometerKm, 'odometerKm', 5_000_000),
        garage: optionalString(body.garage, 'garage', 120),
        cost: optionalAmount(body.cost, 'cost', 10_000_000),
        invoiceKey,
        invoiceName: invoiceKey ? optionalString(body.invoiceName, 'invoiceName', 200) : undefined,
        createdBy: by,
        createdAt: now(),
      });
      return response(201, record);
    }

    if (area === 'service-plan' && method === 'PUT') {
      if (!admin) return response(403, { message: 'admin role required' });
      const body = jsonObject(event.body);
      const nextDueDate = optionalDay(body.nextDueDate, 'nextDueDate');
      const nextDueKm = optionalAmount(body.nextDueKm, 'nextDueKm', 5_000_000);
      if (!nextDueDate && nextDueKm === undefined)
        throw new InputError('give a next service date, a km reading, or both');
      const rules = await data.reminderRules(tenantId);
      const plan: ServicePlan = {
        tenantId,
        deviceId,
        nextDueDate,
        nextDueKm,
        updatedAt: now(),
        updatedBy: by,
      };
      await data.saveServicePlan(plan, servicePlanDueAt(plan, rules, now(), timeZone));
      return response(200, plan);
    }

    return response(404, { message: 'route not found' });
  };
}

function withStatus(document: VehicleDocument, today: string) {
  return { ...document, status: documentStatus(document, today) };
}

/** Moves a confirmed upload into place; keeps the current file when no new one was sent. */
async function confirmUpload(
  files: VehicleFileStore | undefined,
  value: unknown,
  tenantId: string,
  deviceId: string,
  current?: { fileKey?: string },
): Promise<string | undefined> {
  if (value === undefined || value === null || value === '') return current?.fileKey;
  if (typeof value !== 'string') throw new InputError('fileKey is not valid');
  if (value === current?.fileKey) return value;
  if (!files) throw new InputError('file storage unavailable');
  if (!value.startsWith(pendingPrefix(tenantId, deviceId)) || value.includes('..'))
    throw new InputError('fileKey is not one of this vehicle’s uploads');
  const head = await files.head(value);
  if (!head) throw new InputError('the file did not finish uploading; try again');
  if (
    head.sizeBytes > maxDocumentBytes ||
    !(documentContentTypes as readonly unknown[]).includes(head.contentType)
  ) {
    await files.remove(value);
    throw new InputError('only PDF, JPG and PNG files under 10 MB are accepted');
  }
  const finalKey = `${filePrefix(tenantId, deviceId)}${value.slice(pendingPrefix(tenantId, deviceId).length)}`;
  await files.move(value, finalKey);
  return finalKey;
}

export async function refreshRoadLegal(
  data: Pick<DocumentData, 'listDocuments'>,
  fleet: Pick<DocumentFleet, 'setRoadLegal'>,
  tenantId: string,
  deviceId: string,
  vehicleType: VehicleType,
  today: string,
) {
  const result = roadLegal(await data.listDocuments(tenantId, deviceId), vehicleType, today);
  await fleet.setRoadLegal(tenantId, deviceId, {
    roadLegal: result.roadLegal,
    roadLegalReasons: result.reasons,
  });
}
