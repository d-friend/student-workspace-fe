// "Tự giải" (documents/solve-yourself/spec.md): before each gated step the student picks what to do next.
import type { Block, SavedBlockState, SolveMode, StudentWork } from "@/shared/api/types";

type StepsBlock = Extract<Block, { type: "steps" }>;
type SavedSteps = Extract<SavedBlockState, { type: "steps" }>;

export const hasPlans = (blocks: { type: string; scaffold?: StepsBlock["scaffold"] }[]) =>
  blocks.some((b) => b.type === "steps" && !!b.scaffold?.some((item) => item.plan_options));

export const plansUnwritten = (blocks: { type: string; scaffold?: StepsBlock["scaffold"] }[]) =>
  blocks.some((b) => b.type === "steps" && !!b.scaffold?.some((item) => item.plan_options?.length === 0));

export const savedSteps = (state: StudentWork | null | undefined, blockId: string): SavedSteps | undefined => {
  const saved = state?.blocks?.[blockId];
  return saved?.type === "steps" ? saved : undefined;
};

/** The plan question open on the item at `pos`, or null. An item already answered, or already passed, asks nothing. */
export function planOpen(block: StepsBlock, mode: SolveMode | undefined, saved: SavedSteps | undefined, pos: number, free: boolean): string[] | null {
  if (mode !== "self" || free || saved?.plan?.item === pos || (saved?.entries.length ?? 0) > pos) return null;
  const options = block.scaffold?.[pos]?.plan_options;
  return options?.length ? options : null;
}

export const withPlan = (saved: SavedSteps | undefined, free: boolean, item: number, revealed: boolean): SavedSteps => ({
  ...saved, type: "steps", entries: saved?.entries ?? [], done: false, free, plan: { item, revealed },
});
