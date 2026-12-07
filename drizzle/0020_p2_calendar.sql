CREATE TABLE "calendar_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"source" text DEFAULT 'internal' NOT NULL,
	"title" text NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"all_day" boolean DEFAULT false NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_events_end_after_start" CHECK ("calendar_events"."end_at" > "calendar_events"."start_at"),
	CONSTRAINT "calendar_events_title_not_blank" CHECK (length(btrim("calendar_events"."title")) > 0),
	CONSTRAINT "calendar_events_source_valid" CHECK ("calendar_events"."source" in ('internal'))
);
--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "calendar_layers" text[];--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD COLUMN "status" text DEFAULT 'planned' NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_events_user_start_idx" ON "calendar_events" USING btree ("user_id","start_at");--> statement-breakpoint
ALTER TABLE "schedule_blocks" ADD CONSTRAINT "schedule_blocks_status_valid" CHECK ("schedule_blocks"."status" in ('planned', 'done', 'skipped'));