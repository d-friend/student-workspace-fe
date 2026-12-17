import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ExamPage from "@/app/exams/[id]/page";
import * as api from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";

const params = vi.hoisted(() => ({ id: "" }));
const push = vi.hoisted(() => vi.fn());
const track = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/track", () => ({ track }));
vi.mock("next/navigation", () => ({ useParams: () => params, useRouter: () => ({ push }) }));
vi.mock("@/shared/api/api", async (original) => ({
  ...await original<typeof import("@/shared/api/api")>(),
  createGuest: vi.fn(), getMe: vi.fn(), getExam: vi.fn(), startExam: vi.fn(), submitExam: vi.fn(),
  disputeExamItem: vi.fn(), retryExam: vi.fn(), createExam: vi.fn(), setExamSubject: vi.fn(),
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

test("an exam reopened long after its time is submitted once and marked", async () => {
  clockAt();
  serve(running(-3_600_000), graded());
  vi.mocked(api.submitExam).mockResolvedValue(undefined);
  render(<ExamPage />);
  await tick(0);
  await tick(0);
  expect(screen.getByText(copy.examTimeUpSent)).toBeTruthy();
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

test("opening a marked exam reports the result once, also after a dispute reloads it", async () => {
  serve(graded(), graded({ total: 0, disputed: [1], results: { "1": { verdict: "ungraded", parts: null }, "2": { verdict: "ungraded", parts: null } } }));
  render(<ExamPage />);
  fireEvent.click(await screen.findByRole("button", { name: copy.examDisputeOpen("Câu 1", copy.sheetMarkWrong) }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: copy.examDispute }));
  await screen.findAllByText(copy.sheetScore(0, 0));
  expect(track.mock.calls.filter(([event]) => event === "exam_result_viewed")).toEqual([["exam_result_viewed", { sheet_id: params.id }]]);
});

test("an exam that is not marked yet reports no result", async () => {
  serve(exam());
  render(<ExamPage />);
  await screen.findByText(copy.examStart);
  expect(track.mock.calls.filter(([event]) => event === "exam_result_viewed")).toEqual([]);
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

test("an unfiled exam asks for its subject with the guesses as chips; the answer is sent and the page reloads", async () => {
  serve(exam({ subject: null, subject_guesses: ["Vật lí", "Toán"] }), exam({ subject: { node_id: "n1", name: "Vật lí" }, subject_guesses: [] }));
  vi.mocked(api.setExamSubject).mockResolvedValue();
  render(<ExamPage />);
  await screen.findByText(copy.examAskSubject);
  expect(screen.getByRole("button", { name: copy.examStart })).toBeTruthy(); // never blocks the exam
  fireEvent.click(screen.getByRole("button", { name: "Vật lí" }));
  await waitFor(() => expect(api.setExamSubject).toHaveBeenCalledWith(params.id, "Vật lí"));
  expect(await screen.findByText(copy.examSubjectLine("Vật lí"))).toBeTruthy();
  expect(screen.queryByText(copy.examAskSubject)).toBeNull();
});

test("a free-typed subject is sent as typed; a failed save says so and keeps the question", async () => {
  serve(exam({ subject: null, subject_guesses: [] }));
  vi.mocked(api.setExamSubject).mockRejectedValue(new Error("x"));
  render(<ExamPage />);
  fireEvent.click(await screen.findByRole("button", { name: copy.packSubjectOther }));
  fireEvent.change(screen.getByRole("textbox", { name: copy.packSubjectName }), { target: { value: " Công nghệ " } });
  fireEvent.click(screen.getByRole("button", { name: copy.packSubjectConfirm }));
  await waitFor(() => expect(api.setExamSubject).toHaveBeenCalledWith(params.id, "Công nghệ"));
  expect((await screen.findByRole("alert")).textContent).toBe(copy.examSubjectFailed);
  expect(screen.getByText(copy.examAskSubject)).toBeTruthy();
});

test("a filed exam shows its subject and Đổi môn opens the same chips without the current one", async () => {
  serve(exam({ subject: { node_id: "n1", name: "Toán" }, subject_guesses: ["Toán", "Vật lí"] }));
  render(<ExamPage />);
  expect(await screen.findByText(copy.examSubjectLine("Toán"))).toBeTruthy();
  expect(screen.queryByText(copy.examAskSubject)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: copy.packChangeSubject }));
  expect(screen.getByText(copy.examAskSubject)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Vật lí" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Toán" })).toBeNull();
});

test("while the subject is being named there is no prompt or line; the page asks again until it is filed", async () => {
  serve(exam({ subject: null, subject_pending: true }), exam({ subject: { node_id: "n1", name: "Toán" }, subject_pending: false }));
  render(<ExamPage />);
  await screen.findByRole("heading", { name: "Bài tập cuối chương 2" });
  expect(screen.queryByText(copy.examAskSubject)).toBeNull();
  expect(screen.queryByRole("button", { name: copy.packChangeSubject })).toBeNull();
  expect(await screen.findByText(copy.examSubjectLine("Toán"), {}, { timeout: 5000 })).toBeTruthy();
  expect(api.getExam).toHaveBeenCalledTimes(2);
});

test("when naming failed (no subject, no guesses) the prompt offers only another subject", async () => {
  serve(exam({ subject: null, subject_guesses: [], subject_pending: false }));
  render(<ExamPage />);
  await screen.findByText(copy.examAskSubject);
  expect(screen.getAllByRole("button").filter((b) => b.className.includes("chip")).map((b) => b.textContent)).toEqual([copy.packSubjectOther]);
});

test("no subject line while the exam is being read or while it is running", async () => {
  serve(exam({ status: "reading", subject: null }));
  const { unmount } = render(<ExamPage />);
  await screen.findByRole("heading", { name: "Bài tập cuối chương 2" });
  expect(screen.queryByText(copy.examAskSubject)).toBeNull();
  unmount();
  serve(running(300_000));
  render(<ExamPage />);
  await screen.findByRole("timer");
  expect(screen.queryByText(copy.examAskSubject)).toBeNull();
});

test("an uploaded exam's result lists its missed questions by skill", async () => {
  serve(graded({ skills: [{ name: "Làm tròn số", correct: 0, total: 1, missed: [{ position: 1, title: "Câu 1" }] }] }));
  render(<ExamPage />);
  const section = await screen.findByRole("region", { name: copy.sheetSkills });
  expect(within(section).getByRole("link", { name: "Câu 1" }).getAttribute("href")).toBe("#question-1");
});
