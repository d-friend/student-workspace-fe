import { afterEach, expect, it, vi } from "vitest";
import { createWorkspace } from "@/features/tutor/hooks/useWorkspace";
import * as api from "@/shared/api/api";

afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The guest call and the session read now race. Whichever answers first, a visitor without a cookie gets one guest.
it.each([
  ["the guest call answers last", 20, 1],
  ["the guest call answers first", 1, 20],
])("a first visit creates exactly one guest when %s", async (_name, guestMs, sessionMs) => {
  let cookie = false;
  let minted = 0;
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    const sent = cookie; // what the browser had when the request left
    if (path === "/api/guest") {
      if (!sent) minted++;
      await later(guestMs);
      cookie = true;
      return json({ guest_id: "g", created: !sent });
    }
    if (path === "/api/sessions/current") {
      await later(sessionMs);
      return sent ? new Response(null, { status: 204 }) : json({ error: { code: "no_guest" } }, 401);
    }
    return json({});
  }));
  const ws = createWorkspace({ api, track: vi.fn() as never, readPhoto: vi.fn() as never, now: Date.now, sleep: () => Promise.resolve() });
  ws.init();
  await vi.waitFor(() => expect(ws.getState().ready).toBe(true));
  expect(minted).toBe(1);
});
