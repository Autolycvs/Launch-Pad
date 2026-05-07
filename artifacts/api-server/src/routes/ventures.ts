import { Router, type IRouter } from "express";
import { eq, desc } from "drizzle-orm";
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

router.get("/ventures", async (_req, res): Promise<void> => {
  const ventures = await db.select().from(venturesTable).orderBy(desc(venturesTable.createdAt));
  res.json(ListVenturesResponse.parse(stripNulls(ventures)));
});

router.post("/ventures", async (req, res): Promise<void> => {
  const parsed = CreateVentureBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [venture] = await db.insert(venturesTable).values(parsed.data).returning();
  res.status(201).json(GetVentureResponse.parse(stripNulls(venture)));
});

router.get("/ventures/:id", async (req, res): Promise<void> => {
  const params = GetVentureParams.safeParse({ id: Number(req.params.id) });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const [venture] = await db.select().from(venturesTable).where(eq(venturesTable.id, params.data.id));
  if (!venture) {
    res.status(404).json({ error: "Venture not found" });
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
  const [venture] = await db
    .update(venturesTable)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(eq(venturesTable.id, params.data.id))
    .returning();
  if (!venture) {
    res.status(404).json({ error: "Venture not found" });
    return;
  }
  res.json(UpdateVentureResponse.parse(stripNulls(venture)));
});

router.delete("/ventures/:id", async (req, res): Promise<void> => {
  const params = DeleteVentureParams.safeParse({ id: Number(req.params.id) });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const [venture] = await db.delete(venturesTable).where(eq(venturesTable.id, params.data.id)).returning();
  if (!venture) {
    res.status(404).json({ error: "Venture not found" });
    return;
  }
  res.sendStatus(204);
});

router.get("/ventures/:id/activity", async (req, res): Promise<void> => {
  const params = GetVentureActivityParams.safeParse({ id: Number(req.params.id) });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [venture] = await db.select().from(venturesTable).where(eq(venturesTable.id, params.data.id));
  if (!venture) {
    res.status(404).json({ error: "Venture not found" });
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
