import { Router, type IRouter } from "express";
import { eq, desc, ilike, or } from "drizzle-orm";
import { db, memoryEntriesTable } from "@workspace/db";
import {
  CreateMemoryEntryBody,
  DeleteMemoryEntryParams,
  ListMemoryEntriesQueryParams,
  ListMemoryEntriesResponse,
} from "@workspace/api-zod";
import { stripNulls } from "../lib/strip-nulls";

const router: IRouter = Router();

router.get("/memory", async (req, res): Promise<void> => {
  const query = ListMemoryEntriesQueryParams.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: query.error.message });
    return;
  }

  let dbQuery = db.select().from(memoryEntriesTable).$dynamic();

  if (query.data.ventureId) {
    dbQuery = dbQuery.where(eq(memoryEntriesTable.ventureId, query.data.ventureId));
  }

  if (query.data.search) {
    dbQuery = dbQuery.where(
      or(
        ilike(memoryEntriesTable.title, `%${query.data.search}%`),
        ilike(memoryEntriesTable.content, `%${query.data.search}%`),
      ),
    );
  }

  const entries = await dbQuery.orderBy(desc(memoryEntriesTable.createdAt));
  res.json(ListMemoryEntriesResponse.parse(stripNulls(entries)));
});

router.post("/memory", async (req, res): Promise<void> => {
  const parsed = CreateMemoryEntryBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [entry] = await db.insert(memoryEntriesTable).values(parsed.data).returning();
  res.status(201).json(stripNulls(entry));
});

router.delete("/memory/:id", async (req, res): Promise<void> => {
  const params = DeleteMemoryEntryParams.safeParse({ id: Number(req.params.id) });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const [entry] = await db.delete(memoryEntriesTable).where(eq(memoryEntriesTable.id, params.data.id)).returning();
  if (!entry) {
    res.status(404).json({ error: "Memory entry not found" });
    return;
  }
  res.sendStatus(204);
});

export default router;
