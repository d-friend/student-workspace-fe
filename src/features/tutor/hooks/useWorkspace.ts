// The turn state machine: a port of the logic in public/index.html (turn, flush, claim, submit, restore,
// newProblem and the message listener). `createWorkspace` is plain TypeScript with no React, so there are
// no stale closures in the async callbacks; `useWorkspace` wraps it with useSyncExternalStore.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import * as realApi from "@/shared/api/api";
import { ApiError, TurnError, type Message, type Preview, type QueueItem, type SheetRef, type StartedVia, type TurnEvent } from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";
import {
  customFrames,
  eventMessage,
  shouldTrigger,
  studentView,
  userMessage,
  watching,
  workspaceEvents,
  withPhoto,
  type WorkspaceEvent,
} from "@/features/tutor/lib/frame";
import { isRestate, parse, type Parsed } from "@/features/tutor/lib/parse";
import { MAX_PHOTOS, readPhoto as realReadPhoto, takeHandoffPhotos, type PhotoResult } from "@/shared/lib/photo";
import { track as realTrack, type TrackEvents, type TrackFn } from "@/shared/lib/track";
import { matchQueued, type QueuedAnswer } from "@/features/tutor/workspace/queued";
import type { BlockCtx } from "@/features/tutor/workspace/types";
import type { CheckResponse, Phase, SavedBlockState, SolveMode, Workspace } from "@/shared/api/types";
import type { PackStart } from "@/features/packs/lib/pack";
import { hasPlans } from "@/features/tutor/workspace/solveMode";

// Read per call: copy follows the browser language, which is only known after the module loads.
const statusLabel = (stage: "planning" | "searching" | "reading" | "simulating") =>
  ({ planning: copy.statusPlanning, searching: copy.statusSearching, reading: copy.statusReading, simulating: copy.statusSimulating })[stage];

const UUID = /^[0-9a-f-]{36}$/i;
const QUEUE_POLL_MS = 5000;
const FLUSH_DELAY_MS = 800;
const AWAY_MS = 30 * 60_000; // Absence after which a returning student starts on a new problem.
const RECOVER_MS = 300_000; // how long to wait for a build that outlived its connection: the server counts a turn as running for 5 min (builds took 117-137 s)
const RECOVER_POLL_MS = 2000;
const RECOVER_MAX_FAILS = 5; // consecutive failed status checks (about 10 s offline) before the turn counts as lost
const MAX_PENDING = 20;

// `turn` numbers the exchanges (a typed message, or a batch of workspace events, and what comes back), so the pet
// bubble can show only the latest one.
export type Bubble =
  | { id: number; turn: number; kind: "student"; text: string; photos: string[]; failed: string | null }
  | {
      id: number;
      turn: number;
      kind: "agent";
      text: string;
      waiting: boolean;
      line: number | null;
      offer: boolean;
      restate: boolean;
      opts: string[] | null;
      ask: "how" | "why" | null;
    }
  | { id: number; turn: number; kind: "error" | "note"; text: string }
  | { id: number; turn: number; kind: "reset"; text: string; title: string | null }
  | { id: number; turn: number; kind: "workspace"; workspaceId: string | null; title: string | null; state: "building" | "ready" | "failed" };

type NewBubble = Bubble extends infer B ? (B extends Bubble ? Omit<B, "id" | "turn"> : never) : never;

// The same words, ignoring case, spacing and end punctuation.
const norm = (s: string) => s.toLowerCase().replace(/[\s.!?…]+/g, " ").trim();

export type Screen = "workspace" | "building" | "empty";

export type WorkspaceState = {
  ready: boolean;
  bubbles: Bubble[];
  busy: boolean;
  typedTurn: boolean;
  queued: boolean;
  input: string;
  photos: string[];
  html: string | null; // legacy iframe workspace, only when there are no structured workspaces
  sessionId: string | null;
  sheet: SheetRef | null;
  tabs: (Workspace & { phase: Phase })[];
  brokenTabs: Record<string, true>;
  activeId: string | null;
  resets: Record<string, number>;
  simulationVersions: Record<string, number>;
  simulationFailures: Record<string, boolean>;
  simulationPending: Record<string, boolean>;
  phase: Phase | null;
  // SSE line_state and task_done, by workspace id (block ids are unique per doc only).
  overrides: Record<string, BlockCtx["overrides"]>;
  taskDone: Record<string, string[]>;
  building: boolean;
  status: string | null; // the pet bubble's status label from the latest SSE status
  buildingPhase: Phase | null;
  queuedAnswer: QueuedAnswer | null;
  preview: Preview | null; // finished blocks and scaffold items, shown while the rest of the doc is written
  previewMode: SolveMode | null;
  buildFailed: boolean; // the planner failed and there is nothing to show
  screen: Screen;
  watching: boolean;
  restateChips: boolean;
  offerChips: boolean;
  optChips: string[] | null;
  askPending: boolean;
  optChipKind: "why" | "offer" | "answer";
  optChipSeed: number;
  hasMessages: boolean;
  newProblemCount: number; // bumps when the session is reset
  inputDisabled: boolean;
  sendDisabled: boolean;
  queue: QueueItem[]; // the other problems of a photographed page, in page order
  queueViewId: string | null; // a queued problem with no tab yet is on screen (building or failed)
  queueAnnouncement: string; // read once by screen readers when a build finishes
  verdict: { seq: number; state: "ok" | "review" | null; done: boolean }; // latest line verdict; seq never resets
  checking: number; // checks in flight
  // Lines whose check timed out, until the master turn that carried them has ended: `${workspaceId}:${blockId}:${line}`.
  awaitingJudge: Record<string, true>;
};

export type WorkspaceDeps = {
  api: Pick<typeof realApi, "createGuest" | "currentSession" | "createSession" | "endSession" | "turn" | "turnStatus" | "check" | "setActiveWorkspace"> & Partial<Pick<typeof realApi, "putWorkspaceState" | "openStarter" | "resumeSession" | "hint" | "plans" | "getQueue">>;
  track: TrackFn;
  readPhoto: (file: Blob) => Promise<PhotoResult>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

type Queued = { text: string; photos: string[]; bubbleId: number };
type Saved = NonNullable<Awaited<ReturnType<typeof realApi.currentSession>>>;

function describeError(e: unknown): { text: string; code: string; status?: number; sessionGone: boolean } {
  if (e instanceof ApiError) {
    const sessionGone = e.code === "session_ended" || e.code === "session_not_found" || e.status === 409;
    let text: string;
    if (sessionGone) text = copy.errEnded;
    else if (e.status === 413) text = copy.errTooLong;
    else if (e.status === 429) text = copy.errRateLimited(Math.max(1, Math.ceil((e.retryAfterS ?? 60) / 60)));
    else if (e.status === 503) text = copy.errBudget;
    else text = copy.errConnect();
    return { text, code: e.code, status: e.status, sessionGone };
  }
  if (e instanceof TurnError) return { text: copy.errConnect(), code: e.code, sessionGone: false };
  return { text: copy.errConnect(), code: "network", sessionGone: false };
}

export function createWorkspace(deps: WorkspaceDeps) {
  const { api, track, readPhoto } = deps;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // Set by the hook once the iframe and the composer exist.
  // reveal opens a closed drawer when the student needs to write (e.g. a correction).
  const dom = { frameWindow: (): Window | null => null, focusInput: ((): void => {}) as (reveal?: boolean) => void, reload: (): void => {} };

  let ready = false;
  let started = false;
  let detached = false; // the tree unmounted this workspace: it must not act on the page any more
  let nextId = 1;
  let turnNo = 0;
  let newProblems = 0;
  let messages: Message[] = [];
  let hiddenAt: number | null = null;
  let bubbles: Bubble[] = [];
  let busy = false;
  let starterInFlight = false;
  let typedTurn = false;
  let queued: Queued | null = null; // one typed message waiting for a workspace turn to end
  let pending: WorkspaceEvent[] = [];
  let handledGesture = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let input = "";
  let nextVia: StartedVia | undefined; // set by a handoff (?via=) for the session the next submit creates
  let nextProject: string | undefined; // set by a handoff (?project=) from a project page: the session the next submit creates is filed there
  let nextPack: string | undefined; // set by a handoff (?pack=) or startFromPack: the session the next submit creates carries that notes upload
  let sessionStarted: (() => void) | undefined; // startFromPack waits on it: called the moment a session is created
  let photos: string[] = [];
  let photoNoteId: number | null = null;
  let html: string | null = null;
  let tabs: WorkspaceState["tabs"] = [];
  const brokenEvents = new Map<string, WorkspaceEvent>();
  let activeId: string | null = null;
  let resets: WorkspaceState["resets"] = {};
  let simulationVersions: WorkspaceState["simulationVersions"] = {};
  let simulationFailures: WorkspaceState["simulationFailures"] = {};
  let simulationPending: WorkspaceState["simulationPending"] = {};
  const activePhase = () => tabs.find((w) => w.id === activeId)?.phase ?? null;
  let overrides: WorkspaceState["overrides"] = {};
  let taskDone: WorkspaceState["taskDone"] = {};
  let building = false;
  let status: string | null = null;
  let buildingPhase: Phase | null = null;
  let queuedAnswer: QueuedAnswer | null = null;
  let preview: Preview | null = null;
  let previewMode: SolveMode | null = null; // the solve choice made while the doc was still being written
  let buildFailed = false;
  let sessionId: string | null = null;
  let sheet: SheetRef | null = null;
  let epoch = 0; // Identifies the session view; abandoned turns must not write into its successor.
  // True once the server has confirmed the session (created, restored or used by a turn); events go out
  // without a session id until then.
  let sessionConfirmed = false;
  let restateClosedId: number | null = null;
  let offerClosedId: number | null = null;
  let optsClosedId: number | null = null;
  let checking = 0;
  let queue: QueueItem[] = [];
  let queueViewId: string | null = null;
  let queueAnnouncement = "";
  let queueTimer: ReturnType<typeof setTimeout> | undefined;
  // The queued problem the student asked for and when: timed until its tab is on screen.
  let wanted: { label: string; at: number } | null = null;
  let verdictSeq = 0;
  let verdicts: Record<string, WorkspaceState["verdict"]> = {};
  // A timed-out check gave no verdict; the master judges that line in the turn its line_checked rides on. Until that
  // turn ends (success, failure or stop) the line is "still checking"; after it, no mark means the normal review.
  let awaitingJudge: Record<string, true> = {};
  const claimedJudge = new Set<string>(); // the keys the running turn carries
  const dropAwaiting = (workspaceId?: string) => {
    awaitingJudge = workspaceId === undefined ? {} : Object.fromEntries(Object.entries(awaitingJudge).filter(([key]) => !key.startsWith(`${workspaceId}:`)));
    if (workspaceId === undefined) claimedJudge.clear();
  };

  const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const saveQueues = new Map<string, Promise<void>>();

  function sendState(id: string) {
    clearTimeout(saveTimers.get(id));
    saveTimers.delete(id);
    const tab = tabs.find((w) => w.id === id);
    if (!tab?.state || !api.putWorkspaceState) return;
    const state = tab.state;
    // Serialize writes to each workspace so a slower old request cannot overwrite newer work.
    const queued = (saveQueues.get(id) ?? Promise.resolve()).then(() => api.putWorkspaceState!(id, state)).catch(() => {});
    saveQueues.set(id, queued);
    void queued.finally(() => { if (saveQueues.get(id) === queued) saveQueues.delete(id); });
  }

  function scheduleSave(id: string) {
    const tab = tabs.find((w) => w.id === id);
    if (!tab) return;
    tabs = tabs.map((w) => w.id === id ? { ...w, state: {
      ...w.state, overrides: overrides[id] ?? {}, taskDone: taskDone[id] ?? [],
    } } : w);
    clearTimeout(saveTimers.get(id));
    saveTimers.set(id, setTimeout(() => sendState(id), FLUSH_DELAY_MS));
  }

  function flushSaves() {
    for (const id of saveTimers.keys()) sendState(id);
  }

  const sid = () => (sessionConfirmed ? sessionId : null);

  // Immutable snapshot for useSyncExternalStore, rebuilt on every change.
  const listeners = new Set<() => void>();
  let snapshot = compute();

  function compute(): WorkspaceState {
    const lastAgent = [...bubbles].reverse().find((b) => b.kind === "agent");
    const agent = lastAgent?.kind === "agent" ? lastAgent : null;
    const phase = activePhase();
    const shown = phase !== null || html !== null;
    const screen: Screen = shown
      ? "workspace"
      : busy && !buildFailed
        ? "building"
        : "empty";
    const inputDisabled = busy && typedTurn;
    return {
      ready,
      bubbles,
      busy,
      typedTurn,
      queued: queued !== null,
      input,
      photos,
      html,
      sessionId,
      sheet,
      tabs,
      brokenTabs: Object.fromEntries([...brokenEvents.keys()].map((id) => [id, true as const])),
      activeId,
      resets,
      simulationVersions,
      simulationFailures,
      simulationPending,
      phase,
      overrides,
      taskDone,
      building,
      status,
      buildingPhase,
      preview,
      previewMode,
      queuedAnswer,
      buildFailed: buildFailed && !shown && !busy, // a retry while a turn streams would be a no-op
      screen,
      watching: shown && !busy && watching(messages),
      restateChips: !busy && !!agent?.restate && restateClosedId !== agent.id,
      offerChips: !busy && !!agent?.offer && !agent.opts && offerClosedId !== agent.id, // offer + opts is the next-topic offer: its chips are the opts
      optChips: !busy && agent?.opts && optsClosedId !== agent.id ? agent.opts : null,
      askPending: !!agent && agent.ask !== null && optsClosedId !== agent.id,
      optChipKind: agent?.ask === "why" ? "why" : agent?.offer ? "offer" : "answer",
      optChipSeed: agent?.id ?? 0,
      hasMessages: messages.length > 0,
      newProblemCount: newProblems,
      inputDisabled,
      sendDisabled: inputDisabled || queued !== null,
      verdict: (activeId && verdicts[activeId]) || { seq: verdictSeq, state: null, done: false },
      checking,
      awaitingJudge,
      queue,
      queueViewId,
      queueAnnouncement,
    };
  }

  function resetQueue() {
    clearTimeout(queueTimer);
    queue = [];
    queueViewId = null;
    queueAnnouncement = "";
    wanted = null;
  }

  // Loaded after a restore and after turns; polled only while something is building.
  async function refreshQueue(): Promise<void> {
    if (!api.getQueue || sessionId === null || !sessionConfirmed) return;
    clearTimeout(queueTimer);
    const mine = epoch;
    const session = sessionId;
    let items: QueueItem[] | null = null;
    try {
      items = await api.getQueue(session);
    } catch {
      // Keep the last view; a building item is asked about again below.
    }
    if (detached || mine !== epoch || session !== sessionId) return;
    clearTimeout(queueTimer); // a newer call may have scheduled one while this was in flight
    let arrived: QueueItem | null = null;
    if (items) {
      for (const item of items) {
        if (item.status !== "ready" || !item.tab) continue;
        const tab = item.tab;
        if (!tabs.some((w) => w.id === tab.id)) {
          // Joins the row without taking the screen.
          tabs = [...tabs, { ...tab, restored: true }];
          overrides = { ...overrides, [tab.id]: tab.state?.overrides ?? {} };
          taskDone = { ...taskDone, [tab.id]: tab.state?.taskDone ?? [] };
        }
        if (queue.some((old) => old.id === item.id && old.status === "building")) queueAnnouncement = copy.queueReadyAnnounce(item.label);
        if (wanted?.label === item.label) arrived = item;
      }
      queue = items;
    }
    if (queue.some((i) => i.status === "building")) queueTimer = setTimeout(() => void refreshQueue(), QUEUE_POLL_MS);
    if (arrived?.workspaceId && wanted) {
      track("queued_problem_opened", { label: arrived.label, wait_ms: Math.max(0, now() - wanted.at) }, sid());
      wanted = null;
      if (queueViewId === arrived.id) actions.setActive(arrived.workspaceId); // it turns ready in place
    }
    publish();
  }

  function activate(id: string) {
    if (!tabs.some((w) => w.id === id)) return;
    activeId = id;
    queueViewId = null;
  }

  function publish() {
    const prev = snapshot;
    snapshot = compute();
    if (snapshot.ready && snapshot.screen === "empty" && !(prev.ready && prev.screen === "empty")) {
      track("empty_state_shown", {}, sid());
    }
    if (snapshot.watching && !prev.watching) track("watching_cue_shown", {}, sid());
    listeners.forEach((l) => l());
  }

  function addBubble(b: NewBubble): number {
    const id = nextId++;
    bubbles = [...bubbles, { ...b, id, turn: turnNo } as Bubble];
    return id;
  }

  function updateBubble(id: number, b: NewBubble) {
    bubbles = bubbles.map((x) => (x.id === id ? ({ ...b, id, turn: x.turn } as Bubble) : x));
  }

  function insertBubbleBefore(beforeId: number, b: NewBubble): number {
    const id = nextId++;
    const i = bubbles.findIndex((x) => x.id === beforeId);
    bubbles = [...bubbles.slice(0, i), { ...b, id, turn: turnNo } as Bubble, ...bubbles.slice(i)];
    return id;
  }

  function removeBubble(id: number | null) {
    if (id !== null) bubbles = bubbles.filter((b) => b.id !== id);
  }

  function setPhotoNote(text: string | null) {
    removeBubble(photoNoteId);
    photoNoteId = text === null ? null : addBubble({ kind: "note", text });
  }

  const agentBubble = (text: string, view: Parsed, waiting = false): Extract<NewBubble, { kind: "agent" }> => ({
    kind: "agent",
    text,
    waiting,
    line: view.line,
    offer: view.offer,
    restate: view.restate,
    opts: view.opts,
    ask: view.ask,
  });

  const addResetDividers = (events: WorkspaceEvent[]) => {
    for (const event of events) {
      if (event.type !== "workspace_reset") continue;
      const tab = tabs.length > 1 ? tabs.find((item) => item.id === event.workspace_id) : undefined;
      addBubble({ kind: "reset", text: "", title: tab?.doc.title ?? null });
    }
  };
  const lastAgentId = () => [...bubbles].reverse().find((b) => b.kind === "agent")?.id ?? null;
  const closeRestate = () => {
    restateClosedId = lastAgentId();
  };

  function claim(events: WorkspaceEvent[]) {
    for (const e of events) {
      const g = e.gesture ?? -Infinity;
      if (g > handledGesture) handledGesture = g;
      const d = e.type === "line_checked" ? e.data as { block_id?: string; line?: number; timed_out?: boolean } | null : null;
      const key = `${e.workspace_id}:${d?.block_id}:${d?.line}`;
      if (d?.timed_out && key in awaitingJudge) claimedJudge.add(key);
    }
  }

  function clearTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function install(doc: string, sentAt: number) {
    const replaced = html !== null;
    html = doc;
    track("workspace_shown", { ms_since_send: Math.max(0, now() - sentAt), replaced }, sid());
  }

  // A dropped stream (a locked phone) does not stop the build: the server finishes and saves the turn. Wait for it
  // and return the saved session, or null when nothing was saved (the request never arrived, or the turn failed).
  async function recover(sid: string, before: number, mine: number): Promise<Saved | null> {
    const deadline = now() + RECOVER_MS;
    let fails = 0;
    while (now() < deadline) {
      try {
        const running = await api.turnStatus(sid);
        if (epoch !== mine) return null;
        fails = 0;
        if (!running) {
          const saved = await api.currentSession();
          if (epoch !== mine) return null;
          return saved && saved.sessionId === sid && saved.messages.length > before ? saved : null;
        }
      } catch {
        if (epoch !== mine) return null;
        // Offline or still waking up: ask again, but not forever when the server is really unreachable.
        if (++fails >= RECOVER_MAX_FAILS) return null;
      }
      await sleep(RECOVER_POLL_MS);
      if (epoch !== mine) return null;
    }
    return null;
  }

  // A turn from before this page loaded (the student left mid-build and came back) may still run on the server.
  // Show it building and hold new turns until it ends: a second turn would lose its save to it (history_conflict).
  async function awaitRunning(sid: string, mine: number, knownRunning = false) {
    let running = knownRunning;
    if (!running) {
      try {
        running = await api.turnStatus(sid);
      } catch {
        return; // unknown: carry on as before
      }
    }
    if (!running || epoch !== mine || busy) return;
    busy = true;
    typedTurn = true; // the composer waits too: a queued message's bubble would not survive the restore below
    building = true;
    status = statusLabel("planning");
    const cardId = addBubble({ kind: "workspace", workspaceId: null, title: null, state: "building" });
    publish();
    const saved = await recover(sid, messages.length, mine);
    if (epoch !== mine) return;
    if (saved) restore(saved, true);
    else removeBubble(cardId);
    busy = false;
    typedTurn = false;
    building = false;
    status = null;
    publish();
    flush(); // workspace events pressed meanwhile go now, as after any turn
  }

  // Lines checked since the current turn started: its line_state judged an older attempt at them.
  const rechecked = new Set<string>();

  // The code key decides a picked scaffold choice: the master cannot mark it ok (it may still withdraw an ok).
  function pickedChoice(workspaceId: string, blockId: string, line: number): boolean {
    const w = tabs.find((x) => x.id === workspaceId);
    const block = w?.doc.blocks.find((b) => b.id === blockId);
    const saved = w?.state?.blocks?.[blockId];
    if (block?.type !== "steps" || saved?.type !== "steps") return false;
    const item = saved.entries[line - 1]?.item;
    return item !== undefined && block.scaffold?.[item]?.kind === "choice";
  }

  async function runTurn(
    typed: boolean,
    text: string,
    existingStudentId: number | null,
    shots: string[],
    via?: StartedVia,
    keepalive = false,
  ): Promise<void> {
    const mine = epoch;
    busy = true;
    rechecked.clear();
    typedTurn = typed;
    buildFailed = false;
    const turn = ++turnNo;
    const sentAt = now();
    let consumed: WorkspaceEvent[] = [];
    let studentId = existingStudentId;
    let content: Message["content"];
    if (typed) {
      consumed = pending;
      claim(consumed);
      content = withPhoto(userMessage(consumed, text), shots);
      pending = [];
      const student = bubbles.find((b) => b.id === studentId && b.kind === "student");
      if (student?.kind === "student") {
        bubbles = bubbles.map((b) => b.id === student.id ? { ...student, turn, failed: null } : b);
      } else {
        studentId = addBubble({ kind: "student", text, photos: shots, failed: null });
      }
    } else {
      content = text;
    }
    const base = messages.length;
    messages = [...messages, { role: "user", content } as Message];

    // Workspace turns get no bubble until the agent actually says something.
    let agentId: number | null = typed
      ? addBubble({
          kind: "agent",
          text: copy.thinking,
          waiting: true,
          line: null,
          offer: false,
          restate: false,
          opts: null,
          ask: null,
        })
      : null;
    publish();

    let announceId: number | null = null;
    let announceText: string | null = null;
    let announceRestate = false; // a photo's restatement travels in the announce, so its reply inherits the chips
    let sawEvent = false;
    let gotWorkspace = false;
    let buildingCardId: number | null = null;

    const showBuildingCard = (title: string | null = null) => {
      if (gotWorkspace) return;
      const card: NewBubble = { kind: "workspace", workspaceId: null, title, state: "building" };
      if (buildingCardId === null) buildingCardId = addBubble(card);
      else if (title !== null) updateBubble(buildingCardId, card);
    };

    const failBuildingCard = () => {
      if (buildingCardId === null) return;
      bubbles = bubbles.map((b) => b.id === buildingCardId && b.kind === "workspace" ? { ...b, state: "failed" } : b);
      buildingCardId = null;
    };

    // The model sometimes says its announce again as the reply; the student reads it once. While streaming, a reply
    // that is still a prefix of the announce is held back too.
    const repeats = (view: Parsed) =>
      announceText !== null && view.chat !== "" && norm(announceText).startsWith(norm(view.chat));
    const bubbleFor = (chat: string, view: Parsed, waiting = false) => ({
      ...agentBubble(chat, view, waiting),
      restate: view.restate || announceRestate,
    });

    const show = (view: Parsed, final: boolean) => {
      if (epoch !== mine) return;
      // A build is shown by the pet bubble's status row, not by a placeholder text, so the bubble keeps waiting.
      const chat = repeats(view)
        ? ""
        : view.chat || (typed && !view.building && final && (view.html !== null || gotWorkspace) ? copy.built : "");
      if (agentId === null) {
        if (chat) agentId = addBubble(bubbleFor(chat, view));
      } else {
        updateBubble(agentId, bubbleFor(chat || copy.thinking, view, !chat));
      }
    };

    const onEvent = (e: TurnEvent) => {
      if (epoch !== mine) return;
      sawEvent = true;
      if (e.event === "announce") {
        announceText = e.text;
        announceRestate = isRestate(e.text);
        const b: NewBubble = { kind: "agent", text: e.text, waiting: false, line: null, offer: false, restate: announceRestate, opts: null, ask: null };
        // Its own bubble, before the waiting one, which keeps "thinking" until the reply text arrives.
        announceId = agentId === null ? addBubble(b) : insertBubbleBefore(agentId, b);
      } else if (e.event === "status") {
        buildFailed = e.stage === "failed";
        if (buildFailed) {
          if (buildingCardId === null && !gotWorkspace) showBuildingCard();
          failBuildingCard();
        } else showBuildingCard();
        if (buildFailed) { preview = null; previewMode = null; queuedAnswer = null; }
        status = e.stage === "failed" ? null : statusLabel(e.stage);
        building = e.stage !== "failed";
        buildingPhase = e.stage === "failed" ? null : (e.phase ?? buildingPhase);
      } else if (e.event === "workspace_partial") {
        showBuildingCard(e.title);
        if (buildingCardId !== null) {
          building = true;
          buildingPhase = e.phase;
        }
        if (queuedAnswer) {
          const answer = queuedAnswer;
          const steps = e.blocks.find((b) => b.id === answer.blockId);
          const item = steps?.type === "steps" ? steps.scaffold?.[0] : null;
          const sameItem = answer.input === "choice"
            ? item?.kind === "choice" && item.prompt === answer.prompt
            : item?.kind === "blank" && item.template === answer.template;
          if (preview?.phase !== e.phase || !sameItem) queuedAnswer = null;
        }
        preview = { phase: e.phase, title: e.title, blocks: e.blocks };
      } else if (e.event === "workspace") {
        const previousCard = bubbles.find((b) => b.kind === "workspace" && b.workspaceId === (e.replaces ?? e.workspaceId));
        const readyCard: NewBubble = { kind: "workspace", workspaceId: e.workspaceId, title: e.doc.title, state: "ready" };
        if (previousCard) {
          removeBubble(buildingCardId);
          updateBubble(previousCard.id, readyCard);
        } else if (buildingCardId !== null) {
          updateBubble(buildingCardId, readyCard);
        } else {
          addBubble(readyCard);
        }
        buildingCardId = null;
        const old = tabs.find((w) => w.id === e.replaces);
        const replaced = old !== undefined;
        const steps = e.doc.blocks.find((b) => b.id === queuedAnswer?.blockId);
        const attempt = queuedAnswer && preview?.phase === e.phase && steps?.type === "steps" ? matchQueued(queuedAnswer, steps) : null;
        const tab = { id: e.workspaceId, doc: e.doc, phase: e.phase,
          ...(attempt && queuedAnswer && { queued: { blockId: queuedAnswer.blockId, ...attempt } }),
        };
        queuedAnswer = null;
        tabs = old ? tabs.map((w) => w.id === old.id ? tab : w) : [...tabs, tab];
        const slot = e.doc.blocks.find((b) => b.type === "custom");
        if (e.phase === "learn" && slot?.type === "custom" && slot.html === null) {
          simulationPending = { ...simulationPending, [`${e.workspaceId}:${slot.id}`]: true };
        }
        simulationVersions = Object.fromEntries(Object.entries(simulationVersions).filter(([key]) => !key.startsWith(`${e.workspaceId}:`)));
        activate(e.workspaceId);
        gotWorkspace = true;
        building = false;
        status = null;
        buildingPhase = null;
        preview = null;
        // Drop the replaced doc's line states and master completions.
        if (old) {
          brokenEvents.delete(old.id);
          overrides = { ...overrides };
          delete overrides[old.id];
          taskDone = { ...taskDone };
          delete taskDone[old.id];
          verdicts = { ...verdicts };
          delete verdicts[old.id];
          dropAwaiting(old.id);
          simulationVersions = Object.fromEntries(Object.entries(simulationVersions).filter(([key]) => !key.startsWith(`${old.id}:`)));
          simulationFailures = Object.fromEntries(Object.entries(simulationFailures).filter(([key]) => !key.startsWith(`${old.id}:`)));
          simulationPending = Object.fromEntries(Object.entries(simulationPending).filter(([key]) => !key.startsWith(`${old.id}:`)));
          // Pending events about blocks that only the old doc had are stale. A shared id is ambiguous, so it stays.
          const gone = new Set(old.doc.blocks.map((b) => b.id));
          for (const w of tabs) if (w.id !== e.workspaceId) w.doc.blocks.forEach((b) => gone.delete(b.id));
          pending = pending.filter((p) => !gone.has((p.data as { block_id?: string } | null)?.block_id ?? ""));
        }
        if (previewMode && (e.phase === "solve" || e.phase === "practice")) {
          // With no plan questions the choice is moot and the doc runs as guided; the student's pick is still recorded.
          actions.setSolveMode(e.workspaceId, hasPlans(e.doc.blocks) ? previewMode : "guided");
          actions.report("solve_mode_chosen", { mode: previewMode }, true, e.workspaceId);
        }
        previewMode = null;
        track("workspace_shown", { ms_since_send: Math.max(0, now() - sentAt), replaced }, sid());
      } else if (e.event === "active") {
        activate(e.workspaceId);
      } else if (e.event === "simulation") {
        const workspace = tabs.find((w) => w.id === e.workspaceId);
        if (workspace) {
          const block = workspace.doc.blocks.find((b) => b.id === e.blockId && b.type === "custom");
          if (block?.type === "custom") {
            const update = block.html !== null;
            const versionKey = `${e.workspaceId}:${e.blockId}`;
            tabs = tabs.map((w) => w.id === e.workspaceId
              ? { ...w, doc: { ...w.doc, blocks: w.doc.blocks.map((b) =>
                b.id === e.blockId && b.type === "custom" ? { ...b, html: e.html, height: e.height } : b) } }
              : w);
            simulationVersions = { ...simulationVersions, [versionKey]: (simulationVersions[versionKey] ?? 0) + 1 };
            simulationFailures = { ...simulationFailures, [versionKey]: false };
            simulationPending = { ...simulationPending, [versionKey]: false };
            track("simulation_shown", { ms_since_send: Math.max(0, now() - sentAt), update }, sid());
          }
        }
      } else if (e.event === "simulation_failed") {
        const versionKey = `${e.workspaceId}:${e.blockId}`;
        simulationFailures = { ...simulationFailures, [versionKey]: true };
        simulationPending = { ...simulationPending, [versionKey]: false };
      } else if (e.event === "line_state") {
        if (rechecked.has(`${e.workspaceId}:${e.blockId}:${e.line}`)) return;
        if (e.state === "ok" && pickedChoice(e.workspaceId, e.blockId, e.line)) return;
        const w = overrides[e.workspaceId] ?? {};
        overrides = { ...overrides, [e.workspaceId]: { ...w, [e.blockId]: { ...w[e.blockId], [e.line]: e.state } } };
        verdicts = { ...verdicts, [e.workspaceId]: { seq: ++verdictSeq, state: e.state, done: false } };
        scheduleSave(e.workspaceId);
      } else {
        taskDone = { ...taskDone, [e.workspaceId]: [...(taskDone[e.workspaceId] ?? []), e.blockId] };
        scheduleSave(e.workspaceId);
      }
      publish();
    };

    let keepEvents = false;
    try {
      if (sessionId === null) {
        const startedVia = via ?? (shots.length ? "photo" : "typed");
        const created = await (nextPack ? api.createSession(startedVia, nextProject, nextPack)
          : nextProject ? api.createSession(startedVia, nextProject) : api.createSession(startedVia));
        if (epoch !== mine) return;
        nextProject = undefined;
        nextPack = undefined;
        sessionId = created.sessionId;
        sessionStarted?.();
        sheet = null;
        sessionConfirmed = true;
      }
      let raw = "";
      await api.turn(sessionId, messages.at(-1)!, (delta) => {
        if (epoch !== mine) return;
        raw += delta;
        const view = parse(raw);
        show(view, false);
        building = view.building || buildingCardId !== null || status !== null;
        publish();
      }, onEvent, keepalive);
      if (epoch !== mine) return;
      sessionConfirmed = true;
      // A code-routed workspace turn ends with no reply at all; a typed turn always gets text or events.
      if (!raw.trim() && typed && !sawEvent) throw new TurnError("empty_reply", "the agent sent an empty reply");

      const view = parse(raw);
      const repeated = repeats(view) || (announceText !== null && norm(view.chat) === norm(announceText));
      if (raw.trim()) messages = [...messages, { role: "assistant", content: view.silent || repeated ? "[silent]" : raw }];
      if (view.silent || repeated || !(raw.trim() || gotWorkspace)) {
        removeBubble(agentId);
        agentId = null;
      } else {
        show(view, true);
        if (view.offer && view.opts) track("next_topic_offered", {}, sid());
      }
      if (view.html !== null) {
        if (activeId === null) {
          removeBubble(buildingCardId);
          buildingCardId = null;
        }
        pending = [];
        install(view.html, sentAt);
      }
    } catch (e) {
      if (epoch !== mine) return;
      const saved = e instanceof TurnError && e.code === "stream_lost" && sessionId ? await recover(sessionId, base, mine) : null;
      if (epoch !== mine) return;
      if (saved) {
        restore(saved, true);
        return;
      }
      messages = messages.slice(0, base);
      removeBubble(agentId);
      removeBubble(announceId);
      const info = describeError(e);
      failBuildingCard();
      if (typed) {
        if (studentId !== null) updateBubble(studentId, { kind: "student", text, photos: shots, failed: info.text });
        // Put the events back so they ride along with the resend; a stale flush timer must not fire them alone.
        if (!pending.length) clearTimer();
        pending = [...consumed, ...pending].slice(-MAX_PENDING);
        keepEvents = true;
      } else {
        addBubble({ kind: "note", text: info.text });
      }
      track(
        "turn_failed",
        info.status === undefined ? { code: info.code } : { status: info.status, code: info.code },
        sid(),
      );
      if (info.sessionGone) {
        sessionId = null;
        sheet = null;
        sessionConfirmed = false;
        try {
          const created = await api.createSession("typed");
          if (epoch !== mine) return;
          sessionId = created.sessionId;
          sessionConfirmed = true;
        } catch {
          if (epoch !== mine) return;
          // The next turn creates one.
        }
      } else if (e instanceof TurnError && e.code === "history_conflict") {
        // Another tab changed the history: restore it and keep the local failed attempt at the end.
        try {
          const saved = await api.currentSession();
          if (epoch !== mine) return;
          if (saved) {
            const failedBubbles = bubbles.filter((b) => b.id === studentId ||
              (b.kind === "workspace" && b.turn === turn && b.state === "failed"));
            restore(saved, true);
            if (failedBubbles.length) {
              turnNo++;
              bubbles = [...bubbles, ...failedBubbles.map((b) => ({ ...b, turn: turnNo }))];
            }
            if (!typed) addBubble({ kind: "note", text: info.text });
          }
        } catch {
          if (epoch !== mine) return;
          // Keep the local view; the next turn will report the conflict again.
        }
      }
    } finally {
      if (epoch === mine) {
        failBuildingCard();
        if (claimedJudge.size) awaitingJudge = Object.fromEntries(Object.entries(awaitingJudge).filter(([key]) => !claimedJudge.has(key)));
        claimedJudge.clear();
        busy = false;
        building = false;
        status = null;
        buildingPhase = null;
        preview = null;
        previewMode = null;
        queuedAnswer = null;
        simulationPending = {};
        publish();
        if (typed) dom.focusInput(false);
        if (!keepEvents) flush();
        // A turn can create a queue (it built something) or move one along (engagement).
        if (gotWorkspace || queue.length) void refreshQueue();
      }
    }
  }

  function flush(keepalive = false) {
    if (busy) return;
    if (queued) {
      const q = queued;
      queued = null;
      void runTurn(true, q.text, q.bubbleId, q.photos);
    } else if (shouldTrigger(pending, handledGesture)) {
      const events = pending;
      pending = [];
      claim(events);
      void runTurn(false, eventMessage(events), null, [], undefined, keepalive);
    }
  }

  // One typed message: runs now, or waits behind a workspace turn. Ignored while another is waiting.
  function dispatch(text: string, shots: string[], via?: StartedVia): Promise<void> {
    if (queued || (busy && typedTurn)) return Promise.resolve();
    optsClosedId = lastAgentId();
    if (busy) {
      queued = { text, photos: shots, bubbleId: addBubble({ kind: "student", text, photos: shots, failed: null }) };
      publish();
      return Promise.resolve();
    }
    return runTurn(true, text, null, shots, via);
  }

  // Workspace events, from the legacy iframe or from WorkspaceView: batched and flushed 800 ms after the first.
  function enqueue(event: WorkspaceEvent) {
    pending = [...pending, event].slice(-MAX_PENDING);
    closeRestate();
    publish();
    if (event.type === "task_completed") {
      clearTimer();
      flush();
    } else if (timer === undefined) {
      timer = setTimeout(() => {
        timer = undefined;
        flush();
      }, FLUSH_DELAY_MS);
    }
  }

  const onMessage = (e: MessageEvent) => {
    const win = dom.frameWindow();
    const trusted = (win !== null && e.source === win) || (e.source !== null && customFrames.has(e.source as Window));
    if (!trusted || e.data?.dfriend !== true || typeof e.data.event !== "object") return;
    const id = e.source !== win && e.source !== null ? customFrames.get(e.source as Window) : undefined;
    const event = id === undefined ? e.data.event as WorkspaceEvent : { ...e.data.event, workspace_id: id } as WorkspaceEvent;
    if (event?.type === "workspace_error" && id && tabs.find((tab) => tab.id === id)?.restored === true) {
      brokenEvents.set(id, event);
      track("workspace_error_restored", {}, sid());
      publish();
      return;
    }
    enqueue(event);
  };

  function flushEvents() {
    flushSaves();
    clearTimer();
    flush(true);
  }

  function recordHidden() {
    hiddenAt = now();
    try {
      localStorage.setItem("dfriend.hiddenAt", String(hiddenAt));
    } catch {
      // Storage may be unavailable.
    }
  }

  const onVisibility = () => {
    if (document.visibilityState === "hidden") {
      recordHidden();
      flushEvents();
    } else if (document.visibilityState === "visible") {
      if (hiddenAt !== null && now() - hiddenAt >= AWAY_MS && !busy && messages.length > 0) {
        resetToNew("abandoned");
      }
      hiddenAt = null;
      try {
        localStorage.removeItem("dfriend.hiddenAt");
      } catch {
        // Storage may be unavailable.
      }
    }
    track("visibility_changed", { visible: document.visibilityState === "visible" }, sid());
  };

  // Registered before the first track() call, so the tracker's own hidden-flush runs after this one.
  function attach(): () => void {
    detached = false; // Strict Mode detaches and re-attaches the same workspace
    if (queue.some((i) => i.status === "building")) void refreshQueue();
    window.addEventListener("message", onMessage);
    window.addEventListener("pagehide", recordHidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      detached = true;
      clearTimeout(queueTimer);
      window.removeEventListener("message", onMessage);
      window.removeEventListener("pagehide", recordHidden);
      document.removeEventListener("visibilitychange", onVisibility);
      clearTimer();
      flushSaves();
    };
  }

  // `ownTurn`: called from the running turn's own recovery (stream_lost, history_conflict). Whatever session id the
  // server reports then, the turn keeps its epoch, so its catch shows the error and its finally releases busy.
  function restore(saved: Saved, ownTurn = false) {
    const switched = !ownTurn && saved.sessionId !== sessionId;
    if (switched) {
      epoch++;
      clearTimer();
      pending = [];
      queued = null;
      busy = false;
      typedTurn = false;
      building = false;
      status = null;
      buildingPhase = null;
      preview = null;
      previewMode = null;
    }
    flushSaves();
    queuedAnswer = null;
    brokenEvents.clear();
    messages = saved.messages;
    sessionId = saved.sessionId;
    sheet = saved.sheet ?? null;
    sessionConfirmed = true;
    const structured = saved.tabs.length > 0;
    tabs = saved.tabs.map((w) => ({ ...w, restored: true }));
    simulationVersions = {};
    simulationFailures = {};
    simulationPending = {};
    activeId = tabs.some((w) => w.id === saved.activeId) ? saved.activeId : (tabs.at(-1)?.id ?? null);
    verdicts = {};
    dropAwaiting();
    html = structured ? null : saved.html;
    overrides = Object.fromEntries(tabs.map((w) => [w.id, w.state?.overrides ?? {}]));
    taskDone = Object.fromEntries(tabs.map((w) => [w.id, w.state?.taskDone ?? []]));
    buildFailed = false;
    bubbles = [];
    restateClosedId = null;
    offerClosedId = null;
    optsClosedId = null;
    // By role, not by index: an announce and its reply are two assistant messages, and a code-routed
    // workspace batch is a user message with no reply.
    let said: string | null = null; // the previous assistant line, to drop an announce repeated as the reply
    for (const m of saved.messages) {
      if (m.role === "assistant") {
        const view = parse(m.content as string);
        if (view.chat && (said === null || norm(view.chat) !== said)) addBubble(agentBubble(view.chat, view));
        if (view.chat) said = norm(view.chat);
      } else {
        turnNo++;
        said = null;
        addResetDividers(workspaceEvents(m.content));
        const view = studentView(m.content);
        if (view) addBubble({ kind: "student", ...view, failed: null });
      }
    }
    // shortcut: the server does not store which message built a tab, so append cards in tab order.
    for (const tab of tabs) addBubble({ kind: "workspace", workspaceId: tab.id, title: tab.doc.title, state: "ready" });
    // A trailing [silent] or workspace batch means something happened after the last visible agent message.
    const last = saved.messages.at(-1);
    if (last && (last.role === "user" || parse(last.content as string).chat === "")) {
      closeRestate();
      offerClosedId = lastAgentId();
      optsClosedId = lastAgentId();
    }
    if (switched) resetQueue();
    void refreshQueue();
    // A different-session restore invalidates the caller's finally, so publish the new view here.
    if (switched) publish();
  }

  function init() {
    if (started) return;
    started = true;
    let storedHiddenAt: number | null = null;
    try {
      const value = localStorage.getItem("dfriend.hiddenAt");
      if (value !== null && value.trim() !== "" && Number.isFinite(Number(value))) storedHiddenAt = Number(value);
    } catch {
      // Start as usual when storage is unavailable.
    }
    const mine = epoch;
    void (async () => {
      // Not awaited: a returning visitor already has the cookie. Without one, the read below gets a 401 and joins this call.
      api.createGuest(navigator.language?.slice(0, 20) || undefined).catch(() => {
        // The first API call retries it (401 no_guest).
      });
      let saved: Awaited<ReturnType<typeof api.currentSession>> = null;
      try {
        saved = await api.currentSession();
      } catch {
        // Start empty.
      }
      // While the very first turn runs the server answers with the session but no messages and no tabs. Treat it as
      // open only if that turn still runs; an empty session nobody builds in is the same as the 204 (no session).
      let firstBuild = false;
      if (saved && saved.messages.length === 0 && saved.tabs.length === 0) {
        try {
          firstBuild = await api.turnStatus(saved.sessionId);
          // The turn may have ended after the read above and saved its problem: read once more before giving up.
          if (!firstBuild) {
            const again = await api.currentSession();
            if (again && (again.messages.length > 0 || again.tabs.length > 0)) saved = again;
          }
        } catch {
          // Unknown: start empty, as for a 204.
        }
        if (!firstBuild && saved && saved.messages.length === 0 && saved.tabs.length === 0) saved = null;
      }
      // LocaleBoundary remounts the tree after hydration for a non-Vietnamese browser. This workspace may be gone by now,
      // and the one that replaced it needs the ?q= / ?project= handoff and the recorded absence, which are consumed once.
      if (detached) return;
      try {
        localStorage.removeItem("dfriend.hiddenAt");
      } catch {
        // Storage may be unavailable.
      }
      // The composer is live while the requests above run: never replace a turn that already started.
      let applied: typeof saved = null;
      if (epoch === mine && saved && !busy && messages.length === 0) {
        if (storedHiddenAt !== null && now() - storedHiddenAt >= AWAY_MS && !firstBuild) {
          api.endSession(saved.sessionId, "abandoned").catch(() => {});
        } else {
          restore(saved);
          applied = saved;
          void awaitRunning(saved.sessionId, epoch, firstBuild); // restore moved the epoch on
        }
      }
      ready = true;
      const readyMs = Math.round(performance.now()); // since navigation start
      publish();
      let referrerHost: string | undefined;
      try {
        referrerHost = document.referrer ? new URL(document.referrer).hostname.slice(0, 100) : undefined;
      } catch {
        referrerHost = undefined;
      }
      track("app_opened", {
        path: location.pathname.slice(0, 100),
        ...(referrerHost ? { referrer_host: referrerHost } : {}),
        viewport_w: window.innerWidth,
        viewport_h: window.innerHeight,
        restored: applied !== null,
        ready_ms: readyMs,
      });
      if (applied) {
        track("session_restored", {
          messages: applied.messages.length,
          has_workspace: applied.html !== null || applied.tabs.length > 0,
        });
      }
      // A project page starts a session in its project as ?project=<id>. Consume it once, and only when no problem is open.
      const project = new URLSearchParams(location.search).get("project");
      if (project) {
        const url = new URL(location.href);
        url.searchParams.delete("project");
        history.replaceState(null, "", url);
        if (!applied && UUID.test(project)) nextProject = project;
      }
      // A notes upload that starts a session from a project page or the sheet hands over its id the same way.
      const pack = new URLSearchParams(location.search).get("pack");
      if (pack) {
        const url = new URL(location.href);
        url.searchParams.delete("pack");
        history.replaceState(null, "", url);
        if (!applied && UUID.test(pack)) nextPack = pack;
      }
      // The landing page and a subject page hand over the problem as ?q=, and the subject page its photos in sessionStorage.
      // Consume both once (a reload must not resend).
      const q = new URLSearchParams(location.search).get("q")?.trim();
      const handed = takeHandoffPhotos();
      if (q) {
        const url = new URL(location.href);
        const via = url.searchParams.get("via");
        if (via === "pack_learn_more" || via === "review" || via === "review_chip" || via === "pack_review" || via === "pack_solve") nextVia = via;
        url.searchParams.delete("q");
        url.searchParams.delete("via");
        history.replaceState(null, "", url);
      }
      if (q || handed.length) {
        if (q) input = q;
        photos = [...photos, ...handed].slice(0, MAX_PHOTOS);
        if (applied || busy) {
          // A problem is already open: prefill the composer and its tray rather than replace it.
          publish();
        } else {
          void actions.submit();
        }
      }
    })();
  }

  function resetToNew(reason: "new_problem" | "abandoned") {
    nextProject = undefined;
    nextPack = undefined;
    epoch++;
    flushSaves();
    if (sessionId) api.endSession(sessionId, reason).catch(() => {});
    clearTimer();
    messages = [];
    pending = [];
    queued = null;
    busy = false;
    typedTurn = false;
    bubbles = [];
    html = null;
    tabs = [];
    brokenEvents.clear();
    simulationVersions = {};
    simulationFailures = {};
    simulationPending = {};
    activeId = null;
    verdicts = {};
    dropAwaiting();
    overrides = {};
    taskDone = {};
    building = false;
    status = null;
    buildingPhase = null;
    preview = null;
    previewMode = null;
    queuedAnswer = null;
    buildFailed = false;
    sessionId = null;
    sheet = null;
    sessionConfirmed = false;
    restateClosedId = null;
    offerClosedId = null;
    optsClosedId = null;
    resetQueue();
    publish();
  }

  const planLoads = new Map<string, Promise<void>>();

  const actions = {
    flushEvents,

    choosePreviewMode(mode: SolveMode) {
      previewMode = mode;
      publish();
    },

    setSolveMode(workspaceId: string, mode: SolveMode) {
      if (!tabs.some((tab) => tab.id === workspaceId)) return;
      tabs = tabs.map((w) => w.id === workspaceId ? { ...w, state: { ...w.state, solve_mode: mode } } : w);
      scheduleSave(workspaceId);
      sendState(workspaceId); // at once: the tutor's next turn reads the mode
      publish();
    },

    queueAnswer(answer: QueuedAnswer) {
      const steps = preview?.blocks.find((b) => b.id === answer.blockId);
      if (steps?.type !== "steps" || !matchQueued(answer, steps)) return;
      queuedAnswer = answer;
      publish();
    },

    clearQueued(workspaceId: string) {
      tabs = tabs.map((w) => w.id === workspaceId ? { ...w, queued: undefined } : w);
      publish();
    },

    saveBlock(workspaceId: string, blockId: string, state: SavedBlockState) {
      const tab = tabs.find((w) => w.id === workspaceId);
      const block = tab?.doc.blocks.find((b) => b.id === blockId);
      if (!tab || block?.type !== state.type) return;
      tabs = tabs.map((w) => w.id === workspaceId
        ? { ...w, state: { ...w.state, blocks: { ...w.state?.blocks, [blockId]: state } } } : w);
      scheduleSave(workspaceId);
      publish();
    },

    setInput(value: string) {
      input = value;
      publish();
    },

    submit(): Promise<void> {
      const text = input.trim();
      if ((!text && photos.length === 0) || queued || (busy && typedTurn)) return Promise.resolve();
      const shots = photos;
      input = "";
      photos = [];
      track(
        "message_sent",
        {
          has_photo: shots.length > 0,
          photo_count: shots.length,
          has_text: text.length > 0,
          text_len: text.length,
          had_events: pending.length > 0,
          queued: busy,
        },
        sid(),
      );
      closeRestate();
      const via = nextVia;
      nextVia = undefined;
      return dispatch(text, shots, via);
    },

    retry(bubbleId: number): Promise<void> {
      const student = bubbles.findLast((b) => b.kind === "student");
      if (busy || student?.id !== bubbleId || student.kind !== "student" || student.failed === null) return Promise.resolve();
      track("turn_retried", {}, sid());
      return runTurn(true, student.text, bubbleId, student.photos);
    },

    async pickPhoto(file: Blob, source: TrackEvents["photo_picked"]["source"]) {
      if (photos.length >= MAX_PHOTOS) {
        setPhotoNote(copy.photoLimit(MAX_PHOTOS));
        publish();
        return;
      }
      const mine = epoch;
      let result: PhotoResult;
      try {
        result = await readPhoto(file);
      } catch {
        if (epoch !== mine) return;
        setPhotoNote(copy.photoUnreadable);
        track("photo_unreadable", {}, sid());
        publish();
        return;
      }
      if (epoch !== mine) return;
      // Another picker, paste, or drop may finish while this file decodes.
      if (photos.length >= MAX_PHOTOS) {
        setPhotoNote(copy.photoLimit(MAX_PHOTOS));
      } else {
        setPhotoNote(null);
        const { data, bytes, width, height, processMs } = result;
        photos = [...photos, data];
        track("photo_picked", { source, bytes, width, height, process_ms: processMs, count: photos.length }, sid());
      }
      publish();
    },

    removePhoto(index: number) {
      if (!Number.isInteger(index) || index < 0 || index >= photos.length) return;
      photos = photos.filter((_, i) => i !== index);
      setPhotoNote(null);
      track("photo_removed", {}, sid());
      publish();
      dom.focusInput();
    },

    typeProblemClicked() {
      track("type_problem_clicked", {}, sid());
      dom.focusInput(true);
    },

    chatOpened(unread: boolean) {
      track("chat_opened", { unread }, sid());
    },

    async startSurprise(id?: string): Promise<void> {
      if (busy || starterInFlight) return;
      starterInFlight = true;
      let fallback = false;
      try {
        if (!api.openStarter || !api.resumeSession) throw new Error("Starter API unavailable");
        const { sessionId } = await (id ? api.openStarter("surprise", id) : api.openStarter("surprise"));
        try {
          await api.resumeSession(sessionId);
        } catch {
          // The opened starter is already the newest session and will be restored on reload.
        }
        dom.reload();
      } catch {
        fallback = true;
      } finally {
        starterInFlight = false;
      }
      if (fallback) await actions.startStarter(Math.random() < 0.5 ? "derivative" : "geometry");
    },

    // The review doors on home: a first message that asks for a review, in a new session of the door's kind (filed in the subject for the chip).
    startReview(via: "starter_review" | "review_chip", text: string, projectId?: string): Promise<void> {
      if (busy || starterInFlight) return Promise.resolve();
      nextProject = projectId;
      return dispatch(text, [], via);
    },

    // The notes sheet's two actions: a new session that carries the upload's id, with the student's first message and its photos.
    // Resolves true as soon as the session exists (the sheet closes while the answer streams), false when none was created (the sheet stays open).
    // A turn that fails after that stays in the chat with its retry.
    startFromPack(start: PackStart): Promise<boolean> {
      if (busy || starterInFlight || sessionId !== null) return Promise.resolve(false);
      nextProject = start.projectId;
      nextPack = start.packId;
      const shots = start.photos.slice(0, MAX_PHOTOS);
      track("message_sent", { has_photo: shots.length > 0, photo_count: shots.length, has_text: true, text_len: start.text.length, had_events: false, queued: false }, sid());
      let settle!: (created: boolean) => void;
      const result = new Promise<boolean>((resolve) => { settle = resolve; });
      const onStarted = () => settle(true);
      sessionStarted = onStarted;
      void dispatch(start.text, shots, start.via).catch(() => {}).finally(() => {
        // Only while these are still this call's: a student who left this chat and started another upload owns them now.
        const mine = sessionStarted === onStarted;
        if (mine) {
          sessionStarted = undefined;
          nextProject = undefined;
          nextPack = undefined;
          if (sessionId === null) {
            removeBubble(bubbles.findLast((b) => b.kind === "student" && b.failed !== null)?.id ?? null);
            publish();
          }
        }
        settle(mine && sessionId !== null);
      });
      return result;
    },

    async startStarter(starter: "derivative" | "geometry"): Promise<void> {
      if (busy || starterInFlight) return;
      track("starter_clicked", { starter }, sid());
      starterInFlight = true;
      try {
        let sessionId: string;
        try {
          if (!api.openStarter || !api.resumeSession) throw new Error("Starter API unavailable");
          ({ sessionId } = await api.openStarter(starter));
        } catch {
          return await runTurn(true, copy.starterPrompts[starter], null, [], `starter_${starter}`);
        }
        try {
          await api.resumeSession!(sessionId);
        } catch {
          // The opened starter is already the newest session and will be restored on reload.
        }
        dom.reload();
      } finally {
        starterInFlight = false;
      }
    },

    confirmRestate() {
      track("restate_confirmed", {}, sid());
      closeRestate();
      publish();
    },

    correctRestate() {
      track("restate_corrected", {}, sid());
      closeRestate();
      input = copy.restatePrefill;
      publish();
      dom.focusInput(true);
    },

    answerOffer(accepted: boolean): Promise<void> {
      track("similar_offer_answered", { accepted }, sid());
      offerClosedId = lastAgentId();
      publish();
      return accepted ? dispatch(copy.offerYesMessage, []) : Promise.resolve();
    },

    answerOpt(text: string, place: "chat" | "card" = "chat"): Promise<void> {
      const last = bubbles.findLast((b) => b.kind === "agent");
      if (last?.kind === "agent" && last.offer && last.opts) {
        track(last.opts[0] === text ? "next_topic_accepted" : "similar_problem_accepted", { place }, sid());
      }
      return dispatch(text, []);
    },

    // From WorkspaceView. Same event shape as the iframe bridge; a master completion is not a student gesture.
    report(type: string, data?: unknown, byStudent = true, workspaceId?: string) {
      if (type === "task_completed" && (data as { via?: string } | null | undefined)?.via === "master") byStudent = false;
      enqueue({ type, data: data ?? null, byStudent, gesture: byStudent ? now() : undefined, ...(workspaceId !== undefined && { workspace_id: workspaceId }) });
    },

    rebuildTab(workspaceId: string) {
      const event = brokenEvents.get(workspaceId);
      if (!event) return;
      brokenEvents.delete(workspaceId);
      publish();
      enqueue({ ...event, byStudent: true, gesture: now() });
    },

    // A tap on a queued problem, in the tab row or on the done card.
    openQueued(itemId: string, from: "tab" | "card") {
      const item = queue.find((i) => i.id === itemId);
      if (!item) return;
      if (item.status === "ready" && item.workspaceId) {
        if (!item.opened) track("queued_problem_opened", { label: item.label, wait_ms: 0 }, sid());
        wanted = null;
        actions.setActive(item.workspaceId);
        return;
      }
      wanted = wanted?.label === item.label ? wanted : { label: item.label, at: now() };
      // A failed tab explains itself first; "Not started" and the done card go straight to a build turn.
      if (item.status === "building" || (item.status === "failed" && from === "tab")) {
        queueViewId = item.id;
        publish();
        return;
      }
      void actions.buildQueued(itemId);
    },

    buildQueued(itemId: string): Promise<void> {
      const item = queue.find((i) => i.id === itemId);
      if (!item) return Promise.resolve();
      wanted = wanted?.label === item.label ? wanted : { label: item.label, at: now() };
      queueViewId = null;
      return dispatch(copy.queueBuildMessage(item.label), []);
    },

    setActive(id: string) {
      const tab = tabs.find((w) => w.id === id);
      if (!tab) return;
      if (queueViewId !== null) {
        // Back from a queued problem's placeholder: the student chose this tab, so nothing may switch away later.
        queueViewId = null;
        wanted = null;
        publish();
      }
      if (id === activeId) return;
      const from = activePhase();
      activate(id);
      const prefetched = queue.some((i) => i.workspaceId === id && !i.opened);
      if (prefetched) queue = queue.map((i) => i.workspaceId === id ? { ...i, opened: true } : i);
      if (sessionId !== null) {
        // best effort: the turn then sees the older tab. Opening a prefetched tab starts the next build.
        api.setActiveWorkspace(sessionId, id).then(() => { if (prefetched) void refreshQueue(); }).catch(() => {});
      }
      if (prefetched) publish();
      if (from) track("tab_switched", { from_phase: from, to_phase: tab.phase }, sid());
      actions.report("phase_viewed", { phase: tab.phase, workspace_id: id }, true, id);
    },

    openWorkspace(workspaceId: string) {
      actions.setActive(workspaceId);
    },

    resetWorkspace(id: string) {
      if (busy || checking > 0 || !tabs.some((tab) => tab.id === id)) return;
      clearTimeout(saveTimers.get(id));
      saveTimers.delete(id);
      // The solve choice is made once per workspace: starting over keeps it.
      tabs = tabs.map((tab) => tab.id === id ? { ...tab, state: tab.state?.solve_mode ? { solve_mode: tab.state.solve_mode } : {} } : tab);
      overrides = { ...overrides };
      delete overrides[id];
      taskDone = { ...taskDone };
      delete taskDone[id];
      dropAwaiting(id);
      resets = { ...resets, [id]: (resets[id] ?? 0) + 1 };
      addResetDividers([{ type: "workspace_reset", workspace_id: id }]);
      // shortcut: resetting tab B also closes a question about tab A, as reload already does.
      closeRestate();
      offerClosedId = lastAgentId();
      optsClosedId = lastAgentId();
      publish();
      sendState(id);
      actions.report("workspace_reset", {}, true, id);
    },

    hint(workspaceId: string, blockId: string, item: number, level: number): Promise<string | null> {
      if (!api.hint || sessionId === null || !tabs.some((tab) => tab.id === workspaceId)) return Promise.resolve(null);
      return api.hint(sessionId, workspaceId, blockId, item, level);
    },

    // Asked once per workspace at a time; the server writes them once and keeps them.
    loadPlans(workspaceId: string): Promise<void> {
      if (!api.plans || sessionId === null) return Promise.reject(new Error("no plan questions here"));
      let load = planLoads.get(workspaceId);
      if (!load) {
        load = api.plans(sessionId, workspaceId).then((doc) => {
          // Only the steps blocks: the tab's other blocks may be newer than the stored doc (a simulation that just landed).
          const written = new Map(doc.blocks.filter((b) => b.type === "steps").map((b) => [b.id, b]));
          tabs = tabs.map((w) => w.id === workspaceId
            ? { ...w, doc: { ...w.doc, blocks: w.doc.blocks.map((b) => written.get(b.id) ?? b) } } : w);
          publish();
        }).finally(() => planLoads.delete(workspaceId));
        planLoads.set(workspaceId, load);
      }
      return load;
    },

    // A plan question is no line of work: no verdict, no line state. `checking` still holds off a reset.
    checkPlan(workspaceId: string, blockId: string, item: number, answer: string): Promise<CheckResponse> {
      if (sessionId === null || !tabs.some((x) => x.id === workspaceId)) return Promise.reject(new Error(`no workspace ${workspaceId}`));
      checking++;
      publish();
      return api.check(sessionId, { workspaceId, blockId, answer, previous: [], item, plan: true }).finally(() => {
        checking--;
        publish();
      });
    },

    check(workspaceId: string, blockId: string, answer: string, previous: string[], item?: number): Promise<CheckResponse> {
      const w = tabs.find((x) => x.id === workspaceId);
      if (!w || sessionId === null) return Promise.reject(new Error(`no workspace ${workspaceId}`));
      // shortcut: the line is previous.length + 1, which is Steps' contract; other blocks hold no overrides.
      const line = previous.length + 1;
      rechecked.add(`${workspaceId}:${blockId}:${line}`);
      const judgeKey = `${workspaceId}:${blockId}:${line}`;
      if (judgeKey in awaitingJudge) {
        awaitingJudge = { ...awaitingJudge };
        delete awaitingJudge[judgeKey];
      }
      checking++;
      publish();
      return api.check(sessionId, { workspaceId, blockId, answer, previous, ...(item !== undefined && { item }) }).then((r) => {
        // A timed-out check gave no verdict: the pet must not read it as a wrong line, and the master judges it.
        if (r.timed_out && tabs.some((tab) => tab.id === workspaceId)) awaitingJudge = { ...awaitingJudge, [judgeKey]: true };
        if (!r.timed_out && tabs.some((tab) => tab.id === workspaceId)) {
          verdicts = { ...verdicts, [workspaceId]: { seq: ++verdictSeq, state: r.state, done: r.done } };
        }
        // A master line_state judged the attempt it was issued for, not the next one at that line.
        const lines = overrides[workspaceId]?.[blockId];
        if (lines && line in lines) {
          const rest = { ...lines };
          delete rest[line];
          overrides = { ...overrides, [workspaceId]: { ...overrides[workspaceId], [blockId]: rest } };
          publish();
        }
        return r;
      }).finally(() => {
        checking--;
        publish();
      });
    },

    rebuild(): Promise<void> {
      return dispatch(copy.rebuildMessage, []);
    },

    newProblem() {
      newProblems++;
      track("new_problem_clicked", { turns_in_session: Math.floor(messages.length / 2) }, sid());
      resetToNew("new_problem");
    },
  };

  return {
    // Gives the controller the iframe's window (to filter messages) and a way to focus the composer.
    bind(d: { frameWindow: () => Window | null; focusInput: (reveal?: boolean) => void; reload: () => void }) {
      dom.frameWindow = d.frameWindow;
      dom.focusInput = d.focusInput;
      dom.reload = d.reload;
    },
    actions,
    attach,
    init,
    getState: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export function useWorkspace(deps: Partial<WorkspaceDeps> = {}) {
  // Created once; later changes to `deps` are ignored (they exist for tests).
  const [ws] = useState(() => createWorkspace({ api: realApi, track: realTrack, readPhoto: realReadPhoto, ...deps }));
  const state = useSyncExternalStore(ws.subscribe, ws.getState, ws.getState);

  const frameRef = useRef<HTMLIFrameElement>(null);
  // The page can reveal the chat and focus its composer.
  const inputRef = useRef<{ focus: (reveal?: boolean) => void } | null>(null);

  useEffect(() => {
    ws.bind({
      frameWindow: () => frameRef.current?.contentWindow ?? null,
      focusInput: (reveal) => inputRef.current?.focus(reveal),
      reload: () => window.location.reload(),
    });
    const detach = ws.attach();
    ws.init();
    return detach;
  }, [ws]);

  return { ...state, ...ws.actions, frameRef, inputRef };
}
