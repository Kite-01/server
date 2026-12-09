CREATE TABLE "kite_x402_resource" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"app_id" uuid NOT NULL,
	"url" text NOT NULL,
	"description" text,
	"service_name" text,
	"tags" text[],
	"icon_url" text,
	"accepts" jsonb NOT NULL,
	"extensions" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_settled_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "kite_transfer" ADD COLUMN "x402_payment_id" text;--> statement-breakpoint
ALTER TABLE "kite_transfer" ADD COLUMN "x402_resource_id" uuid;--> statement-breakpoint
ALTER TABLE "kite_x402_resource" ADD CONSTRAINT "kite_x402_resource_app_id_kite_app_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."kite_app"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "kite_x402_resource_app_id_url_key" ON "kite_x402_resource" USING btree ("app_id","url");--> statement-breakpoint
ALTER TABLE "kite_transfer" ADD CONSTRAINT "kite_transfer_x402_resource_id_kite_x402_resource_id_fk" FOREIGN KEY ("x402_resource_id") REFERENCES "public"."kite_x402_resource"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "kite_transfer_app_id_x402_payment_id_key" ON "kite_transfer" USING btree ("app_id","x402_payment_id");--> statement-breakpoint
CREATE INDEX "kite_transfer_x402_resource_id_settled_at_idx" ON "kite_transfer" USING btree ("x402_resource_id","x402_settled_at");