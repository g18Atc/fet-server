# FET-303 Software Requirements Specification (SRS)
## Analytics Endpoint & Signed Calendar Feeds

**Blueprint ID:** `FET-303`  
**Milestone:** Milestone 3 (Sprint 3): Polish, Analytics, E2E & Production Release  
**Sprint Window:** `2026-12-21` → `2026-12-25`  
**Epic:** `E3.2 Analytics`  
**Priority:** `P1` (`5 SP`)  
**Owner Role:** `BE-2`  
**Dependencies:** `FET-110`

---

## 1. Functional Requirements

### FR-1: Timetable Quality Analytics
- `GET /api/jobs/:jobId/analytics` computes institutional KPIs for a solved timetable job.
- Returns `day × hour` room occupancy matrix (which rooms are occupied per slot), unused slot count, total/used slots, utilization percentage.
- Returns teacher workload equity: per-teacher assigned hours, mean, variance, stdDev, coefficient of variation, and an equity score.
- Returns student gap histograms: count of gaps (in hours) between consecutive activities per student set per day, total gaps, average gap.
- Returns a composite **Timetable Quality Index (TQI)** scaled 0–100.
- Requires JWT authentication (`bearerAuth`).

### FR-2: Analytics Performance
- Full institutional KPI computation must complete in **< 100 ms** for schedules with 500+ allocations.

### FR-3: Signed iCalendar Feeds
- `GET /api/projects/:id/calendar/:type/:name.ics` returns an RFC-5545 `.ics` feed.
- Supported types: `teacher`, `student`, `room`, `group`.
- Read-only subscription feed for Google Calendar, Outlook, and Apple Calendar.
- Access controlled by a signed, time-limited URL token: `?exp=<unix_seconds>&token=<base64url(HMAC-SHA256(secret, "<id>:<type>:<name>:<exp>"))>` where secret is the server `JWT_SECRET`.
- Invalid/missing/expired token → HTTP `401`; unknown project → `404`; invalid type → `400`.
- Feed content: one `VEVENT` per matching allocation with weekly recurrence (`RRULE:FREQ=WEEKLY;COUNT=8`), `DTSTART`/`DTEND` derived from day/hour, `SUMMARY`, `LOCATION`, `DESCRIPTION`.
- Content-Type: `text/calendar; charset=utf-8`.

### FR-4: Authorization
- Analytics requires an authenticated session (protected by global `authenticate` middleware).
- Calendar feeds are signed-token protected (no session cookie required) so external calendar applications can subscribe.

---

## 2. Non-Functional Requirements

- **NF-1 (Performance):** Analytics KPIs for 500+ allocations computed in < 100 ms.
- **NF-2 (Validity):** Generated `.ics` feeds pass RFC-5545 validation and import into Google Calendar & Outlook.
- **NF-3 (Determinism):** ICS feeds are deterministic for a given job state; weekly recurrence count fixed at 8.
- **NF-4 (Security):** Calendar feed tokens are HMAC-SHA256 signed and time-bounded; cannot be forged without `JWT_SECRET`.

---

## 3. Acceptance Criteria
- [x] Analytics endpoint computes full institutional KPIs in < 100 ms for 500+ allocation schedules.
- [x] Generated `.ics` feeds pass RFC-5545 validation and import cleanly into Google Calendar & Outlook.

---

## 4. API Summary

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| GET | `/api/jobs/:jobId/analytics` | JWT (bearer) | Timetable quality KPIs + TQI (0–100) |
| GET | `/api/projects/:id/calendar/:type/:name.ics` | Signed token | RFC-5545 iCalendar subscription feed |
