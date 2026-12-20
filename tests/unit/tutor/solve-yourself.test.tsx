import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PetAnchorProvider } from "@/features/pet/components/PetAnchor";
import { BuildingSkeleton } from "@/features/tutor/components/work/BuildingSkeleton";
import { createWorkspace } from "@/features/tutor/hooks/useWorkspace";
import type { Preview, TurnEvent } from "@/shared/api/api";
import { check, plans } from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";
import { fixtures } from "@/features/tutor/workspace/fixtures";
import type { BlockCtx } from "@/features/tutor/workspace/types";
import type { Block, StudentWork, Workspace, WorkspaceDoc } from "@/shared/api/types";
import { WorkspaceView } from "@/features/tutor/workspace/WorkspaceView";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const doc = fixtures["solve-self.json"];
const steps = doc.blocks[1] as Extract<Block, { type: "steps" }>;
const goal = (i: number) => steps.scaffold![i].goal!;
const right = (i: number) => String(steps.scaffold![i].plan_options!.indexOf(goal(i)));
const plain: WorkspaceDoc = { ...doc, blocks: [doc.blocks[0], { ...steps, scaffold: steps.scaffold!.map((it) => ({ ...it, plan_options: null })) }] };

function setup(state?: StudentWork, source = doc) {
  const w: Workspace = { id: "w", doc: source, ...(state && { state, restored: true }) };
  const ctx: BlockCtx = {
    workspaceId: "w", phase: "solve", report: vi.fn(), overrides: {}, hintCount: 0, onSolved: vi.fn(), help: null,
    check: vi.fn(async (_id, _answer, _previous, item) => ({ ok: true, state: "ok" as const, done: item === 3 })),
    checkPlan: vi.fn(async (_id, item, answer) => answer === right(item)
      ? { ok: true, state: "ok" as const, done: false }
      : { ok: false, state: "review" as const, done: false, message: "Chưa có ẩn." }),
    hint: vi.fn(async () => "stored hint"),
    saveBlock: vi.fn(),
    setSolveMode: vi.fn(),
  };
  const view = () => <PetAnchorProvider>
    <WorkspaceView tabs={[{ ...w, phase: "solve" }]} activeId="w" onActive={vi.fn()} makeCtx={() => ctx} />
  </PetAnchorProvider>;
  const { container, rerender } = render(view());
  return { ctx, container, rerender: () => rerender(view()) };
}
const button = (name: string) => screen.getByRole("button", { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) });
const group = () => document.querySelector<HTMLElement>('[role="group"]')!;
const planButton = (index: string | number) => group().querySelectorAll("button")[Number(index)] as HTMLButtonElement;
const wrongOf = (i: number) => right(i) === "0" ? 1 : 0;
const answerPlan = async (index: string | number, calls: number, ctx: BlockCtx) => {
  await waitFor(() => expect(planButton(index).disabled).toBe(false));
  fireEvent.click(planButton(index));
  await waitFor(() => expect(ctx.checkPlan).toHaveBeenCalledTimes(calls));
};
const types = (ctx: BlockCtx) => vi.mocked(ctx.report).mock.calls.map(([type]) => type);
const choose = (name: string) => fireEvent.click(button(name));

test("a first open asks how to solve; the problem stays and the steps and help bar wait", () => {
  const { ctx } = setup();
  expect(screen.getByText(copy.solveChoiceTitle)).toBeTruthy();
  expect(screen.getByText(/ca nô tuần tra đi ngược dòng/i)).toBeTruthy();
  expect(screen.queryByText(steps.scaffold![0].kind === "choice" ? steps.scaffold![0].prompt : "")).toBeNull();
  expect(screen.queryByRole("button", { name: copy.hint })).toBeNull();
  expect(screen.queryByLabelText(copy.stepProgress(1, 4))).toBeNull();
  expect(ctx.report).not.toHaveBeenCalled();
});

test("Tự giải stores the choice and asks for the plan with the goal hidden", () => {
  const { ctx, container } = setup();
  choose(copy.solveSelf);
  expect(ctx.setSolveMode).toHaveBeenCalledWith("self");
  expect(ctx.report).toHaveBeenCalledWith("solve_mode_chosen", { mode: "self" });
  expect(screen.getByText(copy.planPrompt)).toBeTruthy();
  expect(group().querySelectorAll("button")).toHaveLength(3);
  expect(screen.queryByText("Nên gọi ẩn là gì?")).toBeNull();
  expect(container.querySelector("[data-pet-anchor] > p")).toBeNull(); // no goal line
  expect(screen.queryByRole("button", { name: copy.explainStep })).toBeNull(); // it would give the step away
  expect(screen.getByRole("button", { name: copy.otherWay })).toBeTruthy();
});

test("Giải có hướng dẫn is today's Solve mode", () => {
  const { ctx } = setup();
  choose(copy.solveGuided);
  expect(ctx.setSolveMode).toHaveBeenCalledWith("guided");
  expect(screen.getByText("Nên gọi ẩn là gì?")).toBeTruthy();
  expect(screen.getByText(goal(0))).toBeTruthy();
  expect(screen.queryByRole("button", { name: copy.needGuide })).toBeNull();
});

test("no card for a doc without plan questions, or once work exists", () => {
  setup(undefined, plain);
  expect(screen.queryByText(copy.solveChoiceTitle)).toBeNull();
  cleanup();
  setup({ blocks: { s1: { type: "steps", done: false, free: false, entries: [{ text: "x", state: "ok", item: 0 }] } } });
  expect(screen.queryByText(copy.solveChoiceTitle)).toBeNull();
});

test("a right plan answer shows the goal and the step under it", async () => {
  const { ctx } = setup();
  choose(copy.solveSelf);
  await answerPlan(right(0), 1, ctx);
  await screen.findByText("Nên gọi ẩn là gì?");
  expect(screen.getByText(goal(0))).toBeTruthy();
  expect(ctx.checkPlan).toHaveBeenCalledWith("s1", 0, right(0));
  expect(ctx.report).toHaveBeenCalledWith("plan_checked", { block_id: "s1", item: 0, ok: true, retried: false });
  expect(ctx.saveBlock).toHaveBeenLastCalledWith("s1", { type: "steps", entries: [], done: false, free: false, plan: { item: 0, revealed: false } });
  expect(ctx.check).not.toHaveBeenCalled();
});

test("a wrong answer gives its reason; the second reveals the step and counts as helped", async () => {
  const { ctx } = setup();
  choose(copy.solveSelf);
  await answerPlan(wrongOf(0), 1, ctx);
  expect(await screen.findByText("Chưa có ẩn.")).toBeTruthy();
  expect(screen.getByText(copy.planPrompt)).toBeTruthy();
  expect(types(ctx)).not.toContain("plan_revealed");
  await answerPlan(wrongOf(0), 2, ctx);
  await screen.findByText("Nên gọi ẩn là gì?");
  expect(ctx.report).toHaveBeenCalledWith("plan_checked", { block_id: "s1", item: 0, ok: false, retried: true });
  expect(ctx.report).toHaveBeenCalledWith("plan_revealed", { block_id: "s1", item: 0 });
  expect(screen.queryByText("Chưa có ẩn.")).toBeNull();
  fireEvent.click(planButton(0)); // now the item itself
  await waitFor(() => expect(ctx.saveBlock).toHaveBeenLastCalledWith("s1", expect.objectContaining({
    entries: [expect.objectContaining({ item: 0, state: "ok", plan_revealed: true })],
  })));
  await screen.findByText(copy.planPrompt); // item 1 asks again
});

test("a finished problem with a revealed plan reports helped", async () => {
  const entries = [0, 1, 2].map((item) => ({ text: `line ${item}`, item, state: "ok" as const, tries: 1, hint: 0, ...(item === 1 && { plan_revealed: true }) }));
  const { ctx } = setup({ solve_mode: "self", blocks: { s1: { type: "steps", done: false, free: false, entries, plan: { item: 3, revealed: false } } } });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "22" } });
  fireEvent.submit(screen.getByRole("textbox").closest("form")!);
  await waitFor(() => expect(ctx.report).toHaveBeenCalledWith("task_completed", expect.objectContaining({ helped: true, max_hint: 0 })));
});

test("a hint on a plan question asks the tutor twice, then reveals the step itself", () => {
  const { ctx } = setup();
  choose(copy.solveSelf);
  const hint = () => fireEvent.click(screen.getByRole("button", { name: copy.hint }));
  hint();
  hint();
  expect(ctx.report).toHaveBeenCalledWith("help_requested", { block_id: "s1", level: 1, plan: true });
  expect(ctx.report).toHaveBeenCalledWith("help_requested", { block_id: "s1", level: 2, plan: true });
  expect(screen.getByText(copy.planPrompt)).toBeTruthy();
  hint();
  expect(ctx.report).toHaveBeenCalledWith("help_requested", { block_id: "s1", level: 3, plan: true, shown: true, text: goal(0) });
  expect(screen.getByText("Nên gọi ẩn là gì?")).toBeTruthy();
  expect(ctx.hint).not.toHaveBeenCalled();
  expect(types(ctx)).not.toContain("plan_revealed");
  hint(); // the step's own hint ladder starts at 1
  expect(ctx.hint).toHaveBeenCalledWith("s1", 0, 1);
});

test("Cần hướng dẫn switches the tab to guided for good", () => {
  const { ctx } = setup();
  choose(copy.solveSelf);
  choose(copy.needGuide);
  expect(ctx.setSolveMode).toHaveBeenLastCalledWith("guided");
  expect(ctx.report).toHaveBeenCalledWith("solve_mode_switched", { block_id: "s1", at_item: 0 });
  expect(screen.getByText("Nên gọi ẩn là gì?")).toBeTruthy();
  expect(screen.queryByRole("button", { name: copy.needGuide })).toBeNull();
});

test("an item with no plan question works as in guided mode, with the link kept", () => {
  const entries = [0, 1].map((item) => ({ text: `line ${item}`, item, state: "ok" as const }));
  setup({ solve_mode: "self", blocks: { s1: { type: "steps", done: false, free: false, entries } } });
  expect(screen.getByText("Vì sao lập phương trình từ thời gian?")).toBeTruthy();
  expect(screen.getByRole("button", { name: copy.needGuide })).toBeTruthy();
});

test("a reload keeps a passed plan and an answered-but-wrong step open", () => {
  setup({ solve_mode: "self", blocks: { s1: { type: "steps", done: false, free: false, entries: [], plan: { item: 0, revealed: false } } } });
  expect(screen.getByText("Nên gọi ẩn là gì?")).toBeTruthy();
  cleanup();
  setup({ solve_mode: "self", blocks: { s1: { type: "steps", done: false, free: false, entries: [{ text: "no", state: "review", item: 0 }] } } });
  expect(screen.getByText("Nên gọi ẩn là gì?")).toBeTruthy();
});

test("the preview shows the choice in place of the steps", () => {
  const preview: Preview = { phase: "solve", title: doc.title, blocks: [doc.blocks[0] as Extract<Block, { type: "problem" }>, { ...steps, pending: true }] };
  const options = () => container.querySelector('[role="group"]:not([data-solve-choice])');
  const onMode = vi.fn();
  const { rerender, container } = render(<BuildingSkeleton preview={preview} mode={null} onMode={onMode} />);
  expect(options()).toBeNull();
  choose(copy.solveSelf);
  expect(onMode).toHaveBeenCalledWith("self");
  rerender(<BuildingSkeleton preview={preview} mode="self" onMode={onMode} />);
  expect(screen.queryByText(copy.solveChoiceTitle)).toBeNull();
  expect(options()).toBeNull();
  expect(screen.queryByText("Nên gọi ẩn là gì?")).toBeNull();
  rerender(<BuildingSkeleton preview={preview} mode="guided" onMode={onMode} />);
  expect(screen.getByText("Nên gọi ẩn là gì?")).toBeTruthy();
});

// --- the roadmap names a stage only once the student has reached it ---

const names = copy.roadmaps.motion_current;
// What the open roadmap says, one entry per stage: the stage number, with its name only if shown.
const roadmap = (container: HTMLElement) => {
  const toggle = container.querySelector<HTMLButtonElement>('button[class*="progressToggle"]')!;
  if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
  const list = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  return { header: toggle.textContent, nodes: [...list.children].map((node) => node.textContent), current: list.querySelector('[aria-current="step"]')?.textContent };
};
const entry = (item: number) => ({ text: `line ${item}`, item, state: "ok" as const });

test("a plan question shows stage numbers only, then names the stage once it is answered", async () => {
  const { ctx, container } = setup();
  choose(copy.solveSelf);
  expect(roadmap(container)).toEqual({ header: `${copy.approach}: ${copy.roadmapStep(1)}`, nodes: ["1", "2", "3", "4", "5", "6"], current: "1" });
  for (const name of names) expect(container.textContent).not.toContain(name);
  await answerPlan(right(0), 1, ctx);
  await screen.findByText("Nên gọi ẩn là gì?");
  expect(roadmap(container).header).toBe(`${copy.approach}: ${names[0]}`);
  expect(roadmap(container).nodes).toEqual([`1${names[0]}`, "2", "3", "4", "5", "6"]);
});

test("a later plan question keeps passed names and hides the rest, skipped stages included", () => {
  const { container } = setup({ solve_mode: "self", blocks: { s1: { type: "steps", done: false, free: false, entries: [entry(0)] } } });
  // item 1 sits on stage 3 of the strip; stage 2 has no item of its own and would name the next move
  expect(roadmap(container)).toEqual({ header: `${copy.approach}: ${copy.roadmapStep(3)}`, nodes: [`✓${names[0]}`, "2", "3", "4", "5", "6"], current: "3" });
});

test("guided mode names every stage, from the start or after switching", () => {
  const { container } = setup();
  choose(copy.solveSelf);
  choose(copy.needGuide);
  expect(roadmap(container).nodes).toEqual(names.map((name, i) => `${i + 1}${name}`));
  expect(roadmap(container).header).toBe(`${copy.approach}: ${names[0]}`);
});

// --- a wrong plan pick is marked like a wrong pick on a step ---

const marked = (container: HTMLElement) => [...container.querySelectorAll('li[class*="lineReview"]')].map((li) => li.textContent);
const optionText = (index: number) => planButton(index).querySelector('[data-sel="option"]')!.textContent!;

test("a wrong plan pick is shown with the review mark and cleared by the right one", async () => {
  const { ctx, container } = setup();
  choose(copy.solveSelf);
  const picked = optionText(wrongOf(0));
  await answerPlan(wrongOf(0), 1, ctx);
  await waitFor(() => expect(marked(container)).toEqual([`${copy.pickedAnswer} ${picked}${copy.stateReview}`]));
  expect(planButton(0).disabled).toBe(false); // the same retry: pick again
  expect(ctx.saveBlock).not.toHaveBeenCalled(); // it is no line of work
  await answerPlan(right(0), 2, ctx);
  await screen.findByText("Nên gọi ẩn là gì?");
  expect(marked(container)).toEqual([]);
});

test("the mark goes when the second wrong pick reveals the step, or on switching to guided", async () => {
  const { ctx, container } = setup();
  choose(copy.solveSelf);
  await answerPlan(wrongOf(0), 1, ctx);
  await waitFor(() => expect(marked(container)).toHaveLength(1));
  await answerPlan(wrongOf(0), 2, ctx);
  await screen.findByText("Nên gọi ẩn là gì?");
  expect(marked(container)).toEqual([]);
  cleanup();
  const again = setup();
  choose(copy.solveSelf);
  await answerPlan(wrongOf(0), 1, again.ctx);
  await waitFor(() => expect(marked(again.container)).toHaveLength(1));
  choose(copy.needGuide);
  expect(marked(again.container)).toEqual([]);
});

// --- the controller: the preview's choice, saving and reset ---

function controller(events: TurnEvent[], state?: StudentWork, tabs: Workspace[] = []) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const api = {
    createGuest: vi.fn().mockResolvedValue({ guestId: "g", created: false }),
    currentSession: vi.fn().mockResolvedValue({ sessionId: "s", messages: [], html: null, tabs: tabs.map((w) => ({ ...w, phase: "solve", state })), activeId: tabs[0]?.id ?? null }),
    createSession: vi.fn().mockResolvedValue({ sessionId: "s" }), endSession: vi.fn(), turnStatus: vi.fn(), check: vi.fn(), setActiveWorkspace: vi.fn(),
    turn: vi.fn(async (_id: string, _message: unknown, _onDelta: unknown, onEvent: (e: TurnEvent) => void) => {
      if (api.turn.mock.calls.length > 1) return { turnId: "t2", stopReason: "end_turn" };
      onEvent(events[0]);
      await gate;
      for (const e of events.slice(1)) onEvent(e);
      return { turnId: "t", stopReason: "end_turn" };
    }),
    putWorkspaceState: vi.fn().mockResolvedValue(undefined),
  };
  const ws = createWorkspace({ api: api as never, track: vi.fn(), readPhoto: vi.fn() });
  ws.init();
  return { ws, api, release };
}

const partial: TurnEvent = { event: "workspace_partial", phase: "solve", title: null, blocks: [doc.blocks[0] as Extract<Block, { type: "problem" }>] };
const built = (source: WorkspaceDoc): TurnEvent => ({ event: "workspace", workspaceId: "w1", phase: "solve", doc: source });

test.each([["with plan questions", doc, "self"], ["without them", plain, "guided"]])(
  "a choice made in the preview lands on the built tab (%s)", async (_name, source, stored) => {
    vi.useFakeTimers();
    const { ws, api, release } = controller([partial, built(source)]);
    await vi.advanceTimersByTimeAsync(0);
    ws.actions.setInput("Giải bài ca nô");
    void ws.actions.submit();
    await vi.advanceTimersByTimeAsync(0);
    ws.actions.choosePreviewMode("self");
    expect(ws.getState().previewMode).toBe("self");
    release();
    await vi.advanceTimersByTimeAsync(5000);
    expect(ws.getState().tabs[0].state?.solve_mode).toBe(stored);
    expect(ws.getState().previewMode).toBeNull();
    expect(api.putWorkspaceState).toHaveBeenCalledWith("w1", expect.objectContaining({ solve_mode: stored }));
    const sent = api.turn.mock.calls.map(([, message]) => String((message as { content: string }).content)).join("\n");
    expect(sent).toContain('"solve_mode_chosen"');
    expect(sent).toContain('"mode":"self"');
  });

test("the mode is saved at once and a reset keeps it", async () => {
  vi.useFakeTimers();
  const { ws, api } = controller([partial], undefined, [{ id: "w1", doc }]);
  await vi.advanceTimersByTimeAsync(0);
  ws.actions.setSolveMode("w1", "self");
  await vi.advanceTimersByTimeAsync(0);
  expect(api.putWorkspaceState).toHaveBeenLastCalledWith("w1", expect.objectContaining({ solve_mode: "self" }));
  ws.actions.saveBlock("w1", "s1", { type: "steps", entries: [], done: false, free: false, plan: { item: 0, revealed: false } });
  ws.actions.resetWorkspace("w1");
  await vi.advanceTimersByTimeAsync(0);
  expect(ws.getState().tabs[0].state).toEqual({ solve_mode: "self" });
});

test("checkPlan sends plan: true to the check route", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, state: "ok", done: false })));
  vi.stubGlobal("fetch", fetch);
  await check("s", { workspaceId: "w1", blockId: "s1", answer: "1", previous: [], item: 0, plan: true });
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ workspace_id: "w1", block_id: "s1", answer: "1", previous: [], item: 0, plan: true });
});

// --- questions written when "Tự giải" is picked ---

// The doc as a build leaves it: gated items carry [] until the questions are written.
const unwritten: WorkspaceDoc = { ...doc, blocks: [doc.blocks[0], { ...steps, scaffold: steps.scaffold!.map((it) => ({ ...it, plan_options: it.plan_options ? [] : it.plan_options })) }] };

// Questions the server could not write come back null.
const nulled: WorkspaceDoc = plain;

type Opts = { state?: StudentWork; busy?: boolean; hidden?: boolean; source?: WorkspaceDoc; loadPlans?: () => Promise<void> };
function open({ state, busy = false, hidden = false, source = unwritten, loadPlans = vi.fn(() => new Promise<void>(() => {})) }: Opts = {}) {
  const ctx: BlockCtx = { workspaceId: "w", phase: "solve", report: vi.fn(), overrides: {}, hintCount: 0, onSolved: vi.fn(), help: null,
    check: vi.fn(), saveBlock: vi.fn(), setSolveMode: vi.fn(), loadPlans };
  const view = (next: { doc?: WorkspaceDoc; busy?: boolean; hidden?: boolean }) => {
    const w: Workspace = { id: "w", doc: next.doc ?? source, ...(state && { state, restored: true }) };
    const tabs = [{ ...w, phase: "solve" as const }, { id: "other", doc: { ...doc, blocks: [] }, phase: "learn" as const }];
    return <PetAnchorProvider>
      <WorkspaceView tabs={tabs} activeId={next.hidden ?? hidden ? "other" : "w"} onActive={vi.fn()} makeCtx={() => ctx} busy={next.busy ?? busy} />
    </PetAnchorProvider>;
  };
  const { rerender } = render(view({}));
  return { ctx, loadPlans, show: (next: Parameters<typeof view>[0]) => rerender(view(next)) };
}
const choiceShown = () => !!document.querySelector("[data-solve-choice]");
const preparingShown = () => !!document.querySelector("[data-plans-preparing]");

test("questions that are not written yet still make it ask how to solve", () => {
  open();
  expect(screen.getByText(copy.solveChoiceTitle)).toBeTruthy();
});

test("the questions are asked for once the choice is on screen, not at the pick", () => {
  const { loadPlans, show } = open();
  expect(loadPlans).toHaveBeenCalledTimes(1);
  show({ busy: true }); show({ busy: false }); // a rerender never asks again
  expect(loadPlans).toHaveBeenCalledTimes(1);
  expect(choiceShown()).toBe(true);
});

test("nothing is asked while the build turn runs, then it is, once", () => {
  const { loadPlans, show } = open({ busy: true });
  expect(loadPlans).not.toHaveBeenCalled();
  show({ busy: false });
  expect(loadPlans).toHaveBeenCalledTimes(1);
});

test("nothing is asked while the workspace tab is not the shown one", () => {
  const { loadPlans, show } = open({ hidden: true });
  expect(loadPlans).not.toHaveBeenCalled();
  show({ hidden: false });
  expect(loadPlans).toHaveBeenCalledTimes(1);
});

test("nothing is asked while the browser tab is hidden", () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const { loadPlans } = open();
  expect(loadPlans).not.toHaveBeenCalled();
  visibility.mockReturnValue("visible");
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(loadPlans).toHaveBeenCalledTimes(1);
  visibility.mockRestore();
});

test("questions that are already written are not asked for again", () => {
  const { loadPlans } = open({ source: doc });
  expect(loadPlans).not.toHaveBeenCalled();
});

test("the choice stays when the written questions come back null", () => {
  const { show } = open();
  show({ doc: nulled });
  expect(choiceShown()).toBe(true);
  expect(screen.queryByText("Nên gọi ẩn là gì?")).toBeNull();
});

test("the choice stays and the questions appear when they come back written", () => {
  const { show } = open();
  show({ doc });
  expect(choiceShown()).toBe(true);
  choose(copy.solveSelf);
  expect(screen.getByText(copy.planPrompt)).toBeTruthy();
  expect(preparingShown()).toBe(false);
});

test("Tự giải before the questions are ready keeps preparing, never the step, then asks the first question", () => {
  const { show } = open();
  choose(copy.solveSelf);
  expect(screen.getByText(copy.planPreparing)).toBeTruthy();
  expect(screen.queryByText("Nên gọi ẩn là gì?")).toBeNull();
  // The wait is over ten seconds: a spinner and three option-shaped bones, so the page does not look stuck.
  const card = document.querySelector("[data-plans-preparing]")!;
  expect(card.querySelector("p[role=status] svg")).toBeTruthy();
  expect(card.querySelectorAll("span[aria-hidden=true]")).toHaveLength(3);
  // No help bar while waiting: a hint or "explain this step" would give the step away before its question.
  expect(screen.queryByRole("button", { name: copy.hint })).toBeNull();
  expect(screen.queryByRole("button", { name: copy.explainStep })).toBeNull();
  show({ doc });
  expect(screen.getByText(copy.planPrompt)).toBeTruthy();
  expect(screen.queryByText("Nên gọi ẩn là gì?")).toBeNull();
  expect(screen.queryByText(copy.planNone)).toBeNull();
});

test("Tự giải before the load, and none could be written: guided, with the one-line note", () => {
  const { ctx, show } = open();
  choose(copy.solveSelf);
  show({ doc: nulled });
  expect(screen.getByText(copy.planNone)).toBeTruthy();
  expect(screen.getByText("Nên gọi ẩn là gì?")).toBeTruthy();
  expect(ctx.setSolveMode).toHaveBeenCalledWith("guided");
  expect(preparingShown()).toBe(false);
});

test("Tự giải after the load came back null: guided at once, with the note", () => {
  const { ctx, show } = open();
  show({ doc: nulled });
  choose(copy.solveSelf);
  expect(screen.getByText(copy.planNone)).toBeTruthy();
  expect(screen.getByText("Nên gọi ẩn là gì?")).toBeTruthy();
  expect(ctx.setSolveMode).toHaveBeenCalledWith("guided");
  expect(ctx.report).toHaveBeenCalledWith("solve_mode_chosen", { mode: "self" });
  expect(screen.queryByRole("button", { name: copy.needGuide })).toBeNull();
});

test("a failed prefetch is silent, and picking Tự giải tries once more", async () => {
  const loadPlans = vi.fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error("503"))
    .mockImplementation(() => new Promise<void>(() => {}));
  open({ loadPlans });
  await waitFor(() => expect(loadPlans).toHaveBeenCalledTimes(1));
  expect(choiceShown()).toBe(true);
  expect(screen.queryByText(copy.planNone)).toBeNull();
  choose(copy.solveSelf);
  expect(loadPlans).toHaveBeenCalledTimes(2);
  expect(screen.getByText(copy.planPreparing)).toBeTruthy();
});

test("guided never needs the questions", () => {
  const { loadPlans } = open();
  vi.mocked(loadPlans).mockClear();
  choose(copy.solveGuided);
  expect(loadPlans).not.toHaveBeenCalled();
  expect(screen.getByText("Nên gọi ẩn là gì?")).toBeTruthy();
  expect(screen.queryByText(copy.planNone)).toBeNull();
});

test("they are asked for only once the turn that built the doc has ended", () => {
  const { loadPlans, show } = open({ state: { solve_mode: "self" }, busy: true });
  expect(loadPlans).not.toHaveBeenCalled();
  expect(screen.getByText(copy.planPreparing)).toBeTruthy();
  show({ busy: false });
  expect(loadPlans).toHaveBeenCalledTimes(1);
});

test("a failed load after the pick runs as guided, with the note", async () => {
  const { ctx } = open({ state: { solve_mode: "self" }, loadPlans: vi.fn(() => Promise.reject(new Error("503"))) });
  await waitFor(() => expect(screen.getByText("Nên gọi ẩn là gì?")).toBeTruthy());
  expect(ctx.setSolveMode).toHaveBeenCalledWith("guided");
  expect(screen.getByText(copy.planNone)).toBeTruthy();
});

test("loading puts the written questions on the tab, asking the server once", async () => {
  const { ws, api } = controller([partial], undefined, [{ id: "w1", doc: unwritten }]);
  const plans = vi.fn(async () => doc);
  Object.assign(api, { plans });
  await waitFor(() => expect(ws.getState().tabs).toHaveLength(1));
  await Promise.all([ws.actions.loadPlans("w1"), ws.actions.loadPlans("w1")]);
  expect(plans).toHaveBeenCalledTimes(1);
  expect(plans).toHaveBeenCalledWith(expect.any(String), "w1");
  const block = ws.getState().tabs[0].doc.blocks[1] as Extract<Block, { type: "steps" }>;
  expect(block.scaffold![0].plan_options).toEqual(steps.scaffold![0].plan_options);
});

test("plans posts to the plans route", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ doc })));
  vi.stubGlobal("fetch", fetch);
  await expect(plans("s", "w1")).resolves.toEqual(doc);
  expect(fetch.mock.calls[0][0]).toBe("/api/sessions/s/plans");
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ workspace_id: "w1" });
});

// --- a check that timed out gave no verdict ---

function guidedFirstPick(response: Partial<Awaited<ReturnType<BlockCtx["check"]>>>) {
  const made = setup();
  if (response.timed_out) made.ctx.awaitingJudge = () => true; // the store holds the line until its master turn ends
  vi.mocked(made.ctx.check).mockResolvedValueOnce({ ok: false, state: "review", done: false, ...response });
  choose(copy.solveGuided);
  fireEvent.click(group().querySelectorAll("button")[0]);
  return made;
}
const lineChecked = (ctx: BlockCtx) => vi.mocked(ctx.report).mock.calls.filter(([type]) => type === "line_checked").map(([, data]) => data);

test("a timed-out check shows still checking, not the wrong-answer state, and is not counted as wrong", async () => {
  const { ctx } = guidedFirstPick({ timed_out: true });
  await waitFor(() => expect(screen.getByText(copy.stateChecking)).toBeTruthy());
  expect(screen.queryByText(copy.stateReview)).toBeNull();
  expect(lineChecked(ctx)).toEqual([expect.objectContaining({ ok: false, state: "review", timed_out: true })]);
  // Saved like any review, so WorkspaceView reads the same position as Steps; it carries no try count and no wrong answer.
  const timed = vi.mocked(ctx.saveBlock!).mock.calls[0][1] as Extract<NonNullable<StudentWork["blocks"]>[string], { type: "steps" }>;
  expect(timed.entries[0]).toMatchObject({ state: "review", timed_out: true });
  expect(timed.entries[0].tries).toBeUndefined();
  expect(timed.entries[0].wrong).toBeUndefined();
  // The next try is the line's first: the timed-out one counted for nothing.
  vi.mocked(ctx.check).mockResolvedValueOnce({ ok: true, state: "ok", done: false });
  await waitFor(() => expect(group().querySelectorAll("button")[0].hasAttribute("disabled")).toBe(false));
  fireEvent.click(group().querySelectorAll("button")[0]);
  await waitFor(() => expect(ctx.saveBlock).toHaveBeenCalledTimes(2));
  const entry = (vi.mocked(ctx.saveBlock!).mock.calls[1][1] as Extract<NonNullable<StudentWork["blocks"]>[string], { type: "steps" }>).entries[0];
  expect(entry).toMatchObject({ state: "ok", tries: 1 });
  expect(entry.wrong).toBeUndefined();
  expect(lineChecked(ctx)[1]).toMatchObject({ ok: true, retried: false });
  expect(lineChecked(ctx)[1]).not.toHaveProperty("timed_out");
  expect(screen.queryByText(copy.stateChecking)).toBeNull();
});

test("a real wrong check after a timeout replaces the entry without the flag", async () => {
  const { ctx } = guidedFirstPick({ timed_out: true });
  await waitFor(() => expect(ctx.saveBlock).toHaveBeenCalledTimes(1));
  vi.mocked(ctx.check).mockResolvedValueOnce({ ok: false, state: "review", done: false });
  await waitFor(() => expect(group().querySelectorAll("button")[0].hasAttribute("disabled")).toBe(false));
  fireEvent.click(group().querySelectorAll("button")[1]);
  await waitFor(() => expect(ctx.saveBlock).toHaveBeenCalledTimes(2));
  const entries = (vi.mocked(ctx.saveBlock!).mock.calls[1][1] as Extract<NonNullable<StudentWork["blocks"]>[string], { type: "steps" }>).entries;
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ state: "review" });
  expect(entries[0]).not.toHaveProperty("timed_out");
});

test("a master verdict replaces still checking", async () => {
  const { ctx, rerender } = guidedFirstPick({ timed_out: true });
  await waitFor(() => expect(screen.getByText(copy.stateChecking)).toBeTruthy());
  ctx.overrides = { [steps.id]: { 1: "review" } };
  rerender();
  expect(screen.queryByText(copy.stateChecking)).toBeNull();
  expect(screen.getByText(copy.stateReview)).toBeTruthy();
});

test("without timed_out a review is the wrong-answer state, as before", async () => {
  const { ctx } = guidedFirstPick({});
  await waitFor(() => expect(screen.getByText(copy.stateReview)).toBeTruthy());
  expect(screen.queryByText(copy.stateChecking)).toBeNull();
  expect(lineChecked(ctx)).toEqual([expect.not.objectContaining({ timed_out: true })]);
  expect(ctx.saveBlock).toHaveBeenCalled();
});

test("a timed-out check leaves the pet's verdict alone", async () => {
  vi.useFakeTimers();
  const { ws, api } = controller([partial], undefined, [{ id: "w1", doc }]);
  await vi.advanceTimersByTimeAsync(0);
  api.check.mockResolvedValueOnce({ ok: false, state: "review", done: false, timed_out: true });
  await ws.actions.check("w1", "s1", "a", []);
  expect(ws.getState().verdict.state).toBeNull();
  api.check.mockResolvedValueOnce({ ok: false, state: "review", done: false });
  await ws.actions.check("w1", "s1", "a", []);
  expect(ws.getState().verdict.state).toBe("review");
});

// --- a timed-out line and the master's turn: WorkspaceView and Steps must agree on the position ---

const okEntry = (item: number) => ({ text: `line ${item}`, state: "ok" as const, answer: String(item), item });
const stepsState = (items: number): StudentWork => ({
  solve_mode: "guided",
  blocks: { [steps.id]: { type: "steps", entries: Array.from({ length: items }, (_, i) => okEntry(i)), done: false, free: false } },
});
const timedOut = { ok: false, state: "review" as const, done: false, timed_out: true };

// The store's part is faked: `awaiting` holds the lines whose master turn has not ended, `ctx.overrides` the master's marks.
function timedRun(items: number) {
  const awaiting = new Set<string>();
  const made = setup(stepsState(items));
  made.ctx.awaitingJudge = (blockId, line) => awaiting.has(`${blockId}:${line}`);
  vi.mocked(made.ctx.check).mockResolvedValueOnce(timedOut);
  return { ...made, await: (line: number) => { awaiting.add(`${steps.id}:${line}`); made.rerender(); }, settle: () => { awaiting.clear(); made.rerender(); } };
}
const completions = (ctx: BlockCtx) => vi.mocked(ctx.report).mock.calls.filter(([type]) => type === "task_completed");

test("last item times out and the master marks it ok: the problem completes once", async () => {
  const run = timedRun(3);
  fireEvent.change(document.querySelector("input")!, { target: { value: "5" } });
  fireEvent.click(button(copy.check));
  await waitFor(() => expect(run.ctx.check).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(lineChecked(run.ctx)).toHaveLength(1));
  run.await(4);
  expect(screen.getByText(copy.stateChecking)).toBeTruthy();
  expect(completions(run.ctx)).toHaveLength(0);
  run.ctx.overrides = { [steps.id]: { 4: "ok" } };
  run.rerender();
  expect(completions(run.ctx)).toEqual([["task_completed", expect.objectContaining({ via: "master" })]]);
  run.settle();
  expect(completions(run.ctx)).toHaveLength(1);
  expect(screen.queryByText(copy.stateChecking)).toBeNull();
});

test("a middle item times out and the master marks it ok: the next hint is for the next item", async () => {
  const run = timedRun(1);
  fireEvent.click(group().querySelectorAll("button")[0]);
  await waitFor(() => expect(lineChecked(run.ctx)).toHaveLength(1));
  run.await(2);
  run.ctx.overrides = { [steps.id]: { 2: "ok" } };
  run.rerender();
  fireEvent.click(screen.getByRole("button", { name: copy.hint }));
  await waitFor(() => expect(run.ctx.hint).toHaveBeenCalledWith(steps.id, 2, 1));
});

test("timed out and the turn ends with no mark: it shows the normal review, and the next try is still the first", async () => {
  const run = timedRun(0);
  fireEvent.click(group().querySelectorAll("button")[0]);
  await waitFor(() => expect(lineChecked(run.ctx)).toHaveLength(1));
  run.await(1);
  expect(screen.getByText(copy.stateChecking)).toBeTruthy();
  run.settle();
  expect(screen.queryByText(copy.stateChecking)).toBeNull();
  expect(screen.getByText(copy.stateReview)).toBeTruthy();
  vi.mocked(run.ctx.check).mockResolvedValueOnce({ ok: true, state: "ok", done: false });
  await waitFor(() => expect(group().querySelectorAll("button")[0].hasAttribute("disabled")).toBe(false));
  fireEvent.click(group().querySelectorAll("button")[0]);
  await waitFor(() => expect(lineChecked(run.ctx)).toHaveLength(2));
  expect(lineChecked(run.ctx)[1]).toMatchObject({ ok: true, retried: false });
  const saved = vi.mocked(run.ctx.saveBlock!).mock.calls.at(-1)![1] as Extract<NonNullable<StudentWork["blocks"]>[string], { type: "steps" }>;
  expect(saved.entries[0]).toMatchObject({ state: "ok", tries: 1 });
});

// The store: "still checking" lasts until the master turn that carried the line ends, however it ends.
function judged(turn: (onEvent: (e: TurnEvent) => void, gate: Promise<void>) => Promise<unknown>) {
  const made = controller([partial], undefined, [{ id: "w1", doc }]);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  made.api.turn.mockImplementation(async (_id: string, _message: unknown, _onDelta: unknown, onEvent: (e: TurnEvent) => void) => turn(onEvent, gate) as never);
  made.api.check.mockResolvedValue(timedOut);
  return { ...made, release };
}
const key = "w1:s1:1";
async function timeOutLine(ws: ReturnType<typeof controller>["ws"]) {
  await vi.advanceTimersByTimeAsync(0);
  await ws.actions.check("w1", "s1", "5", [], 3);
  ws.actions.report("line_checked", { block_id: "s1", line: 1, timed_out: true }, true, "w1");
}

test("the store keeps a timed-out line waiting while its turn runs, and stops when the turn ends with no mark", async () => {
  vi.useFakeTimers();
  const { ws, api, release } = judged(async (_onEvent, gate) => { await gate; return { turnId: "t", stopReason: "end_turn" }; });
  await timeOutLine(ws);
  expect(ws.getState().awaitingJudge).toEqual({ [key]: true });
  await vi.advanceTimersByTimeAsync(1000); // the batch flushes: the master turn starts and carries the line
  expect(api.turn).toHaveBeenCalledTimes(1);
  expect(ws.getState().awaitingJudge).toEqual({ [key]: true });
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(ws.getState().awaitingJudge).toEqual({});
  expect(ws.getState().overrides.w1).toEqual({});
});

test("the store stops waiting when the turn fails", async () => {
  vi.useFakeTimers();
  const { ws, api, release } = judged(async (_onEvent, gate) => { await gate; throw new Error("boom"); });
  await timeOutLine(ws);
  await vi.advanceTimersByTimeAsync(1000);
  expect(api.turn).toHaveBeenCalledTimes(1);
  expect(ws.getState().awaitingJudge).toEqual({ [key]: true });
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(ws.getState().awaitingJudge).toEqual({});
});

test("a turn that does not carry the line does not end the wait; a new check at the line does", async () => {
  vi.useFakeTimers();
  const { ws, api, release } = judged(async (_onEvent, gate) => { await gate; return { turnId: "t", stopReason: "end_turn" }; });
  await vi.advanceTimersByTimeAsync(0);
  ws.actions.setInput("hi");
  void ws.actions.submit(); // a typed turn is running when the check times out
  await vi.advanceTimersByTimeAsync(0);
  await ws.actions.check("w1", "s1", "5", [], 3);
  ws.actions.report("line_checked", { block_id: "s1", line: 1, timed_out: true }, true, "w1");
  release();
  await vi.advanceTimersByTimeAsync(0);
  expect(api.turn).toHaveBeenCalledTimes(1);
  expect(ws.getState().awaitingJudge).toEqual({ [key]: true });
  api.check.mockResolvedValueOnce({ ok: true, state: "ok", done: false });
  await ws.actions.check("w1", "s1", "6", [], 3);
  expect(ws.getState().awaitingJudge).toEqual({});
});

// --- the master completes the block without marking a timed-out line ---

const finishedWith = (last: Record<string, unknown>): StudentWork => ({
  ...stepsState(3),
  taskDone: [steps.id],
  blocks: { [steps.id]: { type: "steps", entries: [0, 1, 2].map(okEntry).concat([{ text: "v = 6", state: "review", answer: "6", item: 3, ...last } as never]), done: false, free: false } },
});

test("the master completes the block over a timed-out line: it shows accepted, and counts in the recap", () => {
  const { container } = setup(finishedWith({ timed_out: true }));
  expect(screen.queryByText(copy.stateReview)).toBeNull();
  expect(screen.queryByText(copy.stateChecking)).toBeNull();
  expect(container.querySelector('[class*="lineReview"]')).toBeNull();
  expect(screen.getAllByRole("img", { name: copy.stateOk })).toHaveLength(4);
  expect(screen.queryByText(/chưa làm/i)).toBeNull();
});

test("the master completes the block over a line the checker judged wrong: it stays review", () => {
  const { container } = setup(finishedWith({}));
  expect(screen.getAllByText(copy.stateReview)).toHaveLength(1);
  expect(container.querySelector('[class*="lineReview"]')).not.toBeNull();
  expect(screen.getAllByRole("img", { name: copy.stateOk })).toHaveLength(3);
  expect(screen.getAllByText(/chưa làm/i).length).toBeGreaterThan(0); // the recap does not count it either
});

// --- hints restart on each step (the ladder is per step; the problem-level facts stay) ---

const pressHint = async (ctx: BlockCtx, calls: number) => {
  fireEvent.click(screen.getByRole("button", { name: copy.hint }));
  await waitFor(() => expect(vi.mocked(ctx.hint!)).toHaveBeenCalledTimes(calls));
};
const helpLevels = (ctx: BlockCtx) => vi.mocked(ctx.report).mock.calls.filter(([type]) => type === "help_requested").map(([, data]) => (data as { level: number }).level);
// Four lines the checker has not accepted: the master's marks below move the student along them.
const reviewState = (): StudentWork => ({
  solve_mode: "guided",
  blocks: { [steps.id]: { type: "steps", entries: [0, 1, 2, 3].map((i) => ({ ...okEntry(i), state: "review" as const })), done: false, free: false } },
});
const moveOn = (run: ReturnType<typeof setup>, done: number) => {
  run.ctx.overrides = { [steps.id]: Object.fromEntries(Array.from({ length: done }, (_, i) => [i + 1, "ok" as const])) };
  run.rerender();
};

test("the hint level and the dots restart on a new step, and go 1, 2, 3 on the same one", async () => {
  const run = setup(reviewState());
  await pressHint(run.ctx, 1);
  await pressHint(run.ctx, 2);
  expect(screen.getByText(copy.hintLevel(2))).toBeTruthy();
  moveOn(run, 2); // two steps later
  expect(screen.getByText(copy.hintLevel(0))).toBeTruthy();
  await pressHint(run.ctx, 3);
  expect(run.ctx.hint).toHaveBeenLastCalledWith(steps.id, 2, 1); // not level 3: the first hint of this step
  expect(screen.getByText(copy.hintLevel(1))).toBeTruthy();
  await pressHint(run.ctx, 4);
  await pressHint(run.ctx, 5);
  await pressHint(run.ctx, 6);
  expect(vi.mocked(run.ctx.hint!).mock.calls.map((c) => c[2])).toEqual([1, 2, 1, 2, 3, 3]);
  expect(screen.getByText(copy.hintLevel(3))).toBeTruthy();
});

test("a hint the tutor answers with no stored text reports this step's level too", async () => {
  const run = setup(reviewState());
  vi.mocked(run.ctx.hint!).mockResolvedValue(null);
  await pressHint(run.ctx, 1);
  await pressHint(run.ctx, 2);
  moveOn(run, 2);
  await pressHint(run.ctx, 3);
  expect(helpLevels(run.ctx)).toEqual([1, 2, 1]);
});

test("a problem without a hint endpoint reports each step's own level", async () => {
  const run = setup(reviewState());
  run.ctx.hint = undefined;
  const press = () => fireEvent.click(screen.getByRole("button", { name: copy.hint }));
  press();
  press();
  press();
  moveOn(run, 1);
  press();
  expect(helpLevels(run.ctx)).toEqual([1, 2, 3, 1]);
});

test("going to Học kỹ hơn and back does not reset the step", async () => {
  const learn: Workspace = { id: "l", doc: { ...doc, blocks: [] } };
  const solve: Workspace = { id: "w", doc, state: reviewState(), restored: true };
  const ctx = setup(reviewState()).ctx;
  cleanup();
  const view = (activeId: string) => <PetAnchorProvider>
    <WorkspaceView tabs={[{ ...solve, phase: "solve" }, { ...learn, phase: "learn" }]} activeId={activeId} onActive={vi.fn()} makeCtx={(w) => ({ ...ctx, phase: w.id === "l" ? "learn" : "solve" })} />
  </PetAnchorProvider>;
  const { rerender } = render(view("w"));
  const press = () => fireEvent.click(screen.getAllByRole("button", { name: copy.hint })[0]);
  press();
  await waitFor(() => expect(ctx.hint).toHaveBeenCalledTimes(1));
  rerender(view("l"));
  rerender(view("w"));
  expect(screen.getAllByText(copy.hintLevel(1))[0]).toBeTruthy();
  press();
  await waitFor(() => expect(ctx.hint).toHaveBeenCalledTimes(2));
  expect(vi.mocked(ctx.hint!).mock.calls.map((c) => c[2])).toEqual([1, 2]);
});

test("the problem-level facts keep counting across steps: helped, the highest level, and the line's own hint count", async () => {
  const run = setup(stepsState(0));
  await pressHint(run.ctx, 1);
  await pressHint(run.ctx, 2);
  await pressHint(run.ctx, 3);
  fireEvent.click(group().querySelectorAll("button")[0]); // item 0, answered after three hints
  await waitFor(() => expect(run.ctx.saveBlock).toHaveBeenCalledWith(steps.id, expect.objectContaining({
    entries: [expect.objectContaining({ item: 0, state: "ok", hint: 3 })],
  })));
});

test("the problem-level facts: helped and the highest level used on any step", async () => {
  const run = setup(reviewState());
  await pressHint(run.ctx, 1);
  moveOn(run, 2);
  await pressHint(run.ctx, 2);
  await pressHint(run.ctx, 3);
  moveOn(run, 4);
  await waitFor(() => expect(run.ctx.report).toHaveBeenCalledWith("task_completed", expect.objectContaining({ helped: true, max_hint: 2 })));
});

test("a plan question keeps its own ladder, and its presses do not count against the step", async () => {
  const { ctx } = setup();
  choose(copy.solveSelf);
  const hint = () => fireEvent.click(screen.getByRole("button", { name: copy.hint }));
  hint();
  expect(screen.getByText(copy.hintLevel(1))).toBeTruthy();
  hint();
  hint(); // reveals the step
  expect(screen.getByText(copy.hintLevel(0))).toBeTruthy(); // the step's ladder starts at 0
  hint();
  expect(ctx.hint).toHaveBeenCalledWith("s1", 0, 1);
});
