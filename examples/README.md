# Example Timetable Data

Ready-to-run test inputs for the FET Timetabling API:

- `small-quick-test.json` — Minimal 2-day, 3-activity JSON payload for fast smoke tests.
- `university-timetable.json` — 5-day, 6-hour Computer Science department payload (6 teachers, 7 subjects, 4 student cohorts, 5 rooms, 18 activities).
- `sample-university.fet` — Raw FET v7.0.0 XML generated from `university-timetable.json` for `POST /api/debug/raw-xml`.

Set `BASE_URL` to either Render or your local server:

```bash
BASE_URL="https://fet-server-3ke1.onrender.com"
# BASE_URL="http://localhost:3000"
```

## 1. Validate JSON & Preview `.fet` XML (Dry Run)

```bash
curl -s -X POST "$BASE_URL/api/timetables/validate" \
  -H "Content-Type: application/json" \
  --data-binary @examples/small-quick-test.json
```

## 2. Generate Timetable & Store Job in Database (JSON)

```bash
curl -s -X POST "$BASE_URL/api/timetables/generate" \
  -H "Content-Type: application/json" \
  --data-binary @examples/university-timetable.json
```

Save the returned `jobId` from the `202 Accepted` response.

## 3. Submit Raw `.fet` XML Directly

```bash
curl -s -X POST "$BASE_URL/api/debug/raw-xml?timeLimitSeconds=45" \
  -H "Content-Type: application/xml" \
  --data-binary @examples/sample-university.fet
```

## 4. Poll Job Status & Parsed Schedule

```bash
curl -s "$BASE_URL/api/jobs/<jobId>"
```

## 5. List Stored Jobs

```bash
curl -s "$BASE_URL/api/jobs?limit=20"
```

## 6. Delete a Job

```bash
curl -s -X DELETE "$BASE_URL/api/jobs/<jobId>"
```
