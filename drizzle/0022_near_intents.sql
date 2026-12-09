CREATE TABLE "kite_intents_swap" (
	"transfer_id" uuid PRIMARY KEY NOT NULL,
	"origin_asset" text NOT NULL,
	"refund_to" text NOT NULL,
	"deposit_address" text NOT NULL,
	"amount_in" text NOT NULL,
	"amount_in_formatted" text NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"correlation_id" text,
	"signature" text,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kite_intents_swap_deposit_address_unique" UNIQUE("deposit_address")
);
--> statement-breakpoint
ALTER TABLE "kite_app" ADD COLUMN "near_intents_chain_id" uuid;--> statement-breakpoint
ALTER TABLE "kite_intents_swap" ADD CONSTRAINT "kite_intents_swap_transfer_id_kite_transfer_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."kite_transfer"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kite_app" ADD CONSTRAINT "kite_app_near_intents_chain_id_kite_chain_id_fk" FOREIGN KEY ("near_intents_chain_id") REFERENCES "public"."kite_chain"("id") ON DELETE restrict ON UPDATE no action;