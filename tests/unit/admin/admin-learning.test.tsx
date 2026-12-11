import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { LearningSection } from "@/features/admin/LearningSection";
import { adminGet, type Learning } from "@/features/admin/lib/admin";

vi.mock("@/features/admin/lib/admin", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/features/admin/lib/admin")>()), adminGet: vi.fn() }));
const mockedAdminGet = vi.mocked(adminGet);

const learning: Learning = {
  subjects: [{ id: "toan-8", name: "Toán 8" }],
  coverage: { total: 40, by_kind: { item_correct: 30, observation: 10 }, by_mode: { solve: 33, exam: 7 }, with_node: 20, on_curriculum: 10, observations_since_fix: 4 },
  cross_day: { pairs: 8, multi_day: 4, improved: 3, rows: [{ guest_id: "guest-aaaa-1", label: "an@example.com", skill_id: "s1", skill: "Thu gọn", days: 2, items: 3, first_rate: 0.5, later_rate: 1 }] },
  skills: [
    { id: "s1", name: "Thu gọn", lesson: "Bài 3", chapter: "Đa thức", students: 1, attempts: 5, correct_rate: 0.8, hint_rate: 0 },
    { id: "s2", name: "Cộng trừ", lesson: "Bài 3", chapter: "Đa thức", students: 1, attempts: 1, correct_rate: 0, hint_rate: null },
  ],
  grid: [{ guest_id: "guest-bbbb-2", label: null, cells: { s2: { attempts: 1, correct_rate: 0, hint_rate: null, ready: false } } }],
  mistakes: [{ skill_id: "s2", signature: "sign-flip", count: 2, students: 1 }],
};
const empty: Learning = {
  subjects: [], coverage: { total: 0, by_kind: {}, by_mode: {}, with_node: 0, on_curriculum: 0, observations_since_fix: 0 },
  cross_day: { pairs: 0, multi_day: 0, improved: 0, rows: [] }, skills: [], grid: [], mistakes: [],
};

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const show = (onGuestOpen = vi.fn()) => render(<LearningSection token="token" days={30} onGuestOpen={onGuestOpen} />);

test("shows the headline, orders skills weakest first, flags unready cells and opens a student", async () => {
  mockedAdminGet.mockResolvedValue(learning);
  const open = vi.fn();
  show(open);
  expect(await screen.findByText("3 / 4")).toBeTruthy();
  expect(mockedAdminGet).toHaveBeenCalledWith("/learning?days=30", "token");

  const grid = screen.getByRole("columnheader", { name: "Cộng trừ" }).closest("table")!;
  expect(within(grid.querySelector("thead")!).getAllByRole("columnheader").map((th) => th.textContent)).toEqual(["Student", "Cộng trừ", "Thu gọn"]);
  expect(within(grid).getByText("low signal").closest("td")!.getAttribute("data-ready")).toBe("false");
  expect(screen.getByText("sign-flip")).toBeTruthy();
  expect(screen.getByText("exam")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "guest-bb" }));
  fireEvent.click(screen.getByRole("button", { name: "an@example.com" }));
  expect(open.mock.calls).toEqual([["guest-bbbb-2"], ["guest-aaaa-1"]]);
});

test("the subject filter refetches and keeps its options while loading", async () => {
  mockedAdminGet.mockResolvedValueOnce(learning).mockReturnValue(new Promise(() => {}));
  show();
  await screen.findByRole("option", { name: "Toán 8" });
  fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "toan-8" } });
  await vi.waitFor(() => expect(mockedAdminGet).toHaveBeenLastCalledWith("/learning?subject=toan-8&days=30", "token"));
  expect((screen.getByLabelText("Subject") as HTMLSelectElement).value).toBe("toan-8");
  expect(screen.getByRole("option", { name: "Toán 8" })).toBeTruthy();
});

test("every panel has an empty state", async () => {
  mockedAdminGet.mockResolvedValue(empty);
  show();
  expect(await screen.findAllByText("No data yet.")).toHaveLength(4);
});

test("every panel reports a failed load", async () => {
  mockedAdminGet.mockRejectedValue(new Error("404"));
  show();
  expect(await screen.findAllByText("Could not load this section.")).toHaveLength(4);
});
