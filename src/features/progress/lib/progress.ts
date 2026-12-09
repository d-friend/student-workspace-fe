import { resumeSession, setActiveWorkspace, type ProgressItem } from "@/shared/api/api";
import { copy, getLocale } from "@/shared/copy/copy";
import { track } from "@/shared/lib/track";
import { lastNamedStage, stageResults } from "@/features/progress/lib/stageResults";

export function progressCards(items: ProgressItem[]): ProgressItem[] {
  return items.filter(item => (item.phase === "solve" || item.phase === "practice") && item.steps?.entries.some(entry => entry.state === "ok"));
}

// With a workspace id (tree reopen) that tab becomes the active one; the caller's own tree event replaces history_session_viewed.
export function openProgressSession(item: Pick<ProgressItem, "session_id" | "created_at"> & { tabs?: number }, destination: "reload" | "/", workspaceId?: string): Promise<void> {
  if (workspaceId === undefined) {
    const createdAt = Date.parse(item.created_at);
    const ageDays = Number.isFinite(createdAt) ? Math.max(0, Math.floor((Date.now() - createdAt) / 86_400_000)) : 0;
    track("history_session_viewed", { tabs: item.tabs ?? 0, age_days: ageDays }, item.session_id);
  }
  // A failed resume leaves the current view available, as in the history sidebar.
  return resumeSession(item.session_id).then(() => workspaceId === undefined ? undefined : setActiveWorkspace(item.session_id, workspaceId)).then(() => {
    if (destination === "reload") window.location.reload();
    else window.location.assign(destination);
  }, () => {});
}

export function progressDateLabel(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const now = new Date();
  // Like sidebar grouping, compare local calendar days (also across DST), not elapsed hours.
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  const age = day(now) - day(date);
  return age === 0 ? copy.historyToday : age === 1 ? copy.historyYesterday : new Intl.DateTimeFormat(getLocale() === "vi" ? "vi-VN" : "en-US", { month: "short", day: "numeric" }).format(date);
}

/** A stage's name on a card, or only its number where a self solve has not reached it. */
export function stageLabel(item: ProgressItem, stage: number): string | null {
  if (!item.roadmap || !Object.hasOwn(copy.roadmaps, item.roadmap)) return null;
  const name = copy.roadmaps[item.roadmap][stage];
  if (name === undefined) return null;
  const named = item.steps?.done || stage <= lastNamedStage(item.stages ?? [], item.reached);
  return named ? name : copy.roadmapStep(stage + 1);
}

export function stoppedAt(item: ProgressItem): string | null {
  if (item.phase === "learn" || !item.roadmap || !Object.hasOwn(copy.roadmaps, item.roadmap) || !item.stages || !item.steps) return null;
  const row = stageResults(item.stages, item.steps.entries, item.steps.free).find(row => row.result === "todo");
  return row ? stageLabel(item, row.stage) : null;
}
