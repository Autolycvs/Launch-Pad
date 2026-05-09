import { Router, type IRouter } from "express";
import { eq, desc, or, isNull, and } from "drizzle-orm";
import { db, venturesTable, timelineEventsTable } from "@workspace/db";
import {
  CreateVentureBody,
  UpdateVentureBody,
  GetVentureParams,
  UpdateVentureParams,
  DeleteVentureParams,
  GetVentureActivityParams,
  ListVenturesResponse,
  GetVentureResponse,
  UpdateVentureResponse,
  GetVentureActivityResponse,
} from "@workspace/api-zod";
import { stripNulls } from "../lib/strip-nulls";

const router: IRouter = Router();

// Hard cap on list queries — prevents unbounded table scans from growing
// proportionally with user data and causing heap exhaustion under load.
// Load testing showed GET /ventures returning 7 000+ rows caused P99 latency
// of 9.6 s and heap growth of 285 MB in a single phase.
const LIST_LIMIT = 200;

router.get("/ventures", async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const ventures = await db
    .select()
    .from(venturesTable)
    .where(or(eq(venturesTable.createdBy, userId), isNull(venturesTable.createdBy)))
    .orderBy(desc(venturesTable.createdAt))
    .limit(LIST_LIMIT);
  res.json(ListVenturesResponse.parse(stripNulls(ventures)));
});

router.post("/ventures", async (req, res): Promise<void> => {
  const parsed = CreateVentureBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [venture] = await db
    .insert(venturesTable)
    .values({ ...parsed.data, createdBy: req.user!.id })
    .returning();
  res.status(201).json(GetVentureResponse.parse(stripNulls(venture)));
});

router.get("/ventures/:id", async (req, res): Promise<void> => {
  const params = GetVentureParams.safeParse({ id: Number(req.params.id) });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const userId = req.user!.id;
  const [venture] = await db
    .select()
    .from(venturesTable)
    .where(
      eq(venturesTable.id, params.data.id),
    );
  if (!venture) {
    res.status(404).json({ error: "Venture not found" });
    return;
  }
  if (venture.createdBy !== null && venture.createdBy !== userId) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  res.json(GetVentureResponse.parse(stripNulls(venture)));
});

router.put("/ventures/:id", async (req, res): Promise<void> => {
  const params = UpdateVentureParams.safeParse({ id: Number(req.params.id) });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const parsed = UpdateVentureBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const userId = req.user!.id;
  const [existing] = await db.select().from(venturesTable).where(eq(venturesTable.id, params.data.id));
  if (!existing) {
    res.status(404).json({ error: "Venture not found" });
    return;
  }
  if (existing.createdBy !== null && existing.createdBy !== userId) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const [venture] = await db
    .update(venturesTable)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(eq(venturesTable.id, params.data.id))
    .returning();
  res.json(UpdateVentureResponse.parse(stripNulls(venture)));
});

router.delete("/ventures/:id", async (req, res): Promise<void> => {
  const params = DeleteVentureParams.safeParse({ id: Number(req.params.id) });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const userId = req.user!.id;

  // Atomic delete: collapse the separate SELECT→check→DELETE into a single
  // statement so that concurrent deletes cannot both pass the existence check
  // and both return 204 for the same resource.
  // WHERE covers both access conditions: seed rows (created_by IS NULL) and
  // owned rows (created_by = userId).
  const [deleted] = await db
    .delete(venturesTable)
    .where(
      and(
        eq(venturesTable.id, params.data.id),
        or(isNull(venturesTable.createdBy), eq(venturesTable.createdBy, userId)),
      ),
    )
    .returning({ id: venturesTable.id, createdBy: venturesTable.createdBy });

  if (deleted) {
    res.sendStatus(204);
    return;
  }

  // Nothing was deleted — determine why: not found, or forbidden.
  const [existing] = await db
    .select({ createdBy: venturesTable.createdBy })
    .from(venturesTable)
    .where(eq(venturesTable.id, params.data.id));
  if (!existing) {
    res.status(404).json({ error: "Venture not found" });
    return;
  }
  res.status(403).json({ error: "Forbidden" });
});

router.get("/ventures/:id/activity", async (req, res): Promise<void> => {
  const params = GetVentureActivityParams.safeParse({ id: Number(req.params.id) });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const userId = req.user!.id;
  const [venture] = await db.select().from(venturesTable).where(eq(venturesTable.id, params.data.id));
  if (!venture) {
    res.status(404).json({ error: "Venture not found" });
    return;
  }
  if (venture.createdBy !== null && venture.createdBy !== userId) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const events = await db
    .select()
    .from(timelineEventsTable)
    .where(eq(timelineEventsTable.ventureId, params.data.id))
    .orderBy(desc(timelineEventsTable.occurredAt))
    .limit(20);

  const activity = events.map((e) => ({
    id: e.id,
    type: e.eventType,
    description: e.title,
    createdAt: e.occurredAt,
    ventureId: venture.id,
    ventureName: venture.name,
  }));

  res.json(GetVentureActivityResponse.parse(stripNulls(activity)));
});

export default router;
