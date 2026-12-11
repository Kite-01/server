ALTER TABLE "kite_chain_config" ALTER COLUMN "usd_pegged_token_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "kite_token" ADD COLUMN "coingecko_id" text;