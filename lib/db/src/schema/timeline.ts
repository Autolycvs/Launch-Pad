import { pgTable, text, serial, timestamp, integer, pgEnum, jsonb, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { venturesTable } from "./ventures";

export const eventTypeEnum = pgEnum("event_type", [
  "decision",
  "milestone",
  "agent_run",
  "integration",
  "note",
]);

export const timelineEventsTable = pgTable(
  "timeline_events",
  {
    id:          serial("id").primaryKey(),
    ventureId:   integer("venture_id").notNull().references(() => venturesTable.id, { onDelete: "cascade" }),
    eventType:   eventTypeEnum("event_type").notNull(),
    title:       text("title").notNull(),
    description: text("description"),
    metadata:    jsonb("metadata"),
    occurredAt:  timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt:   timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Covers: WHERE venture_id IN (...) ORDER BY occurred_at DESC LIMIT N
    index("timeline_events_venture_time_idx").on(t.ventureId, t.occurredAt),
    // Covers: ORDER BY occurred_at DESC LIMIT 10 — dashboard recent activity
    index("timeline_events_occurred_at_idx").on(t.occurredAt),
  ],
);

export const insertTimelineEventSchema = createInsertSchema(timelineEventsTable).omit({
  id: true,
  createdAt: true,
});
export type InsertTimelineEvent = z.infer<typeof insertTimelineEventSchema>;
export type TimelineEvent = typeof timelineEventsTable.$inferSelect;
