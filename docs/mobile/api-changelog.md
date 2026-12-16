# API changelog for the mobile app

Newest first. Each entry: the date it reached beta, the PR, what changed, and what the app should do. Only additions; nothing here removes or renames a field (see [api.md](api.md) §10).

## 2026-12-17 — online tests for the class teacher

The class teacher of a section now sees, read-only, the online tests that reach it (made by any teacher), with results for that section's students only. A subject teacher still sees only the tests they made.

- **`view_only`** (boolean) on `GET /exams` and `GET /exams/class/:id` items, `GET /exams/:id`, `GET /exams/grading/list` items, `exam` of `GET /exams/grading/:id` and of its `/roster`, and `submission` of `GET /exams/grading/:id/submissions/:submissionId`. When true, hide edit, enable/disable, share, live monitor, grading and publishing (the API answers 403), and open answers read-only.
- Counts on these items and summaries cover only the caller's section when `view_only` is true. Another section's submission answers 403.

## 2026-12-17 — who sees which subject

A subject teacher now sees only the subjects they teach in a section; the section's class teacher sees every subject of it, read-only; owners, admins and assistants see everything.

- **Scores:** `GET /scores/sections/:id` and `GET /scores/students/:id` carry `view`: `FULL` or `OWN_SUBJECTS`. With `OWN_SUBJECTS` only the teacher's subjects are listed, and `overall` has only `attendance_pct` (the rest null), `position` is null, `at_risk` is empty and `trend` is empty. Hide those parts.
- **Report cards:** only the class teacher and managers make them; others get 404. `GET /scores/sections?full=true` lists only the sections the caller may make cards for.
- **Homework:** a class teacher now sees the section's other subjects' homework and hand-ins with `can_edit: false`; changing, marking, reminding or publishing scores answers 403 `HOMEWORK_READ_ONLY`. A plagiarism match has `can_review`; when false, show the decision without the review form.
- **Paper exams and behaviour:** a class teacher can open the section's other subjects with `can_edit: false` (403 `OFFLINE_EXAM_NOT_ALLOWED` / `RESULTS_NOT_ALLOWED` on change). `GET /offline-exams/subject-classes?scope=visible` lists those subjects too, each with `can_edit`; without `scope` it is unchanged (subjects the caller may add exams to).
- **Resources:** a class teacher sees the section's other subjects' resources (`can_edit` unchanged: creator or manager).
- **Online tests:** see the entry above.

## 2026-12-15 — your feature requests (issue #373)

- **New `GET /me/feature-requests`:** the current workspace's latest request per feature, for owners and admins (others get 403 `FEATURE_REQUEST_NOT_ALLOWED`, as for `POST`). Each item is `{ feature_key, status, note, decision_note, created_at, handled_at }`.
- **`status` is one of:**
  - `PENDING`;
  - `REJECTED`, with `decision_note` as the reason;
  - `GRANTED`, closed while the feature is on;
  - `CLOSED`, closed without switching it on, or the switch has since ended.
- **After a rejection,** a new `POST` makes the newest request count again.

## 2026-11-24 — account deletion (issue #358)

- New `GET /me/account-deletion`, `POST /me/account-deletion/otp` and `POST /me/account-deletion`. See [api.md](api.md) §3.7 for the answers and codes.
- New error codes: `INVALID_PASSWORD` and `OWNER_MUST_TRANSFER`. A 409 carries the owner's organisations in `details.organizations`.
- A deleted person shows as "Deleted user" wherever the school's history names them, for example in marks, chat and class lists.

## 2026-11-23 — result codes and the IELTS true/false name (issues #351, #353)

- `GET /student/exams/:id/result`:
  - answers 403 `RESULT_NOT_PUBLISHED` while the teacher hasn't published results of a test with written answers;
  - answers 403 `EXAM_OUTSIDE_WORKSPACE` when the test belongs to another workspace than the one chosen.

  Other 403s keep their message only.
- IELTS True / False / Not Given in the academic wizard is `subType: "true-false-not-given"`, as the app already sends. The web was fixed to send the same (#353). The new IELTS builder (`/ielts/tests`) uses its own group type `TFNG`.

## 2026-11-18 — homework uploads work (issue #349)

- `POST /files/presign` now accepts `purpose: "HOMEWORK"`. It was missing from the upload rules, so homework files could not be uploaded from the web either.
- Accepted types: images (`image/jpeg`, `image/png`, `image/webp`, `image/gif`) and documents (`application/pdf`, Word `.doc` and `.docx`, `text/plain`), up to 20 MB each.
- Other types answer 400. The answer has the same shape as for other purposes (`file`, `upload`, `storage`).

## 2026-11-17 — error codes for sign-up, verification, reset and sign-in (issue #345)

Errors keep their English `message`, and now carry a `code`. See [api.md](api.md) §3.
- **Sign-up:** `PHONE_ALREADY_REGISTERED`, `EMAIL_ALREADY_REGISTERED`, `OTP_SEND_FAILED`.
- **Codes:** `ACCOUNT_NOT_FOUND`, `PHONE_ALREADY_VERIFIED`, `OTP_INVALID`, `OTP_EXPIRED`, `OTP_LOCKED` (429).
- **Sign-in (401):** `INVALID_CREDENTIALS`, `ACCOUNT_NOT_VERIFIED`, `ACCOUNT_DISABLED`.
- There is no organisation-name clash check, so no `ORGANIZATION_ALREADY_EXISTS`.
- **Resending a code:** repeat the sign-up request. It is the intended way, within 3 SMS an hour.

## 2026-11-17 — IELTS courses, branch managers, solo IELTS (P12-01 to P12-05)

[openapi.json](openapi.json) is refreshed. New or changed for the app:
- `GET /ielts/courses`, `GET /ielts/courses/:id` (and `POST`, `PATCH`, `DELETE` for staff): IELTS courses with branch, dates, status (UPCOMING, RUNNING, ENDED), modules, seats and teachers. Students get their own courses.
- **New role** `BRANCH_MANAGER` in `member_role`. Branch managers are refused (403 `NOT_FOR_BRANCH_MANAGERS`) everywhere except the plan, the workspace type and labels, and IELTS courses of their branch. Show them only what answers.
- **Sign-in:** the sign-in and refresh answers carry `workspace_type` (ACADEMIC or IELTS), also for personal sessions (solo IELTS trainers and their students). Use it for the menu.
- **IELTS workspaces:** the guardian endpoints answer 403 `GUARDIANS_OFF` unless the organisation switched guardians on; leave requests answer 403 `NOT_IN_IELTS`.
- **Enrolment:** it can answer 409 `SECTION_FULL` when a course is full.

## 2026-11-17 — version check and API description (PM-03, PM-05)

- `GET /app/version?platform=ANDROID|IOS&current=<version>` (no sign-in). Call it at start-up: `update: REQUIRED` means show an "Update the app" screen and stop; `OPTIONAL` means suggest it. Nothing is set on beta yet, so every version is fine.
- [openapi.json](openapi.json): every endpoint, request and answer as OpenAPI 3. It is refreshed with every release.

## 2026-11-17 — answers to the app's first questions

No API change. [api.md](api.md) now states:
- the access token lasts 30 minutes;
- the organisation is in the token, and the header must match it;
- students may call `/me/entitlements`;
- proctoring uses the default namespace;
- check-in is one endpoint, with no selfie and no offline check-in (§6a).

design.md marks its older plan lines as superseded.

## 2026-11-17 — signed-in devices (PM-01)

- Every login is its own device: the web and the app no longer sign each other out.
- `POST /auth/login`, `/auth/login/organization` and `/auth/refresh` accept `device: { platform, name, app_version }`. Send it from the app (`platform` ANDROID or IOS).
- The refresh token **rotates** on every refresh and workspace switch. Store the new one each time. A replaced token works for 60 s; used later, it signs the device out.
- New: `POST /auth/logout`, `GET /auth/sessions`, `DELETE /auth/sessions/:id`, `POST /auth/sessions/revoke-others`. See [api.md](api.md) §3.
- Changing the password signs out the other devices; a password reset signs out all of them.
- The access token has a new claim `sid` (this device's id).

## 2026-11-16 — the guide

- First version of [api.md](api.md): base URLs, envelope and error codes, sign-in and workspaces, entitlements, labels, language, files, Socket.IO, rules, and the planned mobile server work (§9).
