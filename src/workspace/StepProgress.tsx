import { useId, useState } from "react";
import { IconChevronDown } from "@tabler/icons-react";
import { track } from "@/shared/lib/track";
import { lastNamedStage } from "@/features/progress/lib/stageResults";
import { useCopy } from "./WorkspaceCopy";
import { MdInline } from "@/shared/ui/md";
import type { Block, StudentWork } from "@/shared/api/types";
import styles from "./WorkspaceView.module.css";

type StepsBlock = Extract<Block, { type: "steps" }>;

export function acceptedSteps(block: StepsBlock, state?: StudentWork | null, overrides: Record<number, "ok" | "review"> = {}) {
  const saved = state?.blocks?.[block.id];
  const entries = saved?.type === "steps" ? saved.entries : [];
  let accepted = 0;
  while (accepted < entries.length && (overrides[accepted + 1] ?? entries[accepted].state) === "ok") accepted++;
  return accepted;
}

// reached: "Tự giải" only, the index of the last item the student has reached (-1 for none). A stage name past it would answer the plan question.
export function StepProgress({ block, state, overrides = {}, sessionId, part, reached }: { block: StepsBlock; state?: StudentWork | null; overrides?: Record<number, "ok" | "review">; sessionId?: string | null; part?: string | null; reached?: number }) {
  const copy = useCopy();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const total = block.scaffold?.length ?? 0;
  if (!total) return null;
  const accepted = acceptedSteps(block, state, overrides);
  const complete = accepted >= total;
  const current = Math.min(accepted + 1, total);
  const nodes = block.roadmap && Object.hasOwn(copy.roadmaps, block.roadmap) ? copy.roadmaps[block.roadmap] : undefined;
  const stage = complete ? undefined : block.scaffold?.[current - 1]?.stage;
  const lastNamed = complete ? Infinity : lastNamedStage(block.scaffold!.map((item) => item.stage), reached);
  const items = nodes?.map((name, i) => {
    const named = i <= lastNamed;
    const done = named && (complete || (stage !== undefined && i < stage));
    return (
      <span key={i} className={`${styles.progressNode} ${done ? styles.progressDone : ""} ${i === stage ? styles.progressCurrent : ""}`} aria-current={i === stage ? "step" : undefined}>
        {/* with no name the number is all there is to read out */}
        <span className={styles.progressMarker} aria-hidden={named || undefined}>{done ? "✓" : i + 1}</span>
        {named && <span className={styles.progressName}>{name}</span>}
      </span>
    );
  });
  return (
    <div className={styles.progress}>
      {part && <div className={styles.progressPart}><MdInline text={part} /></div>}
      {nodes ? <>
        <div className={styles.progressRow}>
          <div className={styles.progressNodes}>{items}</div>
          {/* Phones have no room for six names in a row: the row shows the current stage, and a tap lists them all. */}
          <button type="button" className={styles.progressToggle} aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => {
            if (!open) track("roadmap_opened", { block_id: block.id }, sessionId);
            setOpen(!open);
          }}>{stage !== undefined && nodes[stage] ? `${copy.approach}: ${stage <= lastNamed ? nodes[stage] : copy.roadmapStep(stage + 1)}` : copy.approach}<IconChevronDown size={18} aria-hidden="true" className={open ? styles.progressChevronOpen : undefined} /></button>
          <span className={styles.progressCount} aria-label={copy.stepProgress(current, total)}>{current}/{total}</span>
        </div>
        {open && <div id={listId} className={styles.progressList}>{items}</div>}
      </> : <span>{copy.stepProgress(current, total)}</span>}
    </div>
  );
}
