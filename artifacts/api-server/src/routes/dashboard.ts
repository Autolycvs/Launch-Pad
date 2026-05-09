import { Router, type IRouter } from "express";
import { desc, eq, or, sql } from "drizzle-orm";
import {
  db,
  venturesTable,
  agentsTable,
  memoryEntriesTable,
  timelineEventsTable,
  integrationsTable,
} from "@workspace/db";
import { GetDashboardResponse } from "@workspace/api-zod";

const router: IRouter = Router();

/**
 * Dashboard — all aggregates computed server-side with SQL, not in JS.
 *
 * BEFORE (causes read collapse under load):
 *   SELECT * FROM ventures        — full scan, returned all rows to Node
 *   SELECT * FROM agents          — full scan
 *   SELECT * FROM memory_entries  — full scan
 *   SELECT * FROM timeline_events — full scan
 *   Counts and filters were done in JS after loading every row into heap.
 *
 * AFTER:
 *   COUNT(*) queries   — O(1) heap usage regardless of row count
 *   GROUP BY for stage — aggregate in Postgres, not JS
 *   LEFT JOIN for names— single query for recent activity + venture names
 *
 * Load testing showed the old pattern caused 1 000+ MB heap growth when
 * 100 VUs each triggered concurrent full-table scans.
 */
router.get("/dashboard", async (req, res): Promise<void> => {
  const [vcRes, acRes, memRes, tlRes, icRes, stageRes, recentRes] =
    await Promise.allSettled([
      // Total venture count
      db
        .select({ n: sql<number>`cast(count(*) as int)` })
        .from(venturesTable),

      // Active agents (idle or running)
      db
        .select({ n: sql<number>`cast(count(*) as int)` })
        .from(agentsTable)
        .where(or(eq(agentsTable.status, "idle"), eq(agentsTable.status, "running"))),

      // Memory entry count
      db
        .select({ n: sql<number>`cast(count(*) as int)` })
        .from(memoryEntriesTable),

      // Timeline event count
      db
        .select({ n: sql<number>`cast(count(*) as int)` })
        .from(timelineEventsTable),

      // Connected integrations count
      db
        .select({ n: sql<number>`cast(count(*) as int)` })
        .from(integrationsTable)
        .where(eq(integrationsTable.status, "connected")),

      // Venture stage breakdown — GROUP BY in Postgres
      db
        .select({ stage: venturesTable.stage, n: sql<number>`cast(count(*) as int)` })
        .from(venturesTable)
        .groupBy(venturesTable.stage),

      // Recent activity: last 10 timeline events with venture name resolved via JOIN
      db
        .select({
          id: timelineEventsTable.id,
          eventType: timelineEventsTable.eventType,
          title: timelineEventsTable.title,
          occurredAt: timelineEventsTable.occurredAt,
          ventureId: timelineEventsTable.ventureId,
          ventureName: venturesTable.name,
        })
        .from(timelineEventsTable)
        .leftJoin(venturesTable, eq(timelineEventsTable.ventureId, venturesTable.id))
        .orderBy(desc(timelineEventsTable.occurredAt))
        .limit(10),
    ]);

  const anyFailed = [vcRes, acRes, memRes, tlRes, icRes, stageRes, recentRes].some(
    (r) => r.status === "rejected",
  );
  if (anyFailed) {
    req.log.warn("One or more dashboard sub-queries failed — returning partial data");
  }

  const totalVentures      = vcRes.status === "fulfilled"     ? (vcRes.value[0]?.n      ?? 0) : 0;
  const activeAgents        = acRes.status === "fulfilled"     ? (acRes.value[0]?.n      ?? 0) : 0;
  const memoryEntries       = memRes.status === "fulfilled"    ? (memRes.value[0]?.n     ?? 0) : 0;
  const timelineEvents      = tlRes.status === "fulfilled"     ? (tlRes.value[0]?.n      ?? 0) : 0;
  const connectedIntegrations = icRes.status === "fulfilled"   ? (icRes.value[0]?.n      ?? 0) : 0;
  const stageBreakdown      = stageRes.status === "fulfilled"  ? stageRes.value           : [];
  const recentEvents        = recentRes.status === "fulfilled" ? recentRes.value           : [];

  const venturesByStage = stageBreakdown.map((row) => ({
    stage: row.stage,
    count: row.n,
  }));

  const recentActivity = recentEvents.map((e) => ({
    id: e.id,
    type: e.eventType,
    description: e.title,
    createdAt: e.occurredAt,
    ventureId: e.ventureId,
    ventureName: e.ventureName ?? "Unknown",
  }));

  res.json(
    GetDashboardResponse.parse({
      totalVentures,
      activeAgents,
      memoryEntries,
      timelineEvents,
      connectedIntegrations,
      recentActivity,
      venturesByStage,
    }),
  );
});

export default router;
