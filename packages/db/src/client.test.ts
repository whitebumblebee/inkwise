import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assertRuntimeRole, createPool, RUNTIME_ROLE_MESSAGE } from "./client.ts";
import { migratedPglite } from "./testing/pglite.ts";

// Requirement 6.3: web, sync and jobs refuse an owner, BYPASSRLS or table-owning role in
// staging and production. Real Postgres (PGlite); SET ROLE changes current_user.
let client: PGlite;

beforeAll(async () => {
  ({ client } = await migratedPglite());
  await client.exec(`
    create role rls_bypasser nologin bypassrls;
    create role table_owner nologin;
    create table public.owned_by_table_owner (id int);
    alter table public.owned_by_table_owner owner to table_owner;
  `);
}, 60_000);

afterAll(async () => {
  await client.close();
});

async function asRole<T>(role: string, fn: () => Promise<T>): Promise<T> {
  await client.exec(`set role ${role}`);
  try {
    return await fn();
  } finally {
    await client.exec("reset role");
  }
}

describe("assertRuntimeRole", () => {
  for (const env of ["staging", "production"]) {
    it(`refuses the owner (superuser) in ${env}`, async () => {
      await expect(assertRuntimeRole(client, { INKWISE_ENV: env })).rejects.toThrow(
        RUNTIME_ROLE_MESSAGE,
      );
    });

    it(`refuses a BYPASSRLS role in ${env}`, async () => {
      await asRole("rls_bypasser", () =>
        expect(assertRuntimeRole(client, { INKWISE_ENV: env })).rejects.toThrow(
          RUNTIME_ROLE_MESSAGE,
        ),
      );
    });

    it(`refuses a role that owns a table in ${env}`, async () => {
      await asRole("table_owner", () =>
        expect(assertRuntimeRole(client, { INKWISE_ENV: env })).rejects.toThrow(
          RUNTIME_ROLE_MESSAGE,
        ),
      );
    });

    it(`accepts inkwise_app in ${env}`, async () => {
      const warn = vi.fn();
      await asRole("inkwise_app", () =>
        expect(assertRuntimeRole(client, { INKWISE_ENV: env }, warn)).resolves.toBeUndefined(),
      );
      expect(warn).not.toHaveBeenCalled();
    });
  }

  it("the message is the one the design names", () => {
    expect(RUNTIME_ROLE_MESSAGE).toBe(
      "DATABASE_URL must use the inkwise_app role (no owner, no BYPASSRLS)",
    );
  });

  it("in local, warns about the owner and continues", async () => {
    const warn = vi.fn();
    await expect(assertRuntimeRole(client, { INKWISE_ENV: "local" }, warn)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain(RUNTIME_ROLE_MESSAGE);
  });
});

describe("createPool", () => {
  it("reads DATABASE_URL only, never DATABASE_URL_MIGRATE", () => {
    expect(() =>
      createPool({ DATABASE_URL_MIGRATE: "postgres://owner@localhost/x" } as never),
    ).toThrow("DATABASE_URL is not set");
  });

  it("builds a pool from DATABASE_URL without connecting", async () => {
    const pool = createPool({ DATABASE_URL: "postgres://inkwise_app@localhost:5432/inkwise" });
    expect(pool.options.connectionString).toBe("postgres://inkwise_app@localhost:5432/inkwise");
    await pool.end();
  });
});
