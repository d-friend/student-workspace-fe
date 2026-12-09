import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { getReviewCount } from "@/shared/api/api";
import { useReviewCounts } from "@/features/review/hooks/useReviewCounts";

vi.mock("@/shared/api/api", () => ({ getReviewCount: vi.fn() }));
beforeEach(() => vi.mocked(getReviewCount).mockReset());

test("counts by project, recounts on a new refresh value, and does nothing while disabled", async () => {
  vi.mocked(getReviewCount).mockResolvedValueOnce([{ project_id: "a", due: 3, exam_tomorrow: false }, { project_id: "b", due: 1, exam_tomorrow: false }]).mockResolvedValueOnce([{ project_id: "a", due: 2, exam_tomorrow: false }]);
  const { result, rerender } = renderHook(({ on, key }) => useReviewCounts(on, key), { initialProps: { on: false, key: "1" } });
  expect(getReviewCount).not.toHaveBeenCalled();
  rerender({ on: true, key: "1" });
  await waitFor(() => expect(result.current).toEqual({ a: 3, b: 1 }));
  rerender({ on: true, key: "2" });
  await waitFor(() => expect(result.current).toEqual({ a: 2 }));
});

test("a failed recount keeps the last counts", async () => {
  vi.mocked(getReviewCount).mockResolvedValueOnce([{ project_id: "a", due: 3, exam_tomorrow: false }]).mockRejectedValueOnce(new Error("offline"));
  const { result, rerender } = renderHook(({ key }) => useReviewCounts(true, key), { initialProps: { key: "1" } });
  await waitFor(() => expect(result.current).toEqual({ a: 3 }));
  rerender({ key: "2" });
  await waitFor(() => expect(getReviewCount).toHaveBeenCalledTimes(2));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(result.current).toEqual({ a: 3 });
});
