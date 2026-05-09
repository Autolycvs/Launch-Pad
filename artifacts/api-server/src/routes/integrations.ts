import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, integrationsTable } from "@workspace/db";
import {
  CreateIntegrationBody,
  UpdateIntegrationBody,
  UpdateIntegrationParams,
  DeleteIntegrationParams,
  ListIntegrationsResponse,
  UpdateIntegrationResponse,
} from "@workspace/api-zod";
import { stripNulls } from "../lib/strip-nulls";

const router: IRouter = Router();

router.get("/integrations", async (_req, res): Promise<void> => {
  const integrations = await db.select().from(integrationsTable).orderBy(integrationsTable.createdAt);
  res.json(ListIntegrationsResponse.parse(stripNulls(integrations)));
});

router.post("/integrations", async (req, res): Promise<void> => {
  const parsed = CreateIntegrationBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  // Atomic insert: onConflictDoNothing() collapses the separate SELECT→INSERT
  // TOCTOU gap into a single statement.  If a concurrent request inserts the
  // same provider between our check and our insert, PostgreSQL silently ignores
  // the second insert and returns 0 rows, which we surface as a 409.
  const [integration] = await db
    .insert(integrationsTable)
    .values({
      ...parsed.data,
      status: "connected",
      connectedAt: new Date(),
    })
    .onConflictDoNothing()
    .returning();

  if (!integration) {
    res.status(409).json({ error: `Integration for provider "${parsed.data.provider}" already exists. Use PUT to update it.` });
    return;
  }

  res.status(201).json(stripNulls(integration));
});

router.put("/integrations/:id", async (req, res): Promise<void> => {
  const params = UpdateIntegrationParams.safeParse({ id: Number(req.params.id) });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const parsed = UpdateIntegrationBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const updateData: Record<string, unknown> = { ...parsed.data };
  if (parsed.data.status === "connected") {
    updateData.connectedAt = new Date();
  }

  const [integration] = await db
    .update(integrationsTable)
    .set(updateData)
    .where(eq(integrationsTable.id, params.data.id))
    .returning();
  if (!integration) {
    res.status(404).json({ error: "Integration not found" });
    return;
  }
  res.json(UpdateIntegrationResponse.parse(stripNulls(integration)));
});

router.delete("/integrations/:id", async (req, res): Promise<void> => {
  const params = DeleteIntegrationParams.safeParse({ id: Number(req.params.id) });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const [integration] = await db
    .delete(integrationsTable)
    .where(eq(integrationsTable.id, params.data.id))
    .returning();
  if (!integration) {
    res.status(404).json({ error: "Integration not found" });
    return;
  }
  res.sendStatus(204);
});

export default router;
