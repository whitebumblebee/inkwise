import { expect, test } from "@playwright/test";

test("home page renders with the design tokens and no sideways scroll", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Own your ink. Skip the slop." })).toBeVisible();

  // No sideways scroll at this width (tech.md: works at 375 px and 1440 px).
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(innerWidth);

  // The tokens reach the page: paper background, Fraunces headline, red-pen overline.
  const styles = await page.evaluate(() => {
    const h1 = getComputedStyle(document.querySelector("h1")!);
    const overline = getComputedStyle(document.querySelector("p")!);
    return { bg: getComputedStyle(document.body).backgroundColor, h1Font: h1.fontFamily, overline: overline.color };
  });
  expect(styles.bg).toBe("rgb(251, 246, 236)"); // --ink-paper #FBF6EC
  expect(styles.h1Font.toLowerCase()).toContain("fraunces");
  expect(styles.overline).toBe("rgb(184, 50, 42)"); // --ink-accent #B8322A

  expect(errors).toEqual([]);
  await page.screenshot({ path: `e2e/.results/home-${info.project.name}.png`, fullPage: true });
});

test("health check answers for Cloud Run", async ({ request }) => {
  const r = await request.get("/api/healthz");
  expect(r.ok()).toBe(true);
  expect(await r.json()).toMatchObject({ ok: true, service: "web" });
});
