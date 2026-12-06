# Platform owner console — plan

Status: **#4 (owner identity) built on `feat/owner-console-owner-identity`, not deployed**
(6 December 2026). This document is the design for the owner console epic (#13). Keep it up to
date as each task lands.

The owner console is one place where the Trackify team manages every customer organisation and
controls what each one may use. Today this is done with terminal tools (`tools/bootstrap-tenant`,
`tools/org-modules`). After this epic it is done from a secure web console, and every limit is
enforced by the server.

## Contents

1. [Decisions](#1-decisions)
2. [Tasks](#2-tasks)
3. [Owner identity (#4)](#3-owner-identity-4)
4. [Data keys](#4-data-keys)
5. [Creating the first owner](#5-creating-the-first-owner)
6. [Deploying and testing #4](#6-deploying-and-testing-4)

## 1. Decisions

Confirmed for the epic.

| Topic          | Decision                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where it lives | A **separate web app** (`apps/owner-console`) on its own address (e.g. `owner.track.bgthub.com`). Not inside the customer dashboard.              |
| Owner login    | A **separate Cognito user pool** with **MFA required**. Customer logins can never become owners.                                                  |
| Plans          | Start with **Basic / Standard / Premium** (below). Plans are **data**, edited in the console, not hard-coded. Per-organisation overrides allowed. |
| Trial end      | The organisation becomes **read-only** (can view, cannot add or change; existing vehicles keep tracking) until a plan is set.                     |
| Downgrades     | **Never stop tracking.** Over the limit = cannot add more until under it.                                                                         |
| Boundaries     | Usage limits (plan quotas) in this epic; a **geographic service area** is a separate, optional issue (#12).                                       |
| Payments       | Not in scope. The console only records plan, price and notes.                                                                                     |

### Starting plan values

Editable in the console (#8); stored as `PLAN#<id>` items (section 4).

| Setting                | Basic     | Standard            | Premium   |
| ---------------------- | --------- | ------------------- | --------- |
| Max vehicles           | 10        | 50                  | 500       |
| Max dashboard users    | 3         | 10                  | unlimited |
| Fastest sync interval  | 30 s      | 15 s                | 5 s       |
| GPS history kept       | 30 days   | 90 days             | 365 days  |
| Modules allowed        | documents | documents, odometer | all       |
| Max geofences          | 5         | 50                  | unlimited |
| Max students (college) | 0         | 500                 | 5,000     |
| Document storage       | 1 GB      | 10 GB               | 50 GB     |
| Scheduled reports      | no        | yes                 | yes       |

## 2. Tasks

| #   | Task                                                                   | Status          |
| --- | ---------------------------------------------------------------------- | --------------- |
| 4   | Owner identity: separate Cognito pool, MFA, owner API and roles        | built (this PR) |
| 5   | Owner console app shell and hosting                                    | —               |
| 6   | Organisations: list, detail, create organisation with first admin      | —               |
| 7   | Suspend and re-enable organisations                                    | —               |
| 8   | Plans and entitlements engine + plans editor                           | —               |
| 9   | Enforce plan limits everywhere + usage in the organisation's Settings  | —               |
| 10  | Usage metering and 80% warnings                                        | —               |
| 11  | Owner admins, roles, read-only "view as organisation", owner audit log | —               |
| 12  | (Optional) Geographic service area per organisation                    | —               |

## 3. Owner identity (#4)

Owners never share a user pool, a token or an API route with customers.

```
Owner console (browser) ──SRP + TOTP──▶ OwnerUsers pool ──ID/access token──┐
                                                                           ▼
                                OwnerApi (HTTP API) ── JWT authorizer (OwnerUsers + console client only)
                                                                           │
                                                                           ▼
                                   OwnerApiHandler ── reads PLATFORM / OWNER#<sub> on every call
```

Code: `infra/lib/stacks/owner-stack.ts` (stack `Trackify-<env>-Owner`),
`services/owner-api`, `packages/domain/src/owner.ts`, `packages/data/src/owner-store.ts`,
`tools/owner-admin`.

### 3.1 User pool `OwnerUsers`

| Setting         | Value                                                                                   | Why                                                                   |
| --------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Sign-up         | Off: admin-created users only                                                           | Owners are created by the tool (section 5) or a super owner (#11).    |
| Sign-in         | Email, case-insensitive                                                                 | One person, one owner.                                                |
| MFA             | **Required in every environment, dev included.** Authenticator app (TOTP) only; SMS off | A leaked password alone must never be enough. SMS can be SIM-swapped. |
| Password policy | 12+ characters, digits, lower and upper case (same as the customer pool)                |                                                                       |
| Recovery        | Email only                                                                              |                                                                       |
| Removal         | Retained in prod, deleted with the stack in dev                                         |                                                                       |
| Groups          | `owner-super`, `owner-sales`, `owner-support`                                           | Mirror the role for the console; the API trusts the owner record.     |

App client `OwnerConsoleClient`: no secret (browser app), SRP only (the password never leaves the
browser), user-existence errors hidden, **access and ID tokens 1 hour, refresh 12 hours** (the
customer dashboard's refresh is 30 days).

An owner without MFA set up cannot finish signing in: Cognito answers with the `MFA_SETUP`
challenge, which the console handles (#5).

### 3.2 `OwnerApi`

- Its own HTTP API. **No owner route is ever added to the customer `FleetApi`.**
- One `HttpJwtAuthorizer`, bound to the `OwnerUsers` issuer and the `OwnerConsoleClient` audience.
  A customer token (different issuer) gets **401** from API Gateway; so does a missing token.
  **Every route uses it**; none is public.
- CORS: only the owner console's origin (`-c ownerConsoleUrl=https://…`), plus
  `http://localhost:5174` in dev. In prod with no `ownerConsoleUrl` (before #5 is hosted) no browser
  origin is allowed.
- Throttle: 20 requests/s, burst 40 on every route. A handful of people use it.
- Lambda `OwnerApiHandler`: Node 24, ARM, 256 MB, 15 s, one-month log retention.
- Permissions, and nothing else: read/write on the Core table; `AdminCreateUser`,
  `AdminDisableUser` and `AdminEnableUser` on the **customer** pool (for #6 and #7). Nothing on the
  owner pool: owners are managed by the tool until #11.
- Outputs: `OwnerUserPoolId`, `OwnerUserPoolClientId`, `OwnerApiUrl`.

### 3.3 Every request

1. API Gateway checks the token (owner pool, console client, not expired). Fail → 401.
2. No `sub` claim → 401.
3. The owner record `PLATFORM / OWNER#<sub>` is read **fresh, with a consistent read, never
   cached**. Missing, malformed or `status` not `active` → 403 (the same answer for each, so the
   API does not reveal which).
4. Unknown route → 404.
5. The route's action is checked against the role **from the record**, not the token's groups →
   403 when not allowed.
6. The route runs. Bad input → 400.
7. For non-GET routes that succeed: `TODO(#11)` writes an owner audit entry.

So disabling an owner or changing their role applies on their **very next request**, not when
their token expires. Their tokens themselves stop working within an hour.

Routes today: `GET /owner/me` → `200 { email, role }`, used by the console to show the right
buttons. A new route is added in two places: `ownerRoutes` in `services/owner-api/src/handler.ts`
(with the action it needs) and `addRoutes` in `owner-stack.ts` (with the authorizer).

### 3.4 Roles

Enforced in the owner API (`services/owner-api/src/roles.ts`, rules in
`packages/domain/src/owner.ts`), not only hidden in the console.

| Action                | Meaning                                                   | `owner-super` | `owner-sales` | `owner-support` |
| --------------------- | --------------------------------------------------------- | :-----------: | :-----------: | :-------------: |
| `read`                | View organisations, plans, usage; "view as organisation"  |      yes      |      yes      |       yes       |
| `write-organisations` | Create, suspend and re-enable organisations; change plans |      yes      |      yes      |       no        |
| `manage-owners`       | Add, change and disable owners                            |      yes      |      no       |       no        |

Unknown roles are refused everything.

## 4. Data keys

Owner data that belongs to no organisation lives in the **Core table** under one partition,
`pk PLATFORM`. It is small (a handful of owners and plans), so one partition is enough. Key helpers
are in `packages/data/src/keys.ts`. Organisation data stays where it is (`pk TENANT#<id>`) and is
read and written through the existing stores.

| `sk`                | Item             | Attributes                                                                                         | Task |
| ------------------- | ---------------- | -------------------------------------------------------------------------------------------------- | ---- |
| `OWNER#<sub>`       | One owner        | `subject`, `email`, `role`, `status` (`active`/`disabled`), `createdAt`, `updatedAt`, `createdBy?` | #4   |
| `PLAN#<id>`         | One plan         | Limits from section 1 (designed in #8)                                                             | #8   |
| `OWNERAUDIT#<ulid>` | One owner action | Who, what, which organisation, when (designed in #11). ULIDs sort by time.                         | #11  |

`<sub>` is the owner's `sub` in the owner pool. Times are epoch milliseconds. Records with a
misspelt role or status are ignored on read, so a hand edit can never let someone in.

## 5. Creating the first owner

`tools/owner-admin` creates owners until the console can (#11). It is a dry run unless `--apply`
is given, and needs an explicit profile and region.

```
npm start -w @trackify/owner-admin -- create --email you@example.com --role owner-super \
  --user-pool-id <OwnerUserPoolId> --core-table <Core table name> \
  --profile bgt --region ap-south-1            # shows the steps; nothing changes

npm start -w @trackify/owner-admin -- create ... --apply
```

With `--apply` it:

1. creates the Cognito user in the owner pool (`AdminCreateUser`) and emails an invite with a
   temporary password;
2. adds the user to the role's group (`AdminAddUserToGroup`);
3. writes `PLATFORM / OWNER#<sub>` (only if new; an existing owner is never overwritten).

If step 2 or 3 fails, the new Cognito user is deleted again so nothing is left half-created; if
that also fails, the tool prints the exact `aws cognito-idp admin-delete-user` command to run.
The operator's profile needs `AdminCreateUser`, `AdminAddUserToGroup` and `AdminDeleteUser` on the
owner pool and `PutItem` on the Core table.

`--user-pool-id` is the `OwnerUserPoolId` output of `Trackify-<env>-Owner`; `--core-table` is the
Core table's name from `Trackify-<env>-Data`.

## 6. Deploying and testing #4

```
cd platform/infra
npx cdk diff Trackify-dev-Owner -c env=dev -c account=<id> -c alertEmail=<email> --profile bgt --region ap-south-1
npx cdk deploy Trackify-dev-Owner -c env=dev -c account=<id> -c alertEmail=<email> --profile bgt --region ap-south-1
```

Add `-c ownerConsoleUrl=https://owner.example.com` once the console has an address (required to use
https in prod).

Then on dev:

1. Create yourself with `tools/owner-admin … --apply`; check the invite email arrives.
2. Sign in (the console from #5, or the Cognito CLI with SRP), set a password and an authenticator
   app.
3. `curl -H "Authorization: Bearer <id or access token>" <OwnerApiUrl>/owner/me` →
   `{ "email": "…", "role": "owner-super" }`.
4. The same call with a customer dashboard token → 401; with no token → 401.
5. Set your record's `status` to `disabled` in the Core table → the next call is 403.
