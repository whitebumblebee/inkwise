import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRubric } from "@inkwise/core/rubric";
import { genre } from "./writing.ts";

// packages/core can't import @inkwise/db, so the DB side of Requirement 10.1 lives here:
// every value of the Postgres `genre` enum has a pack in rubric/genres.
describe("genre packs and the genre enum (Requirement 10.1)", () => {
  it("has a rubric pack for every value of the genre enum, and no others", () => {
    const rubric = loadRubric(resolve(import.meta.dirname, "../../../../rubric"));
    expect([...rubric.genres.keys()].sort()).toEqual([...genre.enumValues].sort());
  });
});
