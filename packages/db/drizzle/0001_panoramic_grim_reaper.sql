ALTER TABLE "user" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "user_key" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspace" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "book" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "revision" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "usage_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "user_own" ON "user" AS PERMISSIVE FOR ALL TO public USING ("user"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("user"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "user_system_auth_all" ON "user" AS PERMISSIVE FOR ALL TO public USING (current_setting('app.system', true) = 'auth') WITH CHECK (current_setting('app.system', true) = 'auth');--> statement-breakpoint
CREATE POLICY "user_key_own" ON "user_key" AS PERMISSIVE FOR ALL TO public USING ("user_key"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("user_key"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "user_key_system_auth_insert" ON "user_key" AS PERMISSIVE FOR INSERT TO public WITH CHECK (current_setting('app.system', true) = 'auth');--> statement-breakpoint
CREATE POLICY "workspace_own" ON "workspace" AS PERMISSIVE FOR ALL TO public USING ("workspace"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("workspace"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "workspace_system_auth_insert" ON "workspace" AS PERMISSIVE FOR INSERT TO public WITH CHECK (current_setting('app.system', true) = 'auth');--> statement-breakpoint
CREATE POLICY "book_own" ON "book" AS PERMISSIVE FOR ALL TO public USING ("book"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("book"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "document_own" ON "document" AS PERMISSIVE FOR ALL TO public USING ("document"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("document"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "revision_own" ON "revision" AS PERMISSIVE FOR ALL TO public USING ("revision"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("revision"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "usage_event_own_select" ON "usage_event" AS PERMISSIVE FOR SELECT TO public USING ("usage_event"."user_id" is not null and "usage_event"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "usage_event_own_unlink" ON "usage_event" AS PERMISSIVE FOR UPDATE TO public USING ("usage_event"."user_id" is not null and "usage_event"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid) WITH CHECK ("usage_event"."user_id" is null);--> statement-breakpoint
CREATE POLICY "usage_event_system_usage_insert" ON "usage_event" AS PERMISSIVE FOR INSERT TO public WITH CHECK (current_setting('app.system', true) = 'usage');--> statement-breakpoint
CREATE POLICY "usage_event_system_usage_select" ON "usage_event" AS PERMISSIVE FOR SELECT TO public USING (current_setting('app.system', true) = 'usage');