import { afterEach, describe, expect, it, vi } from "vitest";
import * as api from "@/shared/api/api";

afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

// Every GET stays open until released, so a test can overlap callers.
function stubFetch() {
  const open: (() => void)[] = [];
  const fetchMock = vi.fn((path: string, init?: RequestInit) => {
    if (init?.method && init.method !== "GET") return Promise.resolve(json({ session_id: "s" }));
    return new Promise<Response>((resolve) => open.push(() => resolve(json({ projects: [{ path }], items: [], sessions: [] }))));
  });
  vi.stubGlobal("fetch", fetchMock);
  return {
    gets: () => fetchMock.mock.calls.filter(([, init]) => !init?.method).map(([path]) => path),
    release: (count = open.length) => open.splice(0, count).forEach((r) => r()),
  };
}

const READS: [string, () => Promise<unknown>][] = [
  ["getMe", () => api.getMe()],
  ["authMethods", () => api.authMethods()],
  ["getReviewCount", () => api.getReviewCount()],
  ["listProjects", () => api.listProjects()],
  ["listSessions", () => api.listSessions()],
  ["getProgress", () => api.getProgress()],
  ["currentSession", () => api.currentSession()],
  ["getSurpriseCard", () => api.getSurpriseCard()],
];

describe("identical reads in flight share one request", () => {
  it.each(READS)("%s", async (_name, read) => {
    const f = stubFetch();
    const both = Promise.all([read(), read()]);
    expect(f.gets()).toHaveLength(1);
    f.release();
    const [a, b] = await both;
    expect(a).toEqual(b);
    // Nothing is kept once it settles.
    const again = read();
    expect(f.gets()).toHaveLength(2);
    f.release();
    await again;
  });

  it("does not share reads with different arguments", async () => {
    const f = stubFetch();
    const all = Promise.all([api.listSessions(), api.listSessions(undefined, 50), api.getSurpriseCard(), api.getSurpriseCard("a"), api.getSurpriseCard("b")]);
    expect(f.gets()).toHaveLength(5);
    f.release();
    await all;
  });

  it("gives every caller the error, then asks again", async () => {
    const fetchMock = vi.fn(async () => json({ error: { code: "boom" } }, 500));
    vi.stubGlobal("fetch", fetchMock);
    const both = await Promise.allSettled([api.getMe(), api.getMe()]);
    expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(api.getMe()).rejects.toMatchObject({ status: 500, code: "boom" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each<[string, () => Promise<unknown>]>([
    ["POST", () => api.openStarter("derivative")],
    ["DELETE", () => api.deleteSession("s")],
    ["PUT outside withGuest", () => api.setFeatureEmails(true)],
  ])("a read after a %s does not join one opened before it", async (_name, write) => {
    const f = stubFetch();
    const before = api.listSessions();
    await write();
    const after = api.listSessions();
    expect(f.gets()).toHaveLength(2);
    // The older read settling must not drop the newer one.
    f.release(1);
    await before;
    const third = api.listSessions();
    expect(f.gets()).toHaveLength(2);
    f.release();
    await Promise.all([after, third]);
  });

  it("keeps sharing across an event post, which changes nothing these reads return", async () => {
    const f = stubFetch();
    const a = api.getMe();
    await api.sendEvents([]);
    const b = api.getMe();
    expect(f.gets()).toHaveLength(1);
    f.release();
    await Promise.all([a, b]);
  });
});
