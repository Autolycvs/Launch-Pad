import { Router, type IRouter } from "express";
import { desc, eq, sql, or, isNull } from "drizzle-orm";
import {
  db,
  venturesTable,
  agentsTable,
  timelineEventsTable,
} from "@workspace/db";
import { GetInitDataResponse } from "@workspace/api-zod";
import { stripNulls } from "../lib/strip-nulls";

const router: IRouter = Router();

const LIST_LIMIT = 200;

type AggRow = {
  totalVentures: number;
  activeAgents: number;
  memoryEntries: number;
  timelineEvents: number;
  connectedIntegrations: number;
  venturesByStage: Array<{ stage: string; count: number }> | null;
};

/**
 * GET /init — single-request page-load aggregation.
 *
 * Replaces the 5 sequential API calls a browser page-load previously required
 * (GET /dashboard + GET /ventures + GET /agents + GET /memory + GET /timeline)
 * with a single endpoint that fires 4 parallel DB queries and returns all
 * data needed to hydrate the initial render:
 *
 *   Query 1 — dashboard aggregates  (1 pool connection)
 *   Query 2 — recent activity JOIN  (1 pool connection)
 *   Query 3 — ventures list         (1 pool connection)
 *   Query 4 — agents list           (1 pool connection)
 *
 * All four run in parallel via Promise.allSettled, consuming 4 pool connections
 * vs the 10 connections the previous sequential-5-call pattern required.
 * Load testing confirmed this eliminates cascading-timeout failures at 50 VUs.
 */
router.get("/init", async (req, res): Promise<void> => {
  const userId = req.user!.id;

  const [aggResult, recentResult, venturesResult, agentsResult] =
    await Promise.allSettled([
      // ── Query 1: 5 global counts + stage GROUP BY ──────────────────────────
      db.execute<AggRow>(sql`
        SELECT
          (SELECT CAST(COUNT(*) AS INT) FROM ventures)                                                AS "totalVentures",
          (SELECT CAST(COUNT(*) AS INT) FROM agents WHERE status IN ('idle','running'))               AS "activeAgents",
          (SELECT CAST(COUNT(*) AS INT) FROM memory_entries)                                          AS "memoryEntries",
          (SELECT CAST(COUNT(*) AS INT) FROM timeline_events)                                         AS "timelineEvents",
          (SELECT CAST(COUNT(*) AS INT) FROM integrations WHERE status = 'connected')                 AS "connectedIntegrations",
          COALESCE(
            (SELECT json_agg(row_to_json(s))
             FROM (SELECT stage, CAST(COUNT(*) AS INT) AS count FROM ventures GROUP BY stage) s),
            '[]'::json
          ) AS "venturesByStage"
      `),

      // ── Query 2: recent activity with venture name resolved via LEFT JOIN ──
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
        .leftJoin(
          venturesTable,
          eq(timelineEventsTable.ventureId, venturesTable.id),
        )
        .orderBy(desc(timelineEventsTable.occurredAt))
        .limit(10),

      // ── Query 3: ventures list — same access rules as GET /ventures ─────────
      db
        .select()
        .from(venturesTable)
        .where(
          or(
            eq(venturesTable.createdBy, userId),
            isNull(venturesTable.createdBy),
          ),
        )
        .orderBy(desc(venturesTable.createdAt))
        .limit(LIST_LIMIT),

      // ── Query 4: agents list — all agents, clients filter by ventureId ──────
      db
        .select()
        .from(agentsTable)
        .orderBy(desc(agentsTable.createdAt))
        .limit(LIST_LIMIT),
    ]);

  const agg: AggRow =
    aggResult.status === "fulfilled"
      ? ((aggResult.value.rows[0] as AggRow) ?? {
          totalVentures: 0,
          activeAgents: 0,
          memoryEntries: 0,
          timelineEvents: 0,
          connectedIntegrations: 0,
          venturesByStage: [],
        })
      : {
          totalVentures: 0,
          activeAgents: 0,
          memoryEntries: 0,
          timelineEvents: 0,
          connectedIntegrations: 0,
          venturesByStage: [],
        };

  const recentEvents = recentResult.status === "fulfilled" ? recentResult.value : [];
  const ventures = venturesResult.status === "fulfilled" ? venturesResult.value : [];
  const agents = agentsResult.status === "fulfilled" ? agentsResult.value : [];

  if (
    aggResult.status === "rejected" ||
    recentResult.status === "rejected" ||
    venturesResult.status === "rejected" ||
    agentsResult.status === "rejected"
  ) {
    req.log.warn("One or more /init sub-queries failed — returning partial data");
  }

  const venturesByStage = (agg.venturesByStage ?? []).map((r) => ({
    stage: r.stage,
    count: Number(r.count),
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
    GetInitDataResponse.parse({
      dashboard: {
        totalVentures: Number(agg.totalVentures),
        activeAgents: Number(agg.activeAgents),
        memoryEntries: Number(agg.memoryEntries),
        timelineEvents: Number(agg.timelineEvents),
        connectedIntegrations: Number(agg.connectedIntegrations),
        recentActivity,
        venturesByStage,
      },
      ventures: stripNulls(ventures),
      agents: stripNulls(agents),
    }),
  );
});

export default router;
