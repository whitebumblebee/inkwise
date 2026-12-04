-- Custom migration (spec 01 design §1): the runtime role, its grants, and FORCE RLS.
-- The role is created NOLOGIN when missing, so CI and fresh databases work. It never carries a
-- password here: the product owner sets LOGIN and the password once, outside migrations.
-- Tables created by later migrations get grants from the default privileges below, and their
-- ENABLE + FORCE lines from their own custom migration.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inkwise_app') THEN
    CREATE ROLE inkwise_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  END IF;
END $$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO inkwise_app;--> statement-breakpoint
-- No TRUNCATE (it ignores RLS) and nothing on schema "drizzle".
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO inkwise_app;--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO inkwise_app;--> statement-breakpoint
-- Tables and sequences the migrating role (the owner) creates later get the same grants.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO inkwise_app;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO inkwise_app;--> statement-breakpoint
-- ENABLE is repeated from 0001 so this migration stands on its own; FORCE makes the policies
-- bind a non-BYPASSRLS table owner too.
ALTER TABLE "user" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "user" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "user_key" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "user_key" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspace" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspace" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "book" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "book" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "revision" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "revision" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "usage_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "usage_event" FORCE ROW LEVEL SECURITY;
