CREATE TABLE "finance_fx_positions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"provider_id" uuid NOT NULL,
	"currency_code" char(3) NOT NULL,
	"cash_type" text NOT NULL,
	"quote_currency" char(3) NOT NULL,
	"current_rate" numeric(20, 10),
	"rate_date" date,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_fx_positions_id_user_uq" UNIQUE("id","user_id"),
	CONSTRAINT "finance_fx_positions_key_uq" UNIQUE("user_id","provider_id","currency_code","cash_type","quote_currency"),
	CONSTRAINT "finance_fx_positions_cash_type_valid" CHECK ("finance_fx_positions"."cash_type" in ('cash', 'spot')),
	CONSTRAINT "finance_fx_positions_currency_format" CHECK ("finance_fx_positions"."currency_code" ~ '^[A-Z]{3}$'),
	CONSTRAINT "finance_fx_positions_quote_format" CHECK ("finance_fx_positions"."quote_currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "finance_fx_positions_currencies_differ" CHECK ("finance_fx_positions"."currency_code" <> "finance_fx_positions"."quote_currency"),
	CONSTRAINT "finance_fx_positions_rate_positive" CHECK ("finance_fx_positions"."current_rate" is null or "finance_fx_positions"."current_rate" > 0)
);
--> statement-breakpoint
CREATE TABLE "finance_fx_trades" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"trade_date" date NOT NULL,
	"amount" numeric(24, 8) NOT NULL,
	"rate" numeric(20, 10) NOT NULL,
	"fee" numeric(24, 6) DEFAULT '0' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_fx_trades_kind_valid" CHECK ("finance_fx_trades"."kind" in ('buy', 'sell')),
	CONSTRAINT "finance_fx_trades_amount_positive" CHECK ("finance_fx_trades"."amount" > 0),
	CONSTRAINT "finance_fx_trades_rate_positive" CHECK ("finance_fx_trades"."rate" > 0),
	CONSTRAINT "finance_fx_trades_fee_nonnegative" CHECK ("finance_fx_trades"."fee" >= 0)
);
--> statement-breakpoint
ALTER TABLE "finance_fx_positions" ADD CONSTRAINT "finance_fx_positions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_fx_positions" ADD CONSTRAINT "finance_fx_positions_provider_fk" FOREIGN KEY ("provider_id","user_id") REFERENCES "public"."finance_providers"("id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_fx_trades" ADD CONSTRAINT "finance_fx_trades_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_fx_trades" ADD CONSTRAINT "finance_fx_trades_position_fk" FOREIGN KEY ("position_id","user_id") REFERENCES "public"."finance_fx_positions"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "finance_fx_positions_provider_idx" ON "finance_fx_positions" USING btree ("provider_id");--> statement-breakpoint
CREATE INDEX "finance_fx_trades_position_idx" ON "finance_fx_trades" USING btree ("position_id","trade_date");