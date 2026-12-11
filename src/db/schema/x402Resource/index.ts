import {
  pgTable,
  uuid,
  text,
  jsonb,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { transfer } from "../transfer";
import { app } from "../app";

export const x402Resource = pgTable(
  "kite_x402_resource",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appId: uuid("app_id")
      .notNull()
      .references(() => app.id, { onDelete: "restrict" }),
    url: text("url").notNull(),
    description: text("description"),
    mimeType: text("mime_type"),
    serviceName: text("service_name"),
    tags: text("tags").array(),
    iconUrl: text("icon_url"),
    accepts: jsonb("accepts").notNull(),
    extensions: jsonb("extensions").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastSettledAt: timestamp("last_settled_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("kite_x402_resource_app_id_url_key").on(table.appId, table.url),
  ],
);

export const x402ResourceRelations = relations(
  x402Resource,
  ({ one, many }) => ({
    app: one(app, { fields: [x402Resource.appId], references: [app.id] }),
    transfers: many(transfer),
  }),
);
