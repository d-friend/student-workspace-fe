import { Fragment, type ReactNode } from "react";
import styles from "./md.module.css";
import { TeX } from "./TeX";

// Order matters: $$ before $, ** before *.
const INLINE = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|\*\*(.+?)\*\*|\*([^*\n]+?)\*/g;

// Math only: for text that may hold a typed `*`, where bold and italic would misfire.
const MATH = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;

// LaTeX an exam reader leaves outside math. `\\` counts only before a space or the end, so "\\n" in a code lesson stays.
const TEXT_TEX = /(\\\\(?!\S)|\\q?quad(?![a-zA-Z])|\\(?:fe)?male(?![a-zA-Z]))/;
const SIGNS: Record<string, string> = { "\\quad": "\u2003", "\\qquad": "\u2003\u2003", "\\male": "♂", "\\female": "♀" };

function plain(s: string, out: ReactNode[]) {
  s.split(TEXT_TEX).forEach((part, i) => {
    if (i % 2) out.push(part === "\\\\" ? <br key={out.length} /> : SIGNS[part]);
    else if (part) out.push(part);
  });
}

function inline(s: string, re = INLINE): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of s.matchAll(re)) {
    if (m.index > last) plain(s.slice(last, m.index), out);
    const k = out.length;
    if (m[1] !== undefined) out.push(<TeX key={k} tex={m[1]} display />);
    else if (m[2] !== undefined) out.push(<TeX key={k} tex={m[2]} display={false} />);
    else if (m[3] !== undefined) out.push(<strong key={k}>{inline(m[3])}</strong>);
    else out.push(<em key={k}>{m[4]}</em>);
    last = m.index + m[0].length;
  }
  if (last < s.length) plain(s.slice(last), out);
  return out;
}

// Inline subset only (math, bold, italic), no block wrapper: safe inside headings and figcaptions.
export function MdInline({ text }: { text: string }): ReactNode {
  return inline(text);
}

export function MathInline({ text }: { text: string }): ReactNode {
  return inline(text, MATH);
}

const UL = /^- /;
const OL = /^\d+\. /;
const ROW = /^\s*\|/;
const DELIMITER = /^\s*\|(\s*:?-+:?\s*\|)+\s*$/;
const ROW_END = /\\\\\s*$/;

// A pipe splits cells unless it is escaped or inside math; `\|` is then a plain pipe (the GFM rule).
function cellsOf(line: string): string[] {
  const cells = [""];
  for (const [token] of line.trim().matchAll(/\$\$[\s\S]*?\$\$|\$[^$]*\$|\\[\\|$]|[\s\S]/g)) {
    if (token === "|") cells.push("");
    else cells[cells.length - 1] += token;
  }
  if (ROW.test(line) && !cells[0]) cells.shift();
  if (cells.length && !cells[cells.length - 1]) cells.pop();
  return cells.map((c) => c.replaceAll("\\|", "|").trim());
}

// Exams read before 2026-12-09 may hold several rows on one line, glued with `\\`. The cell after it was written `& x`
// in LaTeX: an empty first cell.
function rowsOf(line: string): string[][] {
  const cells = cellsOf(line);
  const rows: string[][] = [[]];
  cells.forEach((cell, i) => {
    rows[rows.length - 1].push(cell.replace(ROW_END, "").trim());
    if (ROW_END.test(cell) && i < cells.length - 1) rows.push([""]);
  });
  return rows;
}

function block(lines: string[], key: number): ReactNode {
  const at = lines.findIndex((l, i) => i > 0 && DELIMITER.test(l) && ROW.test(lines[i - 1]));
  if (at > 0) {
    let end = at + 1;
    while (end < lines.length && (ROW.test(lines[end]) || ROW_END.test(lines[end - 1]))) end++;
    return (
      <Fragment key={key}>
        {at > 1 && block(lines.slice(0, at - 1), 0)}
        <div key={1} className={styles.table}>
          <table>
            <thead>
              <tr>
                {cellsOf(lines[at - 1]).map((c, j) => (
                  <th key={j}>
                    <div>{inline(c)}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {lines.slice(at + 1, end).flatMap(rowsOf).map((row, j) => (
                <tr key={j}>
                  {row.map((c, k) => (
                    <td key={k}>
                      <div>{inline(c)}</div>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {end < lines.length && block(lines.slice(end), 2)}
      </Fragment>
    );
  }
  if (lines.every((l) => UL.test(l)) || lines.every((l) => OL.test(l))) {
    const Tag = UL.test(lines[0]) ? "ul" : "ol";
    const strip = Tag === "ul" ? UL : OL;
    return (
      <Tag key={key}>
        {lines.map((l, j) => (
          <li key={j}>{inline(l.replace(strip, ""))}</li>
        ))}
      </Tag>
    );
  }
  return (
    <p key={key}>
      {lines.map((l, j) => (
        // A fragment per line: inline() keys restart at 0 on every line, so they would clash across lines.
        <Fragment key={j}>
          {j > 0 && <br />}
          {/* The line already breaks: a closing `\\` would break it twice. */}
          {inline(l.replace(ROW_END, ""))}
        </Fragment>
      ))}
    </p>
  );
}

// shortcut: one list level, and a table needs its outer pipes; upgrade if docs need more.
export function Md({ text }: { text: string }): ReactNode {
  return text
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((b, i) => block(b.split("\n"), i));
}
