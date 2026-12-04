CREATE TABLE "kite_payout" (
	"transfer_id" uuid PRIMARY KEY NOT NULL,
	"destination_chain_id" uuid NOT NULL,
	"recipient" text NOT NULL,
	"mint_recipient" text NOT NULL,
	"amount" numeric(78, 0),
	"max_fee" numeric(78, 0) NOT NULL,
	"message" text,
	"message_hash" text,
	"attestation" text,
	"burn_hash" text,
	"destination_hash" text,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kite_payout_status_check" CHECK ("kite_payout"."status" IN ('Pending', 'Burned', 'Attested', 'Delivered', 'Fallback', 'Failed'))
);
--> statement-breakpoint
ALTER TABLE "kite_event" DROP CONSTRAINT "kite_event_category_check";--> statement-breakpoint
ALTER TABLE "kite_webhook" DROP CONSTRAINT "kite_webhook_categories_check";--> statement-breakpoint
ALTER TABLE "kite_app" ADD COLUMN "payout_chain_id" uuid;--> statement-breakpoint
ALTER TABLE "kite_app" ADD COLUMN "payout_address" text;--> statement-breakpoint
ALTER TABLE "kite_transfer" ADD COLUMN "settlement" text DEFAULT 'Local' NOT NULL;--> statement-breakpoint
ALTER TABLE "kite_transfer" ADD COLUMN "settlement_reason" text;--> statement-breakpoint
ALTER TABLE "kite_payout" ADD CONSTRAINT "kite_payout_transfer_id_kite_transfer_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."kite_transfer"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kite_payout" ADD CONSTRAINT "kite_payout_destination_chain_id_kite_chain_id_fk" FOREIGN KEY ("destination_chain_id") REFERENCES "public"."kite_chain"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kite_payout_status_idx" ON "kite_payout" USING btree ("status");--> statement-breakpoint
ALTER TABLE "kite_app" ADD CONSTRAINT "kite_app_payout_chain_id_kite_chain_id_fk" FOREIGN KEY ("payout_chain_id") REFERENCES "public"."kite_chain"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kite_app" ADD CONSTRAINT "kite_app_payout_check" CHECK (("kite_app"."payout_chain_id" IS NULL) = ("kite_app"."payout_address" IS NULL));--> statement-breakpoint
ALTER TABLE "kite_event" ADD CONSTRAINT "kite_event_category_check" CHECK ("kite_event"."category" IN ('Transfer', 'Deposit', 'Recovery', 'ExcessRefund', 'Chain', 'Payout'));--> statement-breakpoint
ALTER TABLE "kite_webhook" ADD CONSTRAINT "kite_webhook_categories_check" CHECK ("kite_webhook"."categories" <@ ARRAY['Transfer', 'Deposit', 'Recovery', 'ExcessRefund', 'Chain', 'Payout']::text[]);