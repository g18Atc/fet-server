# FET-305 Software Design Description (SDD)
## Signed Outgoing Webhooks & Branded HTML / Multi-Sheet Excel Exports

**Blueprint ID:** `FET-305`  
**Modules:** `db/schema.sql`, `src/config/db.ts`, `migrations/1700000000004_project_webhooks.js`, `src/services/webhookService.ts`, `src/routes/webhooks.ts`, `src/worker/fetWorker.ts`, `src/services/exportService.ts`, `src/server.ts`, `docs/openapi.yml`

---

## 1. Webhook Persistence & Delivery (`src/services/webhookService.ts`, `src/routes/webhooks.ts`)
- **Database Table (`project_webhooks`):** Foreign key to `projects(id)` with `ON DELETE CASCADE`, composite index `(project_id, active)`.
- **SSRF Guard (`validateWebhookUrl`):**
  1. Parses with `new URL(rawUrl)`; enforces `https:` protocol.
  2. Rejects `localhost`, `.local`, `.internal`, empty hosts.
  3. Checks `net.isIP(host)` with `isBlockedIpv4` (`0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.168/16`) and `isBlockedIpv6` (`::`, `::1`, `fc/fd`, `fe80:`, IPv4-mapped `::ffff:`).
- **Delivery (`deliverSingleWebhook`):** Re-validates URL, computes `signWebhookPayload`, sends `POST` with `AbortSignal.timeout(5000)`, records `last_status_code` and `last_triggered_at`.

---

## 2. Export Generation (`src/services/exportService.ts`)
- **`loadJobExportContext` (`src/server.ts`):** Shared loader resolving `timetable_jobs`, `projects`, `project_days`, `project_hours`, and `timetable_allocations`.
- **HTML Renderer (`renderTimetableHtml`):** Groups allocations via `groupAllocations`, builds day × hour grid tables per section, escapes all strings with `escapeHtml`, validates `accentColor` via `/^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/`.
- **Excel Workbook Renderer (`renderTimetableExcelXml`):** Generates Excel SpreadsheetML 2003 XML (`Workbook`, `Styles`, `Worksheet` × 4: `Master`, `By Teacher`, `By Students`, `By Room`), escaping values with `escapeXml` and truncating sheet names to 31 characters.
