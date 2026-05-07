import { Router, type IRouter } from "express";
import { desc } from "drizzle-orm";
import { db, blueprintsTable } from "@workspace/db";
import {
  CreateBlueprintBody,
  ListBlueprintsResponse,
} from "@workspace/api-zod";
import { stripNulls } from "../lib/strip-nulls";

const router: IRouter = Router();

router.get("/blueprints", async (_req, res): Promise<void> => {
  const blueprints = await db.select().from(blueprintsTable).orderBy(desc(blueprintsTable.usageCount));
  res.json(ListBlueprintsResponse.parse(stripNulls(blueprints)));
});

router.post("/blueprints", async (req, res): Promise<void> => {
  const parsed = CreateBlueprintBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const [blueprint] = await db.insert(blueprintsTable).values(parsed.data).returning();
  res.status(201).json(stripNulls(blueprint));
});

export default router;
