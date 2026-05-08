import { Router, type IRouter } from "express";
import { desc } from "drizzle-orm";
import { db, venturesTable, agentsTable, memoryEntriesTable, timelineEventsTable, integrationsTable } from "@workspace/db";
import { GetDashboardResponse } from "@workspace/api-zod";

const router: IRouter = Router();

/**
 * Dashboard aggregates data from 6 tables in parallel.
 *
 * Uses Promise.allSettled so that a failure in one table (e.g. a slow query
 * hitting the statement timeout) does not take down the entire dashboard.
 * Failed individual queries produce safe zero/empty fallback values so the
 * page renders with partial data rather than a full 500.
 */
router.get("/dashboard", async (req, res): Promise<void> => {
  const [venturesRes, agentsRes, memRes, timelineRes, intRes, recentRes] =
    await Promise.allSettled([
      db.select().from(venturesTable),
      db.select().from(agentsTable),
      db.select().from(memoryEntriesTable),
      db.select().from(timelineEventsTable),
      db.select().from(integrationsTable),
      db
        .select()
        .from(timelineEventsTable)
        .orderBy(desc(timelineEventsTable.occurredAt))
        .limit(10),
    ]);

  const ventures = venturesRes.status === "fulfilled" ? venturesRes.value : [];
  const agents   = agentsRes.status === "fulfilled"   ? agentsRes.value   : [];
  const memoryEntries  = memRes.status === "fulfilled"      ? memRes.value      : [];
  const timelineEvents = timelineRes.status === "fulfilled" ? timelineRes.value : [];
  const integrations   = intRes.status === "fulfilled"      ? intRes.value      : [];
  const recentEvents   = recentRes.status === "fulfilled"   ? recentRes.value   : [];

  const anyFailed = [venturesRes, agentsRes, memRes, timelineRes, intRes, recentRes]
    .some((r) => r.status === "rejected");
  if (anyFailed) {
    req.log.warn("One or more dashboard sub-queries failed — returning partial data");
  }

  const activeAgents = agents.filter(
    (a) => a.status === "running" || a.status === "idle",
  ).length;
  const connectedIntegrations = integrations.filter(
    (i) => i.status === "connected",
  ).length;

  const stageMap: Record<string, number> = {};
  for (const v of ventures) {
    stageMap[v.stage] = (stageMap[v.stage] ?? 0) + 1;
  }

  const ventureNames: Record<number, string> = {};
  for (const v of ventures) {
    ventureNames[v.id] = v.name;
  }

  const recentActivity = recentEvents.map((e) => ({
    id: e.id,
    type: e.eventType,
    description: e.title,
    createdAt: e.occurredAt,
    ventureId: e.ventureId,
    ventureName: ventureNames[e.ventureId] ?? "Unknown",
  }));

  const venturesByStage = Object.entries(stageMap).map(([stage, count]) => ({
    stage,
    count,
  }));

  res.json(
    GetDashboardResponse.parse({
      totalVentures: ventures.length,
      activeAgents,
      memoryEntries: memoryEntries.length,
      timelineEvents: timelineEvents.length,
      connectedIntegrations,
      recentActivity,
      venturesByStage,
    }),
  );
});

export default router;
