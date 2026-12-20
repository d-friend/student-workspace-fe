import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { customFrames } from "@/features/tutor/lib/frame";
import { ApiError, TurnError, type Preview, type TurnEvent } from "@/shared/api/api";
import { copy, copyFor } from "@/shared/copy/copy";
import { MAX_PHOTOS } from "@/shared/lib/photo";
import { createWorkspace } from "@/features/tutor/hooks/useWorkspace";
import { fixtures } from "@/features/tutor/workspace/fixtures";
import type { Phase, Workspace } from "@/shared/api/types";

const HTML_REPLY = "Mình đọc đề là: x.\n```html\n<p>x</p>\n```";
const DONE = { turnId: "t", stopReason: "end_turn" };

type Turn = (
  sessionId: string,
  message: unknown,
  onDelta: (t: string) => void,
  onEvent?: (e: TurnEvent) => void,
  keepalive?: boolean,
) => Promise<typeof DONE>;
const reply =
  (text: string): Turn =>
  async (_s, _m, onDelta) => {
    onDelta(text);
    return DONE;
  };

type Current = {
  sessionId: string;
  messages: unknown[];
  html: string | null;
  tabs: (Workspace & { phase: Phase })[];
  activeId: string | null;
  sheet?: { id: string; title: string; position: number; count: number } | null;
};

// `current` is what GET /api/sessions/current returns: a session, null (204), an Error (network failure),
// or a promise to settle it later.
type CurrentArg = Current | Error | null | Promise<Current | null>;
function setup(turn: Turn = reply(HTML_REPLY), current: CurrentArg = null) {
  let session = 0;
  const api = {
    createGuest: vi.fn().mockResolvedValue({ guestId: "g", created: true }),
    currentSession: vi.fn(async () => {
      if (current instanceof Error) throw current;
      return current;
    }),
    createSession: vi.fn(async () => ({ sessionId: `s${++session}` })),
    endSession: vi.fn().mockResolvedValue(undefined),
    setActiveWorkspace: vi.fn().mockResolvedValue(undefined),
    openStarter: vi.fn().mockRejectedValue(new ApiError(404, "starter_not_built", "")),
    resumeSession: vi.fn().mockResolvedValue(undefined),
    turn: vi.fn(turn),
    turnStatus: vi.fn().mockResolvedValue(false),
  };
  const track = vi.fn();
  const focus = vi.fn();
  const reload = vi.fn();
  const readPhoto = vi.fn().mockResolvedValue({ data: "PHOTO", bytes: 9, width: 4, height: 3, processMs: 2 });
  let clock = 1000;
  const make = () => {
    const ws = createWorkspace({
      api: api as never,
      track: track as never,
      readPhoto,
      now: () => (clock += 100),
      sleep: () => Promise.resolve(),
    });
    ws.bind({ frameWindow: () => window, focusInput: focus, reload });
    const detach = ws.attach();
    ws.init();
    return { ws, detach };
  };
  const { ws, detach } = make();
  return { ws, api, track, focus, reload, readPhoto, make, detach, advanceClock: (ms: number) => { clock += ms; }, state: () => ws.getState() };
}

const post = (event: Record<string, unknown>, source: unknown = window) =>
  window.dispatchEvent(new MessageEvent("message", { data: { dfriend: true, event }, source: source as Window }));
const click = (gesture: number, type = "answer_submitted") => post({ type, data: null, byStudent: true, gesture });
const lastCall = (api: ReturnType<typeof setup>["api"]) => api.turn.mock.calls.at(-1)!;
const lastContent = (api: ReturnType<typeof setup>["api"]) => (lastCall(api)[1] as { content: unknown }).content;

function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let cleanup: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  cleanup.forEach((fn) => fn());
  cleanup = [];
  vi.useRealTimers();
});
// init() is async now (guest, then the server's current session), so wait for it to settle.
const boot = async (turn?: Turn, current?: CurrentArg) => {
  const t = setup(turn, current);
  cleanup.push(t.detach);
  await vi.advanceTimersByTimeAsync(0);
  return t;
};

describe("typed turn", () => {
  it("shows the student bubble and thinking, streams the chat, then the building text", async () => {
    const seen: string[] = [];
    const t = await boot(async (_s, _m, onDelta) => {
      seen.push(t.state().bubbles.filter((b) => b.kind !== "workspace").map((b) => b.text).join("|"));
      onDelta("Mình đọc đề");
      seen.push(t.state().bubbles.findLast((b) => b.kind === "agent")!.text);
      onDelta(" là: x.\n```html\n<p>");
      seen.push(`${t.state().bubbles.findLast((b) => b.kind === "agent")!.text}/${t.state().building}`);
      onDelta("x</p>\n```");
      return DONE;
    });
    t.ws.actions.setInput("tìm x");
    await t.ws.actions.submit();
    expect(seen).toEqual([
      `tìm x|${copy.thinking}`,
      "Mình đọc đề",
      "Mình đọc đề là: x./true",
    ]);
    const s = t.state();
    expect(s.building).toBe(false);
    expect(s.html).toBe("<p>x</p>");
    expect(s.bubbles.map((b) => b.kind)).toEqual(["student", "agent"]);
  });

  it("keeps the bubble waiting while a block-only reply builds, then says built", async () => {
    const texts: string[] = [];
    const t = await boot(async (_s, _m, onDelta) => {
      onDelta("```html\n<p>x");
      texts.push(t.state().bubbles.findLast((b) => b.kind === "agent")!.text);
      onDelta("</p>\n```");
      return DONE;
    });
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    expect(texts).toEqual([copy.thinking]);
    expect(t.state().bubbles.at(-1)).toMatchObject({ kind: "agent", text: copy.built });
  });
});

describe("workspace turn", () => {
  async function withWorkspace(turn: Turn = reply(HTML_REPLY)) {
    const t = await boot(turn);
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    return t;
  }

  it("shows no bubble, and [silent] is stored without one", async () => {
    const t = await withWorkspace();
    t.api.turn.mockImplementation(reply("[silent]"));
    const before = t.state().bubbles.length;
    click(1);
    await vi.advanceTimersByTimeAsync(800);
    expect(String(lastContent(t.api))).toMatch(/^\[workspace\] /);
    expect(t.state().bubbles).toHaveLength(before);
    // The [silent] reply is kept in memory as a message, so it counts as a turn of the session.
    t.ws.actions.newProblem();
    expect(t.track).toHaveBeenCalledWith("new_problem_clicked", { turns_in_session: 2 }, "s1");
  });

  it("custom iframe events reach pending", async () => {
    const t = await withWorkspace();
    t.api.turn.mockClear();
    const win = {} as Window;
    post({ type: "answer_submitted", byStudent: true, gesture: 5 }, win);
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.api.turn).not.toHaveBeenCalled();
    customFrames.set(win, "none");
    post({ type: "answer_submitted", byStudent: true, gesture: 5 }, win);
    await vi.advanceTimersByTimeAsync(800);
    expect(t.api.turn).toHaveBeenCalled();
    expect(JSON.parse(String(lastContent(t.api)).slice("[workspace] ".length))).toEqual([
      expect.objectContaining({ type: "answer_submitted", workspace_id: "none" }),
    ]);
    customFrames.delete(win);
  });

  it("starts only from the iframe, only on a student gesture, flushed 800 ms after the first event", async () => {
    const t = await withWorkspace();
    t.api.turn.mockClear();
    post({ type: "a", byStudent: true, gesture: 1 }, {}); // wrong source
    window.dispatchEvent(new MessageEvent("message", { data: { event: { type: "a" } }, source: window }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.api.turn).not.toHaveBeenCalled();

    post({ type: "tick", byStudent: false }); // not a trigger on its own
    await vi.advanceTimersByTimeAsync(800);
    expect(t.api.turn).not.toHaveBeenCalled();

    click(10);
    await vi.advanceTimersByTimeAsync(799);
    expect(t.api.turn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.api.turn).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(String(lastContent(t.api)).slice("[workspace] ".length));
    expect(sent.map((e: { type: string }) => e.type)).toEqual(["tick", "answer_submitted"]);
  });

  it("keeps at most 20 events", async () => {
    const t = await withWorkspace();
    t.api.turn.mockClear();
    for (let i = 0; i < 25; i++) post({ type: `e${i}`, byStudent: false });
    click(20);
    await vi.advanceTimersByTimeAsync(800);
    const sent = JSON.parse(String(lastContent(t.api)).slice("[workspace] ".length));
    expect(sent).toHaveLength(20);
    expect(sent.at(-1).type).toBe("answer_submitted");
  });

  it("one gesture starts one turn", async () => {
    const t = await withWorkspace();
    t.api.turn.mockClear();
    click(5);
    await vi.advanceTimersByTimeAsync(800);
    click(5); // same gesture again
    await vi.advanceTimersByTimeAsync(800);
    expect(t.api.turn).toHaveBeenCalledTimes(1);
    click(6);
    await vi.advanceTimersByTimeAsync(800);
    expect(t.api.turn).toHaveBeenCalledTimes(2);
  });

  describe("when the page goes hidden", () => {
    const hide = () => {
      const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      state.mockRestore();
    };

    it("sends the waiting events at once, as a keepalive request, and the timer does not send them again", async () => {
      const t = await withWorkspace();
      t.api.turn.mockClear();
      click(10, "line_checked");
      await vi.advanceTimersByTimeAsync(100);
      hide();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.api.turn).toHaveBeenCalledTimes(1);
      expect(String(lastContent(t.api))).toContain("line_checked");
      expect(lastCall(t.api)[4]).toBe(true);
      await vi.advanceTimersByTimeAsync(2000);
      expect(t.api.turn).toHaveBeenCalledTimes(1);
    });

    it("a batch the timer sends is not a keepalive request", async () => {
      const t = await withWorkspace();
      t.api.turn.mockClear();
      click(10);
      await vi.advanceTimersByTimeAsync(800);
      expect(lastCall(t.api)[4]).not.toBe(true);
    });

    it("sends nothing when no student event is waiting", async () => {
      const t = await withWorkspace();
      t.api.turn.mockClear();
      hide();
      post({ type: "tick", byStudent: false });
      hide();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.api.turn).not.toHaveBeenCalled();
    });

    it("the next batch after a hidden flush still waits 800 ms", async () => {
      const t = await withWorkspace();
      t.api.turn.mockClear();
      click(10);
      hide();
      await vi.advanceTimersByTimeAsync(0);
      click(11);
      await vi.advanceTimersByTimeAsync(799);
      expect(t.api.turn).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(t.api.turn).toHaveBeenCalledTimes(2);
      expect(lastCall(t.api)[4]).not.toBe(true);
    });

    it("flushEvents sends the waiting events at once as a keepalive request, like going hidden", async () => {
      const t = await withWorkspace();
      t.api.turn.mockClear();
      t.ws.actions.flushEvents();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.api.turn).not.toHaveBeenCalled();
      click(10, "line_checked");
      t.ws.actions.flushEvents();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.api.turn).toHaveBeenCalledTimes(1);
      expect(String(lastContent(t.api))).toContain("line_checked");
      expect(lastCall(t.api)[4]).toBe(true);
      await vi.advanceTimersByTimeAsync(2000);
      expect(t.api.turn).toHaveBeenCalledTimes(1);
    });

    it("while a turn is running the events wait for it, as before", async () => {
      const gate = deferred();
      const t = await withWorkspace();
      t.api.turn.mockClear();
      t.api.turn.mockImplementationOnce(async () => {
        await gate.promise;
        return DONE;
      });
      click(10);
      await vi.advanceTimersByTimeAsync(800);
      click(11);
      hide();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.api.turn).toHaveBeenCalledTimes(1);
      gate.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.api.turn).toHaveBeenCalledTimes(2);
    });
  });

  it("queues one message with attachments behind a workspace turn and sends it when the turn ends", async () => {
    const t = await withWorkspace();
    const gate = deferred();
    t.api.turn.mockClear();
    t.api.turn.mockImplementationOnce(async () => {
      await gate.promise;
      return DONE;
    });
    click(1);
    await vi.advanceTimersByTimeAsync(800);
    expect(t.state().busy).toBe(true);
    expect(t.state().typedTurn).toBe(false);

    await t.ws.actions.pickPhoto(new Blob(["x"]), "composer_button");
    t.readPhoto.mockResolvedValueOnce({ data: "SECOND", bytes: 9, width: 4, height: 3, processMs: 2 });
    await t.ws.actions.pickPhoto(new Blob(["y"]), "composer_button");
    t.ws.actions.setInput("câu hỏi");
    await t.ws.actions.submit();
    expect(t.state().queued).toBe(true);
    expect(t.state().sendDisabled).toBe(true);
    expect(t.state().bubbles.at(-1)).toMatchObject({ kind: "student", text: "câu hỏi", photos: ["PHOTO", "SECOND"] });
    expect(t.track).toHaveBeenCalledWith("message_sent", expect.objectContaining({ queued: true, photo_count: 2 }), "s1");

    // A second message while one is queued is ignored.
    t.ws.actions.setInput("khác");
    await t.ws.actions.submit();
    expect(t.api.turn).toHaveBeenCalledTimes(1);

    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.api.turn).toHaveBeenCalledTimes(2);
    expect(lastContent(t.api)).toMatchObject([
      { type: "image", source: { data: "PHOTO" } },
      { type: "image", source: { data: "SECOND" } },
      { type: "text", text: "câu hỏi" },
    ]);
    expect(t.state().queued).toBe(false);
  });

  it("shows a note, not an error bubble, when a workspace turn fails", async () => {
    const t = await withWorkspace();
    t.api.turn.mockRejectedValueOnce(new TurnError("upstream", "boom"));
    click(1);
    await vi.advanceTimersByTimeAsync(800);
    expect(t.state().bubbles.at(-1)).toMatchObject({ kind: "note", text: copy.errConnect() });
    expect(t.state().hasMessages).toBe(true);
    // The failed user message was popped: one turn (two messages) remains.
    t.ws.actions.newProblem();
    expect(t.track).toHaveBeenCalledWith("new_problem_clicked", { turns_in_session: 1 }, "s1");
  });
});

describe("photo attachments", () => {
  it("appends up to the limit, drops an extra photo, and removes by index", async () => {
    const t = await boot();
    const photos = Array.from({ length: MAX_PHOTOS }, (_, i) => `PHOTO${i}`);
    for (const data of photos) {
      t.readPhoto.mockResolvedValueOnce({ data, bytes: 9, width: 4, height: 3, processMs: 2 });
      await t.ws.actions.pickPhoto(new Blob([data]), "composer_button");
    }
    await t.ws.actions.pickPhoto(new Blob(["extra"]), "composer_button");
    expect(t.readPhoto).toHaveBeenCalledTimes(MAX_PHOTOS);
    expect(t.state()).toMatchObject({ photos, screen: "empty" });
    expect(t.state().bubbles.at(-1)).toMatchObject({ kind: "note", text: copy.photoLimit(MAX_PHOTOS) });
    expect(t.track.mock.calls.filter(([event]) => event === "photo_picked").map(([, props]) => props.count)).toEqual([1, 2, 3, 4]);

    t.ws.actions.removePhoto(1);
    expect(t.state().photos).toEqual(photos.filter((_, i) => i !== 1));
  });

  it("sends the images in order followed by the text", async () => {
    const t = await boot();
    const photos = ["FIRST", "SECOND", "THIRD"];
    for (const data of photos) {
      t.readPhoto.mockResolvedValueOnce({ data, bytes: 9, width: 4, height: 3, processMs: 2 });
      await t.ws.actions.pickPhoto(new Blob([data]), "composer_button");
    }
    t.ws.actions.setInput("ghi chú");
    await t.ws.actions.submit();
    expect(lastContent(t.api)).toEqual([
      ...photos.map((data) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })),
      { type: "text", text: "ghi chú" },
    ]);
    expect(t.state().photos).toEqual([]);
    expect(t.state().bubbles[0]).toMatchObject({ kind: "student", photos, text: "ghi chú" });
    expect(t.track).toHaveBeenCalledWith("message_sent", expect.objectContaining({ has_photo: true, photo_count: 3 }), null);
  });
});

describe("failure of a typed turn", () => {
  it("keeps the failed message in the log and retries the same content and pending events", async () => {
    const t = await boot(reply(HTML_REPLY));
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    await t.ws.actions.pickPhoto(new Blob(["x"]), "composer_button");
    t.readPhoto.mockResolvedValueOnce({ data: "SECOND", bytes: 9, width: 4, height: 3, processMs: 2 });
    await t.ws.actions.pickPhoto(new Blob(["y"]), "composer_button");
    t.ws.actions.setInput("câu hỏi");
    post({ type: "tick", byStudent: false }); // a pending event with its flush timer
    t.api.turn.mockRejectedValueOnce(new TurnError("upstream", "boom"));

    await t.ws.actions.submit();
    const s = t.state();
    const failed = s.bubbles.at(-1)!;
    expect(s.bubbles.slice(2)).toEqual([expect.objectContaining({
      kind: "student", failed: copy.errConnect(), text: "câu hỏi", photos: ["PHOTO", "SECOND"],
    })]);
    expect(s.input).toBe("");
    expect(s.photos).toEqual([]);
    expect(s.hasMessages).toBe(true);
    const originalContent = lastContent(t.api);

    // The stale timer must not fire the restored events alone.
    t.api.turn.mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.api.turn).not.toHaveBeenCalled();

    // Retry with the same content while a new draft and photo are in the composer.
    t.ws.actions.setInput("bản nháp");
    t.readPhoto.mockResolvedValueOnce({ data: "DRAFT", bytes: 9, width: 4, height: 3, processMs: 2 });
    await t.ws.actions.pickPhoto(new Blob(["draft"]), "composer_button");
    t.api.turn.mockRejectedValueOnce(new TurnError("upstream", "retry failed"));
    const retry = t.ws.actions.retry(failed.id);
    expect(t.state().bubbles.find((b) => b.id === failed.id)).toMatchObject({ failed: null });
    await retry;
    expect(t.state().bubbles.find((b) => b.id === failed.id)).toMatchObject({ failed: copy.errConnect() });
    expect(lastContent(t.api)).toEqual(originalContent);
    expect(lastContent(t.api)).toMatchObject([
      { type: "image", source: { data: "PHOTO" } },
      { type: "image", source: { data: "SECOND" } },
      { type: "text", text: expect.stringMatching(/^\[workspace\] [\s\S]*"tick"[\s\S]*\n\ncâu hỏi$/) },
    ]);
    expect(t.state()).toMatchObject({ input: "bản nháp", photos: ["DRAFT"] });
    expect(t.track).toHaveBeenCalledWith("turn_retried", {}, "s1");

    t.api.turn.mockImplementation(reply("ok"));
    await t.ws.actions.retry(failed.id);
    expect(lastContent(t.api)).toEqual(originalContent);
    expect(t.state().bubbles.filter((b) => b.kind === "student").map((b) => [b.id, b.failed])).toEqual([
      [s.bubbles[0].id, null], [failed.id, null],
    ]);
  });

  it("only retries the latest failed student bubble while idle", async () => {
    const t = await boot();
    t.api.turn.mockRejectedValueOnce(new TurnError("upstream", "failed"));
    t.ws.actions.setInput("first");
    await t.ws.actions.submit();
    const firstId = t.state().bubbles[0].id;

    const gate = deferred();
    t.api.turn.mockImplementationOnce(async () => { await gate.promise; return DONE; });
    click(1);
    await vi.advanceTimersByTimeAsync(800);
    expect(t.state().busy).toBe(true);
    await t.ws.actions.retry(firstId);
    expect(t.api.turn).toHaveBeenCalledTimes(2);
    expect(t.state().bubbles[0]).toMatchObject({ failed: copy.errConnect() });
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);

    t.api.turn.mockRejectedValueOnce(new TurnError("upstream", "failed again"));
    t.ws.actions.setInput("second");
    await t.ws.actions.submit();
    await t.ws.actions.retry(firstId);
    expect(t.api.turn).toHaveBeenCalledTimes(3);
    expect(t.track).not.toHaveBeenCalledWith("turn_retried", expect.anything(), expect.anything());
  });

  it.each([
    ["413", new ApiError(413, "too_large", "x"), copy.errTooLong, { status: 413, code: "too_large" }],
    ["429 minutes round up", new ApiError(429, "rate_limited", "x", 61), copy.errRateLimited(2), { status: 429, code: "rate_limited" }],
    ["429 at least a minute", new ApiError(429, "rate_limited", "x", 1), copy.errRateLimited(1), { status: 429, code: "rate_limited" }],
    ["503", new ApiError(503, "budget_exhausted", "x"), copy.errBudget, { status: 503, code: "budget_exhausted" }],
    ["409", new ApiError(409, "session_ended", "x"), copy.errEnded, { status: 409, code: "session_ended" }],
    ["API error", new ApiError(502, "upstream", "private server details"), copy.errConnect(), { status: 502, code: "upstream" }],
    ["stream code", new TurnError("model_refusal", "declined"), copy.errConnect(), { code: "model_refusal" }],
    ["network", new TypeError("Failed to fetch"), copy.errConnect(), { code: "network" }],
  ])("maps %s to its copy and tracks turn_failed", async (_name, error, text, props) => {
    const t = await boot(async () => {
      throw error;
    });
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    expect(t.state().bubbles).toEqual([expect.objectContaining({ kind: "student", failed: text })]);
    expect(text).not.toContain(error.message);
    expect(t.track).toHaveBeenCalledWith("turn_failed", props, expect.anything());
  });
});

describe("focusInput", () => {
  it("a successful typed turn asks for focus without revealing", async () => {
    const t = await boot();
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    expect(t.focus).toHaveBeenCalledTimes(1);
    expect(t.focus.mock.calls[0][0]).toBeFalsy();
  });

  it("a failed typed turn asks for focus without revealing the drawer", async () => {
    const t = await boot();
    t.api.turn.mockRejectedValueOnce(new TurnError("upstream", "boom"));
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    expect(t.focus).toHaveBeenLastCalledWith(false);
  });

  it("Sửa lại đề and Gõ đề bài reveal; removing the photo does not", async () => {
    const t = await boot();
    t.ws.actions.correctRestate();
    expect(t.focus).toHaveBeenLastCalledWith(true);
    t.focus.mockClear();
    t.ws.actions.typeProblemClicked();
    expect(t.focus).toHaveBeenLastCalledWith(true);
    t.focus.mockClear();
    await t.ws.actions.pickPhoto(new Blob(["x"]), "paste");
    t.ws.actions.removePhoto(0);
    expect(t.focus.mock.calls[0][0]).toBeFalsy();
  });
});

describe("session lifecycle", () => {
  it("falls back to a randomly chosen starter when surprise opening fails", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.9);
    try {
      const t = await boot();
      await t.ws.actions.startSurprise();
      expect(t.api.openStarter).toHaveBeenNthCalledWith(1, "surprise");
      expect(t.api.openStarter).toHaveBeenNthCalledWith(2, "geometry");
      expect(lastContent(t.api)).toBe(copy.starterPrompts.geometry);
    } finally {
      random.mockRestore();
    }
  });

  it("opens a selected surprise id before resuming it", async () => {
    const t = setup();
    t.api.openStarter.mockResolvedValueOnce({ sessionId: "selected-session" });
    await t.ws.actions.startSurprise("lesson-1");
    expect(t.api.openStarter).toHaveBeenCalledExactlyOnceWith("surprise", "lesson-1");
    expect(t.api.resumeSession).toHaveBeenCalledWith("selected-session");
    expect(t.reload).toHaveBeenCalledOnce();
  });

  it("resumes and reloads an opened surprise", async () => {
    const t = await boot();
    t.api.openStarter.mockResolvedValueOnce({ sessionId: "surprise-session" });
    await t.ws.actions.startSurprise();
    expect(t.api.openStarter).toHaveBeenCalledWith("surprise");
    expect(t.api.resumeSession).toHaveBeenCalledWith("surprise-session");
    expect(t.reload).toHaveBeenCalledOnce();
    expect(t.api.turn).not.toHaveBeenCalled();
  });

  it("reloads an opened surprise even when resume fails", async () => {
    const t = await boot();
    t.api.openStarter.mockResolvedValueOnce({ sessionId: "surprise-session" });
    t.api.resumeSession.mockRejectedValueOnce(new Error("offline"));
    await t.ws.actions.startSurprise();
    expect(t.reload).toHaveBeenCalledOnce();
    expect(t.api.openStarter).toHaveBeenCalledOnce();
  });

  it("opens a prebuilt starter without a turn", async () => {
    const t = await boot();
    t.api.openStarter.mockResolvedValueOnce({ sessionId: "s9" });
    await t.ws.actions.startStarter("geometry");
    expect(t.api.openStarter).toHaveBeenCalledWith("geometry");
    expect(t.api.resumeSession).toHaveBeenCalledWith("s9");
    expect(t.reload).toHaveBeenCalledOnce();
    expect(t.api.turn).not.toHaveBeenCalled();
  });

  it("falls back to the live build when the starter is not built", async () => {
    const t = await boot();
    await t.ws.actions.startStarter("geometry");
    expect(t.api.turn).toHaveBeenCalledOnce();
    expect(lastContent(t.api)).toBe(copy.starterPrompts.geometry);
    expect(t.reload).not.toHaveBeenCalled();
  });

  it("reloads when resuming the opened starter fails", async () => {
    const t = await boot();
    t.api.openStarter.mockResolvedValueOnce({ sessionId: "s9" });
    t.api.resumeSession.mockRejectedValueOnce(new Error("offline"));
    await t.ws.actions.startStarter("geometry");
    expect(t.api.turn).not.toHaveBeenCalled();
    expect(t.reload).toHaveBeenCalledOnce();
  });

  it("ignores a second tap while the first is in flight", async () => {
    const gate = deferred();
    const t = await boot();
    t.api.openStarter.mockImplementationOnce(async () => { await gate.promise; return { sessionId: "s9" }; });
    const first = t.ws.actions.startStarter("geometry");
    await t.ws.actions.startStarter("derivative");
    expect(t.api.openStarter).toHaveBeenCalledOnce();
    gate.resolve();
    await first;
    expect(t.reload).toHaveBeenCalledOnce();
  });

  it("creates a session once, with started_via from photo, starter or typed", async () => {
    const t = await boot();
    await t.ws.actions.pickPhoto(new Blob(["x"]), "snap_button");
    await t.ws.actions.submit();
    expect(t.api.createSession).toHaveBeenLastCalledWith("photo");
    t.ws.actions.setInput("again");
    await t.ws.actions.submit();
    expect(t.api.createSession).toHaveBeenCalledTimes(1);
    expect(t.api.turn.mock.calls.map((c) => c[0])).toEqual(["s1", "s1"]);

    t.ws.actions.newProblem();
    await t.ws.actions.startStarter("geometry");
    expect(t.api.createSession).toHaveBeenLastCalledWith("starter_geometry");
    t.ws.actions.newProblem();
    t.ws.actions.setInput("typed");
    await t.ws.actions.submit();
    expect(t.api.createSession).toHaveBeenLastCalledWith("typed");
  });

  it("Bài mới bumps newProblemCount on each reset, also while a turn runs", async () => {
    const gate = deferred();
    const t = await boot(async () => {
      await gate.promise;
      return DONE;
    });
    expect(t.state().newProblemCount).toBe(0);
    t.ws.actions.setInput("x");
    const sending = t.ws.actions.submit();
    t.ws.actions.newProblem(); // mid-turn: allowed, the turn is abandoned
    expect(t.state().newProblemCount).toBe(1);
    expect(t.state().busy).toBe(false);
    gate.resolve();
    await sending;
    expect(t.state().newProblemCount).toBe(1);
    t.ws.actions.newProblem();
    expect(t.state().newProblemCount).toBe(2);
  });

  describe("switching away mid-turn: a late result never lands in the new session", () => {
    const WS_EVENT = { event: "workspace" as const, workspaceId: "S9", phase: "solve" as const, doc: fixtures["solve-tangent.json"] };
    const slowTurn = (gate: ReturnType<typeof deferred>, tail?: (onDelta: (t: string) => void, onEvent?: (e: TurnEvent) => void) => void): Turn =>
      async (_s, _m, onDelta, onEvent) => {
        onDelta("Mình đọc");
        await gate.promise;
        tail?.(onDelta, onEvent);
        return DONE;
      };

    it("drops the old turn's deltas, events and workspace, and starts the next message at once", async () => {
      const gate = deferred();
      const t = await boot(slowTurn(gate, (onDelta, onEvent) => {
        onEvent?.(WS_EVENT);
        onDelta(" đề là: x.\n```html\n<p>old</p>\n```");
      }));
      t.ws.actions.setInput("bài cũ");
      const old = t.ws.actions.submit();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.state().busy).toBe(true);
      t.ws.actions.newProblem();
      expect(t.api.endSession).toHaveBeenCalledWith("s1", "new_problem");
      expect(t.state()).toMatchObject({ busy: false, bubbles: [], tabs: [], html: null, hasMessages: false, screen: "empty" });

      // The next message in the new session is not queued behind the abandoned turn.
      const gate2 = deferred();
      t.api.turn.mockImplementation(slowTurn(gate2));
      t.ws.actions.setInput("bài mới");
      const fresh = t.ws.actions.submit();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.api.createSession).toHaveBeenCalledTimes(2);
      expect(t.api.turn.mock.calls.at(-1)![0]).toBe("s2");
      expect(t.state().busy).toBe(true);

      gate.resolve(); // the old turn finishes now
      await old;
      expect(t.state().tabs).toEqual([]); // its workspace did not arrive
      expect(t.state().html).toBeNull();
      expect(t.state().busy).toBe(true); // and it did not release the new turn's busy
      expect(t.state().bubbles.map((b) => b.kind)).toEqual(["student", "agent"]); // only the new session's own bubbles
      expect(t.state().bubbles[0]).toMatchObject({ kind: "student", text: "bài mới" });
      expect(JSON.stringify(t.state().bubbles)).not.toContain("old");

      gate2.resolve();
      await fresh;
      expect(t.state().busy).toBe(false);
    });

    it("an old turn that fails late adds no error bubble, restores no input and tracks nothing", async () => {
      const gate = deferred();
      const t = await boot(async (_s, _m, onDelta) => {
        onDelta("...");
        await gate.promise;
        throw new TurnError("upstream", "boom");
      });
      t.ws.actions.setInput("bài cũ");
      const old = t.ws.actions.submit();
      await vi.advanceTimersByTimeAsync(0);
      t.ws.actions.newProblem();
      t.track.mockClear();
      gate.resolve();
      await old;
      expect(t.state().bubbles).toEqual([]);
      expect(t.state().input).toBe("");
      expect(t.track).not.toHaveBeenCalledWith("turn_failed", expect.anything(), expect.anything());
      expect(t.state().busy).toBe(false);
    });

    it("an old turn that fails with stream_lost does not recover into the new session", async () => {
      const gate = deferred();
      const t = await boot(async (_s, _m, onDelta) => {
        onDelta("...");
        await gate.promise;
        throw new TurnError("stream_lost", "lost");
      });
      t.ws.actions.setInput("bài cũ");
      const old = t.ws.actions.submit();
      await vi.advanceTimersByTimeAsync(0);
      t.ws.actions.newProblem();
      t.api.turnStatus.mockClear();
      gate.resolve();
      await old;
      await vi.advanceTimersByTimeAsync(5000);
      expect(t.api.turnStatus).not.toHaveBeenCalled();
      expect(t.state()).toMatchObject({ bubbles: [], tabs: [], busy: false, screen: "empty" });
    });

    it("a message queued behind the abandoned turn is dropped with it", async () => {
      const gate = deferred();
      const t = await boot(slowTurn(gate));
      t.ws.actions.setInput("bài cũ");
      const old = t.ws.actions.submit();
      await vi.advanceTimersByTimeAsync(0);
      t.ws.actions.setInput("xếp hàng");
      void t.ws.actions.submit(); // queued behind the running turn
      t.ws.actions.newProblem();
      t.api.turn.mockClear();
      gate.resolve();
      await old;
      await vi.advanceTimersByTimeAsync(2000);
      expect(t.api.turn).not.toHaveBeenCalled();
      expect(t.state().bubbles).toEqual([]);
    });

    it("a same-session recovery still releases busy and shows the error (history_conflict)", async () => {
      const t = await boot();
      t.ws.actions.setInput("x");
      await t.ws.actions.submit();
      t.api.currentSession.mockResolvedValueOnce({ sessionId: "other", messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }], html: null, tabs: [], activeId: null } as never);
      t.api.turn.mockRejectedValueOnce(new TurnError("history_conflict", "history changed"));
      t.ws.actions.setInput("y");
      await t.ws.actions.submit();
      expect(t.state().busy).toBe(false);
      expect(t.state().bubbles.at(-1)).toMatchObject({ kind: "student", text: "y", failed: copy.errConnect() });
      expect(t.state().input).toBe("");
    });
  });

  it("Bài mới ends the session and resets, and nothing is kept in localStorage", async () => {
    const t = await boot();
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    t.ws.actions.newProblem();
    expect(t.api.endSession).toHaveBeenCalledWith("s1", "new_problem");
    expect(localStorage.length).toBe(0);
    expect(t.state()).toMatchObject({ bubbles: [], html: null, hasMessages: false, screen: "empty" });
    expect(t.track).toHaveBeenCalledWith("new_problem_clicked", { turns_in_session: 1 }, "s1");
  });

  it("on 409 session_ended it opens a new session and the resend uses it", async () => {
    const t = await boot();
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    t.api.turn.mockRejectedValueOnce(new ApiError(409, "session_ended", "x"));
    t.ws.actions.setInput("y");
    await t.ws.actions.submit();
    expect(t.api.createSession).toHaveBeenCalledTimes(2);
    const failed = t.state().bubbles.at(-1)!;
    expect(failed).toMatchObject({ kind: "student", text: "y", failed: copy.errEnded });
    await t.ws.actions.retry(failed.id);
    expect(lastCall(t.api)[0]).toBe("s2");
  });
});

describe("restore from the server", () => {
  const photos = ["PHOTO", "SECOND", "THIRD"];
  const photoMessage = {
    role: "user",
    content: [
      ...photos.map((data) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })),
      { type: "text", text: "ghi chú" },
    ],
  };
  const SERVER_SESSION: Current = {
    sessionId: "srv1",
    messages: [
      photoMessage,
      { role: "assistant", content: HTML_REPLY },
      { role: "user", content: '[workspace] [{"type":"answer_submitted"}]' },
      { role: "assistant", content: "[silent]" },
    ],
    html: "<p>x</p>",
    tabs: [],
    activeId: null,
  };

  it("starts a new problem after returning from at least 30 minutes away", async () => {
    localStorage.setItem("dfriend.hiddenAt", String(1000 - 31 * 60_000));
    const t = await boot(undefined, SERVER_SESSION);
    expect(t.state()).toMatchObject({ screen: "empty", bubbles: [], hasMessages: false });
    expect(t.api.endSession).toHaveBeenCalledWith("srv1", "abandoned");
    expect(t.track).not.toHaveBeenCalledWith("session_restored", expect.anything());
  });

  it("restores after a short absence", async () => {
    localStorage.setItem("dfriend.hiddenAt", String(1000 - 5 * 60_000));
    const t = await boot(undefined, SERVER_SESSION);
    expect(t.state()).toMatchObject({ screen: "workspace", hasMessages: true });
    expect(t.api.endSession).not.toHaveBeenCalled();
  });

  it("restores when there is no recorded absence", async () => {
    const t = await boot(undefined, SERVER_SESSION);
    expect(t.state()).toMatchObject({ screen: "workspace", hasMessages: true });
    expect(t.api.endSession).not.toHaveBeenCalled();
  });

  it("records pagehide for a subsequent reload", async () => {
    const t = await boot(undefined, SERVER_SESSION);
    window.dispatchEvent(new Event("pagehide"));
    expect(localStorage.getItem("dfriend.hiddenAt")).not.toBeNull();
    t.detach();
    t.advanceClock(31 * 60_000);
    const reloaded = t.make();
    cleanup.push(reloaded.detach);
    await vi.advanceTimersByTimeAsync(0);
    expect(reloaded.ws.getState()).toMatchObject({ screen: "empty", hasMessages: false });
    expect(t.api.endSession).toHaveBeenCalledWith("srv1", "abandoned");
  });

  it("starts a new problem when a hidden tab returns after 31 minutes", async () => {
    const t = await boot(undefined, SERVER_SESSION);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    t.advanceClock(31 * 60_000);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    visibility.mockRestore();
    expect(t.state()).toMatchObject({ screen: "empty", bubbles: [], hasMessages: false, newProblemCount: 0 });
    expect(t.api.endSession).toHaveBeenCalledWith("srv1", "abandoned");
    expect(t.track.mock.calls.some((call) => call[0] === "new_problem_clicked")).toBe(false);
  });

  it("does not reset a busy turn when a hidden tab returns", async () => {
    const gate = deferred();
    const t = await boot(async () => { await gate.promise; return DONE; }, SERVER_SESSION);
    t.ws.actions.setInput("tiếp");
    const sending = t.ws.actions.submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state().busy).toBe(true);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    t.advanceClock(31 * 60_000);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    visibility.mockRestore();
    expect(t.state()).toMatchObject({ busy: true, hasMessages: true, sessionId: "srv1" });
    expect(t.api.endSession).not.toHaveBeenCalled();
    gate.resolve();
    await sending;
  });

  it("restores bubbles and the workspace html from currentSession on init", async () => {
    const t = await boot(undefined, SERVER_SESSION);
    const s = t.state();
    expect(t.api.currentSession).toHaveBeenCalledTimes(1);
    expect(s.ready).toBe(true);
    expect(s.bubbles.map((b) => b.kind)).toEqual(["student", "agent"]);
    expect(s.bubbles[0]).toMatchObject({ text: "ghi chú", photos });
    expect(s.html).toBe("<p>x</p>");
    expect(s.screen).toBe("workspace");
    expect(s.hasMessages).toBe(true);
    expect(t.track).toHaveBeenCalledWith("session_restored", { messages: 4, has_workspace: true });
    expect(s.restateChips).toBe(false);
  });

  describe("a turn still running from before the page loaded", () => {
    const FINISHED: Current = {
      ...SERVER_SESSION,
      messages: [...SERVER_SESSION.messages, { role: "user", content: "luyện" }, { role: "assistant", content: "xong" }],
    };
    // The page restores while the server still runs the turn; `ends` settles the second status check.
    const start = async (saved: Current | null) => {
      const t = setup(reply("ok"), SERVER_SESSION);
      cleanup.push(t.detach);
      const ends = deferred();
      t.api.turnStatus.mockResolvedValueOnce(true).mockImplementationOnce(() => ends.promise.then(() => false));
      t.api.currentSession.mockResolvedValueOnce(saved as never); // init already read SERVER_SESSION; this is recover's read
      await vi.advanceTimersByTimeAsync(0);
      return { t, ends };
    };

    it("shows it building and sends nothing until it is saved, then shows the saved session", async () => {
      const { t, ends } = await start(FINISHED);
      expect(t.api.turnStatus).toHaveBeenCalledWith("srv1");
      expect(t.state()).toMatchObject({ busy: true, building: true, inputDisabled: true });
      expect(t.state().bubbles.at(-1)).toMatchObject({ kind: "workspace", workspaceId: null, state: "building" });
      t.ws.actions.setInput("tiếp");
      await t.ws.actions.submit();
      expect(t.api.turn).not.toHaveBeenCalled();

      ends.resolve();
      await vi.advanceTimersByTimeAsync(0);
      const s = t.state();
      expect(s).toMatchObject({ busy: false, building: false, inputDisabled: false });
      expect(s.bubbles.at(-1)).toMatchObject({ kind: "agent", text: "xong" });
      expect(s.bubbles.some((b) => b.kind === "workspace" && b.state === "building")).toBe(false);
    });

    it("drops the building card when the turn saved nothing", async () => {
      const { t, ends } = await start(null);
      ends.resolve();
      await vi.advanceTimersByTimeAsync(0);
      const s = t.state();
      expect(s.busy).toBe(false);
      expect(s.bubbles.map((b) => b.kind)).toEqual(["student", "agent"]);
    });


    it("stops waiting when the student starts a new problem", async () => {
      const { t, ends } = await start(FINISHED);
      t.ws.actions.newProblem();
      ends.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.state()).toMatchObject({ busy: false, hasMessages: false });
    });
  });

  // GET /sessions/current while the very first turn runs: the session, but no messages and no tabs yet.
  describe("the first build, with nothing saved yet", () => {
    const EMPTY: Current = { sessionId: "srv1", messages: [], html: null, tabs: [], activeId: null };
    const BUILT: Current = {
      sessionId: "srv1",
      messages: [{ role: "user", content: "P = 30" }, { role: "assistant", content: "xong" }],
      html: "<p>x</p>",
      tabs: [],
      activeId: null,
    };
    const start = async (afterwards: Current | null, hiddenFor = 0) => {
      if (hiddenFor) localStorage.setItem("dfriend.hiddenAt", String(1000 - hiddenFor));
      const t = setup(reply("ok"), EMPTY);
      cleanup.push(t.detach);
      const ends = deferred();
      t.api.turnStatus.mockResolvedValueOnce(true).mockImplementationOnce(() => ends.promise.then(() => false));
      t.api.currentSession.mockResolvedValueOnce(afterwards as never); // init already read EMPTY; this is recover's read
      await vi.advanceTimersByTimeAsync(0);
      return { t, ends };
    };

    it("shows the building state, not home, and shows the problem when the turn ends", async () => {
      const { t, ends } = await start(BUILT);
      expect(t.state()).toMatchObject({ screen: "building", busy: true, building: true, inputDisabled: true, sessionId: "srv1" });
      ends.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.state()).toMatchObject({ screen: "workspace", busy: false, html: "<p>x</p>", hasMessages: true });
      expect(t.reload).not.toHaveBeenCalled();
    });

    it("holds new sends while it runs", async () => {
      const { t } = await start(BUILT);
      t.ws.actions.setInput("tiếp");
      await t.ws.actions.submit();
      expect(t.api.turn).not.toHaveBeenCalled();
    });

    it("goes back to the home screen when the turn ends with nothing saved", async () => {
      const { t, ends } = await start(EMPTY);
      ends.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.state()).toMatchObject({ screen: "empty", busy: false, building: false, hasMessages: false, inputDisabled: false });
      expect(t.state().bubbles).toEqual([]);
      t.ws.actions.setInput("bài mới");
      await t.ws.actions.submit();
      expect(t.api.turn).toHaveBeenCalledTimes(1);
    });

    it("is not ended by the away timeout while it still builds", async () => {
      const { t, ends } = await start(BUILT, 31 * 60_000);
      expect(t.api.endSession).not.toHaveBeenCalled();
      expect(t.state()).toMatchObject({ screen: "building", busy: true });
      ends.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.state().screen).toBe("workspace");
    });

    it("treats an empty session nobody builds in like no session", async () => {
      const t = await boot(undefined, EMPTY); // turnStatus answers false
      expect(t.api.turnStatus).toHaveBeenCalledWith("srv1");
      expect(t.state()).toMatchObject({ screen: "empty", busy: false, ready: true, sessionId: null, hasMessages: false });
    });

    it("shows the problem when the turn ended between the read and the status check", async () => {
      const t = setup(reply("ok"), EMPTY);
      cleanup.push(t.detach);
      t.api.currentSession.mockResolvedValueOnce(BUILT as never); // the second read; the first (EMPTY) is already made
      await vi.advanceTimersByTimeAsync(0);
      expect(t.state()).toMatchObject({ screen: "workspace", busy: false, html: "<p>x</p>", hasMessages: true, sessionId: "srv1" });
      expect(t.api.currentSession).toHaveBeenCalledTimes(2);
    });

    it("keeps waiting for a slow build: three minutes in, it is still the building state", async () => {
      const t = setup(reply("ok"), EMPTY);
      cleanup.push(t.detach);
      let polls = 0;
      t.api.turnStatus.mockImplementation(async () => {
        t.advanceClock(1000); // each status check is a second later
        return ++polls <= 190; // init's check plus about 190 s of polling
      });
      t.api.currentSession.mockResolvedValueOnce(BUILT as never);
      await vi.advanceTimersByTimeAsync(0);
      expect(polls).toBeGreaterThan(150);
      expect(t.state()).toMatchObject({ screen: "workspace", busy: false, html: "<p>x</p>" });
    });

    it("stays on home against a backend that still answers 204", async () => {
      const t = await boot(undefined, null);
      expect(t.api.turnStatus).not.toHaveBeenCalled();
      expect(t.state()).toMatchObject({ screen: "empty", busy: false, ready: true });
    });
  });

  it("a restored sheet session exposes its sheet, and any other session has none", async () => {
    const sheet = { id: "sh1", title: "Ôn tập HK1", position: 2, count: 12 };
    expect((await boot(undefined, { ...SERVER_SESSION, sheet })).state().sheet).toEqual(sheet);
    expect((await boot(undefined, SERVER_SESSION)).state().sheet).toBeNull();
    expect((await boot()).state().sheet).toBeNull();
  });

  it("Bài mới leaves the sheet", async () => {
    const t = await boot(undefined, { ...SERVER_SESSION, sheet: { id: "sh1", title: "Ôn tập", position: 1, count: 3 } });
    t.ws.actions.newProblem();
    expect(t.state().sheet).toBeNull();
  });

  it("continues the restored session: the next turn uses its id and creates no session", async () => {
    const t = await boot(reply("ok"), SERVER_SESSION);
    t.ws.actions.setInput("tiếp");
    await t.ws.actions.submit();
    expect(t.api.createSession).not.toHaveBeenCalled();
    expect(lastCall(t.api)[0]).toBe("srv1");
    expect(lastCall(t.api)[1]).toEqual({ role: "user", content: "tiếp" });
  });

  it("starts empty when currentSession returns nothing, after the guest call", async () => {
    const t = await boot();
    expect(t.state()).toMatchObject({ ready: true, screen: "empty", bubbles: [] });
    expect(t.api.createGuest).toHaveBeenCalledTimes(1);
    expect(t.track).toHaveBeenCalledWith("empty_state_shown", {}, null);
  });

  it("does not wait for the guest call before reading the current session", async () => {
    const t = setup();
    t.detach();
    t.api.createGuest.mockReturnValue(new Promise(() => {}));
    t.api.currentSession.mockClear();
    const { ws } = t.make();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.api.currentSession).toHaveBeenCalledTimes(1);
    expect(ws.getState().ready).toBe(true);
  });

  it("app_opened carries the time to ready", async () => {
    vi.spyOn(performance, "now").mockReturnValue(812.6);
    const t = await boot();
    expect(t.track).toHaveBeenCalledWith("app_opened", expect.objectContaining({ ready_ms: 813 }));
  });

  it("starts empty when currentSession fails", async () => {
    const t = await boot(undefined, new TypeError("Failed to fetch"));
    expect(t.state()).toMatchObject({ ready: true, screen: "empty", bubbles: [], html: null });
    expect(t.track).toHaveBeenCalledWith("app_opened", expect.objectContaining({ restored: false }));
    expect(t.track).not.toHaveBeenCalledWith("session_restored", expect.anything());
  });

  it("app_opened.restored is true only when currentSession returned a session", async () => {
    const restored = await boot(undefined, SERVER_SESSION);
    expect(restored.track).toHaveBeenCalledWith(
      "app_opened",
      expect.objectContaining({ restored: true, viewport_w: expect.any(Number) }),
    );
    const empty = await boot();
    expect(empty.track).toHaveBeenCalledWith("app_opened", expect.objectContaining({ restored: false }));
  });

  it("a late currentSession does not clobber a turn that is already in flight", async () => {
    let resolveCurrent!: (c: Current) => void;
    const current = new Promise<Current | null>((res) => (resolveCurrent = res));
    const gate = deferred();
    const t = await boot(async (_s, _m, onDelta) => {
      await gate.promise;
      onDelta(HTML_REPLY);
      return DONE;
    }, current);
    expect(t.state().ready).toBe(false);

    // The student types while the restore request is still pending.
    t.ws.actions.setInput("x");
    const sent = t.ws.actions.submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state().busy).toBe(true);

    resolveCurrent(SERVER_SESSION);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state().ready).toBe(true);
    expect(t.state().bubbles.map((b) => b.kind)).toEqual(["student", "agent"]);
    expect(t.state().bubbles[0]).toMatchObject({ text: "x" });
    expect(t.state().html).toBeNull();

    gate.resolve();
    await sent;
    expect(t.api.turn.mock.calls.map((c) => c[0])).toEqual(["s1"]);
    expect(t.state().bubbles.map((b) => b.kind)).toEqual(["student", "agent"]);
    expect(t.state().html).toBe("<p>x</p>");
    t.ws.actions.newProblem();
    expect(t.track).toHaveBeenCalledWith("new_problem_clicked", { turns_in_session: 1 }, "s1");
    expect(t.track).toHaveBeenCalledWith("app_opened", expect.objectContaining({ restored: false }));
    expect(t.track).not.toHaveBeenCalledWith("session_restored", expect.anything());
  });

  it("after a history_conflict TurnError it reloads history from currentSession", async () => {
    const t = await boot();
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    expect(t.api.currentSession).toHaveBeenCalledTimes(1);

    // Another tab added a turn: the server's history now has four messages.
    t.api.currentSession.mockResolvedValueOnce(SERVER_SESSION as never);
    t.api.turn.mockRejectedValueOnce(new TurnError("history_conflict", "history changed"));
    t.ws.actions.setInput("y");
    await t.ws.actions.submit();

    expect(t.api.currentSession).toHaveBeenCalledTimes(2);
    const s = t.state();
    expect(s.bubbles.map((b) => b.kind)).toEqual(["student", "agent", "student"]);
    expect(s.bubbles[0]).toMatchObject({ text: "ghi chú", photos });
    const failed = s.bubbles.at(-1)!;
    expect(failed).toMatchObject({ kind: "student", text: "y", failed: copy.errConnect() });
    expect(s.input).toBe("");
    expect(s.html).toBe("<p>x</p>");

    // The resend goes to the restored session.
    t.api.turn.mockImplementation(reply("ok"));
    await t.ws.actions.retry(failed.id);
    expect(lastCall(t.api)[0]).toBe("srv1");
    expect(lastCall(t.api)[1]).toEqual({ role: "user", content: "y" });
  });
});

describe("a stream lost mid-turn (a locked phone)", () => {
  const SAVED = {
    sessionId: "s1",
    messages: [
      { role: "user", content: "x" },
      { role: "assistant", content: HTML_REPLY },
      { role: "user", content: "y" },
      { role: "assistant", content: "ok" },
    ],
    html: "<p>x</p>",
    tabs: [],
    activeId: null,
  };
  const lose = (t: Awaited<ReturnType<typeof boot>>) => {
    t.api.turn.mockRejectedValueOnce(new TurnError("stream_lost", "network error"));
  };

  it("waits for the build the server finishes, then shows the saved session", async () => {
    const t = await boot();
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();

    lose(t);
    t.api.turnStatus.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValue(false);
    t.api.currentSession.mockResolvedValueOnce(SAVED as never);
    t.ws.actions.setInput("y");
    await t.ws.actions.submit();

    expect(t.api.turnStatus).toHaveBeenCalledTimes(3);
    expect(t.api.turnStatus).toHaveBeenCalledWith("s1");
    const s = t.state();
    expect(s.bubbles.some((b) => b.kind === "error")).toBe(false);
    expect(s.input).toBe(""); // the turn was not lost, so nothing to resend
    expect(s.html).toBe("<p>x</p>");
    expect(s.busy).toBe(false);
  });

  it("falls back to the failure path when the server saved nothing", async () => {
    const t = await boot();
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();

    lose(t);
    t.api.currentSession.mockResolvedValueOnce(null);
    t.ws.actions.setInput("y");
    await t.ws.actions.submit();

    const s = t.state();
    expect(s.bubbles.at(-1)).toMatchObject({ kind: "student", text: "y", failed: copy.errConnect() });
    expect(s.input).toBe("");
  });

  it("gives up when the turn never finishes", async () => {
    const t = await boot();
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();

    lose(t);
    t.api.turnStatus.mockResolvedValue(true);
    t.ws.actions.setInput("y");
    await t.ws.actions.submit();

    expect(t.state().bubbles.at(-1)).toMatchObject({ kind: "student", text: "y", failed: copy.errConnect() });
    expect(t.state().input).toBe("");
  });

  it("gives up after five failed status checks in a row", async () => {
    const t = await boot();
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();

    lose(t);
    t.api.turnStatus.mockRejectedValue(new TypeError("offline"));
    t.ws.actions.setInput("y");
    await t.ws.actions.submit();

    expect(t.api.turnStatus).toHaveBeenCalledTimes(5);
    expect(t.state().bubbles.at(-1)).toMatchObject({ kind: "student", text: "y", failed: copy.errConnect() });
    expect(t.state().input).toBe("");
  });

  it("keeps waiting through a failed status check", async () => {
    const t = await boot();
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();

    lose(t);
    t.api.turnStatus.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue(false);
    t.api.currentSession.mockResolvedValueOnce(SAVED as never);
    t.ws.actions.setInput("y");
    await t.ws.actions.submit();

    expect(t.state().bubbles.some((b) => b.kind === "error")).toBe(false);
  });
});

describe("chips", () => {
  it("restate chips show on the last agent bubble until something happens", async () => {
    const t = await boot();
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    expect(t.state().restateChips).toBe(true);
    t.ws.actions.confirmRestate();
    expect(t.state().restateChips).toBe(false);
    expect(t.track).toHaveBeenCalledWith("restate_confirmed", {}, "s1");
    expect(t.api.turn).toHaveBeenCalledTimes(1); // "Đúng đề" sends no turn
  });

  it("a workspace event hides them, and 'Sửa lại đề' prefills the composer", async () => {
    const t = await boot();
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    post({ type: "tick", byStudent: false });
    expect(t.state().restateChips).toBe(false);

    const u = await boot();
    u.ws.actions.setInput("x");
    await u.ws.actions.submit();
    u.ws.actions.correctRestate();
    expect(u.state().input).toBe("Đề đúng là: ");
    expect(u.state().restateChips).toBe(false);
    expect(u.track).toHaveBeenCalledWith("restate_corrected", {}, "s1");
  });

  it("offer chips: yes sends a typed turn, later only hides; both are tracked", async () => {
    const t = await boot(reply("[offer] Có một bài tương tự."));
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    expect(t.state().offerChips).toBe(true);
    expect(t.state().bubbles.at(-1)).toMatchObject({ offer: true });

    await t.ws.actions.answerOffer(true);
    expect(lastContent(t.api)).toBe(copy.offerYesMessage);
    expect(t.track).toHaveBeenCalledWith("similar_offer_answered", { accepted: true }, "s1");

    const u = await boot(reply("[offer] Có một bài tương tự."));
    u.ws.actions.setInput("x");
    await u.ws.actions.submit();
    await u.ws.actions.answerOffer(false);
    expect(u.state().offerChips).toBe(false);
    expect(u.api.turn).toHaveBeenCalledTimes(1);
    expect(u.track).toHaveBeenCalledWith("similar_offer_answered", { accepted: false }, "s1");
  });
});

describe("next-topic offer", () => {
  const OFFER = "[offer] [opts: Học tiếp: Đạo hàm hàm hợp | Bài tương tự] Bạn xong rồi.";

  it("an offer with opts shows only the opts chips and tracks offered, then the tapped chip", async () => {
    const t = await boot(reply(OFFER));
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    expect(t.state().offerChips).toBe(false);
    expect(t.state().optChips).toEqual(["Học tiếp: Đạo hàm hàm hợp", "Bài tương tự"]);
    expect(t.track).toHaveBeenCalledWith("next_topic_offered", {}, "s1");

    t.api.turn.mockImplementationOnce(reply("Ok."));
    await t.ws.actions.answerOpt("Học tiếp: Đạo hàm hàm hợp");
    expect(t.track).toHaveBeenCalledWith("next_topic_accepted", { place: "chat" }, "s1");
    expect(lastContent(t.api)).toBe("Học tiếp: Đạo hàm hàm hợp");
  });

  it("the second chip is a similar problem", async () => {
    const t = await boot(reply(OFFER));
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    t.api.turn.mockImplementationOnce(reply("Ok."));
    await t.ws.actions.answerOpt("Bài tương tự");
    expect(t.track).toHaveBeenCalledWith("similar_problem_accepted", { place: "chat" }, "s1");
    expect(t.track).not.toHaveBeenCalledWith("next_topic_accepted", { place: "chat" }, "s1");
  });

  it.each([
    ["Học tiếp: Đạo hàm hàm hợp", "next_topic_accepted"],
    ["Bài tương tự", "similar_problem_accepted"],
  ] as const)("card acceptance of %s tracks its place and closes the live offer", async (label, event) => {
    const t = await boot(reply(OFFER));
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    expect(t.state().optChipKind).toBe("offer");
    expect(t.state().optChips).toContain(label);
    const gate = deferred();
    t.api.turn.mockImplementationOnce(async () => { await gate.promise; return DONE; });
    const sent = t.ws.actions.answerOpt(label, "card");
    await vi.advanceTimersByTimeAsync(0);
    expect(t.track).toHaveBeenCalledWith(event, { place: "card" }, "s1");
    expect(t.state().busy).toBe(true);
    expect(t.state().optChips).toBeNull();
    gate.resolve();
    await sent;
    expect(t.state().optChips).toBeNull();
    expect(lastContent(t.api)).toBe(label);
  });

  it("plain opts are not tracked as an offer", async () => {
    const t = await boot(reply("[opts: Có | Không] Bạn chắc chưa?"));
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    t.api.turn.mockImplementationOnce(reply("Ok."));
    await t.ws.actions.answerOpt("Có");
    expect(t.track).not.toHaveBeenCalledWith("next_topic_offered", {}, "s1");
    expect(t.track).not.toHaveBeenCalledWith("similar_problem_accepted", { place: "chat" }, "s1");
  });
});

describe("answer options", () => {
  it("optChips shows the latest agent opts until the student sends", async () => {
    const t = await boot(reply("[opts: Có | Không] Bạn chắc chưa?"));
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    expect(t.state().optChips).toEqual(["Có", "Không"]);

    t.api.turn.mockImplementationOnce(reply("Ok."));
    await t.ws.actions.answerOpt("Có");
    expect(t.state().bubbles.filter((b) => b.kind === "student").at(-1)).toMatchObject({ text: "Có" });
    expect(lastContent(t.api)).toBe("Có");
    expect(t.state().optChips).toBeNull();
  });

  it("optChips is null while busy", async () => {
    const gate = deferred();
    const t = await boot(async (_s, _m, onDelta) => {
      onDelta("[opts: Có | Không] Bạn chắc chưa?");
      await gate.promise;
      return DONE;
    });
    t.ws.actions.setInput("x");
    const sent = t.ws.actions.submit();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state().busy).toBe(true);
    expect(t.state().optChips).toBeNull();
    gate.resolve();
    await sent;
    expect(t.state().optChips).toEqual(["Có", "Không"]);
  });

  it("agent bubble carries ask", async () => {
    const t = await boot(reply("[why] Vì sao?"));
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    expect(t.state().bubbles.at(-1)).toMatchObject({ kind: "agent", ask: "why", opts: null });
  });

  describe("askPending", () => {
    it("is true while the latest agent bubble asks, with or without opts, even when busy", async () => {
      const t = await boot(reply("[how] Bạn làm sao?"));
      expect(t.state().askPending).toBe(false);
      t.ws.actions.setInput("x");
      await t.ws.actions.submit();
      expect(t.state().askPending).toBe(true); // no opts: the student answers by typing
      expect(t.state().optChips).toBeNull();
    });

    it("clears when the student answers with a chip", async () => {
      const t = await boot(reply("[why] [opts: Có | Không] Vì sao?"));
      t.ws.actions.setInput("x");
      await t.ws.actions.submit();
      expect(t.state().askPending).toBe(true);
      t.api.turn.mockImplementationOnce(reply("Ok."));
      await t.ws.actions.answerOpt("Có");
      expect(t.state().askPending).toBe(false);
    });

    it("clears when the student types a reply, before the reply finishes streaming", async () => {
      const t = await boot(reply("[how] Bạn làm sao?"));
      t.ws.actions.setInput("x");
      await t.ws.actions.submit();
      let during: boolean | null = null;
      t.api.turn.mockImplementationOnce(async (_s, _m, onDelta) => {
        during = t.state().askPending;
        onDelta("Ok.");
        return DONE;
      });
      t.ws.actions.setInput("vì x");
      await t.ws.actions.submit();
      expect(during).toBe(false);
      expect(t.state().askPending).toBe(false);
    });

    it("is true again when the next reply asks anew", async () => {
      const t = await boot(reply("[how] Một?"));
      t.ws.actions.setInput("x");
      await t.ws.actions.submit();
      t.api.turn.mockImplementationOnce(reply("[why] Hai?"));
      t.ws.actions.setInput("y");
      await t.ws.actions.submit();
      expect(t.state().askPending).toBe(true);
    });

    it("closes a pending ask on reset just as restoring its workspace batch does", async () => {
      const tab = { id: "w1", phase: "solve" as const, doc: fixtures["solve-patrol-boat.json"] };
      const ask = "[why] [opts: Có | Không] Vì sao?";
      const current = { sessionId: "srv1", messages: [{ role: "assistant", content: ask }], html: null, tabs: [tab], activeId: "w1" };
      const live = await boot(undefined, current);
      expect(live.state().askPending).toBe(true);
      live.ws.actions.resetWorkspace("w1");
      expect(live.state().askPending).toBe(false);
      expect(live.state().optChips).toBeNull();
      const restored = await boot(undefined, { ...current, messages: [...current.messages, { role: "user", content: '[workspace] [{"type":"workspace_reset","workspace_id":"w1"}]' }] });
      expect(restored.state().askPending).toBe(false);
      expect(restored.state().optChips).toBeNull();
    });

    it("is restored when the saved session ends on an unanswered ask", async () => {
      const t = await boot(undefined, {
        sessionId: "srv1",
        messages: [
          { role: "user", content: "x" },
          { role: "assistant", content: "[how] Bạn làm sao?" },
        ],
        html: null,
        tabs: [],
        activeId: null,
      });
      expect(t.state().askPending).toBe(true);
    });

    it("is not restored when something happened after the ask", async () => {
      const t = await boot(undefined, {
        sessionId: "srv1",
        messages: [
          { role: "user", content: "x" },
          { role: "assistant", content: "[how] Bạn làm sao?" },
          { role: "user", content: "vì x" },
        ],
        html: null,
        tabs: [],
        activeId: null,
      });
      expect(t.state().askPending).toBe(false);
    });
  });
});

describe("reset dividers", () => {
  const doc = fixtures["solve-tangent.json"];
  const tab = { id: "w1", phase: "solve" as const, doc };
  const batch = (ids: string[]) => `[workspace] ${JSON.stringify(ids.map((workspace_id) => ({ type: "workspace_reset", workspace_id })))}`;
  const saved = (tabs = [tab], ids = ["w1"]) => ({ sessionId: "s", messages: [{ role: "assistant", content: "Hello" }, { role: "user", content: batch(ids) }], html: null, tabs, activeId: "w1" });

  it("localizes named and unnamed dividers", () => {
    expect(copyFor("vi").workspaceResetDivider(null)).toBe("Đã làm lại");
    expect(copyFor("vi").workspaceResetDivider("Bài 1")).toBe("Đã làm lại: Bài 1");
    expect(copyFor("en").workspaceResetDivider(null)).toBe("Started over");
    expect(copyFor("en").workspaceResetDivider("Problem 1")).toBe("Started over: Problem 1");
  });

  it("restores a divider and matches a live single-tab reset", async () => {
    const restored = await boot(undefined, saved());
    const live = await boot(undefined, { ...saved(), messages: [{ role: "assistant", content: "Hello" }] });
    live.ws.actions.resetWorkspace("w1");
    expect(restored.state().bubbles.map(({ kind }) => kind)).toEqual(["agent", "reset", "workspace"]);
    expect(restored.state().bubbles.findLast((b) => b.kind === "reset")).toMatchObject({ title: null });
    expect(live.state().bubbles.at(-1)).toMatchObject({ kind: "reset", title: null });
  });

  it("names known tabs in multi-tab sessions and keeps every reset in order", async () => {
    const other = { ...tab, id: "w2", doc: { ...doc, title: "Other" } };
    const restored = await boot(undefined, saved([tab, other], ["w2", "w1", "missing", "w2"]));
    expect(restored.state().bubbles.filter((b) => b.kind === "reset").map((b) => b.kind === "reset" && b.title)).toEqual(["Other", doc.title, null, "Other"]);
    const live = await boot(undefined, { ...saved([tab, other]), messages: [] });
    live.ws.actions.resetWorkspace("w2");
    live.ws.actions.resetWorkspace("w1");
    expect(live.state().bubbles.filter((b) => b.kind === "reset").map((b) => b.kind === "reset" && b.title)).toEqual(["Other", doc.title]);
  });
});

describe("tracking", () => {
  it("fires the catalog events at their moments", async () => {
    const t = await boot();
    t.ws.actions.typeProblemClicked();
    await t.ws.actions.pickPhoto(new Blob(["x"]), "snap_button");
    t.ws.actions.removePhoto(0);
    t.readPhoto.mockRejectedValueOnce(new Error("bad"));
    await t.ws.actions.pickPhoto(new Blob(["x"]), "composer_button");
    expect(t.state().bubbles.at(-1)).toMatchObject({ kind: "note", text: copy.photoUnreadable });

    t.ws.actions.setInput("abc");
    post({ type: "tick", byStudent: false });
    await t.ws.actions.submit();
    t.api.turn.mockImplementation(reply("```html\n<p>y</p>\n```"));
    t.ws.actions.setInput("again");
    await t.ws.actions.submit();
    document.dispatchEvent(new Event("visibilitychange"));

    const calls = t.track.mock.calls;
    const find = (type: string) => calls.filter((c) => c[0] === type).map((c) => c[1]);
    expect(find("type_problem_clicked")).toHaveLength(1);
    expect(find("photo_picked")[0]).toEqual({ source: "snap_button", bytes: 9, width: 4, height: 3, process_ms: 2, count: 1 });
    expect(find("photo_removed")).toHaveLength(1);
    expect(find("photo_unreadable")).toHaveLength(1);
    expect(find("message_sent")[0]).toEqual({
      has_photo: false,
      photo_count: 0,
      has_text: true,
      text_len: 3,
      had_events: true,
      queued: false,
    });
    const shown = find("workspace_shown") as { ms_since_send: number; replaced: boolean }[];
    expect(shown.map((s) => s.replaced)).toEqual([false, true]);
    expect(shown.every((s) => s.ms_since_send > 0)).toBe(true);
    expect(find("visibility_changed")).toEqual([{ visible: expect.any(Boolean) }]);
  });

  it("chatOpened tracks chat_opened with the unread flag and the session id", async () => {
    const t = await boot();
    t.ws.actions.chatOpened(true);
    expect(t.track).toHaveBeenCalledWith("chat_opened", { unread: true }, null);
  });

  it("tracks the watching cue when it goes from hidden to shown", async () => {
    const t = await boot();
    t.ws.actions.setInput("x");
    await t.ws.actions.submit();
    expect(t.track).not.toHaveBeenCalledWith("watching_cue_shown", expect.anything(), expect.anything());
    t.api.turn.mockImplementation(reply("[silent]"));
    click(1);
    await vi.advanceTimersByTimeAsync(800);
    expect(t.state().watching).toBe(true);
    expect(t.track.mock.calls.filter((c) => c[0] === "watching_cue_shown")).toHaveLength(1);
  });
});

describe("structured workspace", () => {
  const SOLVE = fixtures["solve-tangent.json"]; // blocks p1, s1
  const LEARN = fixtures["learn-derivative.json"];
  const shown = (id: string, doc = SOLVE): Extract<TurnEvent, { event: "workspace" }> => ({ event: "workspace", workspaceId: id, phase: doc.phase, doc });
  const cards = (t: Awaited<ReturnType<typeof boot>>) => t.state().bubbles.filter((b) => b.kind === "workspace");
  // Plays text deltas (strings) and events in order; `at` runs between items, for mid-turn checks.
  const stream =
    (items: (string | TurnEvent | (() => void))[]): Turn =>
    async (_s, _m, onDelta, onEvent) => {
      for (const i of items) {
        if (typeof i === "string") onDelta(i);
        else if (typeof i === "function") i();
        else onEvent!(i);
      }
      return DONE;
    };
  const typed = async (t: Awaited<ReturnType<typeof boot>>, text = "x") => {
    t.ws.actions.setInput(text);
    await t.ws.actions.submit();
  };
  const sentEvents = (api: ReturnType<typeof setup>["api"]) =>
    JSON.parse(String(lastContent(api)).slice("[workspace] ".length));

  it("announce becomes its own bubble before the reply", async () => {
    let mid: unknown;
    const t = await boot(
      stream([
        { event: "announce", text: "Ok, mình dựng phần lý thuyết nhé." },
        () => (mid = t.state().bubbles.filter((b) => b.kind !== "workspace").map((b) => [b.kind, b.text, b.kind === "agent" && b.waiting])),
        shown("w1"),
        "Xong rồi.",
      ]),
    );
    await typed(t);
    expect(mid).toEqual([
      ["student", "x", false],
      ["agent", "Ok, mình dựng phần lý thuyết nhé.", false],
      ["agent", copy.thinking, true],
    ]);
    expect(t.state().bubbles.filter((b) => b.kind !== "workspace").map((b) => [b.kind, b.text])).toEqual([
      ["student", "x"],
      ["agent", "Ok, mình dựng phần lý thuyết nhé."],
      ["agent", "Xong rồi."],
    ]);
  });

  it("a reply that repeats the announce is dropped, so the student reads it once", async () => {
    const t = await boot(
      stream([{ event: "announce", text: "Mình cùng gỡ ý tưởng chính nhé." }, shown("w1"), "Mình cùng gỡ ý tưởng chính nhé"]),
    );
    await typed(t);
    expect(t.state().bubbles.filter((b) => b.kind !== "workspace").map((b) => [b.kind, b.text])).toEqual([
      ["student", "x"],
      ["agent", "Mình cùng gỡ ý tưởng chính nhé."],
    ]);
  });

  it("a photo's restatement in the announce carries the restate chips, with or without a reply", async () => {
    const restate = "Mình đọc đề là: tìm x.";
    const silent = await boot(stream([{ event: "announce", text: restate }, shown("w1"), "[silent]"]));
    await typed(silent);
    expect(silent.state().bubbles.filter((b) => b.kind === "agent").map((b) => b.restate)).toEqual([true]);
    expect(silent.state().restateChips).toBe(true);

    const spoken = await boot(stream([{ event: "announce", text: restate }, shown("w1"), "Bạn tự làm trước nhé."]));
    await typed(spoken);
    expect(spoken.state().restateChips).toBe(true);
  });

  it("each turn stamps its bubbles, and a workspace-event reply is a new turn", async () => {
    const t = await boot(reply("Chào."));
    await typed(t);
    const first = t.state().bubbles.map((b) => b.turn);
    expect(new Set(first).size).toBe(1);
    await typed(t, "tiếp");
    const turns = t.state().bubbles.map((b) => b.turn);
    expect(turns[0]).toBe(turns[1]);
    expect(turns[2]).toBeGreaterThan(turns[1]);
    expect(turns[3]).toBe(turns[2]);
  });

  it("streams a workspace card in place and shows the view when ready", async () => {
    const seen: unknown[] = [];
    const seenCards: ReturnType<typeof cards>[] = [];
    const snap = () => {
      const s = t.state();
      seen.push({ screen: s.screen, building: s.building, status: s.status, phase: s.phase });
      seenCards.push(cards(t));
    };
    const t = await boot(
      stream([
        { event: "status", stage: "planning", phase: "solve" },
        snap,
        { event: "status", stage: "searching", label: "vi.wikipedia.org" },
        { event: "workspace_partial", phase: "solve", title: "Draft title", blocks: [] },
        snap,
        { event: "workspace_partial", phase: "solve", title: "Updated title", blocks: [] },
        snap,
        shown("w1"),
        snap,
        { event: "status", stage: "simulating" },
        "Xong.",
      ]),
    );
    await typed(t);
    expect(seen).toEqual([
      { screen: "building", building: true, status: copy.statusPlanning, phase: null },
      { screen: "building", building: true, status: copy.statusSearching, phase: null },
      { screen: "building", building: true, status: copy.statusSearching, phase: null },
      { screen: "workspace", building: false, status: null, phase: "solve" },
    ]);
    const id = seenCards[0][0].id;
    expect(seenCards).toEqual([
      [expect.objectContaining({ id, state: "building", title: null, workspaceId: null })],
      [expect.objectContaining({ id, state: "building", title: "Draft title", workspaceId: null })],
      [expect.objectContaining({ id, state: "building", title: "Updated title", workspaceId: null })],
      [expect.objectContaining({ id, state: "ready", title: SOLVE.title, workspaceId: "w1" })],
    ]);
    expect(cards(t)).toEqual(seenCards.at(-1));
    expect(t.state().tabs).toEqual([{ id: "w1", doc: SOLVE, phase: "solve" }]);
    expect(t.state().html).toBeNull();
    expect(t.track).toHaveBeenCalledWith("workspace_shown", { ms_since_send: expect.any(Number), replaced: false }, "s1");
  });

  it.each(["failed status", "turn error", "missing workspace"])("marks an unfinished card failed after %s", async (reason) => {
    let firstCard: ReturnType<typeof cards>[number] | undefined;
    const t = await boot(async (_s, _m, onDelta, onEvent) => {
      onEvent!({ event: "workspace_partial", phase: "solve", title: "Draft", blocks: [] });
      firstCard = cards(t)[0];
      if (reason === "failed status") {
        onEvent!({ event: "status", stage: "failed" });
        expect(cards(t)[0]?.state).toBe("failed");
      }
      if (reason === "turn error") throw new TurnError("upstream", "private error");
      onDelta("Mình chưa dựng xong.");
      return DONE;
    });
    await typed(t);
    expect(firstCard).toMatchObject({ state: "building", title: "Draft", workspaceId: null });
    expect(cards(t)).toEqual([{ ...firstCard, state: "failed" }]);
    expect(t.state().building).toBe(false);
  });

  it("only marks a learn simulation pending when its custom HTML is null", async () => {
    const noSim = fixtures["learn-history-no-sim.json"];
    const withSim = structuredClone(LEARN);
    const slot = withSim.blocks.find((b) => b.type === "custom");
    if (!slot || slot.type !== "custom") throw new Error("fixture needs a custom slot");
    slot.html = null;
    // The hook clears pending when the turn ends, so it is read mid-stream, after each workspace event.
    const seen: Record<string, boolean>[] = [];
    const t = await boot(stream([
      shown("L-no-sim", noSim),
      () => seen.push({ ...t.state().simulationPending }),
      shown("L-sim", withSim),
      () => seen.push({ ...t.state().simulationPending }),
      "ok",
    ]));
    await typed(t);
    expect(seen).toEqual([{}, { [`L-sim:${slot.id}`]: true }]);
  });

  it("simulation patches the current block and preserves workspace quiz state", async () => {
    const doc = structuredClone(LEARN);
    const slot = doc.blocks.find((b) => b.type === "custom");
    if (!slot || slot.type !== "custom") throw new Error("fixture needs a custom slot");
    slot.html = null;
    slot.height = null;
    const t = await boot(stream([
      shown("L-sim", doc),
      { event: "line_state", workspaceId: "L-sim", blockId: "q1", line: 1, state: "ok" },
      { event: "task_done", workspaceId: "L-sim", blockId: "q1" },
      { event: "simulation", workspaceId: "L-sim", blockId: slot.id, html: "<p>v1</p>", height: 360 },
      { event: "simulation", workspaceId: "L-sim", blockId: slot.id, html: "<p>v2</p>", height: 420 },
      "Đã sửa.",
    ]));
    await typed(t);
    const current = t.state().tabs.find((w) => w.id === "L-sim")!;
    const custom = current.doc.blocks.find((b) => b.type === "custom");
    expect(current.id).toBe("L-sim");
    expect(custom).toMatchObject({ html: "<p>v2</p>", height: 420 });
    expect(t.state().overrides["L-sim"]).toEqual({ q1: { 1: "ok" } });
    expect(t.state().taskDone["L-sim"]).toEqual(["q1"]);
    expect(t.state().simulationVersions[`L-sim:${slot.id}`]).toBe(2);
    expect(t.track).toHaveBeenLastCalledWith("simulation_shown", { ms_since_send: expect.any(Number), update: true }, "s1");
  });

  it("rebuild replaces only its target workspace", async () => {
    const t = await boot(
      stream([
        shown("L1", LEARN),
        shown("S1"),
        { event: "line_state", workspaceId: "S1", blockId: "s1", line: 1, state: "review" },
        { event: "task_done", workspaceId: "S1", blockId: "s1" },
        { event: "line_state", workspaceId: "L1", blockId: "q1", line: 1, state: "ok" },
        { event: "task_done", workspaceId: "L1", blockId: "q1" },
        "ok",
      ]),
    );
    await typed(t);
    expect(t.state().overrides).toEqual({ S1: { s1: { 1: "review" } }, L1: { q1: { 1: "ok" } } });
    expect(t.state().taskDone).toEqual({ S1: ["s1"], L1: ["q1"] });
    const originalIndex = t.state().bubbles.findIndex((b) => b.kind === "workspace" && b.workspaceId === "S1");
    const originalCard = t.state().bubbles[originalIndex];

    const replacement = { ...SOLVE, title: "Rebuilt workspace" };
    t.api.turn.mockImplementation(stream([
      { event: "status", stage: "planning" },
      { ...shown("S2", replacement), replaces: "S1" },
      { event: "active", workspaceId: "L1" },
      "ok",
    ]));
    await typed(t, "dựng lại");
    const s = t.state();
    expect(s.tabs.find((w) => w.id === "L1")?.id).toBe("L1");
    expect(s.tabs.find((w) => w.phase === "solve")?.id).toBe("S2");
    expect(s.phase).toBe("learn");
    // Only the replaced workspace's entries go.
    expect(s.overrides).toEqual({ L1: { q1: { 1: "ok" } } });
    expect(s.taskDone).toEqual({ L1: ["q1"] });
    expect(t.track).toHaveBeenLastCalledWith("workspace_shown", expect.objectContaining({ replaced: true }), "s1");
    expect(s.bubbles[originalIndex]).toEqual({ ...originalCard, workspaceId: "S2", title: replacement.title });
    expect(cards(t).map((b) => b.workspaceId)).toEqual(["L1", "S2"]);
  });

  it("replacing a workspace drops pending events about blocks only the old doc had", async () => {
    const t = await boot(stream([shown("S1"), "ok"]));
    await typed(t);
    const lineChecked = { block_id: "s1", line: 1, text: "a", ok: true, state: "ok", retried: false };
    const without = { ...SOLVE, blocks: SOLVE.blocks.filter((b) => b.id !== "s1") };
    t.api.turn.mockImplementationOnce(
      stream([
        () => t.ws.actions.report("line_checked", lineChecked), // queued while the rebuild streams
        () => t.ws.actions.report("phase_viewed", { phase: "solve" }),
        { ...shown("S2", without), replaces: "S1" },
        "ok",
      ]),
    );
    t.api.turn.mockImplementation(stream([]));
    await typed(t, "dựng lại");
    await vi.advanceTimersByTimeAsync(0); // the leftover phase_viewed starts a workspace turn
    const sent = String(lastContent(t.api));
    expect(sent).toContain("phase_viewed");
    expect(sent).not.toContain("line_checked");
  });

  it("report flushes as a workspace turn after 800ms", async () => {
    const t = await boot(stream([shown("w1"), "Mình đọc đề là: x."]));
    await typed(t);
    expect(t.state().restateChips).toBe(true);
    t.api.turn.mockClear();
    t.api.turn.mockImplementation(stream([])); // code route: done with no text
    const data = { block_id: "s1", line: 1, text: "y' = 3x^2", ok: true, state: "ok", retried: false };
    t.ws.actions.report("line_checked", data);
    expect(t.state().restateChips).toBe(false);
    await vi.advanceTimersByTimeAsync(799);
    expect(t.api.turn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.api.turn).toHaveBeenCalledTimes(1);
    expect(sentEvents(t.api)).toEqual([{ type: "line_checked", data, byStudent: true, gesture: expect.any(Number) }]);
    // A code-routed turn has no reply: no bubble and no error.
    await vi.advanceTimersByTimeAsync(0);
    expect(t.state().bubbles.map((b) => b.kind)).toEqual(["student", "agent", "workspace"]);
    expect(t.track).not.toHaveBeenCalledWith("turn_failed", expect.anything(), expect.anything());
  });

  it("includes the workspace id in a block report", async () => {
    const t = await boot(stream([shown("w1"), "ok"]));
    await typed(t);
    t.api.turn.mockClear();
    t.ws.actions.report("render_error", { block_id: "b1", message: "broken" }, true, "w1");
    await vi.advanceTimersByTimeAsync(800);
    expect(sentEvents(t.api)).toEqual([expect.objectContaining({ type: "render_error", workspace_id: "w1" })]);
  });

  it("task_completed via master is sent at once, not as a student gesture", async () => {
    const t = await boot(stream([shown("w1"), "ok"]));
    await typed(t);
    t.api.turn.mockClear();
    t.ws.actions.report("task_completed", { similar: false, helped: false, max_hint: 0, via: "master" }, true, "w1");
    await vi.advanceTimersByTimeAsync(0);
    expect(t.api.turn).toHaveBeenCalledTimes(1);
    expect(sentEvents(t.api).map((e: { type: string; byStudent: boolean; gesture?: number }) => [e.type, e.byStudent, e.gesture])).toEqual([
      ["task_completed", false, undefined],
    ]);
    expect(sentEvents(t.api)[0]).toMatchObject({ workspace_id: "w1" });
  });

  it("a completion right before Bài mới still reaches the server", async () => {
    const t = await boot(stream([shown("w1"), "ok"]));
    await typed(t);
    t.api.turn.mockClear();
    t.ws.actions.report("task_completed", { similar: false, helped: false, max_hint: 1 });
    t.ws.actions.newProblem();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.api.turn).toHaveBeenCalledTimes(1);
    expect(lastCall(t.api)[0]).toBe("s1");
    expect(sentEvents(t.api).map((e: { type: string }) => e.type)).toEqual(["task_completed"]);
  });

  it("a completion during a running turn is sent when it ends", async () => {
    const gate = deferred();
    let calls = 0;
    const t = await boot(async (_s, _m, onDelta, onEvent) => {
      if (++calls === 1) {
        onEvent!(shown("w1"));
        onDelta("ok");
        await gate.promise;
      }
      return DONE;
    });
    t.ws.actions.setInput("x");
    void t.ws.actions.submit();
    await vi.advanceTimersByTimeAsync(0);
    t.ws.actions.report("task_completed", { similar: false, helped: false, max_hint: 0, via: "master" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.api.turn).toHaveBeenCalledTimes(1);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.api.turn).toHaveBeenCalledTimes(2);
    expect(sentEvents(t.api).map((e: { type: string; byStudent: boolean; gesture?: number }) => [e.type, e.byStudent, e.gesture])).toEqual([
      ["task_completed", false, undefined],
    ]);
  });

  it("setActive reports phase_viewed", async () => {
    const t = await boot(stream([shown("L1", LEARN), shown("S1"), "ok"]));
    await typed(t);
    t.api.turn.mockClear();
    t.ws.actions.setActive("L1");
    expect(t.state().phase).toBe("learn");
    await vi.advanceTimersByTimeAsync(800);
    expect(sentEvents(t.api)).toEqual([expect.objectContaining({ type: "phase_viewed", data: { phase: "learn", workspace_id: "L1" }, byStudent: true, workspace_id: "L1" })]);
  });

  it("check calls the api with the session and the workspace that holds the block", async () => {
    const t = await boot(stream([shown("L1", LEARN), shown("S1"), "ok"]));
    const check = vi.fn().mockResolvedValue({ ok: true, state: "ok", done: false });
    Object.assign(t.api, { check });
    await typed(t);
    await expect(t.ws.actions.check("S1", "s1", "y", ["a"])).resolves.toMatchObject({ ok: true });
    expect(check).toHaveBeenCalledWith("s1", { workspaceId: "S1", blockId: "s1", answer: "y", previous: ["a"] });
  });

  it("check passes item through", async () => {
    const t = await boot(stream([shown("L1", LEARN), shown("S1"), "ok"]));
    const check = vi.fn().mockResolvedValue({ ok: true, state: "ok", done: false });
    Object.assign(t.api, { check });
    await typed(t);
    await t.ws.actions.check("S1", "s1", "1", [], 1);
    expect(check).toHaveBeenLastCalledWith("s1", { workspaceId: "S1", blockId: "s1", answer: "1", previous: [], item: 1 });
    await t.ws.actions.check("S1", "s1", "y", []);
    expect(check.mock.calls.at(-1)![1]).not.toHaveProperty("item");
  });

  it("check binds to the given workspace even when another phase repeats the block id", async () => {
    const practice = { ...SOLVE, phase: "practice" as const };
    const t = await boot(stream([shown("S1"), shown("P1", practice), { event: "active", workspaceId: "S1" }, "ok"]));
    const check = vi.fn().mockResolvedValue({ ok: true, state: "ok", done: false });
    Object.assign(t.api, { check });
    await typed(t);
    await t.ws.actions.check("P1", "s1", "y", []);
    expect(check).toHaveBeenCalledWith("s1", expect.objectContaining({ workspaceId: "P1" }));
  });

  it("a new attempt at a line consumes the master's line_state override for it", async () => {
    const t = await boot(
      stream([
        shown("S1"),
        { event: "line_state", workspaceId: "S1", blockId: "s1", line: 1, state: "review" },
        { event: "line_state", workspaceId: "S1", blockId: "s1", line: 2, state: "review" },
        "ok",
      ]),
    );
    Object.assign(t.api, { check: vi.fn().mockResolvedValue({ ok: true, state: "ok", done: false }) });
    await typed(t);
    await t.ws.actions.check("S1", "s1", "y", []);
    expect(t.state().overrides).toEqual({ S1: { s1: { 2: "review" } } });
  });

  describe("verdict and checking", () => {
    const okCheck = { ok: true, state: "ok", done: false };

    it("checking counts checks in flight, and drops on resolve and on reject", async () => {
      const t = await boot(stream([shown("S1"), "ok"]));
      const d1 = deferred();
      const d2 = deferred();
      Object.assign(t.api, {
        check: vi
          .fn()
          .mockImplementationOnce(() => d1.promise.then(() => okCheck))
          .mockImplementationOnce(() => d2.promise.then(() => okCheck)),
      });
      await typed(t);
      expect(t.state().checking).toBe(0);
      const p1 = t.ws.actions.check("S1", "s1", "y", []);
      expect(t.state().checking).toBe(1);
      const p2 = t.ws.actions.check("S1", "s1", "y", []);
      expect(t.state().checking).toBe(2);
      d1.resolve();
      await p1;
      expect(t.state().checking).toBe(1);
      d2.reject(new Error("net"));
      await expect(p2).rejects.toThrow("net");
      expect(t.state().checking).toBe(0);
    });

    it("a resolved check sets the verdict and seq counts up", async () => {
      const t = await boot(stream([shown("S1"), "ok"]));
      Object.assign(t.api, { check: vi.fn().mockResolvedValue({ ok: false, state: "review", done: true }) });
      await typed(t);
      expect(t.state().verdict).toEqual({ seq: 0, state: null, done: false });
      await t.ws.actions.check("S1", "s1", "y", []);
      expect(t.state().verdict).toEqual({ seq: 1, state: "review", done: true });
      await t.ws.actions.check("S1", "s1", "y", []);
      expect(t.state().verdict.seq).toBe(2);
    });

    it("a rejected check leaves the verdict alone", async () => {
      const t = await boot(stream([shown("S1"), "ok"]));
      Object.assign(t.api, { check: vi.fn().mockRejectedValue(new Error("net")) });
      await typed(t);
      await expect(t.ws.actions.check("S1", "s1", "y", [])).rejects.toThrow("net");
      expect(t.state().verdict).toEqual({ seq: 0, state: null, done: false });
    });

    it("a line_state event during a turn bumps the verdict", async () => {
      const t = await boot(
        stream([shown("S1"), { event: "line_state", workspaceId: "S1", blockId: "s1", line: 1, state: "ok" }, "ok"]),
      );
      await typed(t);
      expect(t.state().verdict).toEqual({ seq: 1, state: "ok", done: false });
    });

    it("workspace switches isolate verdicts and newProblem keeps counting seq", async () => {
      const t = await boot(
        stream([
          shown("L1", LEARN),
          shown("S1"),
          { event: "line_state", workspaceId: "S1", blockId: "s1", line: 1, state: "ok" },
          "ok",
        ]),
      );
      await typed(t);
      expect(t.state().verdict).toEqual({ seq: 1, state: "ok", done: false });
      t.ws.actions.setActive("S1"); // already active: no change
      expect(t.state().verdict.state).toBe("ok");
      t.ws.actions.setActive("L1");
      expect(t.state().verdict).toEqual({ seq: 1, state: null, done: false });
      Object.assign(t.api, { check: vi.fn().mockResolvedValue(okCheck) });
      await t.ws.actions.check("S1", "s1", "y", []);
      expect(t.state().verdict.state).toBeNull();
      t.ws.actions.setActive("S1");
      expect(t.state().verdict.seq).toBe(2);
      t.ws.actions.newProblem();
      expect(t.state().verdict).toEqual({ seq: 2, state: null, done: false });
    });
  });

  it("restore prefers tabs over html and appends ready cards in tab order", async () => {
    const t = await boot(undefined, {
      sessionId: "srv",
      messages: [
        { role: "user", content: "đề" },
        { role: "assistant", content: "Ok." },
      ],
      html: "<p>old</p>",
      tabs: [{ id: "S1", doc: SOLVE, phase: "solve" }, { id: "L1", doc: LEARN, phase: "learn" }],
      activeId: "S1",
    });
    const s = t.state();
    expect(s.html).toBeNull();
    expect(s.phase).toBe("solve");
    expect(s.tabs.find((w) => w.phase === "solve")?.id).toBe("S1");
    expect(s.screen).toBe("workspace");
    expect(t.track).toHaveBeenCalledWith("session_restored", { messages: 2, has_workspace: true });
    expect(s.bubbles).toEqual([
      expect.objectContaining({ kind: "student", text: "đề", failed: null }),
      expect.objectContaining({ kind: "agent", text: "Ok." }),
      expect.objectContaining({ kind: "workspace", workspaceId: "S1", state: "ready", title: SOLVE.title }),
      expect.objectContaining({ kind: "workspace", workspaceId: "L1", state: "ready", title: LEARN.title }),
    ]);
    t.ws.actions.openWorkspace("L1");
    expect(t.state().activeId).toBe("L1");
    expect(t.api.setActiveWorkspace).toHaveBeenCalledWith("srv", "L1");
  });

  it("restore handles consecutive user messages", async () => {
    const t = await boot(undefined, {
      sessionId: "srv",
      messages: [
        { role: "user", content: "đề" },
        { role: "user", content: '[workspace] [{"type":"phase_viewed"}]\n\nGiúp mình' },
        { role: "assistant", content: "Ok, mình dựng nhé." },
        { role: "assistant", content: "[silent]" },
        { role: "user", content: '[workspace] [{"type":"line_checked"}]' },
      ],
      html: null,
      tabs: [{ id: "S1", doc: SOLVE, phase: "solve" }],
      activeId: "S1",
    });
    const s = t.state();
    expect(s.bubbles.filter((b) => b.kind !== "workspace").map((b) => [b.kind, b.text])).toEqual([
      ["student", "đề"],
      ["student", "Giúp mình"],
      ["agent", "Ok, mình dựng nhé."],
    ]);
    // Workspace activity after a [silent]: the agent is still watching, and the chips are closed.
    expect(s.watching).toBe(true);
    expect(s.restateChips).toBe(false);
  });

  it("newProblem clears tabs", async () => {
    const t = await boot(
      stream([
        shown("S1"),
        { event: "line_state", workspaceId: "S1", blockId: "s1", line: 1, state: "ok" },
        { event: "task_done", workspaceId: "S1", blockId: "s1" },
        "ok",
      ]),
    );
    await typed(t);
    t.ws.actions.newProblem();
    expect(t.state()).toMatchObject({
      tabs: [],
      bubbles: [],
      activeId: null,
      overrides: {},
      taskDone: {},
      status: null,
      buildingPhase: null,
      screen: "empty",
    });
  });

  it("skeleton follows status phase", async () => {
    const seen: unknown[] = [];
    const snap = () => seen.push(t.state().buildingPhase);
    const t = await boot(stream([snap, { event: "status", stage: "planning", phase: "learn" }, snap, shown("L1", LEARN), snap, "ok"]));
    await typed(t);
    expect(seen).toEqual([null, "learn", null]);
  });

  it("the partial doc shows while building and is gone once the workspace lands", async () => {
    const seen: unknown[] = [];
    const snap = () => seen.push(t.state().preview?.blocks.map((b) => b.id) ?? null);
    const blocks: Preview["blocks"] = [{ type: "text", id: "t1", md: "đọc" }, { type: "stub", id: "c1" }];
    const t = await boot(
      stream([
        { event: "status", stage: "planning", phase: "learn" },
        { event: "workspace_partial", phase: "learn", title: "T", blocks },
        snap,
        shown("L1", LEARN),
        snap,
        "ok",
      ]),
    );
    await typed(t);
    expect(seen).toEqual([["t1", "c1"], null]);
  });

  it("failed build with no workspace offers retry", async () => {
    let mid: unknown;
    const t = await boot(
      stream([
        { event: "status", stage: "planning", phase: "solve" },
        { event: "status", stage: "failed" },
        () => (mid = { screen: t.state().screen, buildFailed: t.state().buildFailed }),
        "Mình chưa dựng được.",
      ]),
    );
    await typed(t);
    // No retry while the turn still streams: it would be a no-op.
    expect(mid).toEqual({ screen: "empty", buildFailed: false });
    expect(t.state()).toMatchObject({ screen: "empty", buildFailed: true, building: false, status: null });
    t.api.turn.mockImplementation(reply("ok"));
    await t.ws.actions.rebuild();
    expect(lastContent(t.api)).toBe(copy.rebuildMessage);
    expect(t.state().buildFailed).toBe(false);
  });

  it("phase is only set to a phase that has a doc", async () => {
    const t = await boot(stream([shown("S1"), { event: "active", workspaceId: "missing" }, "ok"]));
    await typed(t);
    expect(t.state().phase).toBe("solve");

    const r = await boot(undefined, {
      sessionId: "srv",
      messages: [{ role: "assistant", content: "Ok." }],
      html: null,
      tabs: [{ id: "S1", doc: SOLVE, phase: "solve" }],
      activeId: "missing",
    });
    expect(r.state().phase).toBe("solve");
  });

  it("history_conflict restore resets line states, completions and the failed build", async () => {
    const t = await boot(
      stream([
        shown("S1"),
        { event: "line_state", workspaceId: "S1", blockId: "s1", line: 1, state: "review" },
        { event: "task_done", workspaceId: "S1", blockId: "s1" },
        "ok",
      ]),
    );
    await typed(t);
    t.api.currentSession.mockResolvedValueOnce({
      sessionId: "srv",
      messages: [{ role: "user", content: "đề" }],
      html: null,
      tabs: [],
      activeId: null,
    } as never);
    t.api.turn.mockImplementationOnce(async (_s, _m, _d, onEvent) => {
      onEvent!({ event: "status", stage: "failed" });
      throw new TurnError("history_conflict", "history changed");
    });
    await typed(t, "y");
    expect(t.state()).toMatchObject({ overrides: {}, taskDone: {}, buildFailed: false, tabs: [], activeId: null });
  });
  it("falls back to the last restored tab when the active id is absent or unknown", async () => {
    const tabs = [{ id: "S1", doc: SOLVE, phase: "solve" as const }, { id: "S2", doc: SOLVE, phase: "solve" as const }, { id: "L1", doc: LEARN, phase: "learn" as const }];
    for (const activeId of [null, "missing"]) {
      const t = await boot(undefined, { sessionId: "srv", messages: [], html: null, tabs, activeId });
      expect(t.state()).toMatchObject({ activeId: "L1", phase: "learn" });
    }
  });

  it("appending activates each new tab and same-phase verdicts and completions stay independent", async () => {
    const seen: (string | null)[] = [];
    const snap = () => seen.push(t.state().activeId);
    const t = await boot(stream([
      shown("S1"), snap,
      { event: "line_state", workspaceId: "S1", blockId: "s1", line: 1, state: "ok" },
      { event: "task_done", workspaceId: "S1", blockId: "s1" },
      shown("S2"), snap,
      { event: "line_state", workspaceId: "S2", blockId: "s1", line: 1, state: "review" },
      "ok",
    ]));
    await typed(t);
    expect(seen).toEqual(["S1", "S2"]);
    expect(t.state().tabs.map((w) => w.id)).toEqual(["S1", "S2"]);
    expect(t.state().verdict).toMatchObject({ state: "review", done: false });
    expect(t.state().overrides).toEqual({ S1: { s1: { 1: "ok" } }, S2: { s1: { 1: "review" } } });
    expect(t.state().taskDone).toEqual({ S1: ["s1"] });
    t.ws.actions.setActive("S1");
    expect(t.state().verdict).toMatchObject({ state: "ok", done: false });
    t.ws.actions.setActive("S2");
    expect(t.state().verdict.state).toBe("review");
    expect(t.track).toHaveBeenCalledWith("tab_switched", { from_phase: "solve", to_phase: "solve" }, "s1");
  });

  it("replacing a learn tab clears only its simulation state without mutating published snapshots", async () => {
    const doc = structuredClone(LEARN);
    const slot = doc.blocks.find((b) => b.type === "custom")!;
    const t = await boot(stream([
      shown("L1", doc), shown("L2", doc),
      { event: "simulation_failed", workspaceId: "L1", blockId: slot.id },
      { event: "simulation_failed", workspaceId: "L2", blockId: slot.id }, "ok",
    ]));
    await typed(t);
    const before = t.state();
    t.api.turn.mockImplementationOnce(stream([{ ...shown("L3", doc), replaces: "L1" }, "ok"]));
    await typed(t);
    expect(t.state().simulationFailures).toEqual({ [`L2:${slot.id}`]: true });
    expect(before.simulationFailures).toEqual({ [`L1:${slot.id}`]: true, [`L2:${slot.id}`]: true });
  });

  describe("workspace tab identity", () => {
    it("restores two solve tabs and a learn tab in order with the saved active id", async () => {
      const tabs = [{ id: "S1", doc: SOLVE, phase: "solve" as const }, { id: "S2", doc: SOLVE, phase: "solve" as const }, { id: "L1", doc: LEARN, phase: "learn" as const }];
      const t = await boot(undefined, { sessionId: "srv", messages: [{ role: "user", content: "x" }], html: null, tabs, activeId: "S2" });
      expect(t.state()).toMatchObject({ tabs, activeId: "S2", phase: "solve" });
    });

    it("appends same-phase tabs, replaces in place, and handles active only for known ids", async () => {
      const t = await boot(stream([shown("S1"), shown("S2"), shown("L1", LEARN), { ...shown("S3"), replaces: "S1" }, { event: "active", workspaceId: "S2" }, { event: "active", workspaceId: "missing" }, "ok"]));
      await typed(t);
      expect(t.state().tabs.map((w) => w.id)).toEqual(["S3", "S2", "L1"]);
      expect(t.state().activeId).toBe("S2");
    });

    it("clicking a tab reports phase_viewed and content-free tab_switched", async () => {
      const t = await boot(stream([shown("S1"), shown("S2"), shown("L1", LEARN), "ok"]));
      await typed(t);
      t.ws.actions.setActive("S2");
      expect(t.state().activeId).toBe("S2");
      expect(t.track).toHaveBeenCalledWith("tab_switched", { from_phase: "learn", to_phase: "solve" }, "s1");
      expect(t.api.setActiveWorkspace).toHaveBeenCalledWith("s1", "S2");
      await vi.advanceTimersByTimeAsync(800);
      expect(sentEvents(t.api)).toContainEqual(expect.objectContaining({ type: "phase_viewed", data: { phase: "solve", workspace_id: "S2" } }));
    });
  });

  describe("a workspace_error from a restored tab", () => {
    const err = { type: "workspace_error", data: { message: "stage has no size" }, byStudent: false };
    const frame = (id: string) => {
      const win = {} as Window;
      customFrames.set(win, id);
      return win;
    };
    const restoredLearn = () => boot(reply("ok"), { sessionId: "srv", messages: [{ role: "user", content: "x" }], html: null, tabs: [{ id: "L1", doc: LEARN, phase: "learn" as const }], activeId: "L1" });

    it("starts no turn, is tracked, and shows the notice", async () => {
      const t = await restoredLearn();
      t.api.turn.mockClear();
      const win = frame("L1");
      post(err, win);
      await vi.advanceTimersByTimeAsync(5000);
      expect(t.api.turn).not.toHaveBeenCalled();
      expect(t.state().brokenTabs).toEqual({ L1: true });
      expect(t.track).toHaveBeenCalledWith("workspace_error_restored", {}, "srv");
      customFrames.delete(win);
    });

    it("from a fresh tab (built in this page view) still starts a turn", async () => {
      const t = await boot(stream([shown("L1", LEARN), "ok"]));
      await typed(t);
      t.api.turn.mockClear();
      const win = frame("L1");
      post(err, win);
      await vi.advanceTimersByTimeAsync(800);
      expect(t.api.turn).toHaveBeenCalledTimes(1);
      expect(t.state().brokenTabs).toEqual({});
      customFrames.delete(win);
    });

    it("'Dựng lại' sends the error as a student action and starts exactly one turn", async () => {
      const t = await restoredLearn();
      t.api.turn.mockClear();
      const win = frame("L1");
      post(err, win);
      post(err, win); // reported twice: still one notice
      await vi.advanceTimersByTimeAsync(5000);
      expect(t.api.turn).not.toHaveBeenCalled();
      t.ws.actions.rebuildTab("L1");
      expect(t.state().brokenTabs).toEqual({});
      t.ws.actions.rebuildTab("L1"); // a second press has nothing to send
      await vi.advanceTimersByTimeAsync(800);
      expect(t.api.turn).toHaveBeenCalledTimes(1);
      expect(sentEvents(t.api)).toContainEqual(expect.objectContaining({ type: "workspace_error", byStudent: true, gesture: expect.any(Number), workspace_id: "L1" }));
      customFrames.delete(win);
    });

    it("other event types from a restored tab behave as before", async () => {
      const t = await restoredLearn();
      t.api.turn.mockClear();
      const win = frame("L1");
      post({ type: "answer_submitted", byStudent: true, gesture: 9 }, win);
      await vi.advanceTimersByTimeAsync(800);
      expect(t.api.turn).toHaveBeenCalledTimes(1);
      expect(t.state().brokenTabs).toEqual({});
      customFrames.delete(win);
    });

    it("switching to another session clears the notices", async () => {
      const t = await restoredLearn();
      const win = frame("L1");
      post(err, win);
      expect(t.state().brokenTabs).toEqual({ L1: true });
      t.ws.actions.newProblem();
      expect(t.state().brokenTabs).toEqual({});
      customFrames.delete(win);
    });
  });

});

describe("problem handed over from the landing page (?q=)", () => {
  afterEach(() => history.replaceState(null, "", "/"));

  it("sends q as the first typed turn and removes it from the URL", async () => {
    history.replaceState(null, "", "/?q=" + encodeURIComponent("Ném bóng 20 m/s, góc 45° & bay xa?"));
    const t = await boot();
    expect(t.api.createSession).toHaveBeenCalledWith("typed");
    expect(t.state().bubbles[0]).toMatchObject({ kind: "student", text: "Ném bóng 20 m/s, góc 45° & bay xa?" });
    expect(location.search).toBe("");
  });

  it("starts the session as pack_learn_more when the study pack hands the message over (?via=)", async () => {
    history.replaceState(null, "", "/?q=" + encodeURIComponent("Mình muốn hiểu kĩ hơn: Định luật Ôm.") + "&via=pack_learn_more");
    const t = await boot();
    expect(t.api.createSession).toHaveBeenCalledWith("pack_learn_more");
    expect(location.search).toBe("");
  });

  const PROJECT = "11111111-1111-4111-8111-111111111111";

  it("files the session it creates in the project the page came from (?project=), and only that one", async () => {
    history.replaceState(null, "", "/?q=" + encodeURIComponent("Mình muốn hiểu kĩ hơn: Viète.") + "&via=pack_learn_more&project=" + PROJECT);
    const t = await boot();
    expect(t.api.createSession).toHaveBeenCalledWith("pack_learn_more", PROJECT);
    expect(location.search).toBe("");
    t.ws.actions.newProblem();
    t.ws.actions.setInput("bài khác");
    await t.ws.actions.submit();
    expect(t.api.createSession).toHaveBeenLastCalledWith("typed");
  });

  it("a review door hands over its message, its kind and the project, once", async () => {
    history.replaceState(null, "", "/?q=" + encodeURIComponent("Ôn lại các câu mình sai môn Toán") + "&via=review_chip&project=" + PROJECT);
    const t = await boot();
    expect(t.api.createSession).toHaveBeenCalledWith("review_chip", PROJECT);
    expect(location.search).toBe("");
    t.ws.actions.newProblem();
    t.ws.actions.setInput("bài khác");
    await t.ws.actions.submit();
    expect(t.api.createSession).toHaveBeenLastCalledWith("typed");
  });

  it("ignores a via it does not know", async () => {
    history.replaceState(null, "", "/?q=" + encodeURIComponent("bài") + "&via=bogus");
    const t = await boot();
    expect(t.api.createSession).toHaveBeenCalledWith("typed");
  });

  it("startReview opens a session of the door's kind, filed in the subject for the chip", async () => {
    const t = await boot();
    await t.ws.actions.startReview("review_chip", "Ôn lại các câu mình sai môn Toán", PROJECT);
    expect(t.api.createSession).toHaveBeenCalledWith("review_chip", PROJECT);
  });

  describe("a session started from a notes upload", () => {
    const PACK = "22222222-2222-4222-8222-222222222222";
    const start = (photos: string[]) => ({ via: "pack_solve" as const, text: "Giúp mình giải bài trong ảnh này", photos, packId: PACK });
    const sentImages = (t: Awaited<ReturnType<typeof boot>>) => (t.api.turn.mock.calls[0][1] as { content: { type: string }[] }).content.filter((b) => b.type === "image");

    it("startFromPack creates one session with the pack, then sends one turn with at most 4 photos", async () => {
      const t = await boot();
      await expect(t.ws.actions.startFromPack(start(["A", "B", "C", "D", "E", "F"]))).resolves.toBe(true);
      expect(t.api.createSession).toHaveBeenCalledTimes(1);
      expect(t.api.createSession).toHaveBeenCalledWith("pack_solve", undefined, PACK);
      expect(t.api.turn).toHaveBeenCalledTimes(1);
      expect(sentImages(t)).toHaveLength(4);
    });

    it("files the session in the project when it has one", async () => {
      const t = await boot();
      await t.ws.actions.startFromPack({ ...start(["A"]), projectId: PROJECT });
      expect(t.api.createSession).toHaveBeenCalledWith("pack_solve", PROJECT, PACK);
    });

    it("a second call while the first is running does nothing", async () => {
      const t = await boot();
      const first = t.ws.actions.startFromPack(start(["A"]));
      await expect(t.ws.actions.startFromPack(start(["A"]))).resolves.toBe(false);
      await first;
      expect(t.api.createSession).toHaveBeenCalledTimes(1);
      expect(t.api.turn).toHaveBeenCalledTimes(1);
    });

    it("resolves false when the session cannot be created, leaves no failed bubble, and a later message carries no pack", async () => {
      const t = await boot();
      t.api.createSession.mockRejectedValueOnce(new Error("offline"));
      await expect(t.ws.actions.startFromPack({ ...start(["A"]), projectId: PROJECT })).resolves.toBe(false);
      expect(t.api.turn).not.toHaveBeenCalled();
      expect(t.state().bubbles.filter((b) => b.kind === "student")).toHaveLength(0);
      t.ws.actions.setInput("bài khác");
      await t.ws.actions.submit();
      expect(t.api.createSession).toHaveBeenLastCalledWith("typed");
    });

    it("a turn ending after the student left and started another upload does not take that start's values", async () => {
      const gate = deferred();
      const t = await boot(async (_s, _m, onDelta) => { onDelta("Mình đọc"); await gate.promise; return DONE; });
      await t.ws.actions.startFromPack(start(["A"])); // turn 1 is still streaming
      t.ws.actions.newProblem();
      const createGate = deferred();
      t.api.createSession.mockImplementationOnce(async () => { await createGate.promise; return { sessionId: "s-new" }; });
      t.api.turn.mockImplementation(async (_s, _m, onDelta) => { onDelta("Mình đọc"); await new Promise(() => {}); return DONE; }); // turn 2 never ends here
      let resolved = false;
      void t.ws.actions.startFromPack({ ...start(["B"]), packId: "33333333-3333-4333-8333-333333333333" }).then(() => { resolved = true; });
      gate.resolve(); // turn 1 ends now, while upload 2 waits for its session
      await vi.advanceTimersByTimeAsync(0);
      createGate.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.api.createSession).toHaveBeenLastCalledWith("pack_solve", undefined, "33333333-3333-4333-8333-333333333333");
      expect(resolved).toBe(true); // the sheet closes when the session exists, not when the reply ends
    });

    it("home opened with ?via=pack_solve&pack= sends the stashed photos once, with the pack", async () => {
      history.replaceState(null, "", "/?q=" + encodeURIComponent("Giúp mình giải bài trong ảnh này") + "&via=pack_solve&pack=" + PACK);
      sessionStorage.setItem("dfriend.handoff.photos", JSON.stringify(["data:image/jpeg;base64,AAA"]));
      const t = await boot();
      expect(t.api.createSession).toHaveBeenCalledWith("pack_solve", undefined, PACK);
      expect(t.api.turn).toHaveBeenCalledTimes(1);
      expect(sentImages(t)).toHaveLength(1);
      expect(location.search).toBe("");
      sessionStorage.clear();
    });

    it("ignores a pack that is not an id and still sends the message", async () => {
      history.replaceState(null, "", "/?q=" + encodeURIComponent("Mình muốn ôn tập") + "&via=pack_review&pack=../../x");
      const t = await boot();
      expect(t.api.createSession).toHaveBeenCalledWith("pack_review");
      expect(t.api.turn).toHaveBeenCalledTimes(1);
    });
  });

  it("an empty composer started from a project page files the first typed session there", async () => {
    history.replaceState(null, "", "/?project=" + PROJECT);
    const t = await boot();
    expect(t.api.createSession).not.toHaveBeenCalled();
    expect(location.search).toBe("");
    t.ws.actions.setInput("bài trong môn");
    await t.ws.actions.submit();
    expect(t.api.createSession).toHaveBeenCalledWith("typed", PROJECT);
  });

  it("ignores a project that is not an id, and any project while a problem is open", async () => {
    history.replaceState(null, "", "/?q=" + encodeURIComponent("bài") + "&project=../../x");
    const t = await boot();
    expect(t.api.createSession).toHaveBeenCalledWith("typed");
    history.replaceState(null, "", "/?project=" + PROJECT);
    const open = await boot(undefined, { sessionId: "srv1", messages: [{ role: "user", content: "bài cũ" }, { role: "assistant", content: HTML_REPLY }], html: "<p>x</p>", tabs: [], activeId: null });
    expect(location.search).toBe("");
    open.ws.actions.newProblem();
    open.ws.actions.setInput("bài mới");
    await open.ws.actions.submit();
    expect(open.api.createSession).toHaveBeenLastCalledWith("typed");
  });

  it("a workspace unmounted before its start-up finishes leaves the handoff to the one that replaces it", async () => {
    // LocaleBoundary remounts the tree right after hydration for a non-Vietnamese browser, while the first instance is still starting.
    history.replaceState(null, "", "/?q=" + encodeURIComponent("Mình muốn hiểu kĩ hơn: Viète.") + "&via=pack_learn_more&project=" + PROJECT);
    let release!: () => void;
    const t = setup(undefined, new Promise<null>((resolve) => { release = () => resolve(null); }));
    t.detach();
    const next = t.make();
    cleanup.push(next.detach);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.api.createSession).toHaveBeenCalledTimes(1);
    expect(t.api.createSession).toHaveBeenCalledWith("pack_learn_more", PROJECT);
    expect(t.state().bubbles).toEqual([]);
    expect(next.ws.getState().bubbles[0]).toMatchObject({ kind: "student", text: "Mình muốn hiểu kĩ hơn: Viète." });
  });

  it("a workspace unmounted before its start-up finishes leaves the recorded absence to the one that replaces it", async () => {
    localStorage.setItem("dfriend.hiddenAt", String(1000 - 31 * 60_000));
    let release!: (s: Current | null) => void;
    const saved: Current = { sessionId: "srv1", messages: [{ role: "user", content: "bài cũ" }, { role: "assistant", content: HTML_REPLY }], html: "<p>x</p>", tabs: [], activeId: null };
    const t = setup(undefined, new Promise<Current | null>((resolve) => { release = resolve; }));
    t.detach();
    const next = t.make();
    cleanup.push(next.detach);
    release(saved);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.api.endSession).toHaveBeenCalledWith("srv1", "abandoned"); // away 31 minutes: ended, not restored
    expect(next.ws.getState().hasMessages).toBe(false);
    expect(localStorage.getItem("dfriend.hiddenAt")).toBeNull();
  });

  it("still starts when React Strict Mode detaches and re-attaches the same workspace", async () => {
    history.replaceState(null, "", "/?q=" + encodeURIComponent("bài") + "&project=" + PROJECT);
    let release!: () => void;
    const t = setup(undefined, new Promise<null>((resolve) => { release = () => resolve(null); }));
    t.detach();
    cleanup.push(t.ws.attach());
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.api.createSession).toHaveBeenCalledWith("typed", PROJECT);
  });

  describe("photos handed over from a subject page (sessionStorage)", () => {
    const KEY = "dfriend.handoff.photos";
    const url = (data: string) => "data:image/jpeg;base64," + data;
    const stash = (...items: unknown[]) => sessionStorage.setItem(KEY, JSON.stringify(items));
    const sent = (t: Awaited<ReturnType<typeof boot>>) => (t.api.turn.mock.calls[0][1] as { content: { type: string; text?: string }[] }).content;
    afterEach(() => sessionStorage.clear());

    it("sends photos alone as the first turn, once, and removes them", async () => {
      history.replaceState(null, "", "/?project=" + PROJECT);
      stash(url("AAA"), url("BBB"));
      const t = await boot();
      expect(t.api.createSession).toHaveBeenCalledWith("photo", PROJECT);
      expect(t.api.turn).toHaveBeenCalledTimes(1);
      expect(sent(t).filter((b) => b.type === "image")).toHaveLength(2);
      expect(t.state().bubbles[0]).toMatchObject({ kind: "student", photos: ["AAA", "BBB"] });
      expect(sessionStorage.getItem(KEY)).toBeNull();
      const again = await boot(); // a reload: nothing left to hand over
      expect(again.api.turn).not.toHaveBeenCalled();
    });

    it("sends photos with the ?q= text in one turn", async () => {
      history.replaceState(null, "", "/?project=" + PROJECT + "&q=" + encodeURIComponent("Tính góc A"));
      stash(url("AAA"));
      const t = await boot();
      expect(t.api.turn).toHaveBeenCalledTimes(1);
      expect(sent(t).find((b) => b.type === "text")?.text).toContain("Tính góc A");
      expect(sent(t).filter((b) => b.type === "image")).toHaveLength(1);
      expect(t.api.createSession).toHaveBeenCalledWith("photo", PROJECT);
    });

    it("prefills the composer and its tray when a problem is already open", async () => {
      history.replaceState(null, "", "/?q=" + encodeURIComponent("bài mới"));
      stash(url("AAA"));
      const t = await boot(undefined, { sessionId: "srv1", messages: [{ role: "user", content: "bài cũ" }, { role: "assistant", content: HTML_REPLY }], html: "<p>x</p>", tabs: [], activeId: null });
      expect(t.api.turn).not.toHaveBeenCalled();
      expect(t.state()).toMatchObject({ input: "bài mới", photos: ["AAA"] });
      expect(sessionStorage.getItem(KEY)).toBeNull();
    });

    it("drops anything that is not a JPEG data URL, and sends nothing when none is left", async () => {
      stash(url("AAA"), "data:image/png;base64,XXX", 7, null, url(""), "AAA");
      const t = await boot();
      expect(t.api.turn).toHaveBeenCalledTimes(1);
      expect(t.state().bubbles[0]).toMatchObject({ kind: "student", photos: ["AAA"] });
      sessionStorage.setItem(KEY, "{not json");
      const bad = await boot();
      expect(bad.api.turn).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(KEY)).toBeNull();
      stash("data:image/png;base64,XXX");
      const none = await boot();
      expect(none.api.turn).not.toHaveBeenCalled();
    });

    it("keeps at most MAX_PHOTOS", async () => {
      stash(...Array.from({ length: MAX_PHOTOS + 3 }, (_, i) => url("P" + i)));
      const t = await boot();
      expect(t.state().bubbles[0]).toMatchObject({ kind: "student" });
      expect(sent(t).filter((b) => b.type === "image")).toHaveLength(MAX_PHOTOS);
    });

    it("a workspace unmounted before its start-up finishes leaves the photos to the one that replaces it", async () => {
      history.replaceState(null, "", "/?project=" + PROJECT);
      stash(url("AAA"));
      let release!: () => void;
      const t = setup(undefined, new Promise<null>((resolve) => { release = () => resolve(null); }));
      t.detach();
      const next = t.make();
      cleanup.push(next.detach);
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.api.turn).toHaveBeenCalledTimes(1);
      expect(next.ws.getState().bubbles[0]).toMatchObject({ kind: "student", photos: ["AAA"] });
    });
  });

  it("ignores an unknown via", async () => {
    history.replaceState(null, "", "/?q=" + encodeURIComponent("bài") + "&via=nope");
    const t = await boot();
    expect(t.api.createSession).toHaveBeenCalledWith("typed");
  });

  it("ignores a blank q", async () => {
    history.replaceState(null, "", "/?q=%20%20");
    const t = await boot();
    expect(t.api.turn).not.toHaveBeenCalled();
    expect(t.state().input).toBe("");
  });

  it("prefills instead of sending when a problem is already open", async () => {
    history.replaceState(null, "", "/?q=" + encodeURIComponent("bài mới"));
    const t = await boot(undefined, {
      sessionId: "srv1",
      messages: [{ role: "user", content: "bài cũ" }, { role: "assistant", content: HTML_REPLY }],
      html: "<p>x</p>",
      tabs: [],
      activeId: null,
    });
    expect(t.api.turn).not.toHaveBeenCalled();
    expect(t.state().input).toBe("bài mới");
  });

});

it("includes a selection event in the student's typed turn", async () => {
  const t = await boot();
  const quote = { text: "a passage", where: "explanation", block_id: "b1" };
  t.ws.actions.setInput(copy.selectionQuestion);
  t.ws.actions.report("selection_asked", quote);
  await t.ws.actions.submit();
  expect(lastContent(t.api)).toContain('"type":"selection_asked"');
  expect(lastContent(t.api)).toContain('"data":{"text":"a passage","where":"explanation","block_id":"b1"}');
  expect(lastContent(t.api)).toContain(copy.selectionQuestion);
});
