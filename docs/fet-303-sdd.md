# FET-303 Software Design Description (SDD)
## Analytics Endpoint & Signed Calendar Feeds

**Blueprint ID:** `FET-303`  
**Modules:** `src/server.ts` (analytics route, calendar route, `buildIcsFeed`), `docs/openapi.yml`

---

## 1. Analytics Route — `GET /api/jobs/:jobId/analytics`

Mounted inline in `src/server.ts` after the allocations route (protected by global `authenticate`).

### Data flow
1. Validate `jobId` via `JobIdParamSchema` (UUID).
2. Fetch job row: `SELECT id, project_id, status, soft_conflict_weight FROM timetable_jobs WHERE id = $1`. `404` if missing; `400` if no `project_id`.
3. Fetch allocations: `SELECT * FROM timetable_allocations WHERE job_id = $1 ORDER BY day_name, hour_name, fet_activity_id`.
4. Fetch reference data for the project: `project_days`, `project_hours`, `rooms`, `teachers`, `student_sets` (each ordered).

### Computations (in-memory, O(allocations))

**Room occupancy matrix**
- `matrix[day][hour] = [roomName, ...]` for every placement with a room.
- `usedSlots` = distinct `(day, hour, room)` placements.
- `totalSlots = days × hours × rooms`, `unusedSlots = totalSlots − usedSlots`, `utilizationPercent = usedSlots/totalSlots`.

**Teacher workload equity**
- `teacherHours[t]` = sum of `duration` over allocations where teacher `t` appears in `teachers` JSONB array.
- `meanWorkload`, `varianceWorkload` (population), `stdDevWorkload`, `coefficientOfVariation = stdDev/mean`.
- `equityScore = 1 / (1 + cv)` (1 = perfectly equitable).

**Student gap histograms**
- For each student set × day, sort allocations by hour order; gap = `hourIndex(curr) − hourIndex(prev) − duration(prev)` when positive.
- `gapHistogram[gapSize] += 1`, `totalGaps`, `averageGap`.

**Timetable Quality Index (0–100)**
- Placement (30%): all returned allocations are placed → fixed 30.
- Utilization (20%): `20 × min(utilization/100, 1)`.
- Equity (25%): `25 × equityScore`.
- Gaps (25%): `25 × 100` if no gaps, else `25 × max(0, 100 − avgGap × 10)`.
- `TQI = clamp(round(sum), 0, 100)`.

### Response shape
`JobAnalyticsResponse`: `{ jobId, projectId, status, computedAt, roomOccupancy, teacherWorkload, studentGaps, qualityIndex }`.

---

## 2. Calendar Feed Route — `GET /api/projects/:id/calendar/:type/:name.ics`

Mounted in `src/server.ts` **before** the global `authenticate` middleware, because external calendar applications cannot present a session cookie. Authorization is instead a signed, time-limited URL token.

### Token validation
- Required query params: `exp` (unix seconds), `token` (base64url).
- `message = "${id}:${type}:${name}:${exp}"`.
- `expected = base64url(HMAC-SHA256(JWT_SECRET, message))`.
- Compare with `timingSafeEqual`; reject `401` if missing, expired (`exp <= now`), or mismatched.
- Valid types: `teacher`, `student`, `room`, `group`; else `400`.
- Project must exist via `resolveProject(id)` (UUID or slug); else `404`.

### Feed generation (`buildIcsFeed`)
- Allocations come from the project's latest `DONE` job (`timetable_allocations`).
- Filter allocations by type:
  - `teacher` / `student` / `group`: entity name present in `teachers`/`students` JSONB array.
  - `room`: `room_name === name`.
- Base date = most recent Monday 00:00 UTC. Day name → weekday offset (Monday=0). Hour name → parsed `HH:MM`. `DTSTART` = base + dayOffset + start time; `DTEND` = start + `duration` hours.
- Each event: `UID`, `DTSTAMP`, `DTSTART`, `DTEND`, `RRULE:FREQ=WEEKLY;COUNT=8`, `SUMMARY`, `LOCATION`, `DESCRIPTION` (subject, teachers, students, activity id).
- Calendar wrapper: `BEGIN:VCALENDAR ... END:VCALENDAR`, `VERSION:2.0`, `METHOD:PUBLISH`, `X-WR-CALNAME`, `X-WR-TIMEZONE:UTC`.
- ICS special characters escaped (`\`, `;`, `,`, `\n`).
- Response: `Content-Type: text/calendar; charset=utf-8`, `Content-Disposition: attachment`.

---

## 3. Security Notes
- Calendar tokens are bound to a specific `(id, type, name, exp)` tuple; tampering with any component invalidates the signature.
- `JWT_SECRET` is the signing key; never logged or exposed.
- Feeds are read-only (GET only); no write surface.
