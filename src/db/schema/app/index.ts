import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  numeric,
} from "drizzle-orm/pg-core";
import { appX402Chain } from "../appX402Chain";
import { paymentLink } from "../paymentLink";
import { relations } from "drizzle-orm";
import { customer } from "../customer";
import { transfer } from "../transfer";
import { appChain } from "../appChain";
import { webhook } from "../webhook";
import { apiKey } from "../apiKey";
import { quote } from "../quote";
import { event } from "../event";
import { fee } from "../fee";

export const app = pgTable("kite_app", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  icon: text("icon"),
  websiteUrl: text("website_url"),
  termsOfServiceUrl: text("terms_of_service_url"),
  privacyPolicyUrl: text("privacy_policy_url"),
  payoutAsset: text("payout_asset"),
  payoutAddress: text("payout_address"),
  payoutMinAmount: numeric("payout_min_amount", {
    precision: 38,
    scale: 6,
    mode: "string",
  }),
  x402Enabled: boolean("x402_enabled").notNull().default(false),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
});

export const appRelations = relations(app, ({ many }) => ({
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
}));
