import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import SheetPage from "@/app/sheet/[id]/page";
import { ApiError, createGuest, getMe, getSheet, openSheetItem, resumeSession, startSheetReview, submitSheet, type SheetGraded, type SheetView } from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";

const params = vi.hoisted(() => ({ id: "" }));
vi.mock("next/navigation", () => ({ useParams: () => params }));
vi.mock("@/shared/api/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/shared/api/api")>(),
  createGuest: vi.fn(),
  getMe: vi.fn(),
  getSheet: vi.fn(),
  nameSheet: vi.fn(),
  openSheetItem: vi.fn(),
  resumeSession: vi.fn(),
  submitSheet: vi.fn(),
  startSheetReview: vi.fn(),
}));

HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };

const exam = (graded?: SheetGraded): SheetView => ({
  id: params.id, title: "Đề giữa kỳ", named: true, count: 5, done: 0, items: [], graded,
  exam: [
    { position: 1, label: "Câu 1", kind: "choice", figure: "/api/sheets/x/items/1/figure", question: { md: "Chọn đáp án.", section: "Trắc nghiệm", options: ["bốn", "năm"] } },
    { position: 2, label: "Câu 2", kind: "true_false", figure: null, question: { md: "Xét.", section: "Đúng sai", statements: ["a đúng", "b sai"] } },
    { position: 3, label: "Câu 3", kind: "short", figure: null, question: { md: "Giải." } },
    { position: 4, label: "Câu 4", kind: "match", figure: null, question: { md: "Ghép.", rows: ["hàng một", "hàng hai"], options: ["x", "y"] } },
    { position: 5, label: "Bài 1", kind: "essay", figure: null, question: { md: "Cho.", parts: [{ label: "a", prompt: "Tính.", self_report: false }, { label: "b", prompt: "Chứng minh.", self_report: true }] } },
  ],
});

const GRADED: SheetGraded = {
  correct: 2, total: 5,
  answers: { "1": 1, "2": [true, true], "3": "unknown", "4": [0, 1], "5": ["-29", "unknown"] },
  results: {
    "1": { verdict: "correct", parts: null }, "2": { verdict: "wrong", parts: ["correct", "wrong"] },
    "3": { verdict: "unknown", parts: null }, "4": { verdict: "correct", parts: ["correct", "correct"] },
    "5": { verdict: "unknown", parts: ["correct", "unknown"] },
  },
};

let nextId = 0;
beforeEach(() => {
  localStorage.clear();
  params.id = `exam-${nextId++}`;
  vi.mocked(getMe).mockResolvedValue({ signed_in: false, profile_needed: false });
  vi.mocked(createGuest).mockResolvedValue({ guestId: "g1", created: false });
  vi.mocked(getSheet).mockImplementation(async () => exam());
  vi.mocked(submitSheet).mockResolvedValue(GRADED);
  vi.mocked(startSheetReview).mockResolvedValue({ sessionId: "s-review" });
  // Never settles: the page would navigate away after it, which jsdom cannot do.
  vi.mocked(resumeSession).mockReturnValue(new Promise(() => {}));
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const question = (label: string) => within(screen.getByRole("group", { name: label }));
const tap = (scope: ReturnType<typeof within>, name: string | RegExp) => fireEvent.click(scope.getByRole("button", { name }));
const filled = (n: number) => screen.getByText(copy.sheetFilled(n, 5));
const open = async () => { const view = render(<SheetPage />); await screen.findByRole("button", { name: copy.sheetSubmit }); return view; };

test("an exam sheet shows every question with its figure and headings, and opens no problem", async () => {
  await open();
  expect(screen.getByRole("heading", { name: "Trắc nghiệm" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Đúng sai" })).toBeTruthy();
  expect(screen.getByAltText(copy.sheetFigureAlt("Câu 1")).getAttribute("src")).toBe("/api/sheets/x/items/1/figure");
  expect(question("Câu 1").getByRole("button", { name: /A.*bốn/ })).toBeTruthy();
  // Under every typed answer alike: a hint on some would say which questions have several values.
  expect(question("Câu 3").getByText(copy.sheetMulti)).toBeTruthy();
  expect(question("Bài 1").getAllByText(copy.sheetMulti)).toHaveLength(1);
  expect(screen.getAllByText(copy.sheetMulti)).toHaveLength(2);
  expect(question("Câu 4").getByText("hàng hai")).toBeTruthy();
  filled(0);
  expect(openSheetItem).not.toHaveBeenCalled();
});

test("a complete sheet submits at once, with each question's answer in the API's shape", async () => {
  await open();
  tap(question("Câu 1"), /B.*năm/);
  const two = question("Câu 2");
  fireEvent.click(two.getAllByRole("button", { name: copy.sheetTrue })[0]);
  fireEvent.click(two.getAllByRole("button", { name: copy.sheetFalse })[1]);
  fireEvent.change(question("Câu 3").getByRole("textbox"), { target: { value: "  1; 5 " } });
  const four = question("Câu 4");
  fireEvent.click(four.getAllByRole("button", { name: "b" })[0]);
  fireEvent.click(four.getAllByRole("button", { name: "a" })[1]);
  const five = question("Bài 1");
  fireEvent.change(five.getByRole("textbox"), { target: { value: "-29" } });
  tap(five, copy.sheetCan);
  filled(5);
  fireEvent.click(screen.getByRole("button", { name: copy.sheetSubmit }));
  await waitFor(() => expect(submitSheet).toHaveBeenCalledExactlyOnceWith(params.id, {
    "1": 1, "2": [true, false], "3": "1; 5", "4": [1, 0], "5": ["-29", "done"],
  }));
});

test("Không biết fills a question and answering it afterwards takes it back", async () => {
  await open();
  tap(question("Câu 1"), copy.sheetUnknown);
  filled(1);
  expect(question("Câu 1").getByRole("button", { name: copy.sheetUnknown }).getAttribute("aria-pressed")).toBe("true");
  tap(question("Câu 1"), /A.*bốn/);
  expect(question("Câu 1").getByRole("button", { name: copy.sheetUnknown }).getAttribute("aria-pressed")).toBe("false");
  filled(1);
  tap(question("Câu 1"), /A.*bốn/); // a second tap clears the choice
  filled(0);
});

test("empty questions are confirmed first and go as Không biết", async () => {
  await open();
  fireEvent.click(question("Câu 2").getAllByRole("button", { name: copy.sheetTrue })[0]);
  fireEvent.click(screen.getByRole("button", { name: copy.sheetSubmit }));
  expect(screen.getByText(copy.sheetConfirm(5))).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: copy.sheetKeepFilling }));
  expect(screen.queryByText(copy.sheetConfirm(5))).toBeNull();
  expect(submitSheet).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: copy.sheetSubmit }));
  fireEvent.click(screen.getByRole("button", { name: copy.sheetSubmitNow }));
  await waitFor(() => expect(submitSheet).toHaveBeenCalledExactlyOnceWith(params.id, {
    "1": "unknown", "2": [true, null], "3": "unknown", "4": "unknown", "5": "unknown",
  }));
});

test("what is entered survives a reload and is forgotten once submitted", async () => {
  const first = await open();
  fireEvent.change(question("Câu 3").getByRole("textbox"), { target: { value: "7" } });
  first.unmount();
  await open();
  expect((question("Câu 3").getByRole("textbox") as HTMLInputElement).value).toBe("7");
  fireEvent.click(screen.getByRole("button", { name: copy.sheetSubmit }));
  fireEvent.click(screen.getByRole("button", { name: copy.sheetSubmitNow }));
  await screen.findAllByText(copy.sheetScore(2, 5));
  expect(Object.keys(localStorage).filter((key) => key.includes(params.id))).toEqual([]);
});

test("another guest on the same device does not see the draft", async () => {
  const first = await open();
  fireEvent.change(question("Câu 3").getByRole("textbox"), { target: { value: "7" } });
  first.unmount();
  vi.mocked(createGuest).mockResolvedValue({ guestId: "g2", created: false });
  await open();
  expect((question("Câu 3").getByRole("textbox") as HTMLInputElement).value).toBe("");
});

test("a submit that fails keeps the answers and can be sent again", async () => {
  vi.mocked(submitSheet).mockRejectedValueOnce(new ApiError(503, "grading_unavailable", "busy"));
  await open();
  fireEvent.change(question("Câu 3").getByRole("textbox"), { target: { value: "7" } });
  fireEvent.click(screen.getByRole("button", { name: copy.sheetSubmit }));
  fireEvent.click(screen.getByRole("button", { name: copy.sheetSubmitNow }));
  expect((await screen.findByRole("alert")).textContent).toBe(copy.sheetSubmitFailed);
  expect((question("Câu 3").getByRole("textbox") as HTMLInputElement).value).toBe("7");
  fireEvent.click(screen.getByRole("button", { name: copy.sheetSubmit }));
  fireEvent.click(screen.getByRole("button", { name: copy.sheetSubmitNow }));
  await screen.findAllByText(copy.sheetScore(2, 5));
});

test("the result marks each question and part, shows no key, and starts the review", async () => {
  vi.mocked(getSheet).mockImplementation(async () => exam(GRADED));
  render(<SheetPage />);
  await screen.findAllByText(copy.sheetScore(2, 5));
  expect(question("Câu 1").getByRole("img", { name: copy.sheetMarkCorrect })).toBeTruthy();
  expect(question("Câu 3").getByRole("img", { name: copy.sheetMarkUnknown })).toBeTruthy();
  // The question's own mark, then one per statement.
  expect(question("Câu 2").getAllByRole("img").map((mark) => mark.getAttribute("aria-label"))).toEqual(
    [copy.sheetMarkWrong, copy.sheetMarkCorrect, copy.sheetMarkWrong]);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: copy.sheetSubmit })).toBeNull();
  // The score travels with the button in the bar that stays on screen.
  expect(screen.getByRole("button", { name: copy.sheetReview(3) }).parentElement!.textContent).toContain(copy.sheetScore(2, 5));
  fireEvent.click(screen.getByRole("button", { name: copy.sheetReview(3) }));
  await waitFor(() => expect(resumeSession).toHaveBeenCalledWith("s-review"));
  expect(startSheetReview).toHaveBeenCalledExactlyOnceWith(params.id);
});

test("a review that does not open says so and can be tapped again", async () => {
  vi.mocked(getSheet).mockImplementation(async () => exam(GRADED));
  vi.mocked(startSheetReview).mockRejectedValueOnce(new ApiError(429, "rate_limited", "slow"));
  render(<SheetPage />);
  fireEvent.click(await screen.findByRole("button", { name: copy.sheetReview(3) }));
  expect((await screen.findByRole("alert")).textContent).toBe(copy.sheetReviewFailed);
  fireEvent.click(screen.getByRole("button", { name: copy.sheetReview(3) }));
  await waitFor(() => expect(resumeSession).toHaveBeenCalledWith("s-review"));
});

test("with everything right there is nothing to review", async () => {
  vi.mocked(getSheet).mockImplementation(async () => exam({ correct: 5, total: 5, answers: {}, results: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, { verdict: "correct", parts: null }])) }));
  render(<SheetPage />);
  expect(await screen.findByText(copy.sheetAllRight)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Ôn lại/ })).toBeNull();
});

test("an essay with one unnamed part shows no lone letter", async () => {
  const sheet = exam();
  sheet.exam = [{ position: 1, label: "Bài 3", kind: "essay", figure: null, question: { md: "Sắp xếp.", parts: [{ label: "a", self_report: true }] } }];
  vi.mocked(getSheet).mockResolvedValue(sheet);
  await open();
  expect(question("Bài 3").queryByText("a)")).toBeNull();
  expect(question("Bài 3").getByRole("button", { name: copy.sheetCan })).toBeTruthy();
});

test("the result says what the student answered where it was wrong, and nowhere else", async () => {
  const wrong: SheetGraded = {
    correct: 0, total: 5,
    answers: { "1": 0, "2": [true, null], "3": "5", "4": [1, 1], "5": ["7", "done"] },
    results: {
      "1": { verdict: "wrong", parts: null }, "2": { verdict: "unknown", parts: ["correct", "unknown"] },
      "3": { verdict: "wrong", parts: null }, "4": { verdict: "wrong", parts: ["wrong", "correct"] },
      "5": { verdict: "wrong", parts: ["wrong", "correct"] },
    },
  };
  vi.mocked(getSheet).mockImplementation(async () => exam(wrong));
  render(<SheetPage />);
  await screen.findAllByText(copy.sheetScore(0, 5));
  expect(question("Câu 1").getByText(copy.sheetYouChose("A"))).toBeTruthy();
  expect(question("Câu 2").queryByText(/Bạn (chọn|ghi)/)).toBeNull();
  expect(question("Câu 3").getByText(copy.sheetYouWrote("5"))).toBeTruthy();
  expect(question("Câu 4").getAllByText(/Bạn (chọn|ghi)/).map((n) => n.textContent)).toEqual([copy.sheetYouChose("b")]);
  expect(question("Bài 1").getAllByText(/Bạn (chọn|ghi)/).map((n) => n.textContent)).toEqual([copy.sheetYouWrote("7")]);
});

test("a wrong true or false row says which was picked", async () => {
  vi.mocked(getSheet).mockImplementation(async () => exam(GRADED));
  render(<SheetPage />);
  await screen.findAllByText(copy.sheetScore(2, 5));
  expect(question("Câu 2").getAllByText(/Bạn chọn/).map((n) => n.textContent)).toEqual([copy.sheetYouChose(copy.sheetTrue)]);
});

test("a question that is all self-report has no second way to say Không biết", async () => {
  const sheet = exam();
  sheet.exam = [{ position: 1, label: "Bài 2", kind: "essay", figure: null, question: { md: "Cho.", parts: [{ label: "a", prompt: "Chứng minh.", self_report: true }] } }];
  vi.mocked(getSheet).mockResolvedValue(sheet);
  await open();
  expect(question("Bài 2").getByRole("button", { name: copy.sheetCannot })).toBeTruthy();
  expect(question("Bài 2").queryByRole("button", { name: copy.sheetUnknown })).toBeNull();
});

const miss = (position: number) => ({ position, title: `Câu ${position}` });
const row = (name: string | null, position: number) => ({ name, correct: 1, total: 4, missed: [miss(position)] });
const result = async (skills?: SheetGraded["skills"]) => {
  vi.mocked(getSheet).mockResolvedValue(exam({ ...GRADED, skills }));
  render(<SheetPage />);
  await screen.findAllByText(copy.sheetScore(2, 5));
};

test("the missed questions are listed by skill, as sent, each linking to its question", async () => {
  await result([
    { name: "Thu gọn $x^2$", correct: 1, total: 4, missed: [miss(2), miss(3)] },
    { name: null, correct: 0, total: 1, missed: [miss(5)] },
  ]);
  const section = within(screen.getByRole("region", { name: copy.sheetSkills }));
  const [first, other] = section.getAllByRole("listitem");
  expect(first.textContent).toContain("Thu gọn");
  expect(first.querySelector(".katex")).toBeTruthy();
  expect(within(first).getByText(copy.sheetScore(1, 4))).toBeTruthy();
  expect(within(first).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual(
    [["Câu 2", "#question-2"], ["Câu 3", "#question-3"]]);
  expect(within(other).getByText(copy.sheetSkillOther)).toBeTruthy();
  expect(document.getElementById("question-2")).toBeTruthy();
  expect(section.queryByRole("group")).toBeNull();
});

test("skill rows past the fifth are folded away", async () => {
  await result([1, 2, 3, 4, 5, 6, 7].map((n) => row(`Phần ${n}`, n)));
  const more = screen.getByText(copy.sheetSkillsMore(2)).closest("details")!;
  expect(more.open).toBe(false);
  expect(more.querySelector("summary svg")).toBeTruthy(); // it has to look tappable
  expect(more.textContent).toContain("Phần 6");
  expect(more.textContent).not.toContain("Phần 5");
});

test.each([["an empty list", []], ["a backend that sends none", undefined]])("no skill section for %s", async (_, skills) => {
  await result(skills);
  expect(screen.queryByRole("region", { name: copy.sheetSkills })).toBeNull();
});
