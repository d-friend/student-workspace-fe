import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ExamsPage from "@/app/exams/page";
import * as api from "@/lib/api";
import { copy } from "@/lib/copy";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push }) }));
const track = vi.hoisted(() => vi.fn());
vi.mock("@/lib/track", () => ({ track }));
vi.mock("@/lib/api", async (original) => ({
  ...await original<typeof import("@/lib/api")>(),
  createGuest: vi.fn(), getMe: vi.fn(), authMethods: vi.fn(), listSessions: vi.fn(), listProjects: vi.fn(),
  getReviewCount: vi.fn(), listExams: vi.fn(), createExam: vi.fn(),
}));

const row = (id: string, over: Partial<api.ExamRow> = {}): api.ExamRow => ({
  id, title: `Đề ${id}`, status: "ready", created_at: new Date().toISOString(), started_at: null, time_limit_s: null,
  submitted: false, grading: false, correct: null, total: null, can_retry: false, ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  vi.mocked(api.createGuest).mockResolvedValue({ guestId: "g", created: false });
  vi.mocked(api.getMe).mockResolvedValue({ signed_in: false, profile_needed: false });
  vi.mocked(api.authMethods).mockResolvedValue({ google: false, email: false });
  vi.mocked(api.listSessions).mockResolvedValue({ sessions: [], next_before: null });
  vi.mocked(api.listProjects).mockResolvedValue([]);
  vi.mocked(api.listExams).mockResolvedValue([]);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("each row says where its exam stands", async () => {
  vi.mocked(api.listExams).mockResolvedValue([
    row("a", { submitted: true, correct: 21, total: 28 }),
    row("b", { started_at: new Date().toISOString() }),
    row("c", { status: "reading" }),
    row("d", { submitted: true, grading: true }),
    row("e", { status: "failed" }),
    row("f", { status: "failed", can_retry: true }),
    row("g"),
  ]);
  render(<ExamsPage />);
  const list = await screen.findByRole("list", { name: copy.examYours });
  const rows = within(list).getAllByRole("listitem");
  const said = [copy.examScoreShort(21, 28), copy.examStatusDoing, copy.examStatusReading, copy.examStatusGrading, copy.examStatusFailed, copy.examStatusFailed, copy.examStatusReady];
  said.forEach((text, i) => expect(rows[i].textContent).toContain(text));
  expect(within(rows[4]).getByRole("button", { name: copy.examChooseAgain })).toBeTruthy();
  expect(within(rows[5]).getByRole("button", { name: copy.sheetRetry })).toBeTruthy();
  expect(within(rows[0]).getByRole("link").getAttribute("href")).toBe("/exams/a");
  fireEvent.click(within(rows[0]).getByRole("link"));
  expect(track).toHaveBeenCalledWith("exam_opened", { sheet_id: "a", via: "list" });
});

test("a row names its subject; a read exam with none says so, one still being read says nothing", async () => {
  vi.mocked(api.listExams).mockResolvedValue([
    row("a", { subject: { node_id: "n1", name: "Toán" }, subject_guesses: [] }),
    row("b", { subject: null, subject_guesses: ["Vật lí"] }),
    row("c", { status: "reading", subject: null }),
    row("d"), // an older backend sends neither field
  ]);
  render(<ExamsPage />);
  const rows = within(await screen.findByRole("list", { name: copy.examYours })).getAllByRole("listitem");
  expect(within(rows[0]).getByText("Toán")).toBeTruthy();
  expect(within(rows[1]).getByText(copy.examNoSubject)).toBeTruthy();
  expect(within(rows[2]).queryByText(copy.examNoSubject)).toBeNull();
  expect(within(rows[3]).getByText(copy.examNoSubject)).toBeTruthy();
});

const pick = (file: File) => fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files: [file] } });

test("a wrong file is refused under the button without an upload", async () => {
  render(<ExamsPage />);
  await screen.findByRole("button", { name: copy.examChoose });
  expect(document.querySelector('input[type="file"]')!.getAttribute("accept")).toBe("application/pdf");
  pick(new File(["x"], "a.png", { type: "image/png" }));
  expect(screen.getByRole("alert").textContent).toBe(copy.examNotPdf);
  expect(api.createExam).not.toHaveBeenCalled();
});

test("a PDF is sent with its name and opens the exam", async () => {
  vi.mocked(api.createExam).mockResolvedValue({ id: "new-one" });
  render(<ExamsPage />);
  await screen.findByRole("button", { name: copy.examChoose });
  pick(new File(["%PDF-1.4"], "de-cuong.pdf", { type: "application/pdf" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/exams/new-one"));
  expect(api.createExam).toHaveBeenCalledWith(btoa("%PDF-1.4"), "de-cuong.pdf");
});

test("the daily limit is named", async () => {
  vi.mocked(api.createExam).mockRejectedValue(new api.ApiError(429, "exam_uploads_day", "limit"));
  render(<ExamsPage />);
  await screen.findByRole("button", { name: copy.examChoose });
  pick(new File(["%PDF"], "a.pdf", { type: "application/pdf" }));
  expect((await screen.findByRole("alert")).textContent).toBe(copy.examDailyLimit);
});

test("a failed refresh does not stop the list from asking again", async () => {
  vi.useFakeTimers();
  vi.mocked(api.listExams).mockResolvedValueOnce([row("a", { status: "reading" })]).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue([row("a")]);
  render(<ExamsPage />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(screen.getByText(copy.examStatusReady)).toBeTruthy();
  vi.useRealTimers();
});
