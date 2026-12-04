import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ExamPage from "@/app/exams/[id]/page";
import * as api from "@/lib/api";
import { copy } from "@/lib/copy";

const params = vi.hoisted(() => ({ id: "" }));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useParams: () => params, useRouter: () => ({ push }) }));
vi.mock("@/lib/api", async (original) => ({
  ...await original<typeof import("@/lib/api")>(),
  createGuest: vi.fn(), getMe: vi.fn(), getExam: vi.fn(), startExam: vi.fn(), submitExam: vi.fn(),
  disputeExamItem: vi.fn(), retryExam: vi.fn(), createExam: vi.fn(),
}));

HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };

const NOW = new Date("2026-12-05T10:00:00Z").getTime();
const exam = (over: Partial<api.Exam> = {}): api.Exam => ({
  id: params.id, title: "Bài tập cuối chương 2", status: "ready", has_doc_key: false, started_at: null, time_limit_s: null,
  key_progress: { settled: 1, total: 2 }, submitted: false, grading: false, can_retry: false, dropped: 0, pages: null,
  items: [
    { position: 1, label: "Câu 1", kind: "choice", figure: null, question: { md: "Chọn đáp án.", options: ["bốn", "năm"] } },
    { position: 2, label: "Câu 2", kind: "short", figure: null, question: { md: "Làm tròn." } },
  ], ...over,
});
const graded = (over: Partial<api.Exam> = {}) => exam({
  submitted: true, correct: 0, total: 1, disputed: [], answers: { "1": 1, "2": "4" },
  results: { "1": { verdict: "wrong", parts: null }, "2": { verdict: "ungraded", parts: null } }, ...over,
});
const serve = (...exams: api.Exam[]) => {
  const get = vi.mocked(api.getExam);
  exams.forEach((value) => get.mockResolvedValueOnce({ exam: value, skewMs: 0 }));
  get.mockResolvedValue({ exam: exams.at(-1)!, skewMs: 0 });
};

let nextId = 0;
beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  params.id = `exam-${++nextId}`;
  vi.mocked(api.createGuest).mockResolvedValue({ guestId: "g", created: false });
  vi.mocked(api.getMe).mockResolvedValue({ signed_in: false, profile_needed: false });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const clockAt = () => { vi.useFakeTimers(); vi.setSystemTime(NOW); };
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const running = (leftMs: number) => exam({ started_at: new Date(NOW - (600_000 - leftMs)).toISOString(), time_limit_s: 600 });

test("setup is timed by default; the stepper and chips set what Start sends", async () => {
  serve(exam(), running(600_000));
  render(<ExamPage />);
  await screen.findByRole("heading", { name: "Bài tập cuối chương 2" });
  expect(screen.getByText(copy.examAiNote)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: copy.examMore }));
  expect(screen.getByRole("status", { name: copy.examTimed }).textContent).toBe(copy.examMinutes(20));
  fireEvent.click(screen.getByRole("button", { name: "45" }));
  fireEvent.click(screen.getByRole("button", { name: copy.examStart }));
  await waitFor(() => expect(api.startExam).toHaveBeenCalledWith(params.id, 2700));
});

test("untimed sends null", async () => {
  serve(exam());
  render(<ExamPage />);
  fireEvent.click(await screen.findByRole("radio", { name: copy.examUntimed }));
  fireEvent.click(screen.getByRole("button", { name: copy.examStart }));
  await waitFor(() => expect(api.startExam).toHaveBeenCalledWith(params.id, null));
});

test("the timer warns once at 5:00, submits at 0 and says so", async () => {
  clockAt();
  serve(running(301_000), graded());
  vi.mocked(api.submitExam).mockResolvedValue(undefined);
  render(<ExamPage />);
  await tick(0);
  expect(screen.getByRole("timer").textContent).toBe("5:01");
  expect(screen.queryByText(copy.examFiveLeft)).toBeNull();
  await tick(1000);
  expect(screen.getByText(copy.examFiveLeft).getAttribute("aria-live")).toBe("polite");
  fireEvent.click(screen.getByRole("button", { name: /bốn/ }));
  await tick(300_000);
  await tick(0);
  expect(api.submitExam).toHaveBeenCalledWith(params.id, { "1": 0, "2": "unknown" });
  expect(screen.getByText(copy.examTimeUpSent)).toBeTruthy();
});

test("a failed auto-submit keeps the answers and retries", async () => {
  clockAt();
  serve(running(1000), graded());
  vi.mocked(api.submitExam).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  render(<ExamPage />);
  await tick(0);
  await tick(1000);
  await tick(0);
  expect(screen.getByText(copy.examTimeUpFailed)).toBeTruthy();
  await tick(3000);
  expect(api.submitExam).toHaveBeenCalledTimes(2);
  expect(screen.getByText(copy.examTimeUpSent)).toBeTruthy();
});

test("past the grace window with nothing stored, it stops retrying and says so", async () => {
  clockAt();
  serve(running(-120_000));
  vi.mocked(api.submitExam).mockRejectedValue(new api.ApiError(409, "time_up", "late"));
  render(<ExamPage />);
  await tick(0);
  await tick(0);
  expect(screen.getAllByText(copy.examTooLate)).toBeTruthy();
  await tick(10_000);
  expect(api.submitExam).toHaveBeenCalledTimes(1);
});

test("the grading wait polls every 2 s until the result is there", async () => {
  clockAt();
  serve(exam({ submitted: true, grading: true }), graded());
  render(<ExamPage />);
  await tick(0);
  expect(screen.getByText(copy.examGrading(1, 2))).toBeTruthy();
  await tick(2000);
  expect(screen.getAllByText(copy.sheetScore(0, 1))[0]).toBeTruthy();
  expect(screen.getByText(copy.examUngraded(1))).toBeTruthy();
});

test("a wrong mark can be disputed; the score is read again", async () => {
  serve(graded(), graded({ total: 0, disputed: [1], results: { "1": { verdict: "ungraded", parts: null }, "2": { verdict: "ungraded", parts: null } } }));
  render(<ExamPage />);
  fireEvent.click(await screen.findByRole("button", { name: copy.examDisputeOpen("Câu 1", copy.sheetMarkWrong) }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: copy.examDispute }));
  await screen.findAllByText(copy.sheetScore(0, 0));
  expect(api.disputeExamItem).toHaveBeenCalledWith(params.id, 1);
  expect(screen.getByText(copy.examUngradedMixed(2))).toBeTruthy();
  expect(screen.getByRole("button", { name: copy.sheetReview(2) })).toBeTruthy();
});

test("a failed read offers retry only when the text is stored", async () => {
  serve(exam({ status: "failed", can_retry: true }));
  render(<ExamPage />);
  expect(await screen.findByText(copy.examReadFailed)).toBeTruthy();
  vi.mocked(api.retryExam).mockRejectedValue(new api.ApiError(409, "upload_again", "gone"));
  fireEvent.click(screen.getByRole("button", { name: copy.sheetRetry }));
  expect(await screen.findByText(copy.examReadFailedGone)).toBeTruthy();
  expect(screen.queryByRole("button", { name: copy.sheetRetry })).toBeNull();
  expect(screen.getByRole("button", { name: copy.examChooseAgain })).toBeTruthy();
});

test("a question not marked as a whole still shows what was entered", async () => {
  serve(graded({
    items: [{ position: 1, label: "Bài 1", kind: "essay", figure: null, question: { md: "Cho.", parts: [{ label: "a", prompt: "Tính.", self_report: false }] } }],
    answers: { "1": ["4"] }, results: { "1": { verdict: "ungraded", parts: null } },
  }));
  render(<ExamPage />);
  expect(await screen.findByText(copy.sheetYouWrote("4"))).toBeTruthy();
});
