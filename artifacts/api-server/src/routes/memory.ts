import { Router, type IRouter } from "express";
import { eq, desc, ilike, or, isNull, inArray, and } from "drizzle-orm";

const LIST_LIMIT = 200;
import { db, memoryEntriesTable, venturesTable } from "@workspace/db";
import {
  CreateMemoryEntryBody,
  DeleteMemoryEntryParams,
  ListMemoryEntriesQueryParams,
  ListMemoryEntriesResponse,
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

router.get("/memory", async (req, res): Promise<void> => {
  const query = ListMemoryEntriesQueryParams.safeParse(req.query);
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

    let dbQuery = db
      .select()
      .from(memoryEntriesTable)
      .where(eq(memoryEntriesTable.ventureId, query.data.ventureId))
      .$dynamic();

    if (query.data.search) {
      dbQuery = dbQuery.where(
        or(
          ilike(memoryEntriesTable.title, `%${query.data.search}%`),
          ilike(memoryEntriesTable.content, `%${query.data.search}%`),
        ),
      );
    }

    const entries = await dbQuery.orderBy(desc(memoryEntriesTable.createdAt)).limit(LIST_LIMIT);
    res.json(ListMemoryEntriesResponse.parse(stripNulls(entries)));
    return;
  }

  const ventureIds = await accessibleVentureIds(userId);
  if (ventureIds.length === 0) {
    res.json(ListMemoryEntriesResponse.parse([]));
    return;
  }

  let dbQuery = db
    .select()
    .from(memoryEntriesTable)
    .where(inArray(memoryEntriesTable.ventureId, ventureIds))
    .$dynamic();

  if (query.data.search) {
    dbQuery = dbQuery.where(
      or(
        ilike(memoryEntriesTable.title, `%${query.data.search}%`),
        ilike(memoryEntriesTable.content, `%${query.data.search}%`),
      ),
    );
  }

  const entries = await dbQuery.orderBy(desc(memoryEntriesTable.createdAt)).limit(LIST_LIMIT);
  res.json(ListMemoryEntriesResponse.parse(stripNulls(entries)));
});

router.post("/memory", async (req, res): Promise<void> => {
  const parsed = CreateMemoryEntryBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const ok = await canAccessVenture(req.user!.id, parsed.data.ventureId);
  if (!ok) {
    res.status(403).json({ error: "Forbidden" });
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

  const userId = req.user!.id;

  // Fetch entry to get its ventureId for the access check — unavoidable SELECT
  // because the access check lives on the parent venture, not the entry itself.
  const [entry] = await db
    .select({ id: memoryEntriesTable.id, ventureId: memoryEntriesTable.ventureId })
    .from(memoryEntriesTable)
    .where(eq(memoryEntriesTable.id, params.data.id));
  if (!entry) {
    res.status(404).json({ error: "Memory entry not found" });
    return;
  }

  const ok = await canAccessVenture(userId, entry.ventureId);
  if (!ok) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  // Atomic delete: RETURNING lets us detect whether the row was already gone
  // (deleted by a concurrent request between the SELECT above and this DELETE).
  const [deleted] = await db
    .delete(memoryEntriesTable)
    .where(eq(memoryEntriesTable.id, params.data.id))
    .returning({ id: memoryEntriesTable.id });

  if (!deleted) {
    // Row vanished in the race window — treat as already deleted (idempotent).
    res.status(404).json({ error: "Memory entry not found" });
    return;
  }

  res.sendStatus(204);
});

export default router;
