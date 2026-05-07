import { pgTable, text, serial, timestamp, integer, pgEnum, real } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const blueprintCategoryEnum = pgEnum("blueprint_category", [
  "strategy",
  "gtm",
  "ops",
  "market_testing",
  "narrative",
  "micro_venture",
]);

export const blueprintsTable = pgTable("blueprints", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description"),
  category: blueprintCategoryEnum("category").notNull(),
  author: text("author").notNull(),
  tags: text("tags").array().notNull().default([]),
  usageCount: integer("usage_count").notNull().default(0),
  rating: real("rating").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertBlueprintSchema = createInsertSchema(blueprintsTable).omit({
  id: true,
  createdAt: true,
  usageCount: true,
  rating: true,
});
export type InsertBlueprint = z.infer<typeof insertBlueprintSchema>;
export type Blueprint = typeof blueprintsTable.$inferSelect;
