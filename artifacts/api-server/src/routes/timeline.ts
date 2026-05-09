import { Router, type IRouter } from "express";
import { eq, desc, or, isNull, inArray } from "drizzle-orm";

const LIST_LIMIT = 200;
import { db, timelineEventsTable, venturesTable } from "@workspace/db";
import {
  CreateTimelineEventBody,
  ListTimelineEventsQueryParams,
  ListTimelineEventsResponse,
} from "@workspace/api-zod";
import { stripNulls } from "../lib/strip-nulls";

const router: IRouter = Router();

/**
 * Returns up to LIST_LIMIT venture IDs accessible to the current user.
 * Capped to prevent unbounded IN (...) clauses under load.
 */
async function accessibleVentureIds(userId: string): Promise<number[]> {
  const ventures = await db
    .select({ id: venturesTable.id })
    .from(venturesTable)
    .where(or(eq(venturesTable.createdBy, userId), isNull(venturesTable.createdBy)))
    .limit(LIST_LIMIT);
  return ventures.map((v) => v.id);
}

async function canAccessVenture(userId: string, ventureId: number): Promise<boolean> {
  const [v] = await db
    .select({ createdBy: venturesTable.createdBy })
    .from(venturesTable)
    .where(eq(venturesTable.id, ventureId));
  if (!v) return false;
  return v.createdBy === null || v.createdBy === userId;
}

router.get("/timeline", async (req, res): Promise<void> => {
  const query = ListTimelineEventsQueryParams.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: query.error.message });
    return;
  }

  const userId = req.user!.id;

  if (query.data.ventureId) {
    const ok = await canAccessVenture(userId, query.data.ventureId);
    if (!ok) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const events = await db
      .select()
      .from(timelineEventsTable)
      .where(eq(timelineEventsTable.ventureId, query.data.ventureId))
      .orderBy(desc(timelineEventsTable.occurredAt))
      .limit(LIST_LIMIT);
    res.json(ListTimelineEventsResponse.parse(stripNulls(events)));
    return;
  }

  const ventureIds = await accessibleVentureIds(userId);
  if (ventureIds.length === 0) {
    res.json(ListTimelineEventsResponse.parse([]));
    return;
  }

  const events = await db
    .select()
    .from(timelineEventsTable)
    .where(inArray(timelineEventsTable.ventureId, ventureIds))
    .orderBy(desc(timelineEventsTable.occurredAt))
    .limit(LIST_LIMIT);
  res.json(ListTimelineEventsResponse.parse(stripNulls(events)));
});

router.post("/timeline", async (req, res): Promise<void> => {
  const parsed = CreateTimelineEventBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const ok = await canAccessVenture(req.user!.id, parsed.data.ventureId);
  if (!ok) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const data = {
    ...parsed.data,
    occurredAt: parsed.data.occurredAt ?? new Date(),
  };
  const [event] = await db.insert(timelineEventsTable).values(data).returning();
  res.status(201).json(stripNulls(event));
});

export default router;
