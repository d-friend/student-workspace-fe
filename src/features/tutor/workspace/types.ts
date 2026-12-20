import type { ReactNode } from "react";
import type { CheckResponse, Phase, QueuedAttempt, SavedBlockState, SolveMode, StudentWork } from "@/shared/api/types";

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
  awaitingJudge?: (blockId: string, line: number) => boolean; // the line's check timed out and the master has not finished judging it
  checkPlan?: (blockId: string, item: number, answer: string) => Promise<CheckResponse>; // grades a plan question only
  setSolveMode?: (mode: SolveMode) => void;
  loadPlans?: () => Promise<void>; // writes this doc's plan questions, when "Tự giải" is picked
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
