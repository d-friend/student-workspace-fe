import type { Block, CheckResponse, Phase, Workspace, WorkspaceDoc } from "@/shared/api/types";
import { getLocale } from "@/shared/copy/copy";
import { markOpening } from "@/shared/lib/opening";
import { readSse } from "@/shared/lib/sse";

// Typed client for spec 4.2 to 4.6. A 401 no_guest makes one guest call and one retry.

export type StartedVia = "photo" | "typed" | "starter_derivative" | "starter_geometry" | "pack_learn_more" | "review" | "starter_review" | "review_chip" | "pack_review" | "pack_solve";

export type ImageBlock = {
  type: "image";
  source: { type: "base64"; media_type: "image/jpeg" | "image/png" | "image/webp"; data: string };
};
export type TextBlock = { type: "text"; text: string };
export type Message =
  | { role: "user" | "assistant"; content: string }
  | { role: "user"; content: [ImageBlock, ...ImageBlock[]] | [ImageBlock, ...ImageBlock[], TextBlock] };

export type EventPayload = {
  type: string;
  at: string;
  session_id: string | null;
  props: Record<string, unknown>;
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterS?: number,
    readonly fields?: string[],
  ) {
    super(message);
    this.name = "ApiError";
  }
}

// A failure inside the stream, from an `error` event or a broken connection.
export class TurnError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TurnError";
  }
}

const JSON_HEADERS = { "content-type": "application/json" };

async function toApiError(res: Response): Promise<ApiError> {
  const body = await res.json().catch(() => ({}));
  const error = body?.error ?? body ?? {};
  const retryAfter = error.retry_after_s ?? (Number(res.headers.get("retry-after")) || undefined);
  const fields = error.fields ?? error.extra?.fields;
  return new ApiError(res.status, error.code ?? "unknown", error.message ?? res.statusText, retryAfter, Array.isArray(fields) ? fields.filter((field: unknown): field is string => typeof field === "string") : undefined);
}

async function isNoGuest(res: Response): Promise<boolean> {
  const body = await res.clone().json().catch(() => ({}));
  return body?.error?.code === "no_guest";
}

async function withGuest(send: () => Promise<Response>): Promise<Response> {
  const res = await send();
  if (res.status !== 401 || !(await isNoGuest(res))) return res;
  await createGuest();
  return send();
}

const get = (path: string) => withGuest(() => fetch(path));

// Reads still open, by URL: a second caller gets the same parsed result. Nothing is kept once a read settles.
const reads = new Map<string, Promise<unknown>>();

function read<T>(path: string, send: (path: string) => Promise<Response> = get): Promise<T> {
  let open = reads.get(path) as Promise<T> | undefined;
  if (!open) {
    const mine: Promise<T> = send(path)
      .then(async (res) => {
        if (!res.ok) throw await toApiError(res);
        return (res.status === 204 ? null : await res.json()) as T;
      })
      .finally(() => {
        if (reads.get(path) === mine) reads.delete(path);
      });
    reads.set(path, (open = mine));
  }
  return open;
}

// A write drops the open reads, so a read that follows it never joins one that started before it.
const write = (path: string, init: RequestInit) => withGuest(() => fetch(path, init)).finally(() => reads.clear());
const post = (path: string, body: unknown, keepalive = false) =>
  write(path, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body), keepalive });

export async function hint(sessionId: string, workspaceId: string, blockId: string, item: number, level: number): Promise<string | null> {
  try {
    const res = await fetch(`/api/sessions/${sessionId}/hint`, {
      method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ workspace_id: workspaceId, block_id: blockId, item, level }),
    });
    reads.clear();
    if (res.status !== 200) return null;
    const body = await res.json();
    return typeof body?.hint === "string" ? body.hint : null;
  } catch {
    return null;
  }
}

// Parallel first-visit callers (app start, a 401 retry, the first event) share one request: each
// extra POST without a cookie would mint another guest for the same visitor.
let guestInFlight: Promise<{ guestId: string; created: boolean }> | null = null;

export function createGuest(locale?: string): Promise<{ guestId: string; created: boolean }> {
  guestInFlight ??= postGuest(locale).finally(() => {
    guestInFlight = null;
  });
  return guestInFlight;
}

async function postGuest(locale?: string): Promise<{ guestId: string; created: boolean }> {
  const res = await fetch("/api/guest", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(locale ? { locale } : {}),
  });
  if (!res.ok) throw await toApiError(res);
  const body = await res.json();
  return { guestId: body.guest_id, created: body.created };
}

// projectId files the new session in that project from the start (Học thêm, "new session in this project").
// packId ties it to the notes upload it started from, so a review built in it reads that upload's text.
export async function createSession(startedVia: StartedVia, projectId?: string, packId?: string): Promise<{ sessionId: string }> {
  const res = await post("/api/sessions", { started_via: startedVia, ...(projectId && { project_id: projectId }), ...(packId && { pack_id: packId }) });
  if (!res.ok) throw await toApiError(res);
  const body = await res.json();
  return { sessionId: body.session_id };
}

export async function openSharedWorkspace(workspaceId: string): Promise<{ sessionId: string }> {
  const res = await post(`/api/shared/${encodeURIComponent(workspaceId)}`, {});
  if (!res.ok) throw await toApiError(res);
  const body = await res.json();
  return { sessionId: body.session_id };
}

export type SurpriseCard = { id: string; title: string; emoji: string; teaser: string; tag: string };

export async function getSurpriseCard(exclude?: string): Promise<SurpriseCard> {
  const query = exclude ? `?${new URLSearchParams({ exclude })}` : "";
  return read(`/api/starters/surprise${query}`);
}

export async function openStarter(starter: "derivative" | "geometry" | "surprise", id?: string): Promise<{ sessionId: string }> {
  const res = await post(`/api/starters/${starter}/open`, id ? { id } : {});
  if (!res.ok) throw await toApiError(res);
  const body = await res.json();
  return { sessionId: body.session_id };
}

export async function openSharedSession(sessionId: string): Promise<{ sessionId: string }> {
  const res = await post(`/api/shared/session/${encodeURIComponent(sessionId)}`, {});
  if (!res.ok) throw await toApiError(res);
  const body = await res.json();
  return { sessionId: body.session_id };
}

// A friend's shared exam: the visitor gets their own copy (200 or 201), or 404 gone / 409 not read yet.
export async function openSharedExam(sheetId: string): Promise<{ examId: string }> {
  const res = await post(`/api/shared/exam/${encodeURIComponent(sheetId)}`, {});
  if (!res.ok) throw await toApiError(res);
  return { examId: (await res.json()).exam_id };
}

export type SheetItem = {
  position: number;
  label: string;
  firstLine: string;
  state: "new" | "started" | "done";
};

export type ExamKind = "choice" | "true_false" | "short" | "match" | "essay";
// One question of an exam sheet. The key stays on the server.
export type ExamItem = {
  position: number;
  label: string;
  kind: ExamKind;
  figure: string | null;
  question: {
    md: string;
    section?: string;
    options?: string[];
    statements?: string[];
    rows?: string[];
    parts?: { label: string; prompt?: string; self_report: boolean }[];
  };
};
// A choice's index, a typed value, one entry per row or part (null: left empty), or "unknown".
export type SheetAnswer = number | string | (boolean | number | string | null)[];
export type SheetVerdict = "correct" | "wrong" | "unknown" | "ungraded"; // ungraded: uploaded exams only
// The missed questions of one skill (documents/exam-sheet/error-analysis-v1.md §1). name null: questions with no skill.
export type SkillRow = { name: string | null; correct: number; total: number; missed: { position: number; title: string }[] };
export type SheetGraded = {
  skills?: SkillRow[]; // missing on a backend that does not group them yet
  correct: number;
  total: number;
  results: Record<string, { verdict: SheetVerdict; parts: SheetVerdict[] | null }>;
  answers: Record<string, SheetAnswer>; // what this student entered
};

export type SheetView = {
  id: string;
  title: string;
  named: boolean;
  count: number;
  done: number;
  items: SheetItem[];
  exam?: ExamItem[]; // present for a sheet the student answers on its own page
  graded?: SheetGraded; // once submitted
};

export type SheetRef = { id: string; title: string; position: number; count: number };

export async function getSheet(id: string): Promise<SheetView> {
  const res = await get(`/api/sheets/${encodeURIComponent(id)}`);
  if (!res.ok) throw await toApiError(res);
  const body = await res.json();
  type Row = Omit<SheetItem, "firstLine"> & { first_line: string } & Partial<ExamItem>;
  const exam = (body.items as Row[]).filter((item) => item.kind).map((item) => ({
    position: item.position, label: item.label, kind: item.kind!, question: item.question!, figure: item.figure ?? null,
  }));
  return {
    id: body.id, title: body.title, named: body.named, count: body.count, done: body.done,
    items: (body.items as Row[]).map((item) => ({
      position: item.position, label: item.label, firstLine: item.first_line, state: item.state,
    })),
    ...(exam.length > 0 && { exam }),
    ...(body.submitted && { graded: { correct: body.correct, total: body.total, results: body.results, answers: body.answers, skills: body.skills } }),
  };
}

export async function submitSheet(id: string, answers: Record<string, SheetAnswer>): Promise<SheetGraded> {
  const res = await post(`/api/sheets/${encodeURIComponent(id)}/submit`, { answers });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

export async function startSheetReview(id: string): Promise<{ sessionId: string }> {
  const res = await post(`/api/sheets/${encodeURIComponent(id)}/review`, {});
  if (!res.ok) throw await toApiError(res);
  const body = await res.json();
  return { sessionId: body.session_id };
}

// Luyện đề: an exam the student uploaded (documents/exam-sheet/spec-v3.md §7). Wire names, unmapped.
// results, correct, total and disputed come once graded; answers also while grading.
export type ExamStatus = "reading" | "blueprint" | "generating" | "ready" | "failed"; // blueprint, generating: outline only
// What was uploaded: a paper to sit, or a đề cương to make a new paper from (documents/learner-signals/design-taxonomy-dashboard-exam.md §3).
export type ExamSource = "exam" | "outline";
export type ExamBlueprint = {
  minutes: number;
  items: { skill_id: string; skill: string; kind: ExamKind; count: number }[];
  unmatched: string[]; // parts of the đề cương that matched no skill
  // The curriculum subject the skills come from (it carries the grade). null: the student picks one of `subjects`.
  subject: { id: string; name: string } | null;
  subjects?: { id: string; name: string }[];
};
export type ExamRow = {
  id: string; title: string; status: ExamStatus; created_at: string; started_at: string | null; time_limit_s: number | null;
  kind?: ExamSource; // missing on a backend without outlines
  submitted: boolean; grading: boolean; correct: number | null; total: number | null; can_retry: boolean;
  error?: string | null; switched_from?: "exam" | null; // see Exam
  ungraded?: number | null; // questions nobody marked; null until graded, missing on a backend that does not send it
  // Optional: the frontend is live a few minutes before the backend that sends them. null = not filed under a subject.
  subject?: ExamSubject | null; subject_guesses?: string[]; subject_pending?: boolean; // pending: still being named after the read
};
export type ExamSubject = { node_id: string; name: string };
export type Exam = {
  id: string; title: string; status: ExamStatus; items: ExamItem[]; has_doc_key: boolean;
  kind?: ExamSource; blueprint?: ExamBlueprint | null;
  // Why a failed sheet failed ("no_questions", "ocr", "model", …); null otherwise. Missing on a backend that does not send it.
  error?: string | null;
  // "exam": notes uploaded as an exam had no questions, so the backend turned the sheet into a đề cương (kind is now "outline").
  switched_from?: "exam" | null;
  subject?: ExamSubject | null; subject_guesses?: string[]; subject_pending?: boolean;
  started_at: string | null; time_limit_s: number | null; key_progress: { settled: number; total: number };
  submitted: boolean; grading: boolean; can_retry: boolean; dropped: number; pages: { done: number; total: number } | null;
  results?: SheetGraded["results"] | null; correct?: number | null; total?: number | null; answers?: SheetGraded["answers"] | null;
  skills?: SkillRow[] | null;
  disputed?: number[] | null; // positions the student disputed (the other ungraded ones are the AI's doubt)
};

const examPath = (id: string) => `/api/exams/${encodeURIComponent(id)}`;
async function ok(res: Response): Promise<Response> {
  if (!res.ok) throw await toApiError(res);
  return res;
}

export async function listExams(): Promise<ExamRow[]> {
  return (await (await ok(await get("/api/exams"))).json()).exams;
}

// A PDF, or the photos of a paper in page order (readPhoto's JPEGs). `name` is the title when a PDF has no heading;
// photos send none: a camera's file name says nothing.
export async function createExam(source: string | string[], name?: string, kind?: ExamSource): Promise<{ id: string }> {
  // `kind` is sent only for an outline: the backend refuses fields it does not know.
  const res = await post("/api/exams", {
    ...(Array.isArray(source) ? { images: source.map((data) => ({ media_type: "image/jpeg", data })) } : { pdf: source, name }),
    ...(kind === "outline" && { kind }),
  });
  if (!res.ok) {
    // A 429 says which limit in error.scope.
    const scope = res.status === 429 ? (await res.clone().json().catch(() => ({})))?.error?.scope : undefined;
    const error = await toApiError(res);
    throw scope === "exam_uploads_day" ? new ApiError(429, "exam_uploads_day", error.message, error.retryAfterS) : error;
  }
  return res.json();
}

// `skewMs`: server clock minus this device's, from the response's Date header, so the exam timer ignores a wrong phone clock.
export async function getExam(id: string): Promise<{ exam: Exam; skewMs: number }> {
  const res = await ok(await get(examPath(id)));
  const server = Date.parse(res.headers.get("date") ?? "");
  return { exam: await res.json(), skewMs: Number.isFinite(server) ? server - Date.now() : 0 };
}

export async function retryExam(id: string): Promise<void> {
  await ok(await post(`${examPath(id)}/retry`, {}));
}

// Maps the đề cương to the picked subject's skills before it answers (one model call).
export async function pickBlueprintSubject(id: string, subjectId: string): Promise<void> {
  await ok(await post(`${examPath(id)}/subject`, { subject_id: subjectId }));
}

export async function generateExam(id: string, drop: string[], minutes: number): Promise<void> {
  await ok(await post(`${examPath(id)}/blueprint`, { drop, minutes }));
}

export async function startExam(id: string, timeLimitS: number | null): Promise<void> {
  await ok(await post(`${examPath(id)}/start`, { time_limit_s: timeLimitS }));
}

export async function submitExam(id: string, answers: Record<string, SheetAnswer>): Promise<void> {
  await ok(await post(`${examPath(id)}/submit`, { answers }));
}

export async function disputeExamItem(id: string, position: number): Promise<void> {
  await ok(await post(`${examPath(id)}/items/${position}/dispute`, {}));
}

export async function getExamSolution(id: string, position: number): Promise<{ solution: string | null; answer_text: string | null }> {
  return (await ok(await get(`${examPath(id)}/items/${position}/solution`))).json();
}

export async function startExamReview(id: string): Promise<{ sessionId: string }> {
  const body = await (await ok(await post(`${examPath(id)}/review`, {}))).json();
  return { sessionId: body.session_id };
}

// Files the exam under this subject (a name: the backend matches or creates the node). The student's word, so it replaces an automatic one.
export async function setExamSubject(id: string, subject: string): Promise<void> {
  await ok(await write(examPath(id), { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify({ subject }) }));
}

export async function nameSheet(id: string, name: string): Promise<void> {
  const res = await post(`/api/sheets/${encodeURIComponent(id)}/name`, { name });
  if (!res.ok) throw await toApiError(res);
}

export async function openSheetItem(id: string, position: number): Promise<{ sessionId: string }> {
  const res = await post(`/api/sheets/${encodeURIComponent(id)}/items/${position}/open`, {});
  if (!res.ok) throw await toApiError(res);
  const body = await res.json();
  return { sessionId: body.session_id };
}

// The guest's open session with its transcript, or null (204) when there is none.
export async function currentSession(): Promise<{
  sessionId: string;
  messages: Message[];
  html: string | null;
  tabs: (Workspace & { phase: Phase })[];
  activeId: string | null;
  sheet: SheetRef | null;
} | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body = await read<any>("/api/sessions/current");
  if (!body) return null; // 204
  const tabs = (body.tabs ?? []).map((w: { workspace_id: string; phase: Phase; doc: WorkspaceDoc; parent_workspace_id?: string | null; state?: Workspace["state"] }) =>
    ({ id: w.workspace_id, phase: w.phase, doc: w.doc, parent_workspace_id: w.parent_workspace_id, state: w.state }));
  return { sessionId: body.session_id, messages: body.messages, html: body.html ?? null, tabs, activeId: body.active_workspace_id ?? null, sheet: body.sheet ?? null };
}

export type QueueStatus = "queued" | "building" | "ready" | "failed";

// One of the other problems of a photographed page; `tab` is set once it is built.
export type QueueItem = {
  id: string;
  label: string;
  firstLabel: string | null; // the page's number of the problem built first
  firstWorkspaceId: string | null; // and its tab
  status: QueueStatus;
  opened: boolean;
  workspaceId: string | null;
  tab: (Workspace & { phase: Phase }) | null;
};

export async function getQueue(sessionId: string): Promise<QueueItem[]> {
  const res = await get(`/api/sessions/${sessionId}/queue`);
  if (!res.ok) throw await toApiError(res);
  const body = await res.json();
  return body.items.map((i: {
    id: string; label: string; first_label: string | null; first_workspace_id: string | null; status: QueueStatus; opened: boolean; workspace_id: string | null;
    workspace: { workspace_id: string; phase: Phase; doc: WorkspaceDoc; parent_workspace_id?: string | null; state?: Workspace["state"] } | null;
  }) => ({
    id: i.id, label: i.label, firstLabel: i.first_label, firstWorkspaceId: i.first_workspace_id, status: i.status, opened: i.opened, workspaceId: i.workspace_id,
    tab: i.workspace && { id: i.workspace.workspace_id, phase: i.workspace.phase, doc: i.workspace.doc,
      parent_workspace_id: i.workspace.parent_workspace_id, state: i.workspace.state },
  }));
}

// Whether a turn of this session is still running on the server.
export async function turnStatus(sessionId: string): Promise<boolean> {
  const res = await get(`/api/sessions/${sessionId}/turn-status`);
  if (!res.ok) throw await toApiError(res);
  return (await res.json()).in_flight;
}

export async function check(
  sessionId: string,
  body: { workspaceId: string; blockId: string; answer: string; previous: string[]; item?: number; plan?: boolean },
): Promise<CheckResponse> {
  const res = await post(`/api/sessions/${sessionId}/check`, {
    workspace_id: body.workspaceId,
    block_id: body.blockId,
    answer: body.answer,
    previous: body.previous,
    ...(body.item !== undefined && { item: body.item }),
    ...(body.plan && { plan: true }),
  });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

// Writes the workspace's plan questions the first time "Tự giải" is picked; answers with its doc.
export async function plans(sessionId: string, workspaceId: string): Promise<WorkspaceDoc> {
  const res = await post(`/api/sessions/${sessionId}/plans`, { workspace_id: workspaceId });
  if (!res.ok) throw await toApiError(res);
  return (await res.json()).doc;
}

export async function endSession(sessionId: string, reason: "new_problem" | "abandoned"): Promise<void> {
  // keepalive: "Bài mới" then a reload must not leave the old session open for currentSession to resurrect.
  const res = await post(`/api/sessions/${sessionId}/end`, { reason }, true);
  if (!res.ok) throw await toApiError(res);
}

export async function sendEvents(
  events: EventPayload[],
): Promise<{ accepted: number; rejected: { index: number; reason: string }[] }> {
  // Not post(): events change nothing the shared reads return.
  const res = await withGuest(() => fetch("/api/events", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ events }) }));
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

export async function sendFeedback(message: string): Promise<void> {
  const res = await post("/api/feedback", { message });
  if (!res.ok) throw await toApiError(res);
}

// The static blocks written so far; every other block is a stub that only holds its place.
export type PreviewSteps = Omit<Extract<Block, { type: "steps" }>, "problem_id" | "input" | "roadmap"> & {
  problem_id?: string | null;
  input?: "math" | "text" | null;
  roadmap?: string | null;
  pending: boolean;
};
export type PreviewBlock = Exclude<Block, { type: "steps" }> | PreviewSteps | { type: "stub"; id: string };
export type Preview = { phase: Phase; title: string | null; blocks: PreviewBlock[] };

export type TurnEvent =
  | { event: "announce"; text: string }
  | { event: "status"; stage: "planning" | "searching" | "reading" | "simulating" | "failed"; label?: string; phase?: Phase }
  | ({ event: "workspace_partial" } & Preview)
  | { event: "workspace"; workspaceId: string; phase: Phase; doc: WorkspaceDoc; replaces?: string }
  | { event: "simulation"; workspaceId: string; blockId: string; html: string; height: number }
  | { event: "simulation_failed"; workspaceId: string; blockId: string }
  | { event: "active"; workspaceId: string }
  | { event: "line_state"; workspaceId: string; blockId: string; line: number; state: "ok" | "review" }
  | { event: "task_done"; workspaceId: string; blockId: string };

// One agent turn. Text deltas go to onDelta; resolves on `done`, throws TurnError on `error`.
export async function turn(
  sessionId: string,
  message: Message,
  onDelta: (text: string) => void,
  onEvent?: (e: TurnEvent) => void,
  keepalive = false,
): Promise<{ turnId: string; stopReason: string | null }> {
  // A request that never connects may still have reached the server, so it is as recoverable as a dropped stream.
  const res = await post(`/api/sessions/${sessionId}/turns`, { message, lang: getLocale() }, keepalive).catch((e) => {
    throw new TurnError("stream_lost", e instanceof Error ? e.message : "request failed");
  });
  if (!res.ok) throw await toApiError(res);
  try {
    for await (const { event, data } of readSse(res)) {
      if (event === "text") onDelta((data as { delta: string }).delta);
      else if (event === "announce" || event === "status" || event === "workspace_partial") onEvent?.({ event, ...(data as object) } as TurnEvent);
      else if (event === "workspace") {
        const d = data as { workspace_id: string; phase: Phase; doc: WorkspaceDoc; replaces?: string };
        onEvent?.({ event, workspaceId: d.workspace_id, phase: d.phase, doc: d.doc, ...(d.replaces && { replaces: d.replaces }) });
      } else if (event === "active") {
        onEvent?.({ event, workspaceId: (data as { workspace_id: string }).workspace_id });
      } else if (event === "line_state") {
        const d = data as { workspace_id: string; block_id: string; line: number; state: "ok" | "review" };
        onEvent?.({ event, workspaceId: d.workspace_id, blockId: d.block_id, line: d.line, state: d.state });
      } else if (event === "task_done") {
        const d = data as { workspace_id: string; block_id: string };
        onEvent?.({ event, workspaceId: d.workspace_id, blockId: d.block_id });
      }
      else if (event === "simulation" || event === "simulation_failed") {
        const d = data as { workspace_id: string; block_id: string; html?: string; height?: number };
        onEvent?.(event === "simulation"
          ? { event, workspaceId: d.workspace_id, blockId: d.block_id, html: d.html!, height: d.height! }
          : { event, workspaceId: d.workspace_id, blockId: d.block_id });
      }
      else if (event === "done") {
        const done = data as { turn_id: string; stop_reason: string | null };
        return { turnId: done.turn_id, stopReason: done.stop_reason };
      } else if (event === "error") {
        const err = data as { code: string; message: string };
        throw new TurnError(err.code, err.message);
      }
    }
  } catch (e) {
    if (e instanceof TurnError) throw e;
    // The server keeps building after the connection drops (a locked phone), so the caller can wait for it.
    throw new TurnError("stream_lost", e instanceof Error ? e.message : "stream failed");
  } finally {
    reads.clear(); // the server writes while it streams
  }
  throw new TurnError("stream_lost", "the reply stream ended before done");
}

export type AuthMethods = { google: boolean; email: boolean; demo?: boolean };
export type Me = ({ signed_in: false; profile_needed: boolean } | { signed_in: true; email: string; name: string | null; profile_needed: boolean }) & { feature_emails?: boolean; ask_feature_emails?: boolean };

export type Profile = { nickname: string; province: string; grade: number; school: string };

export async function saveProfile(profile: Profile): Promise<void> {
  const res = await write("/api/guest/profile", { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify(profile) });
  if (!res.ok) {
    const error = await toApiError(res);
    throw new ApiError(error.status, error.code, "Profile could not be saved", error.retryAfterS, error.fields);
  }
}

export async function setFeatureEmails(on: boolean): Promise<void> {
  const res = await fetch("/api/me/feature-emails", { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify({ on }) });
  reads.clear();
  if (!res.ok) throw await toApiError(res);
}

export async function skipProfile(): Promise<void> {
  const res = await post("/api/guest/profile/skip", {});
  if (!res.ok) throw await toApiError(res);
}

// Plain fetch, not get(): asking who is signed in must not create a guest.
export function authMethods(): Promise<AuthMethods> {
  return read("/api/auth/methods", (path) => fetch(path));
}

export function getMe(): Promise<Me> {
  return read("/api/me", (path) => fetch(path));
}

export async function demoSignIn(email: string, password: string): Promise<Extract<Me, { signed_in: true }>> {
  const res = await post("/api/auth/demo", { email, password });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

export async function emailStart(email: string): Promise<void> {
  const res = await post("/api/auth/email/start", { email });
  if (!res.ok) throw await toApiError(res);
}

export async function emailVerify(email: string, code: string): Promise<Extract<Me, { signed_in: true }>> {
  const res = await post("/api/auth/email/verify", { email, code });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

export async function logout(): Promise<void> {
  const res = await post("/api/auth/logout", {});
  if (!res.ok) throw await toApiError(res);
}

export type SessionSummary = {
  id: string;
  title: string | null;
  created_at: string;
  last_active_at: string; // the list is ordered and grouped by this, so a resumed session moves to the top
  tabs: { phase: Phase }[];
  done: boolean;
  current: boolean;
  project_id: string | null; // null = not filed yet
};

export type SessionList = { sessions: SessionSummary[]; next_before: string | null };

export type ProgressItem = {
  workspace_id: string;
  session_id: string;
  phase: "learn" | "solve" | "practice";
  title: string;
  created_at: string;
  tabs: number;
  roadmap: string | null;
  stages: (number | null)[] | null;
  steps: {
    entries: { item?: number; state: "ok" | "review"; tries?: number; hint?: number; wrong?: string }[];
    done: boolean;
    free: boolean;
  } | null;
  reached?: number | null; // "Tự giải" only: the last item reached; stages past it show a number, not a name
  quizzes: { total: number; done: number; first_try: number } | null;
  next: string[] | null;
};

export async function getProgress(limit = 30): Promise<{ items: ProgressItem[] }> {
  const query = new URLSearchParams({ limit: String(limit) });
  return read(`/api/progress?${query}`);
}

// Knowledge tree (spec §5): only nodes the student touched, plus their ancestors. `rate` is for the fill colour, never printed.
export type TreeNode = {
  id: string;
  level: "subject" | "topic" | "type";
  parent_id: string | null;
  name: string;
  grades: number[];
  attempts: number;
  solo: number;
  rate: number | null;
  unfinished: number;
  learned: number;
  last_seen: string;
};

export type TreeWorkspace = {
  workspace_id: string;
  session_id: string;
  node_id: string;
  role: "primary" | "secondary";
  phase: "learn" | "solve" | "practice";
  title: string;
  created_at: string;
  finished: boolean | null;
  solo: boolean | null;
};

export type TreeResponse = { nodes: TreeNode[]; workspaces: TreeWorkspace[] };

export async function getTree(): Promise<TreeResponse> {
  const res = await get("/api/tree");
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

// Study packs: photos of the student's notes, read into blocks and merged into the tree.
export type PackStatus = "extracting" | "needs_subject" | "merging" | "ready" | "partial" | "failed";
export type PackFileStatus = "pending" | "ok" | "unreadable" | "failed";
export type PackBlock = { id: string; file_id: string; page: number; ordinal: number; kind: "heading" | "text" | "formula" | "figure"; text: string };
export type PackSummary = {
  id: string;
  status: PackStatus;
  error: string | null; // "<stage>:<code>"
  subject: { id: string; name: string; by: "auto" | "student" | null; confidence: number | null } | null;
  guesses: string[] | null; // only while status is needs_subject
  project_id: string | null; // set once the subject is settled
  created_at: string;
  updated_at: string;
  photos?: number; // list only
  concepts?: number; // list only
};
export type Pack = PackSummary & {
  files: { id: string; ordinal: number; status: PackFileStatus; media_type: string; unclear?: boolean }[]; // unclear: [?] marks are at least 10% of the page's words
  blocks: PackBlock[];
  nodes: { id: string; name: string; role: MapRole; created: boolean }[]; // the map nodes this pack added or touched
};
export const packPhotoUrl = (packId: string, fileId: string) => `/api/packs/${packId}/files/${fileId}`;

// photos: base64 JPEGs without the data-URL prefix (readPhoto's output). projectId: upload into that project, so the subject stage is skipped.
export async function createPack(photos: string[], projectId?: string): Promise<Pack> {
  const res = await post("/api/packs", { photos: photos.map(data => ({ media_type: "image/jpeg", data })), ...(projectId && { project_id: projectId }) });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

export async function getPack(id: string): Promise<Pack> {
  const res = await get(`/api/packs/${encodeURIComponent(id)}`);
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

export async function setPackSubject(id: string, subject: string): Promise<Pack> {
  const res = await write(`/api/packs/${encodeURIComponent(id)}`, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify({ subject }) });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

export async function retryPack(id: string): Promise<Pack> {
  const res = await post(`/api/packs/${encodeURIComponent(id)}/retry`, {});
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

// Subject projects (Study Pack v2): one per student and subject, with their own map, sessions and sources.
export type MapRole = "chapter" | "lesson" | "concept" | "detail";
export type MasteryTier = "beginner" | "intermediate" | "advanced";
export type Mastery = { tier: MasteryTier; confidence: number };
export type ProjectSummary = {
  id: string;
  subject_node_id: string;
  name: string; // the subject's name
  sessions: number;
  packs: number;
  map_nodes: number;
  exams?: number; // the same: absent until the backend ships it
  last_active_at: string;
};
// One node of a project's free-depth map. mastery is the node's own global link, else its nearest linked ancestor's; mastery_node_id says which.
export type MapItem = {
  id: string;
  parent_id: string | null;
  role: MapRole;
  name: string;
  summary: string;
  block_ids: string[];
  node_id: string | null;
  ordinal: number;
  mastery: Mastery | null;
  mastery_node_id: string | null;
};
export type Project = { id: string; name: string; subject_node_id: string; map: MapItem[]; packs: PackSummary[]; exams?: ExamRow[] };
// The Nguồn reader: the project's blocks in order, one entry per photo.
export type ReaderPage = { pack_id: string; file_id: string; ordinal: number; created_at: string; blocks: PackBlock[] };
export type MapNodeView = { node: MapItem; project_id: string; blocks: PackBlock[]; pack_ids: string[] };

export async function listProjects(): Promise<ProjectSummary[]> {
  return (await read<{ projects?: ProjectSummary[] }>("/api/projects")).projects ?? [];
}

export async function getProject(id: string): Promise<Project> {
  const res = await get(`/api/projects/${encodeURIComponent(id)}`);
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

export async function getReader(id: string): Promise<ReaderPage[]> {
  const res = await get(`/api/projects/${encodeURIComponent(id)}/reader`);
  if (!res.ok) throw await toApiError(res);
  return (await res.json()).pages;
}

export async function getMapNode(id: string): Promise<MapNodeView> {
  const res = await get(`/api/map-nodes/${encodeURIComponent(id)}`);
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

export async function listSessions(before?: string, limit = 20, projectId?: string): Promise<SessionList> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (before !== undefined) query.set("before", before);
  if (projectId !== undefined) query.set("project_id", projectId);
  return read(`/api/sessions?${query}`);
}

// Moves a session into a project, or out of every project (null).
export async function moveSession(sessionId: string, projectId: string | null): Promise<void> {
  const res = await write(`/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify({ project_id: projectId }),
  });
  if (!res.ok) throw await toApiError(res);
}

// The student switched tabs: the server keeps it so the tutor and a reload see the tab they are looking at.
export async function setActiveWorkspace(sessionId: string, workspaceId: string): Promise<void> {
  const res = await write(`/api/sessions/${sessionId}/active`, {
    method: "PUT", headers: JSON_HEADERS, body: JSON.stringify({ workspace_id: workspaceId }), keepalive: true,
  });
  if (!res.ok) throw await toApiError(res);
}

export async function deleteSession(sessionId: string): Promise<void> {
  const res = await write(`/api/sessions/${sessionId}`, {
    method: "DELETE", headers: JSON_HEADERS, body: "{}",
  });
  if (!res.ok) throw await toApiError(res);
}

// Opening a past session resumes it on this device: the caller reloads, and the restore path loads it.
export async function resumeSession(sessionId: string): Promise<void> {
  const res = await post(`/api/sessions/${sessionId}/resume`, {});
  if (!res.ok) throw await toApiError(res);
  markOpening(); // every caller loads home next
}

// Content is saved separately from the content-free event stream.
export async function putWorkspaceState(id: string, state: NonNullable<Workspace["state"]>): Promise<void> {
  const res = await write(`/api/workspaces/${id}/state`, {
    method: "PUT", headers: JSON_HEADERS, body: JSON.stringify({ state }), keepalive: true,
  });
  if (!res.ok) throw await toApiError(res);
}

// Due cards per project, for the sidebar badge, the project button and the home chip. exam_tomorrow: a review of that project has its test tomorrow.
export type ReviewCount = { project_id: string; due: number; exam_tomorrow: boolean };
export async function getReviewCount(): Promise<ReviewCount[]> {
  return (await read<{ projects?: ReviewCount[] }>("/api/review/count")).projects ?? [];
}
