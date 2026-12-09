import katex from "katex";
import styles from "./TeX.module.css";

// KaTeX wraps inline math only after a relation or an operator, so a set of numbers runs off a phone screen. Let it
// break after a top-level ";" too. Inside braces a break does nothing, and \text{} would reject the command.
function wrappable(tex: string): string {
  let depth = 0;
  return tex.replace(/\\.|[{};]/g, (token) => {
    if (token === "{") depth++;
    if (token === "}") depth--;
    return token === ";" && depth === 0 ? ";\\allowbreak " : token;
  });
}

// Named TeX, not Math: a component called Math would shadow the global.
export function TeX({ tex, display }: { tex: string; display: boolean }) {
  const html = katex.renderToString(display ? tex : wrappable(tex), {
    displayMode: display,
    throwOnError: false,
    // Lessons include Vietnamese labels; allow Unicode beyond strict LaTeX fonts.
    strict: false,
    trust: false,
    output: "htmlAndMathml",
    // Not in KaTeX, common in biology papers. A new object each call: KaTeX writes \gdef into it.
    macros: { "\\male": "\\text{♂}", "\\female": "\\text{♀}" },
  });
  // The only dangerouslySetInnerHTML in the codebase: KaTeX output, trust: false.
  const inner = <span dangerouslySetInnerHTML={{ __html: html }} />;
  return display ? <span className={styles.scroll}>{inner}</span> : inner;
}
