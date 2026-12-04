import {
  pgTable,
  uuid,
  text,
  integer,
  numeric,
  timestamp,
  index,
  check,
} from "drizzle-orm/pg-core";
import { toEnum, toSqlList } from "../utils";
import { sql, relations } from "drizzle-orm";
import { PayoutStatus } from "../../../shared/constants";
import { transfer } from "../transfer";
import { chain } from "../chain";

export const payout = pgTable(
  "kite_payout",
  {
    transferId: uuid("transfer_id")
      .primaryKey()
      .references(() => transfer.id, { onDelete: "restrict" }),
    destinationChainId: uuid("destination_chain_id")
      .notNull()
      .references(() => chain.id, { onDelete: "restrict" }),
    recipient: text("recipient").notNull(),
    mintRecipient: text("mint_recipient").notNull(),
    amount: numeric("amount", { precision: 78, scale: 0, mode: "bigint" }),
    maxFee: numeric("max_fee", {
      precision: 78,
      scale: 0,
      mode: "bigint",
    }).notNull(),
    message: text("message"),
    messageHash: text("message_hash"),
    attestation: text("attestation"),
    burnHash: text("burn_hash"),
    destinationHash: text("destination_hash"),
    status: text("status", { enum: toEnum(PayoutStatus) }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("kite_payout_status_idx").on(table.status),
    check(
      "kite_payout_status_check",
      sql`${table.status} IN (${toSqlList(toEnum(PayoutStatus))})`,
    ),
  ],
);

export const payoutRelations = relations(payout, ({ one }) => ({
  transfer: one(transfer, {
    fields: [payout.transferId],
    references: [transfer.id],
  }),
  destinationChain: one(chain, {
    fields: [payout.destinationChainId],
    references: [chain.id],
  }),
}));
