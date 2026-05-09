import { pgTable, text, serial, timestamp, integer, pgEnum, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { venturesTable } from "./ventures";

export const memorySourceEnum = pgEnum("memory_source", [
  "manual",
  "agent",
  "webhook",
  "import",
]);

export const memoryEntriesTable = pgTable(
  "memory_entries",
  {
    id:        serial("id").primaryKey(),
    ventureId: integer("venture_id").notNull().references(() => venturesTable.id, { onDelete: "cascade" }),
    title:     text("title").notNull(),
    content:   text("content").notNull(),
    tags:      text("tags").array().notNull().default([]),
    source:    memorySourceEnum("source").notNull().default("manual"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Covers: WHERE venture_id IN (...) ORDER BY created_at DESC LIMIT N
    index("memory_entries_venture_time_idx").on(t.ventureId, t.createdAt),
  ],
);

export const insertMemoryEntrySchema = createInsertSchema(memoryEntriesTable).omit({
  id: true,
  createdAt: true,
});
export type InsertMemoryEntry = z.infer<typeof insertMemoryEntrySchema>;
export type MemoryEntry = typeof memoryEntriesTable.$inferSelect;
