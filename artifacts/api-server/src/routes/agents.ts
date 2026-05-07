import { Router, type IRouter } from "express";
import { eq, desc } from "drizzle-orm";
import { db, agentsTable } from "@workspace/db";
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

router.get("/agents/swarm-status", async (_req, res): Promise<void> => {
  const allAgents = await db.select().from(agentsTable);

  const byStatus = { idle: 0, running: 0, completed: 0, error: 0 };
  const byType: Record<string, number> = { strategy: 0, ops: 0, market_testing: 0 };

  for (const agent of allAgents) {
    byStatus[agent.status as keyof typeof byStatus] = (byStatus[agent.status as keyof typeof byStatus] ?? 0) + 1;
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

  let dbQuery = db.select().from(agentsTable).$dynamic();
  if (query.data.ventureId) {
    dbQuery = dbQuery.where(eq(agentsTable.ventureId, query.data.ventureId));
  }

  const agents = await dbQuery.orderBy(desc(agentsTable.createdAt));
  res.json(ListAgentsResponse.parse(stripNulls(agents)));
});

router.post("/agents", async (req, res): Promise<void> => {
  const parsed = CreateAgentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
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
  const [agent] = await db.update(agentsTable).set(parsed.data).where(eq(agentsTable.id, params.data.id)).returning();
  if (!agent) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  res.json(UpdateAgentResponse.parse(stripNulls(agent)));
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

  await db.update(agentsTable).set({ status: "running", lastRunAt: new Date() }).where(eq(agentsTable.id, agent.id));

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

export default router;
