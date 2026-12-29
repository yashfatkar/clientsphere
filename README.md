# ClientSphere

A CRM (customer relationship management) app. A sales team keeps its leads, contacts, companies, deals and follow-ups in one place, and managers get a forecast.

## Start it

1. Install and open **Docker Desktop**. Wait until it says it is running.
2. Double-click **START-WINDOWS.bat**. The first start takes several minutes.
3. The app opens at <http://localhost:3006>.

On Mac or Linux: `cp .env.example .env && docker compose up --build -d --wait`

| Stop | Start again with empty demo data | See messages from the programs |
|---|---|---|
| `docker compose down` | `docker compose down -v`, then start | `docker compose logs -f` |

If port 3006 is busy, change `WEB_PORT` in `.env`.

## Demo sign-ins

The password for everyone is `Demo@12345`.

| Email | Role | What they can do |
|---|---|---|
| rep@demo.test | Sales rep | Own leads and deals, plus anything shared with them |
| manager@demo.test | Sales manager | The whole West team, automation rules |
| marketing@demo.test | Marketing | All leads, CSV import. Deal amounts and phone numbers are hidden |
| support@demo.test | Support | Contacts and companies. No leads, amounts hidden |
| admin@demo.test | Admin | Everything in the company, integrations, audit log |
| zenith@demo.test | Admin of another company | Sees none of the above. This shows that data never mixes |

## How it is built

```mermaid
flowchart LR
  B[Browser] --> W[Website: Next.js]
  W --> A[Main API: Express]
  A --> D[(PostgreSQL)]
  A --> R[(Redis: forecast cache)]
  A --> P[Python service: FastAPI]
  K[Worker: automation] --> D
```

| Folder | Job |
|---|---|
| `web` | The screens. It has no business rules that matter for safety |
| `api` | All rules, permissions and saving. The only program that writes to the database |
| `intelligence` | Python: CSV cleaning, lead scoring, forecast, assistant. It stores nothing |
| `db/migrations` | The database tables. New files run by themselves at start |
| `samples/leads.csv` | A file to try on the Import page. It has mistakes on purpose |

### One request from start to finish: moving a deal

1. You drag a card to **Won**. The website sends `POST /api/v1/opportunities/{id}/move` with the deal's version number.
2. The API checks who you are (`auth.ts`), then whether you may change this deal (`access.ts`).
3. In one database transaction (`deals.ts`) it locks the deal, checks the rules, saves the stage, writes the history and the audit line, and queues matching automation rules. If any part fails, nothing is saved.
4. The worker picks up the queued rule and stores the thank-you email.
5. The website reloads the board and the dashboard.

### Main decisions

| Problem | What the app does | Where |
|---|---|---|
| Two people edit the same record | Each save sends a version number. The second save gets "Someone else changed this record" | `crm.ts`, `saveChanges` |
| The same lead is added twice | The database allows an email only once per company | `leads_dedupe` index |
| The same file is imported twice | The file's fingerprint is saved. Saving again returns the first result | `imports.ts` |
| Rules trigger each other forever | A chain stops after 3 steps | `automation.ts`, `MAX_DEPTH` |
| An automation fails | Tried 3 times with longer waits, then marked failed with a **Try again** button | `automation.ts`, `runNextJob` |
| A webhook is sent twice | The event ID is saved together with its effect, so the repeat does nothing | `integrations.ts`, `once` |
| A company's data leaks to another | Every query filters by company, and the database refuses cross-company links | `access.ts`, `001_init.sql` |
| Python service is down | Leads still save (not scored) and totals still show. Only the forecast and assistant wait | `intelligence.ts` |

The job queue is a PostgreSQL table, not BullMQ, because a job must be saved in the same transaction as the change that caused it. SQL is written directly with `pg` and always uses parameters, because locks, partial indexes and access filters are clearer that way.

### The assistant

1. The API collects only records the signed-in person may see. Phone numbers and email addresses are left out.
2. Python ranks them against the question and keeps the best three.
3. The answer is made only from those, with links to them. If nothing matches, it says so.

Records are read fresh for each question, so there is no stored search index that could go out of date or keep deleted data. The built-in provider needs no key: it shows the matching records and does not write free text. To use a real model, set the `AI_` values in `.env`. If the model fails, the app goes back to the built-in one.

The **follow-up helper** can only suggest a task or an email. It is saved as `waiting_approval`, and nothing happens until the person approves. Access and consent are checked again at that moment. Approving twice acts once. Prompts and their versions are in `intelligence/app/ai.py`; test questions are in `intelligence/tests/golden.json`.

## API documentation

`http://localhost:3006/api/v1/openapi.json` lists every endpoint with its input. To use it, choose **Import** in Postman (or open editor.swagger.io) and give it this file. Sign in with `POST /auth/login` first, and send the header `X-ClientSphere: 1` with every change.

Errors always look like this: `{ "error": { "code", "message", "details", "requestId" } }`

**Webhooks:** send `X-Timestamp` (seconds) and `X-Signature` = HMAC-SHA256 of `timestamp + "." + body`, using the secret on the Integrations page.

## Tests

With Python 3.11 or newer, Node 22 and a PostgreSQL database called `clientsphere_test` (user and password `clientsphere`):

```
cd intelligence && pip install -r requirements-dev.txt && python -m pytest
uvicorn app.main:app --port 8000        (leave it running, use a new window)
cd api && npm ci && npm test
cd web && npm ci && npm test
cd web && npx playwright install chromium && npm run e2e      (the app must be running)
```

GitHub runs all of these by itself after every push (`.github/workflows/ci.yml`).

## Put it online (Render, free plan)

1. Push this folder to a GitHub repository.
2. In Render choose **New > Blueprint** and pick the repository.
3. For `DATABASE_URL`, paste the **Internal Database URL** of your Render PostgreSQL database. It can be one you already use for another project: ClientSphere keeps its tables in its own area called `clientsphere`. The web service must be in the **same region** as the database.

Render gives HTTPS. The free plan sleeps when unused, so the first visit is slow, and queued automation waits until the app wakes.

**Backup:** `docker compose exec -T db pg_dump -U clientsphere clientsphere > backup.sql`
**Restore into an empty database:** `docker compose exec -T db psql -U clientsphere clientsphere < backup.sql`
(In Windows, run these in Command Prompt, not PowerShell.)

**Go back to an older version:** in Render open the service, choose the earlier deploy and select **Rollback**.

**Switch the assistant off:** set `AI_ENABLED=false` and restart.

**Health:** `/ready` and `/metrics` are on the API's own port inside Docker. `/metrics` needs the internal token.

## Known limits

- Email, phone and calendar are practice versions. No real email is sent and no real phone system is connected.
- There is no screen for adding users or resetting passwords. An admin can change a role or switch off a user through the API.
- A custom pipeline, custom fields, and rules that change the owner or status are available through the API, not on the screens.
- The assistant's answers arrive all at once, not word by word, and the chat is cleared when you leave the page.
- The pipeline board shows up to 100 deals. The assistant searches up to 200 each of deals, leads and activities.
- There is no staging site, automatic backup or alerting. Set these up before real use.
