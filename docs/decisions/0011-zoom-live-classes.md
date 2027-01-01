# 0011 — Live classes and attendance: Zoom app, registrants, join links, webhooks

- **Status:** Proposed · 2027-01-01 · waiting for the owner's review
- **Settles:** [roadmap §6](../plan/05-roadmap.md#6-decision-backlog-adrs) item 0011; LIV-01…07 and LIV-09; ATT-01…03; SET-04; the `MeetingProvider` row of [03-architecture](../plan/03-architecture.md). Outlines LIV-08 and ATT-04.

Zoom facts below were read in Zoom's own documentation on 31 December 2026 and 1 January 2027 and are linked. **⚠ marks what the documentation does not settle and only a real account can prove**; §13 lists all of them. Nothing here has talked to Zoom yet.

## Context

Teachers already use Zoom. Three things go wrong there today: the meeting link is shared with people who did not pay, nobody knows who "iPhone 7" is, and attendance is copied by hand. ReMix must let in exactly the students who pass `canAccess` ([ADR 0008](0008-fee-ledger.md)), under their own name, and write the attendance itself.

Three facts shape the design. Students have no email address in ReMix, and Zoom wants one to register somebody. Fees are paid per month, while a Zoom series runs for months. And attendance leads to an SMS to parents, so a wrong "absent" is worse than a missing one.

## Decision

### 1. Connection (LIV-01, SET-04)

- **One Zoom "General app" of ReMix, user-managed**, [installed by OAuth](https://developers.zoom.us/docs/integrations/oauth/). Zoom keeps [separate development and production credentials](https://developers.zoom.us/docs/build-flow/create-oauth-apps/) for it. User-managed means the app acts for the one Zoom user who connected, not for a whole Zoom account.
- **One Zoom account per institute** in R1, connected by the owner (`settings.manage`). One institute is mostly one teacher, and the design shows one card. Tables refer to a connection id, so an account per teacher can be added later without a rewrite.
- Consequence: [a Pro user hosts one meeting at a time](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0068522). ReMix refuses to schedule two overlapping live classes on one connection.
- A Zoom user can be connected to **one institute at a time**. By default Zoom accepts only the [most recently issued token of a user](https://developers.zoom.us/docs/integrations/oauth/), so two institutes would keep logging each other out. The second one gets a 409, and ReMix drops the new tokens without revoking them. The first institute may then have to reconnect ⚠.
- Before saving, ReMix reads the Zoom user. A **Basic (free)** user is refused with an explanation, because [registration needs a licensed host on a paid plan](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0065026).

**Scopes**, all user-level and granular, each used by a named feature:

| Scope | For |
| --- | --- |
| `user:read:user` | which Zoom user and plan is connected |
| `user:read:settings` | how many people fit into a meeting |
| `meeting:write:meeting` · `meeting:update:meeting` · `meeting:delete:meeting` | schedule, change, cancel |
| `meeting:read:meeting` | a fresh host link; the `meeting.started` / `meeting.ended` events |
| `meeting:write:registrant` · `meeting:delete:registrant` | let a paid student in, take one out |
| `meeting:read:participant` | the joined / left events |
| `meeting:read:list_past_participants` | the final participant list |

We do **not** ask for `report:read:…:admin`. The [report endpoint](https://developers.zoom.us/docs/api/meetings/) exists with an admin scope only; [`GET /past_meetings/{id}/participants`](https://developers.zoom.us/docs/api/meetings/) returns the join and leave times we need with a user-level scope. `meeting:read:registrant` is added only if ⚠ test 2 shows that it is needed.

**OAuth state and callback.** Institutes have many addresses, Zoom gets **one fixed redirect address** on the platform host: `https://admin.remix.lk/api/v1/integrations/zoom/callback`.

1. The owner presses Connect on their own address. The API makes a random 256-bit state, stores only its hash with tenant, user, session and a 10 minute expiry, and returns Zoom's authorize address.
2. Zoom sends the browser to the callback. The callback has no session of this institute (cookies are host-only), so it **decides nothing**: it finds the institute by the state hash and redirects to that institute's own admin address, read from our database and never from the request. Code and state travel in the URL **fragment**, which browsers do not send to servers.
3. The admin page removes the fragment from the address bar and POSTs code and state to the API. Only now, with session, CSRF check, permission, same tenant, same user and an unused state, is the code exchanged. The state is used up in the same transaction.

A stolen code or a link sent to another owner fails in step 3. Callback replies carry `Cache-Control: no-store` and `Referrer-Policy: no-referrer`; the query string is never logged. Without a known state (someone installs from the Marketplace page) the callback shows "Open ReMix and connect from Settings".

### 2. Tokens

- [Access tokens live one hour, refresh tokens 90 days, and every refresh returns a new refresh token that must replace the old one](https://developers.zoom.us/docs/integrations/oauth/).
- Both are stored as one sealed JSON value in `tenant_integrations` (kind `zoom`) with the existing secret box. The box binds a secret to the tenant only, so the JSON also holds its purpose and connection id, and both are checked after opening.
- **One refresh at a time:** `SELECT … FOR UPDATE` on that row, read again, refresh only if it is still old, save, commit. Others wait for the lock and find the new token. The call to Zoom has a 5 second limit. A row lock also works across API and worker, which an in-process lock does not.
- If Zoom answers but our commit is lost, the old refresh token may be dead ⚠. Like `invalid_grant`, this leads to `needs_reconnect`: a visible state, never a silent retry loop.
- A daily job refreshes connections that were not used for 30 days, so 90 days never pass.
- Tokens, codes, states, join links and host links never enter logs, errors, audit rows, job payloads or responses. Provider errors carry an operation and a reason from a closed list, never Zoom's body.
- In the code, tokens exist only behind `MeetingAuthProvider`, used by the one service that holds the lock. `MeetingProvider` takes a connection id, so nothing else can see a token.
- Access tokens go in the header and the refresh token in the form body, never in a URL.

**Disconnect** (owner, after a warning that names the number of upcoming classes): delete upcoming Zoom meetings as far as Zoom answers, [revoke](https://developers.zoom.us/docs/integrations/oauth/), then erase tokens, email, Zoom ids, join links and aliases. The local erase happens even when Zoom is down.
**Deauthorization** (the owner removed the app inside Zoom): the same erase without calls to Zoom. Zoom [requires the deletion of the user's data and sends this event for production apps](https://developers.zoom.us/docs/integrations/oauth/).
Kept in both cases: class sessions and attendance. They are the institute's own school records about its students, not data of the Zoom user. The owner should have this reading checked together with the privacy policy. Upcoming classes stay and show "Zoom is not connected".

### 3. Students have no email

[`email` and `first_name` are required](https://developers.zoom.us/docs/api/meetings/) to add a registrant. ReMix sends a **random alias per registration**: `r-<26 random characters>@<a subdomain of ours that accepts no mail>`.

- The alias says nothing about the student. It is not derived from the number, name or phone.
- The domain is ours and has a null MX record, so mail can reach nobody, not even us. A made-up address at another domain could belong to a stranger.
- `registrants_confirmation_email` and `registrants_email_notification` are off as well. Two independent reasons why nobody gets mail.
- Every registration gets a new alias. Registering again after a reversal therefore never revives an old link, and Zoom's [limit of 3 registrations a day for the same registrant and meeting](https://developers.zoom.us/docs/api/rate-limits/) is not reached.
- Zoom learns the student's name and number. It gets no phone, school, age or fee. The privacy policy must name Zoom as a recipient.

Zoom documents no rule against such addresses, and [an address entered at registration is shown to the host for that meeting](https://developers.zoom.us/docs/api/using-zoom-apis/). That Zoom accepts them is ⚠ unproven. If it does not, the fallback is a mailbox domain that receives and discards.

### 4. The name "Nimali Perera · BR-1042"

ReMix registers `first_name = "Nimali Perera"`, `last_name = "· BR-1042"`. Whether students can rename themselves is **not** ours to set:

- It is the Zoom setting ["Allow participants to rename themselves"](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0065345), available from the free plan up. The documented meeting settings have no such field, and the user settings a user-level app can read do not show it.
- So the owner must switch it off once, in Zoom. ReMix explains how and cannot verify it.
- A student who is signed in to Zoom may appear under their own Zoom profile name ⚠. Hosts can always rename people.

**We may say:** "Students join with the name and number from ReMix. Switch off renaming in Zoom to keep it that way." **We must not promise** a guaranteed lock or proof of identity. Design 10a's text "name lock needs a paid Zoom plan" is not exact: *registration* needs a paid plan, the rename setting does not. Attendance never trusts the displayed name; it matches the registration.

### 5. One Zoom meeting per class session

"Repeat every Saturday" is a repeat **in ReMix**. Each date is its own `class_sessions` row with its own Zoom meeting (type 2). We do not use Zoom's recurring meetings, because

- a registration for a series would carry a student into November who paid only for October;
- one moved or cancelled date stays a small change;
- each participant list belongs to exactly one class.

Cost: one meeting call per class. Zoom allows [100 create or update calls per user and day according to the endpoint pages](https://developers.zoom.us/docs/api/meetings/), and [300 on paid plans according to the rate-limit page](https://developers.zoom.us/docs/api/rate-limits/). We plan for 100. ReMix creates session rows up to 8 weeks ahead and the Zoom meeting 14 days before the class.

Meeting settings: registration required with **manual approval** (`approval_type 1`), and ReMix's own registrants marked `auto_approve`. Somebody who finds Zoom's registration page then only lands on a waiting list. Also: passcode on, join before host off, waiting room off (nobody can admit 200 students), several devices off, `meeting_authentication` off (students have no Zoom account), host emails about registrations off.

The documentation says [`join_url` is not returned with manual approval](https://developers.zoom.us/docs/api/meetings/), while [Zoom's own guide shows it returned with `auto_approve`](https://developers.zoom.us/docs/isv/workflows/join-meeting-reg/) ⚠. If it is missing, ReMix reads it with *Get a registrant* and one more scope.

### 6. Who is registered (LIV-03)

**Only `canAccess(student, class, month of the session)`.** The month is the Colombo month of the session's date. There is no second rule and no copy of the answer.

| What happens | What ReMix does |
| --- | --- |
| Meeting created | registers every enrolled student who passes |
| Student pays (cash, slip, card) | the existing payment-committed hook queues a sync for that student; works until the class ends |
| Payment reversed, enrolment ended, student archived | registrant deleted at Zoom and the link erased. The join request checks again by itself, so a lost job opens nothing. Somebody already inside is not thrown out |
| Time or duration changed | the Zoom meeting is changed, links stay valid ⚠ |
| Class cancelled | Zoom meeting deleted without Zoom's reminder mails, links erased. No absences, no SMS |
| Repeat reaches an unpaid month | that date is its own session; the student is not registered until the month is paid |
| A hook or job is lost | a sweep compares "should be" with "is" every 10 minutes for classes in the next 24 hours, and daily for the rest |

Limits: [4,999 registrants per meeting, registration calls are "light" (30 per second on Pro), limits are per Zoom account and shared with its other apps](https://developers.zoom.us/docs/api/rate-limits/). Calls for one institute run one after another, and a 429 waits.

**Seats are the real limit:** [Pro holds 100 people](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0068002), while the designs show 155 to 240 invited. ReMix reads the capacity and warns when more students are invited than fit. It does not block: not everyone comes.

Create calls have no idempotency key at Zoom. If the answer to *create* is lost, an empty meeting can remain in the teacher's Zoom list. Nobody is registered in it. For a registrant, a lost answer leaves one registration whose link nobody has.

### 7. Join link and host link (LIV-04, LIV-05)

- The student's link is personal. It is sealed like a token and bound to its registration row.
- It leaves the API in one place only: `POST /me/live/:id/join`, from **10 minutes before the start** until the end. The request checks session, enrolment, `canAccess` and the time on our clock. `no-store`, rate-limited, never logged. Lists say "you can join", never where.
- Paid but not registered yet: the answer is `preparing` and the sync is queued first.
- Before the time: 409 `JOIN_NOT_OPEN`. Not paid: 403 `PAYMENT_REQUIRED`. Another class or institute: 404.
- A personal link can still be handed to a friend. The friend then appears under the student's name and the student cannot use a second device. We reduce sharing; we do not end it.
- "Join in the browser" uses the same link. Zoom's own page offers the browser if the account allows it ⚠.
- The **host link** makes whoever opens it the host of the owner's Zoom account for that meeting. It is never stored. Staff with `live.write` on that class get a fresh one per click (Zoom's link [works for two hours](https://developers.zoom.us/docs/api/meetings/)), and each click is audited without the link. No student endpoint has a field for it.

### 8. Webhooks

One address: `POST /api/v1/webhooks/zoom`. Events: `meeting.started`, `meeting.ended`, `meeting.participant_joined`, `meeting.participant_left`, `app_deauthorized`. Subscribed "only for users who have added this app".

- **Signature** over the raw bytes: [`v0=` + HMAC-SHA256 of `v0:{timestamp}:{body}`](https://developers.zoom.us/docs/api/webhooks/) with the webhook secret token, compared in constant time before anything is parsed.
- **Address validation:** the `endpoint.url_validation` event is answered with the plain token and its HMAC, only after the signature matched. Zoom [repeats it every 72 hours and switches the address off after 6 failures](https://developers.zoom.us/docs/api/webhooks/), so its failures raise an alert.
- **Time window:** Zoom prescribes none. We take 5 minutes in both directions. Zoom [retries after 5, 20 and 60 minutes, only on 5xx or no answer](https://developers.zoom.us/docs/api/webhooks/); whether a retry carries a new timestamp is ⚠ unknown. A refused retry costs nothing, because the final list repairs attendance (§9). One exception: a **deauthorization** is accepted for 24 hours, since losing it would leave data behind. It is ignored when it is older than the current connection, so a replay cannot disconnect anyone.
- **Which institute:** by `host_id` (or `user_id` for a deauthorization), looked up among our connections. The lookup without a tenant returns a tenant id and nothing else. Then, inside that tenant, the meeting id must be one of ours. Anything unknown gets 200 and changes nothing.
- **Duplicates and order:** an event is written as a visit keyed by Zoom meeting instance and the participant's id in it. A joined event sets the join time, a left event the leave time, in any order and any number of times. Attendance is always computed again from all visits. That makes the separate `provider_events` inbox unnecessary for Zoom, and no raw payload with names is kept.
- Zoom wants an answer within 3 seconds: the request writes one row, the rest is a job.

### 9. Attendance from Zoom (LIV-06, ATT-01)

Webhooks give the live counter. **The participant list after the class decides.** The list replaces the webhook visits of the same meeting instance. It is asked for again while [durations are still 0](https://developers.zoom.us/docs/api/meetings/), because Zoom may need time for large classes.

Matching: registrant id, otherwise the alias ⚠. Never the name. The host and staff are left out. People who match nobody are counted and shown as "not recognised".

- **The class** runs from the later of planned and real start to the earlier of planned end and real end. A teacher who starts late or stops early makes nobody late or absent. If the host ends and restarts the meeting, both parts count.
- **Time in class** is the union of the student's visits inside that window. Coming back adds up; two devices at once count once.

| Status | Rule, first match wins |
| --- | --- |
| Absent | no visit inside the class |
| Late | first joined more than **10 minutes** after the start (setting, 0–60) |
| Left early | was inside for less than **75 %** of the class (setting, 50–100) |
| Present | everybody else |

Late comes before left early: a student who came 30 minutes late and stayed to the end did not leave early. The time in class is always shown next to the status.

**When a student becomes Absent:** only after the class is over and the final list was read, and only if the student was invited. No list, no absences: the register says "Zoom has not answered yet" and staff can mark by hand. A meeting that never started makes nobody absent. A student who had not paid is "not invited", not absent.

For **hall and hybrid** classes nobody becomes absent by itself. Staff close the register ("Mark the rest absent"). In a hybrid class Zoom fills in the online students first.

### 10. Absent SMS (LIV-07)

- Off until the owner switches it on, because every SMS costs money.
- Queued 15 minutes after the absence is final. The job reads the status again and sends nothing if it was corrected.
- Only between 07:00 and 21:00 Colombo time; later ones wait for the morning.
- To guardians with SMS switched on and a `+947…` number. Paid from the wallet; an empty wallet stops it visibly.
- **Once only:** the key is `absent-<attendance id>-<guardian id>`, the existing SMS idempotency. A change from absent to present and back sends nothing new. The register shows that an SMS went out.
- **Held back when somebody was not recognised.** If the final list has people who match nobody, one of them may be the "absent" student. The SMS then wait until staff have checked and closed the register.

### 11. Manual marking wins (ATT-02)

There is one attendance record per student and session with two values: the automatic one and the manual one. The effective status is the manual one if it exists. Zoom updates only the automatic value, so a late import never overwrites a person's decision, and "use Zoom's value" simply removes the manual one. Each manual change writes an audit row with student, session, old and new status and who did it. The person in the room knows more than Zoom: a student may sit next to a friend's phone.

### 12. How recordings and QR will fit

- **LIV-08 recordings:** `recording.completed` queues a job that lets Bunny fetch the file into the institute's collection and creates a normal `paid` lesson of that class and month ([ADR 0010](0010-protected-video.md)). It needs cloud recording in the teacher's plan, one more scope (`cloud_recording:read:recording`), and so a new Zoom review. The option stays hidden until then.
- **ATT-04 QR:** the staff phone reads the QR code on the student card and writes the same attendance record with source `qr` as an automatic value. Manual still wins.

### 13. Only a real account can prove

| # | Question | If the answer is bad |
| --- | --- | --- |
| 1 | Are alias addresses at a no-mail domain accepted, and is really no mail sent? | a domain that receives and discards |
| 2 | Is `join_url` returned with manual approval and `auto_approve`? | read the registrant, one more scope |
| 3 | Do `registrant_id` or the alias arrive in events and in the past list, also for students signed in to Zoom? The list documents `registrant_id` only through `include_fields` | not recognised → staff check; SMS held |
| 4 | Which name appears for a signed-in student? | text for teachers |
| 5 | Do links survive a changed time? Is a deleted registrant's link dead at once? | register again; our join check still holds |
| 6 | With several devices off, can a student come back after the network dropped? | allow several devices |
| 7 | Are webhook retries signed with a new timestamp? | final list repairs it |
| 8 | Does a second connect kill the first institute's tokens? Does a lost refresh answer? | "reconnect" state |
| 9 | How long until the past list is complete for 200 students? | longer retry |
| 10 | Does the personal link offer the browser on phones? | text for students |

Zoom's published event examples are mostly empty strings. Our fixtures have the documented **shape** with invented values and are labelled so. They do not meet the exit criterion "recorded webhook fixture set".

## Data model

No migration is written in this track. Every table has `tenant_id`, RLS and composite foreign keys as usual.

| Table | Holds | Track |
| --- | --- | --- |
| `class_sessions` | one date of a class: class, starts_at, duration, place, scheduled/cancelled, series, register closed by/at. Unique per class and start among those not cancelled. **New:** [03-architecture](../plan/03-architecture.md) named it, the code had only the weekly `class_schedules` | 5-A |
| `attendance` | one row per session and student: automatic status + source, manual status + who + when, effective status (generated), joined_at, seconds_present, absent SMS time | 5-A |
| `attendance_settings` | late minutes, minimum percent, absent SMS on/off | 5-A |
| `zoom_connections` | Zoom user id, account id, email, plan, capacity, status, connected by/at. Active Zoom user unique over all institutes. RLS enabled but **not forced**, as for `lesson_videos`, for the one lookup that returns a tenant id | 5-B |
| `zoom_oauth_states` | hash, tenant, user, session, expires, used. Not forced, same reason | 5-B |
| `session_series` | the weekly repeat: weekday, time, duration, until | 5-C |
| `live_sessions` | session, connection, Zoom meeting id, sync state, real start/end, list imported at, not recognised | 5-C |
| `live_registrants` | session, student, registrant id, alias, sealed join link, state | 5-C |
| `live_visits` | session, meeting instance, participant id, student (or null), joined, left, from event or list. Deleted after 90 days | 5-E |

## Alternatives

- **Admin-managed app:** gives the report API, but needs a Zoom admin and rights over a whole account. Too much for one teacher.
- **Server-to-Server OAuth:** works only inside one's own Zoom account.
- **Meeting SDK inside our page:** more control over names, but a large second product on weak phones. Possible later.
- **Recurring Zoom meetings:** see §5.
- **The student's number in the alias:** easier to match, but tells every recipient of the address who it is.
- **Exchange the code in the callback:** shorter, but the callback cannot know whether the browser belongs to the owner who started.
- **Zoom wins over manual:** a later import would silently undo a teacher's correction.
- **Attendance from webhooks only:** one lost event would send a wrong SMS.

## Consequences

- A published app needs [Zoom's review](https://developers.zoom.us/docs/distribute/app-review-process/). Until then a [beta app](https://developers.zoom.us/docs/distribute/sharing-private-and-beta-apps/) can serve pilots for a limited time, also after Zoom's approval. Adding a scope later means another review, so the list above should be right the first time.
- Institutes need Zoom Pro or better, and a larger plan for classes of more than 100.
- Teachers set one thing in Zoom by hand (renaming).
- A Zoom outage stops joining new registrants, not ReMix: links that are already stored still work.
- One more sub-processor sees student names and numbers.
