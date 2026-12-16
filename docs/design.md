# Instructor — System Design, DFD & Schema v1

Oct 21, 2026 · @Instructor

This document is the technical design for the [Feature Specification v1](https://claude.ai/code/artifact/6ac6c80a-7758-4c4c-81e6-aff49c4715af): a modular NestJS monolith plus a background worker, on PostgreSQL, MongoDB and Redis in AWS Singapore. It is for developers. Story IDs (ATT-03, SYL-01, …) refer to the spec.

## 1. Key decisions and tech stack

| Area | Decision | Why |
| --- | --- | --- |
| Architecture | **Modular monolith** (one NestJS API) + **one worker process** + **ZKTeco sync agent** | Small team; module boundaries give the option to split later without the cost of microservices now |
| Web | Next.js (existing), App Router | Already built |
| Mobile | **Flutter** app on the same REST API, token login | Team decision. Device-only features: GPS check-in and push. *(Superseded 5 Nov / 17 Nov 2026: check-in is the same class-based endpoint on web and app, with no selfie; no offline attendance; see `docs/mobile/api.md`.)* |
| API | NestJS 11, REST `/api/v1`, Socket.IO for real-time | Existing |
| Background jobs | **BullMQ** queues on Redis, run by a separate worker process (same codebase, different entry point) | Scheduled jobs (11:59 PM absence, reminders) and heavy jobs (AI, PDFs, video) must not block the API |
| Main database | **PostgreSQL** (RDS) | Source of truth for everything except chat |
| Chat | **MongoDB** (existing, kept) | Keeps high-volume chat traffic off PostgreSQL as usage grows |
| Cache, queues, live state | **Redis** (ElastiCache) | OTPs, exam paper cache, BullMQ, Socket.IO adapter, live proctoring state, rate limits |
| Files | **S3 + CloudFront**, signed URLs; video via **AWS MediaConvert** → HLS 720p | Replaces local disk; works with several API instances |
| AI | **Gemini 3.5 Flash-Lite** (paid tier) behind an `AiProvider` interface; Groq for text-only fallback | \~3–6 US cents per syllabus import (tested on a Class 6 booklet) |
| Speech-to-text | On-device: browser Web Speech API (`bn-BD`, `en-US`) and Flutter `speech_to_text` | Free |
| Push | Firebase Cloud Messaging (FCM) | Flutter + web push |
| SMS / email | BulkSMS BD / Brevo (existing) | Already integrated |
| Payments | SSLCommerz (existing), fixed per the codebase review | Already integrated |
| Hosting | AWS `ap-southeast-1` (Singapore) | Lowest latency from Bangladesh |
| Time | Store `timestamptz` in UTC. `organizations.timezone` defaults to `Asia/Dhaka`, and all schedules use it | Only Bangladesh for now, but ready for more |
| Tenancy | Shared database, `organization_id` on every tenant table, enforced in a request-scoped guard; PostgreSQL row-level security in phase 2 | Simple, fits 100 orgs |
| Scale target (12 months) | 100 organisations, up to 200,000 students, 2,000–3,000 concurrent exam takers | From the owner; exam figure from the AWS doc |
| Retention | Check-in selfies and proctoring snapshots: 90 days; everything else is kept. Organisations are deactivated on request, never deleted (owner decision, 30 Oct) | From the owner |

## 2. DFD Level 0 — context

&#91;embedded content: DFD level 0 · context\]

Guardians never call the platform. They only receive SMS and signed report links. ZKTeco devices reach the platform through the sync agent at the institution, never directly.

## 3. System architecture

&#91;embedded content: System architecture · containers\]

The API and the worker are the same NestJS codebase with two entry points: `main.ts` (HTTP + Socket.IO) and `worker.ts` (BullMQ processors + schedulers). Both use PostgreSQL, MongoDB, Redis and S3. The API answers requests in under 300 ms and puts anything slower or scheduled on a queue.

**Rules for every request:**

- **API instances are stateless.** Sessions use JWTs, live state is in Redis, and files are in S3. Running 2 or more instances behind the load balancer is safe.
- **Files never pass through the API.** Clients upload straight to S3 with presigned URLs (section 8.5).
- **Socket.IO uses the Redis adapter.** That lets the live monitor and chat work across instances; the load balancer needs sticky sessions for the WebSocket upgrade.
- **External services are called with timeouts and retries.** The API calls SSLCommerz, and BulkSMS BD only for login OTPs. Everything else (SMS, email, push, AI, MediaConvert) goes through the worker.

## 4. Backend modules

One NestJS module per domain.

**Rule:** a module writes only to its own tables. To change another module's data it calls that module's service, or, for side effects, emits a domain event (in-process `EventEmitter2`, and a BullMQ job when the work is slow).

This keeps every table with one owner, so a module can later become a separate service.

| Module | Owns (tables / collections) | Calls | Epics |
| --- | --- | --- | --- |
| `tenancy` | organizations, branches, org\_settings, account\_subscriptions, feature\_overrides | billing | FND-07, FND-08 |
| `auth` | users, user\_devices, refresh\_tokens, otp (Redis) | tenancy, notifications | existing + mobile login |
| `academic` | academic\_sessions, classes, sections, subjects, class\_subjects, course\_offerings, offering\_teachers, offering\_enrolments, enrolments, terms, guardians | tenancy | FND-01–06, FND-09, PRF-02 |
| `attendance` | attendance\_devices, device\_user\_maps, attendance\_punches, daily\_attendance, class\_attendance, class\_attendance\_records, leave\_requests, attendance\_corrections | academic, calendar, notifications, files | Epic 1 |
| `homework` | homework, homework\_targets, homework\_submissions, submission\_files, homework\_scores | academic, question-bank, files, integrity, notifications | Epic 2 |
| `exams` | exams, exam\_question\_sections, exam\_questions, student\_exam\_submissions, student\_exam\_answers, offline\_exams, offline\_exam\_marks | academic, question-bank, proctoring | Epics 3, 5 |
| `question-bank` | question\_bank\_items, question\_tags, exam\_blueprints | syllabus | QA-01, QA-05 |
| `proctoring` | proctoring\_settings, proctoring\_events, proctoring\_snapshots, proctoring\_reviews; live state in Redis | exams, files, notifications | Epic 5 |
| `performance` | grading\_scales, grading\_bands, score\_weights, behaviour\_criteria, behaviour\_ratings, student\_term\_scores, report\_cards | academic, attendance, homework, exams | Epic 3 |
| `syllabus` | syllabi, syllabus\_units, syllabus\_topics, syllabus\_imports, lesson\_logs, lesson\_log\_topics, textbook\_chapters | academic, ai, files, calendar | Epic 6 |
| `chat` | MongoDB: group chats, messages, private conversations, private messages, discussion posts and comments; PostgreSQL: chat\_access\_logs, message\_reports | academic, notifications, files | Epic 7 |
| `resources` | resource\_folders, resources, resource\_shares, resource\_views | academic, files, syllabus | Epic 8 |
| `calendar` | routine\_slots, routine\_exceptions, events, event\_attendees, holidays, reminder\_rules | academic, notifications | Epic 9 |
| `integrity` | similarity\_checks, similarity\_matches, ai\_writing\_scores | homework, exams, ai | Epic 10 |
| `ielts` | ielts\_profiles, ielts\_band\_tables, ielts\_tests, ielts\_test\_parts, ielts\_question\_groups, ielts\_questions, ielts\_assignments, ielts\_attempts, ielts\_answers, ielts\_courses | academics, calendar, files, notifications | Epic 11 (re-designed 15 Nov 2026; courses 16 Nov 2026) |
| `live` | live\_classes, live\_participants, live\_recordings, recording\_views | academics, attendance, calendar, files, billing (usage) | IEL-14, IEL-15 (16 Nov 2026) |
| `notifications` | notifications (inbox), notification\_outbox, sms\_credit\_ledger, push tokens (in user\_devices), message templates | external SMS, email, FCM | FND-12–14 |
| `files` | file\_objects | S3, MediaConvert | FND-15, FND-16 |
| `billing` | subscription\_plans, payments, payment\_history, usage\_counters, usage\_cost\_rates | SSLCommerz | existing, fixed; usage metering IEL-16 |
| `ai` | ai\_requests (usage and cost log) | Gemini, Groq | SYL-01, QA-04, PLG-04 |
| `audit` | audit\_logs | — | ATT-12, COM-04, all admin actions |

**Deliberately left out:**

- A `fees` module (future epic).
- A guardian login module: guardians are rows in `guardians` that receive messages only.

## 5. DFD Level 1 — main processes

&#91;embedded content: DFD level 1 · 8 processes, 8 stores\]

Each process matches one or more modules from section 4, and only that process writes to its store. Files (S3, store D9) are shared by 3.0, 4.0, 6.0 and 8.0 through the `files` module.

The main flows between processes:

| # | From → To | Data | How |
| --- | --- | --- | --- |
| F1 | 1.0 → all | Identity, org context, enabled features | Request guard (section 8.2, 8.3) |
| F2 | 2.0 → 3.0, 4.0, 5.0, 6.0, 7.0 | Rosters, teaching assignments, guardians | Service call, cached per request |
| F3 | 3.0 → 5.0 | Attendance % per student per term | Read model, recalculated nightly and on correction |
| F4 | 4.0 → 5.0 | Exam and homework scores | `score.published` event |
| F5 | 6.0 → 4.0 | Topics, question bank items, exam blueprints | Service call |
| F6 | 7.0 → 3.0 | Holidays, routine slots (to know expected classes) | Service call |
| F7 | 7.0 → 6.0 | "Class ended" trigger for the lesson log prompt | `class.ended` job |
| F8 | 3.0 → 8.0 | Late, absent and leave alerts for guardians | `attendance.alert` event → outbox |
| F9 | 7.0 → 8.0 | Reminders and change notices | Scheduled reminder jobs → outbox |
| F10 | 4.0, 2.0 → 8.0 | Homework assigned or due, exam published, group chat membership | Events → outbox |
| F11 | 5.0 → 8.0 | Report card ready (signed link) | `report.ready` event → outbox |
| F12 | 8.0 → Guardian | SMS | Worker → BulkSMS BD |
| F13 | 6.0 ↔ Gemini | Page images out, syllabus JSON in | Worker job (6.3) |
| F14 | ZKTeco agent → 3.0 | Punches | Agent API (5.1) |
| F15 | 1.0 ↔ SSLCommerz | Payment session, validation, IPN | API (fixed flow, 8.8) |

## 6. DFD Level 2 — the three hardest flows

### 6.1 Attendance

&#91;embedded content: DFD level 2 · attendance\]

**ZKTeco agent:**

- Runs on a PC at the institution and authenticates with a per-device API key (`attendance_devices.api_key_hash`).
- Every hour it sends `POST /api/v1/attendance/agent/punches` with a batch of up to 5,000 punches (`device_user_id`, `punched_at`, `serial_no`). Batches are idempotent: there is a unique index on `(device_id, device_user_id, punched_at)`.
- `GET /agent/users` returns the user mapping so the agent can report unmapped device users.
- Two missed hourly heartbeats raise the device-offline alert (ATT-03).

**Status resolver (3.3):**

- Runs on every new punch (to mark Late at once, ATT-06) and as the 11:59 PM job per organisation, in the org's time zone (ATT-10).
- It writes exactly one `daily_attendance` row per student or teacher per working day. This uses an upsert on `(organization_id, person_id, date)`, so re-running it is safe.
- Statuses: Present, Late, Absent, Leave, Holiday.
- **Precedence:** approved leave beats absence. When daily presence is Off, class attendance decides presence.

**Alerts:**

- Late, absent and leave events go to the outbox once per student per day per type. This is enforced by a unique key on `notification_outbox.dedupe_key`.
- A correction (ATT-12) can queue a correction SMS.

### 6.2 Exam taking and proctoring

&#91;embedded content: DFD level 2 · exam and proctoring\]

**Changes from today's code:**

- **Deadline.** `effective_deadline` is stored on the submission at start. Every write (`save-answer`, `answersheet`, `submit`) checks `status = IN_PROGRESS AND now() <= effective_deadline + 60 s`. The current code skips this on final submit.
- **Shuffle.** Option order, and the right-hand column of matching questions, are shuffled per student with a seeded random function (seed = submission id), so a reload shows the same order. The answer key is never sent to the browser.
- **Auto-submit job.** It runs every minute and finalises attempts past their deadline. Abandoned attempts no longer stay IN\_PROGRESS forever.
- **Live state.** Proctoring live state moves from process memory to Redis hashes, `proc:{examId}:{studentId}` = status, flag counts, `last_seen`, with a 6 h TTL. Socket.IO runs with the Redis adapter, so the live monitor works across API instances. Flags are also written to `proctoring_events`, batched every 5 seconds, which survive restarts.
- **Monitoring lost.** No heartbeat for 60 s marks the student "Monitoring lost" (PRO-07). This is a Redis keyspace expiry plus a sweeper job.
- **Plan settings.** Proctoring settings come from the exam (`proctoring_settings`), limited by the plan (PRO-01), and are sent to the client with the paper. Disqualification is decided on the server from the flags, not taken from a client "reason".

### 6.3 AI syllabus import

&#91;embedded content: DFD level 2 · AI syllabus import\]

**Prompt and output:**

- The prompt is the tested v2 prompt plus rules 10–12 (comma lists split into topics, sub-headings kept separate, Part labels in the exam pattern).
- The output is validated against a JSON Schema. On a schema failure the job retries once, then the import is marked `failed` with manual entry offered.

**Cost controls:**

- Images are sent at medium resolution.
- The output has no duplicate `title` field: the title is derived from `source_text` in code.
- Plan limits count imports per month.

**Accuracy tracking:** `syllabus_imports` keeps `draft_json` and `published_snapshot`. A weekly job computes the edit rate (lines changed by reviewers ÷ lines extracted) per model. This is the accuracy metric we watch.

## 7. Background jobs

All jobs run in the worker on BullMQ.

- **Schedules:** repeatable jobs, with times computed in the org's time zone (`Asia/Dhaka`).
- **Idempotency:** every job can safely run twice, through a unique key or an upsert, because BullMQ retries.
- **Retries:** default 3 attempts with exponential back-off. Failed jobs stay in the failed set for 7 days and alert on Slack or email.

| Queue / job | Trigger | Does | Idempotency | Story |
| --- | --- | --- | --- | --- |
| `attendance.resolve-day` | Every day 23:59 per org | Writes Absent/Leave rows, then queues guardian SMS | Upsert on `daily_attendance (org, person, date)` | ATT-10 |
| `attendance.on-punch` | New punch | Marks Present/Late, queues the late SMS | Same upsert; outbox `dedupe_key` | ATT-06 |
| `attendance.device-health` | Every 15 min | Flags devices with no heartbeat for 2 h | — | ATT-03 |
| `attendance.repeat-absence` | Daily 08:00 | Alerts class teachers about 3+ days absent | Outbox key per student per streak | ATT-14 |
| `exams.auto-submit` | Every 1 min | Finalises attempts past `effective_deadline + 60 s` | `UPDATE … WHERE status = 'IN_PROGRESS'` | Review fix — **built (P0-04)** |
| `exams.proctoring-flush` | Every 5 s | Batch-inserts flags from Redis into `proctoring_events` | Event id is the primary key | PRO-03, 06 |
| `exams.monitoring-lost` | Every 30 s | Marks students with no heartbeat for 60 s | — | PRO-07 |
| `homework.due-reminder` | 24 h before due | Push to students who haven't submitted | Outbox key | HW-02 |
| `calendar.reminders` | Every 1 min | Sends reminders due in this minute (rules × events) | Outbox key `(rule, occurrence)` | CAL-05 |
| `calendar.class-ended` | Every 5 min | Asks teachers for the lesson log after each class | Outbox key | SYL-04 |
| `notifications.dispatch` | Outbox insert | Sends SMS, email and push; deducts credits; records status | Row lock + `status` | FND-12, 13 |
| `notifications.dlr` | Every 10 min | Pulls SMS delivery reports | — | FND-14 |
| `syllabus.import` | Import created | Runs Pass 1, Pass 2 × 2, compare, then status `review` | Import id; step checkpoints | SYL-01 |
| `reports.report-cards` | Admin request | Renders PDFs (headless Chromium), zips them, uploads to S3 | Job id = (term, section) | PRF-09 |
| `performance.recompute` | Score, weight or attendance change | Recomputes `student_term_scores` for affected students | Upsert | PRF-01, 05 |
| `integrity.similarity` | Homework due passed, or on demand | MinHash similarity over submission text; writes matches | Upsert per pair | PLG-01 |
| `files.process` | Upload complete | Compresses images, optimises PDFs, extracts text | file id | FND-15 — **built (P2-07)**: images only; PDFs and Word files stored as they are |
| `files.sweep` | Every 10 min | Marks links not completed in 24 h FAILED (frees quota); re-queues completed uploads still PENDING after 10 min | Status checks | FND-16 — **built (P2-07)** |
| `media.transcode` | Video uploaded | MediaConvert job → HLS 720p; deletes original | file id | RES-02 |
| `retention.purge` | Daily 03:00 | Deletes selfies and snapshots older than 90 days | — | Retention |
| `billing.expire` | Daily 00:10 | Expires subscriptions past `end_date`; sends renewal reminders 7 days and 1 day before | Upsert | Billing |

**SMS quiet hours (decided, 30 Oct): none.** SMS go out when they are queued; `urgent` only gives a message (sign-up codes) priority in the queue.

**Added job (SMS decision, 22 Oct):** `billing.sms-allowance` runs at the start of each org's billing month. It expires the unused allowance and grants the new one. Its idempotency key is (org, month).

## 8. Cross-cutting design

### 8.1 Multi-tenancy

- **Every account is an organisation.** A solo teacher gets an organisation with `kind = 'SOLO'` at sign-up. Today's "personal" mode becomes a SOLO org, so billing, features and data scoping follow one code path. A hidden default branch and session are created with it.
- **Organisation context.** It is resolved per request from the `X-Organization-Id` header (as today) and verified against `organization_members`. It is then stored in a request-scoped `TenantContext`.
- **Scoped data access.** Repositories go through a `TenantRepository<T>` helper that always adds `organization_id = :orgId`. A lint rule bans raw `getRepository()` in feature modules.
- **Phase 2: database-level enforcement.** PostgreSQL row-level security on tenant tables: `SET LOCAL app.org_id` in a per-request transaction, plus a policy `organization_id = current_setting('app.org_id')::uuid`.
- **Platform admin.** Endpoints live under `/api/v1/platform/*` and are the only code that may cross tenants.

### 8.2 Authentication

| Client | Login | Session |
| --- | --- | --- |
| Web | Phone/email + password, OTP, Google (existing) | httpOnly cookies set by the Next.js `/session/*` proxy (existing) |
| Flutter | Same endpoints | Access JWT for 30 min (as the web; the 15 min planned here was not built) + rotating refresh token for 30 days, one per device, stored hashed in `refresh_tokens` (built in PM-01) and in secure storage on the phone |
| ZKTeco agent | Device API key | `Authorization: Device <key>`; only hashes are stored |

- **JWT claims:** `sub`, `role`, `sid` (session id), `ver` (token version, bumped to log out everywhere).
- **Organisation is not in the JWT.** It comes from the header, so switching workspace needs no new token. *(Superseded: as built, `POST /auth/select-context` issues a new token carrying `organization_id`, `member_role` and `session_mode`; `X-Organization-Id` must match it or the API answers 403, and personal sessions ignore the header. See `OrganizationContextGuard` and `docs/mobile/api.md` §4.)*
- **Built in PM-01 (decided 17 Nov 2026, signed-in devices):** `refresh_tokens` (user module, migration `1756510000000-RefreshTokens`) has a row per signed-in device: SHA-256 of its refresh token, the token it replaced and when, platform (WEB, ANDROID, IOS; the app sends `device` at login and refresh, the web is named from its User-Agent), last use, expiry (30 days from the last refresh) and when and why it was signed out; rows are never deleted. Login (password, organisation, Google) adds a device; refresh and select-context rotate the same row (`RefreshTokensService.issue` with the JWT's new `sid` claim). A replaced token is accepted for 60 s (two tabs refreshing at once); used later it signs that device out (`REUSED`). `POST /auth/logout`, `GET /auth/sessions`, `DELETE /auth/sessions/:id`, `POST /auth/sessions/revoke-others`; a password change signs out the other devices and a reset all of them (audit `user.sign_out_devices`). A token still in `users.refresh_token` (before PM-01) works once and moves into a device row; the column is no longer written and is dropped only with the owner's approval (P11-04). Owner decisions: the access token is not checked per request, so it keeps working up to 30 minutes after a sign-out; revoked and expired rows are kept. `ver` (token version) is not used.
- **Built for mobile-api #358 (24 Nov 2026, account deletion; owner decisions):**
  - **Endpoints:** `GET /me/account-deletion`, `POST /me/account-deletion/otp` and `POST /me/account-deletion` (`AccountDeletionService`, auth module).
  - **Confirming:** the person confirms with their password or a 5-minute SMS code (event `auth.account_deletion`, sent through the outbox). Wrong answers of either kind lock for 15 minutes after 5 tries.
  - **No hard delete.** In one transaction:
    1. the user row is deactivated and anonymised: name "Deleted user", email null, phone a `del-…` placeholder, an unknown password, plus `deleted_at`, `deleted_by` and `deletion_reason` (migration `1756560000000-AccountDeletion`);
    2. their memberships are soft-removed;
    3. their own solo workspace is closed and renamed;
    4. their current enrolments become LEFT.
  - **After the transaction:** every device is signed out (`ACCOUNT_DELETED`), and the deletion is audited as `user.account_deleted`.
  - **What stays:** marks, attendance, hand-ins and messages, shown under "Deleted user". The phone and email may sign up again as a new account.
  - **Owners:** an owner of an open organisation (not their solo workspace) is refused with 409 `OWNER_MUST_TRANSFER` until it has another owner. There is no hand-over yet, so they go through support (docs/TODO.md).
  - **Not yet:** deleting by an admin. Only the person themself can delete their account.
- **Fixes from the review:**
  - The rate limiter keys on the **verified** user id, or on IP + identifier for login, OTP and reset.
  - OTPs come from `crypto.randomInt` and lock after 5 wrong tries for 15 minutes.
  - Swagger is off in production.

### 8.3 Feature switches and limits

- **Effective entitlements** = plan `features` and `limits` (from `subscription_plans`) + `feature_overrides` for the account, minus expired overrides.
- They are computed into one `Entitlements` object, cached in Redis at `ent:{orgId}` for 5 minutes, and dropped on any change.
- **Feature keys** are namespaced to match the spec: `attendance`, `attendance.zkteco`, `attendance.app_checkin`, `attendance.selfie`, `homework`, `performance`, `syllabus`, `syllabus.ai_import`, `chat`, `resources`, `resources.video`, `calendar`, `integrity`, `integrity.ai_writing`, `exams`, `proctoring.light`, `proctoring.strict`, `question_bank`, `ai.question_drafts`, `ielts`.
- **Limit keys:** `max_students` (built P2-05: enforced by the student CSV import; no preset value yet), `max_teachers`, `storage_gb`, `video_storage_gb`, `ai_imports_per_month`, `ai_drafts_per_month`, `max_exams_per_month`, `max_students_per_exam`.
- **Server enforcement:** `@RequiresFeature('attendance.zkteco')` on controllers returns 403 with `code: FEATURE_NOT_IN_PLAN`. Limits are checked in services, at the point of use.
- **Clients:** they read `GET /api/v1/me/entitlements` to hide locked menus (FND-07, FND-08).

* **Locked-feature message (decided):** the API returns 403 `FEATURE_NOT_IN_PLAN`, and the client picks the text by role. Org owners and admins see "This feature is one upgrade away — unlock it today!" with an upgrade button. Everyone else sees "Ask your admin to unlock this."
* **New limit key:** `sms_credits_per_month` (the plan's monthly SMS allowance).
* **IELTS reformation keys (decided 16 Nov 2026, IEL-13–16, FND-06):** features `branches` (more than the main branch), `live_classes` (live classes in the app, with recording), `live_classes.links` (meeting links only; cheaper plans); limits `max_branches`, `live_hours_per_month`, `live_max_participants`, `recording_retention_days`, `ended_course_visible_days`, plus the existing `max_students` (active students) as the plan's main size. Free and trial plans never include `live_classes`.
* **Plan presets (decided):** the API creates the preset plans (`free`, `basic`, `premium`, `pro`, `SEED_PLAN_PRESETS`) only when a slug is missing; existing plans are never changed, so Admin → Plans owns prices, features, limits and visibility. The Free plan cannot be deleted (organisations without a subscription use it); deactivate other presets instead of deleting them, or they come back on the next start.
* **Built in P2-02 (decided):** plans keep the fine-grained keys the code enforces today (`allow_passage_questions`, `proctoring_tab_switch`, …, see `feature-catalog.ts`); the epic keys above are added when each epic is built, instead of renaming now. Entitlements are per organisation (a solo teacher's SOLO organisation or a school); no ACTIVE `account_subscriptions` row means Free. Usage is counted live from the organisation's exams; plan and overrides are cached in Redis (`ent:{orgId}`, 5 minutes). Errors carry `code` (`FEATURE_NOT_IN_PLAN`, `PLAN_LIMIT_REACHED`) and `feature` or `limit` at the top level of the error body. Existing schools started on Pro (owner decision).
* **Clients (P2-02 web):** the signed-in layout loads `/me/entitlements` once per page load (teachers only) and shares it. A 403 with `FEATURE_NOT_IN_PLAN` or `PLAN_LIMIT_REACHED` opens the locked-feature dialog instead of a toast; "owner or admin" means a solo teacher in their own workspace or a school's OWNER/ADMIN (`useBillingAccess`), who also are the only ones offered plans on Billing. Menu items can carry a `feature` key and are hidden while it is off. "More features" (`/features`) lists the catalog with translated names and "Request this feature". Platform admins set plan, feature switches and limits (optional end date and reason) per organisation in Admin → Organisations, which lists solo teachers' workspaces with `GET /organizations/admin?kind=SOLO`, and work through Admin → Feature requests.

* **Built in P3-01 (decided):** `attendance` is the first epic key and the first whole-feature gate: `@RequiresFeature('attendance')` on `/attendance/settings` and `/holidays` (holidays move to "`attendance` or `calendar`" when P5 adds the `calendar` key), and the first menu items with `feature` (Attendance settings, Holidays). The Premium and Pro presets include it for new installs only; existing plans are switched on in Admin → Plans. The method keys (`attendance.zkteco`, `attendance.app_checkin`, `attendance.selfie`) are added with those methods.

**Optional features per organisation (owner brief, 5 Dec 2026, decided by me on the owner's go-ahead).**
- **Optional features:** attendance, homework, calendar, performance, chat, resources and integrity (`OPTIONAL_FEATURE_KEYS`). Fees will join them with fee collection.
- **New organisations start with every optional feature off,** whatever their plan includes. That covers sign-up registrations and solo workspaces. A feature is on only while a platform admin has switched it on (a feature override).
  - The flag is `organizations.optional_features_off`, set at creation (migration `1756570000000-OptionalFeatures`).
  - `EntitlementsService` applies it, reading the flag through `to_jsonb` so it can't fail in the minutes before the migration runs.
  - Removing an optional override goes back to off, not to the plan.
- **Existing organisations keep following their plan.** Their flag is false.
- **The core still follows the plan:** classes, tests, results, question types and proctoring. `ielts` follows the plan as before.
- **Feature requests** can also be rejected (`PATCH /subscriptions/admin/feature-requests/:id/reject`, optional reason): status `REJECTED`, with `decision_note` and `handled_by`. The requester hears the outcome in-app only (`feature_request.granted` / `feature_request.rejected`).
- **Admin → Organisations → Plan & features** starts with *Optional features*: each with On, Off or Requested (who asked, when, their note), an instant switch, and Approve/Reject for open requests. `GET …/entitlements` adds `optional_features`, `optional_features_off` and `pending_requests`.
- **Approving a registration** offers ticks to switch optional features on at once.
- **Requesters see their requests** (mobile-api #373, 15 Dec 2026): `GET /me/feature-requests` returns the workspace's latest request per feature: PENDING, GRANTED (closed while the feature is on), REJECTED with `decision_note`, or CLOSED. It is for owners and admins only, like `POST`. More features shows Requested, or Not approved with the reason and Request again.


### 8.4 Real-time

- Socket.IO with `@socket.io/redis-adapter`, authenticated with the JWT in the handshake. The ALB uses sticky sessions for the WebSocket upgrade.
- **Namespaces:**
  - `/proctoring`: rooms `exam:{id}:monitors` and `exam:{id}:student:{sid}`. *(As built in P8, proctoring uses the default namespace with these rooms.)*
  - `/chat`: rooms `group:{id}` and `dm:{conversationId}`.
  - `/notify`: room `user:{id}`, used for the bell and live dashboard counters.
- Push (FCM) is used when the user has no open socket.

### 8.5 Files

**Upload:**

1. The client asks `POST /files/presign` with `{purpose, mime, size}`.
2. The API checks the type, size (≤ 20 MB; video limit per plan) and the storage quota, then returns a presigned PUT to `s3://…/tmp/{uuid}`.
3. The client calls `POST /files/{id}/complete`.
4. The `files.process` job compresses the file (FND-15) and moves it to `org/{orgId}/{purpose}/{yyyy}/{uuid}.{ext}`. It updates `file_objects.size_bytes`, which counts toward the org's storage quota.

**Download:** CloudFront signed URLs valid for 1 hour; the bucket is private. Today's public `/uploads/content` route and local-disk storage are removed after migration.

* **Built in P2-07 (decided):**
  - S3 is the storage on beta and production; the local driver (`STORAGE_DRIVER=local`) is for development and tests only, where `PUT /files/local-upload` (HMAC-signed link) stands in for the presigned S3 PUT.
  - Purposes uploadable now: `EXAM` and `IMAGE` (JPG, PNG, WebP, GIF) and `DISCUSSION` (those plus PDF, DOC, DOCX, TXT). `HOMEWORK` takes the same types as `DISCUSSION`; it was missing from the rules until 18 Nov 2026 (mobile-api #349), so homework files could not be uploaded before. A discussion file belongs to its class's organisation (students outside a workspace session post there too); everything else to the current workspace. HEIC and PDF optimisation come later (TODO).
  - `files.process` turns images into WebP, at most 1600 px on the long side, quality 80; other files are stored as they are. Until it finishes, the uploaded file is served.
  - **Quota:** the plan's `max_storage_mb` (0 = unlimited; presets Free 500 MB, Basic 2 GB, Premium 10 GB, Pro 50 GB, added only where a plan has none). Usage = `size_bytes` of the organisation's PENDING and READY files that are not deleted; reservations take a per-organisation advisory lock. Over the limit: 403 `PLAN_LIMIT_REACHED` (`limit: max_storage_mb`); the presign answer and `GET /files/usage` (owner and admins, by homework / resources / video / other) carry `warning` from 90%.
  - **Download (decided):** no CloudFront yet. `GET /files/{id}/content` is reached by the unguessable file id (like the old proxy, so `<img>` tags work without the login header) and redirects to a 1-hour signed S3 link. `GET /files/{id}` (metadata) is login- and organisation-checked; another organisation's file is 404.
  - **Delete:** soft delete only (`deleted_at`, `deleted_by`), by the uploader or the workspace owner and admins; frees quota, keeps the object. Uploads and deletes are audited (`file.upload`, `file.delete`).
  - The older `POST /uploads/media` and `/uploads/discussion` run through the same service (quota, row, worker compression).

**Video:** `media.transcode` runs a MediaConvert job to HLS 720p, deletes the original, and streams through CloudFront signed cookies.

### 8.6 Notifications (outbox pattern)

1. A domain service writes a `notification_outbox` row **in the same database transaction** as the change that caused it (for example, the absent status). So nothing is sent for a change that rolled back, and nothing is lost if the worker is down.
2. `notifications.dispatch` picks pending rows (`FOR UPDATE SKIP LOCKED`) and sends them:
   - **SMS:** BulkSMS BD.
   - **Email:** Brevo.
   - **Push:** FCM to `user_devices`.
   - **In-app:** a `notifications` row + a socket event.
3. **Templates:** `message_templates`, keyed by `(event, channel, locale)`, with Bangla and English variables.
4. **SMS credits:** before sending, segments are counted (GSM: 160 for one message / 153 per part; Unicode Bangla: 70 / 67 per part). Credits are debited in `sms_credit_ledger` in one transaction. At zero balance the row is marked `no_credit` (FND-13).

**SMS credits model (decided: monthly allowance plus top-ups):**

- `sms_credit_ledger` rows carry a `bucket`: ALLOWANCE or TOPUP.
- `billing.sms-allowance` writes a MONTHLY\_GRANT row at the start of the billing month. It also writes a MONTHLY\_EXPIRE row for any unused allowance; whether unused allowance expires is a proposal, see FND-13.
- Dispatch debits ALLOWANCE first, then TOPUP, in the same transaction, with a row lock per org.
- The balance shown to the owner = allowance left + top-ups left.

**Built in P2-08 (decided):**

* **One way to send.** `NotificationsService.enqueue(message | messages, manager?)` writes `notification_outbox` rows (in the caller's transaction when `manager` is passed) and queues a `notifications.dispatch` job per row. A message names the event, channel, organisation (null = platform message, never charged, not in any log), and either a `userId` (address and language read at send time) or an `address` (with `recipientType: GUARDIAN` + `recipientId` for guardians), plus variables, an optional `dedupeKey` and `sendAfter`. Nothing is sent from a request; `SmsService.deliver` and `EmailService.deliver` are called only by the worker.
* **Dispatch.** The worker claims a row (`FOR UPDATE SKIP LOCKED`, status `SENDING`, commit), then calls the provider with no transaction open, then records `SENT`, or `PENDING` with `send_after` (+30 s, +2 min), `FAILED` after 3 attempts. `notifications.sweep` (every 30 s) sends due rows whose job was lost and marks rows left `SENDING` for 10 minutes as `FAILED` (never re-sent: they may have gone out). Push (FCM) is deferred until the mobile app.
* **Language.** Message language = the row's `locale`, else the user's, else the organisation's `default_locale`, else English. Dates (`*_at` variables) are shown in that language (Bangla digits) and the organisation's time zone.
* **Templates.** Platform defaults (bn + en per event and channel) are added at API start-up when missing; existing rows are never changed, so platform admins' edits (`PATCH /notifications/admin/templates/:id`, audited) are kept. Email bodies are HTML with variables escaped, wrapped in one layout.
* **Codes.** Sign-up and password-reset codes are urgent platform messages; their variables are emptied and their text not stored once sent.
* **Message log (FND-14).** `GET /notifications/log` for an organisation's owner and admins: filters by date, recipient (student), event (or area prefix), channel and status.
* **SMS credits (FND-13, part 2).** The plan limit `sms_credits_per_month` is the monthly allowance (0 = none, unlike other limits); presets: Free 50, Basic 300, Premium 1,000, Pro 3,000, added at start-up only to preset plans that have no value. The month is the calendar month in the organisation's time zone. The first time an organisation's credits are used or read in a month (and in the hourly `billing.sms-allowance` job) the rest of last month's allowance expires (MONTHLY_EXPIRE) and the month's allowance is granted (MONTHLY_GRANT, unique per org and month); a plan change applies from the next month. Dispatch charges an SMS when it claims the row, under a per-organisation advisory lock, allowance first, then top-ups, one credit per segment; with too few credits the row is `NO_CREDIT` ("Not sent — no credit") and nothing is sent. A retried SMS is charged once; one that fails for good is refunded. Platform messages are never charged. The owner(s) get one email a month when 10% or less of the month's credits (allowance + top-ups carried in + top-ups added) is left.
* **Top-ups.** Platform admins add credits (`POST /sms-credits/admin/:organizationId/top-ups`, audited `sms_credits.top_up`). Owners and admins buy packs (`POST /payments/sms-top-up {packId}`: 500 SMS ৳300, 1,000 ৳550, 5,000 ৳2,500, priced on the server); the credits are added in the payment's settlement transaction, once per payment. `GET /sms-credits` shows the month's allowance, top-ups and packs.
* **In-app inbox and channel choices (FND-12, part 3).** `NotificationsService.notifyUsers({eventType, organizationId, userIds, variables, dedupeKey})` sends a message to users on their channels: in-app always, plus SMS or email as each user chose in Account → Notifications (`user_notification_prefs`; no row = the event's default, e.g. a test notice = in-app + SMS). The worker delivers an IN_APP row by writing `notifications` in the claim transaction (once per row); a `path` variable becomes the item's link. The top-bar bell polls `GET /me/notifications/unread-count` every minute and when the tab is shown again, and opens the inbox in a side panel (`GET /me/notifications`, mark one or all read). Live updates over the `/notify` socket are in docs/TODO.md.

### 8.7 AI provider

```text
interface AiProvider {
  extractSyllabus(images: FileRef[], schema: JsonSchema, opts): Promise<AiResult<SyllabusDraft>>
  draftQuestions(request: DraftRequest, schema: JsonSchema): Promise<AiResult<QuestionDraft[]>>
  aiWritingScore(text: string): Promise<AiResult<{ likelihood: 'low'|'medium'|'high' }>>
}
```

- **Implementations:** `GeminiProvider` (default: model `gemini-3.5-flash-lite`, temperature 0, `media_resolution: medium`, minimal thinking, `responseSchema` set) and `GroqProvider` (text-only fallback).
- **Configuration** is per task, in `ai_task_configs`, so the model can be switched without a deploy.
- **Logging:** every call writes an `ai_requests` row with task, org, model, prompt version, input/output tokens, cost in USD and latency.
- **Quotas** come from plan limits.
- **Data rules:** paid tier only (no training on our data). Student names are removed from prompts where not needed.

### 8.8 Security fixes from the codebase review (P0)

| Fix | Where |
| --- | --- |
| Payment amount taken from the pending subscription on the server; login + ownership required on `/payments/initiate`; `GET /payments/:tranId` login + ownership | `billing` |
| Server-side deadline on every write; status check on autosave | `exams` (6.2) |
| Per-student shuffle of options and of matching right column | `exams` (6.2) |
| Proctoring settings stored per exam and limited by plan; auto-disqualify off by default; outcome decided on the server | `proctoring` |
| Student cap checked at `start` | `exams` |
| Verified-JWT rate limiting; OTP lockout; `crypto.randomInt` | `auth` (8.2) |
| Swagger disabled in production | `main.ts` |

### 8.9 Language and time

- **Language:** `users.locale` (`bn` | `en`) and `organizations.default_locale`. API error messages return a `code` and the clients translate it. Emails, SMS and PDFs use the recipient's locale.
- **Organisation language (P2-04, decided):** owners and admins set `organizations.default_locale` in the organisation settings. It is sent with an organisation session (`organization.default_locale`); a member who has not chosen a language (`users.locale` null) sees the app in it. The member's own choice always wins.
- **Level names (P2-04, FND-03, decided):** `organizations.level_labels` holds the names of the two academic levels: a preset (`CLASS_SECTION`, `COURSE_BATCH`) or the owner's own words in English (singular and plural) and Bangla; null means Class / Section. Only the workspace's Owner changes them (`PATCH /workspace/level-labels`; a solo teacher owns theirs and sets them on the account page, schools on the organisation overview); every member reads them (`GET /workspace/level-labels`). Not plan-gated. On the web, messages name the levels with tokens (`[[class]]`, `[[Classes]]`, `[[section]]`, …) that `i18n/request.ts` replaces from the `LEVEL_LABELS` cookie, so the server renders the right words on the first paint; `LevelLabelsSync` refreshes the cookie on each page load and workspace switch. Landing, sign-in and join-link pages keep Class / Section, and "class teacher" and "subject class" stay fixed terms. Server-written text (SMS, PDFs) uses `levelLabel()` in `organizations/level-labels.ts`.
- **Timestamps** are `timestamptz` in UTC.
- **School days** are stored as `date` (for example `daily_attendance.date`), computed in the org time zone with `AT TIME ZONE organizations.timezone`, so a punch at 11:30 PM UTC counts toward the correct Dhaka day.

### 8.10 Audit and observability

- **Audit:** `audit_logs` (actor, org, action, entity, before/after JSON, IP, reason) for all admin actions, corrections (ATT-12), chat access (COM-04), grade changes and plan changes.
* **Built in P2-09 (decided):** the `audit` module owns `audit_logs` and is global. A feature records an action after saving it with `AuditService.record({ action, organizationId, actorId, entityType, entityId, before, after, reason })` (or `recordMany` for a batch); action names live in `audit-actions.ts` (`area.verb`). The insert runs in the background and a failure is only logged, so auditing never slows or breaks the request; the caller's IP is taken from the request. Before/after hold only the changed fields (`auditChanges`) and keys that look like secrets (password, token, otp, hash, …) are always stripped. Recorded today: plan create/edit/delete/order/activation, plan assignment (with reason), cancel, feature and limit overrides (set and removed), payment confirmation, feature requests handled, organisation approve/reject, teacher requests, platform role changes, teacher enable/disable, members added (directly, by import, by invitation), role changes and removals, results published, and marks changed **after** results are published (design §8.11). Platform admins read every organisation's log, with IPs, at `GET /audit-logs/admin`; an organisation's OWNER and ADMINs (and a solo teacher) read their own at `GET /audit-logs`, tenant-scoped and without IPs. A trigger makes the table append-only. Organisations are never deleted (§10), so rows are kept; the `ON DELETE CASCADE` on `organization_id` never fires. **Kept in PostgreSQL (owner decision, 30 Oct):** only admin actions are recorded (estimated hundreds of thousands to a few million rows a year), writes run after the response, and the lists use the `(organization_id, created_at)` and `(actor_id, created_at)` indexes; moving it to MongoDB would lose the joins, tenant scoping, foreign keys and the append-only trigger. If it ever grows large: partition `audit_logs` by month on `created_at` (as `notification_outbox`) and move old months to S3; `AuditService.record` does not change. **Web:** Admin → Audit log (`/admin/audit-log`, every organisation, filter by area and dates, a row opens before → after, reason and IP); Activity log (`/activity-log`) in the menu of a school's owner and admins and of a solo teacher; "Recent changes" in Admin → Organisations → Plan & features, whose reason is now also saved with a plan assignment. Action and field names are translated in `messages audit.*` (an unknown action shows its key).
- **Logs:** structured logs (pino) with `request_id`, `org_id` and `user_id`.
- **Errors:** Sentry for the API, worker, web and Flutter.
- **Queue dashboard:** `bull-board` behind platform-admin auth.
- **Health checks:** `/health` covers PostgreSQL, Redis, MongoDB and queue lag.

### 8.11 Performance scores (decided)

- **Live to date.** Any change to marks, homework scores, attendance or behaviour ratings emits `score.changed`. `performance.recompute` then updates `student_term_scores` for that student within seconds, and the student page and dashboards read that table.
- **Frozen per term.** Generating report cards copies the term's scores into `report_cards.scores_snapshot`. Later changes never alter an issued card. A regenerated card is a new row with `version + 1`, and the old version is kept.
- **Traced.** Every score-affecting write also writes an `audit_logs` row: actor, entity, before/after, reason where required.
  - `GET /students/{id}/score-history` returns this history.
  - It is visible to the teacher who made the change, org admins and the org owner (filtered by role in the service).

* **Grading scale, built in P2-06 (decided):** the `performance` module owns `grading_scales` and `grading_bands` (FND-11). One scale per organisation, not per session. The migration seeds the platform default (Bangladesh national, `organization_id` NULL, `is_default`); an organisation without its own active scale uses it, and so do exams with no organisation. Grades are worked out when a result is read (`GradingScaleService.getScale/getScales/gradeFor`, `gradeForPercentage`), never stored, so a scale change regrades everything at once and never touches raw marks; report cards will freeze the grade in their snapshot. Bands are inclusive, two decimals, must cover 0–100 exactly once in 0.01 steps with distinct grades (codes `GRADING_SCALE_*`; the web client runs the same checks). The percentage is rounded to two decimals and kept within 0–100 before the lookup. **No hard deletes (owner):** saving bands deactivates the current scale (`is_active` 0, `deactivated_at`, `deactivated_by`) and inserts a new one; "Reset to Bangladesh default" only deactivates it. A partial unique index allows one active scale per organisation. Not plan-gated (every mark on every plan has a grade). API: `GET /grading-scale` (any member of the workspace), `PUT` and `DELETE /grading-scale` (OWNER/ADMIN, a solo teacher in their own workspace); both write `grading_scale.update` / `grading_scale.reset` audit rows with the bands before and after. Exam results that return `percentage` also return `grade: { grade, gpa }` (student results and history, teacher grading summary, submission detail and roster), graded on the exam's organisation's scale. **Web:** Settings → Grading scale (`/settings/grading-scale`), and marks are shown as "64/80 · 80% (A+)" (`formatScore`).

* **Built in P7-01 part 1 (paper exams, PRF-03):** feature key `performance` (on Basic, Premium and Pro; it gates all of Epic 3). The `exams` module owns `offline_exams` and `offline_exam_marks` (migration `1756350000000-OfflineExams`). A paper exam belongs to one subject class (its session follows), has a date, a total (1–1000) and optional parts (at most 6, distinct names, adding up to the total), and an optional term of the session; it is removed softly (`removed_at`/`removed_by`) and its marks then stop counting. Marks are per student taking the subject class: out of the total, or per part (all parts or none; the total is their sum), or absent; unchanged rows are not written; every change writes an `offline_exam.marks` audit row with the student, before and after (design §8.11 "traced"). Students see marks once published (`published_at`). **Who:** owners, admins and staff every subject class; a teacher those they teach (any session for reading, open sessions for changes); closed sessions are read-only (409 `OFFLINE_EXAM_SESSION_CLOSED`). API (`performance` feature): `GET/POST /offline-exams`, `GET /offline-exams/subject-classes`, `GET /offline-exams/mine`, `PATCH/DELETE /offline-exams/:id`, `GET/PUT /offline-exams/:id/marks`, `POST /offline-exams/:id/publish`. `OfflineExamsService.marksOf(organizationId, studentIds, from, to, published?)` is the read for scores. **Excel:** the web downloads a CSV marks sheet (roll, name, one column per part or "marks", absent; Excel opens it) and reads it back by roll or name, Bangla digits and "absent"/"অনুপস্থিত" included, sending the same rows. No package added. **Web:** Results → Paper exams (`/marks`), a marks grid per exam (`/marks/[id]`); students see their published results there.
* **Built in P7-01 part 2 (behaviour, PRF-04):** the new `results` module owns `behaviour_criteria` and `behaviour_ratings` (migration `1756360000000-BehaviourRatings`). Each organisation has its own criteria in English and Bangla (Participation, Discipline and Attentiveness are added the first time they are read); owners and admins rename, reorder, add (at most 10) and take criteria off, which retires them (`retired_at`/`retired_by`) so past ratings keep counting. A teacher rates students of a subject class they teach 1–5 per criterion for a day (today or earlier), with an optional remark kept on that day's ratings (a remark needs at least one rating); the same day again replaces the rating; an empty criterion keeps what it had, so a rating is changed, never cleared. Every change writes a `behaviour.rate` audit row; criteria changes write `behaviour.criteria`. **Who:** as paper exams (owners, admins and staff every subject class, teachers those they teach, closed sessions read-only); students do not see ratings until the report card. API (`performance` feature): `GET/PUT /behaviour/criteria`, `GET/PUT /behaviour/grid?offering_id&date`. `BehaviourService.averagesOf(organizationId, studentIds, from, to)` is the read for scores (mean rating per subject class, and as a percentage of 5). **Web:** Results → Behaviour (`/behaviour`, staff only).
* **Built in P7-02 (weights and scores, PRF-01, PRF-07, PRF-10):** `score_weights` per class and session (migration `1756370000000-ScoreWeights`; no row = 50/20/20/10; whole percent 0–100 adding up to 100; a closed session's weights are fixed; `score.weights` audit rows) and, on `org_settings`, the at-risk limits (score below 40%, attendance below 75%, 3+ missing homework) and `show_rank` (off), changed with a `performance.settings` audit row. **Scores are worked out on request** by `ScoresService` (results module) from each module's read: `OfflineExamsService.marksOf`, `ExamResultsReadService.resultsOf` (graded online academic exams; model tests and IELTS left out), `HomeworkScoresService.scoresOf` (after late penalties; missing = 0), `AttendanceReportsService.studentAttendance` and `BehaviourService.averagesOf`. No `student_term_scores` table: a section of 60 is a handful of grouped queries, and report cards (P7-04) freeze a snapshot. **Rules:** exams = the plain average of exam % (online and paper; a missed paper exam counts 0%, as missing homework does); a term counts exams with that term, or without one and held within its dates, and homework, attendance and ratings within its dates; parts with no data (or weight 0) are left out and the rest scaled up; attendance is the student's overall attendance (the spec counts days), and a subject has no score until it has an exam, homework or rating of its own; the grade is from the organisation's grading scale; positions are by score, then exams %, equal positions shared (1, 2, 2, 4). `published` keeps only what students can see (published paper exams and homework scores; online results without hand marking or published). API (`performance` feature): `GET/PUT /scores/weights`, `GET/PUT /scores/settings` (staff read; owners and admins change), `GET /scores/sections/:id?term_id` (owners, admins and staff any section; a teacher the sections they look after). **Web:** Results → Performance settings (`/performance-settings`, owners, admins and solo teachers).
* **Built in P7-03 (performance pages, PRF-05–07):** no migration. `GET /scores/sections?session_id` lists the sections the caller sees with the session's terms; a section's scores also give each exam's class average (the trend across exams) and each student's homework set/missing/late; `GET /scores/students/:id?section_id&term_id` is one student's page: subjects with parts, every exam (absent shown) and homework (late, missing), attendance counts, homework on time, the overall score per term (trend), and the 3 strongest and weakest **subjects** with at least 3 marked exams or homework (topics wait for the syllabus, Epic 6; in TODO). History: any section the student was in (ACTIVE, or PROMOTED at the session's end), so earlier sessions open from the same page. A student sees only their own page, with published results, no at-risk flags, and their position only when `show_rank` is on. **Web:** Results → Performance (`/performance`): staff get the class dashboard (section, term and subject filters; average, highest, lowest, homework handed in, attendance; grades chart; class average per exam; at-risk list with the reasons; every student with position, score and parts, linking to `/performance/students/[id]`); students get their own page. Charts use recharts (already in the app).
* **Built in P7-04 part 1 (report cards, PRF-09, PRF-10):** `report_cards` (migration `1756380000000-ReportCards`): a student's card for a term (or the whole session) in one section, in Bangla or English, with the teacher's remark and, from owners and admins, the principal's (a teacher's principal remark is ignored). Making cards **freezes** the scores (`scores_snapshot`: the school's name and the student's page without item lists, computed from all results, not only published ones, since making the card is the release); making them again adds a version only for a card whose scores, remarks or language changed (earlier versions kept; an advisory lock per section and term keeps versions from clashing); `report_card.generate` audit rows. The position is printed only when `show_rank` was on when the card was made. **Printing:** no PDF package: `/report-cards/print?section_id&term_id&locale` (a whole section, one card per A4 page, one PDF through the browser's "Save as PDF") and `/report-cards/[id]?locale`; both load the card language's messages on the server (`CardLocaleProvider`), so a Bangla card prints in Bangla from an English app and Bangla letters are shaped by the browser. API (`performance` feature): `GET /report-cards?section_id&term_id`, `POST /report-cards/generate`, `GET /report-cards/print`, `GET /report-cards/mine` (students), `GET /report-cards/:id` (staff of its section, or its student). `ScoresService.pages()` builds every student's page of a section in one pass (one compute plus one read per term), used by the student page and report cards. **Web:** Results → Report cards (`/report-cards`): staff choose section, term and language, write remarks and make and print the cards; students open their own.
* **Built in P7-04 part 2 (guardian link, PRF-09):** no migration (the `share_*` columns came with `report_cards`). `POST /report-cards/share {section_id, term_id?, student_ids?}` (staff who see the section) gives each latest card a new random token (18 bytes, base64url), stores only its SHA-256 (`share_token_hash`, unique), sets `share_expires_at` to 30 days, and queues one SMS per guardian with a phone (`report_card.shared`, bn/en templates: name, term, score and grade, the link, the school) through the outbox, on the organisation's SMS credits; `report_card.share` audit rows (no token). Sharing again replaces the link. `GET /public/report-cards/:token` (no login, no guards; the token is the key) returns the card while the link is valid, else 404. **Web:** "Send to guardians" on the Report cards page (asks first, says SMS uses credits; shows how long each link works); the public page `/r/[token]` (public in the route rules) reads the card on the server and shows it in its own language, ready to print; an expired link says so in both languages.
* **Built in P7-05 (whole school, PRF-08):** no migration. `GET /scores/overview?session_id&term_id` (owners, admins and staff): every section of the session with its students, average, highest and lowest score, attendance, homework handed in and at-risk count, and each subject's average across sections; worked out per section as the class dashboard is (no summary table). **Web:** the Performance page opens on "Whole school" for owners, admins and staff (sections and subjects tables; "Open" goes to that section's dashboard). Branch and teacher filters and syllabus coverage wait for the syllabus (Epic 6; in TODO).
* **Built in P8-01 (proctoring level per exam, PRO-01, PRO-02):** migration `1756390000000-ExamProctoringSettings` adds to `exams`: `proctoring_level` (OFF, LIGHT = browser checks, STRICT = plus camera, microphone and phone), `proctoring_checks_off`, `auto_disqualify` (off for new exams), `disqualify_threshold` (1–100 flags) and `disqualify_checks` (null = all). Exams that existed are set to STRICT with auto-disqualify on at 15, so nothing changes for them. The checks are plan feature keys (`proctoring_*`): a level is offered when the plan has one of its checks (Free and Basic up to Light, Premium and Pro Strict), auto-disqualify needs `proctoring_auto_disqualification` (Pro); refused settings get 403 `EXAM_PROCTORING_LEVEL_NOT_IN_PLAN` / `EXAM_AUTO_DISQUALIFY_NOT_IN_PLAN`, unknown checks 400 `EXAM_PROCTORING_INVALID`. Rules in `exams/proctoring-settings.ts` (pure, unit-tested). API: `formState.proctoring` on create/edit (left out: the plan's best level and no auto-disqualify for a new exam, unchanged on edit; returned in the exam's `formState` for editing), `GET /exams/proctoring-options`, and the student's effective checks (`proctoring`: level, checks, camera, auto_disqualify with threshold, warn_at and counted checks) in `GET /student/exams/:id/eligibility`, also before the exam opens. The server records a "disqualified" submit as a normal one when the exam does not auto-disqualify, so an old or altered browser cannot fail a student. **Web:** a Proctoring card on the test's first step (levels the plan lacks are shown disabled); the permission page asks for camera and microphone only for Strict, shows only the rules that apply and the list of what is watched; the exam screen runs only the exam's checks, asks for full screen only when leaving it is watched, and counts flags of the chosen checks towards the limit, warning once at 60%.
* **Built in P8-02 (live proctoring state, PRO-07, design §6.2):** migration `1756400000000-ProctoringEvents` adds `proctoring_events` (exams module): each flag a student's browser raises, sent live (`LIVE`) or with the final submit (`SUBMIT`, stored once by the browser's flag id, unique per exam and student), and what the server notices (`SERVER`: `monitoring-lost`, `monitoring-back`), with the check it belongs to (`check_key`); the submission's JSON column stays. **Live state is in Redis** (`ProctoringStoreService`: one key per exam and student, a set of students per exam and a set of live exams, 2-day expiry), so a restart keeps it; a reconnecting student keeps their flags. The student's browser sends `heartbeat` every 15 seconds; a writing (or disconnected) student not heard from for 60 seconds is **"Monitoring lost"** (LOST, computed from `lastSeenAt`); a sweep every 15 seconds marks it once, records `monitoring-lost` and tells the monitors (`session:lost`); the next sign of life records `monitoring-back` (`session:back`). Only a student who joined the exam reports flags, for themselves. No Socket.IO Redis adapter yet (beta runs one API server; in TODO, a new package). `GET /exams/:id/proctoring/sessions` and `monitor:state` give the sessions with `liveStatus`.
* **Built in P8-03 part 1 (live monitor API, alerts, PRO-03, PRO-08):** who may watch: the teacher who made the exam, and the owners and admins of its organisation (`assertTeacherCanMonitorExam`). `GET /exams/:id/proctoring/sessions` adds each student's `deadline` (time left) and attempt status; `GET /exams/:id/proctoring/students/:studentId/timeline` lists their events oldest first; `POST …/warn {message}` shows a warning on that student's screen (Socket.IO `proctor:warning` to the student's own room `exam:<id>:student:<studentId>`) and records `teacher-warning`; `POST …/end {reason}` ends that student's attempt (answers so far kept and marked, status DISQUALIFIED with "Ended by the teacher: …", reviewable in P8-04), records `teacher-ended`, tells the student (`exam:ended`) and the monitors (`session:ended`, live status ENDED), and writes an `exam.student_ended` audit row; a student not writing gets 409 `EXAM_STUDENT_NOT_WRITING`. **Alerts:** migration `1756410000000-ExamProctoringAlerts` adds `exams.alert_flags` (null = none); set on the test form (`formState.proctoring.alert_flags`, plan key `proctoring_real_time_alerts`, else 403 `EXAM_PROCTORING_ALERTS_NOT_IN_PLAN`); when a student reaches it, the monitors get `alert` and the exam's teacher an in-app `proctoring.alert` (linked to the monitor), at most once per student every 5 minutes (a Redis counter).
* **Built in P8-03 part 2 (live monitor screen, PRO-03, PRO-07, PRO-08):** `/tests/[id]/monitor` (a "Live monitor" button on the test page for its teacher and the school's owners and admins while the test is not over): a tile per student with status (writing, submitted, ended, disconnected, monitoring lost), time left (a ticking clock from the deadline), flag count and latest flag in third-person words, and a risk border (none, 1–4 flags, 5+). The data comes from `GET …/proctoring/sessions` (every 30 seconds and when someone joins) kept live by the monitor socket (`flag:update`, `session:lost/back/left/ended`, `exam:submitted`); `alert` shows a notice. A tile opens the student's timeline with a warning box and "End this student's exam" (a reason is required). The student's exam screen shows the teacher's warning in a dialog and closes with the teacher's reason when ended (`endedByTeacher`).
* **Built in P8-04 (integrity report and review, PRO-04, PRO-05):** `GET /exams/:id/proctoring/integrity` gives flags by check (count and students; server events are not flags) and every student who took the exam with result, flags, the most flagged checks and the latest review, most flagged first; `GET …/students/:studentId/report` gives one student's attempt, flags by check, timeline and every review. `POST …/students/:studentId/review {decision, reason}` records a teacher's decision on a finished attempt in `exam_attempt_reviews` (migration `1756420000000-ExamAttemptReviews`, exams module, append-only): **REINSTATE** (only a DISQUALIFIED attempt; it becomes SUBMITTED with its marks, else 409 `EXAM_ATTEMPT_NOT_DISQUALIFIED`), **RETAKE** (only while the exam window is open, else 409 `EXAM_RETAKE_WINDOW_CLOSED`: the earlier answers, marks and times are copied into `previous_attempt`, the answer rows are cleared, not deleted, and the attempt is reopened unstarted; its clock starts when the student presses Start, ending at the exam's end as usual) or **CONFIRM**; an attempt still being written gets 409 `EXAM_ATTEMPT_NOT_FINISHED`. Same access as the monitor. Audited as `exam.attempt_review` (before/after status and score); the student gets an in-app `exam.review_decided` with the decision in their language (value labels) and the reason, linked to the results or, for a retake, the tests list. The screen is `/tests/[id]/integrity` ("Integrity report" on the test page once it has started): totals, flags by check, the student table, and a drawer per student with the timeline, earlier reviews and the decision form; printed by the browser. Snapshots (PRO-04 Should) are not built (TODO).
* **Built in P8-05 part 1 (low-bandwidth mode, PRO-09):** `PUT /student/exams/:id/answersheet {answersheet}` saves answers while writing: only the questions that changed since the last save, merged into `answersheet_json` and the answer rows (an empty value clears that answer; before, an emptied answer was skipped). Same checks as the final submit (the attempt is writing, until the deadline + 60 seconds; then 403); the abandoned-attempt job (`exams.auto-submit`) finalises with what was saved, so a student whose connection dies near the end keeps their answers. **Web:** answers stay on the device as before (`examAnswerStorage`, per attempt) and `useAnswerSync` sends what changed 3 seconds after the student pauses, retrying after 5, 10, 20, then every 30 seconds and at once when the browser is back online; it stops on 400/403/404 (time up or closed). The exam screen's top bar shows "Saved on this device", "Saving…" or "Saved to server". A final submit that cannot reach the server is tried again every 5 seconds for 2 minutes ("Waiting for the connection"), then the student is told to try again (answers on the server are submitted automatically at time-up).
* **Built in P8-05 part 2 (print-ready papers, QA-05):** "Print paper" on the test page (its teacher and the school's owners and admins) opens a drawer: set A, B or C, A4 or Legal, and the answer key. The PDF is made in the browser by the existing paper builder (jsPDF, Bangla text drawn with the app's font, rich text and images), now with the school's name and the set on top. `utils/exam/paperSets.ts` (pure, tested): set A keeps the teacher's order, B and C shuffle the questions (within each kind, as the paper groups them) and each question's options with a seed from the exam and set, so a set prints the same every time; True/False-type options stay fixed; passages keep their questions in order. A matching question's right column is shuffled in every set and printed with letters (before, it printed in stored order, which is the answer). The answer key is a separate PDF: each question's letter as printed, matching as "1-C, 2-A", "—" for written answers and multiple-response (one stored id cannot show every right answer). Not built: two columns, an OMR answer sheet (Could), the school logo (no upload yet) — in TODO.
* **Module decision (P7):** the exams and homework modules import `performance` for grades, so the score read model, weights, behaviour and report cards live in a new `results` module that reads exams, homework and attendance through their services (no circular imports). `performance` keeps the grading scale.

## 9. Database schema

The target PostgreSQL schema has **95 tables**: 4 kept as they are, 11 changed and 80 new. 9 legacy tables are dropped after migration (`organization_teacher_subjects` stays, P2-03). Chat stays in MongoDB.

Every column, type, index and enum is in the companion file `instructor-schema-v1.dbml`. Paste it into dbdiagram.io to see the ER diagram. The tables below give each table's purpose and the columns that matter for design.

**Conventions:**

- **Base columns:** `id uuid` primary key; `created_at`, `updated_at` (`timestamptz`); `created_by`, `updated_by`. The existing base entity's `is_active` and `*_user_name` columns are kept for compatibility.
- **Tenant tables** have `organization_id` (not null), and it is the first column of every composite index.
- **Money** is `numeric(10,2)` BDT. **Marks** are `numeric(6,2)`. **Percentages** are `numeric(5,2)`.
- **Enums** are PostgreSQL enums. Status columns that will grow use `varchar` with a check constraint.
- **Partitioned tables** (monthly, by date) are marked *(partitioned)*. Their primary key is `(id, date column)`.

### 9.1 Tenancy and billing

| Table | Status | Purpose and key columns |
| --- | --- | --- |
| organizations | Changed | + `workspace_type` (ACADEMIC/IELTS), `kind` (SCHOOL/COACHING/IELTS\_CENTRE/SOLO), `timezone`, `default_locale`, `level_labels` |
| branches | New | Campus; `geo_lat`, `geo_lng`, `checkin_radius_m`, hidden `is_default` |
| org\_settings | New | One row per org: attendance method, selfie, class attendance mode, weekly off days, entry times, guardian SMS switches, homework policy, thresholds |
| subscription\_plans | Changed | + `workspace_type`; features and limits use the namespaced keys (8.3) |
| account\_subscriptions | New | Org ↔ plan, `price_due` computed on the server, status, dates. Replaces `teacher_subscriptions` |
| feature\_overrides | New | Per-org feature or limit override with `expires_at` |
| payments | Changed | + `organization_id`, `user_id`, `subscription_id`, `purpose`; amount set only by the server. Absorbs `payment_history` |
| usage\_counters, usage\_cost\_rates | New (P12) | Metered use per organisation and month (live minutes, recordings, replays); cost per unit for the admin report |

### 9.2 Identity and audit

| Table | Status | Purpose and key columns |
| --- | --- | --- |
| users | Changed | + `locale`, `avatar_file_id`, `token_version`; `refresh_token` moves out; `personal_teacher_enabled` dropped |
| user\_devices | New | Platform, FCM token, app version |
| refresh\_tokens | New | Hashed rotating tokens per device (mobile) |
| organization\_members | Changed | + `branch_id` (the branch of a BRANCH\_MANAGER, P12), `employee_code` (for ZKTeco mapping); role + `BRANCH_MANAGER` |
| organization\_invitations | Existing | — |
| teacher\_role\_requests | Existing | — |
| audit\_logs | New | Append-only: actor, action, entity, before/after, reason |

### 9.3 Academic structure

| Table | Status | Purpose and key columns |
| --- | --- | --- |
| academic\_sessions | New | Name, dates, ACTIVE/CLOSED, `is_default` |
| terms | New | Session terms (অর্ধ বার্ষিক, বার্ষিক…) |
| classes | Changed | Reused across sessions; + `branch_id`, `curriculum_level` (links textbook chapters) |
| sections | New | `class_id` + `session_id`, shift, room, `class_teacher_id`, entry time override |
| subjects | Changed | Adds `credit_hours` (nullable, used by Tertiary later) |
| class\_subjects | Changed | + `full_marks` |
| course\_offerings, offering\_teachers, offering\_enrolments | New | Subject class (section + subject + session, optional term), its teachers, and the students of optional subjects. Replaces 2 legacy tables (`class_teachers`, `class_subject_teachers`) |
| enrolments | New | Student in a section for a session, roll no, status; unique per (session, class, student). Replaces `class_students` |
| guardians | New | Up to 2 per student: name, relation, phone, primary |

**Guardians (built P2-05, FND-09/10).** A student's guardians are edited through any of their enrolments (`GET/PUT /enrolments/:id/guardians`, saved as a whole), so an invited student who has not signed up yet can have guardians too (`guardians.enrolment_id`, `student_id` null); `EnrolmentsService.claimInvitation` hands them to the student in the same transaction (if the student already has guardians in that organisation, theirs stay and the invitation's are soft-deleted). Owners, admins, assistants and teachers who teach the enrolment's class may read and change them; removed guardians are kept (`deleted_at`, `deleted_by`) and every change is audited. SMS language: `guardians.sms_locale` (per student) → `org_settings.sms_locale` → `organizations.default_locale`; senders use `GuardiansService.contactsForStudent()`, which returns each guardian with that language.

**Student CSV import (built P2-05, FND-04).** From a class: `POST /classes/:classId/students/import/preview` checks every row without saving (name, phone or email, section of that class, roll number unique in the section, up to 2 guardians; one section per class per session; staff accounts refused) and `POST …/import` checks again and saves the rows that pass through `EnrolmentsService.enrol` and `GuardiansService.replace`. Students without an account become INVITED enrolments with `invited_name`. A student who already has guardians keeps them (warning `GUARDIANS_KEPT`). Invitations are sent only when the importer ticks it: email when the row has one, otherwise SMS (organisation credits, `org_settings.sms_locale`), both through the outbox. The plan limit `max_students` (students in open sessions; an account counts once, each invitation counts) refuses the whole import with `PLAN_LIMIT_REACHED`; it is in the plan catalogue with no preset value (0/unset = unlimited) until the platform admin sets it. Each import writes one `student.import` audit row with counts. At most 500 rows per import.

**Subject classes are the core teaching unit (decided 23 Oct, FND-19).**

A `course_offering` is section + subject + session, with an optional term. Every epic links to it: `class_attendance.offering_id`, `homework_targets`, `exams.offering_id`, `offline_exams`, `behaviour_ratings`, `syllabus_progress`, `lesson_logs`, `routine_slots`, `resource_shares` and the group chat.

Who takes an offering:

- **WHOLE\_SECTION** (default): every active enrolment in the section.
- **SELECTED**: only the rows in `offering_enrolments`. Used for religion subjects and electives today, and for Tertiary course registration later.

Rosters come from one service, `OfferingRoster.students(offeringId)`, so no module repeats this rule.

**Built in P2-03 part 1 (decided):**

- **Sessions:** every organisation has one default session, created on first use as this calendar year in its time zone (1 Jan – 31 Dec). Several sessions can be ACTIVE. The default session cannot be closed (make another default first). A closed session refuses changes to its sections, subject classes and terms; only the Owner reopens it (`assertSessionOpen` is for later epics too).
- **Roles:** staff read; Owner, Admin and Assistant change sections, subject classes, their teachers and students (as classes today); Owner and Admin manage sessions and terms.
- **Class teacher (owner decision):** one per section (`sections.class_teacher_id`), a teacher may be class teacher of several sections. Organisations switch class teachers on or off in `org_settings.class_teacher_enabled` (on for schools and coaching centres, off for solo teachers); switching off keeps the saved class teachers. Everyone else teaching in a section is a teacher of its subject classes; all teachers of a subject class are equal (no role column).
- **`organization_teacher_subjects` stays:** it lists what a teacher can teach in the organisation, not a class assignment, so it is not merged into `offering_teachers` and is not dropped.
- **Students (part 2a, decided):** `enrolments` is the class roster. The class screens write it through `EnrolmentsService` (academics module, the only writer); `class_students` was dropped in the contract step (below). "In the class" means an ACTIVE enrolment in a session that is not closed, or in the exam's own session for exam access (`enrolment-queries.ts`, shared by classes, exams, dashboard, discussions and the workspace picker). A student added from the class screens goes to the class's first section of the default session. Class responses keep the `classStudents` shape (JOINED/PENDING/INVITED) plus `section`.
- **No hard deletes of students (owner decision):** removing a student (any status) marks the enrolment LEFT with `left_at` and who removed them; adding them back in the same session reuses that row. Accepting an invitation when the student already has a row in that session (pending or LEFT) reuses their row and marks the invitation LEFT.
- **Section enrolment endpoints (for P2-05):** `POST /sections/:id/enrolments` (student, phone or email; an unknown contact becomes an INVITED row and nothing is sent until the outbox exists, P2-08) and `PATCH /enrolments/:id` (move to another section of the same class and session, roll number, LEFT).
- **Teacher access (part 2b, decided):** a teacher teaches in a class when they teach one of its subject classes (`offering_teachers`) or are the class teacher of one of its sections while the organisation uses class teachers; they teach a subject when they teach its subject class in one of the class's sections. Only sections in sessions that are not closed count (`teacher-queries.ts`). This drives a teacher's class list, opening and managing a class, creating tests (class-wide for a class teacher; per subject only for that subject's teachers), the test wizard's subject list and subject discussions. Compared with before, class teachers without a subject and section class teachers now get access (before, only `class_subject_teachers` did).
- **Who sees which subject (owner decision, 17 Dec 2026):** a subject teacher sees only the subjects they teach in a section; the section's class teacher (while the organisation uses class teachers) sees every subject of that section, read-only; owners, admins and assistants see everything. `SectionsService.offeringIdsVisibleTo` (taught subject classes plus every subject class of the caller's class-teacher sections in open sessions) drives the lists and detail views of homework, paper exams, behaviour and resources; changing anything (editing or cancelling homework, marking, publishing scores, reviewing plagiarism, marks, behaviour ratings) still needs a taught subject class, so a class teacher gets 403 `HOMEWORK_READ_ONLY`, `OFFLINE_EXAM_NOT_ALLOWED`, `RESULTS_NOT_ALLOWED` or `RESOURCE_NOT_YOURS`. Responses say what the caller may do: homework `can_edit`, `MatchView.can_review`, paper subject classes `can_edit` (`GET /offline-exams/subject-classes?scope=visible`), behaviour grid `can_edit`. Scores: a teacher who is not the section's class teacher gets `view: OWN_SUBJECTS` — only their subjects, no overall score, grade, position, at-risk or term trend, because those mix in subjects they do not teach; everyone else gets `view: FULL`. Report cards hold every subject, so only managers and the class teacher make them (`ScoresService.fullSection`, 404 otherwise; `GET /scores/sections?full=true` lists those sections). With class teachers switched off, only managers see whole sections. Online tests (part 2): the class teacher of a section a test reaches (its subject class's section, or its class's sections in its session) reads the test and its results, limited to that section's students (`ExamReadAccessService`): `GET /exams`, `/exams/class/:id`, `/exams/:id`, `/exams/grading/list`, `/exams/grading/:id`, its roster and one submission, each with `view_only`. Grading, publishing, editing, enabling and live monitoring stay with the teacher who made it (owners and admins as before); a subject teacher still sees only the tests they made (owner decision). Not changed: subject discussions (class-wide, see TODO).
- **Teacher assignment (part 3b):** Organisation → Assignments works on subject classes: step 1 adds a subject to a class (class subjects; `LegacyClassSyncSubscriber` gives it a subject class in every section of open sessions), step 2 picks class → section (or all sections of the class) → subject → teacher and sets the subject class's teachers (`PUT /offerings/:id/teachers`), step 3 lists every section's subject classes and teachers for a session (`GET /sections`, `GET /offerings`, organisation-wide). A new class still gets section "A" in the default session, and new exams the default session, through `AcademicDefaultsSubscriber`.
- **Completed in P2-03 (decided):** the contract step dropped `class_students`, `class_teachers` and `class_subject_teachers` (migration `DropLegacyClassTables`: it stops if a class student has no enrolment, and logs the teacher links), with the class-level teacher endpoints and the legacy sync; `AcademicDefaultsSubscriber` keeps only the defaults above. A test can target one subject class (`exams.offering_id`, chosen in the wizard as "Section and subject"): only that subject class's students see and take it, and only its teachers (or the owner or an admin) create it. A closed session's tests cannot be edited, switched on or off, deleted, graded or published (`assertExamSessionOpen`); they stay viewable. A class with any student records (even students who left) cannot be deleted.
- **Academic setup wizard (P2-04, FND-02, decided):** schools and coaching centres only (a solo teacher gets level names only). Owners and admins open `/organization/setup`: names and language, session, classes and subjects, sections (the class screens' own section card), then a summary. Every step saves through the existing endpoints, so it can be left and resumed; `GET /setup` returns progress (default session, each class with its subject and section counts) and `POST /setup/complete` sets `org_settings.setup_completed_at` once every class has a section in the default session. Until then the organisation overview shows a banner (no redirect, owner decision). Organisations that had classes before were marked as set up by the migration.
- **Promotion (P2-04, FND-05, decided):** `POST /sections/:id/promotions` (Owner/Admin) moves chosen ACTIVE students to a section of another, open session (any class), in one transaction. The new enrolment is ACTIVE with no roll number and no optional-subject picks; the old one becomes `PROMOTED` (with `left_at`) and stays listed under "show students who left". Students already in the target class for that session are skipped and reported, so a second run changes nothing. The old session may be closed. A promoted student keeps that class's tests of that session (owner decision, option A): the exam-audience rules (`activeEnrolmentCondition` with a session, the subject-class roster for tests, `inOfferingRosterCondition`) accept `ACTIVE` or `PROMOTED`, eligibility and the per-class list accept `wasPromotedOutOfClass`, and the student's test lists add `promotedFromExamClassCondition`. Class rosters, counts and "in the class now" stay ACTIVE only.
- **Screens (part 3a):** `/sessions` (sidebar for school owners and admins, and for solo teachers — only when personal teaching is on, from the `personal_teacher` session cookie): sessions with dates, status and default, add/edit in a drawer, make default, close (confirmed; not the default) and reopen (owner only), and each session's terms. The organisation overview has a Settings card with the class-teacher switch. Every class page has a Sections tab for staff (school and solo classes): sections of a chosen session with shift, room, class teacher (only while class teachers are on) and student count; a section opens a drawer with its students (add by phone or email, change section or roll, mark as left, show students who left) and its subject classes (teachers, whole section or selected students, add or remove a class subject). Owners, admins, assistants and solo teachers change them; other teachers read; closed sessions are read-only. The Students tab shows each student's section and filters by section.

**Tertiary-ready.** These parts are reserved now and stay switched off:

- `workspace_type` TERTIARY and `org_kind` COLLEGE/UNIVERSITY
- `subjects.credit_hours`
- `course_offerings.term_id` (semester offerings)
- `report_cards.type` (TRANSCRIPT)

Departments, programmes, prerequisites, credit-weighted CGPA and registration windows come in the Tertiary version and add tables without changing these.

### 9.4 Attendance

| Table | Status | Purpose and key columns |
| --- | --- | --- |
| attendance\_devices | New | ZKTeco device, `api_key_hash`, heartbeat |
| device\_user\_maps | New | Device user id ↔ student or teacher |
| attendance\_punches | New *(partitioned)* | ZKTeco or app punch; GPS, accuracy, `selfie_file_id`, suspicious flag |
| daily\_attendance | New *(partitioned)* | One row per person per day: status, check-in/out, late minutes; unique (org, person, date) |
| class\_attendance | New | One roll call per section + subject + date (+ routine slot); `locked_at` |
| class\_attendance\_records | New *(partitioned)* | Status per student per roll call |
| class\_attendance\_photos | New | Up to 3 proof photos |
| leave\_requests | **Built P3-06** | Dates, reason, file, PENDING/APPROVED/REJECTED/CANCELLED, who applied, approver, comment |
| attendance\_corrections | New | Old/new status, reason, who corrected |

**Built in P3-01:** attendance settings live in `org_settings` (owned by `organizations`; the `attendance` module validates them: one method, a confirmation (409 `ATTENDANCE_METHOD_CHANGE_CONFIRM`) to switch it while a session covers today, SOLO orgs class attendance only). Daily presence methods are Off / Web / ZKTeco / App; only Off and **Web** (website check-in, owner decision 2 Nov 2026) can be chosen until ZKTeco and the app are built. `holidays` is owned by the `calendar` module, which exports `HolidaysService.closedDays(orgId, from, to)` (weekly off days + active holidays) for the P3-04 resolver and 11:59 PM job.

**Class-based design (decided 5 Nov 2026, spec Epic 1 "Design"; plan P3-02 to P3-07).** This changes the tables above as follows; each package adds its own migration and updates `schema.dbml`.

- **Sessions, not days.** `class_attendance` becomes one row per class session: a section meeting on a date from a schedule slot (`routine_slots`, owned by `calendar`, with `offering_id` null for a whole-section class). Sessions are created from the schedules by the worker, not by a teacher; a cancelled session (ATT-19) keeps its row with a status.
- **Records.** `class_attendance_records` holds one row per student or teacher per session: status (PRESENT, LATE, ABSENT, LEAVE), `checked_in_at` (server time), minutes late, source (SELF, IMPORT, CORRECTION), and for in-person check-ins the distance, accuracy and a `flagged` reason. Corrections go to `attendance_corrections` (ATT-12).
- **Branches.** `branches` (pin, `checkin_radius_m`) is built in P3-02 with a hidden default branch per organisation; `sections.branch_id` (not `classes.branch_id`: a coaching course runs batches at several branches).
- **Per-section settings** (class type, attendance mode, grace override) live in a table owned by `attendance` keyed by `section_id`, since `sections` belongs to `academic`.
- **Days.** `daily_attendance` was planned as the per-person-per-day summary for the end-of-day absence SMS and reports. Not built: P3-04 works out "absent all day" from the class records, and P3-07 measured the reports fast enough without it (see "Built in P3-07").
- **Later.** `attendance_devices`, `device_user_maps` and `attendance_punches` wait for ZKTeco gate presence; `class_attendance_photos` waits for ATT-08.
- **P3-01's settings:** `org_settings.attendance_method`, `selfie_required`, `student_entry_time`, `teacher_entry_time` and `class_attendance_mode` are replaced in P3-02 by the per-section mode, schedules and an organisation grace period (`weekly_off_days`, `guardian_sms`, `repeat_absence_days` and `holidays` stay). No organisation has used them yet (all OFF on beta, 2 Nov). **Expand → contract (owner, 5 Nov):** P3-02 stopped reading and writing them; after the P3-02 release (#166) migration `1756220000000-DropP301PresenceSettings` dropped the five columns and the `attendance_method` / `class_attendance_mode` types (owner approval 6 Nov: production does not use attendance yet; all values on beta were the defaults).

**Built in P3-02 part 1 (branches, ATT-15, ATT-01):** `branches` is owned by `organizations` (`BranchesService`: storage, and `defaultBranch()`, which creates the hidden main branch on first use with an insert that ignores the conflict on `UQ_branches_default`; the migration created one for every existing organisation). The `attendance` module owns the rules (`AttendanceBranchesService`): names unique per organisation (case-insensitive), a pin is both coordinates or none, radius 25–1000 m (a new branch takes the main branch's radius), the main branch is never removed and may stay unnamed ("Main branch" on the web), a branch used by sections of an open session cannot be removed (409 `ATTENDANCE_BRANCH_IN_USE`; sections of closed sessions keep pointing at it), removal is a soft delete, and a SOLO workspace has only the main branch. `sections.branch_id` (owned by `academic`; null = the main branch) is counted through `SectionsService.countOpenSectionsByBranch()`. `org_settings.late_grace_minutes` (0–60, default 10) is the organisation grace period. API (`attendance` feature; staff read, OWNER/ADMIN change): `GET/POST /attendance/branches`, `PATCH/DELETE /attendance/branches/:id`; `GET/PATCH /attendance/settings` now holds `late_grace_minutes`, `weekly_off_days`, `guardian_sms` and `repeat_absence_days`. Audit: `branch.create`, `branch.update`, `branch.remove`. **Web:** Settings → Attendance has a "Check-in location" card (the main branch's pin and radius while there is one location, otherwise a summary and a link) and the grace period; Branches (`/attendance-branches`, OWNER/ADMIN in the organisation menu). Pins are set without a map: paste a Google Maps link (parsed in the browser, `utils/attendance/location.ts`), use the device's location, or type coordinates, then check the pin on Google Maps.

**Built in P3-02 part 2 (class setup and schedules, ATT-16):** `section_attendance_settings` (owned by `attendance`; class type IN_PERSON/ONLINE, mode SELF_CHECKIN/PAPER_REGISTER, own grace 0–60 or null for the organisation's; no row = defaults) and `routine_slots` (owned by `calendar`; `RoutineSlotsService` holds the rules: real times, start before end on one day, no overlap within a section, a slot's optional teacher never in two overlapping slots of the session (409 `SCHEDULE_TEACHER_CLASH`), at most 70 slots, `SCHEDULE_TOO_MANY`). A section's schedule is saved as a whole: unchanged slots keep their row and id, the rest are soft-removed (`is_active` '0', `removed_at`, `removed_by`), so class sessions made from a slot (P3-03) keep their history; writes take a per-organisation advisory lock so two edits cannot together create a clash. `SectionSetupService` (attendance) ties it together through `SectionsService` (`listWithClasses`, `sectionIdsTaughtBy`, `setBranch`) and `BranchesService`. **Who:** OWNER/ADMIN/ASSISTANT set up every section, move sections between branches and apply a schedule to many sections; a TEACHER sets up the sections where they teach a subject class or are class teacher; closed sessions are read-only. **Copy and apply:** copy takes another section's slots of the same session without teachers; apply replaces the slots of every other section of the source's class or shift (one transaction, `dry_run` preview first), optionally with class type, mode and grace, never the branch. API (`attendance` feature): `GET /attendance/setup?session_id=`, `PATCH /attendance/setup/sections/:id`, `PUT /attendance/setup/sections/:id/slots`, `POST /attendance/setup/sections/:id/copy`, `POST /attendance/setup/apply`. Errors may carry `details` (the bad slot's index, the clashing section); the global error filter now passes `details` through with `code`. Audit: `section_attendance.update`, `schedule.update` (slots before and after, `source` grid / copy / apply / import). **Web:** Class setup (`/attendance-setup`, every staff role and solo teachers): one row per section with its schedule, branch (when there are several), class type, mode and "Late after"; a drawer edits the schedule one line per time (days ticked, start, end, optional teacher) with "copy from"; "Apply to…" previews and applies to the class or shift.

**Built in P3-02 part 3 (schedule CSV import, ATT-16):** the browser reads the CSV (`utils/attendance/scheduleImport.ts`: columns `class, section, days, start, end` and optional `class_type, mode, grace, branch`, English and Bangla header spellings) and sends the rows as JSON, like the student import. `ScheduleImportService` (attendance) checks every row (`POST /attendance/setup/import/preview`: class and section by name in the session, days in English or Bangla or ISO numbers, 24-hour or AM/PM times with Bangla or Latin digits, overlaps between lines of a section, conflicting settings between lines, the 30-slot limit, branch names, the caller's sections) and returns each row's problems (codes in `IMPORT_ISSUES`) and what each section gets. `POST /attendance/setup/import` runs only when no row has a problem (400 `ATTENDANCE_SCHEDULE_IMPORT_INVALID` otherwise), in one transaction: each section in the file gets exactly its listed times through `RoutineSlotsService.replace`, so the same file twice changes nothing; a teacher on an existing slot with the same day and times is kept; other sections are untouched. Empty settings cells leave a setting unchanged; `grace` "default" sets the organisation's period; `branch` takes a branch name or "main" (owners, admins and assistants only). Audit rows use `source: 'import'`. **Web:** "Import CSV" on Class setup opens a drawer with the template, the per-row check and the import button.

**Built in P3-03 part 1 (class sessions and web self check-in, ATT-04, 06, 11):** migration `1756230000000-ClassAttendance` creates `class_attendance` (one row per class session: `routine_slot_id` + `date` unique, `starts_at`/`ends_at` as instants, status SCHEDULED; P3-04 adds CLOSED and CANCELLED), `class_attendance_records` (one row per person per session: `person_type` STUDENT/TEACHER, status PRESENT/LATE/ABSENT/LEAVE, server `checked_in_at`, `late_minutes`, source SELF/AUTO_ABSENT/IMPORT/CORRECTION, and for in-person check-ins the position, `distance_m`, `accuracy_m` and a `flag`) and `attendance_corrections` (ATT-12). All are owned by `attendance`; a session row is made on the first check-in (or correction) of a slot and date, with an insert that ignores the conflict, so a worker can later make the rest. `ClassSessionsService` holds the shared reads (each section's class type, mode, grace period, branch and whether its session is open). `CheckInService` holds the rules: the window opens 15 minutes before the start and closes at the end time; Late after start + grace (the section's own, else the organisation's), with whole minutes since the start; the server's clock (`AttendanceClock`) in the organisation's time zone; no check-in on a weekly off day or holiday (`HolidaysService.closedDays`), in a paper-register section, or before the in-person branch has a pin; in-person check-ins need a position with an accuracy of 100 m or better inside the branch radius (else 400 with the distance or accuracy); online classes take check-ins from anywhere; one record per person per session (unique key, insert-or-ignore, 409 `ATTENDANCE_CHECKIN_ALREADY`). Odd check-ins are saved with a flag: `EDGE_ACCURACY` (accuracy worse than 50 m and the reported circle reaches outside the radius) or `IMPOSSIBLE_JUMP` (faster than 100 km/h, and over 2 km, from the person's previous in-person check-in in the last 12 hours). **Who:** students check in to the slots of the sections they are ACTIVE in (open sessions; also a solo teacher's students through their enrolment); staff of an organisation check in as TEACHER to slots that name them and to unnamed slots of sections they teach (subject class or class teacher); a solo teacher's own workspace has no teacher check-in. API (`attendance` feature, anyone in the workspace): `GET /attendance/me/today`, `POST /attendance/check-in` (`slot_id`, and `latitude`, `longitude`, `accuracy_m` for in-person classes). The position is stored but never returned. 

**Built in P3-03 part 2 ("My attendance", ATT-18, ATT-04 on the web):** `GET /attendance/me/calendar?month=YYYY-MM` (`MyAttendanceService`, anyone in the workspace, only the caller's own records) returns every day of the month with its closed-day reason and the caller's classes, each with a calendar status: UPCOMING, OPEN, PRESENT, LATE, ABSENT, LEAVE, CLOSED_DAY or NOT_RECORDED. A class counts only from the day its slot was added and, for a student, the day they joined the section. A class whose check-in has closed with no record shows as ABSENT; P3-04 saves that Absent when check-in closes, so the calendar does not change then. A paper-register class without its register shows as NOT_RECORDED, never Absent. Records of slots removed since still show. Counts are per class; the attendance % is (present + late) / (present + late + absent), whole percent, with leave not held against anyone. **Web:** "My attendance" (`/my-attendance`, students in the Platform menu and every staff role in the Organization menu, `attendance` feature) shows today's classes with a "Check in" button while a class is open. In-person classes ask the browser for a high-accuracy position, with no cached position. The server's error codes are explained on the row ("You are 340 m away…"), and the list is re-read every minute. Below it is the month calendar, Saturday first: one mark per class with the agreed colour and a letter (P/L/A/LV/H in English, উ/দে/অ/ছু/ব in Bangla), a legend, the counts and the %. 

**Built in P3-03 part 3 (class view and corrections, ATT-07, ATT-12, ATT-11):** `SectionAttendanceService` (attendance).
- `GET /attendance/sessions?date=` lists the classes of a school date (default today) with student counts: present, late, absent, leave, not in yet, and flagged.
- `GET /attendance/sessions/:slotId/:date` returns one class: every ACTIVE student of the section who had joined by that date, plus the slot's named teacher and anyone who checked in as a teacher. Each person has a status (the same computed statuses as "My attendance"), their record without the position, and their corrections.
- `PUT /attendance/sessions/:slotId/:date/records/:personId` corrects a status. It takes `status` (PRESENT, LATE with optional `late_minutes`, or ABSENT; LEAVE comes only from leave requests, P3-06) and a `reason` of 3–500 characters, and returns the class.
- **How a correction is saved:** under a row lock it updates the record, or creates it with source CORRECTION when nobody checked in, making the session row if needed. A self check-in keeps its check-in time, distance and accuracy. It adds an `attendance_corrections` row (old status null when there was no record) and an audit row `attendance.correct` (area "Attendance"; before/after status and minutes late, with the reason).
- **Refused corrections:** before the class starts (409 `ATTENDANCE_CORRECTION_NOT_STARTED`), on a closed day (409 `…_CLOSED_DAY`), and with no change (400 `…_NO_CHANGE`).
- **Who:** owners, admins and assistants see and correct every class of open sessions, including teachers' records. A teacher sees the classes of the sections they teach and the slots that name them, and corrects students only (403 `…_TEACHER_RECORD`). Students get 403. Another organisation's class or a person outside the class is 404.
- **Web:** "Class attendance" (`/attendance`) is in the Organization menu for every staff role and in a solo teacher's own workspace. It shows a date picker (today or earlier) and a table of the day's classes with time, teacher, check-in state and count badges. "View and correct" opens a drawer listing each person with their mark (colour and letter), check-in time, minutes late, distance and accuracy, any flag, and their corrections ("No check-in → Present by …, reason"). The **Correct** form takes the new status, minutes late for Late, and a reason.

**Built in P3-04 part 1 (closing job and class cancellation, ATT-10, ATT-19):** migration `1756240000000-ClassSessionCloseCancel` adds `closed_at`, `cancelled_at`, `cancelled_by` and `cancel_note` to `class_attendance`.
- **Closing job** (`attendance.close-sessions` on the new `attendance` queue, every 5 minutes, `SessionClosingService`): for every organisation with active slots and the `attendance` feature, every class from 7 days ago to today whose check-in has closed and that is still SCHEDULED gets an Absent record (source AUTO_ABSENT) for each ACTIVE student of the section without one, and for the slot's named teacher in an organisation (not in a solo workspace); the session becomes CLOSED. One transaction per session under a row lock, with insert-or-ignore on (session, person), so running twice (or two at once) saves nothing twice and check-ins and corrections are kept. Looking 7 days back catches up after the worker was down. Skipped: weekly off days and holidays, cancelled classes, paper-register sections (P3-05 imports them), closed academic sessions, slots added after the class started, and students who joined after it started. The same rule (`countsFor`: the slot and the enrolment existed when the class started) now decides what "My attendance" and the class view show, so saving the Absent changes nothing on screen. Each run that closes something adds an audit row `attendance.auto_absent` (system, with the counts and dates).
- **Cancel one class** (ATT-19): `POST /attendance/sessions/:slotId/:date/cancel` (`note` up to 300 characters, optional) and `POST …/restore`. Who: whoever may see the class (the section's teachers, the slot's named teacher, owners, admins and assistants). When: today or up to 60 days ahead, before the class ends, on a school day (409 `ATTENDANCE_CANCEL_PAST`, `…_TOO_FAR`, `…_ENDED`, `…_CLOSED_DAY`, `…_ALREADY`; restore 409 `…_NOT_CANCELLED` or `…_ENDED`). The session row is made if needed and kept with status CANCELLED, who, when and the note; check-ins already made stay. A cancelled class takes no check-in (409 `ATTENDANCE_CHECKIN_CANCELLED`, `blocked: CANCELLED` on "Today"), is not closed, shows as CANCELLED (striped) and is not counted; it cannot be corrected (409 `…_CORRECTION_CANCELLED`). The section's students get an in-app notice (`attendance.class_cancelled` / `attendance.class_restored`, through the outbox in the same transaction). Audit: `attendance.cancel`, `attendance.restore`. The class view returns `cancelled` (who, when, note), `can_cancel` and `can_restore`.
- **Correction limit (decided in P3-04):** teachers correct classes of the last 7 days (409 `ATTENDANCE_CORRECTION_TOO_OLD`; `can_correct` false); owners, admins and assistants have no limit while the academic session is open.
- **Templates:** variables ending in `_on` are school dates (`YYYY-MM-DD`), shown as day and month in the recipient's language.

**Built in P3-04 part 2 (guardian SMS and the repeated-absence alert, ATT-06, ATT-10, ATT-14):** `AttendanceAlertsService` (attendance); no migration. Every message goes through the outbox (credits, "Not sent — no credit" and the message log are the dispatcher's), to the student's live guardians (`GuardiansService.contactsForStudent`: removed guardians left out) in each guardian's SMS language (the student's, else the organisation's `sms_locale`). The `guardian_sms` switches turn the Late and Absent SMS on or off.
- **Late, at once:** a student's late self check-in queues an SMS per guardian in the check-in's transaction (`attendance.late`), once per student per day (dedupe `attendance.late:{student}:{date}:{guardian}`), even with two late classes. Corrections to Late send nothing.
- **Absent, once a day:** `attendance.end-of-day` (every 5 minutes) works on a school day from 23:59 in the organisation's time zone, and, after a worker outage, until 08:00 the next morning (later the day's SMS are dropped, so families never get yesterday's news at noon). It first closes that day's classes (the closing job), then sends one SMS per guardian (`attendance.absent`, dedupe per student, date and guardian) for each student with an Absent and no Present, Late or Leave that day, in classes that were not cancelled. A student with a paper-register class that day gets none (the register is not in yet, P3-05). Closed days and cancelled classes have no Absent, so they never count.
- **Repeated absence (ATT-14):** in the same run, for each student absent all day, the school days in a row (days with a class for them) on which they missed every class are counted back from that day; at `repeat_absence_days` or more (default 3), an in-app alert (`attendance.repeat_absence`, link to Class attendance) goes to the section's class teacher (while class teachers are on), else its subject-class teachers, else the teacher named on its slot, else the organisation's owners; once per streak (dedupe on the streak's first day). A class attended ends the streak.
- **Templates (bn + en):** Late "Rahim (Class 8 A) checked in late at 7 Nov 2026, 16:24. {organisation}", Absent "Rahim (Class 8 A) was absent from class on 7 Nov. {organisation}", and the in-app alert.

**Built in P3-04 part 3 (screens):** Class attendance (`/attendance`) lets you pick a date up to 60 days ahead. A cancelled class shows "Cancelled" in the list. Its drawer has "Cancel this class", which opens a short form with an optional note for students, and "Restore the class". The drawer shows who cancelled the class, when, and the note, and why corrections are closed (not started yet, or older than a teacher's 7 days). "My attendance" and the calendar show a cancelled class striped, with the letter C (বা in Bangla), and the legend includes it. The check-in row says the class is cancelled today. The message log has an "Attendance" type: guardian Late and Absent SMS, cancellation notices and repeated-absence alerts. The activity log names `attendance.cancel`, `attendance.restore` and `attendance.auto_absent`. Attendance messages no longer name the "assistant" role (neutral wording, owner rule).

**Built in P3-06 part 1 (leave requests and approvals, ATT-09, ATT-11):** migration `1756250000000-LeaveRequests` creates `leave_requests` (own enums `leave_status`, `leave_person_type`) and adds `class_attendance_records.leave_request_id`. `LeaveService` (attendance) under `/attendance/leave` (`attendance` feature): `GET mine` (the caller's requests and those they applied for, plus `can_apply`, `person_type`, `can_apply_for_others`, `can_approve`), `GET approvals?status=PENDING|DECIDED|ALL`, `GET people?q=` (whom the caller may apply for), `GET :id`, `POST` (`from_date`, `to_date`, `reason` 3–500, optional `file_id` of an upload with purpose `LEAVE`, optional `person_id`), `POST :id/approve` (`note` optional), `POST :id/reject` (`note` required), `POST :id/cancel`. Errors carry `ATTENDANCE_LEAVE_*` codes.
- **Who applies:** students and staff for themselves (a solo teacher's own workspace has no teacher attendance, so no teacher leave there); for a student, their approvers, owners, admins and office staff (ASSISTANT); for a teacher, owners and admins.
- **Who approves:** a student's leave, the class teacher of one of their sections while `class_teacher_enabled`, else the section's subject-class teachers (`SectionsService.followUpTeachers`, as for ATT-14), and always owners and admins (a solo teacher is the owner). A teacher's leave, owners and admins. Nobody decides their own; an owner's own leave is approved at once, and so is a request made by someone who may approve it. A new request goes in-app to the follow-up teachers, else to owners and admins.
- **Dates:** at most 60 days, starting no more than 30 days back and up to 365 ahead, with at least one day that is not a weekly off day or holiday (`school_days` is returned); no overlap with the person's pending or approved leave (409 `ATTENDANCE_LEAVE_OVERLAP`, under an advisory lock per person).
- **Effect on attendance:** the closing job saves LEAVE (source AUTO_ABSENT, `leave_request_id` set) instead of Absent for anyone on approved leave that day; its result and audit count `on_leave`. Approving leave that covers days already closed turns their Absent records into LEAVE (source CORRECTION, linked to the request) with an `attendance_corrections` row each ("Approved leave", by the approver). Present and Late records stay. The end-of-day Absent SMS already ignores a student with a Leave that day, so a day fully on leave sends none. "My attendance", today's classes (`on_leave`) and the class view show a class without a record on a day of approved leave as Leave.
- **Withdrawing:** the person, the applicant or an approver; a pending request at any time, an approved one only before its first day (so no record needs undoing). Status CANCELLED, never deleted.
- **Messages:** `attendance.leave_applied` SMS to the student's guardians when `guardian_sms.leave` is on (organisation credits, dedupe per request and guardian, bn + en); in-app `attendance.leave_requested` to approvers, `attendance.leave_approved` / `attendance.leave_rejected` to the person and the applicant, `attendance.leave_cancelled` to the others involved. Audit: `leave.apply`, `leave.approve` (with `absent_to_leave`), `leave.reject`, `leave.cancel`.

**Built in P3-06 part 2 (screens):** "Leave" (`/leave`, `attendance` feature) in the student menu, for every staff role of an organisation, and in a solo teacher's own workspace. "Apply for leave" opens a drawer: who (yourself, or for staff a student or teacher found by name through `GET /attendance/leave/people`), first and last day (one day when the last is empty; no earlier than 30 days back), reason, and an optional image or PDF uploaded with file purpose `LEAVE`. "My leave" lists requests with their status (Waiting, Approved, Not approved, Withdrawn), the answer and a Withdraw button after a confirmation. "To approve" (approvers only) lists waiting, decided or all requests with the person, class, dates, school days, reason and attachment; Approve takes an optional comment, "Don't approve" requires one. "My attendance" says when today is a day of approved leave and links to Leave; the calendars already show Leave in blue with LV / ছু. All text in English and Bangla.

**Built in P3-05 part 1 (paper register import and the register export, ATT-17, ATT-13):** `PaperRegisterService` (attendance); no migration (records use source `IMPORT`, changes use `attendance_corrections`). API (`attendance` feature) under `/attendance/register`:
- `GET sections`: the sections whose register the caller may download, with their mode.
- `GET sections/:id?month=YYYY-MM`: the month's classes (columns) and each student's marks. This is both the template and the export (ATT-13, "the same format as ATT-17"). The CSV is roll number, name, then one column per class: the date (`2026-11-07`), plus the start time (`2026-11-07 16:00`) when the section has two classes that day. Holidays, weekly off days and cancelled classes are not columns. Future classes of the month are, so a teacher can fill in as they go. A mark is the record's status, else Leave on a day of approved leave, else empty.
- `POST sections/:id/preview` and `POST sections/:id/import` take the file as the browser read it: `header`, `rows[].cells`, and optionally `overwrite_check_ins` and `file_name`. Only paper-register sections take a file (409 `ATTENDANCE_REGISTER_SELF_CHECKIN`); a closed academic session gives 409 `…_SESSION_CLOSED`.
- **The check** (`REGISTER_ISSUES`):
  - Columns: the header must be a date of the month (headers rewritten by a spreadsheet, such as `7/11/2026`, `11/7/2026`, `07-Nov-26`, `7 Nov` or a bare `7`, are read; the register's month tells day from month). It must also be a class day (`NOT_CLASS_DAY`), not a holiday or off day (`CLOSED_DAY` with the reason), not a cancelled class (`CANCELLED`), and a class that has started (`NOT_STARTED`). A second class that day needs its time (`TIME_NEEDED`, `NOT_CLASS_TIME`). One column per class (`DUPLICATE_COLUMN`).
  - Rows: the student is found by roll number (Bangla digits and leading zeros allowed), else by a unique name, among the section's ACTIVE students (`STUDENT_NOT_FOUND`, `…_AMBIGUOUS`, `…_DUPLICATE`, `…_MISSING`). A roll number with a different name only gets a note (`NAME_DIFFERS`).
  - Cells: P, L, A or Leave, in English or Bangla (উ, দে, অ, ছু and the full words), with empty or "-" meaning nothing written (`STATUS_INVALID`). A student who joined after a class has no mark in it (`NOT_JOINED`). A teacher changing a saved mark older than 7 days is refused (`TOO_OLD`, the correction limit); first marks have no limit.
  - A column or row with a problem but no marks is ignored. Anything else makes the file invalid, and the import is refused (400 `ATTENDANCE_REGISTER_INVALID`).
- **Applying** (one transaction, an advisory lock per section, row locks on the records): a new mark saves a record (source IMPORT). A different mark updates the record (source IMPORT, a self check-in keeps its time and position) and adds an `attendance_corrections` row ("Paper register import (file name)", who). The same mark, or an empty cell, changes nothing, so the same file twice changes nothing.
- **Approved leave:** a record saved from approved leave is never changed (`LEAVE_KEPT`). On a day of approved leave, Absent (or Leave) is saved as Leave linked to the request (`ON_LEAVE`); Present and Late are saved as written, as for a check-in.
- **Self check-ins:** a self check-in the file disagrees with is listed (`SELF_CHECKIN`, `summary.check_ins`) and kept, unless the import is sent with `overwrite_check_ins`.
- **Audit:** one `attendance.import` row per import (the section, month, file name, counts and dates written).
- **Guardian SMS:** the end-of-day job holds back a student's Absent SMS only while one of their paper-register classes that day has no mark for them. After an import, `AttendanceAlertsService.releaseHeldAbsences` sends the held-back Absent SMS, and the repeated-absence alert, for the section's students on the days written. The P3-04 rules apply: every class that day missed, the same dedupe keys, the `guardian_sms.absent` switch. It covers only days whose end has come (from 23:59) and at most 3 days back (`PAPER_ABSENT_SMS_DAYS`); an older register still counts but sends nothing. There is no Late SMS for an import, because that SMS is sent "at once".
- **Who:** as for the class view. Owners, admins and assistants can use every section; a teacher the sections they teach and the sections whose slots name them.

**Built in P3-05 part 2 (screens):** "Monthly register" (`/attendance-register`, `attendance` feature) is in the Organization menu for every staff role and in a solo teacher's own workspace.
- **The page:** pick a section (paper-register sections first; the list says each one's mode) and a month (previous and next). The table shows each student's Present, Late, Absent and Leave counts for the month, and the classes held so far with no mark ("No mark yet").
- **Downloads:** "Download template" writes the CSV with empty marks; "Export CSV" writes it with the marks in the user's language (P/L/A/Leave or উ/দে/অ/ছু). Both use the browser's own CSV writer, with a byte-order mark so Excel shows Bangla.
- **"Import CSV"** (paper-register sections only) opens a drawer. Choose the file, and the browser reads it (the same CSV reader as the other imports) and sends it for the check. The drawer then shows:
  - what the import does: new marks, changed marks (kept in the correction trail), already saved, kept;
  - each column's problem (holiday or off day, no class, cancelled…, with "empty, ignored" for columns without marks);
  - each line with its own and its cells' problems and notes ("checked in themselves as Late; the file says Present", "On approved leave: saved as Leave");
  - a box to also replace the self check-ins the file disagrees with.
- The import button counts the marks it will save and stays off while anything has a problem. After an import, the page reloads and a toast gives the counts.
- The register's error codes are explained in their own words (`register.errors`). The activity log names `attendance.import`. All text in English and Bangla.

**Built in P3-07 part 1 (reports API, ATT-13, ATT-11):** `AttendanceReportsService` (attendance); no migration. API (`attendance` feature) under `/attendance/reports`:
- `GET daily?date=&section_id=` is the daily summary per section (default today). Each section with classes that day lists its classes (time, named teacher, check-in state, cancelled, and the class view's counts) and every student with their mark in each class (the class view's statuses, so Leave shows before a record exists and a paper register not in yet shows as not recorded) and their **day**:
  - **Absent:** missed every class held that day. This is the rule of the guardians' Absent SMS.
  - **Late:** late to at least one class. **Present:** otherwise. In both cases `missed` counts the classes they still missed.
  - **Leave:** on leave and at no class.
  - **Waiting:** classes still to come, or a paper register not in yet. A student absent so far stays Absent, with `waiting` above 0.
  - Cancelled classes and closed days never count.
  - The section's counts: students, present, late, absent, leave, waiting, and `missed_some` (present or late but missed a class). The one rule is `dayMark` in `attendance-report.ts`.
- `GET sections/:id/month?month=` is the monthly register. It is P3-05's register view (the same grid as the register CSV; cancelled classes and closed days left out), plus:
  - `days`: the class days, with how many classes each had. The printed register has one column per day.
  - per student: a day mark per day, their counts and `attendance_pct`;
  - the section's counts and %.
- `GET teachers?from=&to=` (owners and admins only, 403 otherwise; at most 31 days, `ATTENDANCE_REPORT_RANGE_*`; default today) lists the teachers with saved records in the period. For each: counts, %, minutes late added up, and the classes that were not on time (late, absent, leave) with the section and time. Cancelled classes are left out. With one day it is the admins' daily summary of late and absent teachers (ATT-11). Absent is counted once the closing job has saved it, when check-in closes.
- **Attendance %:** one formula, `attendancePct` (present + late) ÷ (present + late + absent), whole percent, null with nothing counted. "My attendance", the reports and the Performance read all use it.
- **Performance read:** `AttendanceReportsService.studentAttendance(organizationId, studentIds, from, to)` is exported from `AttendanceModule` for Epic 3 (design §8.11, F3). It returns, per student, `{ counts: { present, late, absent, leave }, attendance_pct }` from the saved class records of the period, with cancelled classes left out. It is one grouped query on `(organization_id, person_id, date)`, and has no access check (the caller checks).
  - It equals "My attendance" for the same period once the closing job has run (≤ 5 minutes after a class).
  - Students with no records get zero counts and null.
- **Who:** sections as on the class view and the register. Owners, admins and assistants see every section; a teacher sees the sections they teach or are named on (another section is 404). Students get 403; they see their own attendance on "My attendance". Another organisation's section is 404.
- **No summary table (decided in P3-07):** reports are worked out from the class records on request. On a realistic month (40 students × 6 classes a day × 26 days = 6,240 records), the e2e test measured the monthly register at 440 ms, the daily summary at 59 ms and the Performance read at 18 ms. `daily_attendance` stays unbuilt (TODO if term-wide reports get slow).

**Built in P3-07 part 2 (screens):** "Attendance reports" (`/attendance-reports`, `attendance` feature) is in the Organization menu for every staff role and in a solo teacher's own workspace. It has three tabs:
- **Daily summary:** a date (default today) and all sections or one. Each section shows its mode, its classes (cancelled ones marked) and its students in groups, most urgent first: absent all day, missed some classes, late, on leave, not in yet, present. Each group has its count and the names ("Rahim (missed 1)").
- **Monthly register:** a section and a month. The grid is students × class days, one cell per day in the calendar colours with its letter (P/L/A/LV, or উ/দে/অ/ছু). A small number shows the classes missed on a day the student came to others. Then each student's Present, Late, Absent and Leave counts and attendance %, and the section's % in the card. "Export CSV (Excel)" writes P3-05's register CSV with a byte-order mark, so Excel keeps Bangla and the file can be imported again.
- **Teachers** (owners and admins of an organisation only; not in a solo workspace): from and to (default today, with "Today" and "This month"). Each teacher's counts, %, minutes late and a table of the classes not on time. CSV with the same columns.
- **Print / Save as PDF:** each tab has a print sheet rendered under `<body>` and shown only when printing. It has the organisation, the title, the section and month (or date or period) and the letter legend, with A4 landscape, the header row repeated on every page, rows never split, and each section of the daily summary kept together. The browser's print writes the PDF, so Bangla is shaped by the browser's fonts. **No PDF or Excel package:** jsPDF does not shape Bangla conjuncts, and a real .xlsx needs a package (TODO).
- All text in English and Bangla, with Bangla digits in Bangla.

**Teacher roll call (ATT-21, 5 Dec 2026).**
- **Data:** `section_attendance_mode` has a third value, `ROLL_CALL`, and records made by it have source `ROLL_CALL` (migration `1756580000000-RollCall`, enum values only).
- **Staff-entered modes** (`isStaffEntered`: paper register and roll call) share these rules:
  - no self check-in (409 `ATTENDANCE_CHECKIN_ROLL_CALL`);
  - the closing job saves no Absent;
  - a student without a mark is `NOT_RECORDED` and holds back their absence SMS.
- **API:** `POST /attendance/sessions/:slotId/:date/roll-call` with `{ marks: [{ student_id, status: PRESENT|ABSENT }] }`.
  - It must cover every student of the class who is not on approved leave (400 `ATTENDANCE_ROLL_CALL_INCOMPLETE` with `missing`/`unknown`). Those on leave are saved as LEAVE.
  - The calling teacher, if they teach the class, is saved as Present.
  - A changed mark updates the record and adds an `attendance_corrections` row ("Roll call changed").
  - It writes the audit row `attendance.roll_call` with the counts, then releases held-back absence SMS for a day that has already ended.
- **When:**
  - teachers from check-in opening until the end of that day;
  - owners, admins and assistants also any past day of an open session;
  - otherwise 409 `ATTENDANCE_ROLL_CALL_NOT_NOW`. A section in another mode gets 409 `ATTENDANCE_ROLL_CALL_NOT_ROLL_CALL`.
- **The class view** adds `can_take_roll_call` and `roll_call_taken`.
- **Web:** Class setup offers "Teacher roll call". The class drawer shows the roll-call panel, and the class list a Roll taken / not taken pill.

### 9.5 Homework

| Table | Status | Purpose and key columns |
| --- | --- | --- |
| homework | New | Title, instructions, type (FILE/TEXT/QUESTIONS/PAPER), marks, due, status, `topic_id` |
| homework\_attachments, homework\_targets, homework\_items | New | Teacher files; sections or students; bank questions |
| homework\_submissions | New | Versioned per student; late flag; `extracted_text` for plagiarism |
| submission\_files | New | Pages in order |
| homework\_scores | New | Raw score, penalty, final, feedback, ratings; unique (homework, student) |

### 9.6 Exams and proctoring

| Table | Status | Purpose and key columns |
| --- | --- | --- |
| exams | Changed | + `session_id`, `term_id`, `is_homework_mode` |
| exam\_question\_sections | Existing | — |
| exam\_questions | Changed | + `question_bank_item_id`, `topic_id` |
| student\_exam\_submissions | Changed | + `effective_deadline`, `shuffle_seed`, `finalize_reason`; proctoring columns move out |
| student\_exam\_answers | Existing | — |
| proctoring\_settings | New | Per exam: level, enabled checks, snapshots, auto-disqualify threshold |
| proctoring\_events | New *(partitioned)* | Every flag with time, severity, snapshot |
| proctoring\_reviews | New | CONFIRM/REINSTATE/RETAKE with reason |
| offline\_exams, offline\_exam\_marks | New | Paper exams and marks per student (PRF-03) |

### 9.7 Question bank and syllabus

| Table | Status | Purpose and key columns |
| --- | --- | --- |
| question\_bank\_items | New | Reusable question; class, subject, topic, difficulty, visibility, source |
| exam\_blueprints | New | Exam pattern rows from the syllabus import |
| textbook\_chapters | New | Platform catalogue: NCTB class + subject + chapter number → Bangla and English titles |
| syllabus\_imports | New | AI import job: files, status, model, tokens, cost, `draft_json`, `edit_rate` |
| syllabi | New | One per session + class + subject; DRAFT/PUBLISHED |
| syllabus\_units, syllabus\_topics | New | Term → unit → topic, with `source_text`, `source_image`, `needs_review` |
| syllabus\_progress | New | Topic status per section |
| lesson\_logs, lesson\_log\_topics | New | What a teacher covered after a class |

In IELTS workspaces the UI calls the syllabus a **course path**, built from each centre's own curriculum. The same tables are used; only the label changes, driven by `organizations.workspace_type`.

### 9.8 Performance and reporting

| Table | Status | Purpose and key columns |
| --- | --- | --- |
| grading\_scales, grading\_bands | New (built P2-06) | Bangladesh default + org-edited bands (pct range → grade, GPA); replaced scales kept inactive |
| score\_weights | New | Exams / homework / attendance / behaviour % per session + class |
| behaviour\_criteria, behaviour\_ratings | New | 1–5 ratings per student per criterion |
| student\_term\_scores | New | Read model: component %, overall, grade, GPA, rank per term (and per subject) |
| report\_cards | New | PDF, remarks, guardian share token (30 days) |

`report_cards` gains `version` and `scores_snapshot` (the frozen term scores). Its unique key becomes (term, student, version).

### 9.9 Communication, resources, calendar

| Table | Status | Purpose and key columns |
| --- | --- | --- |
| chat\_access\_logs | New | Admin opened a chat: who, which, why |
| message\_reports | New | Reported message with context |
| resource\_folders, resources, resource\_shares, resource\_views | New | Library; FILE/VIDEO/LINK; download allowed; views and watch % |
| routine\_slots, routine\_exceptions | New | Weekly routine and one-day changes |
| events, event\_attendees | New | Exams, meetings, activities and who attends |
| holidays | New | Closed days and ranges |
| reminder\_rules | New | Up to 5 offsets with channel, org default or per user |

**Built in P5-04 part 1 (weekly routine, CAL-01, CAL-02):** the routine is built on the section schedules' `routine_slots` rows (no migration): each slot can now name a subject class of its section (`offering_id`), a teaching member and a room (free text, 40 characters, matched without case). `RoutineService` (calendar, new feature key `calendar`, on in the Basic, Premium and Pro presets) adds, changes and removes one slot at a time. **Rules:** a section never has two overlapping slots (400 `SCHEDULE_OVERLAP`); a teacher or room booked in another overlapping slot of an open session is a clash, refused with 409 `ROUTINE_CLASH` and `details.clashes` (kind TEACHER/ROOM, the other slot, its section and times) unless the request sends `confirm_clashes`; the grid then marks the clash on both slots (worked out when read, nothing stored). Back-to-back slots are not a clash. Changing a slot's subject, teacher or room changes the row; a new day or time removes the old row (kept, as in P3-02) and adds a new one, so class sessions keep their history. Class setup's whole-section save (P3-02) now checks teacher clashes only for slots it adds, so a clash confirmed in the routine never blocks it. **Who:** owners, admins and assistants change the routine (open sessions only); every staff member reads it. API (`calendar` feature): `GET /routine?session_id=`, `POST /routine/slots`, `PATCH /routine/slots/:id`, `DELETE /routine/slots/:id` (soft). Audit: `routine.add`, `routine.change`, `routine.remove`. One-day changes come in P5-04 part 3 (below).

**Changed after the Demo School walkthrough (one timetable editor, CAL-01):** the Routine is now the only place where periods are made; Class setup keeps only each section's settings (branch, in person or online, check-in or paper register, "Late after") and shows the section's periods read-only with a link to `/routine?section=<id>`. **Feature:** the routine needs `calendar` or `attendance` (`@RequiresFeature` now takes several keys, any one is enough; the menu item likewise). **Who edits:** owners, admins and assistants every section; a teacher the sections where they teach a subject class or are class teacher (403 `ROUTINE_NOT_ALLOWED` otherwise); `GET /routine` returns `editable_section_ids` and students see only their own sections (no clashes or rooms). **New:** `POST /routine/slots/many` adds one period on several days at once (clashes of all days in one 409, an overlap stops all); `POST /routine/sections/:id/copy` (`from_section_id`) replaces a section's week with another section's of the same session: subjects map to the target's subject class of the same subject, the teacher is that subject class's only teacher when free, rooms are not copied; it returns `{ slots, without_teacher }`, audit `routine.copy`. The schedule CSV import moved to the Routine page (attendance feature). `GET /routine/mine` was removed (the personal calendar and Today cover a person's own classes). `POST /attendance/setup/sections/:id/copy` was removed too (13 Nov): weeks are copied in the Routine (`POST /routine/sections/:id/copy`), whose tests now also cover sessions, tenancy, a teacher's own section, closed sessions and the audit row. `POST /attendance/setup/apply` takes `include_schedule` (default true); the web sends `false`, so "Apply settings to…" copies settings only.

**Built in P5-04 part 3 (one-day changes, CAL-01):** a class can be changed for one date without touching the routine, on its class session row like a cancellation (ATT-19), not in a separate `routine_exceptions` table: every attendance path already uses a saved session's own `starts_at`/`ends_at`. Migration `1756300000000-ClassSessionChanges` adds `substitute_teacher_id`, `changed_at`, `changed_by` and `change_note` to `class_attendance`. `POST /attendance/sessions/:slotId/:date/change` (who may cancel the class may change it) takes new times (both or neither, same date, check-in not yet open, no overlap with the section's other classes that day: 409 `ATTENDANCE_CHANGE_OVERLAP` naming it) and/or a substitute (a teaching member; the routine's own teacher means none) and a note; from today up to 60 days ahead, before check-in opens and while nobody has checked in (409 `ATTENDANCE_CHANGE_STARTED`). The routine's own times and no substitute undo it (`changed_*` cleared). Students, the routine's teacher and the substitute get the in-app notice `attendance.class_changed`; audit `attendance.change`. **Substitutes:** they check in as the teacher that day, see the class in Class attendance for that date and in My attendance, and are marked Absent by the closing job if they don't check in; the routine's teacher is not expected that day (no check-in, not on My attendance, not marked Absent). The class view shows the times of that day, the substitute as the teacher, and `change` (the routine's times, substitute, who, when, note). Moving a class to another date: cancel with a note for now (TODO).


**Built in P5-05 part 1 (events, CAL-03, CAL-06):** migration `1756310000000-Events` creates `events` (type, title, description, start and end as instants, place, `whole_org`, status SCHEDULED/CANCELLED with who and when) and `event_attendees` (one section — its active students — or one person per row). `EventsService` (calendar, `calendar` feature): owners, admins and assistants see and change every event and may invite the whole organisation; teachers add events for sections they teach (open sessions) and any active members, and change their own; everyone sees events they attend (whole organisation, a section they study in or teach, themselves) or made. An event ends after it starts, lasts at most 14 days and is not over when added or moved. Attendees are told in-app (`calendar.event_added`) when an event is added or they are added to it; when the time or place changes, or it is cancelled, within 48 hours of the start (before or after the change) they get `calendar.event_changed` / `calendar.event_cancelled` (CAL-06; SMS for changes is a TODO). Cancelling keeps the row. API: `GET /events?from=&to=` (school dates, at most 62 days), `GET /events/:id`, `POST /events`, `PATCH /events/:id`, `POST /events/:id/cancel`. Audit `event.create`, `event.update`, `event.cancel`. Online exams (Epic 5) and offline exams (PRF-03) are not copied into `events`; the calendar feed (part 2) reads them.

**Built in P5-05 part 2 (calendar feed and subscription link, CAL-07):** a new `calendar-feed` module reads through other modules' services and owns only `calendar_feed_tokens` (migration `1756320000000-CalendarFeedTokens`). `GET /calendar/feed?from=&to=` (school dates, at most 62 days, `calendar` feature) returns one sorted list for the caller: CLASS items from My attendance (so a day's other times, substitutes and cancellations show; status as on My attendance) with the routine's subject, teacher and room (`RoutineService.detailsOf`), EVENT items they attend, EXAM items (students: `StudentExamService.getUpcomingExams`; owners, admins and assistants: every exam of the organisation; teachers: the ones they made, `ExamService.calendarExams`) and HOLIDAY items (weekly off days and holidays). **Subscription link:** `POST /calendar/ical-link` makes a private link (32 random bytes, base64url; only its SHA-256 is stored; the path is shown once; the old link stops), `GET` says whether one is on, `DELETE` turns it off (rows kept). `GET /calendar/ical/:token.ics` needs no sign-in: it rebuilds the person's workspace from the token (member role, or a solo teacher's student through enrolment), checks the `calendar` feature, and returns text/calendar for 30 days back to 90 ahead (no package: `ical.ts`, UTC times, escaped text, lines folded at 75 octets; weekly off days left out; cancelled classes and events as STATUS:CANCELLED). A person who left the organisation, a turned-off link or a plan without the calendar gives 404.

**Changed after the Demo School walkthrough (personal calendar, CAL-07):** the calendar is each person's own; there is no organisation-wide calendar (the Routine is the per-section view). `GET /calendar/me?from=&to=` needs no chosen workspace: it goes through every workspace the person can open (`UserContextService.workspaces`: their teaching workspace, approved organisations, solo teachers' classes they are enrolled in), skips those without `calendar`, runs the workspace feed in each (its own tenant) and marks every item with `workspace: { key, label }`; it returns `workspaces` and the first workspace's `time_zone`. Every feed is now the person's own: owners, admins and assistants get only the events they attend or made (`EventsService.list(…, own)`; the events list itself still shows managers every event) and the exams they made. **Homework:** HOMEWORK items at the due time (`HomeworkService.dueBetween`, with the `homework` feature): a student's published homework set to them (`handed_in` true/false), a staff member's published or scheduled homework that they set or that is for a subject class they teach (`handed_in` null); also in the iCal link ("Due: …").

**One personal calendar link (13 Nov):** migration `1756340000000-PersonalCalendarLinks` makes `calendar_feed_tokens.organization_id` optional; NULL is a personal link (`GET/POST/DELETE /calendar/me/ical-link`, no workspace needed) whose iCal is built from every workspace the person is in that has the calendar (404 when none has; a personal link's holiday UIDs carry the workspace). The web's "Add to Google Calendar" makes this link; per-workspace links (`/calendar/ical-link`) keep working. Reverting the migration refuses while personal links exist. Reminders stay per workspace.

**Web (calendar like Google Calendar):** `/calendar` reads `GET /calendar/me`. Month: one button per day (holidays by name, the routine's classes as a count, events, exams and homework as short chips), and the chosen day's list beside it (below on phones). Week and Day: an hour grid (07:00–18:00, widened to fit), items placed by time and side by side where they overlap, holidays in an "All day" row, a line at the current time; a week's day heading opens that day. Filters by kind, and by workspace when the person has several (items then name their workspace). An event of the workspace the person is in opens the event drawer; anything else opens a details drawer (classes link to the Routine, homework to its page; another workspace's items say to switch to it). Reminders and the iCal link moved into a "Reminders and link" drawer.

**Today (every role's home):** `/today` is where everyone except platform admins lands (sign-in, a workspace switch, `/`; `homeForContext`, the proxy's home route), in a workspace or not, since it reads `GET /calendar/me` for today and the next 7 days: today's items on the hour grid, "Check-in is open" with a link to My attendance when a class's check-in is open, homework due this week (students: not handed in yet), the next events and exams, and for owners and admins a link to the overview. "Today" is the first menu item. A student who has to choose a workspace on a workspace page (Homework, Leave, My attendance, Routine, Calendar) and has only one goes straight into it.

**Built in P5-05 part 4 (reminders, CAL-05):** migration `1756330000000-ReminderRules` creates `reminder_rules` (owned by `calendar-feed`). Per kind (CLASS, EXAM, EVENT) a list of up to 5 reminders, each 5 to 1440 minutes before the start with a channel: IN_APP (push comes with the mobile app) or SMS to the person's own phone on the organisation's credits (FND-13, through the outbox). Owners and admins set the organisation's defaults (`PUT /reminders/defaults/:target`, audit `reminders.defaults_update`); without them every organisation has class 30 minutes, exam and event 60 minutes, in the app — so students' class and exam reminders are on by default. Each person can set their own (`PUT /reminders/mine/:target`; an empty list switches that kind off) or go back to the default (`DELETE`); `GET /reminders` shows both. **Job** `calendar.reminders` (worker, every minute, new `calendar` queue): for each organisation with the `calendar` feature that has active slots, events or exams coming, it finds what starts within the longest reminder time — classes from attendance's `ClassOccurrencesService` (a day's other times and substitutes applied, cancelled classes and closed days left out; the section's active students and that day's teacher), exams (`ExamService.reminderExams`: a class exam's active students not excluded, or the chosen students; public-link exams none) and events (`EventsService.startingBetween`: the attendees) — and sends each reminder whose time falls in the last 3 minutes, once (dedupe key per kind, occurrence, minutes, person and channel), so a late or repeated run sends nothing twice. Notice `calendar.reminder` (in-app and SMS templates).

**Built in P9-01 part 1 (group chat, COM-01, COM-03):** a new `chat` module (feature key `chat`, on in Basic, Premium and Pro) owns the MongoDB collections `group_chats` (one per subject class, made the first time a member lists their chats: `offeringId` unique, `sessionId`, `announcementOnly`, `pinnedIds`), `group_messages` (posts with `parentId` null, comments with the post's id, `replyToId`, `attachments` from the files module with purpose DISCUSSION and the sender as owner, `commentCount`, `lastCommentAt`, soft delete with `deletedAt`/`deletedBy`) and `chat_member_states` (per person and chat: `lastReadAt`, `muted`). **Members** are the subject class's teachers (`offering_teachers`) and students (the offering roster, as homework); owners and admins are not members (audited access comes in part 3). API `/chat/groups` (needs `chat`): the caller's groups in open sessions with unread counts (what others wrote since they last read; sending counts as reading) and the last message, most recent first; one group with its teachers and pinned posts; posts newest first (30 at a time, `before`), a post's comments; send (text up to 4000 characters and/or up to 5 files; `parent_id` for a comment, `reply_to_id` to quote), delete (own, or a teacher anyone's: audit `chat.message_delete` with the old text), pin (teachers, at most 3, newest first), announcement mode (teachers; audit `chat.group_update`): then only teachers start posts and everyone may comment, and members who did not mute the group get the in-app notice `chat.announcement` linked to the chat; mark read; mute. A closed session's chat is read-only (409 `CHAT_READ_ONLY`). Errors carry `CHAT_*` codes. **Socket:** namespace `/chat` (`ChatGateway`): the handshake token must be an organisation session with an active membership; the socket joins `user:<id>` and `group:<id>` for each of the person's groups (`chat:subscribe` joins groups made later) and receives `chat:message`, `chat:deleted` and `chat:group`; sending goes through REST. Services send through `ChatBroadcaster`, so they do not depend on the gateway.

**Built in P9-01 part 2 (chat screen, COM-01, COM-03):** "Chat" in the menu (students; staff in an organisation; `chat` feature) opens `/chat` (`?group=` opens one): the person's group chats with unread counts and the last message, and the open group beside the list (below it on phones). A group shows its teachers, the rule notice "Messages may be reviewed by [school] administrators.", pinned posts, a composer (text, up to 5 files uploaded as DISCUSSION files scoped to the section's class, which the group views now carry as `class_id`), and posts newest first with "Load older"; a post opens its comment thread with a comment box. Reply quotes a message; teachers pin and delete any message and switch "Only teachers can post" (students then see a note and comment only); everyone deletes their own and mutes the group. The `/chat` socket keeps the open group, its open threads and the unread counts current; opening a group, and every message heard while it is open, marks it read.

**Built in P9-02 part 1 (private chat, COM-02, COM-03):** MongoDB `direct_chats` (one per student and teacher in an organisation, `lastMessageAt`); messages live in `group_messages` with `groupId` = the chat's id, and the message helpers (files, names, previews, views) are shared in `ChatMessagesService`. **Who:** a student may message a teacher who teaches them, a teacher a student they teach — a subject class in an open session in common (403 `CHAT_NOT_ALLOWED`); `GET /chat/direct/contacts` lists them with the subject classes that link them. API `/chat/direct` (needs `chat`): the caller's chats (most recent first, unread count, `other_read_at` for read receipts, last message), start (`user_id`; one chat per pair whoever starts it), messages newest first, send (text and/or files, `reply_to_id`), delete your own (403 `CHAT_NOT_AUTHOR` otherwise), read (sends `chat:read` to the chat's room), mute. The other person gets the in-app `chat.direct_message` at most once per chat every 10 minutes, none when they muted it. Sockets also join `direct:<id>` rooms. Typing indicators are not built (Should; TODO).

**Built in P9-02 part 2 (supervising chats, COM-04, COM-05, COM-06):** migration `1756430000000-ChatModeration` adds `chat_access_logs` and `message_reports` (chat module); MongoDB gains `closedAt`/`closedBy` on `group_chats` and `direct_chats` and the collection `chat_user_mutes` (chat, person, `until`, who, why). **Owners and admins** (`/chat/admin`, 403 `CHAT_NOT_ADMIN` for others): every chat of the organisation by name and last activity (nothing is read yet); opening one needs a reason (400 when blank) and is logged; for 2 hours after an opening (403 `CHAT_REASON_REQUIRED` otherwise) they read its messages (posts, comments and private messages, newest first), delete a message (audit `chat.admin_delete` with the old text), mute one of its members for 1 hour to 30 days (`chat.user_mute`; the person then gets 403 `CHAT_MUTED` with `until` when sending) and close or reopen it (`chat.close`; a closed chat is read-only for everyone: 409 `CHAT_CLOSED`, and the chat lists show it as read-only). They read without appearing as a participant; the rule notice on every chat screen says messages may be reviewed. Only the **owner** reads the access log (`GET /chat/admin/access-log`: who, which chat, when, why). **Reports:** a member of a chat reports a message once (`POST /chat/reports`, 409 `CHAT_ALREADY_REPORTED`); the report keeps the message and up to 5 messages before and after as they were, and the owners and admins get the in-app `chat.message_reported`. The queue (`GET /chat/admin/reports?status=`) shows the context; resolving (`KEPT` or `DELETED`, audit `chat.report_resolve`) closes every open report of that message. **Retention:** a closed session's chats are read-only (P9-01); deleting chats after N months per organisation is not built (TODO).

**Built in P9-02 part 3 (private chat screen and reports, COM-02, COM-05):** the Chat page has two tabs, "Class chats" and "Private" (`?direct=` opens a private chat). Private: the person's chats with unread counts; "New message" picks one of the people they may message (`/chat/direct/contacts`, with the subject classes that link them); the open chat shows messages oldest first (yours on the right), the rule notice, mute, reply, delete your own, and "Seen <time>" under your last message once the other person read it (live through `chat:read`); a closed chat says the school closed it. Files are offered only in group chats (uploads are scoped to the section's class). "Report" on anyone else's message (group posts, comments and private messages) asks for a reason and sends it to the school's review queue.

**Built in P9-02 part 4 (chat review screen, COM-04, COM-05):** "Chat review" under Logs in the menu (owners and admins, `chat` feature) opens `/chat-admin` (`?tab=reports` opens the queue, as the report notice links). **Chats:** every chat by name, type, open/closed and last message; "Open" asks for a reason first, then a drawer shows its messages (newest first) with delete and "Mute <author>" (1 hour to 30 days, optional reason) and a "Closed" switch. **Reports:** waiting or resolved; each shows who reported and why, and the message among the ones around it (the reported one marked), with "Keep the message" or "Delete the message". **Access log** (the owner only): when, who, which chat and why.

**Built in P9-03 part 1 (resource library, RES-01, RES-03 to RES-06):** a new `resources` module (feature key `resources`, on in Basic, Premium and Pro) owns `resource_folders`, `resources`, `resource_shares` and `resource_views` (migration `1756440000000-ResourceLibrary`). A resource is a FILE (an upload of the files module with the new purpose RESOURCE: PDF, Word, PowerPoint, text, images and audio up to 20 MB) or a LINK (http/https only; YouTube, Google Drive or any page), with title, description, subject, a folder of the person who added it (one level, their own), up to 10 tags and `download_allowed` (RES-05: false hides the download button; it discourages copying but cannot stop screenshots), shared with subject classes: owners, admins and staff members with any open one, teachers with the ones they teach (403 `RESOURCE_SHARE_NOT_ALLOWED`). **Staff** (`GET /resources`: their own and those shared with subject classes they teach; owners, admins and staff members every one; `q` in title or description, subject, folder or `none`, type, `archived`) add, change (rename, describe, move, tag, archive, download, reshare: whoever added it, or a manager; 403 `RESOURCE_NOT_YOURS`), delete (kept as deleted) and see **insights** (`GET /resources/:id/insights`: the students of the subject classes it is shared with, who opened it with first and last time and how often, and who has not). Audit `resource.create`, `resource.update`, `resource.delete`. **Students** (`GET /resources/mine`): what is shared with subject classes they take, not archived or deleted, newest first, with `is_new` until they open it (`POST /resources/:id/open` records it and returns the address; a resource not shared with them is 404). Not built: the watermark with the student's name on view-only PDFs (needs a PDF package, owner approval), text search inside PDFs (Should), views by syllabus topic (Epic 6), video upload and watch % (P9-04: links only for now) — all in TODO.

**Built in P9-03 part 2 (library screen):** "Resources" under Academics (students; staff in an organisation; `resources` feature) opens `/resources`. **Staff:** search, folder filter (all, no folder, each folder; new folder; delete the chosen folder), "Show archived", and each resource with type, title, description, subject, who added it, date, tags, "View only", the classes it is shared with, and Open; whoever added it (or a manager) also gets Who opened it (a drawer: "n of m students opened it", who opened it with time and how often, who has not), Edit, Archive/Restore and Delete (confirmed). "Add resource" opens a drawer: a file (uploaded with purpose RESOURCE, PDF/Word/PowerPoint/images/audio up to 20 MB; the title fills from the file name) or a link, title, description, subject, folder, tags, "Students may download it" and the subject classes to share with. **Students:** search, subject and type filters, "New" until opened; Open records it and opens the file or link in a new tab; view-only files say the teacher asked that they are not downloaded.


### 9.10 Notifications, files, AI, integrity, IELTS

| Table | Status | Purpose and key columns |
| --- | --- | --- |
| notification\_outbox | New *(partitioned)* | Every outgoing message, `dedupe_key`, status, credits used |
| notifications | New | In-app inbox |
| message\_templates | New | (event, channel, locale) → body |
| sms\_credit\_ledger | New | Top-ups and sends; `balance_after` |
| user\_notification\_prefs | New | Channels per event type |
| file\_objects | New | Every file in S3: purpose, size, status, `delete_after` |
| ai\_task\_configs, ai\_requests | New | Model per task; every call's tokens and cost |
| similarity\_checks, similarity\_matches, ai\_writing\_scores | New | Plagiarism runs, pairs and review decisions |
| ielts\_courses | New (P12) | A course: title, branch, dates, modules, seat limit, recording default; its class, session and section underneath |
| live\_classes, live\_participants, live\_recordings, recording\_views | New (P12) | Live classes per timetable class, who joined and for how long, recordings in S3 with retention, watched seconds |
| ielts\_profiles, ielts\_band\_tables, ielts\_tests, ielts\_test\_parts, ielts\_question\_groups, ielts\_questions, ielts\_assignments, ielts\_attempts, ielts\_answers | New (P10) | Target bands; raw → band tables; IELTS tests in the computer-delivered format (parts, question groups numbered 1–40, accepted answers); mocks for batches; attempts per module with raw score, band and Writing/Speaking criteria |

**IELTS re-design (P10, decided 15 Nov 2026):** IELTS is for **IELTS centres only** (organisation `kind` IELTS\_CENTRE, `workspace_type` IELTS, Course / Batch labels, feature key `ielts`); schools keep the academic product. IELTS tests no longer live in academic `exams`: the `ielts` module owns its own tables because the real format is built from **parts** (Listening 1–4 with one recording each, Reading passages 1–3, Writing tasks 1–2, Speaking parts 1–3) and **question groups** (one instruction, a word limit, a shared list such as headings or options A–H, numbers 1–40 in order), answers have several accepted spellings, each module has its own timer, and results are **bands**: Listening and Reading raw scores (out of 40) go through editable `ielts_band_tables` (platform defaults, a centre's own copy; Reading has Academic and General tables); Writing has four criteria per task (Task 2 counts double) and Speaking four criteria; the overall band is the four module bands averaged and rounded to the nearest half band (.25 up to .5, .75 up to the next whole band). Attempts are per student, test and module (`ielts_attempts`, answers in `ielts_answers`); a mock opens for a batch (section) in a window (`ielts_assignments`). Speaking is a live session with the teacher as examiner (timers, optional recording, criteria) or a practice recording by the student. The test screen follows the computer-delivered IELTS (split Reading screen with highlight and notes, Listening played once with 2 minutes to review, 1–40 navigator, flag for review, per-module timer); mocks need a computer or tablet. IELTS tests made in the academic builder are **copied** into the new tables (`source_exam_id`, `needs_review`); the old exams stay. No official Cambridge content ships with the product.

**Built in P10-01 part 1 (IELTS centre and profiles, IEL-01, IEL-02):** organisation sign-up takes `kind` (SCHOOL, the default, or IELTS\_CENTRE), kept in Redis beside the pending name until the phone is verified; an IELTS centre is created with `workspace_type` IELTS and the Course / Batch labels. `GET /workspace/type` tells the web the workspace's `kind` and `workspace_type`. New feature key `ielts` (Basic, Premium, Pro). The new `ielts` module owns `ielts_profiles` (migration `1756450000000-IeltsProfiles`): test type, target overall and per module (0–9 in half bands, 400 `IELTS_BAND_INVALID` otherwise), booked test date and days to it. Staff list the centre's students (or one batch) with their profiles and change them (audit `ielts.profile_update`); a student reads their own (`/ielts/profiles/me`). Every IELTS route answers only in IELTS centres (403 `IELTS_ONLY_CENTRES`).

**Built in P10-01 part 2 (IELTS screens):** the sign-up form asks "School" or "IELTS centre". The organisation session (`select-context`, login) carries `organization.workspace_type`; the web keeps it in the `workspace_type` cookie, and the side menu hides school-only items (marks, behaviour, report cards, grading, performance) in an IELTS workspace and shows IELTS items only there. New pages: `/ielts/students` (staff: batch filter, each student's test type, targets and test date in a drawer) and `/ielts/me` (student: their targets and days to the test).

**Built in P10-02 part 1 (band tables, IEL-04, IEL-05):** `ielts_band_tables` (migration `1756460000000-IeltsBandTables`). The platform defaults (Listening, Academic Reading, General Training Reading; commonly used approximate conversions, in `ielts/band-table-defaults.ts`) are rows without an organisation, added by the API at boot when missing, as the plans are (a start before the migration has run only logs a warning; reads then use the built-in defaults). Staff read the centre's three tables (`GET /ielts/band-tables`, with `customised`); owners and admins save the centre's own copy (`PUT /ielts/band-tables`: raw scores whole 0–40 going down to 0, bands in half bands never going up; 400 `IELTS_BAND_TABLE_INVALID`, 403 `IELTS_MANAGERS_ONLY`) or put it back to the default (`POST /ielts/band-tables/reset`, the row is kept); both audited `ielts.band_table_update`. `IeltsBandTablesService.bandFor` gives the band for a raw score (the centre's table, else the default). `ielts/bands.ts` holds the rounding rules: nearest half band (.25 up to .5, .75 up to the next band), overall = the four bands averaged, Writing = Task 1 + 2 × Task 2 over 3.

**Built in P10-02 part 2 (IELTS tests, IEL-03):** `ielts_tests`, `ielts_test_parts`, `ielts_question_groups` and `ielts_questions` (migration `1756470000000-IeltsTests`; tests, groups and questions are soft-deleted). `POST /ielts/tests` makes a draft: a **mock** gets every part of the modules it includes, in test order (Listening 1–4, Reading 1–3, Writing 1–2, Speaking 1–3; 30 / 60 / 60 / 14 minutes; Listening's 2 minutes to check answers come on top); a **practice set** gets the chosen parts of one module (8 minutes per Listening part, 20 per passage, 20 / 40 for Writing tasks 1 / 2, 5 or 4 for Speaking). Staff of the centre list and read every test (`GET /ielts/tests`, with live question counts per module; `GET /ielts/tests/:id` with parts, groups, questions and answers, and `can_edit`). The maker, owners and admins change it (`PATCH`: the title any time, the test type and time per module, 1 minute to 3 hours, only while a draft; 409 `IELTS_TEST_LOCKED` otherwise), delete it (the row is kept, audited `ielts.test_delete`) and fill in parts (`PUT /ielts/tests/:id/parts/:partId`: title, rich text, a Listening part's recording, a Reading or Writing picture). Recordings and pictures are uploads with the new file purpose `IELTS` (images and audio, up to 20 MB), from the same centre (400 `IELTS_FILE_INVALID` otherwise). Question groups, questions, numbering and publishing come in part 3.

**Built in P10-02 part 3 (question groups and publishing, IEL-03):** on Listening parts and Reading passages of a draft, `POST /ielts/tests/:id/parts/:partId/groups`, `PUT /ielts/tests/:id/groups/:groupId`, `DELETE …/groups/:groupId` (hidden with its questions) and `PUT …/parts/:partId/groups/order`. The rules (`ielts/question-groups.ts`): 16 group types, each with where its choices come from (the question's own options for multiple choice; a shared list for matching; TRUE/FALSE/NOT GIVEN and YES/NO/NOT GIVEN; written answers for completion, labelling and short answers, or keys from a word box); TFNG, YNNG and most matching types are Reading only, form completion Listening only; written answers have 1–10 accepted spellings within the word limit (1–5 words, numbers not counted); a summary or notes text marks gaps `[[n]]`. Saving a group replaces its questions: ones sent with their id are kept, new ones added, the rest hidden. Numbers run 1–40 through each module (parts, groups, questions in order; "Choose TWO letters" takes two), shown on each question and group; a module never has more than 40 (the test row is locked while saving). `POST …/publish` (the maker, owners, admins) needs Listening recordings and questions, Reading text and questions, Writing and Speaking text, the Academic Task 1 picture, and 40 numbers in a mock's Listening and Reading; otherwise 422 `IELTS_TEST_INCOMPLETE` with `details.problems` (`NO_RECORDING`, `NO_TEXT`, `NO_QUESTIONS`, `NO_PICTURE`, `NOT_40` with the count). Published tests are locked; `unpublish` returns a test to drafts and `archive` puts it away (audited `ielts.test_status`). `POST …/duplicate` lets any staff member copy a test as their own draft.

**Built in P10-03 part 1 (IELTS tests list and band tables, IEL-03–05):** web pages `/ielts/tests` (staff of IELTS centres: mocks and practice sets with kind, test type, modules, question numbers used per module — "/40" for mocks — and status; filters by kind and status; a new test starts from a template in a dialog (mock: modules; practice: one module and its parts) and opens in the builder; copy, archive, delete after a confirmation) and `/ielts/band-tables` (the three tables; owners and admins edit rows and save or put a table back to the default; others read). Both are in the side menu's tests group in IELTS workspaces only.

**Built in P10-03 part 2 (IELTS test builder, IEL-03):** `/ielts/tests/[id]`: one tab per module and a card per part (title; rich text for passages, tasks and Speaking questions; a Listening part's recording with a player; a Reading or Writing picture; uploads with purpose `ielts`). Listening and Reading parts list their question groups as "Questions 1–5" with type, instruction and each question's answer; groups are added or edited in a drawer (type for the module, instruction, word limit or a word box, the shared list, the text with gaps, a picture, questions with their own options for multiple choice, the right key(s) or accepted spellings), moved up or down, and removed after a confirmation. Details (title; test type and minutes per module while a draft), Publish (a failed publish lists what is missing per part in bn/en), Move to drafts and Copy sit in the header. Tests are read-only when published or archived, or for teachers who did not make them.

**Built in P10-04 part 1 (openings, attempts and marking, IEL-04, IEL-05, IEL-08):** `ielts_assignments`, `ielts_attempts`, `ielts_answers` (migration `1756480000000-IeltsAttempts`; openings were planned for P10-07 but students reach tests through them, so they came first). Staff open a **published** test for a batch of the centre between two times (`POST /ielts/tests/:id/assignments`, list with batch size and hand-ins per module, `PATCH`/`DELETE /ielts/assignments/:id` — removing hides it, attempts are kept) and read each student's raw score and band per module (`GET /ielts/assignments/:id/results`). Students see the openings of their active batches with their attempts (`GET /ielts/my/assignments`), start a module while it is open (`POST /ielts/my/assignments/:id/modules/:module/start`, 403 `IELTS_NOT_OPEN`; a mock runs Listening → Reading → Writing, 409 `IELTS_MODULE_ORDER`; Writing and Speaking come with P10-05/06, 400 `IELTS_MODULE_NOT_READY`) or resume it, with the deadline = start + the module's time (+2 minutes for Listening) and the server's clock. The paper carries no answers. Answers are saved as they go (`PUT /ielts/my/attempts/:id/answers`, accepted up to 30 seconds after the deadline) and the module is handed in (`POST …/submit`) or handed in by itself when its time runs out (done when the student or staff next read it; no job). Marking (`ielts/scoring.ts`): written answers match an accepted spelling regardless of case and extra spaces and must keep to the word limit; choices must be the right key; "Choose TWO" gives a mark per right letter but nothing for too many; the raw score (out of 40) goes through the centre's band table. After hand-in, practice sets show each question's marks and right answer; mocks only once the window has closed.

**Built in P10-04 part 2 (the student test screen, IEL-04, IEL-05):** `/ielts/my` (students; side menu "IELTS tests" in IELTS workspaces): each opening with its window and each module's state — Start (after a reminder of the time; a mock's later modules wait for the earlier ones), Continue, or the band — and `/ielts/attempts/[id]`, a full-window screen like the computer-delivered test: the timer from the server's clock (red in the last 5 minutes) and Hand in on top (asks once, with the count not answered); Listening shows each part's recording above its questions, played once on a click (no pause, rewind or seeking; volume only; a recording that was playing when the page was left counts as played); Reading shows the passage and its questions side by side, each scrolling on its own, with highlighting of selected text (while the page is open) and notes (kept on the device for the attempt); the bottom navigator lists each part and its numbers 1–40, answered or flagged. Questions render by type: choices as radio buttons ("Choose TWO" as check boxes up to the number), matching and word boxes as lists, written answers as boxes, and completion texts with the boxes in the gaps. Answers save 1.5 seconds after a change and again when the device is back online; at 0:00 the module is handed in by itself. After hand-in: score out of 40 and band, and each answer with the right one when they may be shown. Mocks show a "use a computer or tablet" message below 768 px.

**Built in P10-04 part 3 (openings screen, IEL-08):** `/ielts/tests/[id]/openings` (from the builder's Openings button on published tests): each batch the test is open for, with its window and hand-ins per module; open for another batch (batch, dates and times in the centre's time zone), change the window, remove after a confirmation; Results shows each student's band and score out of 40 per module (not started, taking it now, waiting for marks).

**Built in P10-05 part 1 (Writing, IEL-06):** Writing is taken on screen: scripts are saved per task (`PUT /ielts/my/attempts/:id/answers` with `part_id`, up to 20 000 characters) and handing in leaves the attempt SUBMITTED for marking (a mock still runs Listening → Reading → Writing). Staff list what waits (`GET /ielts/marking`, `state=MARKED` for marked ones; oldest first, with batch), open one with each task, the script and its word count against 150 / 250 (`GET /ielts/marking/:attemptId`), and mark it (`PUT /ielts/marking/:attemptId/writing`): every task once, Task 1 on TA, CC, LR, GRA and Task 2 on TR, CC, LR, GRA, each 0–9 in half bands (400 `IELTS_MARKS_INVALID`), with a comment per task and feedback. A task's band is its criteria averaged to the nearest half band; the Writing band counts Task 2 double (one task: that task's band). Marks are stored in `ielts_attempts.criteria` (`{tasks: [...]}`), can be changed later and are audited (`ielts.mark`). The student sees the band, the criteria and the feedback with their scripts.

**Built in P10-05 part 2 (Writing screens, IEL-06):** in the test screen, Writing shows the task (and its chart) on the left and the answer box on the right with a live word count (numbers count as words; under 150 / 250 is shown in amber, not blocked); scripts save per task. After hand-in the student sees "waiting for marks", then the Writing band, each task's band, the four criteria, comments and feedback, beside their scripts. Staff get **Marking** in the side menu (`/ielts/marking`: Waiting / Marked tabs, oldest first) and `/ielts/marking/[attemptId]`: each task with the script and word count, a band per criterion, the task band worked out as they choose, a comment per task, feedback; Save is enabled once every criterion has a band.

**Built in P10-06 part 1 (Speaking, IEL-07):** two ways. **Live with the examiner:** staff start (or resume) a session for a student of the opening's batch (`POST /ielts/assignments/:id/speaking`, mode LIVE, open for 2 hours), keep a part's recording (`PUT /ielts/marking/:attemptId/recordings`, an IELTS audio upload; browsers record `audio/webm`, now allowed for all audio uploads) and mark it, which ends the session; the student cannot start or take over a live session. **Practice recordings:** a student who starts Speaking gets mode RECORDED with the module's time plus 10 minutes, keeps a recording per part (`PUT /ielts/my/attempts/:id/recordings`, their own IELTS audio upload) and hands in (SUBMITTED). Either way staff mark Fluency and Coherence, Lexical Resource, Grammatical Range and Accuracy and Pronunciation (`PUT /ielts/marking/:attemptId/speaking`, each 0–9 in half bands); the Speaking band is their average to the nearest half band, stored as `criteria.speaking`, audited `ielts.mark`; `GET /ielts/marking?module=SPEAKING` lists what waits and `GET /ielts/marking/:attemptId` shows each part with its recording. `ielts_attempts.recording_file_ids` holds part id → file id. Recordings count toward storage as uploads.

**Built in P10-06 part 2 (Speaking screens, IEL-07):** students start Speaking from My IELTS tests as practice: each part's questions or cue card, Part 2's 1-minute preparation and 2-minute talk timers, recording in the browser (MediaRecorder, audio/webm, uploaded for IELTS; record again before handing in), and Hand in (asks once if a part has no recording); a live session shows "With your teacher". Staff examine from the opening's Results (Examine / Continue per student, starting or resuming the live session) on `/ielts/speaking/[attemptId]`: the three parts with the timers and recording, the four criteria with the band worked out as they choose, notes, and "Save marks and end the session"; a student's practice shows their recordings to mark. Marking has a Writing / Speaking switch, and Results link to marking for handed-in Writing and Speaking. After marking the student sees the Speaking band, the four criteria, the notes and the recordings.

**Built in P10-07 part 1 (overall band, progress, dashboards, band report, IEL-01, IEL-08–10):** `IeltsProgressService`, no new tables. An opening's results carry each student's **overall band** once all four modules are marked (average to the nearest half band). `GET /ielts/progress/:studentId` (staff) and `/ielts/progress/me`: marked bands per module over time, complete mocks with their overall band, and Listening/Reading question types by percent right (marks out of the numbers they take), weakest first, with the profile's targets. `GET /ielts/dashboard` (staff): batches and students in active sessions, mock openings open now or in the next 7 days, Writing and Speaking waiting, and the average band per module per batch over 90 days; `GET /ielts/dashboard/me`: targets, the latest band per module, the next test still to take and how many are open now. `GET /ielts/report/:assignmentId/:studentId` (staff; a student their own): module bands, criteria and feedback once marked, the overall band, targets and the test date, for a printed one-page report. Sending the report by SMS link is left for later (docs/TODO.md).

**Built in P10-07 part 2 (overview, progress and band report screens):** **IELTS overview** in the side menu (`/ielts/overview`): staff see batches, students, Writing and Speaking to mark (with a link to marking), mock tests open now or in the next 7 days, and the average band per module per batch (90 days); students see their target overall band, days to their test, tests open now, their next test and a table of target against latest band per module ("Reached" / "0.5 to go"). **Progress** (`/ielts/progress`, and `/ielts/progress/[studentId]` from the IELTS students table): one small line chart per module (bands in order, 0–9, the target as a dashed line, hover for the test and date), complete mocks with the overall band, and question types weakest first. **Band report** (`/ielts/report/[assignmentId]/[studentId]`, from a student's name in an opening's results; students from My IELTS tests once a band is in): module bands with Listening/Reading scores, targets, the overall band, Writing task bands with criteria and comments, Speaking criteria, feedback and the test date, with a Print button. Opening results show the overall band for four-module tests.

**Polish (16 Nov, beta walkthrough):** Writing and Speaking criteria are listed in the official order (TA/TR, FC, CC, LR, GRA, P) wherever they are shown; an IELTS plagiarism match opened from an opening keeps the IELTS menu and breadcrumb (`?from=ielts`); band tables use two columns below very wide screens; the IELTS students table shows the four module targets in one "Targets (L / R / W / S)" column and the days left under the date; the flag inside a completion gap is a small ⚑; a right answer in review says "Right" only; the Writing screen no longer repeats "Write at least … words"; the Listening volume slider is labelled; Marking's description follows the chosen module.

**Fix (16 Nov, beta walkthrough): practice-set bands.** A Listening or Reading test with fewer than 40 question numbers (a practice set) is banded from the score scaled to 40 (`bands.scaledRaw`: 12 of 13 → 37 → band 8.5 on the default table), not as if out of 40. Raw scores stay as marked, and every view carries `raw_total` (what the score is out of; `IeltsTestsService.numberTotals`), so screens show "12 / 13". Migration `1756500000000-IeltsPracticeBands` re-bands attempts marked before the fix (bands only).

**Fix (16 Nov, beta walkthrough): a mock's Speaking.** In a mock, Speaking is only the live session with the examiner: a student who tries to start it gets 409 `IELTS_SPEAKING_WITH_EXAMINER`, and My IELTS tests shows "With your teacher" (it said "After the module before"). Practice sets keep student recordings.

**Built in P10-08 part 1 (copying old IELTS exams):** `GET /ielts/old-exams` lists the centre's academic-builder exams with `exam_category` ielts and the copy made from each; `POST /ielts/old-exams/:examId/convert` copies one (`ielts/convert.ts`, unit tested) into a draft IELTS test titled "… (converted)" with `needs_review` and `source_exam_id`; the old exam is untouched and can be copied once (409 `IELTS_ALREADY_CONVERTED` with the copy's id). Reading passages become passages 1–3 with their child questions; Listening builder sections become parts 1–4 (old recordings were links, so the part notes the link to upload again); Writing tasks and Speaking parts fill their parts; runs of one question kind on one passage become one group; multiple choice options get letters A, B…; TRUE/FALSE/NOT GIVEN takes the chosen option's text; matching becomes matching information with the right column as the list; written answers become accepted spellings. Questions the paper's rules refuse (essays, TFNG in Listening, missing answers, over 40) are skipped and listed with the reason. Two or more modules make a mock (every part of them), one module a practice set. Audited `ielts.convert`.

**Built in P10-08 part 2 (copying screen):** the IELTS tests page shows "IELTS exams from the old test builder" when the centre has any: each with its date and either "Copy into the new format" or "Open the copy"; after copying, a dialog says how many questions were copied and lists the ones left out with the reason, and opens the copy (marked "Converted — check before use").

**Built in P10-09 part 1 (plagiarism checks, PLG-01–03):** new `integrity` module (feature `integrity`, Premium and Pro) owning `similarity_checks` and `similarity_matches` (migration `1756490000000-Integrity`, which also adds `org_settings.plagiarism_thresholds`, read and written through `OrgSettingsService`). A check covers a homework (each student's latest version's typed answer, HTML removed) or an IELTS opening's Writing (scripts task by task). Texts under the fewest words (50) are not compared ("TOO_SHORT"); submissions without text say why: no text, a handwritten photo ("HANDWRITTEN_IMAGE"), or only files ("FILE_NOT_READ": reading Word/PDF needs new packages, docs/TODO.md). **Similarity** (`integrity/similarity.ts`): words are runs of letters, Bangla vowel signs and digits, compared in lower case; passages of 5 words in a row shared by two texts count; a text's % is how much of it is in shared passages, and each pair keeps its passages as character ranges for a side-by-side view. A submission's % is its highest against a classmate; High ≥ 40, Medium ≥ 20 (owners and admins change them: `GET/PUT /integrity/settings`, audited `integrity.settings`). API (staff only, never students): `GET /integrity/checks/latest?scope_type&scope_id` (runs once by itself the first time results are opened after the due date or the opening's close), `POST /integrity/checks` (on demand; each run is kept), `GET /integrity/matches/:id` (both texts with their passages), `PUT /integrity/matches/:id/review` ("OK" or "COPIED" with a note, audited `integrity.review`; scores are never changed). Teachers see only homework they may see (`HomeworkService.canSee`); IELTS checks need an IELTS centre.

**Built in P10-09 part 2 (plagiarism screens):** a published homework's page has **Plagiarism check** for staff who manage it (`/homework/[id]/similarity`), and an IELTS opening of a test with Writing has **Plagiarism** (`/ielts/assignments/[id]/similarity`): when it last ran and the thresholds, each submission's similarity (High / Medium / Low with %, or why it was not checked) with its most similar classmates linked, the similar pairs (Medium and above, or reviewed) with their review, and Run check now; a note says only staff see it and decisions never change a score. `/integrity/matches/[id]` shows both texts side by side with the shared passages marked, and the review (Reviewed — OK / Copied, a note). **Plagiarism settings** (`/plagiarism-settings`, owners and admins, menu Results) sets High, Medium and the fewest words.

**IELTS reformation (decided 16 Nov 2026, IEL-11–16, FND-06).** The owner's decisions are in the spec (Epic 11, "Decisions (16 Nov 2026)"). The design keeps the engine every epic already uses and changes what IELTS users see.

**Built in P12-01 part 1 (branch managers, FND-06, 17 Nov 2026):**
- **Migration `1756520000000-BranchManagers`:** `BRANCH_MANAGER` in the member and invitation role enums, `organization_members.branch_id` and `org_settings.branches_enabled`. It switched branches on where an organisation already had another branch.
- **Switching branches on and off:** adding a branch switches them on (`OrgSettingsService.enableBranches`). `PATCH /organizations/:id/settings` with `branches_enabled: false` needs every branch but the main one removed (409 `BRANCHES_IN_USE`). A branch with an active branch manager cannot be removed (409 `ATTENDANCE_BRANCH_HAS_MANAGER`).
- **Making a branch manager:** owners and admins change an existing staff member's role with `PATCH /organizations/:id/members/:memberId {role: BRANCH_MANAGER, branch_id}`, which needs an active branch of the organisation (400 `BRANCH_REQUIRED`). A student cannot be one (`BRANCH_MANAGER_NOT_STAFF`), and inviting or importing straight into the role is refused (`BRANCH_MANAGER_BY_ROLE_CHANGE`). Changing back to another role clears the branch. Changes are audited as `member.role_change`.
- **Refused by default:** `OrganizationContextGuard` refuses a branch manager (403 `NOT_FOR_BRANCH_MANAGERS`) on every endpoint without `@BranchScoped()`, and also when their branch is missing or removed. For the rest it sets `Tenant.branchId`. The chat socket refuses them too.
- **What is open in part 1:** `/me/entitlements`, `/workspace/type` and `/workspace/level-labels`.
- **The sweep:** `branch-managers.e2e-spec.ts` calls every GET endpoint as a branch manager and fails when anything outside its hand-checked list answers. That list is their own account and notifications, platform catalogues, the organisation's name and settings, and the exams they made themselves.
- **Later parts:** each opens endpoints with `@BranchScoped()` only once their data is limited to `Tenant.branchId`.

**Built in P12-02 (branch managers on the web, 17 Nov 2026):**
- **Teachers screen:** owners and admins see branch managers there and change a staff member's role (Admin, Teacher, Branch manager) in a drawer. A branch manager also needs a branch, picked from the branches list.
- **Organisation settings:** a **Branches** switch. Switching off is refused while other branches exist.
- **Branch managers' menu:** Today only, as their branch tools are not opened yet.
- **Personal calendar:** `UserContextService.workspaces` (the calendar across all of a person's workspaces) leaves out an organisation where the person is a branch manager, because that feed is not limited to a branch yet.

**Built in P12-03 part 1 (solo IELTS trainers, IEL-11, 17 Nov 2026):**
- **Sign-up:** teacher sign-up takes `workspace_type` (ACADEMIC by default, or IELTS). It is kept on the teacher request (`teacher_role_requests.workspace_type`, migration `1756530000000-SoloIelts`).
- **Approval:** approving an IELTS request makes the teacher's SOLO organisation at once, with workspace type IELTS and the Course / Batch labels (`SoloOrganizationService.ensureForTeacher(user, IELTS)`). Others are made on first use as before; an existing one keeps its type.
- **Sign-in:** the sign-in and refresh answers carry `workspace_type`:
  - the organisation's;
  - for a teacher's personal session, their solo workspace's;
  - for a student of a solo teacher, that teacher's.

  The web stores it in the `workspace_type` cookie for personal sessions too.
- **Menu:** solo IELTS trainers get the IELTS staff pages in their own menu. The IELTS check was already by workspace type, so the IELTS endpoints answer in a solo IELTS workspace; the `ielts` feature still comes from the plan.
- **Not built:** a second solo workspace of the other type, and the choice on Account → Become a teacher (docs/TODO.md).

**Built in P12-03 part 2 (IELTS workspace rules, IEL-12, 17 Nov 2026):**
- **Guardians switch:** `org_settings.guardians_enabled` (migration `1756540000000-IeltsGuardians`; null = on for Academic, off for IELTS), shown in organisation settings. While it is off:
  - the guardian endpoints answer 403 `GUARDIANS_OFF`;
  - the student CSV import ignores guardian columns;
  - section student lists hide the Guardians button.
- **No attendance SMS in IELTS:** `OrgSettingsService.getAttendance` turns every guardian SMS switch off (late, absent, leave).
- **No leave requests in IELTS:** `NotInIeltsGuard` on the leave controller (403 `NOT_IN_IELTS`).
- **IELTS menu:** sessions, subjects, subject teachers, the academic tests and grading, and leave are academic-only. Classes stay until courses replace batches (P12-04/05), when the academic routes are refused in IELTS.

**Built in P12-04 (IELTS courses, server, IEL-13, 17 Nov 2026):**
- **Migration `1756550000000-IeltsCourses`:** `ielts_courses`, `sections.seat_limit` and `org_settings.ended_course_visible_days`. It made a course of every IELTS batch of an open session: titled by the class, all four modules, the session's dates.
- **`POST /ielts/courses`** (owners, admins, a solo trainer, a branch manager for their branch) makes:
  - the class (`ClassService.createCourseClass`, after the course service's own check);
  - the course's own session with its dates;
  - the class's empty section moved into it at the branch with the seat limit (`SectionsService.prepareCourseSection`);
  - a subject class per module (fixed module subjects IELTS-L/R/W/S, `ClassService.addCourseSubject`), with the teachers per module (`SectionsService.setTeachers`).
- **`GET /ielts/courses`, `GET /ielts/courses/:id`:**
  - all for owners and admins;
  - the branch for a branch manager (opened with `@BranchScoped()`);
  - for a teacher, the courses they teach (module teacher or class teacher);
  - for a student, their ACTIVE enrolments, and an ended course only for `ended_course_visible_days`.

  Each course comes with its status (UPCOMING, RUNNING, ENDED from the dates), seat limit, students and teachers per module.
- **`PATCH /ielts/courses/:id`** changes the title, dates (and the session's), branch, seat limit, modules and teachers.
- **`DELETE`** removes a course only while nobody is enrolled (soft; 409 `COURSE_HAS_STUDENTS`).
- **Seat limit:** `EnrolmentsService` refuses enrolment once a section's seat limit is reached (409 `SECTION_FULL`), whichever path enrols.
- **Audit:** `ielts.course_create`, `ielts.course_update`, `ielts.course_remove`.
- **Not built yet:**
  - ended courses becoming read-only (closing their session on a daily job);
  - the academic routes refused in IELTS workspaces (with P12-05's screens);
  - the in-person/online setting per timetable class (with live classes).

**Built in P12-05 (course screens, IEL-13, 17 Nov 2026):**
- **`/ielts/courses`** (menu "Courses" in IELTS workspaces, also for branch managers and solo trainers): each course with branch, dates, status, modules, students against seats and teachers per module, filtered by status. Owners, admins, branch managers and solo trainers make and change courses in a drawer (title, branch when there are branches, dates, modules, seat limit, one teacher per module) and remove empty ones. Teachers read. "Students and timetable" opens the course's class page.
- **`/ielts/my-courses`** (students): their courses with dates, status and teachers.
- **Menu:** the academic Classes items are Academic-only now.
- **Not built yet:**
  - several teachers per module from the screen (the API takes them);
  - refusing the academic routes in IELTS (the class page is still used for a course's students and timetable).

**Built in P12-06 part 1 (plan keys, 17 Nov 2026):**
- **New features:** `live_classes` and `live_class_links` (named with an underscore, like the other keys, instead of the planned `live_classes.links`). They're in no preset yet.
- **New limits (0 = unlimited):** `max_branches`, `live_hours_per_month`, `live_max_participants`, `recording_retention_days`, `ended_course_visible_days`.
- **Enforced now:**
  - `max_branches` when a branch is added (403 `PLAN_LIMIT_REACHED`);
  - `ended_course_visible_days` caps the organisation's own setting when students list their courses.
- **No `branches` feature:** the planned one was left out so Academic schools keep adding branches as before.
- **Later:** usage counters, the Usage page and the cost report come with live classes (P12-08), which they measure.

*Courses on the academic engine.* A course is the `ielts` module's own row, `ielts_courses` (title, branch, start and end date, modules, seat limit, recording default, status), created through `AcademicsService` with a class, **its own academic session** (named after the course, with the course's dates) and **one section** (the course's branch and its students). One session per course gives each course its own dates and close without new rules: the existing "closed session is read-only" logic makes an ended course read-only, and enrolments, attendance, homework, chat, resources, routine and IELTS openings already hang off the section. The four modules are fixed subjects that `IeltsCoursesService` creates for an IELTS workspace when it first needs them (not at boot, see the lesson of 15 Nov); a course module is a subject class (`course_offerings`) and its teachers are `offering_teachers`, so several teachers per module and "teachers see only their courses" come from the existing teacher rules. The weekly timetable is the section's `routine_slots`, each with `delivery` (IN\_PERSON or ONLINE) and an optional `meeting_url`; `class_attendance` rows copy the delivery. A daily job closes the session of a course whose end date has passed (the API also treats it as ended on read, so a late job changes nothing), and changing the end date re-opens it. After the end, students still read the course for `org_settings.ended_course_visible_days` (capped by the plan); staff always do. The seat limit is checked when a student is enrolled (409 `COURSE_FULL`), with the section row locked. Existing IELTS batches (test accounts only) become courses in a data migration: a course per section, its dates from the section's session.

*Who sees what.* Students see a course only through an ACTIVE enrolment in its section (the rule every epic uses today); IELTS test openings stay per section, so they become per course with no change. Sessions, classes, sections, subjects and assignments are hidden in IELTS workspaces (menu `workspaces: ["ACADEMIC"]`), and their routes refuse an IELTS workspace with 403 `NOT_IN_THIS_WORKSPACE`, so typing an address does not show academic pages.

*Branches and branch managers (FND-06).* `org_settings.branches_enabled` (off: only the hidden main branch, as today). Branch management moves from Attendance → Branches to Organisation → Branches for both workspace types; removal stays a soft delete and is refused while a class or course of an open session uses the branch (409 `BRANCH_IN_USE`). New member role `BRANCH_MANAGER` with `organization_members.branch_id` (one branch each; someone over several branches is an admin). A single helper, `BranchScope.forMember(member)`, returns "all branches" for owners and admins and the one branch for a branch manager; every staff list and report adds `sections.branch_id IN scope` through it, and every write checks it (403 `OUTSIDE_YOUR_BRANCH`). Billing, plans, features and organisation-wide settings stay owner and admin only. Branch scoping gets an API test per endpoint, as tenancy does.

*Sign-up, menu, guardians.* Teacher sign-up takes `workspace_type` (ACADEMIC by default, or IELTS) for the SOLO organisation; a user may own one SOLO organisation per workspace type. The side menu is built from the workspace type for SOLO workspaces too (today it assumes Academic outside organisations). `org_settings.guardians_enabled` (default false for IELTS) hides guardian screens and CSV columns; attendance SMS (late, absent, leave) and leave requests are off in IELTS workspaces.

*Live classes (IEL-14): LiveKit, self-hosted.* The new `live` module. LiveKit (open source, Apache 2.0) runs as its own media server (SFU with built-in TURN) beside the API; the API never carries video.

1. A teacher of the course starts an online timetable class (`POST /live/classes`, from 15 minutes before its start): the API checks the feature, the plan's live hours and class size, makes a `live_classes` row and a LiveKit room named after it, and returns a join token (publish rights).
2. Students and staff ask `POST /live/classes/:id/token`; the API gives a token only to an ACTIVE enrolment of the course's section or its staff (teachers of the course, owner, admins, the branch's manager). Tokens are short-lived and name the user, so a forwarded link is useless.
3. LiveKit calls `POST /live/webhook`, signed with the server's API secret (anything unsigned is refused): participant joined/left → `live_participants` (seconds); room finished → the class ends, and the `live.closed` event lets attendance mark joined students present or late and the rest absent through `AttendanceService` (no SMS in IELTS).
4. The web client uses LiveKit's React components inside our own page, so the classroom has our design, Bangla and English, and the course's name. Low-bandwidth mode subscribes to audio and the shared screen only.

*Recordings (IEL-15).* LiveKit Egress records the room (composite layout) as HLS segments in our S3 bucket under `org/{orgId}/live/{classId}/`; `live_recordings` then becomes READY with duration and size (counted in storage). Playback is `GET /live/recordings/:id/playlist`, for the course's enrolled students and staff only; the playlist lists segment links signed for a few minutes, played with `hls.js`, so there is no file to download (screen recording cannot be prevented, as the spec says). Watched seconds go to `recording_views`. Retention: `expires_at` = the class end + `org_settings.recording_retention_days` (capped by the plan); a daily job marks expired recordings EXPIRED and **removes their video segments from S3**. The row stays, so the list shows "Expired on …". This is the one place video is removed from storage, like check-in selfies after 90 days, and it needs the owner's approval (asked in the docs PR).

*Usage metering (IEL-16).* `usage_counters` (organisation, month, metric, quantity), written by the `live` module through `BillingUsageService.add()` from webhooks and jobs: `live_class_minutes`, `live_participant_minutes`, `recorded_minutes`, `recording_storage_gb_days` (daily), `replay_minutes`. Limits read the current month. `usage_cost_rates` (platform admin) holds a cost per unit so the admin report shows estimated cost against what each organisation pays. A new live class is refused at 100% of `live_hours_per_month` (403 `PLAN_LIMIT_REACHED`, `limit: live_hours_per_month`); a running one is never cut; owners get an in-app notice at 80%.

*Hosting.* LiveKit and Egress need their own server, sized for video (UDP ports open, TLS on a `live.` sub-domain, about 2–4 CPU cores per recording running at once). Outgoing bandwidth is the main cost, so the media server should go where outgoing traffic is included or cheap; the rest stays on AWS. Beta gets one small media server for testing; production sizing belongs to P11-03. The code does not depend on where it runs (LiveKit Cloud has the same API).

*Packages (named with versions for approval in the PR that adds each).* Backend `livekit-server-sdk` (tokens, rooms, egress, webhook signatures). Web `livekit-client`, `@livekit/components-react`, `@livekit/components-styles`, `hls.js`. Servers (Docker images, not npm): `livekit/livekit-server`, `livekit/egress`. All Apache 2.0.

### 9.10a Fee collection (Epic 12, built 5 Dec 2026)

Module `fees` (migration `1756590000000-Fees`) owns these tables. Nothing is hard-deleted.

| Table | Purpose |
| --- | --- |
| fee\_plans | One per section: `monthly_amount` (numeric 12,2), `due_day` (1–28), `start_month` ("YYYY-MM"); changed in place, with the change in the audit log |
| fee\_adjustments | A student's DISCOUNT\_AMOUNT, DISCOUNT\_PERCENT (1–100) or WAIVER in a section; one active per student and section (partial unique index); removed softly (`removed_at`/`removed_by`) |
| fee\_dues | One per student, section and month ("YYYY-MM"): `amount`, `discount`, `waived`, `paid` (sum of payments not voided), `due_date`, `last_paid_on` |
| fee\_payments | Payments against a due: `amount` > 0, `method` (CASH, BKASH, NAGAD, ROCKET, BANK, OTHER), `paid_on`, `reference`, `note`, `recorded_by`; voided with `voided_at`, `voided_by`, `void_reason` |

- **Dues are made lazily.** Opening a month's sheet (or the overview) inserts the missing dues: insert-or-ignore on (section, student, month), for every ACTIVE student whose enrolment started by the end of the month. The price comes from the plan and the student's active adjustment at that moment. There is no worker job.
- **Re-pricing:** a new plan amount or adjustment re-prices dues from this month on with `paid = 0`.
- **Payments** lock the due row. More than is outstanding gets 409 `FEES_OVERPAYMENT`; a waived due gets 409 `FEES_WAIVED`.
- **Reminders** go through the outbox: event `fees.reminder` (SMS, guardian's language, organisation credits). The dedupe key covers due, guardian and day.
- **API** (`FeatureGuard` `fees`; owners, admins and assistants, or a solo teacher; `FEES_STAFF_ONLY` otherwise):
  - `GET /fees?month=` (overview);
  - `GET /fees/sections/:id?month=` (sheet);
  - `PUT /fees/sections/:id/plan`;
  - `PUT` / `DELETE /fees/sections/:id/students/:studentId/adjustment`;
  - `POST /fees/dues/:id/payments`;
  - `POST /fees/payments/:id/void`;
  - `POST /fees/sections/:id/reminders?month=`.
- **Audit:** `fees.plan_save`, `fees.adjustment_save` / `remove`, `fees.payment_record` / `void`, `fees.reminders_send`.
- **Web:** `/fees` in the menu for owners, admins, staff and solo teachers when `fees` is on. It has a class picker, month arrows, totals tiles, the sheet (Paid in full, Payments drawer with record and void, Discount drawer), the Monthly fee drawer, Send reminders (confirmed) and a CSV download.

### 9.11 MongoDB (chat)

| Collection | Status | Notes |
| --- | --- | --- |
| group\_chats | New, built P9-01 | One per subject class (course offering); `announcementOnly`, `pinnedIds` |
| group\_messages | New, built P9-01 | Index `{groupId, createdAt}`; soft delete |
| chat\_member\_states | New, built P9-01 | Per person and chat: `lastReadAt` (unread counts, read receipts), `muted` |
| direct\_chats | New, built P9-02 | One per student and teacher in an organisation; messages in `group_messages` |
| private\_conversations, private\_messages | Existing | + `orgId` index, `readAt` |
| discussion\_posts, discussion\_comments, discussion\_attachments | Existing | Shown as the Discussions tab |
| chat\_user\_mutes | New, built P9-02 | Admin mutes (COM-04): chat, person, until |

**Comment threads on posts (COM-01 update):**

- `group_messages.parentId` is null for a post and set for a comment on that post.
- Posts carry `commentCount` and `lastCommentAt`.
- Index: `{groupId: 1, parentId: 1, createdAt: 1}`.
- In announcement mode only teachers create posts, but every member can comment.

### 9.12 Dropped after migration

`teacher_subscriptions`, `payment_history`, `class_students`, `class_teachers`, `class_subject_teachers` (these three dropped in P2-03), and the four Postgres chat tables (`class_discussion_posts`, `class_discussion_comments`, `class_private_conversations`, `class_private_messages`). Each is kept read-only for one release before it is dropped.

## 10. Volume, partitioning, indexes and retention

Attendance dominates the row count. At the 12-month target (200,000 students, about 250 school days), class attendance alone reaches about 300 million rows a year. That is why the four high-volume tables are partitioned by month from day one.

| Table | Rows per year at target | Estimate basis | Partitioning |
| --- | --- | --- | --- |
| class\_attendance\_records | \~300 M | 200k students × 6 classes × 250 days, if every org uses per-session roll | Monthly by `date` |
| attendance\_punches | \~100 M | 2 punches (in/out) per person per day | Monthly by `punched_at` |
| daily\_attendance | \~50 M | 1 row per person per day | Monthly by `date` |
| notification\_outbox | \~10–30 M | Absences, reminders, homework and exam notices | Monthly by `created_at` |
| proctoring\_events | Depends on exam volume | Flags only, not heartbeats | Monthly by `occurred_at` |

**Partitioning:**

- Monthly partitions are created 3 months ahead by `pg_partman`, run from the worker's nightly maintenance job.
- Every query on these tables must include the date column, so PostgreSQL scans only the relevant months. Reports always have a date range.
- `daily_attendance` uniqueness `(organization_id, person_id, date)` holds because the partition key `date` is in the key.

**Indexes that matter (beyond primary and foreign keys):**

- `daily_attendance (organization_id, section_id, date)`: daily section summary and monthly register (ATT-13).
- `class_attendance_records (organization_id, student_id, date)`: student attendance %.
- `student_exam_submissions (status, effective_deadline)`: the auto-submit job.
- `notification_outbox (status, send_after)`: the dispatcher.
- `enrolments (section_id, status)`: rosters, used on almost every request.
- `offering_teachers (teacher_id)`: "my sections".
- `question_bank_items (organization_id, subject_id, topic_id)`: bank filters.
- `routine_slots (teacher_id, day_of_week, start_time)` and `(section_id, …)`: clash check and routine views.
- MongoDB: `group_messages {groupId: 1, createdAt: -1}`.

**Read models instead of live aggregation:**

- `student_term_scores` holds the computed scores. Dashboards and report cards read it and never aggregate raw attendance on request.
- Daily section attendance counts are cached in Redis for the current day (`att:{sectionId}:{date}`).

**Retention and deletion:**

- **Selfies and proctoring snapshots:** `file_objects.delete_after = created_at + 90 days`. `retention.purge` deletes the S3 object and nulls the reference. The attendance or flag row stays.
- **Everything else** is kept for the organisation's lifetime.
- **Organisations are never deleted (owner decision, 30 Oct):** on request an organisation is deactivated: hidden and closed to its members at once, with all its rows and files kept, so its history and audit log stay. There is no hard-delete job. (Earlier plan: hard delete 30 days after a soft delete.)
- **User deletion on request:** the user is anonymised (name, phone and email removed), and the IDs are kept so class statistics stay correct.
- **Backups:** RDS automated backups with point-in-time recovery for 14 days; MongoDB Atlas daily snapshots; S3 versioning on the `org/` prefix for 30 days.

## 11. Deployment on AWS

The sizing starts from the existing `docs/AWS-PRODUCTION-COST-AND-INFRASTRUCTURE.md` (1 API, `db.t4g.medium`, `cache.t4g.micro`, Atlas M10) and adds what the new epics need: a second API instance, a worker, and more database and Redis headroom. Prices are not re-quoted here; re-run the AWS calculator with these sizes.

| Component | Launch size | Scale-up trigger | Change vs the AWS doc |
| --- | --- | --- | --- |
| API (NestJS) | 2 × `t4g.large` (or 2 ECS tasks, 2 vCPU / 4 GB) behind the ALB, sticky WebSockets | CPU > 60% or p95 latency > 500 ms during exams | 1 → 2 (Redis adapter makes this safe) |
| Worker | 1 × `t4g.medium` | Queue lag > 60 s | New |
| Web (Next.js) | 1 × `t4g.small` (standalone) + CloudFront | — | Same |
| PostgreSQL | RDS `db.t4g.large`, gp3, Single-AZ → Multi-AZ when paid orgs > 20 | CPU > 60%, or connections > 70% of max | medium → large (attendance volume) |
| Redis | ElastiCache `cache.t4g.small` | Memory > 70% | micro → small (queues + Socket.IO + live state) |
| MongoDB | Atlas M10 | — | Same |
| S3 + CloudFront | Private bucket, signed URLs | — | Replaces local disk |
| MediaConvert | On demand, pay per minute | — | New, only for plans with video |
| ZKTeco agent | Small Windows/Linux service on a PC at each org (who installs it: open item, section 12) | — | New |

**Environments:**

- `dev`: docker-compose (existing).
- `beta`: served from `develop` (as today).
- `prod`: a separate AWS account, or at least a separate VPC and database.

**CI/CD (GitHub Actions):**

1. Lint and type-check.
2. Backend unit tests + critical-path tests: payment settlement, deadline enforcement, matching shuffle, tenancy guard, attendance resolver.
3. Run migrations against a throwaway PostgreSQL, then fail if the schema differs from the entities (`migration:check`). The first migration, `BaselineSchema`, builds the base schema on an empty database and does nothing where the schema already exists.
4. Build the Docker images (api, worker, web) and push them to ECR.
5. Deploy to beta automatically; deploy to prod by manual approval.

TypeORM `synchronize` stays off everywhere except local dev. All schema changes go through migrations.

**Mobile:** the Flutter app is released through Play Store and App Store. The API keeps `/api/v1` backward compatible. Breaking changes go to `/api/v2`, and the app checks `GET /api/v1/app/min-version` on start to force updates.

## 12. Migration plan from today's schema

Migrations follow **expand → migrate → contract**:

1. **Expand:** add new tables and columns.
2. **Migrate:** backfill with a script that can run twice, and switch the code to read the new tables.
3. **Contract:** keep the old tables read-only for one release, then drop them.

Every step ships separately and can be rolled back until the contract step. Each backfill ends with a count check: old rows = new rows, logged.

1. **M1 — P0 fixes (no data move).**
   - Add `payments.organization_id/user_id/subscription_id/purpose`.
   - Add `student_exam_submissions.effective_deadline/shuffle_seed/finalize_reason` and backfill `effective_deadline` for open attempts.
   - Add `proctoring_settings` (default OFF for new exams; existing exams get LIGHT so they keep current behaviour).
   - Ship the fixes in section 8.8.
2. **M2 — One tenancy model.**
   - Create a SOLO organisation for every teacher who has personal classes or a subscription.
   - Set `organization_id` on their classes and exams.
   - Copy `teacher_subscriptions` → `account_subscriptions` and `overrides` → `feature_overrides`.
   - Rename plan feature keys to the namespaced keys.
   - Create `org_settings` and a default branch per org.
   - Merge `payment_history` into `payments`.
3. **M3 — Academic structure.**
   - Create a default session ("2026") per org and one default section ("A") per class.
   - Copy `class_students` → `enrolments`, keeping status.
   - Merge `class_teachers` and `class_subject_teachers` into `course_offerings + offering_teachers` (one offering per section + subject; teachers deduplicated; a class teacher without a subject teaches every subject, and the earliest becomes the section's class teacher where class teachers are on). `organization_teacher_subjects` is not an assignment and stays (P2-03).
   - Backfill `exams.session_id`.
4. **M4 — Files to S3.**
   - Copy `./uploads` to S3 under `org/{orgId}/legacy/` and create `file_objects` rows.
   - Rewrite URLs in `exam_questions.image_url`, option and matching JSON, and discussion attachments.
   - Keep the local `/uploads` route read-only for one release.
   - **Built in P2-07:** `pnpm files:migrate-legacy` (in the container: `node dist/src/files-migrate-legacy.js`), a dry run unless `--apply`. It finds old links (`/uploads/…`, direct S3 URLs and `/uploads/content?key=…`) in exam questions and in Mongo discussion posts and private messages, copies each file to `org/{orgId}/legacy/{old key}`, records it (unique `legacy_key`, so a re-run reuses it) and rewrites the link to `/api/v1/files/{id}/content`. It logs found / copied / reused / missing / no organisation / rewritten per source and never deletes the old files.
5. **M5 — Chat tables.** Verify that MongoDB holds every post, comment and message (counts by class), then mark the four PostgreSQL chat tables read-only.
6. **M6 — New epics.** Only additive tables, released per epic: Foundations → Attendance → Homework → Calendar → Syllabus → Performance → Resources → Communication upgrades → Integrity → IELTS.
7. **M7 — Contract.** Drop the 9 legacy tables in 9.12 one release after their replacement went live, after a final backup snapshot.

**Open items for the team:**

- **SMS quiet hours (section 7):** confirm the 10 PM–7 AM hold, apart from the 11:59 PM absence message.
- **Default proctoring level for existing exams in M1:** LIGHT is proposed so live behaviour doesn't change silently.
- **Who installs the ZKTeco agent:** our team or the customer. This affects onboarding and support costs.
