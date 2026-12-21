import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import ExamPage from "@/app/exams/[id]/page";
import { ExamUpload } from "@/features/exams/components/ExamUpload";
import { ExamRowLink } from "@/features/exams/components/ExamRowLink";
import * as api from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";

const params = vi.hoisted(() => ({ id: "" }));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useParams: () => params, useRouter: () => ({ push }) }));
vi.mock("@/shared/api/api", async (original) => ({
  ...await original<typeof import("@/shared/api/api")>(),
  createGuest: vi.fn(), getMe: vi.fn(), getExam: vi.fn(), createExam: vi.fn(), generateExam: vi.fn(), pickBlueprintSubject: vi.fn(),
}));

const exam = (over: Partial<api.Exam> = {}): api.Exam => ({
  id: params.id, title: "Đề cương giữa kỳ", status: "blueprint", kind: "outline", has_doc_key: false, started_at: null, time_limit_s: null,
  key_progress: { settled: 0, total: 0 }, submitted: false, grading: false, can_retry: false, dropped: 0, pages: null, items: [],
  blueprint: {
    minutes: 45,
    items: [
      { skill_id: "s1", skill: "Thu gọn đa thức", kind: "choice", count: 3 },
      { skill_id: "s1", skill: "Thu gọn đa thức", kind: "essay", count: 1 },
      { skill_id: "s2", skill: "Nhân đa thức", kind: "short", count: 2 },
    ],
    unmatched: ["Ôn tập hình học"],
    subject: { id: "toan-8", name: "Toán 8" },
  },
  ...over,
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
  params.id = `outline-${++nextId}`;
  vi.mocked(api.createGuest).mockResolvedValue({ guestId: "g", created: false });
  vi.mocked(api.getMe).mockResolvedValue({ signed_in: false, profile_needed: false });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test("the blueprint lists skills and the unmatched parts; dropping and timing go with the request", async () => {
  serve(exam(), exam({ status: "generating" }));
  render(<ExamPage />);
  expect(await screen.findByText(copy.examBlueprintCount(6))).toBeTruthy();
  expect(screen.getByText(copy.examSubjectLine("Toán 8"))).toBeTruthy();
  expect(screen.getByText("3 trắc nghiệm · 1 tự luận")).toBeTruthy();
  expect(screen.getByRole("heading", { name: copy.examUnmatched })).toBeTruthy();
  expect(screen.getByText("Ôn tập hình học")).toBeTruthy();
  expect(screen.getByText(copy.examOutlineAiNote)).toBeTruthy();

  fireEvent.click(screen.getByRole("checkbox", { name: /Nhân đa thức/ }));
  expect(screen.getByText(copy.examBlueprintCount(4))).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: copy.examMore }));
  fireEvent.click(screen.getByRole("button", { name: copy.examGenerate }));

  expect(await screen.findByText(copy.examGeneratingNote)).toBeTruthy();
  expect(api.generateExam).toHaveBeenCalledWith(params.id, ["s2"], 50);
});

test("nothing to make once every skill is dropped, and a failed request says so", async () => {
  serve(exam());
  vi.mocked(api.generateExam).mockRejectedValue(new Error("down"));
  render(<ExamPage />);
  const button = await screen.findByRole("button", { name: copy.examGenerate }) as HTMLButtonElement;
  fireEvent.click(button);
  expect(await screen.findByText(copy.examGenerateFailed)).toBeTruthy();
  screen.getAllByRole("checkbox").forEach((box) => fireEvent.click(box));
  expect(screen.getByText(copy.examBlueprintCount(0))).toBeTruthy();
  expect(button.disabled).toBe(true);
});

test("minutes outside 5..180 cannot be sent, and the stepper brings them back", async () => {
  const plan = exam().blueprint!;
  serve(exam({ blueprint: { ...plan, minutes: 240 } }));
  render(<ExamPage />);
  const button = await screen.findByRole("button", { name: copy.examGenerate }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: copy.examLess }));
  expect(button.disabled).toBe(false);
});

test("no matched skill: says why and offers no button", async () => {
  serve(exam({ blueprint: { minutes: 45, items: [], unmatched: ["Bài 1"], subject: { id: "toan-8", name: "Toán 8" } } }));
  render(<ExamPage />);
  expect(await screen.findByText(copy.examNoSkills)).toBeTruthy();
  expect(screen.queryByRole("button", { name: copy.examGenerate })).toBeNull();
});

const unsure = (subjects: { id: string; name: string }[]) => exam({ blueprint: { minutes: 45, items: [], unmatched: [], subject: null, subjects } });

test("an unsure subject is picked first, then the plan shows", async () => {
  serve(unsure([{ id: "toan-8", name: "Toán 8" }, { id: "khtn-8", name: "KHTN 8" }]), exam());
  render(<ExamPage />);
  expect(await screen.findByRole("button", { name: "Toán 8" })).toBeTruthy();
  expect(screen.getByText(copy.examAskGrade)).toBeTruthy();
  expect(screen.queryByText(copy.examNoSkills)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Toán 8" }));
  expect(await screen.findByText(copy.examBlueprintCount(6))).toBeTruthy();
  expect(api.pickBlueprintSubject).toHaveBeenCalledWith(params.id, "toan-8");
});

test("no subject with a taxonomy: says so and offers a normal upload", async () => {
  serve(unsure([]));
  render(<ExamPage />);
  expect(await screen.findByText(copy.examOutlineUnsupported)).toBeTruthy();
  expect(screen.getByRole("button", { name: copy.examOutlineAsExam })).toBeTruthy();
});

const refused = (status: number, code: string) => new api.ApiError(status, code, code);

test("a failed mapping keeps the picker so the subject can be picked again", async () => {
  serve(unsure([{ id: "toan-8", name: "Toán 8" }]));
  vi.mocked(api.pickBlueprintSubject).mockRejectedValue(refused(503, "mapping_failed"));
  render(<ExamPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Toán 8" }));
  expect(await screen.findByText(copy.examMatchFailed)).toBeTruthy();
  const again = screen.getByRole("button", { name: "Toán 8" }) as HTMLButtonElement;
  await waitFor(() => expect(again.disabled).toBe(false));
  fireEvent.click(again);
  await waitFor(() => expect(api.pickBlueprintSubject).toHaveBeenCalledTimes(2));
});

test("a sheet that moved on elsewhere (409) shows where it is now", async () => {
  serve(exam(), exam({ status: "generating" }));
  vi.mocked(api.generateExam).mockRejectedValue(refused(409, "not_blueprint"));
  render(<ExamPage />);
  fireEvent.click(await screen.findByRole("button", { name: copy.examGenerate }));
  expect(await screen.findByText(copy.examGeneratingNote)).toBeTruthy();
});

test("not set up on the server: the plan and the picker say it is not open", async () => {
  serve(exam());
  vi.mocked(api.generateExam).mockRejectedValue(refused(503, "exam_unavailable"));
  render(<ExamPage />);
  fireEvent.click(await screen.findByRole("button", { name: copy.examGenerate }));
  expect(await screen.findByText(copy.examOutlineClosed)).toBeTruthy();
  cleanup();

  params.id = `${params.id}-pick`;
  serve(unsure([{ id: "toan-8", name: "Toán 8" }]));
  vi.mocked(api.pickBlueprintSubject).mockRejectedValue(refused(503, "exam_unavailable"));
  render(<ExamPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Toán 8" }));
  expect(await screen.findByText(copy.examOutlineClosed)).toBeTruthy();
});

test("generating is polled until the sheet is ready, and its timer starts from the chosen minutes", async () => {
  vi.useFakeTimers();
  serve(exam({ status: "generating" }), exam({
    status: "ready", items: [{ position: 1, label: "Câu 1", kind: "short", figure: null, question: { md: "Tính." } }],
  }));
  render(<ExamPage />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByText(copy.examGeneratingNote)).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(screen.getByRole("status", { name: copy.examTimed }).textContent).toBe(copy.examMinutes(45));
  expect(screen.getByText(copy.examAiNote)).toBeTruthy();
});

test("a failed outline says it could not be made, and its row says where it stands", async () => {
  serve(exam({ status: "failed" }));
  render(<ExamPage />);
  expect(await screen.findByText(copy.examOutlineFailedGone)).toBeTruthy();
  cleanup();
  const row = { id: "a", title: "Đề cương", created_at: new Date().toISOString(), started_at: null, time_limit_s: null, submitted: false, grading: false, correct: null, total: null, can_retry: false, kind: "outline" as const };
  for (const [status, text] of [["blueprint", copy.examStatusBlueprint], ["generating", copy.examStatusGenerating], ["failed", copy.examStatusNotMade]] as const) {
    render(<ExamRowLink row={{ ...row, status }} via="list" />);
    expect(screen.getByText(text)).toBeTruthy();
    cleanup();
  }
});

test("a sheet with no content to ask about says so, offers another file and no retry", async () => {
  serve(exam({ status: "failed", can_retry: true, error: "no_questions" }));
  render(<ExamPage />);
  expect(await screen.findByText(copy.examNoContent)).toBeTruthy();
  expect(screen.getByLabelText(copy.examChooseOther)).toBeTruthy();
  expect(screen.queryByRole("button", { name: copy.sheetRetry })).toBeNull();
  cleanup();

  // Any other code keeps the old card, with its retry.
  serve(exam({ status: "failed", can_retry: true, error: "ocr" }));
  render(<ExamPage />);
  expect(await screen.findByText(copy.examOutlineFailed)).toBeTruthy();
  expect(screen.getByRole("button", { name: copy.sheetRetry })).toBeTruthy();
});

test("a sheet switched from an exam says why above its plan; an ordinary one does not", async () => {
  serve(exam({ switched_from: "exam" }));
  render(<ExamPage />);
  expect(await screen.findByText(copy.examSwitched)).toBeTruthy();
  expect(screen.getByText(copy.examBlueprintCount(6))).toBeTruthy();
  cleanup();

  serve(exam());
  render(<ExamPage />);
  expect(await screen.findByText(copy.examBlueprintCount(6))).toBeTruthy();
  expect(screen.queryByText(copy.examSwitched)).toBeNull();
});

test("an open plan calls its rows topics; a curriculum plan keeps skills", async () => {
  const open = { ...exam().blueprint!, subject: { id: "open:lich-su", name: "Lịch sử" } };
  serve(exam({ blueprint: open }));
  render(<ExamPage />);
  expect(await screen.findByText(copy.examTopics)).toBeTruthy();
  expect(screen.queryByText(copy.examSkills)).toBeNull();
  cleanup();

  serve(exam());
  render(<ExamPage />);
  expect(await screen.findByText(copy.examSkills)).toBeTruthy();
  expect(screen.queryByText(copy.examTopics)).toBeNull();
});

test("both upload cards say how long the file is kept; the small retry button does not", () => {
  render(<><ExamUpload card /><ExamUpload card kind="outline" /></>);
  expect(screen.getAllByText(copy.examRetention)).toHaveLength(2);
  // Screen readers get it as each button's description.
  expect(screen.getByRole("button", { name: copy.examChoose, description: copy.examRetention })).toBeTruthy();
  expect(screen.getByRole("button", { name: copy.examOutline, description: copy.examRetention })).toBeTruthy();
  cleanup();
  render(<ExamUpload label={copy.examChooseAgain} />);
  expect(screen.queryByText(copy.examRetention)).toBeNull();
});

test("a refused outline upload closes that door only", async () => {
  vi.mocked(api.createExam).mockRejectedValue(refused(503, "exam_unavailable"));
  render(<ExamUpload card kind="outline" />);
  const file = new File(["%PDF-1.4"], "de-cuong.pdf", { type: "application/pdf" });
  fireEvent.change(screen.getByLabelText(copy.examOutline), { target: { files: [file] } });
  expect(await screen.findByText(copy.examOutlineClosed)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  cleanup();

  render(<ExamUpload card />);
  fireEvent.change(screen.getByLabelText(copy.examChoose), { target: { files: [file] } });
  expect(await screen.findByText(copy.examUnavailable)).toBeTruthy();
  expect(screen.getByRole("button")).toBeTruthy();
});

test("the outline door uploads as an outline", async () => {
  vi.mocked(api.createExam).mockResolvedValue({ id: "new" });
  render(<ExamUpload card kind="outline" />);
  const file = new File(["%PDF-1.4"], "de-cuong.pdf", { type: "application/pdf" });
  fireEvent.change(screen.getByLabelText(copy.examOutline), { target: { files: [file] } });
  await waitFor(() => expect(push).toHaveBeenCalledWith("/exams/new"));
  expect(api.createExam).toHaveBeenCalledWith(expect.any(String), "de-cuong.pdf", "outline");
});
