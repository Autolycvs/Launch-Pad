import { Router, type IRouter } from "express";
import { eq, desc, or, isNull, inArray, and, ne } from "drizzle-orm";

const LIST_LIMIT = 200;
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
import {
  withOpenAIRetry,
  OpenAICircuitOpenError,
  circuitState,
  recordSuccess,
  recordFailure,
} from "../lib/openai-circuit";

const openai = new OpenAI({
  baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
  apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY ?? "placeholder",
});

/** Maximum time to wait for an OpenAI response before aborting (90 seconds). */
const OPENAI_TIMEOUT_MS = 90_000;

/**
 * Classifies an error from the OpenAI layer (SDK errors, circuit-breaker
 * open, timeouts) into an HTTP status code + user-readable message.
 *
 * Rate limit (429)            → 429  with retry hint
 * Circuit breaker OPEN        → 503  with retryAfter seconds
 * Auth / key misconfigured    → 503  so ops is alerted
 * OpenAI server errors (5xx)  → 503  transient upstream
 * Timeout / abort             → 504  gateway timeout
 * Everything else             → 500
 */
function classifyOpenAIError(err: unknown): { status: number; message: string } {
  if (err instanceof OpenAICircuitOpenError) {
    return {
      status: 503,
      message: err.message, // already user-readable with retryAfterSeconds
    };
  }
  if (err instanceof OpenAI.APIError) {
    if (err.status === 429) {
      return {
        status: 429,
        message: "AI service is rate-limited. Please wait a moment and try again.",
      };
    }
    if (err.status === 401 || err.status === 403) {
      return {
        status: 503,
        message:
          "AI service is not configured correctly. Check AI_INTEGRATIONS_OPENAI_API_KEY.",
      };
    }
    if (err.status && err.status >= 500) {
      return {
        status: 503,
        message: "AI service is temporarily unavailable. Please try again.",
      };
    }
  }
  const name = (err as Error)?.name;
  if (name === "TimeoutError" || name === "AbortError") {
    return {
      status: 504,
      message: "AI service did not respond within 90 seconds. Please try again.",
    };
  }
  return { status: 500, message: "Agent run failed due to an unexpected error." };
}

const AGENT_SYSTEM_PROMPTS: Record<string, string> = {
  strategy:
    "You are a Strategy Agent in VentureForge — a world-class strategic advisor for LLM-native startups. Analyze markets, formulate go-to-market strategies, identify competitive moats, and model venture trajectories. Provide sharp, structured, actionable strategic insights. Format your output with clear sections using markdown headers.",
  ops: "You are an Ops Agent in VentureForge — an expert operational advisor for early-stage startups. Help structure processes, identify operational bottlenecks, define OKRs, and create execution playbooks. Provide practical, step-by-step operational guidance formatted with clear markdown sections.",
  market_testing:
    "You are a Market Testing Agent in VentureForge — a specialist in rapid market validation and customer discovery. Design experiments, analyze signals, interpret traction metrics, and help founders test assumptions fast. Provide rigorous, data-driven market insights formatted with clear markdown sections.",
};

const router: IRouter = Router();

/**
 * Returns up to LIST_LIMIT venture IDs accessible to the current user.
 *
 * Capped to prevent the resulting IN (...) clause from becoming unbounded
 * when a user has thousands of ventures (load testing showed this was the
 * root cause of multi-second P99 latency and 1 GB+ heap growth).
 */
async function accessibleVentureIds(userId: string): Promise<number[]> {
  const ventures = await db
    .select({ id: venturesTable.id })
    .from(venturesTable)
    .where(or(eq(venturesTable.createdBy, userId), isNull(venturesTable.createdBy)))
    .limit(LIST_LIMIT);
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
      .orderBy(desc(agentsTable.createdAt))
      .limit(LIST_LIMIT);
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
          .limit(LIST_LIMIT)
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

  const [existing] = await db
    .select({ id: agentsTable.id, ventureId: agentsTable.ventureId })
    .from(agentsTable)
    .where(eq(agentsTable.id, id));
  if (!existing) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  const ok = await canAccessVenture(req.user!.id, existing.ventureId);
  if (!ok) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  // Atomic delete: RETURNING detects a concurrent delete that won the race.
  const [deleted] = await db
    .delete(agentsTable)
    .where(eq(agentsTable.id, id))
    .returning({ id: agentsTable.id });

  if (!deleted) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  res.sendStatus(204);
});

// ---------------------------------------------------------------------------
// Non-streaming agent run  (circuit breaker + exponential-backoff retry)
// ---------------------------------------------------------------------------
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

  // Fast-fail before touching DB if circuit is open.
  {
    const cs = circuitState();
    if (cs.state === "OPEN") {
      res.status(503).json({
        error: `AI service circuit breaker is open. Too many recent failures. Retry in ${cs.retryAfterSeconds}s.`,
      });
      return;
    }
  }

  // Atomic claim: only ONE concurrent request can win this UPDATE.
  // The SELECT above is a non-atomic fast-path check — two requests can both
  // read status='idle' before either reaches this UPDATE.  By adding
  // `AND status != 'running'` to the WHERE clause, PostgreSQL's row-level lock
  // ensures exactly one request flips the status; the other gets 0 rows back.
  const claimed = await db
    .update(agentsTable)
    .set({ status: "running", lastRunAt: new Date() })
    .where(and(eq(agentsTable.id, agent.id), ne(agentsTable.status, "running")))
    .returning({ id: agentsTable.id });

  if (claimed.length === 0) {
    res.status(409).json({ error: "Agent is already running" });
    return;
  }

  const startTime = Date.now();
  try {
    const systemPrompt = AGENT_SYSTEM_PROMPTS[agent.type] ?? AGENT_SYSTEM_PROMPTS.strategy;

    /**
     * withOpenAIRetry wraps the call with:
     *  1. Circuit-breaker check (OPEN → immediate OpenAICircuitOpenError)
     *  2. Up to 2 retries for 429 / transient 5xx with 1 s / 2 s backoff
     *  3. Failure recording after each error (5 failures → OPEN circuit)
     */
    const completion = await withOpenAIRetry(
      () =>
        openai.chat.completions.create(
          {
            model: "gpt-5.2",
            max_completion_tokens: 4096,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: parsed.data.prompt },
            ],
          },
          { signal: AbortSignal.timeout(OPENAI_TIMEOUT_MS) },
        ),
      req.log,
    );

    const output = completion.choices[0]?.message?.content ?? "No output generated.";
    const duration = Date.now() - startTime;

    /**
     * Steps 2 + 3 are wrapped in a single transaction so that the status
     * update and the timeline event either both commit or both roll back.
     * If the timeline insert fails (e.g. FK violation) the status is NOT
     * flipped to 'completed' — it stays 'running' until boot recovery sets
     * it to 'error'.  This prevents the split state where output is saved
     * but no timeline record exists.
     */
    await db.transaction(async (tx) => {
      await tx
        .update(agentsTable)
        .set({ status: "completed", lastOutput: output, lastRunAt: new Date() })
        .where(eq(agentsTable.id, agent.id));

      await tx.insert(timelineEventsTable).values({
        ventureId: agent.ventureId,
        eventType: "agent_run",
        title: `${agent.name} completed a run`,
        description: parsed.data.prompt.slice(0, 200),
        occurredAt: new Date(),
      });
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
    // Best-effort: mark agent as errored. If this DB write fails too (e.g. DB
    // is offline), the agent will be recovered to 'error' status on next boot.
    try {
      await db.update(agentsTable).set({ status: "error" }).where(eq(agentsTable.id, agent.id));
    } catch (dbErr) {
      req.log.error({ err: dbErr }, "Failed to mark agent as errored after run failure");
    }

    const { status, message } = classifyOpenAIError(err);
    req.log.error({ err, agentId: agent.id, circuitState: circuitState() }, "Agent run failed");
    res.status(status).json({ error: message });
  }
});

// ---------------------------------------------------------------------------
// Streaming SSE agent run  (circuit breaker check + failure recording)
//
// For SSE, we check the circuit BEFORE sending headers so we can return a
// clean JSON 503 if it's open.  We don't retry mid-stream because we've
// already flushed the SSE handshake to the client.
// ---------------------------------------------------------------------------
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

  // Circuit-breaker check BEFORE headers are flushed — allows clean JSON 503.
  {
    const cs = circuitState();
    if (cs.state === "OPEN") {
      res.status(503).json({
        error: `AI service circuit breaker is open. Too many recent failures. Retry in ${cs.retryAfterSeconds}s.`,
      });
      return;
    }
  }

  // Atomic claim BEFORE flushHeaders() so we can still return a clean JSON 409
  // if another concurrent request already won the race and set status='running'.
  // Once SSE headers are flushed the response type is locked to text/event-stream
  // and a JSON error body is no longer possible.
  const claimedStream = await db
    .update(agentsTable)
    .set({ status: "running", lastRunAt: new Date() })
    .where(and(eq(agentsTable.id, agent.id), ne(agentsTable.status, "running")))
    .returning({ id: agentsTable.id });

  if (claimedStream.length === 0) {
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

  // clientAbort fires when the browser closes the connection.
  const clientAbort = new AbortController();
  let clientDisconnected = false;
  req.on("close", () => {
    clientDisconnected = true;
    clientAbort.abort();
  });

  // serverTimeout fires if OpenAI doesn't complete within OPENAI_TIMEOUT_MS.
  const serverTimeout = AbortSignal.timeout(OPENAI_TIMEOUT_MS);

  // The combined signal aborts when either fires.
  const combinedSignal = AbortSignal.any([clientAbort.signal, serverTimeout]);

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
      { signal: combinedSignal },
    );

    for await (const chunk of stream) {
      const token = chunk.choices[0]?.delta?.content ?? "";
      if (token) {
        fullOutput += token;
        sendEvent({ token });
      }
    }

    const duration = Date.now() - startTime;

    // Successful stream — record success to close/keep circuit healthy.
    recordSuccess();

    /**
     * Same atomic guarantee as the non-streaming path: status update and
     * timeline insert are in one transaction so they either both commit or
     * both roll back.
     */
    await db.transaction(async (tx) => {
      await tx
        .update(agentsTable)
        .set({ status: "completed", lastOutput: fullOutput, lastRunAt: new Date() })
        .where(eq(agentsTable.id, agent.id));

      await tx.insert(timelineEventsTable).values({
        ventureId: agent.ventureId,
        eventType: "agent_run",
        title: `${agent.name} completed a run`,
        description: parsed.data.prompt.slice(0, 200),
        occurredAt: new Date(),
      });
    });

    sendEvent({ done: true, duration });
    res.end();
  } catch (err: unknown) {
    const timedOut = serverTimeout.aborted;
    const isAbort =
      (err as Error)?.name === "AbortError" || combinedSignal.aborted;

    if (isAbort && !timedOut) {
      // Client disconnected voluntarily (user clicked "Cancel").
      // Not a service failure — do not record against the circuit.
      await db.update(agentsTable).set({ status: "idle" }).where(eq(agentsTable.id, agent.id));
      if (!clientDisconnected) {
        sendEvent({ cancelled: true });
        res.end();
      }
    } else if (timedOut) {
      // Server-side 90 s timeout — counts as a circuit failure.
      recordFailure(err);
      req.log.warn({ agentId: agent.id, circuitState: circuitState() }, "Agent stream timed out");
      try {
        await db.update(agentsTable).set({ status: "error" }).where(eq(agentsTable.id, agent.id));
      } catch (dbErr) {
        req.log.error({ err: dbErr }, "Failed to mark agent as errored after stream timeout");
      }
      if (!clientDisconnected) {
        sendEvent({
          error: "Agent run timed out after 90 seconds with no response from the AI service. Please try again.",
        });
        res.end();
      }
    } else {
      // All other errors: classify, record failure, surface to client.
      recordFailure(err);
      const { message } = classifyOpenAIError(err);
      req.log.error({ err, agentId: agent.id, circuitState: circuitState() }, "Agent stream failed");
      try {
        await db.update(agentsTable).set({ status: "error" }).where(eq(agentsTable.id, agent.id));
      } catch (dbErr) {
        req.log.error({ err: dbErr }, "Failed to mark agent as errored after stream failure");
      }
      if (!clientDisconnected) {
        sendEvent({ error: message });
        res.end();
      }
    }
  }
});

export default router;
