import { pgTable, text, serial, timestamp, pgEnum, varchar, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const ventureStageEnum = pgEnum("venture_stage", [
  "ideation",
  "validation",
  "mvp",
  "growth",
  "scale",
]);

export const ventureStatusEnum = pgEnum("venture_status", [
  "active",
  "paused",
  "archived",
]);

export const venturesTable = pgTable(
  "ventures",
  {
    id:          serial("id").primaryKey(),
    name:        text("name").notNull(),
    description: text("description"),
    stage:       ventureStageEnum("stage").notNull().default("ideation"),
    status:      ventureStatusEnum("status").notNull().default("active"),
    industry:    text("industry"),
    targetMarket: text("target_market"),
    createdBy:   varchar("created_by"),
    createdAt:   timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt:   timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => [
    // Covers: WHERE (created_by = ? OR created_by IS NULL) ORDER BY created_at DESC LIMIT N
    // This is the hot path for every list-ventures query.
    index("ventures_owner_time_idx").on(t.createdBy, t.createdAt),
    // Covers: GROUP BY stage (dashboard stage breakdown)
    index("ventures_stage_idx").on(t.stage),
  ],
);

export const insertVentureSchema = createInsertSchema(venturesTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  createdBy: true,
});
export type InsertVenture = z.infer<typeof insertVentureSchema>;
export type Venture = typeof venturesTable.$inferSelect;
