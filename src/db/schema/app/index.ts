import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  check,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { appX402Chain } from "../appX402Chain";
import { paymentLink } from "../paymentLink";
import { customer } from "../customer";
import { transfer } from "../transfer";
import { appChain } from "../appChain";
import { webhook } from "../webhook";
import { apiKey } from "../apiKey";
import { chain } from "../chain";
import { quote } from "../quote";
import { event } from "../event";
import { fee } from "../fee";

export const app = pgTable(
  "kite_app",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    icon: text("icon"),
    websiteUrl: text("website_url"),
    termsOfServiceUrl: text("terms_of_service_url"),
    privacyPolicyUrl: text("privacy_policy_url"),
    x402Enabled: boolean("x402_enabled").notNull().default(false),
    payoutChainId: uuid("payout_chain_id").references(() => chain.id, {
      onDelete: "restrict",
    }),
    payoutAddress: text("payout_address"),
    nearIntentsChainId: uuid("near_intents_chain_id").references(
      () => chain.id,
      { onDelete: "restrict" },
    ),
    nearIntentsAppPaysFee: boolean("near_intents_app_pays_fee")
      .notNull()
      .default(false),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check(
      "kite_app_payout_check",
      sql`(${table.payoutChainId} IS NULL) = (${table.payoutAddress} IS NULL)`,
    ),
  ],
);

export const appRelations = relations(app, ({ one, many }) => ({
  paymentLinks: many(paymentLink),
  customers: many(customer),
  transfers: many(transfer),
  webhooks: many(webhook),
  apiKeys: many(apiKey),
  events: many(event),
  quotes: many(quote),
  fees: many(fee),
  chains: many(appChain),
  x402Chains: many(appX402Chain),
  payoutChain: one(chain, {
    fields: [app.payoutChainId],
    references: [chain.id],
    relationName: "app_payout_chain",
  }),
  nearIntentsChain: one(chain, {
    fields: [app.nearIntentsChainId],
    references: [chain.id],
    relationName: "app_near_intents_chain",
  }),
}));
