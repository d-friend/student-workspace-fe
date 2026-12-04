import type { ReactNode } from "react";
import type { QueuedAttempt } from "./queued";

export type Phase = "learn" | "solve" | "practice" | "review";

export type QuizAnswer = "choice" | "number" | "exact" | "expr" | "open";
export type GeometryTool = "point" | "segment" | "line" | "circle" | "midpoint" | "perpendicular" | "parallel" | "angle";

// plan_options: "Tự giải" asks which of these three is the next step before the item shows; one equals `goal`.
export type ScaffoldItem = ({ kind: "choice"; prompt: string; options: string[] } | { kind: "blank"; template: string }) & { stage?: number; goal?: string; plan_options?: string[] | null };

export type SolveMode = "self" | "guided";

// Mirrors backend/app/workspace_doc.py (spec-workspace section 3). Ids match ^[a-z][a-z0-9_]{0,23}$ and are unique per doc.
export type Block =
  | { type: "heading"; id: string; text: string; level: 2 | 3 }
  | { type: "text"; id: string; md: string }
  | { type: "math"; id: string; tex: string }
  | { type: "image"; id: string; src: string; alt: string; caption?: string; credit: string; source_url: string }
  | { type: "callout"; id: string; tone: "idea" | "remember" | "warning" | "note" | "mistake"; md: string; source_block?: string | null }
  | { type: "example"; id: string; title: string; problem_md: string; steps: string[] }
  | { type: "quiz"; id: string; question_md: string; answer: QuizAnswer; options?: string[]; explanation_md: string; card_id?: string | null; lesson?: string | null }
  | { type: "practice"; id: string; title: string; md: string; figure?: string | null; figure_at?: number | null; exam?: { id: string; position: number } | null } // exam: from an uploaded exam, set by the server
  | { type: "problem"; id: string; md: string; image?: { src: string; alt: string } }
  | { type: "steps"; id: string; problem_id: string; label?: string | null; input: "math" | "text"; help?: string; scaffold?: ScaffoldItem[]; roadmap?: string }
  | {
      type: "graph";
      id: string;
      fns: { expr: string; label: string }[];
      x: [number, number];
      y?: [number, number];
      points?: { x: number; y: number; label: string }[];
      sliders?: { name: string; min: number; max: number; value: number }[];
    }
  | {
      type: "geometry";
      id: string;
      points: { id: string; x: number; y: number }[];
      segments?: ([string, string] | { points: [string, string]; label?: string; arrow?: boolean })[];
      circles?: { center: string; through: string }[];
      tools: GeometryTool[];
    }
  | { type: "custom"; id: string; html: string | null; height: number | null; reason: string; spec?: string | null; events?: { type: string; data: string }[] };

export type WorkspaceDoc = {
  version: 1;
  phase: Phase;
  title: string;
  blocks: Block[];
  sources: { url: string; title: string }[];
  exam_on?: string | null; // review docs: the test day, YYYY-MM-DD
  from_block?: string | null; // a practice doc built from a review card: that card's block id
};

export type SavedBlockState =
  | { type: "quiz"; tries: number; done: boolean; text: string; selected: string | null; answered: { option: string; ok: boolean } | null }
  | { type: "practice"; skipped: boolean; done?: undefined }
  | { type: "steps"; entries: { text: string; state: "ok" | "review"; answer?: string; item?: number; why?: string; tries?: number; hint?: number; wrong?: string; plan_revealed?: boolean }[]; done: boolean; free: boolean; takeaway?: string; plan?: { item: number; revealed: boolean } }; // plan: the item whose plan question is passed

export type StudentWork = {
  blocks?: Record<string, SavedBlockState>;
  overrides?: Record<string, Record<number, "ok" | "review">>;
  taskDone?: string[];
  solve_mode?: SolveMode; // chosen once per workspace
};

export type Workspace = { id: string; doc: WorkspaceDoc; parent_workspace_id?: string | null; state?: StudentWork | null; restored?: boolean; queued?: QueuedAttempt };

export type BlankReason = "final_answer" | "other_step" | "given";

export type CheckResponse = {
  ok: boolean;
  state: "ok" | "review";
  done: boolean;
  answer_tex?: string;
  reason?: BlankReason; // a wrong blank number the server recognized
  line?: string;
  why?: string;
  takeaway?: string;
  reached?: string | null;
  message?: string | null;
};

export type LineState = "ok" | "review" | "pending" | "error";

export type BlockCtx = {
  sessionId?: string | null;
  preview?: { pending: boolean };
  queued?: QueuedAttempt;
  clearQueued?: () => void;
  askPending?: boolean; // The latest agent question awaits a student reply.
  workspaceId: string;
  state?: StudentWork | null;
  saveBlock?: (blockId: string, state: SavedBlockState) => void;
  phase: Phase;
  report: (type: string, data?: unknown) => void;
  afterQuiz?: (blockId: string, result: { ok: boolean | null; tries: number }) => ReactNode; // review docs: a link under a wrong answer's explanation
  check: (blockId: string, answer: string, previous: string[], item?: number) => Promise<CheckResponse>; // item: scaffold index
  hint?: (blockId: string, item: number, level: number) => Promise<string | null>;
  checkPlan?: (blockId: string, item: number, answer: string) => Promise<CheckResponse>; // grades a plan question only
  setSolveMode?: (mode: SolveMode) => void;
  onGuide?: (blockId: string, item: number) => void; // Doc sets it: "Cần hướng dẫn"
  hintNote?: { blockId: string; item: number; text: string } | null;
  overrides: Record<string, Record<number, "ok" | "review">>; // from SSE line_state, by block id
  hintCount: number;
  hintStart?: number; // a later part of a multi-part problem: hints already used when it opened are not its own // "Gợi ý" presses in this doc
  onSolved: (blockId: string) => void; // a steps block reached its final checkpoint
  help: { level: number; onHint: () => void; onIdea?: () => void; ideaPending: boolean; free?: boolean } | null; // Doc provides working-mode action state
  finished?: boolean; // Doc sets it per steps block; completed blocks ask for no more lines
  hidden?: boolean; // Doc sets it: this doc is not the shown phase (it stays mounted), so its blocks give up the pet anchor
  simulationPending?: Record<string, boolean>;
  simulationVersions?: Record<string, number>;
  simulationFailures?: Record<string, boolean>;
};

export type BlockProps<B> = { block: B; ctx: BlockCtx };
