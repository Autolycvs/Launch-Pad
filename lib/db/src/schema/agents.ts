import { pgTable, text, serial, timestamp, integer, pgEnum } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { venturesTable } from "./ventures";

export const agentTypeEnum = pgEnum("agent_type", [
  "strategy",
  "ops",
  "market_testing",
]);

export const agentStatusEnum = pgEnum("agent_status", [
  "idle",
  "running",
  "completed",
  "error",
]);

export const agentsTable = pgTable("agents", {
  id: serial("id").primaryKey(),
  ventureId: integer("venture_id").notNull().references(() => venturesTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  type: agentTypeEnum("type").notNull(),
  status: agentStatusEnum("status").notNull().default("idle"),
  description: text("description"),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  lastOutput: text("last_output"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertAgentSchema = createInsertSchema(agentsTable).omit({
  id: true,
  createdAt: true,
  lastRunAt: true,
  lastOutput: true,
});
export type InsertAgent = z.infer<typeof insertAgentSchema>;
export type Agent = typeof agentsTable.$inferSelect;
