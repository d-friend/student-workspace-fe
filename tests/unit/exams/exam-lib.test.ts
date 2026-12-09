import { expect, test } from "vitest";
import { clock, MAX_PDF_BYTES, pdfError, saidText, suggestedMinutes } from "@/features/exams/lib/exam";
import { copy } from "@/shared/copy/copy";
import type { ExamItem } from "@/shared/api/api";

const item = (kind: ExamItem["kind"], parts = 0): ExamItem => ({
  position: 1, label: "Câu 1", kind, figure: null,
  question: { md: "x", parts: Array.from({ length: parts }, (_, i) => ({ label: "ab"[i] ?? "c", self_report: false })), options: ["x", "y"] },
});

test("suggested minutes follow the item mix, rounded to the nearest chip", () => {
  expect(suggestedMinutes([item("choice")])).toBe(15);
  expect(suggestedMinutes(Array(28).fill(item("choice")))).toBe(45); // 42
  expect(suggestedMinutes([item("essay", 2), ...Array(16).fill(item("short"))])).toBe(60); // 58
  expect(suggestedMinutes(Array(100).fill(item("short")))).toBe(90);
});

test("the clock counts whole seconds left, never below zero", () => {
  expect(clock(2292_000)).toBe("38:12");
  expect(clock(5_400_000)).toBe("90:00");
  expect(clock(900)).toBe("0:01");
  expect(clock(-4000)).toBe("0:00");
});

test("only a PDF of at most 10 MB is uploaded", () => {
  expect(pdfError(new File(["x"], "a.pdf", { type: "application/pdf" }))).toBeNull();
  expect(pdfError(new File(["x"], "a.PDF", { type: "" }))).toBeNull();
  expect(pdfError(new File(["x"], "a.png", { type: "image/png" }))).toBe(copy.examNotPdf);
  const big = new File(["x"], "b.pdf", { type: "application/pdf" });
  Object.defineProperty(big, "size", { value: MAX_PDF_BYTES + 1 });
  expect(pdfError(big)).toBe(copy.examTooBig);
});

test("what the student entered, in words, for every kind", () => {
  expect(saidText(item("choice"), 1)).toBe("bạn chọn B");
  expect(saidText(item("short"), "4,58")).toBe("bạn ghi 4,58");
  expect(saidText(item("true_false"), [true, null, false])).toBe("bạn chọn a) Đúng, c) Sai");
  expect(saidText(item("match"), [1, 0])).toBe("bạn chọn 1-b, 2-a");
  expect(saidText(item("essay", 2), ["5", "done"])).toBe("bạn ghi a) 5");
  expect(saidText(item("choice"), "unknown")).toBeNull();
  expect(saidText(item("short"), undefined)).toBeNull();
});
