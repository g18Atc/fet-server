# Example Timetable Data & Full FET Ingestion

Ready-to-run datasets and official `.fet` files for testing the FET Timetabling API end-to-end:

## Datasets

| File | Description |
| :--- | :--- |
| `small-quick-test.json` | Minimal 2-day, 3-activity JSON payload for instant smoke tests. |
| `university-timetable.json` | 5-day, 6-hour CS department payload (6 teachers, 7 subjects, 4 cohorts, 5 rooms, 18 activities). |
| `full-university-ingestion.json` | **Full FET 7.14.0 Master Ingestion Payload** — exercises `mode`, `randomSeed`, `buildings`, real + virtual rooms (`VROOM-DUAL-LAB`), `activityTags`, `qualifiedSubjects`, 3-level `Year → Group → Subgroup` hierarchy, co-taught & split activities, and all 22 time/space constraint types. |
| `full-university-ingestion.fet` | Generated FET v7.14.0 XML from `full-university-ingestion.json`. |
| `official-fet/anna-university-chennai.fet` | Official FET example (India — Anna University Chennai: 54 subjects, 26 teachers, 16 rooms, 164 activities). |
| `official-fet/batna-university-mechanical.fet` | Official FET example (Algeria — Batna University: full Year/Group/Subgroup hierarchy, buildings, tags, 298 activities, 215 constraints). |

Set `BASE_URL` to Render or your local server:

```bash
BASE_URL="https://fet-server-3ke1.onrender.com"
# BASE_URL="http://localhost:3000"
```

## 1. List Built-In & Official Examples

```bash
curl -s "$BASE_URL/api/examples"
```

## 2. Run Any Built-In Example Immediately (Stores in Postgres + Redis)

```bash
# Run the full master dataset
curl -s -X POST "$BASE_URL/api/examples/full-university-ingestion/run"

# Or run an official FET dataset directly
curl -s -X POST "$BASE_URL/api/examples/official-anna-university/run?timeLimitSeconds=60"
```

## 3. Reverse-Engineer Any `.fet` File Into JSON

```bash
curl -s -X POST "$BASE_URL/api/timetables/import-fet" \
  -H "Content-Type: application/xml" \
  --data-binary @examples/official-fet/anna-university-chennai.fet
```

## 4. Validate or Submit Full Master JSON

```bash
curl -s -X POST "$BASE_URL/api/timetables/validate" \
  -H "Content-Type: application/json" \
  --data-binary @examples/full-university-ingestion.json

curl -s -X POST "$BASE_URL/api/timetables/generate" \
  -H "Content-Type: application/json" \
  --data-binary @examples/full-university-ingestion.json
```

## 5. Poll Job Status & FET Perspective Views

```bash
curl -s "$BASE_URL/api/jobs/<jobId>"
curl -s "$BASE_URL/api/jobs/<jobId>/views/teachers"
curl -s "$BASE_URL/api/jobs/<jobId>/views/students"
curl -s "$BASE_URL/api/jobs/<jobId>/views/rooms"
curl -s "$BASE_URL/api/jobs/<jobId>/views/days"
curl -s "$BASE_URL/api/jobs/<jobId>/views/conflicts"
```
