import {
  pgTable,
  uuid,
  timestamp,
  primaryKey,
  index,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { chain } from "../chain";
import { app } from "../app";

export const appX402Chain = pgTable(
  "kite_app_x402_chain",
  {
    appId: uuid("app_id")
      .notNull()
      .references(() => app.id, { onDelete: "cascade" }),
    chainId: uuid("chain_id")
      .notNull()
      .references(() => chain.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.appId, table.chainId] }),
    index("kite_app_x402_chain_chain_id_idx").on(table.chainId),
  ],
);

export const appX402ChainRelations = relations(appX402Chain, ({ one }) => ({
  app: one(app, { fields: [appX402Chain.appId], references: [app.id] }),
  chain: one(chain, {
    fields: [appX402Chain.chainId],
    references: [chain.id],
  }),
}));
