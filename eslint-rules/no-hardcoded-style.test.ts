import { RuleTester } from "eslint";
import { describe, it } from "vitest";
import rule from "./no-hardcoded-style.js";

RuleTester.describe = describe;
RuleTester.it = it;
const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2024, sourceType: "module", parserOptions: { ecmaFeatures: { jsx: true } } },
});

tester.run("no-hardcoded-style", rule, {
  valid: [
    { code: `<p className="bg-paper text-ink font-display text-title p-4 rounded-card shadow-card" />` },
    { code: `<p className="max-w-[68ch] basis-[560px] min-h-[100dvh]" />` },
    { code: `<p style={{ color: "var(--ink-accent)" }} />` },
    { code: `<p style={{ width: pct }} />` },
    { code: `const id = "#main";` },
  ],
  invalid: [
    { code: `<p className="text-[#B8322A]" />`, errors: [{ messageId: "colour" }] },
    { code: `<p className="text-[17px]" />`, errors: [{ messageId: "arbitrary" }] },
    { code: `<p className="p-[13px] bg-paper" />`, errors: [{ messageId: "arbitrary" }] },
    { code: "<p className={`rounded-[7px] ${x}`} />", errors: [{ messageId: "arbitrary" }] },
    { code: `<p className="font-['Inter']" />`, errors: [{ messageId: "arbitrary" }] },
    { code: `const c = "rgb(0, 0, 0)";`, errors: [{ messageId: "colour" }] },
    { code: `const c = "#fff";`, errors: [{ messageId: "colour" }] },
    { code: `<p style={{ fontSize: 17 }} />`, errors: [{ messageId: "style" }] },
    { code: `<p style={{ color: "red" }} />`, errors: [{ messageId: "style" }] },
  ],
});
