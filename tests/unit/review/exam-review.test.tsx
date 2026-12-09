import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";
import { ReviewBody } from "@/features/review/components/ReviewBody";
import type { BlockCtx } from "@/features/tutor/workspace/types";
import type { Workspace } from "@/shared/api/types";

vi.mock("@/shared/lib/track", () => ({ track: vi.fn() }));
vi.mock("@/shared/api/api", async (original) => ({
  ...await original<typeof import("@/shared/api/api")>(),
  listSessions: vi.fn(), listProjects: vi.fn(), getExam: vi.fn(), getExamSolution: vi.fn(), disputeExamItem: vi.fn(),
}));
window.matchMedia ??= (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;

const card = (position: number) => ({ type: "practice" as const, id: `p${position}`, title: `Câu ${position}`, md: "Làm tròn.", exam: { id: "e1", position } });
const w: Workspace = { id: "w1", doc: { version: 1, phase: "review", title: "Ôn tập", sources: [], blocks: [{ type: "heading", id: "h1", text: "Những câu cần xem lại", level: 2 }, card(1), card(2)] } };
const exam = (disputed: number[] = []): api.Exam => ({
  id: "e1", title: "Đề", status: "ready", has_doc_key: false, started_at: null, time_limit_s: null, key_progress: { settled: 2, total: 2 },
  submitted: true, grading: false, can_retry: false, dropped: 0, pages: null, correct: 0, total: 1, disputed,
  items: [1, 2].map((position) => ({ position, label: `Câu ${position}`, kind: "choice" as const, figure: null, question: { md: "x", options: ["a", "b"] } })),
  answers: { "1": 1, "2": "unknown" },
  results: { "1": { verdict: disputed.includes(1) ? "ungraded" : "wrong", parts: null }, "2": { verdict: "ungraded", parts: null } },
});

function show(report = vi.fn()) {
  const ctx: BlockCtx = { workspaceId: "w1", sessionId: "s1", phase: "review", report, check: vi.fn(), overrides: {}, hintCount: 0, onSolved: () => {}, help: null };
  render(<ReviewBody w={w} ctx={ctx} tabs={[w]} taskDone={{}} hidden={false} busy={false} onActive={() => {}} />);
  return report;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.listSessions).mockResolvedValue({ sessions: [], next_before: null });
  vi.mocked(api.getExam).mockResolvedValue({ exam: exam(), skewMs: 0 });
  vi.mocked(api.getExamSolution).mockResolvedValue({ solution: "Vì $a$ đúng.", answer_text: "A" });
});
afterEach(cleanup);

const cards = () => screen.getAllByRole("article");

test("each card says what the student did, and an unmarked one says why", async () => {
  show();
  await within(cards()[0]).findByText("bạn chọn B");
  expect(within(cards()[0]).getByText("Câu 1 · Trắc nghiệm")).toBeTruthy();
  expect(within(cards()[0]).getByRole("img", { name: copy.sheetMarkWrong })).toBeTruthy();
  expect(within(cards()[1]).getByText(copy.examUnsure)).toBeTruthy();
  expect(within(cards()[1]).getByText(copy.examMarkUngraded)).toBeTruthy();
  expect(screen.queryByRole("button", { name: copy.reviewLater })).toBeNull();
});

test("Làm lại asks for the practice tab", async () => {
  const report = show();
  fireEvent.click(within(cards()[0]).getByRole("button", { name: copy.examRedo }));
  expect(report).toHaveBeenCalledWith("practice_requested", { block_id: "p1" });
});

test("the solution is fetched on the first tap only, then collapses and reopens", async () => {
  show();
  const first = cards()[0];
  const button = await within(first).findByRole("button", { name: copy.examShowSolution });
  expect(api.getExamSolution).not.toHaveBeenCalled();
  fireEvent.click(button);
  await within(first).findByText(copy.examSolutionNote);
  expect(first.textContent).toContain(`${copy.examAnswerLabel}: A`);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(within(first).getByRole("button", { name: copy.examHideSolution }));
  expect(within(first).queryByText(copy.examSolutionNote)).toBeNull();
  fireEvent.click(within(first).getByRole("button", { name: copy.examShowSolution }));
  expect(api.getExamSolution).toHaveBeenCalledTimes(1);
});

test("disputing a solution ungrades the question", async () => {
  vi.mocked(api.getExam).mockResolvedValueOnce({ exam: exam(), skewMs: 0 }).mockResolvedValue({ exam: exam([1]), skewMs: 0 });
  show();
  const first = cards()[0];
  fireEvent.click(await within(first).findByRole("button", { name: copy.examShowSolution }));
  fireEvent.click(await within(first).findByRole("button", { name: copy.examDisputeSolution }));
  await within(first).findByText(copy.examDisputed);
  expect(api.disputeExamItem).toHaveBeenCalledWith("e1", 1);
  await waitFor(() => expect(within(first).getByText(copy.examYouDisputed)).toBeTruthy());
});

test("a failed solution can be asked again", async () => {
  vi.mocked(api.getExamSolution).mockRejectedValueOnce(new Error("offline"));
  show();
  fireEvent.click(await within(cards()[0]).findByRole("button", { name: copy.examShowSolution }));
  fireEvent.click(await within(cards()[0]).findByRole("button", { name: copy.sheetRetry }));
  await within(cards()[0]).findByText(copy.examSolutionNote);
});

test("someone else's copy shows the cards without marks or solutions", async () => {
  vi.mocked(api.getExam).mockRejectedValue(new api.ApiError(404, "not_found", "no"));
  show();
  await waitFor(() => expect(api.getExam).toHaveBeenCalled());
  expect(screen.queryByRole("button", { name: copy.examShowSolution })).toBeNull();
  expect(within(cards()[0]).getByRole("button", { name: copy.examRedo })).toBeTruthy();
});
