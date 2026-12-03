# Industry modules — feature flows and implementation plan

Status: **built on `feat/v1`, not deployed** (3 December 2026); see
[Implementation status](#implementation-status). Replaces the build steps in "Trackify — New
Features Implementation Guide" (27 Nov 2026) and implements the screens in "Trackify — All UI
Screens" with the changes listed in section 1.

## Implementation status

Phases 0–4 are built and covered by tests (`npm run check`: lint, format, types, 770+ tests, CDK
synth). Phase 5's local parts are built; its deployed checks are a runbook (below).

| Phase               | Where the code is                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 Industry switches | `packages/domain/src/industry.ts`, `services/api/src/modules.ts`, `tools/org-modules`, `tools/bootstrap-tenant --industries`, dashboard menu (`app/nav-modules.ts`), Settings                                                                                                                                                                                                                       |
| 1 Trips upgrade     | `tripReview` in `packages/fleet`, rejected-fix counting in `fleet-processing-store.ts`, `GET /trips?status=`, `POST /trips/{deviceId}/{startTime}/{tripId}/review`, `app/trips.tsx`, `app/trip-sheet.ts`                                                                                                                                                                                            |
| 2 Documents         | `packages/domain/src/documents.ts`, `packages/data/src/document-store.ts`, `services/api/src/document-routes.ts`, `services/notify/src/renewals.ts` (hourly), bucket `VehicleFiles`, `app/documents.tsx`, driver warning at shift start                                                                                                                                                             |
| 3 Odometer          | `packages/domain/src/odometer.ts`, `packages/data/src/odometer-store.ts`, `services/api/src/phone-odometer.ts`, `services/api/src/odometer-routes.ts`, `app/odometer-trips.tsx`, driver app `services/odometer.ts` + `screens/OdometerSheet.tsx`                                                                                                                                                    |
| 4 College           | `packages/domain/src/college.ts`, `packages/data/src/college-store.ts`, run step in `fleet-processing-store.ts`, `services/notify/src/run-monitor.ts` (every minute), `services/api/src/college-routes.ts`, `phone-college.ts`, `student-api.ts` (own Lambda + CloudFront `StudentCdn`), dashboard `app/college-admin.tsx`, `app/runs.tsx`, student page `app/b/`, driver app `screens/RunCard.tsx` |
| 5 Hardening         | `services/api/test/isolation.test.ts`, simulator `route` mode (`tools/device-simulator`)                                                                                                                                                                                                                                                                                                            |

### Where the build differs from this plan

- **Trips (6):** done as planned, including the `byTenantMonth` index, the backfill tool
  (`tools/backfill-trip-months`) and the "phone left vehicle" review reason (from the driver's
  `phone-left-vehicle` warning during the trip).
- **Documents (7):** no presigned-POST library is installed. Uploads use a 10-minute presigned PUT
  into `pending/`; the API checks size and type with a HEAD before moving the file into place, and
  deletes files that fail. S3 removes leftovers under `pending/` after a day. One alert is raised
  per document reminder (not one combined alert per vehicle per day).
- **Odometer (8):** duty trips live in the Core table (`ODOTRIP#<start>#<vehicle>#<id>`), not the
  Trips table. Tracked km is measured again once, 15 minutes after the trip, in case an offline
  phone's positions arrive late. Billed km is chosen in the dashboard and printed on the duty-trip
  sheet (Trips → Duty trips → Trip sheet); on a mismatch nothing is billed until the office
  chooses.
- **College (9):** office routes are `/bus-routes` (not `/routes`). The live run is kept on the
  bus's vehicle item (`activeRun`, plus `armedRun` for auto-start), not on DeviceState: processing
  replaces the whole DeviceState item on every position. The bus QR and view-key secret is one
  random value per college in the Core table (`QRSECRET`), not SSM. The student token travels in an
  `x-student-token` header (CloudFront only forwards `Authorization` with caching on). The student
  page map shows the bus only.
- **Security and load (11, 12):** the student Lambda's reserved concurrency (20) and the WAF
  (`Trackify-prod-StudentWaf`, us-east-1: sign-in and request limits per address, AWS IP-reputation
  and known-bad-input lists) are created only for `env=prod`.
- **Dependencies:** all npm security advisories fixed on 3 December 2026 (`npm audit`: 0):
  next 16.5.0, vitest 4.1.12, eslint 10.16.0, typescript-eslint 8.74.0, aws-cdk-lib 2.278.0,
  aws-cdk 2.1149.0, React Native CLI 20.2.0, plus lockfile-only fixes. Use Node 24 (`.nvmrc`):
  npm 10 (Node 22) hits an npm bug on this lockfile. Lint runs with a 6 GB heap: the newer
  typescript-eslint needs a little more than Node's default to type-check every workspace.

### Before the first deploy of this branch

1. Check the Lambda concurrency quota (section 12.4); request 1,000 if lower.
2. Deploy the backend (`cdk diff` first). New: bucket `VehicleFiles`, Lambdas `StudentApiHandler`,
   `RenewalReminders`, `RunMonitor`, CloudFront `StudentCdn`, about 60 new API routes, and write
   access to the Core table for the processor.
3. Set the Amplify build variable `NEXT_PUBLIC_STUDENT_API_URL` to the `StudentApiUrl` stack
   output, and rebuild the dashboard.
4. Backfill the trips month index once:
   `npm start -w @trackify/backfill-trip-months -- --table <TripsTable> --profile <p>` (dry run),
   then again with `--apply`.
5. Set each organisation's industries with `tools/org-modules` (dry run first, then `--apply`).
6. Build and send the driver app (`npm run release:android`) with a higher versionCode.
7. Prod only: bootstrap CDK in us-east-1 too (the WAF stack lives there).

### Phase 5 runbook (needs a deployed environment)

| Check                     | How                                                                                                                                                                                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stop detection end to end | Create a route on dev, export its stops as JSON, then `INGEST_URL=<phone ingest URL> npm start -w @trackify/device-simulator -- route stops.json` (add `GAP_AFTER_STOP=1` or `JUMP_AT_FIX=20` for faults, `REALTIME=1` to watch it live). Expect arrived/left/skipped and an end at the gate on Today's runs. |
| Isolation                 | With two organisations (one per industry), try each one's admin login, student token, bus QR and view key against the other. All must refuse.                                                                                                                                                                 |
| Brute force               | Sign in 6 times with wrong digits for one USN: the 6th answers 429. 21 wrong tries from one address: 429.                                                                                                                                                                                                     |
| Flood                     | Hammer `/p/live/<key>` through the CloudFront URL while 50 simulated phones report every 15 s; tracking delay must stay under 5 s.                                                                                                                                                                            |
| Load                      | 50 vehicles every 15 s for an hour plus 3,000 student pages polling every 10 s.                                                                                                                                                                                                                               |
| Real phones               | The pilot drivers' own phones for a full day each, battery saver off.                                                                                                                                                                                                                                         |
| Every alert once          | Late run, skipped stop, run not started, phone offline, expired document, km mismatch, SOS.                                                                                                                                                                                                                   |
| Prod only                 | WAF (rate rule per IP + AWS managed bot rules) on `StudentCdn`, in us-east-1.                                                                                                                                                                                                                                 |

## Contents

1. [Decisions](#1-decisions)
2. [What already exists](#2-what-already-exists)
3. [Industries and modules](#3-industries-and-modules)
4. [Phases at a glance](#4-phases-at-a-glance)
5. [Phase 0 — Industry switches](#5-phase-0--industry-switches)
6. [Phase 1 — Trips upgrade](#6-phase-1--trips-upgrade-every-organisation)
7. [Phase 2 — Documents, service and renewals](#7-phase-2--documents-service-and-renewals-every-organisation)
8. [Phase 3 — Cab pack: odometer](#8-phase-3--cab-pack-odometer)
9. [Phase 4 — College pack](#9-phase-4--college-pack)
10. [Notifications (in-app only)](#10-notifications-in-app-only)
11. [Security](#11-security)
12. [Scalability and load](#12-scalability-and-load)
13. [Edge cases](#13-edge-cases)
14. [Phase 5 — Hardening, testing and pilot](#14-phase-5--hardening-testing-and-pilot)
15. [Open decisions and later work](#15-open-decisions-and-later-work)

---

## 1. Decisions

| #   | Decision                                                                                                                                                                                                                             | Date  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- |
| D1  | One platform serves every industry. Each organisation is given **one or more industries**; each industry switches on a set of **modules** (features, menus, driver-app screens, jobs).                                               | 2 Dec |
| D2  | Launch with two industries: **Cab operator** and **College transport**. Every organisation also gets the core.                                                                                                                       | 2 Dec |
| D3  | Notifications are **in-app only**: dashboard alerts and driver-app messages. No WhatsApp, SMS or email for now.                                                                                                                      | 2 Dec |
| D4  | No Play Store release for now. The driver app stays a **link download** (`npm run release:android`).                                                                                                                                 | 2 Dec |
| D5  | Build on the serverless platform in this folder. The 27 Nov guide's Traccar adapter, SQL tables and migrations **do not apply**: there is no Traccar in the live system.                                                             | 2 Dec |
| D6  | College buses: the **phone stays in the bus**, tied to it once with a setup code. The daily "driver scans the bus QR to start" step is dropped for now.                                                                              | 2 Dec |
| D7  | Students get in with a **bus QR code** (poster in each bus and on the notice board, also shown and shareable in the driver app) plus a one-time **USN + last 4 phone digits** check. Then "Add to Home Screen". We never send links. | 2 Dec |
| D8  | "Notify me before my stop" works **while the student page is open** (sound and vibration). Browser push comes later.                                                                                                                 | 2 Dec |
| D9  | The public student page runs on its **own capped Lambda behind CloudFront**, so a flood can never slow tracking, the driver app or the dashboard.                                                                                    | 2 Dec |

## 2. What already exists

The 27 Nov guide plans several things that are already built. Reuse them; do not rebuild.

| Needed for          | Already in the platform                                                                                                                                    | Where                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Trips               | Live trip detection (`tripStarted`/`tripEnded`), Trips table (2-year TTL), daily totals, trip and stop reports, CSV, dashboard Trips page and vehicle page | `packages/fleet`, `packages/data/src/fleet-processing-store.ts`, `services/api/src/reports.ts`, `apps/dashboard-web/app/trips.tsx` |
| Data-quality check  | Implausible-fix filtering before positions reach the map and trips                                                                                         | `isPlausibleLiveFix` in `packages/fleet/src/index.ts`                                                                              |
| Stops, campus gate  | Geofences with enter and exit events                                                                                                                       | `GEOFENCE#` items, `geofenceEnter`/`geofenceExit`                                                                                  |
| Driver shifts       | Duty on/off, pauses, shift start and end, activity log                                                                                                     | `services/api/src/phone.ts`                                                                                                        |
| Odometer photos     | Phone photo upload through signed S3 links (`POST /phone/photos`), `PhotoCapture` component, camera library `react-native-camera-kit`                      | `services/api/src/phone.ts`, `apps/mobile/src/components/PhotoCapture.tsx`                                                         |
| Offline phone queue | Buffered position uploads that survive going offline                                                                                                       | `apps/mobile/src/services/upload.ts`                                                                                               |
| QR codes            | `qrcode` library in the dashboard                                                                                                                          | `apps/dashboard-web/package.json`                                                                                                  |
| Student links       | Share links: random token, only a hash stored, expiry, revocable                                                                                           | `packages/data/src/share-store.ts`                                                                                                 |
| In-app alerts       | Alerts list with acknowledge, `web` notification channel, realtime fan-out                                                                                 | `packages/data/src/activity-store.ts`, `services/notify`                                                                           |
| Service due         | `maintenance` event type and `MAINT#` items                                                                                                                | `packages/domain/src/event.ts`                                                                                                     |
| Overspeed, SOS      | Per-vehicle speed limit, `overspeed` event, `sos` alarm                                                                                                    | `packages/domain`                                                                                                                  |
| Scheduled jobs      | 1-minute Operations schedule, 15-minute Notifications schedule, sparse `byDueTime` index for due work                                                      | `infra/lib/stacks/operations-stack.ts`, `notification-stack.ts`, `data-stack.ts`                                                   |
| Tenancy             | Organisation comes from the login, never the request; every key is `TENANT#<id>`-prefixed                                                                  | ADR 0006                                                                                                                           |
| Vehicle types       | `car, taxi, motorbike, scooter, van, truck, bus, schoolBus, tractor, ambulance, asset, other`                                                              | `packages/domain/src/vehicle.ts`                                                                                                   |

**Result: no new packages are expected.** If one turns out to be needed, it goes through the
package approval process first.

## 3. Industries and modules

### 3.1 Three layers

```
CORE (every organisation, cannot be switched off)
  live map · vehicles · drivers · trips + trip review + trip sheet · alerts · reports · route history

MODULES (switches)
  documents        documents, service log, renewal reminders, road-legal flag
  odometer         start/end trip readings with photos, km mismatch, billed-km choice
  collegeTransport college setup, routes and stops, students, daily runs, office alerts
  studentAccess    bus QR codes, student page            (requires collegeTransport)

INDUSTRIES (presets = a list of modules)
  general          documents
  cabOperator      documents, odometer
  collegeTransport documents, collegeTransport, studentAccess
```

An organisation with several industries gets the **union** of their modules. Adding an industry
later (school, logistics, rental, machinery) means adding a preset and any new modules. The core
and existing modules do not change.

### 3.2 Where it is stored

On the organisation item (`pk TENANT#<id>`, `sk META`), next to `plan`:

| Attribute         | Example                       | Notes                                  |
| ----------------- | ----------------------------- | -------------------------------------- |
| `industries`      | `["collegeTransport"]`        | Missing or empty means `["general"]`   |
| `moduleOverrides` | `{ "add": [], "remove": [] }` | Platform owner only; for special deals |

The effective module list is **computed, never stored**:
`modules = union(presets of industries) + overrides.add − overrides.remove`, then dependencies
are applied (removing `collegeTransport` also removes `studentAccess`). One function in
`packages/domain` does this, and the API, dashboard, driver app and jobs all use it.

### 3.3 Enforcement

| Layer              | Rule                                                                                                                                                                                                                    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API                | A `requireModule(membership, 'collegeTransport')` guard on every module route. Off → `403 { message: 'feature not enabled for this organisation' }`. The server is the real gate; hiding menus is only for convenience. |
| Dashboard          | The menu, settings tabs and vehicle-page tabs come from `modules` in the `/me` response.                                                                                                                                |
| Driver app         | `GET /phone/config` returns `modules`. The app shows Start/End trip (odometer) or Start run (college) only when that module is on.                                                                                      |
| Jobs               | Renewal and run jobs skip organisations without the module.                                                                                                                                                             |
| Public student API | Refuses bus QR codes and tokens of organisations without `studentAccess`.                                                                                                                                               |

### 3.4 Who sets the industry

For now only the platform owner sets it, with the tools (Phase 0). Organisation admins see it
read-only in Settings. An owner console comes later (section 15).

Switching a module **off** hides it and blocks its API, but **keeps its data**. Switching it
back on restores everything.

## 4. Phases at a glance

| Phase | What                                                                                         | Depends on | Difficulty  | Effort     |
| ----- | -------------------------------------------------------------------------------------------- | ---------- | ----------- | ---------- |
| 0     | Industry switches                                                                            | —          | Medium      | 3–4 days   |
| 1     | Trips upgrade (core)                                                                         | 0          | Easy–Medium | 3 days     |
| 2     | Documents, service, renewals (`documents`)                                                   | 0          | Medium      | 5 days     |
| 3     | Cab pack: odometer (`odometer`)                                                              | 0, 1       | Medium      | 4 days     |
| 4     | College pack (`collegeTransport`, `studentAccess`) incl. student page security and load work | 0          | Hard        | 12–14 days |
| 5     | Hardening, security and load tests, pilot                                                    | all        | Medium      | 5 days     |

Total is about 32–35 working days for one developer. Phases 1–2 and Phase 4 can run in parallel
with two developers. Recommended order: **0 → 1 → 2 → 3** for the cab pilot, then **4 → 5** for
the college pilot. If the college pilot must come first: 0 → 4 → 5, then 1 → 2 → 3.

**Prerequisite for any pilot:** the account's Lambda concurrency limit must be 1,000 (see 12.4).

---

## 5. Phase 0 — Industry switches

### Build

1. **Domain** (`packages/domain`): `industries`, `modules`, presets, dependencies,
   `effectiveModules(org)`. Unit-tested.
2. **Data** (`packages/data`): read and write `industries` and `moduleOverrides` on the
   organisation item. Validate names against the domain list.
3. **API**: `/me` returns `organisation.industries` and `modules`. Add the `requireModule` guard.
   `GET /phone/config` returns `modules`.
4. **Tools**:
   - `tools/bootstrap-tenant` gets `--industries cabOperator,collegeTransport` (default
     `general`).
   - New `tools/org-modules`: list organisations with their industries; set industries and
     overrides on an existing organisation. Dry run unless `--apply`. Writes an audit entry.
5. **Dashboard**: menus and tabs from `modules`; Settings shows the industries read-only.
6. **Driver app**: reads `modules` from config and hides screens of disabled modules.

### Edge cases

- An organisation created before this has no `industries` → treated as `general`.
- Unknown industry or module name in the database (typo, rollback) → ignored and logged, never a
  crash.
- A module is switched off while someone has its page open → the next API call returns 403, and
  the page shows "This feature is not enabled" instead of an error.
- The driver app has old config cached → it refreshes config on every app start and every shift
  start. The server still refuses disabled module calls.

### Done when

The "Trackify" organisation set to `cabOperator` shows Documents and odometer screens. A new
`collegeTransport` organisation shows the college menus and not the cab ones. A direct API call
to a disabled module returns 403. Org A's token never sees org B's settings.

---

## 6. Phase 1 — Trips upgrade (every organisation)

Trips are already detected and stored. This phase adds what the design's boards A and B need.

### Build

1. **Fleet-wide trips list.** Today trips are read one vehicle at a time. Add a
   `byTenantMonth` index to the Trips table (`tenantMonthPk = <tenantId>#<YYYY-MM>`, sort by
   start time), the same pattern the Events table uses. New trips carry the two attributes; a
   one-off script adds them to the last 90 days of trips.
   `GET /trips?from&to&deviceId&driverId&status&cursor` reads only the months in range, with
   paging.
2. **Needs-review flag**, computed when the processor completes a trip. A trip needs review when
   any of these holds:
   - an average speed impossible for its top speed;
   - fixes dropped as jumps faster than 150 km/h during the trip (the processor already drops
     them; it now counts them on the trip);
   - a gap longer than 5 minutes between fixes during the trip.
     It stores `needsReview: true` and `reviewReasons: [...]`. A "phone left vehicle" reason is
     added once such an alert exists. The platform does not have it today.
3. **Review action.** `POST /trips/{deviceId}/{tripId}/review { note? }` (admin or dispatcher)
   sets `reviewedBy` and `reviewedAt` and writes an audit entry.
4. **Trip sheet.** A print view in the dashboard (`/trips/sheet`) for one trip or a month:
   company, vehicle, driver, times, places, tracked km, odometer km (when Phase 3 is on), a route
   map and the review status. The browser's "Save as PDF" produces the file, so no PDF library or
   server work is needed.
5. **Screens.** Trips page filters, five totals, table, side panel with Replay route and Trip
   sheet (board A). Vehicle page Trips tab, last 30 days (board B).

### Edge cases

- A trip crossing midnight counts on its start day (the processor already does this).
- Phone offline during a trip → positions arrive late and in order through the FIFO queue. The
  trip is completed when they arrive; a gap over 5 minutes flags it.
- A vehicle is deleted → its trips stay until their TTL, for trip sheets. The list shows
  "Removed vehicle".
- A very busy month → `GET /trips` is paged (100 per page) and never returns everything at once.
- Reviewing the same trip twice → the latest review wins, and both are in the audit log.

### Done when

A 20-minute test drive appears as one trip within 2 minutes of ending, with distance within 5%
of the car's odometer, and its trip sheet prints. A trip with a forced GPS jump shows "Needs
review".

---

## 7. Phase 2 — Documents, service and renewals (every organisation)

Module `documents`. Boards C, D and E.

### Data (Core table, `pk TENANT#<id>`)

| `sk`                                               | Holds                                                                                                                                                                                    |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DOC#<deviceId>#<docType>`                         | Current document: number, issuer, `validFrom`, `validUntil` or `lifetime: true`, `fileKey`, extra fields (insurer, premium, cover), `status`, and `dueKey`/`dueAt` for the next reminder |
| `DOCFILE#<deviceId>#<docType>#<ulid>`              | Every upload ever made (history): `fileKey`, `uploadedBy`, `uploadedAt`, dates at that time                                                                                              |
| `SERVICE#<deviceId>#<ulid>`                        | Service record: date, odometer km, work done, garage, cost, `invoiceKey`                                                                                                                 |
| `SERVICEPLAN#<deviceId>`                           | Next service due date and/or km, intervals                                                                                                                                               |
| `REMINDERRULES`                                    | Days-before list per document type, who is told                                                                                                                                          |
| `REMINDED#<deviceId>#<docType>#<threshold>#<date>` | One per reminder sent; `expiresAt` 400 days; conditional put = never sent twice                                                                                                          |

Document types: `rc, insurance, puc, permit, fitness, roadTax, ais140, other`. Permit, fitness
and AIS-140 apply only to commercial types (`taxi, bus, schoolBus, truck, van`); they are hidden
for others, and their data is kept if the type changes.

### Files

- A new private S3 bucket `VehicleFiles`: all public access blocked, encrypted, keys
  `tenants/<tenantId>/vehicles/<deviceId>/<docs|service>/<ulid>.<ext>`.
- Upload: `POST /devices/{id}/documents/upload-url { docType, contentType, size }` returns a
  **presigned POST** with conditions: `content-length-range` up to 10 MB, the exact content type,
  and the exact key. The allowed types are `application/pdf`, `image/jpeg` and `image/png`. A
  presigned PUT cannot enforce size, so it is not used.
- Save: `POST /devices/{id}/documents { docType, fileKey, ... }`. The server checks the key
  belongs to this tenant and vehicle, and HEADs the object to confirm the size and type before
  saving.
- View: `GET .../file-url` returns a signed GET valid for 5 minutes. Files are never public.

### Reminder job

- Each `DOC#` and `SERVICEPLAN#` item carries `dueKey = RENEW#<0-9>` (10 shards) and
  `dueAt = <next reminder time>`, computed from the rules: 9:00 AM in the organisation's time
  zone on the next threshold day.
- An **hourly** job queries the existing `byDueTime` index for `dueAt <= now` in each shard. It
  reads only what is due, so it costs the same with 10 vehicles or 100,000.
- For each due item: work out the threshold, do a conditional put of `REMINDED#...` (skip if it
  exists), create the in-app alert, then move `dueAt` to the next threshold. After expiry: daily
  at 9:00 until renewed.
- Default rules: insurance 30/15/7/1, PUC 15/7/1, permit and fitness 60/30/15/7, road tax
  30/15/7 days; service 15/7/1 days or 500 km before due.
- **One alert per vehicle per day.** Several documents due on the same vehicle are combined into
  one alert, so nobody gets spammed.
- Who is told: all admins (dashboard alert); the assigned driver for PUC and service (driver-app
  message).

### Road-legal flag

When insurance, PUC or (for commercial types) permit is expired, the vehicle item gets
`roadLegal: false` and `roadLegalReasons`. It is recomputed on every document save and by the
reminder job. The map shows "Not road-legal". At shift start the driver app shows a warning. It
does **not** block the shift (open decision O2).

### Service due by km

The km comes from the latest odometer reading (Phase 3) where there is one. Otherwise it is the
tracked distance since the last service (daily totals already hold it).

### Screens

Vehicle Documents and service tab (board C), all-vehicles grid with reminder rules (board D),
Renewals list (board E, inside the dashboard).

### Edge cases

- Lifetime documents (RC, road tax on private cars) → `lifetime: true`, no expiry, no reminders.
- A renewal uploaded before expiry → becomes current, the old one goes to history, and reminders
  restart from the new date.
- An upload with a date in the past (filling in history) → allowed with a warning. It never
  replaces a current document that is newer.
- An upload that never finishes (closed browser) → no `DOC#` is written. An S3 lifecycle rule
  deletes unconfirmed uploads under a `pending/` prefix after 1 day.
- Wrong file type or over 10 MB → refused by S3 (POST conditions) and again by the save check.
- Vehicle type changes from taxi to car → permit and fitness are hidden and their reminders stop.
  The data is kept.
- Vehicle deleted → documents and files kept for 90 days (`deletedAt`), then purged by a job.
  Reminders stop at once.
- Job runs twice or retries → `REMINDED#` conditional puts prevent duplicates.
- Organisation in another time zone → 9:00 is local time (organisation `timeZone`, default
  Asia/Kolkata).
- Document deleted by mistake → only admins can delete; it is a soft delete, kept in history and
  the audit log.

### Done when

A test document set to expire in 7 days produces exactly one in-app alert the next morning at
9:00. Uploading a renewal stops the reminders. An expired PUC shows "Not road-legal" on the map
and warns the driver at shift start.

---

## 8. Phase 3 — Cab pack: odometer

Module `odometer`. Boards F and G, plus the odometer parts of A.

### Settings

`odometerRequired` per vehicle type, on for `car` and `taxi` by default. It can be overridden per
vehicle. Vans, buses and trucks are off by default (open decision O3).

### The duty trip

For vehicles that need odometer entry, the **billing unit is the duty trip**: from the driver's
Start trip tap to their End trip tap. The automatic trips inside that window are listed in its
side panel.

- **Tracked km** = distance from accepted positions between the two taps, computed from the
  Positions table when the trip ends. This handles automatic trips that split at a long stop.
- **Odometer km** = end reading − start reading.

Stored in the Trips table in the vehicle's partition with `sk M#<startTime>#<clientId>`. That
sorts apart from automatic trips, so existing time-range queries are unaffected. It also carries
the Phase 1 `tenantMonth` attributes, so it shows in the fleet list.

### Driver app

1. `GET /phone/config` adds `odometerRequired`, `lastEndReadingKm` and `openDutyTrip`.
2. **Start trip:** number field (numeric keypad), camera-only photo using the existing
   `PhotoCapture`, then Start. Blocked if the reading is below `lastEndReadingKm`.
3. **End trip:** shows the start reading, live tracked km, the reading field and a photo. Blocked
   if below the start. Shows "13 km by odometer, tracked 12.4 km" before confirming.
4. **Offline first:** the reading, the time from the phone, its GPS position and a
   client-generated `clientId` are saved on the phone first. The photo is saved to app storage
   and queued, and it uploads through `POST /phone/photos` when there is network. The reading
   syncs separately from the photo, so a slow photo never holds up the trip.
5. `POST /phone/odometer { clientId, kind: 'start'|'end', readingKm, photoKey?, takenAt, lat, lng }`
   is idempotent by `clientId`. `photoKey` is optional at first and attached later with
   `PATCH /phone/odometer/{clientId}`.

### Server checks

- On end: `odometerKm`, `trackedKm`, `gapKm`, `gapPct`. Flag `kmMismatch` when the gap is
  **over 15% and over 2 km** (short trips with small GPS drift don't flag). This creates an
  in-app alert for the office.
- The vehicle's current odometer is updated from the latest end reading.
- `takenAt` from the phone is checked against the server receive time and GPS fix times. A phone
  clock more than 10 minutes off uses the server and GPS times instead, and the trip is marked
  `clockAdjusted`.

### Web

Trips page Tracked and Odometer columns. Side panel with both photos (signed GET links), the gap,
and **Bill tracked km / Bill odometer km** (admin; stored as `billedKmSource` with an audit
entry). The trip sheet prints the billed km.

### Edge cases

- Driver forgets End trip → a reminder in the driver app at shift end. After 12 hours, or at the
  next Start trip, the open trip is closed as `endMissing`, needs review, and its tracked km is
  still computed.
- Odometer replaced or rolled over → an admin "Reset odometer" action with a reason (audited)
  sets a new baseline, so a lower reading is allowed once.
- An obvious typo (extra digit) → the mismatch flag catches it. The admin can correct the reading
  with a reason; the original is kept in history.
- Photo never uploads (phone lost) → the reading counts, and the trip shows "Photo missing" and
  needs review.
- Start tapped twice, or a retry after a timeout → the same `clientId`, so the server keeps one.
- App killed by the phone's battery saver mid-trip → the open trip is in storage, and the app
  resumes it on reopen. The "Phone ready for tracking" check guides drivers to turn off battery
  saving.
- Vehicle switched to a type that doesn't need odometer during an open trip → the trip finishes
  normally; the next trips don't ask.

### Done when

A driver starts and ends a trip with readings and photos while offline for 10 minutes, and it
syncs. A deliberately wrong reading shows "Km don't match" on the Trips page, and choosing billed
km updates the trip sheet.

---

## 9. Phase 4 — College pack

Modules `collegeTransport` and `studentAccess`. Boards 1–8, with the changes in D6–D9.

### 9.1 Full flow

**0. Platform owner — once per college**

```
bootstrap-tenant --industries collegeTransport → first admin login (Cognito invite email)
```

**1. Transport office (admin web) — set up once**

```
College details: name, in-charge + phone, emergency contacts, campus gate pin (100 m zone),
working days, holidays, arrival time, dismissal batches
   ↓
Add buses: number, registration, seats, speed limit (default 40), owned/contracted,
default driver + attendant
   ↓  each bus gets: ① a setup code for its phone  ② its student QR poster
Routes and stops: click the map in stop order, time per stop, radius (default 100 m)
   → "Create evening run from morning" (stops reversed, times from dismissal)
   ↓
Import students (CSV): Name, USN, Phone, morning route + stop
   (optional: evening route + stop, batch, department, year, pass valid until)
   → unmatched routes/stops listed to fix
   ↓
Print QR posters → one inside each bus + notice board
Share the bus link once in class WhatsApp groups (the college does this; we send nothing)
   ↓
Go live → runs created every night for working days, skipping holidays
```

**2. Phone in the bus — once**

```
Download the APK by link → enter the bus setup code → phone tied to Bus 7
→ "Phone ready" check: location always on, battery saver off
```

**3. Every run (driver app)**

```
Open app → "Your run now: Route 7 · Morning · first stop 7:40" → Start run
   ↓
Stops marked arrived / left / skipped automatically
   ↓
Bus enters campus gate zone → run ends by itself (evening: after the last stop)
Always available: SOS · Call office · Report a problem · Share bus QR
```

**4. Student — first time**

```
Scan the QR (bus / notice board) or tap the link in the class group
   ↓
Page shows "ABC College · Bus 7" → enter USN + last 4 phone digits
   ↓
Privacy notice + consent (if not already recorded) → "Hi Ananya · your stop: Hongasandra"
   ↓
"Add to Home Screen" → Trackify icon on the phone
```

**5. Student — every day**

```
Tap the icon
 ├─ outside run times → "Next run: tomorrow 7:40 AM" (bus hidden)
 └─ during their run  → live bus · ETA to their stop · late notice · stop timeline
                        · Not coming today · Call transport office
                        · Notify me 5 min before (while open) · office notices / cancellation
```

**6. Transport office — during runs**

```
Today's runs → Live run
Alerts: not started · late · stop skipped · route deviation · overspeed · SOS · phone stopped
Actions: call driver · assign spare bus · post notice to students · cancel run · end run
```

**7. After the day**
Reports: runs completed vs scheduled · on-time arrival at campus · late and skipped stops · km per
bus.

### 9.2 Data (Core table)

Under `pk TENANT#<id>`:

| `sk`                                | Holds                                                                                                                                                                                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `COLLEGE`                           | name, in-charge, emergency contacts, `gate { lat, lng, radiusM }`, `workingDays`, `holidays[]`, `arrivalTime`, `dismissalBatches [{ batchId, time }]`, rules: speed limit 40, late after 5 min, arriving soon 5 min, not started after 10 min, deviation buffer 1 km           |
| `ROUTE#<routeId>`                   | name, `deviceId` (bus), `morning { stops[] }`, `evening { batchIds[], stops[] }`, `active`. Each stop: `stopId, name, lat, lng, radiusM, time`. Stops are embedded (one route item stays far below DynamoDB's 400 KB even at 60 stops), so a route saves atomically.           |
| `STUDENT#<studentId>`               | name, `usn`, `phone`, department, year, `passValidUntil`, `morning { routeId, stopId }`, `evening { routeId, stopId, batchId }` (defaults to morning reversed), `consentAt`, `consentVersion`, `firstOpenedAt`, `lastOpenedAt`, `accessPinHash` (for students without a phone) |
| `RUN#<localDate>#<shift>#<routeId>` | `runId`, `deviceId`, `driverId`, `status`, scheduled times, `startedAt`, `endedAt`, `endReason`, `stops [{ stopId, state, arrivedAt, leftAt, estimated }]`, `lateMin`, `absentStudentIds`, `notices[]`, `autoStarted`, `spareHistory[]`; `expiresAt` 2 years                   |

Top-level lookup items (the pattern share links already use):

| `pk`                                       | Holds                                                                                                       |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `USN#<tenantId>#<normalisedUsn>`           | `studentId`. Written with the student in one transaction under a condition, so a USN is unique per college. |
| `BUSQR#<sha256(token)>`                    | `tenantId`, `deviceId`, `version`                                                                           |
| `STOKEN#<sha256(token)>`                   | `tenantId`, `studentId`, `expiresAt` (sliding, see 9.7)                                                     |
| `TRY#USN#<tenantId>#<usn>` / `TRY#IP#<ip>` | Failed-attempt counters with a 15-minute TTL                                                                |

On the **DeviceState** item of a bus with a live run: `activeRun { runId, routeId, shift,
nextStopIndex, stops (compact) }`. The processor already reads this item for every position, so
stop detection adds **no extra reads**.

### 9.3 Runs

- **Creation:** `ensureRuns(tenant, localDate)` writes one run per active route per shift
  (morning + each dismissal batch) on working, non-holiday days. Run ids are deterministic and
  writes are conditional, so running it twice is harmless. It is called by a nightly job (just
  after midnight local time, through `byDueTime` like renewals) **and** lazily when Today's runs
  or the driver app asks. A failed nightly job never leaves a day without runs.
- **States:** `scheduled → live → completed | cancelled | missed`.
- **Start:** the driver taps Start run, which sets `activeRun` on the bus's DeviceState.
  **Forgotten tap:** if the bus leaves the first stop's zone within 30 minutes of its time, the
  run starts automatically (`autoStarted`) and the office is told.
- **End:** morning → the bus enters the campus gate zone; evening → it leaves the last stop's
  zone; or the driver taps End run; or it auto-closes 90 minutes after the scheduled end
  (`endReason: 'timeout'`).
- **Missed:** not started by the scheduled end → `missed`, with an office alert.

### 9.4 Stop detection (in `services/process`)

For each accepted position of a bus with `activeRun`:

1. **Inside a stop:** distance to the stop ≤ `radiusM + min(accuracyM, 50)`.
2. **Arrived:** first fix inside the next expected stop. **Left:** first fix outside after being
   inside. Dwell = left − arrived.
3. **Skipped:** the bus arrives at a later stop while earlier stops were never reached → those
   earlier stops are marked `skipped`, not only the one just before.
4. **GPS gap:** if two consecutive fixes are far apart, the line between them is checked against
   each stop in between. If it passes within the radius, the stop is marked `arrived` with
   `estimated: true` (times interpolated), not skipped.
5. **Route deviation:** more than the deviation buffer (default 1 km) from the line through the
   stops for over 2 minutes → alert once per run.
6. Updates the run item and `activeRun` together, and publishes the change to the office's live
   view through the existing realtime channel.

Stop detection never blocks normal position processing: if it fails, the position is still
stored and the failure is logged.

### 9.5 ETA

- `lateness` = actual time leaving the last stop − its scheduled time (0 before the first stop).
- ETA for each later stop = scheduled time + lateness, but never earlier than now + straight-line
  distance ÷ 25 km/h.
- "Running N min late" is shown when lateness ≥ 2 minutes.
- Learned ETAs from history come later (section 15).

### 9.6 Office alerts (in-app)

| Alert                  | When                                         | How often                |
| ---------------------- | -------------------------------------------- | ------------------------ |
| Not started            | 10 min after the first stop's time, no start | once per run             |
| Running late           | lateness > 5 min                             | once, again at > 15 min  |
| Stop skipped           | a stop marked skipped                        | per stop                 |
| Route deviation        | see 9.4                                      | once per run             |
| Overspeed              | above the bus's speed limit (default 40)     | existing overspeed rules |
| SOS                    | driver taps SOS                              | always, top priority     |
| Phone stopped tracking | no position for 3 min during a live run      | once, then "back online" |

### 9.7 Student access (`studentAccess`)

**Bus QR**

- The QR encodes `https://track.bgthub.com/b#<busToken>`. The token is in the `#` part, so it is
  never sent to servers or written to logs.
- `busToken = base64url(HMAC(secret, tenantId | deviceId | version))`, with the secret in SSM.
  The raw token can always be regenerated (posters, driver app) without being stored. Only
  `BUSQR#<hash>` is stored, for lookup.
- **Rotate:** an admin bumps `version` → new token, the old one stops working, and new posters
  are printed. Students already signed in are not affected.
- **Any bus QR of the college works.** After the USN check, the student always sees their own
  bus.
- The driver app gets the link from `GET /phone/config` and shows the QR with a **Share** button.

**Sign-in**

- `POST /p/bus/{busToken}/verify { usn, phoneLast4 }` → if the student exists in that college,
  the pass is valid, and the digits match the stored phone, it returns a **student token**:
  32 random bytes, only the hash stored, valid 180 days or until the pass ends, renewed on use.
- Students without a phone number: the office sets a 4-digit access PIN, used in place of the
  phone digits.
- Up to 3 active tokens per student (phone, laptop, new phone); a 4th revokes the oldest.

**Student page:** a static page in `apps/dashboard-web` at `/b`, a web app manifest and icons for
"Add to Home Screen" (works on Android and iPhone). It works on 3G and on low-end phones.

**Public endpoints** (separate Lambda `student-api`, see 12.2):

| Endpoint                                      | Purpose                                                                    | Cache                 |
| --------------------------------------------- | -------------------------------------------------------------------------- | --------------------- |
| `GET /p/bus/{busToken}`                       | College name and bus label for the sign-in screen                          | 5 min                 |
| `POST /p/bus/{busToken}/verify`               | USN + digits → student token                                               | none                  |
| `GET /p/me` (student token)                   | Name, stop, today's run windows, notices, and a `viewKey` for the live run | none                  |
| `GET /p/live/{viewKey}`                       | Bus position, stop states, ETAs for one live run                           | **5 s at CloudFront** |
| `POST /p/runs/{runId}/absent` (student token) | Not coming today                                                           | none                  |
| `POST /p/logout`                              | Revoke this token                                                          | none                  |

**`viewKey`** = `runId` + an HMAC tag that expires with the run. It is given only to students of
that run through `/p/me`. `/p/live` checks it without a database lookup and returns "run ended"
after the run. Because the key is in the path, every student on the same bus hits **the same
cached copy**.

**What a student can ever see:** their own name, their stop, their bus's position and stops
**only from 30 minutes before their first stop until 10 minutes after their run ends**, office
notices, and the driver's name and bus number. Never other students, never phone numbers.

**Notify me before my stop:** the page plays a sound and vibrates (vibration on Android only)
when the ETA reaches 5 minutes. It asks to keep the screen on (Screen Wake Lock) and says clearly
"Keep this page open".

### 9.8 Spare bus, notices, cancellation

- **Assign spare bus:** `POST /runs/{runId}/spare { deviceId }` (admin or dispatcher) moves
  `activeRun` from the broken bus to the spare. Stops already done keep their times. Students
  follow the run, not the bus, so their page switches automatically. Refused if the spare bus is
  on another live run at that time or its phone has not reported in 10 minutes (with an
  "assign anyway" override).
- **Notice to students:** `POST /runs/{runId}/notice { text }` (max 200 characters) shows as a
  banner on the page of every student on that run.
- **Cancel run:** the run becomes `cancelled`; students see "Today's morning run is cancelled"
  and the reason.

### 9.9 Admin endpoints

All behind `requireModule('collegeTransport')`. Admins change setup; dispatchers run the day;
viewers read.

| Endpoint                                                                                            | Role              |
| --------------------------------------------------------------------------------------------------- | ----------------- |
| `GET/PUT /college`                                                                                  | admin             |
| `GET/POST /routes`, `GET/PATCH/DELETE /routes/{id}`, `POST /routes/{id}/evening-from-morning`       | admin             |
| `GET/POST /students`, `PATCH/DELETE /students/{id}`                                                 | admin             |
| `POST /students/import?dryRun=true` (CSV, up to 3,000 rows) → errors per row; then without `dryRun` | admin             |
| `GET /students/export` (CSV with consent and "opened" status)                                       | admin             |
| `GET /runs?date&shift`, `GET /runs/{runId}`                                                         | all               |
| `POST /runs/{runId}/spare`, `/notice`, `/cancel`, `/end`                                            | admin, dispatcher |
| `GET /devices/{id}/bus-qr`, `POST /devices/{id}/bus-qr/rotate`                                      | admin             |
| Phone: `POST /phone/runs/{runId}/start`, `/end`                                                     | the bus phone     |

### 9.10 College reports

Runs completed vs scheduled, on-time arrival at campus, late and skipped stops per route, km per
bus (from daily totals). CSV export like the existing reports.

---

## 10. Notifications (in-app only)

- All alerts go through the existing alert path: an `ALERT#` item, the realtime fan-out to the
  dashboard, and the Alerts page with acknowledge.
- Driver messages use the existing driver-app messages.
- New alert types: `documentExpiring`, `documentExpired`, `serviceDue`, `kmMismatch`,
  `runNotStarted`, `runLate`, `stopSkipped`, `routeDeviation`, `runPhoneOffline`, `runMissed`.
- Every alert has a **dedupe key** (for example `runLate#<runId>#15`), written with a
  conditional put, so retries and repeated jobs never double-alert.
- Channels stay pluggable. WhatsApp, SMS, email or browser push can be added later without
  changing the features.

---

## 11. Security

### 11.1 Rules for every new endpoint

- Organisation comes from the login token (`membership.tenantId`), **never from the request**.
  Every key is tenant-prefixed.
- `requireModule` + role check (admin / dispatcher / viewer) on each route.
- Input validated with zod schemas in `packages/domain`. Unknown fields refused. Text lengths
  capped.
- Audit entries for: module changes, document delete, odometer correction and reset, billed-km
  choice, spare bus, run cancel and end, student import and delete, QR rotate.

### 11.2 Student page

| Threat                                    | Protection                                                                                                                                                                                    |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guessing USN + phone digits               | 5 wrong tries per USN → locked 15 min. 20 wrong tries per IP per 15 min → blocked. Same error for "no such USN" and "wrong digits", so nobody can find out which USNs exist. Failures logged. |
| Shared or leaked bus QR                   | Useless without a valid USN + digits. The admin can rotate it.                                                                                                                                |
| Seeing another college or another student | Bus QR, token and view key are all tied to one organisation and one student or run. Isolation tests on every endpoint (Phase 5).                                                              |
| Stolen student token                      | 32 random bytes, only the hash stored, HTTPS only, revocable, deleted when the student leaves.                                                                                                |
| Watching a bus outside run times          | Enforced by the server: `/p/live` refuses outside the student's window and after the run ends.                                                                                                |
| "Not coming today" abuse                  | Once per student per run; the office sees who pressed it.                                                                                                                                     |
| Flood or DDoS                             | Section 12.2.                                                                                                                                                                                 |

### 11.3 Files

Private bucket, presigned POST with size and type conditions, a server-side HEAD check, signed
GET links valid 5 minutes, keys always under the tenant's own prefix and checked on save.

### 11.4 Privacy (India DPDP Act)

- The college's written agreement before go-live. Each student's consent recorded with time and
  notice version. No access without consent.
- A short privacy notice on the student page.
- A student who leaves the route: their record, tokens and USN lookup are deleted, and they are
  removed from future runs. Past runs keep counts only.
- Positions are kept 90 days as today; runs 2 years.

---

## 12. Scalability and load

### 12.1 The core

Lambda, API Gateway, SQS FIFO and on-demand DynamoDB scale with requests, and the plan's targets
(designed for 100,000 vehicles) are unchanged. New data is tenant-prefixed, and the large lists
(trips, runs) are read by month or by date, never scanned. Jobs read only what is due through the
sharded `byDueTime` index.

### 12.2 The public student page

1. **Separate Lambda** `student-api` with **reserved concurrency 20**, and its own CloudFront
   distribution in front. A flood only slows the student page; tracking, the driver app and the
   dashboard keep their capacity.
2. **CloudFront caches `/p/live/{viewKey}` for 5 seconds.** All students on one bus share one
   copy, so the backend sees about **one request per live bus every 5 seconds**, whatever the
   number of students.
3. **Pages poll every 10 seconds** instead of keeping a live connection; the realtime service
   charges per connected minute.
4. **API throttle for the public routes:** 50 requests/s, burst 100, separate from the existing
   1,000/s for everything else.
5. **AWS WAF on that CloudFront in prod:** a rate limit per IP and AWS managed bad-bot rules.
   About $7/month. Shield Standard (free) is already on.

### 12.3 Numbers

| Scenario                                                     | Without the plan                              | With the plan                                                                           |
| ------------------------------------------------------------ | --------------------------------------------- | --------------------------------------------------------------------------------------- |
| 10 colleges × 300 students, morning rush, polling every 10 s | ~300 requests/s on the shared API             | ~12 requests/s to `student-api` (60 buses ÷ 5 s)                                        |
| 60 bus phones reporting every 15 s                           | 4 positions/s                                 | same (normal ingest)                                                                    |
| Flood of 10,000 requests/s on the student page               | would use up the shared API and stop tracking | WAF and throttle refuse most; the rest hit a 20-concurrency Lambda; tracking unaffected |

### 12.4 Prerequisite: Lambda concurrency

Reserved concurrency only works if the account's limit leaves at least 100 unreserved. New AWS
accounts can start at 10. Check (read-only):

```
aws service-quotas get-service-quota --service-code lambda --quota-code L-B99A9384 --profile bgt --region ap-south-1 --no-cli-pager --query "Quota.Value"
```

Below 1,000 → request 1,000 in Service Quotas (free) **before** Phase 4 is deployed.

### 12.5 Cost

DynamoDB, Lambda and S3 are pay-per-use: cents at pilot scale. CloudFront is within the free tier
at pilot scale. WAF is about $7/month in prod only. No always-on servers are added.

---

## 13. Edge cases

Phase-specific cases are listed in each phase. These are the college ones, which have the most.

### 13.1 Setup

| Case                                            | Handling                                                                                                  |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Two students with the same USN in the import    | The import refuses the row and lists both. USN is unique per college.                                     |
| Siblings sharing one phone number               | Allowed; each signs in with their own USN.                                                                |
| Student without a phone number                  | The office sets an access PIN instead (9.7).                                                              |
| Stop name in CSV matches no stop                | The row is listed as unmatched; the student is created with "No stop yet" and cannot sign in until fixed. |
| Different morning and evening route or stop     | Separate `morning` and `evening` assignments on the student.                                              |
| Several dismissal batches                       | Each student has an evening batch (default batch 1); runs are created per batch.                          |
| Route with no bus                               | Runs are not created for it; Routes page shows "No bus assigned".                                         |
| Route edited while a run is live                | The live run keeps its own copy of stops. The edit applies from the next run.                             |
| Holiday added for today after runs were created | Today's scheduled runs become `cancelled` with reason "Holiday", and students see it.                     |
| Stops very close together (radii overlap)       | The setup screen warns. Detection takes the expected next stop first, so the order stays right.           |
| Campus gate also a stop                         | Allowed; the gate zone ends the morning run.                                                              |

### 13.2 During runs

| Case                                                  | Handling                                                                                                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Driver forgets Start run                              | Auto-start when the bus leaves the first stop zone within 30 min of schedule; office told (9.3).                                                                               |
| Driver forgets End run                                | Gate zone or last stop ends it; otherwise timeout 90 min after schedule.                                                                                                       |
| Phone dies or loses network mid-run                   | "Phone stopped tracking" alert after 3 min. Students see "Last seen 4 min ago at Kudlu Gate". When positions arrive late (queued on the phone), stops are filled in from them. |
| GPS jump or gap over a stop                           | Line check marks it `arrived (estimated)`, not skipped (9.4).                                                                                                                  |
| Bus takes a different road                            | Deviation alert after 2 min beyond 1 km. Stops still detected by zone.                                                                                                         |
| Bus passes a stop without stopping                    | Counted as arrived and left (dwell 0); shown as "passed".                                                                                                                      |
| Breakdown                                             | Office assigns a spare bus (9.8).                                                                                                                                              |
| Spare bus has no phone set up                         | Assign is refused, unless the office chooses "assign anyway" to track manually.                                                                                                |
| Two runs for the same bus overlap (batches too close) | Setup warns when creating batches. At runtime the second run starts when the first ends.                                                                                       |
| Run cancelled mid-way                                 | Live tracking stops; students see the cancellation banner.                                                                                                                     |
| Bus never starts and the run window passes            | `missed`, with an office alert and a line in reports.                                                                                                                          |

### 13.3 Students

| Case                               | Handling                                                                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Wrong digits 5 times               | Locked 15 min; the page says "Try again in 15 minutes or contact the transport office".                                        |
| Student scans another college's QR | Their USN doesn't exist there → "This QR is for ABC College". Same error text as other failures.                               |
| Pass expired                       | Sign-in and the page say "Your transport pass has ended"; tokens stop working.                                                 |
| Student changes route or stop      | Takes effect at the next run; the page follows automatically.                                                                  |
| Student leaves                     | Record, tokens and lookup deleted (11.4).                                                                                      |
| New phone or cleared browser       | Scan any bus QR and sign in again. The oldest token is revoked if over 3.                                                      |
| Page opened outside run times      | "No run right now · Next: tomorrow 7:40 AM". No bus position is sent.                                                          |
| Page left open in the background   | The browser may slow timers; the page refreshes immediately when shown again. The banner says keep it open for the stop alert. |
| Very slow network                  | The page loads under 150 KB, shows the last update time, and retries with back-off.                                            |

---

## 14. Phase 5 — Hardening, testing and pilot

### Tests

1. **Unit tests** (vitest) in each package: modules, ETA, stop detection (stops, skips, gaps,
   deviation), reminders, odometer checks.
2. **Infrastructure tests** for the new resources: bucket blocks public access, `student-api`
   reserved concurrency, throttles, WAF in prod.
3. **Bus route simulation:** extend `tools/device-simulator` to drive a bus along a route's stops
   with configurable speed, gaps and jumps. Assert arrived/left/skipped and ETAs end to end on
   staging.
4. **Isolation tests:** organisation A's admin token, driver credential, student token, bus QR
   and view key try every endpoint of organisation B. Everything must refuse.
5. **Brute-force test:** confirm the USN and IP locks stop guessing.
6. **Flood test:** hammer `/p/*` while 50 simulated vehicles report every 15 s. Tracking delay
   must stay under 5 s (p95) and the dashboard must stay responsive.
7. **Load test:** 50 vehicles every 15 s for one hour plus 3,000 simulated student pages polling
   every 10 s.
8. **OWASP-style review** of new endpoints: validation, upload types and sizes, signed-link
   expiry, error messages that leak nothing.
9. **Real phones:** the pilot drivers' own phones (Xiaomi, Vivo, Oppo, Realme), a full working
   day each, battery saver checks.
10. **Force every alert once:** late run, skipped stop, expired document, wrong odometer reading,
    SOS, phone offline.

### Pilot checklist

- [ ] Lambda concurrency limit 1,000 (12.4)
- [ ] Prod environment created for the college pilot (student personal data); WAF on
- [ ] College's written agreement; student consent through the page
- [ ] Students imported; every student has a stop
- [ ] Routes, stops and times confirmed with the transport office
- [ ] Bus phones set up (APK by link, setup code, battery saver off, location always on)
- [ ] QR posters printed and fixed inside each bus and on the notice board
- [ ] Bus links shared once in class groups by the college
- [ ] Launch-day support owner named, with a phone number for drivers
- [ ] DynamoDB point-in-time recovery confirmed on prod tables

---

## 15. Open decisions and later work

### Open decisions

| #   | Question                                             | Default until decided     |
| --- | ---------------------------------------------------- | ------------------------- |
| O1  | Can organisation admins change their own industries? | No, platform owner only   |
| O2  | Block a shift when the vehicle is not road-legal?    | Warn only                 |
| O3  | Odometer for vans, buses, trucks?                    | Off                       |
| O4  | When to create the prod environment?                 | Before the college pilot  |
| O5  | Route deviation buffer                               | 1 km, tunable per college |
| O6  | How long to keep runs                                | 2 years                   |

### Later (not in this plan)

- **Owner console:** create organisations, set industries and modules, plans, disable an
  organisation. Replaces the tools.
- **Driver ↔ bus switching:** drivers scan the bus QR daily (needs drivers separated from
  vehicles in the core).
- **Browser push** for "bus 5 min away" when the page is closed.
- **WhatsApp, SMS, email** channels (Meta templates, DLT registration).
- **Play Store** release (closed test, background location declaration and video).
- **One login in several organisations.**
- **Learned ETAs** after about 3 months of runs.
- Analytics: utilisation, on-time runs, driver scorecards.
- AI reading of uploaded documents to fill in dates.
- More industries: school (parents instead of students), logistics, last-mile delivery, cold
  chain, rental, machinery (engine hours), field teams, employee transport.
- iPhone driver app.
- Plan limits and billing.
