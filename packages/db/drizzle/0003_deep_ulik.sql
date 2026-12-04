CREATE TYPE "public"."reject_reason" AS ENUM('my_style', 'wrong', 'not_now');--> statement-breakpoint
CREATE TYPE "public"."rule_category" AS ENUM('idea', 'specificity', 'repetition', 'reader', 'readability', 'correctness');--> statement-breakpoint
CREATE TYPE "public"."suggestion_severity" AS ENUM('low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "public"."suggestion_status" AS ENUM('open', 'accepted', 'edited', 'rejected', 'fixed_self', 'stale');--> statement-breakpoint
CREATE TYPE "public"."help_level" AS ENUM('1', '2', '3', 'mastered');--> statement-breakpoint
ALTER TYPE "public"."usage_status" ADD VALUE 'cancelled';--> statement-breakpoint
CREATE TABLE "account" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"provider" text NOT NULL,
	"provider_account_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "session" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"session_token_hash" text NOT NULL,
	"expires" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_token_hash_key" UNIQUE("session_token_hash")
);
--> statement-breakpoint
ALTER TABLE "session" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "verification_token" (
	"identifier" text NOT NULL,
	"token" text NOT NULL,
	"expires" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "verification_token_pkey" PRIMARY KEY("identifier","token")
);
--> statement-breakpoint
ALTER TABLE "verification_token" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "suggestion" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"revision_id" uuid NOT NULL,
	"anchor_from" text NOT NULL,
	"anchor_to" text NOT NULL,
	"quote_enc" "bytea" NOT NULL,
	"occurrence" integer NOT NULL,
	"quote_hash" text NOT NULL,
	"rule_id" text NOT NULL,
	"category" "rule_category" NOT NULL,
	"severity" "suggestion_severity" NOT NULL,
	"what_is_wrong_enc" "bytea" NOT NULL,
	"pointer_enc" "bytea" NOT NULL,
	"rewrite_enc" "bytea",
	"evidence_enc" "bytea",
	"help_level" "help_level" NOT NULL,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"status" "suggestion_status" DEFAULT 'open' NOT NULL,
	"reject_reason" "reject_reason",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "suggestion_occurrence_positive" CHECK ("suggestion"."occurrence" >= 1)
);
--> statement-breakpoint
ALTER TABLE "suggestion" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "skill_state" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"rule_id" text NOT NULL,
	"genre" "genre" NOT NULL,
	"level" "help_level" DEFAULT '1' NOT NULL,
	"state" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "skill_state" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "writer_profile" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"traits_enc" "bytea" NOT NULL,
	"summary_enc" "bytea",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "writer_profile" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "genre_pack" (
	"id" uuid PRIMARY KEY NOT NULL,
	"genre" "genre" NOT NULL,
	"version" integer NOT NULL,
	"content_hash" text NOT NULL,
	"body" jsonb NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rule" (
	"id" uuid PRIMARY KEY NOT NULL,
	"rule_id" text NOT NULL,
	"rubric_version" integer NOT NULL,
	"content_hash" text NOT NULL,
	"body" jsonb NOT NULL,
	"retired" boolean NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_spend_day" (
	"id" uuid PRIMARY KEY NOT NULL,
	"env" "env_name" NOT NULL,
	"day" date NOT NULL,
	"scope_key" text NOT NULL,
	"route" text,
	"user_id" uuid,
	"reserved_micros" bigint DEFAULT 0 NOT NULL,
	"settled_micros" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_spend_day_micros_non_negative" CHECK ("ai_spend_day"."reserved_micros" >= 0 and "ai_spend_day"."settled_micros" >= 0)
);
--> statement-breakpoint
ALTER TABLE "ai_spend_day" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ai_spend_reservation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"env" "env_name" NOT NULL,
	"day" date NOT NULL,
	"route" text NOT NULL,
	"user_id" uuid,
	"scope_keys" text[] NOT NULL,
	"micros" bigint NOT NULL,
	"actual_micros" bigint,
	"expires_at" timestamp with time zone NOT NULL,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_spend_reservation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "app_meta" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "admitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "usage_event" ADD COLUMN "provider_ms" integer;--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestion" ADD CONSTRAINT "suggestion_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestion" ADD CONSTRAINT "suggestion_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestion" ADD CONSTRAINT "suggestion_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggestion" ADD CONSTRAINT "suggestion_revision_id_revision_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."revision"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_state" ADD CONSTRAINT "skill_state_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skill_state" ADD CONSTRAINT "skill_state_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "writer_profile" ADD CONSTRAINT "writer_profile_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "writer_profile" ADD CONSTRAINT "writer_profile_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_spend_day" ADD CONSTRAINT "ai_spend_day_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_spend_reservation" ADD CONSTRAINT "ai_spend_reservation_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_provider_account_key" ON "account" USING btree ("provider","provider_account_id");--> statement-breakpoint
CREATE INDEX "verification_token_identifier_expires_idx" ON "verification_token" USING btree ("identifier","expires");--> statement-breakpoint
CREATE INDEX "suggestion_user_revision_idx" ON "suggestion" USING btree ("user_id","revision_id");--> statement-breakpoint
CREATE INDEX "suggestion_user_document_created_idx" ON "suggestion" USING btree ("user_id","document_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_state_rule_genre_key" ON "skill_state" USING btree ("user_id","workspace_id","rule_id","genre");--> statement-breakpoint
CREATE UNIQUE INDEX "writer_profile_version_key" ON "writer_profile" USING btree ("user_id","workspace_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "genre_pack_genre_content_hash_key" ON "genre_pack" USING btree ("genre","content_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "rule_rule_id_content_hash_key" ON "rule" USING btree ("rule_id","content_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_spend_day_scope_key" ON "ai_spend_day" USING btree ("env","day","scope_key");--> statement-breakpoint
CREATE INDEX "ai_spend_reservation_open_idx" ON "ai_spend_reservation" USING btree ("env","day","released_at","expires_at");--> statement-breakpoint
CREATE INDEX "user_waitlist_idx" ON "user" USING btree ("waitlisted","created_at","id");--> statement-breakpoint
CREATE POLICY "account_own" ON "account" AS PERMISSIVE FOR ALL TO public USING ("account"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("account"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "account_system_auth_all" ON "account" AS PERMISSIVE FOR ALL TO public USING (current_setting('app.system', true) = 'auth') WITH CHECK (current_setting('app.system', true) = 'auth');--> statement-breakpoint
CREATE POLICY "session_own" ON "session" AS PERMISSIVE FOR ALL TO public USING ("session"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("session"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "session_system_auth_all" ON "session" AS PERMISSIVE FOR ALL TO public USING (current_setting('app.system', true) = 'auth') WITH CHECK (current_setting('app.system', true) = 'auth');--> statement-breakpoint
CREATE POLICY "verification_token_system_auth_all" ON "verification_token" AS PERMISSIVE FOR ALL TO public USING (current_setting('app.system', true) = 'auth') WITH CHECK (current_setting('app.system', true) = 'auth');--> statement-breakpoint
CREATE POLICY "suggestion_own" ON "suggestion" AS PERMISSIVE FOR ALL TO public USING ("suggestion"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("suggestion"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "skill_state_own" ON "skill_state" AS PERMISSIVE FOR ALL TO public USING ("skill_state"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("skill_state"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "writer_profile_own" ON "writer_profile" AS PERMISSIVE FOR ALL TO public USING ("writer_profile"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("writer_profile"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "ai_spend_day_own_select" ON "ai_spend_day" AS PERMISSIVE FOR SELECT TO public USING ("ai_spend_day"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "ai_spend_day_own_delete" ON "ai_spend_day" AS PERMISSIVE FOR DELETE TO public USING ("ai_spend_day"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "ai_spend_day_system_budget_all" ON "ai_spend_day" AS PERMISSIVE FOR ALL TO public USING (current_setting('app.system', true) = 'budget') WITH CHECK (current_setting('app.system', true) = 'budget');--> statement-breakpoint
CREATE POLICY "ai_spend_reservation_own_select" ON "ai_spend_reservation" AS PERMISSIVE FOR SELECT TO public USING ("ai_spend_reservation"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "ai_spend_reservation_own_delete" ON "ai_spend_reservation" AS PERMISSIVE FOR DELETE TO public USING ("ai_spend_reservation"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "ai_spend_reservation_system_budget_all" ON "ai_spend_reservation" AS PERMISSIVE FOR ALL TO public USING (current_setting('app.system', true) = 'budget') WITH CHECK (current_setting('app.system', true) = 'budget');