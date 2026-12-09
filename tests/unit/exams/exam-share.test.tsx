import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ExamPage from "@/app/exams/[id]/page";
import SharedExam from "@/app/s/exam/[id]/page";
import * as api from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";

const params = vi.hoisted(() => ({ id: "" }));
const replace = vi.hoisted(() => vi.fn());
const track = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useParams: () => params, useRouter: () => ({ push: vi.fn(), replace }) }));
vi.mock("@/shared/lib/track", () => ({ track }));
vi.mock("@/shared/api/api", async (original) => ({
  ...await original<typeof import("@/shared/api/api")>(),
  createGuest: vi.fn(), getMe: vi.fn(), getExam: vi.fn(), openSharedExam: vi.fn(),
}));

const exam = (over: Partial<api.Exam> = {}): api.Exam => ({
  id: params.id, title: "Đề cuối kì", status: "ready", has_doc_key: false, started_at: null, time_limit_s: null,
  key_progress: { settled: 1, total: 1 }, submitted: false, grading: false, can_retry: false, dropped: 0, pages: null,
  subject: { node_id: "n", name: "Toán" }, items: [{ position: 1, label: "Câu 1", kind: "short", figure: null, question: { md: "Tính." } }], ...over,
});

let nextId = 0;
beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  params.id = `x-${++nextId}`;
  vi.mocked(api.createGuest).mockResolvedValue({ guestId: "g", created: false });
  vi.mocked(api.getMe).mockResolvedValue({ signed_in: false, profile_needed: false });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const serve = (value: api.Exam) => vi.mocked(api.getExam).mockResolvedValue({ exam: value, skewMs: 0 });

test("Chia sẻ đề opens the share sheet with the exam link and tracks it", async () => {
  const share = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, share });
  serve(exam());
  render(<ExamPage />);
  fireEvent.click(await screen.findByRole("button", { name: copy.examShare }));
  await waitFor(() => expect(share).toHaveBeenCalledWith({ url: `${window.location.origin}/s/exam/${params.id}`, title: copy.examShareText, text: copy.examShareText }));
  expect(track).toHaveBeenCalledWith("exam_shared", { sheet_id: params.id });
});

test("without a share sheet the link is copied and the page says so", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  serve(exam());
  render(<ExamPage />);
  fireEvent.click(await screen.findByRole("button", { name: copy.examShare }));
  expect(await screen.findByText(copy.examShareCopied)).toBeTruthy();
  expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/s/exam/${params.id}`);
});

test("no share button while the exam is read or while it runs", async () => {
  serve(exam({ status: "reading" }));
  const { unmount } = render(<ExamPage />);
  await screen.findByRole("heading", { name: "Đề cuối kì" });
  expect(screen.queryByRole("button", { name: copy.examShare })).toBeNull();
  unmount();
  serve(exam({ started_at: new Date().toISOString(), time_limit_s: 600 }));
  render(<ExamPage />);
  await screen.findByRole("timer");
  expect(screen.queryByRole("button", { name: copy.examShare })).toBeNull();
});

test("opening a shared link goes to the copy, asking once even in Strict Mode", async () => {
  vi.mocked(api.openSharedExam).mockResolvedValue({ examId: "copy-1" });
  render(<StrictMode><SharedExam /></StrictMode>);
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/exams/copy-1"));
  expect(api.openSharedExam).toHaveBeenCalledExactlyOnceWith(params.id);
});

test("a gone exam says so and links to Luyện đề", async () => {
  vi.mocked(api.openSharedExam).mockRejectedValue(new api.ApiError(404, "exam_not_found", "gone"));
  render(<SharedExam />);
  expect(await screen.findByRole("heading", { name: copy.examSharedGone })).toBeTruthy();
  expect(screen.getByRole("link", { name: copy.examTitle }).getAttribute("href")).toBe("/exams");
  expect(replace).not.toHaveBeenCalled();
});

test("an exam still being read says so and Thử lại asks again", async () => {
  vi.mocked(api.openSharedExam)
    .mockRejectedValueOnce(new api.ApiError(409, "exam_not_ready", "busy"))
    .mockResolvedValueOnce({ examId: "copy-2" });
  render(<SharedExam />);
  expect(await screen.findByRole("heading", { name: copy.examSharedNotReady })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: copy.sheetRetry }));
  await waitFor(() => expect(replace).toHaveBeenCalledWith("/exams/copy-2"));
});

test("any other failure offers a retry", async () => {
  vi.mocked(api.openSharedExam).mockRejectedValue(new Error("offline"));
  render(<SharedExam />);
  expect(await screen.findByRole("heading", { name: copy.examSharedFailed })).toBeTruthy();
  expect(screen.getByRole("button", { name: copy.sheetRetry })).toBeTruthy();
});
