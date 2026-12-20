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

Set `BASE_URL` to the VPS prefix or your local API server. Request paths already
include `/api`, so do not add `/api` to the base:

```bash
BASE_URL="https://group18atc.duckdns.org/fet"
# BASE_URL="http://localhost:3000"
```

For protected generation, import, and job requests, authenticate first. In
PuTTY create `/root/fet-login.json` containing your email/password JSON, restrict
it with `chmod 600`, and use it without putting the password in shell history:

```bash
COOKIE_JAR=$(mktemp)
trap 'rm -f "$COOKIE_JAR"' EXIT
curl -fsS -c "$COOKIE_JAR" -H 'Content-Type: application/json' \
  --data-binary @/root/fet-login.json "$BASE_URL/api/auth/login" >/dev/null
curl -fsS -b "$COOKIE_JAR" "$BASE_URL/api/auth/session"
```

Use an account authorized to generate timetables. See the
[test account guide](../docs/AUTH_TEST_CREDENTIALS.md) and
[API/Postman guide](../docs/api-reference.md). The curated VPS bootstrap includes
`small-quick-test`, `university-timetable`, and the two official university
projects. The legacy full-university JSON is not in that curated seed because
validation detects an unknown teacher reference. Use the quick fixture first.

## 1. List Built-In & Official Examples

```bash
curl -s "$BASE_URL/api/examples"
```

## 2. Run Any Built-In Example Immediately (Stores in Postgres + Redis)

```bash
# Run the quick JSON dataset with your authenticated session
curl -fsS -b "$COOKIE_JAR" -X POST "$BASE_URL/api/timetables/generate" \
  -H 'Content-Type: application/json' --data-binary @examples/small-quick-test.json

# Or run an official FET dataset directly
curl -fsS -b "$COOKIE_JAR" -X POST "$BASE_URL/api/examples/official-anna-university/run?timeLimitSeconds=60"
```

## 3. Reverse-Engineer Any `.fet` File Into JSON

```bash
curl -fsS -b "$COOKIE_JAR" -X POST "$BASE_URL/api/timetables/import-fet" \
  -H "Content-Type: application/xml" \
  --data-binary @examples/official-fet/anna-university-chennai.fet
```

## 4. Validate or Submit Quick JSON

```bash
curl -fsS -b "$COOKIE_JAR" -X POST "$BASE_URL/api/timetables/validate" \
  -H "Content-Type: application/json" \
  --data-binary @examples/small-quick-test.json

curl -fsS -b "$COOKIE_JAR" -X POST "$BASE_URL/api/timetables/generate" \
  -H "Content-Type: application/json" \
  --data-binary @examples/small-quick-test.json
```

## 5. Poll Job Status & FET Perspective Views

```bash
curl -fsS -b "$COOKIE_JAR" "$BASE_URL/api/jobs/<jobId>"
curl -fsS -b "$COOKIE_JAR" "$BASE_URL/api/jobs/<jobId>/views/teachers"
curl -fsS -b "$COOKIE_JAR" "$BASE_URL/api/jobs/<jobId>/views/students"
curl -fsS -b "$COOKIE_JAR" "$BASE_URL/api/jobs/<jobId>/views/rooms"
curl -fsS -b "$COOKIE_JAR" "$BASE_URL/api/jobs/<jobId>/views/days"
curl -fsS -b "$COOKIE_JAR" "$BASE_URL/api/jobs/<jobId>/views/conflicts"
```
