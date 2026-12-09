import {
  pgTable,
  boolean,
  uuid,
  text,
  jsonb,
  numeric,
  timestamp,
  check,
  foreignKey,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { type SerializedKite_ITransfer } from "../../../shared/kiteContract";
import {
  Provider,
  Settlement,
  SettlementReason,
  TransferStatus,
} from "../../../shared/constants";
import { toEnum, toSqlList } from "../utils";
import { transferTimeline } from "../transferTimeline";
import { operatorForward } from "../operatorForward";
import { sql, relations } from "drizzle-orm";
import { x402Resource } from "../x402Resource";
import { deposit } from "../deposit";
import { payout } from "../payout";
import { quote } from "../quote";
import { app } from "../app";

export const transfer = pgTable(
  "kite_transfer",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appId: uuid("app_id")
      .notNull()
      .references(() => app.id, { onDelete: "restrict" }),
    quoteId: uuid("quote_id").notNull(),
    settlementRecipient: text("settlement_recipient").notNull(),
    settlement: text("settlement", { enum: toEnum(Settlement) })
      .notNull()
      .default(Settlement.Local),
    settlementReason: text("settlement_reason", {
      enum: toEnum(SettlementReason),
    }),
    minAmountOut: numeric("min_amount_out", {
      precision: 78,
      scale: 0,
      mode: "bigint",
    }).notNull(),
    refundAddress: text("refund_address").notNull(),
    payinAddress: text("payin_address").notNull(),
    trackedBy: text("tracked_by", { enum: toEnum(Provider) })
      .array()
      .notNull()
      .default([]),
    kiteTransferInput: jsonb("kite_transfer_input")
      .$type<SerializedKite_ITransfer>()
      .notNull(),
    status: text("status", { enum: toEnum(TransferStatus) }).notNull(),
    settlementBlockchainHash: text("settlement_blockchain_hash"),
    settlementCallId: text("settlement_call_id"),
    refundBlockchainHash: text("refund_blockchain_hash"),
    x402Payer: text("x402_payer"),
    x402AuthorizationNonce: text("x402_authorization_nonce"),
    x402AuthorizationHash: text("x402_authorization_hash"),
    x402SettlementCallId: text("x402_settlement_call_id"),
    x402BlockchainHash: text("x402_blockchain_hash"),
    x402PaymentId: text("x402_payment_id"),
    x402ResourceId: uuid("x402_resource_id").references(() => x402Resource.id, {
      onDelete: "restrict",
    }),
    x402LeaseExpiresAt: timestamp("x402_lease_expires_at", {
      withTimezone: true,
    }),
    x402SettledAt: timestamp("x402_settled_at", { withTimezone: true }),
    x402Offer: boolean("x402_offer").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("kite_transfer_app_id_idx").on(table.appId),
    index("kite_transfer_created_at_idx").on(table.createdAt),
    index("kite_transfer_status_idx").on(table.status),
    uniqueIndex("kite_transfer_quote_id_key").on(table.quoteId),
    uniqueIndex("kite_transfer_payin_address_key").on(table.payinAddress),
    uniqueIndex("kite_transfer_x402_authorization_hash_key").on(
      table.x402AuthorizationHash,
    ),
    uniqueIndex("kite_transfer_app_id_x402_payment_id_key").on(
      table.appId,
      table.x402PaymentId,
    ),
    index("kite_transfer_x402_resource_id_settled_at_idx").on(
      table.x402ResourceId,
      table.x402SettledAt,
    ),
    check(
      "kite_transfer_status_check",
      sql`${table.status} IN (${toSqlList(toEnum(TransferStatus))})`,
    ),
    foreignKey({
      name: "kite_transfer_quote_app_fk",
      columns: [table.quoteId, table.appId],
      foreignColumns: [quote.id, quote.appId],
    }).onDelete("restrict"),
  ],
);

export const transferRelations = relations(transfer, ({ one, many }) => ({
  quote: one(quote, { fields: [transfer.quoteId], references: [quote.id] }),
  app: one(app, { fields: [transfer.appId], references: [app.id] }),
  timeline: many(transferTimeline),
  deposits: many(deposit),
  operatorForwards: many(operatorForward),
  payout: one(payout),
  x402Resource: one(x402Resource, {
    fields: [transfer.x402ResourceId],
    references: [x402Resource.id],
  }),
}));
