import { afterEach, expect, test, vi } from "vitest";
import { ApiError, check, hint, createSession, currentSession, endSession, getProgress, getSurpriseCard, openSharedWorkspace, openStarter, turn, turnStatus, TurnError, type TurnEvent } from "@/shared/api/api";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

test("hint returns text only on 200 and never throws", async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(json(200, { hint: "Nhìn lại dòng nước." }))
    .mockResolvedValueOnce(json(404, { error: { code: "hint_not_found" } }))
    .mockResolvedValueOnce(json(201, { hint: "ignored" }))
    .mockRejectedValueOnce(new TypeError("offline"));
  vi.stubGlobal("fetch", fetchMock);
  expect(await hint("s1", "w1", "b1", 1, 2)).toBe("Nhìn lại dòng nước.");
  expect(fetchMock.mock.calls[0][0]).toBe("/api/sessions/s1/hint");
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ workspace_id: "w1", block_id: "b1", item: 1, level: 2 });
  expect(await hint("s1", "w1", "b1", 1, 2)).toBeNull();
  expect(await hint("s1", "w1", "b1", 1, 2)).toBeNull();
  expect(await hint("s1", "w1", "b1", 1, 2)).toBeNull();
});

afterEach(() => vi.unstubAllGlobals());

test("progress uses the default and supplied limits", async () => {
  const fetchMock = vi.fn().mockImplementation(async () => json(200, { items: [] }));
  vi.stubGlobal("fetch", fetchMock);
  expect(await getProgress()).toEqual({ items: [] });
  expect(fetchMock).toHaveBeenLastCalledWith("/api/progress?limit=30");
  await getProgress(7);
  expect(fetchMock).toHaveBeenLastCalledWith("/api/progress?limit=7");
});

test("progress uses guest recovery and exposes API errors to its caller", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(json(401, { error: { code: "no_guest" } }))
    .mockResolvedValueOnce(json(200, { guest_id: "g", created: true }))
    .mockResolvedValueOnce(json(200, { items: [] }))
    .mockResolvedValueOnce(json(503, { error: { code: "unavailable" } }));
  vi.stubGlobal("fetch", fetchMock);
  expect(await getProgress()).toEqual({ items: [] });
  expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(["/api/progress?limit=30", "/api/guest", "/api/progress?limit=30"]);
  await expect(getProgress()).rejects.toMatchObject({ status: 503, code: "unavailable" });
});

test("opening a starter posts JSON, retries without a guest, and maps the session", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(json(401, { error: { code: "no_guest" } }))
    .mockResolvedValueOnce(json(200, { guest_id: "g1", created: true }))
    .mockResolvedValueOnce(json(201, { session_id: "s9" }));
  vi.stubGlobal("fetch", fetchMock);
  expect(await openStarter("geometry")).toEqual({ sessionId: "s9" });
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/starters/geometry/open", "/api/guest", "/api/starters/geometry/open"]);
  expect(fetchMock.mock.calls[2][1]).toMatchObject({ method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
});

test("opening a surprise posts to the surprise endpoint", async () => {
  const fetchMock = vi.fn().mockResolvedValue(json(201, { session_id: "surprise-session" }));
  vi.stubGlobal("fetch", fetchMock);
  expect(await openStarter("surprise")).toEqual({ sessionId: "surprise-session" });
  expect(fetchMock).toHaveBeenCalledWith("/api/starters/surprise/open", expect.objectContaining({ method: "POST" }));
});

test("an unbuilt starter throws its API error", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(404, { error: { code: "starter_not_built" } })));
  await expect(openStarter("derivative")).rejects.toMatchObject({ status: 404, code: "starter_not_built" });
});

test("opening a shared workspace sends JSON and retries with a guest cookie", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(json(401, { error: { code: "no_guest" } }))
    .mockResolvedValueOnce(json(200, { guest_id: "g1", created: true }))
    .mockResolvedValueOnce(json(201, { session_id: "shared-session" }));
  vi.stubGlobal("fetch", fetchMock);
  expect(await openSharedWorkspace("w1")).toEqual({ sessionId: "shared-session" });
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/shared/w1", "/api/guest", "/api/shared/w1"]);
  expect(fetchMock.mock.calls[2][1]).toMatchObject({ method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
});

test("unknown shared workspaces expose the missing-workspace error", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(404, { error: { code: "workspace_not_found" } })));
  await expect(openSharedWorkspace("missing")).rejects.toMatchObject({ status: 404, code: "workspace_not_found" });
});

test("opening an already opened workspace returns the existing session", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(200, { session_id: "existing-session" })));
  expect(await openSharedWorkspace("w1")).toEqual({ sessionId: "existing-session" });
});

test("session restore preserves null and non-null workspace parents", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(200, {
    session_id: "s1", messages: [], tabs: [
      { workspace_id: "copy", phase: "learn", doc: {}, parent_workspace_id: null },
      { workspace_id: "foundation", phase: "learn", doc: {}, parent_workspace_id: "solve" },
    ],
  })));
  const session = await currentSession();
  expect(session?.tabs.map((tab) => tab.parent_workspace_id)).toEqual([null, "solve"]);
});

test("a 401 no_guest creates the guest once and retries the request", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(json(401, { error: { code: "no_guest", message: "no guest" } }))
    .mockResolvedValueOnce(json(200, { guest_id: "g1", created: true }))
    .mockResolvedValueOnce(json(201, { session_id: "s1", created_at: "2026-10-15T00:00:00Z" }));
  vi.stubGlobal("fetch", fetchMock);

  const { sessionId } = await createSession("typed");

  expect(sessionId).toBe("s1");
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/sessions", "/api/guest", "/api/sessions"]);
  const [, init] = fetchMock.mock.calls[0];
  expect(init.headers).toEqual({ "content-type": "application/json" });
  expect(JSON.parse(init.body)).toEqual({ started_via: "typed" });
});

test("errors carry the status, code and retry_after_s from the spec body", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(429, { error: { code: "rate_limited", message: "slow", retry_after_s: 90 } })));
  const err = await createSession("typed").catch((e) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect(err).toMatchObject({ status: 429, code: "rate_limited", retryAfterS: 90 });
});

test("turn streams deltas and resolves on done", async () => {
  const body = 'event: text\ndata: {"delta": "Mình "}\n\nevent: text\ndata: {"delta": "đọc"}\n\nevent: done\ndata: {"turn_id": "t9", "stop_reason": "end_turn"}\n\n';
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status: 200 })));
  const deltas: string[] = [];
  const result = await turn("s1", { role: "user", content: "hi" }, (d) => deltas.push(d));
  expect(deltas.join("")).toBe("Mình đọc");
  expect(result).toEqual({ turnId: "t9", stopReason: "end_turn" });
});

test("turn posts the new message and the UI language", async () => {
  const done = 'event: done\ndata: {"turn_id": "t1", "stop_reason": "end_turn"}\n\n';
  const fetchMock = vi.fn().mockResolvedValue(new Response(done, { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  await turn("s1", { role: "user", content: "hi" }, () => {});
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("/api/sessions/s1/turns");
  expect(Object.keys(JSON.parse(init.body))).toEqual(["message", "lang"]);
  expect(JSON.parse(init.body).message).toEqual({ role: "user", content: "hi" });
});

test("currentSession is null on 204 and maps session_id on 200", async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  expect(await currentSession()).toBeNull();
  expect(fetchMock).toHaveBeenCalledWith("/api/sessions/current");

  const messages = [{ role: "user", content: "hi" }];
  fetchMock.mockResolvedValueOnce(json(200, { session_id: "s1", messages, html: "<p>x</p>" }));
  expect(await currentSession()).toEqual({ sessionId: "s1", messages, html: "<p>x</p>", tabs: [], activeId: null, sheet: null });
});

test("a 401 no_guest on currentSession creates the guest once and retries", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(json(401, { error: { code: "no_guest", message: "no guest" } }))
    .mockResolvedValueOnce(json(200, { guest_id: "g1", created: true }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  expect(await currentSession()).toBeNull();
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/sessions/current", "/api/guest", "/api/sessions/current"]);
});

test("endSession is sent with keepalive so a reload cannot cancel it", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  await endSession("s1", "new_problem");
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("/api/sessions/s1/end");
  expect(init.keepalive).toBe(true);
  expect(JSON.parse(init.body)).toEqual({ reason: "new_problem" });
});

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const doc = { version: 1, phase: "learn", title: "T", blocks: [], sources: [] };

test("turn relays every new event in order", async () => {
  const body =
    sse("announce", { text: "hi" }) +
    sse("status", { stage: "planning", label: "L", phase: "learn" }) +
    sse("workspace", { workspace_id: "w1", phase: "learn", doc, replaces: "broken" }) +
    sse("text", { delta: "x" }) +
    sse("active", { workspace_id: "w1" }) +
    sse("line_state", { workspace_id: "w1", block_id: "b1", line: 2, state: "review" }) +
    sse("task_done", { workspace_id: "w1", block_id: "b1" }) +
    sse("done", { turn_id: "t1", stop_reason: "end_turn" });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status: 200 })));
  const events: TurnEvent[] = [];
  const deltas: string[] = [];
  await turn("s1", { role: "user", content: "hi" }, (d) => deltas.push(d), (e) => events.push(e));
  expect(deltas).toEqual(["x"]);
  expect(events).toEqual([
    { event: "announce", text: "hi" },
    { event: "status", stage: "planning", label: "L", phase: "learn" },
    { event: "workspace", workspaceId: "w1", phase: "learn", doc, replaces: "broken" },
    { event: "active", workspaceId: "w1" },
    { event: "line_state", workspaceId: "w1", blockId: "b1", line: 2, state: "review" },
    { event: "task_done", workspaceId: "w1", blockId: "b1" },
  ]);
});

test("unknown events are ignored", async () => {
  const body = sse("mystery", { a: 1 }) + sse("done", { turn_id: "t1", stop_reason: null });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status: 200 })));
  const events: TurnEvent[] = [];
  await turn("s1", { role: "user", content: "hi" }, () => {}, (e) => events.push(e));
  expect(events).toEqual([]);
});

test("currentSession maps ordered tabs and active workspace", async () => {
  const tabs = [
    { workspace_id: "S1", phase: "solve", doc: { ...doc, phase: "solve" } },
    { workspace_id: "S2", phase: "solve", doc: { ...doc, phase: "solve" } },
    { workspace_id: "L1", phase: "learn", doc },
  ];
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(200, {
    session_id: "s1", messages: [], html: null, tabs, active_workspace_id: "S2",
  })));
  expect(await currentSession()).toEqual({
    sessionId: "s1", messages: [], html: null,
    tabs: tabs.map((w) => ({ id: w.workspace_id, phase: w.phase, doc: w.doc })),
    activeId: "S2",
    sheet: null,
  });
});

test("check posts snake_case and returns CheckResponse", async () => {
  const fetchMock = vi.fn().mockResolvedValue(json(200, { ok: true, state: "ok", done: false, answer_tex: "\\frac{1}{2}" }));
  vi.stubGlobal("fetch", fetchMock);
  const res = await check("s1", { workspaceId: "w1", blockId: "b1", answer: "2x", previous: ["x"] });
  expect(res).toEqual({ ok: true, state: "ok", done: false, answer_tex: "\\frac{1}{2}" });
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe("/api/sessions/s1/check");
  expect(JSON.parse(init.body)).toEqual({ workspace_id: "w1", block_id: "b1", answer: "2x", previous: ["x"] });
});

test("check throws ApiError on 429", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(429, { error: { code: "rate_limited", message: "slow" } })));
  const err = await check("s1", { workspaceId: "w", blockId: "b", answer: "a", previous: [] }).catch((e) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect(err.status).toBe(429);
});

test("currentSession maps a missing html key to null", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json(200, { session_id: "s1", messages: [] })));
  expect((await currentSession())?.html).toBeNull();
});

test("a connection that drops mid-stream is a stream_lost TurnError", async () => {
  const enc = new TextEncoder();
  const body = new ReadableStream({
    start(c) {
      c.enqueue(enc.encode('event: text\ndata: {"delta": "x"}\n\n'));
      c.error(new TypeError("network error")); // a phone that locked mid-build
    },
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status: 200 })));
  const err = await turn("s1", { role: "user", content: "hi" }, () => {}).catch((e) => e);
  expect(err).toBeInstanceOf(TurnError);
  expect(err.code).toBe("stream_lost");
});

test("a stream that ends before done is stream_lost too, and a request that never connects as well", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('event: text\ndata: {"delta": "x"}\n\n', { status: 200 })));
  expect(await turn("s1", { role: "user", content: "hi" }, () => {}).catch((e) => e)).toMatchObject({ code: "stream_lost" });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Load failed")));
  expect(await turn("s1", { role: "user", content: "hi" }, () => {}).catch((e) => e)).toMatchObject({ code: "stream_lost" });
});

test("a server error event stays its own code", async () => {
  const body = 'event: error\ndata: {"code": "upstream", "message": "boom"}\n\n';
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status: 200 })));
  expect(await turn("s1", { role: "user", content: "hi" }, () => {}).catch((e) => e)).toMatchObject({ code: "upstream" });
});

test("turnStatus reads in_flight", async () => {
  const fetchMock = vi.fn().mockResolvedValue(json(200, { in_flight: true }));
  vi.stubGlobal("fetch", fetchMock);
  expect(await turnStatus("s1")).toBe(true);
  expect(fetchMock.mock.calls[0][0]).toBe("/api/sessions/s1/turn-status");
});

test("turn passes a partial doc to onEvent", async () => {
  const data = { phase: "learn", title: "T", blocks: [{ type: "stub", id: "c1" }] };
  const body = `event: workspace_partial\ndata: ${JSON.stringify(data)}\n\nevent: done\ndata: {"turn_id": "t9", "stop_reason": null}\n\n`;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { status: 200 })));
  const events: TurnEvent[] = [];
  await turn("s1", { role: "user", content: "hi" }, () => {}, (e) => events.push(e));
  expect(events).toEqual([{ event: "workspace_partial", ...data }]);
});

test("surprise preview encodes exclude and recovers cookie auth", async () => {
  const card = { id: "w/1", title: "Light", emoji: "💡", teaser: "Try light", tag: "Everyday" };
  const fetchMock = vi.fn().mockResolvedValueOnce(json(401, { error: { code: "no_guest" } }))
    .mockResolvedValueOnce(json(201, { guest_id: "g", created: true }))
    .mockResolvedValueOnce(json(200, card)).mockResolvedValueOnce(json(200, card));
  vi.stubGlobal("fetch", fetchMock);
  expect(await getSurpriseCard("w/1 &")).toEqual(card);
  expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/starters/surprise?exclude=w%2F1+%26");
  expect(fetchMock).toHaveBeenNthCalledWith(3, "/api/starters/surprise?exclude=w%2F1+%26");
  await getSurpriseCard();
  expect(fetchMock).toHaveBeenLastCalledWith("/api/starters/surprise");
});

test("surprise preview exposes pool_empty and network errors", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json(404, { code: "pool_empty" })).mockRejectedValueOnce(new TypeError("offline")));
  await expect(getSurpriseCard()).rejects.toMatchObject({ status: 404, code: "pool_empty" });
  await expect(getSurpriseCard()).rejects.toThrow("offline");
});

test("surprise open sends the selected id and exposes unknown ids", async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(json(201, { session_id: "selected" }))
    .mockResolvedValueOnce(json(404, { code: "not_found" }))
    .mockResolvedValueOnce(json(201, { session_id: "random" }));
  vi.stubGlobal("fetch", fetchMock);
  expect(await openStarter("surprise", "w1")).toEqual({ sessionId: "selected" });
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ id: "w1" });
  await expect(openStarter("surprise", "unknown")).rejects.toMatchObject({ status: 404 });
  await openStarter("surprise");
  expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({});
});
