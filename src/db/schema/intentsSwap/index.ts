import { pgTable, uuid, text, timestamp } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { transfer } from "../transfer";

export const intentsSwap = pgTable("kite_intents_swap", {
  transferId: uuid("transfer_id")
    .primaryKey()
    .references(() => transfer.id, { onDelete: "restrict" }),
  originAsset: text("origin_asset").notNull(),
  refundTo: text("refund_to").notNull(),
  depositAddress: text("deposit_address").notNull().unique(),
  amountIn: text("amount_in").notNull(),
  amountInFormatted: text("amount_in_formatted").notNull(),
  deadline: timestamp("deadline", { withTimezone: true }).notNull(),
  correlationId: text("correlation_id"),
  // 1Click's signed quote, kept for disputes
  signature: text("signature"),
  status: text("status").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
});

export const intentsSwapRelations = relations(intentsSwap, ({ one }) => ({
  transfer: one(transfer, {
    fields: [intentsSwap.transferId],
    references: [transfer.id],
  }),
}));
