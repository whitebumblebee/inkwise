/**
 * inkwise/no-hardcoded-style — ui steering: never hard-code a colour, size or font outside
 * the design tokens. Flags, in UI code:
 *  - hex colours and rgb()/hsl()/oklch() in any string or template literal
 *  - Tailwind arbitrary values for colour, size or font (`text-[17px]`, `bg-[#fff]`,
 *    `p-[13px]`, `font-['Inter']`, `shadow-[...]`, `rounded-[...]`)
 *  - inline `style={{ ... }}` with literal values
 * Layout measures that aren't visual tokens (`max-w-[68ch]`, `basis-[560px]` from
 * handoff.md) are allowed via ALLOWED_ARBITRARY.
 */
const COLOUR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/;
const ARBITRARY = /(?:^|[\s:"'`])(?:-?[a-z]+(?:-[a-z]+)*)-\[([^\]]+)\]/g;
const ALLOWED_ARBITRARY = [/^\d+ch$/, /^\d+(?:\.\d+)?%$/, /^\d+(?:dvh|vh|vw|dvw)$/];
const ALLOWED_PREFIXES = ["max-w", "min-w", "w", "basis", "grid-cols", "min-h", "max-h", "h"];

function check(context, node, text) {
  if (COLOUR.test(text)) {
    context.report({ node, messageId: "colour" });
    return;
  }
  for (const m of text.matchAll(ARBITRARY)) {
    const whole = m[0].trim().replace(/^["'`:]/, "");
    const prefix = whole.slice(0, whole.indexOf("-["));
    const value = m[1];
    const layout = ALLOWED_PREFIXES.includes(prefix.replace(/^-/, "")) &&
      (ALLOWED_ARBITRARY.some((r) => r.test(value)) || /^\d+px$/.test(value) && /^(basis|max-w|min-w)$/.test(prefix));
    if (!layout) context.report({ node, messageId: "arbitrary", data: { cls: whole } });
  }
}

export default {
  meta: {
    type: "problem",
    docs: { description: "Use design tokens; no hard-coded colours, sizes or fonts." },
    messages: {
      colour: "Hard-coded colour. Use a token class (bg-paper, text-ink, text-cat-…) from docs/design/tokens.css.",
      arbitrary: "Arbitrary value '{{cls}}' bypasses the tokens. Use a token class, or a layout measure cited from handoff.md.",
      style: "Inline style with a literal value. Use token classes, or var(--token) for values that must be dynamic.",
    },
    schema: [],
  },
  create(context) {
    return {
      Literal(node) {
        if (typeof node.value === "string") check(context, node, node.value);
      },
      TemplateElement(node) {
        check(context, node, node.value.raw);
      },
      JSXAttribute(node) {
        if (node.name.name !== "style" || node.value?.type !== "JSXExpressionContainer") return;
        const expr = node.value.expression;
        if (expr.type !== "ObjectExpression") return;
        for (const prop of expr.properties) {
          if (prop.type !== "Property") continue;
          const v = prop.value;
          const literal = v.type === "Literal" && v.value !== null && !(typeof v.value === "string" && v.value.startsWith("var(--"));
          if (literal) context.report({ node: prop, messageId: "style" });
        }
      },
    };
  },
};
