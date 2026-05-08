import { Router, type IRouter } from "express";
import { eq, desc, sql } from "drizzle-orm";
import { db, blueprintsTable, agentsTable, venturesTable, timelineEventsTable } from "@workspace/db";
import {
  CreateBlueprintBody,
  ListBlueprintsResponse,
  UseBlueprintBody,
  UseBlueprintParams,
} from "@workspace/api-zod";
import { stripNulls } from "../lib/strip-nulls";

const CATEGORY_TO_AGENT_TYPE: Record<string, "strategy" | "ops" | "market_testing"> = {
  strategy: "strategy",
  gtm: "strategy",
  ops: "ops",
  market_testing: "market_testing",
  narrative: "strategy",
  micro_venture: "strategy",
};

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

router.post("/blueprints/:id/use", async (req, res): Promise<void> => {
  const paramsParsed = UseBlueprintParams.safeParse({ id: req.params.id });
  if (!paramsParsed.success) {
    res.status(400).json({ error: "Invalid blueprint ID" });
    return;
  }

  const bodyParsed = UseBlueprintBody.safeParse(req.body);
  if (!bodyParsed.success) {
    res.status(400).json({ error: bodyParsed.error.message });
    return;
  }

  const { id } = paramsParsed.data;
  const { ventureId } = bodyParsed.data;

  const [blueprint] = await db
    .select()
    .from(blueprintsTable)
    .where(eq(blueprintsTable.id, id))
    .limit(1);

  if (!blueprint) {
    res.status(404).json({ error: "Blueprint not found" });
    return;
  }

  const [venture] = await db
    .select()
    .from(venturesTable)
    .where(eq(venturesTable.id, ventureId))
    .limit(1);

  if (!venture) {
    res.status(404).json({ error: "Venture not found" });
    return;
  }

  const agentType = CATEGORY_TO_AGENT_TYPE[blueprint.category] ?? "strategy";

  /**
   * All three steps — agent insert, usageCount increment, timeline insert —
   * are wrapped in a single transaction.  If any step fails, none of the
   * three changes commit.  Without this transaction a crash between steps
   * could leave an agent with no usageCount entry, or a usageCount
   * increment with no agent, producing permanently inconsistent state.
   */
  const agent = await db.transaction(async (tx) => {
    const [newAgent] = await tx
      .insert(agentsTable)
      .values({
        ventureId,
        name: blueprint.title,
        type: agentType,
        description: blueprint.description ?? `Deployed from "${blueprint.title}" blueprint`,
        status: "idle",
      })
      .returning();

    await tx
      .update(blueprintsTable)
      .set({ usageCount: sql`${blueprintsTable.usageCount} + 1` })
      .where(eq(blueprintsTable.id, id));

    await tx.insert(timelineEventsTable).values({
      ventureId,
      eventType: "milestone",
      title: `Blueprint deployed: ${blueprint.title}`,
      description: `Agent "${newAgent.name}" created from the "${blueprint.title}" blueprint for ${venture.name}.`,
      occurredAt: new Date(),
    });

    return newAgent;
  });

  // Fetch the updated blueprint (with incremented usageCount) after the txn commits.
  const [updatedBlueprint] = await db
    .select()
    .from(blueprintsTable)
    .where(eq(blueprintsTable.id, id))
    .limit(1);

  res.status(201).json({
    agent: stripNulls(agent),
    blueprint: stripNulls(updatedBlueprint),
  });
});

export default router;
