import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import AdminPage from "@/app/admin/page";
import { adminGet, clearToken, readToken, saveToken } from "@/features/admin/lib/admin";
import { ApiError } from "@/shared/api/api";

vi.mock("@/features/admin/lib/admin", () => ({
  adminGet: vi.fn(),
  clearToken: vi.fn(),
  readToken: vi.fn(),
  saveToken: vi.fn(),
}));

vi.mock("@/features/admin/sections", () => ({
  HealthSection: () => <div>HealthSection</div>,
  CostSection: () => <div>CostSection</div>,
  LatencySection: () => <div>LatencySection</div>,
  UsersSection: () => <div>UsersSection</div>,
  FeaturesSection: () => <div>FeaturesSection</div>,
  ThesisSection: () => <div>ThesisSection</div>,
  FeedbackSection: () => <div>FeedbackSection</div>,
  GuestsSection: () => <div>GuestsSection</div>,
  SheetsSection: () => <div>SheetsSection</div>,
  GuestTimeline: () => <div>GuestTimeline</div>,
}));

vi.mock("@/features/admin/BusinessSection", () => ({ BusinessSection: () => <div /> }));

const mockedAdminGet = vi.mocked(adminGet);
const mockedClearToken = vi.mocked(clearToken);
const mockedReadToken = vi.mocked(readToken);
const mockedSaveToken = vi.mocked(saveToken);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test("shows the token form without a token", () => {
  mockedReadToken.mockReturnValue(null);

  render(<AdminPage />);

  expect(screen.getByRole("heading", { name: "Admin access" })).toBeTruthy();
  expect(screen.getByLabelText("Admin token")).toBeTruthy();
});

test("a wrong token (404) shows an error and keeps the form", async () => {
  mockedReadToken.mockReturnValue(null);
  mockedAdminGet.mockRejectedValue(new ApiError(404, "not_found", "not found"));
  render(<AdminPage />);

  fireEvent.change(screen.getByLabelText("Admin token"), { target: { value: "wrong" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));

  expect(await screen.findByText("That token is not valid.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Admin access" })).toBeTruthy();
  expect(mockedSaveToken).not.toHaveBeenCalled();
});

test("a valid token hides the form and shows the days selector", async () => {
  mockedReadToken.mockReturnValue(null);
  mockedAdminGet.mockResolvedValue({});
  render(<AdminPage />);

  fireEvent.change(screen.getByLabelText("Admin token"), { target: { value: "good" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));

  expect(await screen.findByRole("button", { name: "7 days" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Admin access" })).toBeNull();
  expect(mockedSaveToken).toHaveBeenCalledWith("good");
});

test("a custom number of days refetches with that many days, and out-of-range values are ignored", async () => {
  mockedAdminGet.mockResolvedValue({});
  mockedReadToken.mockReturnValue("good");
  render(<AdminPage />);
  const box = (await screen.findByLabelText(/custom number of days/i)) as HTMLInputElement;
  fireEvent.change(box, { target: { value: "14" } });
  fireEvent.blur(box);
  await waitFor(() => expect(mockedAdminGet).toHaveBeenLastCalledWith("/health?days=14", "good"));
  fireEvent.change(box, { target: { value: "200" } });
  fireEvent.blur(box);
  expect(box.value).toBe("14");
  expect(mockedAdminGet).not.toHaveBeenCalledWith("/health?days=200", "good");
});

test("changing the days selector refetches with days=30", async () => {
  mockedReadToken.mockReturnValue("good");
  mockedAdminGet.mockResolvedValue({});
  render(<AdminPage />);

  await screen.findByRole("button", { name: "7 days" });
  fireEvent.click(screen.getByRole("button", { name: "30 days" }));

  await waitFor(() => expect(mockedAdminGet).toHaveBeenLastCalledWith("/health?days=30", "good"));
});

test("Sign out clears the token and shows the form", async () => {
  mockedReadToken.mockReturnValue("good");
  mockedAdminGet.mockResolvedValue({});
  render(<AdminPage />);

  fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

  expect(mockedClearToken).toHaveBeenCalledOnce();
  expect(screen.getByRole("heading", { name: "Admin access" })).toBeTruthy();
});

test("Ops shows Users before its operational sections", async () => {
  mockedReadToken.mockReturnValue("good");
  mockedAdminGet.mockResolvedValue({});
  render(<AdminPage />);

  await screen.findByRole("tab", { name: "Ops" });
  expect(screen.queryByText("UsersSection")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Ops" }));

  for (const section of ["HealthSection", "CostSection", "LatencySection", "FeaturesSection", "ThesisSection"]) {
    expect(screen.getByText(section)).toBeTruthy();
  }
  expect(screen.getByText("UsersSection").compareDocumentPosition(screen.getByText("HealthSection")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
