import { describe, expect, it } from "vitest";
import {
  MAGIC_LINK_MAX_UNEXPIRED,
  MAGIC_LINK_TTL_SECONDS,
  allowedToSend,
} from "./rate-limit.ts";

const now = new Date("2026-12-01T10:00:00.000Z");
const inMinutes = (m: number) => new Date(now.getTime() + m * 60_000);

describe("allowedToSend", () => {
  it("uses 5 links per 15 minutes", () => {
    expect(MAGIC_LINK_MAX_UNEXPIRED).toBe(5);
    expect(MAGIC_LINK_TTL_SECONDS).toBe(15 * 60);
  });

  it("allows the first link", () => {
    expect(allowedToSend([], now)).toBe(true);
  });

  it("allows up to the fifth link and refuses the sixth", () => {
    const four = [1, 2, 3, 4].map(inMinutes);
    expect(allowedToSend(four, now)).toBe(true);
    expect(allowedToSend([...four, inMinutes(5)], now)).toBe(false);
    expect(allowedToSend([...four, inMinutes(5), inMinutes(6)], now)).toBe(false);
  });

  it("ignores tokens that have already expired", () => {
    const expired = [-1, -2, -3, -4, -5].map(inMinutes);
    expect(allowedToSend(expired, now)).toBe(true);
    expect(allowedToSend([...expired, ...[1, 2, 3, 4].map(inMinutes)], now)).toBe(true);
  });

  it("counts a token expiring exactly now as expired", () => {
    expect(allowedToSend([now, now, now, now, now], now)).toBe(true);
    const almost = new Date(now.getTime() + 1);
    expect(allowedToSend([almost, almost, almost, almost, almost], now)).toBe(false);
  });

  it("allows again once the oldest of five expires", () => {
    const five = [1, 5, 9, 12, 14].map(inMinutes);
    expect(allowedToSend(five, now)).toBe(false);
    expect(allowedToSend(five, inMinutes(1))).toBe(true);
  });
});
