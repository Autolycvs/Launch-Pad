import { Router, type IRouter } from "express";
import { desc } from "drizzle-orm";
import { db, venturesTable, agentsTable, memoryEntriesTable, timelineEventsTable, integrationsTable } from "@workspace/db";
import { GetDashboardResponse } from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/dashboard", async (_req, res): Promise<void> => {
  const [ventures, agents, memoryEntries, timelineEvents, integrations, recentEvents] = await Promise.all([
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

  const activeAgents = agents.filter((a) => a.status === "running" || a.status === "idle").length;
  const connectedIntegrations = integrations.filter((i) => i.status === "connected").length;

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

  const venturesByStage = Object.entries(stageMap).map(([stage, count]) => ({ stage, count }));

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
