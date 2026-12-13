# FET-305 Software Requirements Specification (SRS)
## Signed Outgoing Webhooks & Branded HTML / Multi-Sheet Excel Exports

**Blueprint ID:** `FET-305`  
**Milestone:** Milestone 4 (Ecosystem & Institutional Integrations)  
**Priority:** `P1`  
**Dependencies:** `FET-110`, `FET-204`, `FET-303`

---

## 1. Functional Requirements

### FR-1: Project Webhook Subscriptions (`GET/POST/PATCH/DELETE /api/projects/:projectId/webhooks`)
- Stores webhook subscriptions in `project_webhooks` (`id`, `project_id`, `url`, `signing_key`, `events`, `active`, `description`, `last_status_code`, `last_triggered_at`).
- Validates target URLs with `validateWebhookUrl`: requires `https:` and blocks localhost, `.local`, `.internal`, loopback, link-local metadata (`169.254.*`), and RFC1918/private IPv4 & IPv6 addresses to mitigate SSRF.
- Supports subscribed events `job.completed`, `job.failed`, and `timetable.published`.
- Masks `signing_key` (`signingKeyPreview`) on `GET` and `PATCH`; returns the full `signingKey` only on creation (`POST`).
- Requires `ADMIN` or `SCHEDULER` role for mutating endpoints.

### FR-2: HMAC-SHA256 Signing & Worker Event Dispatch
- Signs outgoing JSON payloads using `HMAC-SHA256(signing_key, payloadJson)` transmitted via `X-FET-Signature-256: sha256=<hex>` alongside `X-FET-Event`, `X-FET-Delivery`, and `X-FET-Timestamp`.
- BullMQ worker dispatches `job.completed` on solve success and `job.failed` on non-cancelled errors/timeouts in fire-and-forget mode with a 5-second request timeout so failed remote endpoints never fail or block solve jobs.

### FR-3: Printable HTML & Multi-Sheet Excel Exports (`GET /api/jobs/:jobId/export/{html,xlsx}`)
- `GET /api/jobs/:jobId/export/html` renders a `@media print`-styled HTML5 timetable matrix supporting `groupBy` (`master | teacher | students | room`), `title`, and sanitized hex `accentColor`.
- `GET /api/jobs/:jobId/export/xlsx` returns an Excel SpreadsheetML XML multi-sheet workbook (`Master`, `By Teacher`, `By Students`, `By Room`) containing normalized solved placements with `Content-Type: application/vnd.ms-excel; charset=utf-8`.

---

## 2. Non-Functional Requirements
- **NF-1 (SSRF Protection):** All user-supplied webhook URLs are verified on creation, update, and immediately prior to HTTP dispatch.
- **NF-2 (XSS / XML Safety):** Dynamic fields in HTML and SpreadsheetML exports pass through `escapeHtml` / `escapeXml`, and `accentColor` strictly validates hex literals.
- **NF-3 (Migration Parity):** `project_webhooks` schema exists consistently across `db/schema.sql`, `src/config/db.ts`, and `migrations/1700000000004_project_webhooks.js`.
