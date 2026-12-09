import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TeX } from "@/shared/ui/TeX";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test.each([false, true])("Vietnamese math labels render without compatibility warnings (display=%s)", (display) => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const tex = String.raw`x_{\text{chỉ số}} = 2 \quad \text{độ dài đường thẳng}`;
  const { container } = render(<TeX tex={tex} display={display} />);
  expect(container.querySelector(".katex")).not.toBeNull();
  expect(container.querySelector(".katex-error")).toBeNull();
  expect(container.querySelector(".katex-html")?.textContent).toContain("ỉ");
  expect(container.querySelector("annotation")?.textContent).toBe(tex);
  expect(warn).not.toHaveBeenCalled();
});

test("invalid math remains an error and unsafe commands cannot create links", () => {
  const { container } = render(<>
    <TeX tex={String.raw`\frac{`} display={false} />
    <TeX tex={String.raw`\href{javascript:alert(1)}{x}`} display={false} />
  </>);
  expect(container.querySelector(".katex-error")).not.toBeNull();
  expect(container.querySelector("a, [href], [onclick]")).toBeNull();
});

// A set is one unbreakable run to KaTeX, so on a phone its end was cut off ("−√25}" read as "−√2").
test("a long inline set can wrap after its semicolons", () => {
  const { container } = render(<TeX tex={String.raw`A=\{3,4;\ 1,(231);\ -\sqrt{25}\}`} display={false} />);
  expect(container.querySelectorAll(".katex-base")).toHaveLength(4);
});

test("semicolons inside a group or after a backslash are left alone", () => {
  const tex = String.raw`\text{a; b}\;x`;
  const { container } = render(<TeX tex={tex} display={false} />);
  expect(container.querySelector(".katex-error")).toBeNull();
  expect(container.querySelector("annotation")?.textContent).toBe(tex);
});
