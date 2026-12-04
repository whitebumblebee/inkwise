import { asc, eq } from "drizzle-orm";
import { workspace } from "../schema/index.ts";
import type { ScopeContext } from "./scope.ts";

/**
 * The user's personal workspace: their first one. Ids are UUIDv7, so id order is creation
 * order. Profiles and skill states live in it until team workspaces exist. Null only for a
 * user with no workspace (sign-up creates one, so that is a broken account).
 */
export async function personalWorkspaceId({ tx, userId }: ScopeContext): Promise<string | null> {
  const [row] = await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(eq(workspace.userId, userId))
    .orderBy(asc(workspace.id))
    .limit(1);
  return row?.id ?? null;
}
