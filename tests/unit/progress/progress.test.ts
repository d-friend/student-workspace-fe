import { afterEach, expect, test, vi } from "vitest";
import type { ProgressItem } from "@/shared/api/api";
import { setLocale } from "@/shared/copy/copy";
import { progressCards, progressDateLabel, stoppedAt } from "@/features/progress/lib/progress";

const item = (extra: Partial<ProgressItem> = {}): ProgressItem => ({
  workspace_id: "w", session_id: "s", phase: "solve", title: "Bài toán", created_at: "2026-11-14T05:00:00Z", tabs: 2,
  roadmap: "motion_current", stages: [0, 1, 2],
  steps: { entries: [{ item: 0, state: "ok", tries: 1, hint: 0 }], done: false, free: false },
  quizzes: null, next: null, ...extra,
});
afterEach(() => { setLocale("vi"); vi.useRealTimers(); });

test("only accepted solve/practice cards survive, in API order", () => {
  const solve = item();
  const practice = item({ workspace_id: "practice", phase: "practice" });
  const items = [item({ phase: "learn" }), solve, item({ steps: null }),
    item({ steps: { entries: [{ state: "review" }], done: false, free: false } }),
    item({ steps: { entries: [], done: false, free: false } }), practice];
  expect(progressCards(items)).toEqual([solve, practice]);
  expect(items).toHaveLength(6);
  expect(progressCards([])).toEqual([]);
});

test("stoppedAt uses the first todo stage, including a partially accepted stage", () => {
  setLocale("vi");
  expect(stoppedAt(item())).toBe("Lập vận tốc");
  expect(stoppedAt(item({ stages: [0, 0, 1] }))).toBe("Chọn ẩn");
  setLocale("en");
  expect(stoppedAt(item())).toBe("Express speeds");
});

test("a self solve names the stopped stage only once reached", () => {
  setLocale("vi");
  expect(stoppedAt(item({ reached: 0 }))).toBe("bước 2"); // item 1 is still asking for its plan
  expect(stoppedAt(item({ reached: 1 }))).toBe("Lập vận tốc");
  expect(stoppedAt(item({ stages: [0, 0, 1], reached: 0 }))).toBe("Chọn ẩn"); // a stage already started stays named
  expect(stoppedAt(item({ reached: null }))).toBe("Lập vận tốc"); // guided
  setLocale("en");
  expect(stoppedAt(item({ reached: 0 }))).toBe("step 2");
});

test("stoppedAt has no stage for free work, missing/unknown roadmaps or completed rows", () => {
  expect(stoppedAt(item({ roadmap: null }))).toBeNull();
  expect(stoppedAt(item({ roadmap: "unrecognised" }))).toBeNull();
  expect(stoppedAt(item({ stages: null }))).toBeNull();
  expect(stoppedAt(item({ steps: null }))).toBeNull();
  expect(stoppedAt(item({ phase: "learn" }))).toBeNull();
  expect(stoppedAt(item({ steps: { entries: [], done: false, free: true } }))).toBeNull();
  expect(stoppedAt(item({ stages: [0] }))).toBeNull();
});

test.each(["vi", "en"] as const)("dates cannot be mistaken for scores in %s", locale => {
  setLocale(locale);
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 15, 0, 5));
  expect(progressDateLabel(new Date(2026, 10, 15, 0, 1).toISOString())).toBe(locale === "vi" ? "Hôm nay" : "Today");
  expect(progressDateLabel(new Date(2026, 10, 14, 23, 59).toISOString())).toBe(locale === "vi" ? "Hôm qua" : "Yesterday");
  expect(progressDateLabel(new Date(2026, 9, 30).toISOString())).toBe(locale === "vi" ? "30 thg 10" : "Oct 30");
  expect(progressDateLabel("invalid")).toBe("");
});
