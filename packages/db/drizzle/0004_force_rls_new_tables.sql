-- Custom migration (spec 01 task 2.1, design §1): FORCE row level security on every table
-- added by 0003, and the grant limits on the registry, app_meta and writer_profile.
-- Migration 0002's default privileges gave inkwise_app SELECT, INSERT, UPDATE, DELETE on these
-- tables when 0003 created them, so the limits below must be revoked explicitly.
-- ENABLE is repeated from 0003 so this migration stands on its own.
ALTER TABLE "account" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "session" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "session" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- No user_id (Auth.js's own table), but it holds sign-in tokens: only the auth purpose reaches it.
ALTER TABLE "verification_token" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "verification_token" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "suggestion" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "suggestion" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "writer_profile" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "writer_profile" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "skill_state" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "skill_state" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_spend_day" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_spend_day" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_spend_reservation" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_spend_reservation" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Global_Registry and app_meta hold no user data and have no RLS: the app role reads only.
REVOKE INSERT, UPDATE, DELETE ON "rule" FROM inkwise_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON "genre_pack" FROM inkwise_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON "app_meta" FROM inkwise_app;--> statement-breakpoint
-- Profile versions are insert-only (Requirement 5.6): earlier versions never change.
REVOKE UPDATE ON "writer_profile" FROM inkwise_app;
