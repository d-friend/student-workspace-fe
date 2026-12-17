import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ExamsPage from "@/app/exams/page";
import * as api from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push }) }));
const track = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/track", () => ({ track }));
const readPhoto = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/photo", async (original) => ({ ...await original<typeof import("@/shared/lib/photo")>(), readPhoto }));
vi.mock("@/shared/api/api", async (original) => ({
  ...await original<typeof import("@/shared/api/api")>(),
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

test("a marked exam says how many questions nobody marked, and nothing when none are missing or the backend does not say", async () => {
  vi.mocked(api.listExams).mockResolvedValue([
    row("a", { submitted: true, correct: 26, total: 37, ungraded: 3 }),
    row("b", { submitted: true, correct: 26, total: 37, ungraded: 0 }),
    row("c", { submitted: true, correct: 26, total: 37, ungraded: null }),
    row("d", { submitted: true, correct: 26, total: 37 }),
  ]);
  render(<ExamsPage />);
  const rows = within(await screen.findByRole("list", { name: copy.examYours })).getAllByRole("listitem");
  expect(rows[0].textContent).toContain("26/37 ✓ · 3 chưa chấm");
  for (const i of [1, 2, 3]) {
    expect(rows[i].textContent).toContain("26/37 ✓");
    expect(rows[i].textContent).not.toContain("chưa chấm");
  }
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

const pick = (...files: File[]) => fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, { target: { files } });
const photo = (name: string) => new File([name], name, { type: "image/jpeg" });
// A photo's "resized" bytes are its name, so a test can read the order back.
const asRead = () => readPhoto.mockImplementation(async (file: File) => ({ data: btoa(file.name) }));

test("a wrong file is refused under the button without an upload", async () => {
  render(<ExamsPage />);
  await screen.findByRole("button", { name: copy.examChoose });
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  expect([input.getAttribute("accept"), input.multiple, input.hasAttribute("capture")]).toEqual(["application/pdf,image/*", true, false]);
  pick(new File(["x"], "a.docx", { type: "application/msword" }));
  expect(screen.getByRole("alert").textContent).toBe(copy.examNotPdf);
  pick(new File(["%PDF"], "a.pdf", { type: "application/pdf" }), photo("1.jpg"));
  expect(screen.getByRole("alert").textContent).toBe(copy.examOneKind);
  expect(api.createExam).not.toHaveBeenCalled();
});

test("photos are listed in the order picked, can be removed and added to, and are sent together", async () => {
  asRead();
  vi.mocked(api.createExam).mockResolvedValue({ id: "from-photos" });
  render(<ExamsPage />);
  await screen.findByRole("button", { name: copy.examChoose });
  pick(photo("1.jpg"), photo("2.jpg"));
  await screen.findByRole("img", { name: copy.examPhotoPage(2) });
  expect(api.createExam).not.toHaveBeenCalled();
  pick(photo("3.jpg")); // a camera gives one photo at a time
  await screen.findByRole("img", { name: copy.examPhotoPage(3) });
  fireEvent.click(screen.getByRole("button", { name: copy.examPhotoRemove(2) }));
  fireEvent.click(screen.getByRole("button", { name: copy.examSendPhotos(2) }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/exams/from-photos"));
  expect(api.createExam).toHaveBeenCalledWith([btoa("1.jpg"), btoa("3.jpg")], undefined, undefined);
});

test("more than 20 photos are refused and the ones already picked stay", async () => {
  asRead();
  render(<ExamsPage />);
  await screen.findByRole("button", { name: copy.examChoose });
  pick(photo("1.jpg"));
  await screen.findByRole("img", { name: copy.examPhotoPage(1) });
  pick(...Array.from({ length: 20 }, (_, i) => photo(`${i + 2}.jpg`)));
  expect(screen.getByRole("alert").textContent).toBe(copy.examTooManyPhotos);
  expect(screen.getAllByRole("img", { name: /^Trang/ })).toHaveLength(1);
});

test.each([
  ["invalid_image", 400, () => copy.examBadPhoto],
  ["too_large", 413, () => copy.examPhotosTooBig],
])("a refused photo upload says why (%s) and keeps the photos", async (code, status, said) => {
  asRead();
  vi.mocked(api.createExam).mockRejectedValue(new api.ApiError(status, code, "no"));
  render(<ExamsPage />);
  await screen.findByRole("button", { name: copy.examChoose });
  pick(photo("1.jpg"));
  fireEvent.click(await screen.findByRole("button", { name: copy.examSendPhotos(1) }));
  expect((await screen.findByRole("alert")).textContent).toBe(said());
  expect(screen.getByRole("button", { name: copy.examSendPhotos(1) })).toBeTruthy();
});

test("a photo the browser cannot decode is named", async () => {
  readPhoto.mockRejectedValue(new Error("not an image"));
  render(<ExamsPage />);
  await screen.findByRole("button", { name: copy.examChoose });
  pick(photo("broken.jpg"));
  expect((await screen.findByRole("alert")).textContent).toBe(copy.examBadPhoto);
});

test("a PDF is sent with its name and opens the exam", async () => {
  vi.mocked(api.createExam).mockResolvedValue({ id: "new-one" });
  render(<ExamsPage />);
  await screen.findByRole("button", { name: copy.examChoose });
  pick(new File(["%PDF-1.4"], "de-cuong.pdf", { type: "application/pdf" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/exams/new-one"));
  expect(api.createExam).toHaveBeenCalledWith(btoa("%PDF-1.4"), "de-cuong.pdf", undefined);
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
