# VentureForge — Rollback Safety Matrix

> Generated: 2026-05-08  
> Test suite: `scripts/src/rollback-safety.ts` (28 tests, 28 PASS, 0 FAIL)  
> Run: `pnpm --filter @workspace/scripts run rollback-safety`

---

## Executive Summary

| Area | Status | Notes |
|---|---|---|
| PostgreSQL transaction fundamentals | **Safe** | ROLLBACK, savepoints, WAL all confirmed |
| Agent run multi-step atomicity | **Fixed** | `db.transaction()` added to steps 2+3 |
| Blueprint use multi-step atomicity | **Fixed** | `db.transaction()` wraps all 3 steps |
| Schema migration idempotency | **Safe** | `drizzle-kit push` is idempotent |
| Backward-compatible column adds | **Safe** | DEFAULT fills existing rows immediately |
| Unsafe migration protection | **Safe** | PostgreSQL rejects NOT NULL without DEFAULT |
| FK cascade behaviour | **Safe** | All 4 ON DELETE CASCADE paths confirmed |
| Interrupted write recovery | **Safe** | Boot recovery corrects 'running' → 'error' |
| Concurrent write safety | **Safe** | No corruption; last-writer-wins semantics |
| Referential integrity baseline | **Clean** | 0 orphans across all 3 active FK paths |
| conversations/messages tables | **Gap** | Schema files exist but not exported from index.ts — tables never created |

---

## Fixes Applied

### Fix 1 — Agent run atomicity (`artifacts/api-server/src/routes/agents.ts`)

**Problem (before fix):** Three separate DB commits with no transaction:
1. `UPDATE agents SET status = 'running'` ← always commits (by design)
2. `UPDATE agents SET status = 'completed', last_output = …` ← separate commit
3. `INSERT INTO timeline_events …` ← separate commit

A crash or DB error between steps 2 and 3 left the agent showing `completed` with no timeline record. A crash between steps 1 and 2 left the agent stuck in `running` with no output.

**Fix applied:** Steps 2+3 wrapped in `db.transaction()` for both the non-streaming (`POST /agents/:id/run`) and streaming (`POST /agents/:id/run/stream`) handlers:

```typescript
await db.transaction(async (tx) => {
  await tx.update(agentsTable)
    .set({ status: "completed", lastOutput: output, lastRunAt: new Date() })
    .where(eq(agentsTable.id, agent.id));

  await tx.insert(timelineEventsTable).values({
    ventureId: agent.ventureId,
    eventType: "agent_run",
    title: `${agent.name} completed a run`,
    description: parsed.data.prompt.slice(0, 200),
    occurredAt: new Date(),
  });
});
```

**Why step 1 stays outside the transaction:** Step 1 (→running) must commit immediately before the OpenAI call so the UI can show live progress. Wrapping step 1 + the AI call + steps 2+3 in one transaction would hold a DB connection open for up to 90 seconds.

**Failure mode after fix:** If the `db.transaction()` throws (network error, DB unavailable), the `catch` block runs `UPDATE agents SET status = 'error'`. If even that fails, the next boot's recovery query (`UPDATE agents SET status = 'error' WHERE status = 'running'`) corrects it.

---

### Fix 2 — Blueprint use atomicity (`artifacts/api-server/src/routes/blueprints.ts`)

**Problem (before fix):** Three separate DB commits — if step 3 (timeline insert) failed after steps 1 and 2 committed, an agent existed in the DB with an incremented `usageCount` but no audit record. If step 2 failed after step 1, an orphaned agent existed with no usage tracking.

**Fix applied:** All three steps wrapped in a single `db.transaction()`:

```typescript
const agent = await db.transaction(async (tx) => {
  const [newAgent] = await tx.insert(agentsTable).values({ … }).returning();
  await tx.update(blueprintsTable)
    .set({ usageCount: sql`${blueprintsTable.usageCount} + 1` })
    .where(eq(blueprintsTable.id, id));
  await tx.insert(timelineEventsTable).values({ … });
  return newAgent;
});

// Fetch updated blueprint AFTER the transaction commits.
const [updatedBlueprint] = await db.select()…;
```

The `SELECT` for `updatedBlueprint` runs outside the transaction so it reads the committed, incremented `usageCount` rather than a value that might be rolled back.

---

## Test Results — Full Matrix

| ID | Category | Scenario | Expected | Actual | Verdict | Notes |
|---|---|---|---|---|---|---|
| T01 | PG / Transaction | `BEGIN…INSERT…ROLLBACK` — row must not appear | COUNT = 0 | COUNT = 0 | **PASS** | PostgreSQL guarantees all-or-nothing |
| T02 | PG / Transaction | PK violation mid-transaction → entire txn rolled back | COUNT = 0 | COUNT = 0 | **PASS** | Error aborts whole transaction |
| T03 | PG / Savepoint | `SAVEPOINT` + `ROLLBACK TO` — pre-savepoint data preserved | step_a=1, step_b=0 | step_a=1, step_b=0 | **PASS** | Partial rollback within one txn |
| T04 | PG / WAL Recovery | `pg_terminate_backend(self)` mid-txn → uncommitted INSERT disappears | COUNT = 0 | COUNT = 0 | **PASS** | WAL rolls back on connection loss |
| T05 | App / Atomicity | Agent completion + timeline in same txn — FK failure rolls both back | status='running', no orphan | status=running, delta=0 | **PASS** | Verifies Fix 1 |
| T06 | App / Atomicity | Agent step 1 (→running) commits immediately before AI call | status='running' visible from 2nd connection | status=running | **PASS** | Step 1 intentionally outside the txn |
| T07 | App / Atomicity | Blueprint 3-step — FK failure on step 3 rolls back agent + usageCount | no agent, usageCount unchanged | agentDelta=0, usageDelta=0 | **PASS** | Verifies Fix 2 |
| T08 | App / Atomicity | Blueprint step 1 FK violation → usageCount never incremented | usageCount unchanged | usageCount unchanged | **PASS** | FK on agents.venture_id fires before step 2 |
| T09 | Migration / Idempotency | `drizzle-kit push` run twice → both exits 0, schema unchanged | Both exits = 0 | Both exits = 0 | **PASS** | Safe to run on every deploy |
| T10 | Migration / Column Add | `ADD COLUMN … DEFAULT` — existing rows backfilled | col = default value | col = '__rb_default__' | **PASS** | PostgreSQL fills rows immediately |
| T11 | Migration / Column Drop | `DROP COLUMN` — remaining column queries work, row count preserved | count > 0 | count = 4 | **PASS** | Column drop rolls back by simply dropping |
| T12 | Migration / Safety | `ADD COLUMN NOT NULL` (no DEFAULT) + existing rows → PostgreSQL rejects | DDL fails | DDL rejected with null values error | **PASS** | Protective; fails fast at DDL time |
| T13 | Migration / Enum | INSERT with invalid enum value 'invalid_type' → rejected at DB level | INSERT fails | INSERT rejected | **PASS** | DB-level enum constraint |
| T14 | DB / FK Constraint | INSERT agent with `venture_id = -999` (non-existent) → FK violation | INSERT rejected | FK constraint error | **PASS** | `agents.venture_id → ventures.id` enforced |
| T15 | DB / Cascade | DELETE venture → agents `ON DELETE CASCADE` | agent COUNT 1 → 0 | before=1, after=0 | **PASS** | Drizzle schema: `{ onDelete: "cascade" }` |
| T16 | DB / Cascade | DELETE venture → memory_entries `ON DELETE CASCADE` | COUNT 1 → 0 | before=1, after=0 | **PASS** | memory_entries.venture_id FK |
| T17 | DB / Cascade | DELETE venture → timeline_events `ON DELETE CASCADE` | COUNT 1 → 0 | before=1, after=0 | **PASS** | timeline_events.venture_id FK |
| T18 | DB / No Cascade | DELETE agent — timeline_events NOT deleted (no FK timeline→agents) | timeline persists | timeline exists=true | **PASS** | **Intentional:** timeline is an immutable audit log |
| T19 | DB / No Cascade | Blueprints have no FK dependents — derived agents decouple on creation | FK refs to blueprints = 0 | FK refs = 0 | **PASS** | Agents fully decouple from blueprints post-creation |
| T20 | Interrupted Write | Crash between step 1 (→running) and step 2 (→completed) → boot recovery | after recovery = 'error' | step1=running, recovered=error | **PASS** | Boot query: `UPDATE agents SET status='error' WHERE status='running'` |
| T21 | Interrupted Write | Crash after venture INSERT, before agent INSERT — no orphan | venture exists, agent absent | ventureExists=1, agentCount=0 | **PASS** | FK is child→parent; parent without children is valid |
| T22 | Interrupted Write | Session upsert `ON CONFLICT DO UPDATE` — double insert → 1 row | COUNT = 1 | COUNT = 1 | **PASS** | Auth session store is idempotent |
| T23 | Concurrent Write | Concurrent INSERTs on `ventures.name` (no UNIQUE) — both succeed | COUNT = 2 | COUNT = 2 | **PASS** | No silent dedup; app layer enforces business rules |
| T24 | Concurrent Write | Sequential UPDATEs to same row — last writer wins, no corruption | name = v2 | name = __rb_upd24_v2__ | **PASS** | PostgreSQL row-level locking prevents torn writes |
| T25 | Concurrent Write | `ON CONFLICT DO NOTHING` — duplicate silent, no exception | COUNT = 1 | COUNT = 1 | **PASS** | Safe for upsert paths that don't need create-vs-skip signal |
| T26 | Data Integrity | No orphaned agents — all `venture_id` references a live venture | orphan COUNT = 0 | orphan COUNT = 0 | **PASS** | Verified against seed data + any test residue |
| T27 | Data Integrity | `agents.venture_id` is NOT NULL on every row | NULL COUNT = 0 | NULL COUNT = 0 | **PASS** | NOT NULL defined in schema and DB |
| T28 | Data Integrity | Comprehensive FK integrity — all child rows reference valid parents | 0 orphans, ≥3 FK constraints | All FK refs valid; 3 FK constraints | **PASS** | Run after any bulk operation or migration |

---

## Known Gaps & Accepted Risks

### GAP-01 — `conversations` / `messages` tables never created (schema omission)

**Severity:** Medium  
**Impact:** The `conversations` and `messages` Drizzle schema files exist (`lib/db/src/schema/conversations.ts`, `lib/db/src/schema/messages.ts`) but are **not exported from `lib/db/src/schema/index.ts`**. Because `drizzle-kit push` reads only what is exported from the index, these two tables have never been created in the database.

**Rollback risk:** Zero for now (no routes reference them), but any future code that imports these tables from `@workspace/db` will get a runtime "relation does not exist" error in production.

**Fix:** Add to `lib/db/src/schema/index.ts`:
```typescript
export * from "./conversations";
export * from "./messages";
```
Then run `pnpm --filter @workspace/db run push`. The push is safe because the tables do not yet exist (no data to lose, no existing rows to break).

---

### GAP-02 — Agent-to-timeline immutable gap (intentional, documented)

**Severity:** Low (by design)  
**Description:** There is no FK from `timeline_events` to `agents`. Deleting an agent leaves any `agent_run` timeline events behind as orphaned history records. Confirmed by T18.

**Accepted risk:** The timeline is an immutable audit log. Preserving history after agent deletion is intentional. If future requirements demand cleaning up timeline events on agent delete, add `ON DELETE SET NULL` on an optional `agent_id` column in `timeline_events`.

---

### GAP-03 — `ventures.name` has no UNIQUE constraint

**Severity:** Low  
**Description:** T23 confirms two ventures can share the same `name`. There is no DB-level uniqueness enforcement. The application does not currently validate for duplicate venture names either.

**Accepted risk:** Acceptable for a portfolio tool where a founder might have multiple ventures at different stages with similar working names. Add a unique index if uniqueness becomes a business requirement.

---

### GAP-04 — Agent timeline history remains after agent delete

**Severity:** Informational  
**Description:** Deleting an agent via `DELETE /api/agents/:id` leaves `timeline_events` rows where `event_type = 'agent_run'` referencing the deleted agent's venture. The venture_id FK still holds (venture exists), so there is no referential integrity violation. However, the UI timeline will show historical runs for an agent that no longer exists.

**Accepted risk:** Audit-log preservation is the intended behaviour. No action required unless the UI needs to filter out events for deleted agents.

---

## Migration Rollback Procedure

This project uses `drizzle-kit push` (no migration files). The rollback procedure depends on the type of change:

| Migration Type | Can Roll Back? | Procedure |
|---|---|---|
| Add column with DEFAULT | **Yes** | `ALTER TABLE … DROP COLUMN …` — safe if no code reads the column yet |
| Add column NOT NULL + DEFAULT | **Yes** | `ALTER TABLE … DROP COLUMN …` |
| Add column NOT NULL (no DEFAULT) | **Blocked by PostgreSQL** | Migration is rejected if existing rows would have NULL — fix required before push |
| Drop column | **Dangerous** | Cannot recover the data. Always add a new column first and migrate data before dropping. |
| Add new table | **Yes** | `DROP TABLE IF EXISTS …` — safe if no rows written |
| Rename column | **Dangerous** | Not supported by push — requires manual DDL. Use `ALTER TABLE … RENAME COLUMN` and update code in the same deploy. |
| Add enum value | **Partially** | PostgreSQL supports `ALTER TYPE … ADD VALUE` but not removal. Plan enum values carefully. |
| Remove enum value | **Not possible** | PostgreSQL cannot remove enum values without recreating the type. |

### Safe Migration Checklist

Before every schema change via `drizzle-kit push`:

1. **Is the change backward-compatible?** New nullable or DEFAULT columns are safe. NOT NULL without DEFAULT is rejected if data exists.
2. **Is the column used by any running code?** If dropping a column, ensure no deployed code reads it. Deploy the code change first, then the migration.
3. **Test idempotency:** Run `pnpm --filter @workspace/db run push` twice and verify exit 0 both times (T09).
4. **Run rollback-safety suite after migration:** `pnpm --filter @workspace/scripts run rollback-safety` confirms no orphans and FK constraints intact (T26–T28).
5. **Push to production:** Use `pnpm --filter @workspace/db run push` against the production DATABASE_URL via the database skill.

---

## Boot-time Recovery

`artifacts/api-server/src/index.ts` runs this query on every server boot:

```sql
UPDATE agents SET status = 'error' WHERE status = 'running'
```

This corrects agents that were left in `running` state due to:
- Server crash between step 1 (→running) and step 2 (→completed) of an agent run
- OOM kill, SIGKILL, or container restart during an in-flight OpenAI call

The boot recovery is the last line of defence for interrupted writes that predate the `db.transaction()` fix. With the fix in place, the window is narrower: only crashes between step 1 and the start of the `db.transaction()` can leave a `running` agent.

**T20 confirms** this recovery path works correctly.

---

## Deployment Rollback Procedure

Since there are no migration files, a deployment rollback means:

1. **Revert the code** to the previous Git commit via Replit's checkpoint rollback.
2. **Assess the schema:** If the new deploy added columns or tables, they remain in the DB. Rolled-back code must be able to tolerate extra columns (it can — Drizzle selects by name, not position).
3. **If the new deploy dropped columns:** The rolled-back code will fail with "column does not exist". Use `ALTER TABLE … ADD COLUMN …` to restore the column manually before rolling back code.
4. **Re-run the suite:** `pnpm --filter @workspace/scripts run rollback-safety` against the rolled-back DB to confirm integrity.

---

*See also: `failure-matrix.md` — dependency failure matrix covering OpenAI circuit breaker, DB timeouts, SSE abort, CORS, and auth.*
