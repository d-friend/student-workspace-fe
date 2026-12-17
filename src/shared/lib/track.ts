import { sendEvents, type EventPayload } from "@/shared/api/api";

// Client event catalog, mirroring spec 6.3. Props are exactly these keys and no others: a key that
// is not here is a compile error, and the backend rejects it anyway (extra="forbid").
// Where a notes upload is when its sheet reports (the same values as packs/lib/pack's PackStage; shared cannot import it).
type PackSheetStage = "reading" | "subject" | "merging" | "needs_subject" | "ready" | "partial" | "failed";

export type TrackEvents = {
  line_why_opened: { block_id: string; line: number };
  roadmap_opened: { block_id: string };
  share_clicked: { scope: "workspace" | "session"; workspace_count: number; target_id?: string };
  tab_switched: { from_phase: "learn" | "solve" | "practice" | "review"; to_phase: "learn" | "solve" | "practice" | "review" };
  history_opened: { sessions: number };
  progress_opened: { place: "entry" | "page"; cards: number };
  tree_opened: { nodes: number };
  tree_node_clicked: { node_id: string; level: "subject" | "topic" | "type" };
  tree_workspace_opened: { node_id: string; workspace_id: string };
  pack_opened: { pack_id: string; via: "status_sheet" | "list" | "node_source" };
  node_source_viewed: { node_id: string; pack_id: string };
  learn_more_tapped: { node_id: string; pack_id: string };
  pack_retry_clicked: { pack_id: string; stage: "extract" | "subject" | "concepts" | "merge" };
  pack_sheet_shown: { pack_id: string; stage: PackSheetStage };
  pack_intent_chosen: { pack_id: string; intent: "review" | "solve" | "replace"; stage: PackSheetStage; ms_since_shown: number; has_note: boolean };
  exam_shared: { sheet_id: string };
  exam_opened: { sheet_id: string; via: "list" | "project" };
  exam_door_tapped: { via: "home" | "sidebar" };
  exam_result_viewed: { sheet_id: string };
  project_opened: { project_id: string; via: "sidebar" | "pack_sheet" };
  project_tab_viewed: { project_id: string; tab: "map" | "sessions" | "sources" };
  review_finished: { workspace_id: string; correct: number; total: number; kept_cards: number; practices_done: number };
  home_card_tapped: { card: "next_step" | "starter" | "surprise" | "upload_notes" | "review" };
  history_session_viewed: { tabs: number; age_days: number };
  app_opened: { path: string; referrer_host?: string; viewport_w: number; viewport_h: number; restored: boolean; ready_ms: number };
  empty_state_shown: NoProps;
  starter_clicked: { starter: "derivative" | "geometry" };
  type_problem_clicked: NoProps;
  chat_opened: { unread: boolean };
  photo_picked: {
    source: "snap_button" | "composer_button" | "paste" | "drop";
    bytes: number;
    width: number;
    height: number;
    process_ms: number;
    count: number;
  };
  photo_unreadable: NoProps;
  photo_removed: NoProps;
  message_sent: { has_photo: boolean; photo_count: number; has_text: boolean; text_len: number; had_events: boolean; queued: boolean };
  restate_confirmed: NoProps;
  restate_corrected: NoProps;
  workspace_shown: { ms_since_send: number; replaced: boolean };
  simulation_shown: { ms_since_send: number; update: boolean };
  watching_cue_shown: NoProps;
  similar_offer_answered: { accepted: boolean };
  queued_problem_opened: { label: string; wait_ms: number };
  next_topic_offered: NoProps;
  next_topic_accepted: { place?: "chat" | "card" };
  similar_problem_accepted: { place?: "chat" | "card" };
  new_problem_clicked: { turns_in_session: number };
  turn_failed: { status?: number; code: string };
  turn_retried: NoProps;
  session_restored: { messages: number; has_workspace: boolean };
  visibility_changed: { visible: boolean };
  workspace_error_restored: Record<string, never>; // a restored tab reported a broken page; no rebuild until the student asks
};

type NoProps = Record<string, never>;
export type EventType = keyof TrackEvents;

// Types without props can be tracked as `track("photo_removed")`.
export type TrackArgs<K extends EventType> = TrackEvents[K] extends NoProps
  ? [props?: NoProps, sessionId?: string | null]
  : [props: TrackEvents[K], sessionId?: string | null];

export type TrackFn = <K extends EventType>(type: K, ...args: TrackArgs<K>) => void;

export const FLUSH_AT = 20;
export const FLUSH_AFTER_MS = 5000;
export const MAX_BATCH = 50;
const MAX_QUEUED = 500; // shortcut: drops the oldest when the backend is down for long, fine for metrics

type Queued = { event: EventPayload; retried: boolean };

export type TrackerDeps = {
  send: (events: EventPayload[]) => Promise<unknown>;
  beacon: (json: string) => boolean;
  now?: () => Date;
};

export function createTracker({ send, beacon, now = () => new Date() }: TrackerDeps) {
  let queue: Queued[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let installed = false;

  const chunks = (items: Queued[]) => {
    const out: Queued[][] = [];
    for (let i = 0; i < items.length; i += MAX_BATCH) out.push(items.slice(i, i + MAX_BATCH));
    return out;
  };

  function schedule() {
    if (timer === undefined) timer = setTimeout(flush, FLUSH_AFTER_MS);
  }

  function failed(batch: Queued[]) {
    // One retry, then the events are dropped. Tracking must never surface an error.
    const again = batch.filter((q) => !q.retried).map((q) => ({ ...q, retried: true }));
    if (!again.length) return;
    queue = [...again, ...queue].slice(-MAX_QUEUED);
    schedule();
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    for (const batch of chunks(queue.splice(0))) {
      try {
        send(batch.map((q) => q.event)).catch(() => failed(batch));
      } catch {
        failed(batch);
      }
    }
  }

  function flushBeacon() {
    clearTimeout(timer);
    timer = undefined;
    for (const batch of chunks(queue.splice(0))) {
      try {
        beacon(JSON.stringify({ events: batch.map((q) => q.event) }));
      } catch {
        // nothing left to do while the page is going away
      }
    }
  }

  const onVisibility = () => {
    if (document.visibilityState === "hidden") flushBeacon();
  };

  function install() {
    if (installed || typeof window === "undefined") return;
    installed = true;
    window.addEventListener("pagehide", flushBeacon);
    document.addEventListener("visibilitychange", onVisibility);
  }

  function track<K extends EventType>(type: K, ...[props, sessionId]: TrackArgs<K>) {
    install();
    const event: EventPayload = {
      type,
      at: now().toISOString(),
      session_id: sessionId ?? null,
      props: props ?? {},
    };
    queue.push({ event, retried: false });
    if (queue.length > MAX_QUEUED) queue.shift();
    if (queue.length >= FLUSH_AT) flush();
    else schedule();
  }

  function dispose() {
    clearTimeout(timer);
    timer = undefined;
    if (installed) {
      window.removeEventListener("pagehide", flushBeacon);
      document.removeEventListener("visibilitychange", onVisibility);
      installed = false;
    }
  }

  return { track, flush, flushBeacon, dispose };
}

const tracker = createTracker({
  send: sendEvents,
  beacon: (json) => navigator.sendBeacon("/api/events", new Blob([json], { type: "application/json" })),
});

export const track = tracker.track;
