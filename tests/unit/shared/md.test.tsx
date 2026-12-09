// CSS-module class names are hashed under vitest, so match the `scroll` class by substring.
import { cleanup, render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { Md } from "@/shared/ui/md";

afterEach(cleanup);

const r = (text: string) => render(<Md text={text} />).container;

test("paragraphs and line breaks", () => {
  const c = r("one\ntwo\n\nthree");
  const ps = c.querySelectorAll("p");
  expect(ps).toHaveLength(2);
  expect(ps[0].querySelectorAll("br")).toHaveLength(1);
  expect(ps[0].textContent).toBe("onetwo");
});

test("inline spans on several lines of one paragraph do not share React keys", () => {
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  const c = r("$1$ và **a**\n$2$ và **b**");
  expect(c.querySelectorAll("strong")).toHaveLength(2);
  expect(err).not.toHaveBeenCalled();
  err.mockRestore();
});

test("bold and italic", () => {
  const c = r("a **b** and *c*");
  expect(c.querySelector("strong")?.textContent).toBe("b");
  expect(c.querySelector("em")?.textContent).toBe("c");
});

test("lists one level", () => {
  const u = r("- a\n- b");
  expect(u.querySelectorAll("ul > li")).toHaveLength(2);
  cleanup();
  const o = r("1. a\n2. b\n3. c");
  expect(o.querySelectorAll("ol > li")).toHaveLength(3);
});

test("inline and display math render katex", () => {
  const c = r("x $a^2$ y\n\n$$\\frac{1}{2}$$");
  expect(c.querySelectorAll(".katex").length).toBeGreaterThanOrEqual(2);
  expect(c.querySelector('[class*="scroll"] .katex-display')).not.toBeNull();
});

test("html is literal", () => {
  const c = r("<b>x</b><script>");
  expect(c.textContent).toBe("<b>x</b><script>");
  expect(c.querySelector("b, script")).toBeNull();
});

test("links, headings, tables are literal", () => {
  const src = "# H\n\n[a](http://x.y) ![i](u)\n\n| a | b |";
  const c = r(src);
  expect(c.querySelector("a, img, h1, table")).toBeNull();
  expect(c.textContent).toContain("# H");
  expect(c.textContent).toContain("[a](http://x.y)");
  expect(c.textContent).toContain("| a | b |");
});

test("bad tex does not throw", () => {
  expect(() => r("$\\notacommand{$ and $$\\frac{$$")).not.toThrow();
});

test("test_wide_math_scrolls_in_box", () => {
  const c = r("$$a+b+c+d+e+f+g+h+i+j+k+l+m+n+o+p$$");
  expect(c.querySelector('[class*="scroll"] .katex-display')).not.toBeNull();
});

test("display math inside text and lists has no div inside p or li", () => {
  const spy = vi.spyOn(console, "error");
  const c = r("Ta có $$x^2$$ suy ra y\n\n- a $$z$$ b");
  expect(c.querySelector("p div, li div")).toBeNull();
  expect(c.querySelector('p [class*="scroll"] .katex-display')).not.toBeNull();
  expect(spy).not.toHaveBeenCalled();
  spy.mockRestore();
});

test("display math is left-aligned in the CSS module", () => {
  const css = readFileSync("src/shared/ui/TeX.module.css", "utf8");
  expect(css).toMatch(/\.katex-display\)\s*\{[^}]*text-align:\s*left/);
});

test("hostile tex produces no links or javascript:", () => {
  const c = r("$\\href{javascript:alert(1)}{x}$ and $\\htmlClass{x}{y}$");
  expect(c.querySelector("a[href]")).toBeNull();
  // The source survives only as inert annotation text, never as an attribute.
  expect(c.querySelector('[href], [src], [onclick]')).toBeNull();
  expect(c.innerHTML).not.toMatch(/(href|src)=/);
});

const cells = (c: HTMLElement) => [...c.querySelectorAll("tr")].map((row) => [...row.children].map((cell) => cell.textContent));

test("pipe table with a header, a separator and body rows, text around it", () => {
  const c = r("Cho bảng:\n| a | $x^2$ |\n|:--|--:|\n| 1 | **b** |\nTính.");
  expect(c.querySelectorAll("th")).toHaveLength(2);
  expect(c.querySelectorAll("td")).toHaveLength(2);
  expect(c.querySelector("th .katex")).not.toBeNull();
  expect(c.querySelector("td strong")?.textContent).toBe("b");
  expect([...c.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["Cho bảng:", "Tính."]);
});

test("a pipe inside math or escaped does not split a cell", () => {
  const c = r("| $|x|$ | a\\|b |\n|---|---|\n| $\\|y\\|$ | 2 |");
  expect(c.querySelectorAll("th")).toHaveLength(2);
  expect(c.querySelectorAll("th")[1].textContent).toBe("a|b");
  expect(c.querySelector("td annotation")?.textContent).toBe("|y|");
  cleanup();
  expect(r("| 5\\$ | 6\\$ |\n|---|---|").querySelectorAll("th")).toHaveLength(2);
});

// The two shapes already stored for a table whose rows had no \hline between them.
test("stored rows glued with \\\\ are shown as rows", () => {
  const c = r("| Loài | 1 | 2 |\n|---|---|---|\n| Cơ chế | XY | XO \\\\ | G: X, Y \\quad X | G: X, O \\\\ | F | 1 |");
  expect(cells(c)).toEqual([["Loài", "1", "2"], ["Cơ chế", "XY", "XO"], ["", "G: X, Y \u2003 X", "G: X, O"], ["", "F", "1"]]);
  cleanup();
  expect(cells(r("| a | b |\n|---|---|\n| 1 | 2 \\\\\n3 | 4 |"))).toEqual([["a", "b"], ["1", "2"], ["3", "4"]]);
});

test("text-mode \\\\, \\quad and the sex signs, outside math only", () => {
  const c = r("a \\\\ b \\qquad c \\male \\female\nd \\\\\ne $\\begin{matrix}1 \\\\ 2\\end{matrix}$");
  expect(c.querySelectorAll("p > br")).toHaveLength(3);
  expect(c.querySelector("p")?.textContent).toContain("b \u2003\u2003 c ♂ ♀d");
  expect(c.querySelector("annotation")?.textContent).toContain("\\\\");
  cleanup();
  expect(r("print(\"\\\\n\") \\quadratic").textContent).toBe("print(\"\\\\n\") \\quadratic");
});

test("\\male and \\female render in math", () => {
  const c = r("$\\male XY \\times \\female XX$");
  expect(c.querySelector(".katex-error")).toBeNull();
  expect(c.querySelector(".katex-html")?.textContent).toContain("♂");
  expect(c.querySelector(".katex-html")?.textContent).toContain("♀");
});
