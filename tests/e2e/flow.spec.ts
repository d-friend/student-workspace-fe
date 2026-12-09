import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test, type Page } from "./fixtures";

import { copy } from "../../src/shared/copy/copy";

// History/login/roadmap spec §4.1: tab labels identify workspace titles, not phases.
const SOLVE = "Ca nô xuôi và ngược dòng";
const LEARN = "Phương trình bậc nhất";

// The backend runs with MOCK=true (see playwright.config.ts): replies come from backend/app/agent/mock.py,
// where "__build" builds the patrol-boat solve workspace and "__learn" builds a learn workspace.

function psql(sql: string): string {
  return execFileSync("docker", ["exec", "dfriend-db", "psql", "-U", "dfriend", "-d", "dfriend", "-tAc", sql], {
    encoding: "utf8",
  }).trim();
}

const composer = (page: Page) => page.getByLabel(copy.inputLabel);
// The chat is a column beside the workspace from 800px; below it, "← Chat" brings it back.
const chatView = (page: Page) => page.getByTestId("chat-view");
const chat = async (page: Page) => {
  const back = page.getByRole("button", { name: copy.backToChat });
  if (await back.isVisible()) await back.click();
  await expect(chatView(page)).toBeVisible();
};
// The desktop chat column never closes; the workspace stays beside it.
const closeChat = async (page: Page) => {
  await expect(page.locator('section[id^="panel-"]:not([hidden])').first()).toBeVisible();
};
const send = async (page: Page, text: string) => {
  await composer(page).fill(text);
  await composer(page).press("Enter");
};

test("build, check a line, add a learn phase, switch keeping input, reload", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: copy.entryTitle })).toBeVisible();

  await send(page, "__build");
  await expect(page.getByText("Chọn ẩn là gì?")).toBeVisible();
  await page.getByRole("button", { name: "Vận tốc ca nô khi nước yên lặng", exact: true }).click();
  await expect(page.getByLabel(copy.stateOk, { exact: true })).toBeVisible();
  await expect(page.getByText("Gọi vận tốc ca nô khi nước yên lặng là", { exact: false })).toBeVisible();
  await page.locator("[data-action-bar]").getByRole("button", { name: copy.otherWay }).click();

  // Type the next line without sending it, then add the learn phase.
  await page.getByLabel(copy.lineLabel(2)).fill("v+2");
  await chat(page);
  // The bubble only holds the latest line; the drawer's log keeps the announce.
  await expect(page.getByText("Mình dựng nhé.")).toBeVisible();
  await send(page, "__learn");
  await closeChat(page);
  await expect(page.getByRole("tab")).toHaveCount(2);
  await page.getByRole("tab", { name: LEARN, exact: true }).click();
  await expect(page.getByRole("heading", { name: "Ý tưởng" })).toBeVisible();
  await page.getByRole("tab", { name: SOLVE, exact: true }).click();
  await expect(page.getByLabel(copy.lineLabel(2))).toHaveValue("v+2");

  // The server stores a turn when its stream ends: wait for it, or the reload races the turn.
  await expect
    .poll(async () => JSON.stringify(await (await page.request.get("/api/sessions/current")).json()))
    .toContain("Phương trình bậc nhất");
  await page.reload();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.getByRole("tab", { name: LEARN, exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: SOLVE, exact: true })).toBeVisible();
});

// Typed content that must never reach the turns or events tables: a line the checker rejects, and a quiz answer.
const LINE = "qzx9917";
const ANSWER = "7654321";

test("a student gesture starts a turn, new problem, photo, tracking rows without content", async ({ page, context }) => {
  await page.goto("/");
  await send(page, "__build");
  await expect(page.getByText("Chọn ẩn là gì?")).toBeVisible();

  // A rejected line is a student gesture the master must see: it answers on its own.
  await page.locator("[data-action-bar]").getByRole("button", { name: copy.otherWay }).click();
  await page.getByLabel(copy.lineLabel(1)).fill(LINE);
  await page.getByRole("button", { name: copy.check }).click();
  await expect(page.getByText(copy.stateReview, { exact: true })).toBeVisible();
  await expect(chatView(page).getByText(/I saw this from the workspace/)).toBeVisible();

  // A quiz answer in the learn phase.
  await chat(page);
  await send(page, "__learn");
  await closeChat(page);
  await page.getByRole("tab", { name: LEARN, exact: true }).click();
  await page.getByLabel(copy.answer).first().fill(ANSWER); // a learn doc has two quizzes; answer the first
  const checked = page.waitForResponse((r) => r.url().includes("/check"));
  await page.getByRole("tabpanel").getByRole("button", { name: copy.answer }).first().click(); // the bubble has a "Trả lời" too
  await checked;

  // The server stores a turn when its stream ends: wait for it before leaving the session.
  await expect
    .poll(async () => JSON.stringify(await (await page.request.get("/api/sessions/current")).json()))
    .toContain("Phương trình bậc nhất");

  // "Bài mới" brings back the empty state.
  await page.getByRole("button", { name: copy.newProblem }).click();
  await expect(page.getByRole("heading", { name: copy.entryTitle })).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(0);

  // Photo flow: attach in the composer, send, and confirm the restatement.
  await page.locator('input[type="file"]:not([capture]):not([aria-label])').setInputFiles(path.join(__dirname, "../fixtures/photo.jpg"));
  await expect(page.getByRole("button", { name: copy.removePhoto })).toBeVisible();
  await page.getByRole("button", { name: copy.send, exact: true }).click();
  await expect(page.getByText(/Mình đọc đề là/)).toBeVisible();
  await expect(page.getByRole("button", { name: copy.restateYes })).toBeVisible();

  // Tracking: let the 5 s queue flush, then the database has this guest's rows.
  await page.waitForTimeout(6000);
  const guest = (await context.cookies()).find((c) => c.name === "df_guest")?.value;
  expect(guest).toMatch(/^[0-9a-f-]{36}$/);
  const count = (table: string) => Number(psql(`SELECT count(*) FROM ${table} WHERE guest_id = '${guest}'`));
  expect(count("turns")).toBeGreaterThanOrEqual(3);
  expect(count("sessions")).toBeGreaterThanOrEqual(2);
  expect(count("events")).toBeGreaterThanOrEqual(5);
  expect(psql(`SELECT count(*) FROM events WHERE guest_id = '${guest}' AND source = 'workspace'`)).not.toBe("0");
  expect(psql(`SELECT string_agg(DISTINCT type, ',') FROM events WHERE guest_id = '${guest}' AND source = 'app'`)).toContain("app_opened");

  // No content: neither the typed line nor the quiz answer is anywhere in this guest's rows.
  const dump = psql(
    `SELECT row_to_json(t)::text FROM turns t WHERE guest_id = '${guest}' UNION ALL ` +
      `SELECT row_to_json(e)::text FROM events e WHERE guest_id = '${guest}'`,
  );
  expect(dump).not.toContain(LINE);
  expect(dump).not.toContain(ANSWER);
});

test("text arrives in chunks through the Next rewrite, not all at the end", async ({ baseURL }) => {
  const json = { "content-type": "application/json" };
  const guest = await fetch(`${baseURL}/api/guest`, { method: "POST", headers: json, body: "{}" });
  const cookie = (guest.headers.get("set-cookie") ?? "").split(";")[0];
  const session = await fetch(`${baseURL}/api/sessions`, {
    method: "POST",
    headers: { ...json, cookie },
    body: JSON.stringify({ started_via: "typed" }),
  });
  const { session_id } = await session.json();

  const res = await fetch(`${baseURL}/api/sessions/${session_id}/turns`, {
    method: "POST",
    headers: { ...json, cookie },
    body: JSON.stringify({ message: { role: "user", content: "__build" } }),
  });
  expect(res.status).toBe(200);
  const stamps: number[] = [];
  const reader = res.body!.getReader();
  for (;;) {
    const { done } = await reader.read();
    if (done) break;
    stamps.push(Date.now());
  }
  // A __build turn streams the announce, the workspace events and the closing text with mock delays in
  // between. A buffering proxy would deliver them in one or two reads.
  expect(stamps.length).toBeGreaterThanOrEqual(3);
  expect(stamps.at(-1)! - stamps[0]).toBeGreaterThan(20);
});
