import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PackSheet } from "@/features/packs/components/PackSheet";
import * as api from "@/shared/api/api";
import { copy, setLocale } from "@/shared/copy/copy";
import { readPhoto } from "@/shared/lib/photo";
import { track } from "@/shared/lib/track";
import { packMessage } from "@/features/packs/lib/pack";

vi.mock("@/shared/api/api", async original => ({ ...await original<typeof import("@/shared/api/api")>(), getPack: vi.fn(), retryPack: vi.fn(), setPackSubject: vi.fn(), createPack: vi.fn() }));
vi.mock("@/shared/lib/photo", async original => ({ ...await original<typeof import("@/shared/lib/photo")>(), readPhoto: vi.fn() }));
vi.mock("@/shared/lib/track", () => ({ track: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const pack = (extra: Partial<api.Pack> = {}): api.Pack => ({
  id: "p1", status: "extracting", error: null, subject: null, guesses: null, project_id: null, created_at: "2026-11-23T10:00:00Z", updated_at: "2026-11-23T10:00:00Z",
  files: [{ id: "f1", ordinal: 0, status: "pending", media_type: "image/jpeg" }, { id: "f2", ordinal: 1, status: "pending", media_type: "image/jpeg" }],
  blocks: [], nodes: [], ...extra,
});
const ok = (id: string) => ({ id, ordinal: 0, status: "ok" as const, media_type: "image/jpeg" });
const node = (name: string, created: boolean): api.Pack["nodes"][number] => ({ id: name, name, role: "lesson", created });

beforeEach(() => { vi.resetAllMocks(); vi.useFakeTimers({ shouldAdvanceTime: true }); setLocale("vi"); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const show = (p: api.Pack, onClose = vi.fn(), onSettled = vi.fn(), photos = ["a", "b"], onStart = vi.fn().mockResolvedValue(true), onReplaced = vi.fn()) =>
  ({ onClose, onSettled, onStart, onReplaced, ...render(<PackSheet initial={p} photos={photos} onStart={onStart} onReplaced={onReplaced} onClose={onClose} onSettled={onSettled} />) });

test("counts the pages read, then names each stage until it is done", async () => {
  vi.mocked(api.getPack)
    .mockResolvedValueOnce(pack({ files: [ok("f1"), { ...ok("f2"), status: "pending" }] }))
    .mockResolvedValueOnce(pack({ files: [ok("f1"), ok("f2")] }))
    .mockResolvedValueOnce(pack({ status: "merging", files: [ok("f1"), ok("f2")] }))
    .mockResolvedValue(pack({ status: "ready", files: [ok("f1"), ok("f2")], nodes: [node("a", true), node("b", true), node("c", false)] }));
  const { onSettled } = show(pack());
  expect(screen.getByRole("status").textContent).toContain(copy.packReading(0, 2));
  await act(() => vi.advanceTimersByTimeAsync(1600));
  expect(screen.getByRole("status").textContent).toContain(copy.packReading(1, 2));
  await act(() => vi.advanceTimersByTimeAsync(1600));
  expect(screen.getByRole("status").textContent).toContain(copy.packFindingSubject);
  await act(() => vi.advanceTimersByTimeAsync(1600));
  expect(screen.getByRole("status").textContent).toContain(copy.packMerging);
  await act(() => vi.advanceTimersByTimeAsync(1600));
  expect(screen.getByRole("status").textContent).toContain(copy.packDone(2, 1));
  expect(screen.getByRole("link", { name: copy.packOpen }).getAttribute("href")).toBe("/packs/p1?via=status_sheet");
  expect(onSettled).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(api.getPack).toHaveBeenCalledTimes(4); // no polling after it is done
});

test("asks for the subject with the guesses as chips and starts again with the answer", async () => {
  vi.mocked(api.setPackSubject).mockResolvedValue(pack({ status: "extracting", files: [ok("f1")] }));
  vi.mocked(api.getPack).mockResolvedValue(pack({ status: "ready", files: [ok("f1")], nodes: [node("a", true)] }));
  show(pack({ status: "needs_subject", files: [ok("f1")], guesses: ["Toán", "Vật lí", "Ngữ văn"] }));
  fireEvent.click(screen.getByRole("button", { name: "Vật lí" }));
  await waitFor(() => expect(api.setPackSubject).toHaveBeenCalledWith("p1", "Vật lí"));
  expect(api.getPack).not.toHaveBeenCalled(); // needs_subject does not poll
  await act(() => vi.advanceTimersByTimeAsync(1600)); // the poll timer is armed after the render that follows the answer
  await act(() => vi.advanceTimersByTimeAsync(1600));
  expect(screen.getByRole("status").textContent).toContain(copy.packDone(1, 0));
});

test("takes another subject typed in", async () => {
  vi.mocked(api.setPackSubject).mockResolvedValue(pack({ status: "ready", files: [ok("f1")] }));
  show(pack({ status: "needs_subject", files: [ok("f1")], guesses: ["Toán"] }));
  fireEvent.click(screen.getByRole("button", { name: copy.packSubjectOther }));
  fireEvent.change(screen.getByLabelText(copy.packSubjectName), { target: { value: " Cờ vua " } });
  fireEvent.click(screen.getByRole("button", { name: copy.packSubjectConfirm }));
  await waitFor(() => expect(api.setPackSubject).toHaveBeenCalledWith("p1", "Cờ vua"));
});

test("a failed pack offers a retry that names the stage", async () => {
  vi.mocked(api.retryPack).mockResolvedValue(pack({ status: "extracting", files: [ok("f1")] }));
  show(pack({ status: "failed", error: "concepts:upstream", files: [ok("f1")] }));
  expect(screen.getByRole("status").textContent).toContain(copy.packFailed);
  fireEvent.click(screen.getByRole("button", { name: copy.packRetry }));
  await waitFor(() => expect(api.retryPack).toHaveBeenCalledWith("p1"));
  expect(track).toHaveBeenCalledWith("pack_retry_clicked", { pack_id: "p1", stage: "concepts" });
});

test("blurry photos are not retryable, only named", () => {
  show(pack({ status: "partial", files: [ok("f1"), { ...ok("f2"), status: "unreadable" }] }));
  expect(screen.queryByText(copy.packPhotoBlurry(2))).not.toBeNull();
  expect(screen.queryByRole("button", { name: copy.packRetry })).toBeNull();
  expect(screen.getByRole("status").textContent).toContain(copy.packDonePartial(1));
});

test("a pack with no readable page says so and does not offer a retry", () => {
  show(pack({ status: "failed", error: "extract:unreadable", files: [{ ...ok("f1"), status: "unreadable" }] }));
  expect(screen.getByRole("status").textContent).toContain(copy.packFailedNoText);
  expect(screen.queryByRole("button", { name: copy.packRetry })).toBeNull();
});

test("closes on Escape and on the button, leaving the pack running", () => {
  vi.mocked(api.getPack).mockResolvedValue(pack());
  const { onClose } = show(pack());
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: copy.packClose }));
  expect(onClose).toHaveBeenCalledTimes(2);
});

test("from home, a finished sheet says which subject the notes were filed into, and opens it", async () => {
  vi.mocked(api.getPack).mockResolvedValue(pack());
  show(pack({ status: "ready", files: [ok("f1")], nodes: [node("a", true)], project_id: "proj1", subject: { id: "s1", name: "Vật lí", by: "auto", confidence: 0.9 } }));
  expect(screen.getByText(copy.packFiledInto("Vật lí"))).toBeDefined();
  fireEvent.click(screen.getByRole("link", { name: copy.packOpenProject }));
  expect(track).toHaveBeenCalledWith("project_opened", { project_id: "proj1", via: "pack_sheet" });
});

test("inProject: the finished sheet only closes", async () => {
  vi.mocked(api.getPack).mockResolvedValue(pack());
  const initial = pack({ status: "ready", files: [ok("f1")], nodes: [node("a", true)], project_id: "proj1", subject: { id: "s1", name: "Vật lí", by: "auto", confidence: 0.9 } });
  render(<PackSheet initial={initial} photos={[]} onStart={vi.fn()} onReplaced={vi.fn()} onClose={vi.fn()} onSettled={vi.fn()} inProject />);
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByText(copy.packFiledInto("Vật lí"))).toBeNull();
});

const STAGES: [string, Partial<api.Pack>][] = [
  ["reading", {}],
  ["subject", { files: [ok("f1")] }],
  ["merging", { status: "merging", files: [ok("f1")] }],
  ["needs_subject", { status: "needs_subject", files: [ok("f1")], guesses: ["Toán"] }],
  ["ready", { status: "ready", files: [ok("f1")], nodes: [node("a", true)] }],
  ["partial", { status: "partial", files: [ok("f1"), { ...ok("f2"), status: "unreadable" }] }],
  ["failed", { status: "failed", error: "concepts:upstream", files: [ok("f1")] }],
];

test.each(STAGES)("in %s both actions are there and enabled", (_stage, extra) => {
  vi.mocked(api.getPack).mockResolvedValue(pack(extra));
  show(pack(extra));
  for (const name of [copy.packReview, copy.packSolve]) expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(false);
});

test("the first message names the action and carries the note", () => {
  expect(packMessage("review", "")).toBe("Mình muốn ôn tập nội dung trong ảnh này");
  expect(packMessage("solve", " câu 5 ")).toBe("Giúp mình giải bài trong ảnh này: câu 5");
});

test("Giải bài starts once with 4 of 6 photos, and a second tap while it is pending does nothing", async () => {
  vi.mocked(api.getPack).mockResolvedValue(pack());
  let finish!: (ok: boolean) => void;
  const onStart = vi.fn().mockReturnValue(new Promise<boolean>(r => { finish = r; }));
  show(pack(), vi.fn(), vi.fn(), ["1", "2", "3", "4", "5", "6"], onStart);
  fireEvent.change(screen.getByLabelText(copy.packNoteLabel), { target: { value: " câu 5 " } });
  fireEvent.click(screen.getByRole("button", { name: copy.packSolve }));
  fireEvent.click(screen.getByRole("button", { name: copy.packSolve }));
  fireEvent.click(screen.getByRole("button", { name: copy.packReview }));
  expect(onStart).toHaveBeenCalledTimes(1);
  expect(onStart).toHaveBeenCalledWith({ via: "pack_solve", text: "Giúp mình giải bài trong ảnh này: câu 5", photos: ["1", "2", "3", "4"], packId: "p1" });
  expect(screen.getByText(copy.packSendsFirst(4))).toBeDefined();
  await act(async () => finish(true));
});

test("the 4-photo line shows only above 4 photos", () => {
  vi.mocked(api.getPack).mockResolvedValue(pack());
  show(pack(), vi.fn(), vi.fn(), ["1", "2", "3", "4"]);
  expect(screen.queryByText(copy.packSendsFirst(4))).toBeNull();
});

test("a start that fails keeps the sheet, the note and the buttons, and says so", async () => {
  vi.mocked(api.getPack).mockResolvedValue(pack());
  const onStart = vi.fn().mockResolvedValue(false);
  show(pack(), vi.fn(), vi.fn(), ["1"], onStart);
  fireEvent.change(screen.getByLabelText(copy.packNoteLabel), { target: { value: "câu 5" } });
  fireEvent.click(screen.getByRole("button", { name: copy.packReview }));
  await screen.findByRole("alert");
  expect(screen.getByRole("alert").textContent).toBe(copy.packStartFailed);
  expect((screen.getByLabelText(copy.packNoteLabel) as HTMLInputElement).value).toBe("câu 5");
  expect((screen.getByRole("button", { name: copy.packReview }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: copy.packSolve }));
  await waitFor(() => expect(onStart).toHaveBeenCalledTimes(2));
});

test("an empty map says the notes still work and offers no retry; a timeout still retries", () => {
  vi.mocked(api.getPack).mockResolvedValue(pack());
  show(pack({ status: "failed", error: "concepts:empty", files: [ok("f1")] }));
  expect(screen.getByRole("status").textContent).toBe(copy.packNoMap);
  expect(screen.queryByRole("button", { name: copy.packRetry })).toBeNull();
  cleanup();
  show(pack({ status: "failed", error: "concepts:timeout", files: [ok("f1")] }));
  expect(screen.getByRole("button", { name: copy.packRetry })).toBeDefined();
});

test("needs_subject puts the chooser below the actions, under its optional label", () => {
  show(pack({ status: "needs_subject", files: [ok("f1")], guesses: ["Toán"] }));
  const chooser = screen.getByText(copy.packSaveToSubject);
  expect(screen.getByRole("button", { name: copy.packSolve }).compareDocumentPosition(chooser) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole("button", { name: "Toán" })).toBeDefined();
});

test("a page that is hard to read says so", () => {
  vi.mocked(api.getPack).mockResolvedValue(pack());
  show(pack({ status: "ready", files: [{ ...ok("f1"), unclear: true }], nodes: [node("a", true)] }));
  expect(screen.getByText(copy.packUnclear)).toBeDefined();
  cleanup();
  show(pack({ status: "ready", files: [ok("f1")], nodes: [node("a", true)] }));
  expect(screen.queryByText(copy.packUnclear)).toBeNull();
});

test("Chọn ảnh khác: picking a file hands the new pack and photos over; cancelling changes nothing", async () => {
  vi.mocked(api.getPack).mockResolvedValue(pack());
  vi.mocked(readPhoto).mockResolvedValue({ data: "NEW", bytes: 1, width: 1, height: 1, processMs: 1 });
  const next = pack({ id: "p2" });
  vi.mocked(api.createPack).mockResolvedValue(next);
  const { onReplaced } = show(pack());
  const input = screen.getByLabelText(copy.packUploadHint) as HTMLInputElement;
  fireEvent.change(input, { target: { files: [] } });
  expect(api.createPack).not.toHaveBeenCalled();
  expect(onReplaced).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { files: [new File(["x"], "x.jpg", { type: "image/jpeg" })] } });
  await waitFor(() => expect(onReplaced).toHaveBeenCalledWith(next, ["NEW"]));
  expect(api.createPack).toHaveBeenCalledWith(["NEW"], undefined);
});

test("the sheet is reported once per pack, and the choice carries the stage and whether a note was typed, never the note", async () => {
  vi.mocked(api.getPack).mockResolvedValue(pack({ status: "merging", files: [ok("f1")] }));
  show(pack());
  await act(() => vi.advanceTimersByTimeAsync(1600));
  expect(vi.mocked(track).mock.calls.filter(c => c[0] === "pack_sheet_shown")).toEqual([["pack_sheet_shown", { pack_id: "p1", stage: "reading" }]]);
  fireEvent.change(screen.getByLabelText(copy.packNoteLabel), { target: { value: "bí mật" } });
  fireEvent.click(screen.getByRole("button", { name: copy.packReview }));
  const chosen = vi.mocked(track).mock.calls.find(c => c[0] === "pack_intent_chosen")!;
  expect(chosen[1]).toMatchObject({ pack_id: "p1", intent: "review", stage: "merging", has_note: true });
  expect(JSON.stringify(vi.mocked(track).mock.calls)).not.toContain("bí mật");
});
