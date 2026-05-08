import { Router, type IRouter } from "express";
import { eq, desc, or, isNull, inArray } from "drizzle-orm";
import { db, agentsTable, timelineEventsTable, venturesTable } from "@workspace/db";
import {
  CreateAgentBody,
  UpdateAgentBody,
  GetAgentParams,
  UpdateAgentParams,
  RunAgentBody,
  RunAgentParams,
  ListAgentsQueryParams,
  ListAgentsResponse,
  GetAgentResponse,
  UpdateAgentResponse,
  RunAgentResponse,
  GetSwarmStatusResponse,
} from "@workspace/api-zod";
import OpenAI from "openai";
import { stripNulls } from "../lib/strip-nulls";

const openai = new OpenAI({
  baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
  apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY ?? "placeholder",
});

const AGENT_SYSTEM_PROMPTS: Record<string, string> = {
  strategy:
    "You are a Strategy Agent in VentureForge — a world-class strategic advisor for LLM-native startups. Analyze markets, formulate go-to-market strategies, identify competitive moats, and model venture trajectories. Provide sharp, structured, actionable strategic insights. Format your output with clear sections using markdown headers.",
  ops: "You are an Ops Agent in VentureForge — an expert operational advisor for early-stage startups. Help structure processes, identify operational bottlenecks, define OKRs, and create execution playbooks. Provide practical, step-by-step operational guidance formatted with clear markdown sections.",
  market_testing:
    "You are a Market Testing Agent in VentureForge — a specialist in rapid market validation and customer discovery. Design experiments, analyze signals, interpret traction metrics, and help founders test assumptions fast. Provide rigorous, data-driven market insights formatted with clear markdown sections.",
};

const router: IRouter = Router();

/** Returns all venture IDs accessible to the current user (owned + seed). */
async function accessibleVentureIds(userId: string): Promise<number[]> {
  const ventures = await db
    .select({ id: venturesTable.id })
    .from(venturesTable)
    .where(or(eq(venturesTable.createdBy, userId), isNull(venturesTable.createdBy)));
  return ventures.map((v) => v.id);
}

/** Checks whether a single venture is accessible to the user. */
async function canAccessVenture(userId: string, ventureId: number): Promise<boolean> {
  const [v] = await db
    .select({ id: venturesTable.id, createdBy: venturesTable.createdBy })
    .from(venturesTable)
    .where(eq(venturesTable.id, ventureId));
  if (!v) return false;
  return v.createdBy === null || v.createdBy === userId;
}

router.get("/agents/swarm-status", async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const ventureIds = await accessibleVentureIds(userId);

  const allAgents =
    ventureIds.length > 0
      ? await db.select().from(agentsTable).where(inArray(agentsTable.ventureId, ventureIds))
      : [];

  const byStatus = { idle: 0, running: 0, completed: 0, error: 0 };
  const byType: Record<string, number> = { strategy: 0, ops: 0, market_testing: 0 };

  for (const agent of allAgents) {
    byStatus[agent.status as keyof typeof byStatus] =
      (byStatus[agent.status as keyof typeof byStatus] ?? 0) + 1;
    byType[agent.type] = (byType[agent.type] ?? 0) + 1;
  }

  res.json(
    GetSwarmStatusResponse.parse({
      totalAgents: allAgents.length,
      idleAgents: byStatus.idle,
      runningAgents: byStatus.running,
      completedAgents: byStatus.completed,
      errorAgents: byStatus.error,
      agentsByType: Object.entries(byType).map(([type, count]) => ({ type, count })),
    }),
  );
});

router.get("/agents", async (req, res): Promise<void> => {
  const query = ListAgentsQueryParams.safeParse(req.query);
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
    const agents = await db
      .select()
      .from(agentsTable)
      .where(eq(agentsTable.ventureId, query.data.ventureId))
      .orderBy(desc(agentsTable.createdAt));
    res.json(ListAgentsResponse.parse(stripNulls(agents)));
    return;
  }

  const ventureIds = await accessibleVentureIds(userId);
  const agents =
    ventureIds.length > 0
      ? await db
          .select()
          .from(agentsTable)
          .where(inArray(agentsTable.ventureId, ventureIds))
          .orderBy(desc(agentsTable.createdAt))
      : [];
  res.json(ListAgentsResponse.parse(stripNulls(agents)));
});

router.post("/agents", async (req, res): Promise<void> => {
  const parsed = CreateAgentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const userId = req.user!.id;
  const ok = await canAccessVenture(userId, parsed.data.ventureId);
  if (!ok) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const [agent] = await db.insert(agentsTable).values(parsed.data).returning();
  res.status(201).json(GetAgentResponse.parse(stripNulls(agent)));
});

router.get("/agents/:id", async (req, res): Promise<void> => {
  const params = GetAgentParams.safeParse({ id: Number(req.params.id) });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [agent] = await db.select().from(agentsTable).where(eq(agentsTable.id, params.data.id));
  if (!agent) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  const ok = await canAccessVenture(req.user!.id, agent.ventureId);
  if (!ok) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  res.json(GetAgentResponse.parse(stripNulls(agent)));
});

router.put("/agents/:id", async (req, res): Promise<void> => {
  const params = UpdateAgentParams.safeParse({ id: Number(req.params.id) });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const parsed = UpdateAgentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [existing] = await db.select().from(agentsTable).where(eq(agentsTable.id, params.data.id));
  if (!existing) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  const ok = await canAccessVenture(req.user!.id, existing.ventureId);
  if (!ok) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const [agent] = await db
    .update(agentsTable)
    .set(parsed.data)
    .where(eq(agentsTable.id, params.data.id))
    .returning();
  res.json(UpdateAgentResponse.parse(stripNulls(agent)));
});

router.delete("/agents/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid agent id" });
    return;
  }

  const [existing] = await db.select().from(agentsTable).where(eq(agentsTable.id, id));
  if (!existing) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  const ok = await canAccessVenture(req.user!.id, existing.ventureId);
  if (!ok) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  await db.delete(agentsTable).where(eq(agentsTable.id, id));
  res.sendStatus(204);
});

router.post("/agents/:id/run", async (req, res): Promise<void> => {
  const params = RunAgentParams.safeParse({ id: Number(req.params.id) });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const parsed = RunAgentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [agent] = await db.select().from(agentsTable).where(eq(agentsTable.id, params.data.id));
  if (!agent) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  const ok = await canAccessVenture(req.user!.id, agent.ventureId);
  if (!ok) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  if (agent.status === "running") {
    res.status(409).json({ error: "Agent is already running" });
    return;
  }

  await db
    .update(agentsTable)
    .set({ status: "running", lastRunAt: new Date() })
    .where(eq(agentsTable.id, agent.id));

  const startTime = Date.now();
  try {
    const systemPrompt = AGENT_SYSTEM_PROMPTS[agent.type] ?? AGENT_SYSTEM_PROMPTS.strategy;
    const completion = await openai.chat.completions.create({
      model: "gpt-5.2",
      max_completion_tokens: 4096,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: parsed.data.prompt },
      ],
    });

    const output = completion.choices[0]?.message?.content ?? "No output generated.";
    const duration = Date.now() - startTime;

    await db
      .update(agentsTable)
      .set({ status: "completed", lastOutput: output, lastRunAt: new Date() })
      .where(eq(agentsTable.id, agent.id));

    await db.insert(timelineEventsTable).values({
      ventureId: agent.ventureId,
      eventType: "agent_run",
      title: `${agent.name} completed a run`,
      description: parsed.data.prompt.slice(0, 200),
      occurredAt: new Date(),
    });

    res.json(
      RunAgentResponse.parse({
        agentId: agent.id,
        output,
        tokensUsed: completion.usage?.total_tokens ?? 0,
        duration,
        createdAt: new Date(),
      }),
    );
  } catch (err) {
    await db.update(agentsTable).set({ status: "error" }).where(eq(agentsTable.id, agent.id));
    throw err;
  }
});

router.post("/agents/:id/run/stream", async (req, res): Promise<void> => {
  const params = RunAgentParams.safeParse({ id: Number(req.params.id) });
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const parsed = RunAgentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [agent] = await db.select().from(agentsTable).where(eq(agentsTable.id, params.data.id));
  if (!agent) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  const ok = await canAccessVenture(req.user!.id, agent.ventureId);
  if (!ok) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  if (agent.status === "running") {
    res.status(409).json({ error: "Agent is already running" });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const sendEvent = (data: object) => {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  const abort = new AbortController();
  let clientDisconnected = false;
  req.on("close", () => {
    clientDisconnected = true;
    abort.abort();
  });

  await db
    .update(agentsTable)
    .set({ status: "running", lastRunAt: new Date() })
    .where(eq(agentsTable.id, agent.id));

  const startTime = Date.now();
  let fullOutput = "";

  try {
    const systemPrompt = AGENT_SYSTEM_PROMPTS[agent.type] ?? AGENT_SYSTEM_PROMPTS.strategy;
    const stream = await openai.chat.completions.create(
      {
        model: "gpt-5.2",
        max_completion_tokens: 4096,
        stream: true,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: parsed.data.prompt },
        ],
      },
      { signal: abort.signal },
    );

    for await (const chunk of stream) {
      const token = chunk.choices[0]?.delta?.content ?? "";
      if (token) {
        fullOutput += token;
        sendEvent({ token });
      }
    }

    const duration = Date.now() - startTime;

    await db
      .update(agentsTable)
      .set({ status: "completed", lastOutput: fullOutput, lastRunAt: new Date() })
      .where(eq(agentsTable.id, agent.id));

    await db.insert(timelineEventsTable).values({
      ventureId: agent.ventureId,
      eventType: "agent_run",
      title: `${agent.name} completed a run`,
      description: parsed.data.prompt.slice(0, 200),
      occurredAt: new Date(),
    });

    sendEvent({ done: true, duration });
    res.end();
  } catch (err: unknown) {
    const isAbort = (err as Error)?.name === "AbortError" || abort.signal.aborted;
    if (isAbort) {
      if (!clientDisconnected) {
        await db.update(agentsTable).set({ status: "idle" }).where(eq(agentsTable.id, agent.id));
        sendEvent({ cancelled: true });
        res.end();
      } else {
        await db.update(agentsTable).set({ status: "idle" }).where(eq(agentsTable.id, agent.id));
      }
    } else {
      await db.update(agentsTable).set({ status: "error" }).where(eq(agentsTable.id, agent.id));
      sendEvent({ error: (err as Error)?.message ?? "Agent run failed" });
      res.end();
    }
  }
});

export default router;
