import { Router, type IRouter } from "express";
import { eq, desc } from "drizzle-orm";
import { db, timelineEventsTable } from "@workspace/db";
import {
  CreateTimelineEventBody,
  ListTimelineEventsQueryParams,
  ListTimelineEventsResponse,
} from "@workspace/api-zod";
import { stripNulls } from "../lib/strip-nulls";

const router: IRouter = Router();

router.get("/timeline", async (req, res): Promise<void> => {
  const query = ListTimelineEventsQueryParams.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: query.error.message });
    return;
  }

  let dbQuery = db.select().from(timelineEventsTable).$dynamic();

  if (query.data.ventureId) {
    dbQuery = dbQuery.where(eq(timelineEventsTable.ventureId, query.data.ventureId));
  }

  const events = await dbQuery.orderBy(desc(timelineEventsTable.occurredAt));
  res.json(ListTimelineEventsResponse.parse(stripNulls(events)));
});

router.post("/timeline", async (req, res): Promise<void> => {
  const parsed = CreateTimelineEventBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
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
