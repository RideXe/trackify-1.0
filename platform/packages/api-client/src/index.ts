import type { FuelType, VehicleType } from '@trackify/domain/vehicle';
import type {
  ActivityEntry,
  ActivityType,
  AlertSeverity,
  DutyStatus,
  IssueKind,
  PauseReason,
  SubscriptionPlan,
  WarningKind,
} from '@trackify/domain/activity';

export * from '@trackify/domain/activity';

export {
  defaultVehicleType,
  fuelTypes,
  isFuelType,
  toVehicleType,
  vehicleTypes,
  type FuelType,
  type VehicleType,
} from '@trackify/domain/vehicle';

export {
  effectiveModules,
  hasModule,
  industries,
  modules,
  type Industry,
  type Module,
} from '@trackify/domain/industry';
import type { Industry, Module } from '@trackify/domain/industry';

/** Who is signed in, and what their organisation can use. */
export interface Membership {
  tenantId: string;
  userId: string;
  role: string;
  email?: string;
  /** Empty means general. */
  industries: Industry[];
  /** Effective modules: the dashboard hides what is not listed; the API refuses it. */
  modules: Module[];
}

export interface TrackifyConfig {
  apiUrl: string;
  awsRegion: string;
  clientId: string;
  realtimeDns: string;
}

export interface Tokens {
  access_token: string;
  id_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

export interface DeviceState {
  status?: string;
  lastSeenAt?: number;
  latitude?: number;
  longitude?: number;
  speedKmh?: number;
  courseDeg?: number;
  fixTime?: number;
  accuracyM?: number;
  /** Server-side movement decision; GPS drift while parked does not count. */
  motion?: boolean;
  /** Total distance tracked for this vehicle. */
  odometerM?: number;
  /** The trip in progress, if the vehicle is moving. */
  trip?: { startTime: number; distanceM: number; maxSpeedKmh: number };
  /** Over its speed limit right now. */
  overspeeding?: boolean;
  /** The speeding episode in progress. */
  overspeed?: { startTime: number; maxSpeedKmh: number; speedLimitKmh: number; driverId?: string };
}

/** One stored GPS fix, as returned by the position history API. */
export interface StoredPosition {
  fixTime: number;
  messageId: string;
  valid: boolean;
  latitude: number;
  longitude: number;
  altitudeM?: number;
  speedKmh?: number;
  courseDeg?: number;
  accuracyM?: number;
}

export interface Device {
  deviceId: string;
  name: string;
  uniqueId: string;
  protocol: string;
  groupId: string;
  /** Missing from servers deployed before vehicle types existed; treat as the default. */
  vehicleType?: VehicleType;
  /** Admin-entered details. Missing means not entered; never fill them in with a guess. */
  model?: string;
  fuelType?: FuelType;
  /** Calendar date, YYYY-MM-DD. */
  purchasedOn?: string;
  colour?: string;
  /** May name a driver that was removed since; treat that as no driver assigned. */
  driverId?: string;
  /** Admin-set phone behaviour; unset means the defaults in @trackify/domain/activity. */
  trackerIntervalSeconds?: number;
  pauseLimitMinutes?: number;
  /** What the driver last reported from the phone app; unset means never on a shift. */
  dutyStatus?: DutyStatus;
  dutySince?: number;
  pauseReason?: PauseReason;
  pauseUntil?: number;
  /** Going faster raises a speeding alert; unset means no limit. */
  speedLimitKmh?: number;
  /** The sync interval the phone actually uses (vehicle, fleet default, plan limit). */
  effectiveTrackerIntervalSeconds?: number;
  /** From the vehicle's documents: false when insurance, PUC or permit has expired. */
  roadLegal?: boolean;
  roadLegalReasons?: DocumentType[];
  /** Odometer readings: unset follows the vehicle type (cars and taxis ask). */
  odometerRequired?: boolean;
  state?: DeviceState;
}

export {
  defaultReminderRules,
  documentApplies,
  documentContentTypes,
  documentTypeLabels,
  documentTypes,
  maxDocumentBytes,
  type DocumentStatus,
  type DocumentType,
  type ReminderRules,
} from '@trackify/domain/documents';
import type { DocumentStatus, DocumentType, ReminderRules } from '@trackify/domain/documents';

export {
  defaultCollegeRules,
  eveningFromMorning,
  isClock,
  lateMinutes,
  shiftBatch,
  stopEtas,
  studentCanSee,
  type BusRoute,
  type CollegeProfile,
  type CollegeRules,
  type Run,
  type RunStop,
  type Stop,
} from '@trackify/domain/college';
import type { BusRoute, CollegeProfile, Run } from '@trackify/domain/college';

/** A student as the transport office sees them; never hashes of tokens or PINs. */
export interface Student {
  studentId: string;
  name: string;
  usn: string;
  phone?: string;
  department?: string;
  year?: string;
  passValidUntil?: string;
  morning?: { routeId: string; stopId: string };
  evening?: { routeId: string; stopId: string; batchId?: string };
  consentAt?: number;
  firstOpenedAt?: number;
  lastOpenedAt?: number;
  hasPin?: boolean;
  createdAt: number;
}

/** A run with what the office screens need: bus position, ETAs, riders. */
export type RunView = Run & {
  busName?: string;
  riders: number;
  lateMin: number;
  etas: Array<number | undefined>;
  bus?: { latitude: number; longitude: number; updatedAt?: number; speedKmh?: number };
};

export interface VehicleDocument {
  deviceId: string;
  type: DocumentType;
  number?: string;
  issuer?: string;
  validFrom?: string;
  validUntil?: string;
  lifetime?: boolean;
  fileKey?: string;
  fileName?: string;
  premium?: number;
  cover?: 'comprehensive' | 'thirdParty';
  updatedAt: number;
  updatedBy: string;
  status: DocumentStatus;
}

export interface DocumentInput {
  type: DocumentType;
  number?: string;
  issuer?: string;
  validFrom?: string;
  validUntil?: string;
  lifetime?: boolean;
  fileKey?: string;
  fileName?: string;
  premium?: number;
  cover?: 'comprehensive' | 'thirdParty';
  /** Save an older document over a newer one on purpose. */
  replaceNewer?: boolean;
}

export interface DocumentFile {
  fileId: string;
  type: DocumentType;
  fileKey?: string;
  fileName?: string;
  validFrom?: string;
  validUntil?: string;
  lifetime?: boolean;
  number?: string;
  uploadedBy: string;
  uploadedAt: number;
}

export interface ServiceRecord {
  serviceId: string;
  date: string;
  odometerKm?: number;
  work: string;
  garage?: string;
  cost?: number;
  invoiceKey?: string;
  invoiceName?: string;
  createdBy: string;
  createdAt: number;
}

export interface ServicePlan {
  nextDueDate?: string;
  nextDueKm?: number;
  updatedAt: number;
  updatedBy: string;
}

export interface VehicleDocuments {
  today: string;
  applies: DocumentType[];
  documents: VehicleDocument[];
  servicePlan?: ServicePlan;
  services: ServiceRecord[];
  roadLegal: boolean;
  reasons: DocumentType[];
}

export interface FleetDocuments {
  today: string;
  types: DocumentType[];
  vehicles: Array<{
    deviceId: string;
    name?: string;
    vehicleType: VehicleType;
    applies: DocumentType[];
    documents: VehicleDocument[];
    roadLegal: boolean;
    reasons: DocumentType[];
  }>;
}

export interface Organisation {
  tenantId: string;
  name: string;
  dispatcherPhone?: string;
  /** IANA time zone for reports and emails; unset means Asia/Kolkata. */
  timeZone?: string;
  /** Default phone sync interval for vehicles without their own; unset means 30 s. */
  trackerIntervalSeconds?: number;
  /** Set by the platform operator; the server fills in the default plan. */
  plan?: SubscriptionPlan;
  /** Set by the platform owner; empty means general. */
  industries?: Industry[];
  /** Effective modules, worked out by the server. */
  modules?: Module[];
  /** The fastest interval the plan allows. */
  fastestTrackerIntervalSeconds?: number;
}

/** Who is told about which events, and how. Only administrators can see and change these. */
export interface AlertRule {
  ruleId: string;
  name: string;
  enabled: boolean;
  eventTypes: string[];
  /** Both empty means every vehicle. */
  deviceIds: string[];
  groupIds: string[];
  /** web = shown in the dashboard; email, push, sms, … */
  channels: string[];
  /** Empty means every active administrator. */
  userIds: string[];
}

export type AlertRuleInput = Pick<
  AlertRule,
  'name' | 'enabled' | 'eventTypes' | 'deviceIds' | 'groupIds' | 'channels' | 'userIds'
>;

/** A recorded vehicle event (speeding, geofence, …) as listed for the whole account. */
export interface FleetEvent {
  eventId: string;
  deviceId: string;
  deviceName?: string;
  type: string;
  eventTime: number;
  attributes: Record<string, string | number | boolean>;
}

/** The Android driver app as uploaded by the release script. */
export interface DriverAppInfo {
  available: boolean;
  version?: string;
  updatedAt?: number;
  sizeBytes?: number;
}

/** A link a driver can open on their phone to download the app; works for 24 hours. */
export interface DriverAppLink extends Omit<DriverAppInfo, 'available'> {
  url: string;
  expiresAt: number;
}

/** An alert pushed to this dashboard user as it happens. */
export interface LiveAlert {
  eventId: string;
  type: string;
  deviceId: string;
  eventTime: number;
  title: string;
  text: string;
}

export interface FleetAlert {
  alertId: string;
  deviceId: string;
  deviceName: string;
  entryId: string;
  type: ActivityType;
  kind?: IssueKind | WarningKind;
  severity: AlertSeverity;
  status: 'open' | 'acknowledged';
  createdAt: number;
  latitude?: number;
  longitude?: number;
  note?: string;
  acknowledgedAt?: number;
  acknowledgedBy?: string;
}

/** One completed trip, as recorded when the vehicle stopped. */
export interface FleetTrip {
  tripId: string;
  deviceId: string;
  deviceName?: string;
  startTime: number;
  endTime: number;
  distanceM: number;
  maxSpeedKmh: number;
  startLatitude: number;
  startLongitude: number;
  endLatitude: number;
  endLongitude: number;
  startAddress?: string;
  endAddress?: string;
  /** The trip's data looks wrong (GPS jumps, a gap, impossible speed); see reviewReasons. */
  needsReview: boolean;
  reviewReasons: TripReviewReason[];
  /** Set once someone in the office has checked it. */
  reviewedAt?: number;
  reviewedBy?: string;
  reviewNote?: string;
}

export type TripReviewReason = 'gpsJumps' | 'trackingGap' | 'impossibleSpeed' | 'phoneLeftVehicle';

export type DutyTripReviewReason = 'kmMismatch' | 'endMissing' | 'photoMissing' | 'clockAdjusted';

/** A duty trip from Start trip to End trip with odometer readings (module `odometer`). */
export interface DutyTrip {
  deviceId: string;
  deviceName?: string;
  clientId: string;
  status: 'open' | 'completed' | 'endMissing';
  startTime: number;
  startKm: number;
  startPhotoKey?: string;
  endTime?: number;
  endKm?: number;
  endPhotoKey?: string;
  odometerKm?: number;
  trackedKm?: number;
  gapKm?: number;
  gapPct?: number;
  kmMismatch?: boolean;
  reviewReasons: DutyTripReviewReason[];
  billedKmSource?: 'tracked' | 'odometer';
  billedBy?: string;
  driverName?: string;
  corrections?: Array<{
    field: 'startKm' | 'endKm';
    from: number;
    to: number;
    by: string;
    at: number;
    reason: string;
  }>;
}
export type TripStatusFilter = 'needsReview' | 'reviewed';

/** A driver entry as the dashboard reads it; photoUrl is a link that expires in 15 minutes. */
export type ActivityItem = ActivityEntry & { photoUrl?: string };

/** Everything about a vehicle an administrator can edit. null clears an optional field. */
export interface DeviceChanges {
  name?: string;
  vehicleType?: VehicleType;
  model?: string | null;
  fuelType?: FuelType | null;
  purchasedOn?: string | null;
  colour?: string | null;
  /** null unassigns the current driver. */
  driverId?: string | null;
  trackerIntervalSeconds?: number;
  pauseLimitMinutes?: number;
  /** km/h, 5 to 300; null removes the limit. */
  speedLimitKmh?: number | null;
  /** Ask for odometer readings (module `odometer`); null follows the vehicle type. */
  odometerRequired?: boolean | null;
}

/** A person who drives the tenant's vehicles; every detail is admin-entered. */
export interface Driver {
  driverId: string;
  name: string;
  phone?: string;
  licenceNumber?: string;
}

export interface DriverInput {
  name: string;
  phone?: string;
  licenceNumber?: string;
}

/** null clears an optional detail. */
export interface DriverChanges {
  name?: string;
  phone?: string | null;
  licenceNumber?: string | null;
}

export interface CreateDeviceInput {
  name: string;
  uniqueId: string;
  /** 'osmand' for the phone app, otherwise a tracker protocol such as 'gt06' or 'h02'. */
  protocol: string;
  retentionDays?: number;
  groupId?: string;
  vehicleType?: VehicleType;
}

export type SignInResult =
  | { status: 'authenticated'; tokens: Tokens }
  | { status: 'new-password-required'; username: string; session: string };

export class CognitoPasswordClient {
  constructor(private readonly config: Pick<TrackifyConfig, 'awsRegion' | 'clientId'>) {}

  async signIn(username: string, password: string): Promise<SignInResult> {
    const response = await this.call('InitiateAuth', {
      AuthFlow: 'USER_PASSWORD_AUTH',
      ClientId: this.config.clientId,
      AuthParameters: { USERNAME: username, PASSWORD: password },
    });
    if (response.ChallengeName === 'NEW_PASSWORD_REQUIRED') {
      if (typeof response.Session !== 'string') throw new Error('Sign-in session was not returned');
      return { status: 'new-password-required', username, session: response.Session };
    }
    return { status: 'authenticated', tokens: readAuthenticationResult(response) };
  }

  async setNewPassword(username: string, password: string, session: string): Promise<Tokens> {
    const response = await this.call('RespondToAuthChallenge', {
      ChallengeName: 'NEW_PASSWORD_REQUIRED',
      ClientId: this.config.clientId,
      ChallengeResponses: { USERNAME: username, NEW_PASSWORD: password },
      Session: session,
    });
    return readAuthenticationResult(response);
  }

  /** Fresh access and ID tokens. Cognito only returns a new refresh token when it rotates them. */
  async refresh(refreshToken: string): Promise<Tokens> {
    const response = await this.call('InitiateAuth', {
      AuthFlow: 'REFRESH_TOKEN_AUTH',
      ClientId: this.config.clientId,
      AuthParameters: { REFRESH_TOKEN: refreshToken },
    });
    const tokens = readAuthenticationResult(response);
    return { ...tokens, refresh_token: tokens.refresh_token ?? refreshToken };
  }

  private async call(operation: string, body: Record<string, unknown>) {
    const response = await fetch(`https://cognito-idp.${this.config.awsRegion}.amazonaws.com/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-amz-json-1.1',
        'x-amz-target': `AWSCognitoIdentityProviderService.${operation}`,
      },
      body: JSON.stringify(body),
    });
    const payload: unknown = await response.json();
    if (!response.ok) throw new Error(cognitoError(payload));
    if (!isRecord(payload)) throw new Error('Cognito returned an invalid response');
    return payload;
  }
}

/** The API rejected the sign-in and it could not be renewed; the user must sign in again. */
export class SessionExpiredError extends Error {
  constructor() {
    super('Your session expired. Please sign in again.');
    this.name = 'SessionExpiredError';
  }
}

export class TrackifyClient {
  private renewal: Promise<string | undefined> | undefined;

  constructor(
    readonly config: TrackifyConfig,
    private readonly accessToken: () => string | undefined,
    /** Called when the API answers 401. Returns a fresh access token, or undefined to give up. */
    private readonly renewAccessToken?: () => Promise<string | undefined>,
  ) {}

  me() {
    return this.request<Membership>('/me');
  }
  devices() {
    return this.request<{ items: Device[] }>('/devices');
  }
  createDevice(input: CreateDeviceInput) {
    return this.request<Device>('/devices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
  }
  /** Administrators only. */
  updateDevice(deviceId: string, changes: DeviceChanges) {
    return this.request<Device>(`/devices/${encodeURIComponent(deviceId)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(changes),
    });
  }
  /** Administrators only. Historical positions/events/trips still expire on their own TTL. */
  deleteDevice(deviceId: string) {
    return this.request<void>(`/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
  }
  drivers() {
    return this.request<{ items: Driver[] }>('/drivers');
  }
  /** Administrators only. */
  createDriver(input: DriverInput) {
    return this.request<Driver>('/drivers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
  }
  /** Administrators only. */
  updateDriver(driverId: string, changes: DriverChanges) {
    return this.request<Driver>(`/drivers/${encodeURIComponent(driverId)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(changes),
    });
  }
  /** Administrators only. Also unassigns the driver from every vehicle they were on. */
  deleteDriver(driverId: string) {
    return this.request<void>(`/drivers/${encodeURIComponent(driverId)}`, { method: 'DELETE' });
  }
  organisation() {
    return this.request<Organisation>('/organisation');
  }
  /** Administrators only. null removes the dispatcher phone, or resets the default interval. */
  updateOrganisation(changes: {
    name?: string;
    dispatcherPhone?: string | null;
    timeZone?: string;
    trackerIntervalSeconds?: number | null;
  }) {
    return this.request<Organisation>('/organisation', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(changes),
    });
  }
  /**
   * Completed trips across the fleet (or one vehicle), newest first. At most 31 days per call;
   * `truncated` means a vehicle had more trips than one call returns.
   */
  fleetTrips(from: number, to: number, deviceId?: string, status?: TripStatusFilter) {
    const query = new URLSearchParams({ from: String(from), to: String(to) });
    if (deviceId) query.set('deviceId', deviceId);
    if (status) query.set('status', status);
    return this.request<{ items: FleetTrip[]; truncated: boolean }>(`/trips?${query}`);
  }
  /** Every vehicle's documents with status (module `documents`). */
  fleetDocuments() {
    return this.request<FleetDocuments>('/documents');
  }
  vehicleDocuments(deviceId: string) {
    return this.request<VehicleDocuments>(`/devices/${encodeURIComponent(deviceId)}/documents`);
  }
  /** Uploads a document or invoice file and returns its key for saving. Admins only. */
  async uploadVehicleFile(deviceId: string, file: File) {
    const target = await this.request<{ fileKey: string; uploadUrl: string }>(
      `/devices/${encodeURIComponent(deviceId)}/documents/upload-url`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contentType: file.type, size: file.size }),
      },
    );
    const uploaded = await fetch(target.uploadUrl, {
      method: 'PUT',
      headers: { 'content-type': file.type },
      body: file,
    });
    if (!uploaded.ok) throw new Error('The file could not be uploaded. Try again.');
    return target.fileKey;
  }
  saveDocument(deviceId: string, input: DocumentInput) {
    return this.request<VehicleDocument>(`/devices/${encodeURIComponent(deviceId)}/documents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
  }
  deleteDocument(deviceId: string, type: DocumentType) {
    return this.request<void>(
      `/devices/${encodeURIComponent(deviceId)}/documents/${encodeURIComponent(type)}`,
      { method: 'DELETE' },
    );
  }
  documentHistory(deviceId: string, type: DocumentType) {
    return this.request<{ items: DocumentFile[] }>(
      `/devices/${encodeURIComponent(deviceId)}/documents/${encodeURIComponent(type)}/history`,
    );
  }
  /** A 5-minute link to view a stored document or invoice. */
  vehicleFileUrl(deviceId: string, key: string, name?: string) {
    const query = new URLSearchParams({ key });
    if (name) query.set('name', name);
    return this.request<{ url: string }>(`/devices/${encodeURIComponent(deviceId)}/files?${query}`);
  }
  addService(
    deviceId: string,
    input: Omit<ServiceRecord, 'serviceId' | 'createdBy' | 'createdAt'>,
  ) {
    return this.request<ServiceRecord>(`/devices/${encodeURIComponent(deviceId)}/services`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
  }
  saveServicePlan(deviceId: string, plan: { nextDueDate?: string; nextDueKm?: number }) {
    return this.request<ServicePlan>(`/devices/${encodeURIComponent(deviceId)}/service-plan`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(plan),
    });
  }
  reminderRules() {
    return this.request<ReminderRules>('/settings/reminders');
  }
  saveReminderRules(rules: Partial<ReminderRules>) {
    return this.request<ReminderRules>('/settings/reminders', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(rules),
    });
  }
  /** College transport (module `collegeTransport`). */
  college() {
    return this.request<CollegeProfile | null>('/college');
  }
  saveCollege(college: CollegeProfile) {
    return this.json<CollegeProfile>('/college', 'PUT', college);
  }
  busRoutes() {
    return this.request<{ items: BusRoute[] }>('/bus-routes');
  }
  /** Creates a route when it has no id yet, otherwise replaces it. */
  saveBusRoute(route: Omit<BusRoute, 'routeId'> & { routeId?: string }) {
    return route.routeId
      ? this.json<BusRoute>(`/bus-routes/${encodeURIComponent(route.routeId)}`, 'PUT', route)
      : this.json<BusRoute>('/bus-routes', 'POST', route);
  }
  deleteBusRoute(routeId: string) {
    return this.request<void>(`/bus-routes/${encodeURIComponent(routeId)}`, { method: 'DELETE' });
  }
  eveningFromMorning(routeId: string) {
    return this.json<BusRoute>(
      `/bus-routes/${encodeURIComponent(routeId)}/evening-from-morning`,
      'POST',
      {},
    );
  }
  students() {
    return this.request<{ items: Student[] }>('/students');
  }
  addStudent(student: Partial<Student>) {
    return this.json<Student>('/students', 'POST', student);
  }
  updateStudent(studentId: string, changes: Partial<Student>) {
    return this.json<Student>(`/students/${encodeURIComponent(studentId)}`, 'PATCH', changes);
  }
  deleteStudent(studentId: string) {
    return this.request<void>(`/students/${encodeURIComponent(studentId)}`, { method: 'DELETE' });
  }
  /** A 4-digit code for a student without a phone number. */
  setStudentPin(studentId: string, pin: string) {
    return this.json<void>(`/students/${encodeURIComponent(studentId)}/pin`, 'POST', { pin });
  }
  importStudents(csv: string, dryRun: boolean) {
    return this.json<{
      ready?: number;
      added?: number;
      alreadyListed?: number;
      errors: Array<{ line: number; message: string }>;
    }>(`/students/import${dryRun ? '?dryRun=true' : ''}`, 'POST', { csv });
  }
  runs(date?: string) {
    return this.request<{ date: string; items: RunView[] }>(
      `/runs${date ? `?date=${encodeURIComponent(date)}` : ''}`,
    );
  }
  run(runId: string) {
    return this.request<RunView>(`/runs/${encodeURIComponent(runId)}`);
  }
  /** Dispatchers and administrators: spare bus, notice to students, cancel, end. */
  runAction(
    runId: string,
    action: 'spare' | 'notice' | 'cancel' | 'end',
    body: Record<string, unknown> = {},
  ) {
    return this.json<Run>(`/runs/${encodeURIComponent(runId)}/${action}`, 'POST', body);
  }
  /** The link the bus's student QR code opens (module `studentAccess`). */
  busQr(deviceId: string) {
    return this.request<{ link: string; version: number }>(
      `/devices/${encodeURIComponent(deviceId)}/bus-qr`,
    );
  }
  rotateBusQr(deviceId: string) {
    return this.json<{ link: string; version: number }>(
      `/devices/${encodeURIComponent(deviceId)}/bus-qr/rotate`,
      'POST',
      {},
    );
  }
  private json<T>(path: string, method: string, body: unknown) {
    return this.request<T>(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  /** Duty trips with odometer readings (module `odometer`); at most 62 days per call. */
  odometerTrips(from: number, to: number, deviceId?: string) {
    const query = new URLSearchParams({ from: String(from), to: String(to) });
    if (deviceId) query.set('deviceId', deviceId);
    return this.request<{ items: DutyTrip[]; truncated: boolean }>(`/odometer-trips?${query}`);
  }
  private dutyTripPath(trip: Pick<DutyTrip, 'deviceId' | 'startTime' | 'clientId'>) {
    return `/odometer-trips/${encodeURIComponent(trip.deviceId)}/${trip.startTime}/${encodeURIComponent(trip.clientId)}`;
  }
  /** 15-minute links to the start and end odometer photos. */
  odometerPhotos(trip: Pick<DutyTrip, 'deviceId' | 'startTime' | 'clientId'>) {
    return this.request<{ start?: string; end?: string }>(`${this.dutyTripPath(trip)}/photos`);
  }
  /** Admins: which km goes on the trip sheet. */
  setBilledKm(
    trip: Pick<DutyTrip, 'deviceId' | 'startTime' | 'clientId'>,
    source: 'tracked' | 'odometer',
  ) {
    return this.request<DutyTrip>(`${this.dutyTripPath(trip)}/billing`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source }),
    });
  }
  /** Admins: fix a mistyped reading; the original stays in the trip's corrections. */
  correctReading(
    trip: Pick<DutyTrip, 'deviceId' | 'startTime' | 'clientId'>,
    field: 'startKm' | 'endKm',
    value: number,
    reason: string,
  ) {
    return this.request<DutyTrip>(`${this.dutyTripPath(trip)}/correct`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ field, value, reason }),
    });
  }
  /** Admins: a new baseline after the odometer is replaced or rolls over. */
  resetOdometer(deviceId: string, readingKm: number, reason: string) {
    return this.request<{ lastEndReadingKm: number }>(
      `/devices/${encodeURIComponent(deviceId)}/odometer-reset`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ readingKm, reason }),
      },
    );
  }
  /** Dispatchers and administrators: marks a trip checked, with an optional note. */
  reviewTrip(trip: Pick<FleetTrip, 'deviceId' | 'startTime' | 'tripId'>, note?: string) {
    const path = `/trips/${encodeURIComponent(trip.deviceId)}/${trip.startTime}/${encodeURIComponent(trip.tripId)}/review`;
    return this.request<FleetTrip>(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(note?.trim() ? { note: note.trim() } : {}),
    });
  }
  /** The most recent alerts, newest first, open and acknowledged alike. */
  alerts() {
    return this.request<{ items: FleetAlert[] }>('/alerts');
  }
  /** Dispatchers and administrators. */
  acknowledgeAlert(alertId: string) {
    return this.request<FleetAlert>(`/alerts/${encodeURIComponent(alertId)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'acknowledged' }),
    });
  }
  /** Driver entries and admin messages, newest first. Defaults to the last seven days. */
  activity(deviceId: string, from?: number, to?: number) {
    const query = new URLSearchParams();
    if (from !== undefined) query.set('from', String(from));
    if (to !== undefined) query.set('to', String(to));
    return this.request<{ items: ActivityItem[] }>(
      `/devices/${encodeURIComponent(deviceId)}/activity${query.size ? `?${query}` : ''}`,
    );
  }
  /** Shows on the driver's phone the next time the app checks for messages. */
  sendMessage(deviceId: string, text: string) {
    return this.request<ActivityEntry>(`/devices/${encodeURIComponent(deviceId)}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
  }
  /** Newest first; at most `limit` (max 5,000) fixes per call. */
  positions(deviceId: string, from: number, to: number, limit = 1_000) {
    return this.request<{ items: StoredPosition[] }>(
      `/devices/${encodeURIComponent(deviceId)}/positions?from=${from}&to=${to}&limit=${limit}`,
    );
  }
  events(deviceId: string, from: number, to: number, limit = 100) {
    return this.request<{ items: Array<Record<string, unknown>> }>(
      `/devices/${encodeURIComponent(deviceId)}/events?from=${from}&to=${to}&limit=${limit}`,
    );
  }
  trips(deviceId: string, from: number, to: number, limit = 100) {
    return this.request<{ items: Array<Record<string, unknown>> }>(
      `/devices/${encodeURIComponent(deviceId)}/trips?from=${from}&to=${to}&limit=${limit}`,
    );
  }
  summary(deviceId: string, from?: string, to?: string) {
    const query = new URLSearchParams();
    if (from) query.set('from', from);
    if (to) query.set('to', to);
    return this.request<{ items: Array<Record<string, unknown>> }>(
      `/devices/${encodeURIComponent(deviceId)}/summary${query.size ? `?${query}` : ''}`,
    );
  }

  driverApp() {
    return this.request<DriverAppInfo>('/driver-app');
  }
  /** Dispatchers and administrators; fails with a plain message before the app is published. */
  createDriverAppLink() {
    return this.request<DriverAppLink>('/driver-app/links', { method: 'POST' });
  }
  alertRules() {
    return this.request<{ items: AlertRule[] }>('/alert-rules');
  }
  createAlertRule(input: AlertRuleInput) {
    return this.request<AlertRule>('/alert-rules', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
  }
  updateAlertRule(ruleId: string, changes: Partial<AlertRuleInput>) {
    return this.request<AlertRule>(`/alert-rules/${encodeURIComponent(ruleId)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(changes),
    });
  }
  /** Events across every vehicle the user may see, newest first. */
  fleetEvents(from: number, to: number, types: string[] = [], limit = 500) {
    const query = new URLSearchParams({ from: String(from), to: String(to), limit: String(limit) });
    if (types.length) query.set('types', types.join(','));
    return this.request<{ items: FleetEvent[] }>(`/events?${query}`);
  }

  subscribeFleet(tenantId: string, onUpdate: (state: DeviceState & { deviceId: string }) => void) {
    return this.subscribe(`/fleet/${tenantId}`, (value) => {
      if (isDeviceUpdate(value)) onUpdate(value);
    });
  }

  /** Alerts sent to this user's dashboard (the "web" channel of alert rules), as they happen. */
  subscribeAlerts(tenantId: string, userId: string, onAlert: (alert: LiveAlert) => void) {
    return this.subscribe(`/fleet/${tenantId}/users/${userId}`, (value) => {
      if (isLiveAlert(value)) onAlert(value);
    });
  }

  private subscribe(channel: string, onData: (value: unknown) => void) {
    const token = this.accessToken();
    if (!token || !this.config.realtimeDns) return () => undefined;
    const authorization = { Authorization: token, host: this.config.realtimeDns };
    const header = base64Url(JSON.stringify(authorization));
    const socket = new WebSocket(
      `wss://${this.config.realtimeDns}/event/realtime?header=${header}&payload=e30=`,
      ['aws-appsync-event-ws'],
    );
    let subscriptionId = '';
    socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'connection_init' })));
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(String(data)) as Record<string, unknown>;
      if (message.type === 'connection_ack') {
        subscriptionId = randomId();
        socket.send(
          JSON.stringify({
            type: 'subscribe',
            id: subscriptionId,
            channel,
            authorization,
          }),
        );
      }
      if (message.type === 'data') {
        const raw = message.event ?? message.data;
        onData(typeof raw === 'string' ? JSON.parse(raw) : raw);
      }
    });
    return () => {
      if (subscriptionId && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'unsubscribe', id: subscriptionId }));
      }
      socket.close();
    };
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const token = this.accessToken();
    if (!token) throw new SessionExpiredError();
    const send = (bearer: string) =>
      fetch(`${this.config.apiUrl}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${bearer}`, ...init?.headers },
      });
    let response = await send(token);
    if (response.status === 401) {
      // Access tokens last an hour; renew once and retry before giving up on the session.
      const renewed = await this.renew();
      if (renewed) response = await send(renewed);
    }
    if (response.status === 401) throw new SessionExpiredError();
    if (response.status === 403) throw new Error('Access denied');
    if (!response.ok) {
      const payload: unknown = await response.json().catch(() => undefined);
      const message =
        isRecord(payload) && typeof payload.message === 'string' ? payload.message : '';
      throw new Error(message || `Request failed (${response.status})`);
    }
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  }

  /** Requests that fail together share one renewal instead of each spending the refresh token. */
  private renew(): Promise<string | undefined> {
    if (!this.renewAccessToken) return Promise.resolve(undefined);
    this.renewal ??= this.renewAccessToken()
      .catch(() => undefined)
      .finally(() => {
        this.renewal = undefined;
      });
    return this.renewal;
  }
}

function base64Url(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return globalThis.btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function randomId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isLiveAlert(value: unknown): value is LiveAlert {
  if (typeof value !== 'object' || value === null) return false;
  const alert = value as Record<string, unknown>;
  return (
    typeof alert.title === 'string' &&
    typeof alert.deviceId === 'string' &&
    typeof alert.type === 'string'
  );
}

function isDeviceUpdate(value: unknown): value is DeviceState & { deviceId: string } {
  return isRecord(value) && typeof value.deviceId === 'string';
}

function readAuthenticationResult(response: Record<string, unknown>): Tokens {
  const result = response.AuthenticationResult;
  if (!isRecord(result) || typeof result.AccessToken !== 'string') {
    throw new Error('Cognito did not return authentication tokens');
  }
  return {
    access_token: result.AccessToken,
    id_token: typeof result.IdToken === 'string' ? result.IdToken : undefined,
    refresh_token: typeof result.RefreshToken === 'string' ? result.RefreshToken : undefined,
    expires_in: typeof result.ExpiresIn === 'number' ? result.ExpiresIn : undefined,
  };
}

function cognitoError(payload: unknown) {
  if (!isRecord(payload)) return 'Sign-in failed';
  const code = typeof payload.__type === 'string' ? payload.__type.split('#').at(-1) : '';
  if (code === 'NotAuthorizedException') return 'Incorrect email or password';
  if (code === 'UserNotFoundException') return 'Incorrect email or password';
  if (code === 'UserNotConfirmedException') return 'This account has not been confirmed';
  if (code === 'PasswordResetRequiredException') return 'A password reset is required';
  if (code === 'TooManyRequestsException') return 'Too many attempts. Please try again shortly';
  return typeof payload.message === 'string' ? payload.message : 'Sign-in failed';
}

export function tokenExpired(token: string, marginMs = 30_000) {
  const encoded = token.split('.')[1];
  if (!encoded) return true;
  const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const payload = JSON.parse(globalThis.atob(normalized)) as { exp?: number };
  return typeof payload.exp !== 'number' || payload.exp * 1000 < Date.now() + marginMs;
}
