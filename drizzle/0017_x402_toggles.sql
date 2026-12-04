CREATE TABLE "kite_app_x402_chain" (
	"app_id" uuid NOT NULL,
	"chain_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kite_app_x402_chain_app_id_chain_id_pk" PRIMARY KEY("app_id","chain_id")
);
--> statement-breakpoint
ALTER TABLE "kite_payout" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "kite_payout" CASCADE;--> statement-breakpoint
ALTER TABLE "kite_event" DROP CONSTRAINT "kite_event_category_check";--> statement-breakpoint
ALTER TABLE "kite_webhook" DROP CONSTRAINT "kite_webhook_categories_check";--> statement-breakpoint
ALTER TABLE "kite_event" ALTER COLUMN "app_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "kite_webhook" ALTER COLUMN "app_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "kite_app" ADD COLUMN "x402_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "kite_app_chain" ADD COLUMN "x402_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "kite_chain_config" ADD COLUMN "x402_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "kite_quote" ADD COLUMN "channel" text DEFAULT 'checkout' NOT NULL;--> statement-breakpoint
ALTER TABLE "kite_app_x402_chain" ADD CONSTRAINT "kite_app_x402_chain_app_id_kite_app_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."kite_app"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kite_app_x402_chain" ADD CONSTRAINT "kite_app_x402_chain_chain_id_kite_chain_id_fk" FOREIGN KEY ("chain_id") REFERENCES "public"."kite_chain"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kite_app_x402_chain_chain_id_idx" ON "kite_app_x402_chain" USING btree ("chain_id");--> statement-breakpoint
ALTER TABLE "kite_app" DROP COLUMN "payout_asset";--> statement-breakpoint
ALTER TABLE "kite_app" DROP COLUMN "payout_address";--> statement-breakpoint
ALTER TABLE "kite_token" DROP COLUMN "near_intents_asset_id";--> statement-breakpoint
ALTER TABLE "kite_event" ADD CONSTRAINT "kite_event_category_check" CHECK ("kite_event"."category" IN ('Transfer', 'Deposit', 'Recovery', 'ExcessRefund', 'Chain'));--> statement-breakpoint
ALTER TABLE "kite_quote" ADD CONSTRAINT "kite_quote_channel_check" CHECK ("kite_quote"."channel" IN ('checkout', 'x402'));--> statement-breakpoint
ALTER TABLE "kite_webhook" ADD CONSTRAINT "kite_webhook_categories_check" CHECK ("kite_webhook"."categories" <@ ARRAY['Transfer', 'Deposit', 'Recovery', 'ExcessRefund', 'Chain']::text[]);--> statement-breakpoint
UPDATE "kite_quote" SET "channel" = 'x402' WHERE "id" IN (SELECT "quote_id" FROM "kite_transfer" WHERE "x402_offer" = true);--> statement-breakpoint
UPDATE "kite_app" SET "x402_enabled" = true WHERE "id" IN (SELECT DISTINCT "app_id" FROM "kite_transfer" WHERE "x402_offer" = true);--> statement-breakpoint
INSERT INTO "kite_app_x402_chain" ("app_id", "chain_id") SELECT DISTINCT t."app_id", q."chain_id" FROM "kite_transfer" t INNER JOIN "kite_quote" q ON q."id" = t."quote_id" WHERE t."x402_offer" = true ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "kite_app_chain" ac SET "x402_enabled" = true FROM "kite_app_x402_chain" x WHERE x."app_id" = ac."app_id" AND x."chain_id" = ac."chain_id";--> statement-breakpoint
UPDATE "kite_fee" SET "condition" = "condition" || '{"channel":{"_eq":"checkout"}}'::jsonb WHERE "app_id" IS NULL AND NOT ("condition" ? 'channel');--> statement-breakpoint
DELETE FROM "kite_kv" WHERE "key" = 'NearIntentsApiKey';
