"use client";

import { useState } from "react";
import { PanelActions, Shell } from "@/shared/ui/Shell";
import { useDesktop } from "@/shared/hooks/useDesktop";
import type { BlockCtx } from "@/features/tutor/workspace/types";
import type { WorkspaceDoc } from "@/shared/api/types";
import { WorkspaceView } from "@/features/tutor/workspace/WorkspaceView";
import styles from "../../page.module.css";

const noop = () => {};

const phases = ["learn", "learn", "solve", "practice", "solve"] as const;

// tabs > 1 clones the doc into that many tabs (max 5) so the tab strip can be screenshotted.
export function FixtureView({ doc, tabs = 1 }: { doc: WorkspaceDoc; tabs?: number }) {
  const [activeId, setActive] = useState("fx");
  const desktop = useDesktop();
  const list = Array.from({ length: Math.min(Math.max(tabs, 1), 5) }, (_, i) => ({
    id: i ? `fx${i}` : "fx",
    doc: i ? { ...doc, title: `${doc.title} ${i + 1}`, phase: phases[i] } : doc,
    phase: i ? phases[i] : doc.phase,
  }));
  const makeCtx = (): BlockCtx => ({
    workspaceId: "fx",
    phase: doc.phase,
    report: noop,
    check: async (blockId, answer, _previous, item) => {
      const block = doc.blocks.find((b) => b.type === "steps" && b.id === blockId);
      if (block?.type !== "steps" || (!block.label && block.roadmap !== "motion_current") || item === undefined) return { ok: true, state: "ok", done: false };
      const current = block.scaffold?.[item];
      const done = item === (block.scaffold?.length ?? 0) - 1;
      return { ok: true, state: "ok", done, ...(current?.kind === "choice" && { line: current.options[Number(answer)] }), ...(done && { takeaway: "Dùng quan hệ thời gian để lập phương trình chuyển động." }) };
    },
    // solve-self.json: the plan question's right option is the item's goal.
    checkPlan: async (blockId, item, answer) => {
      const block = doc.blocks.find((b) => b.type === "steps" && b.id === blockId);
      const scaffold = block?.type === "steps" ? block.scaffold?.[item] : undefined;
      const ok = scaffold?.plan_options?.[Number(answer)] === scaffold?.goal;
      return ok ? { ok, state: "ok", done: false } : { ok, state: "review", done: false, message: "Chưa có đủ dữ kiện cho việc này: còn một đại lượng chưa được biểu diễn." };
    },
    overrides: {},
    hintCount: 0,
    onSolved: noop,
    help: null,
  });
  return (
    <Shell
      floatingPanels
      showCornerActions={!desktop}
      layer={null}
      work={
        <div className={styles.viewWrap} data-shell-panel>
          {desktop && <PanelActions />}
          <WorkspaceView tabs={list} activeId={activeId} onActive={setActive} makeCtx={makeCtx} />
        </div>
      }
    />
  );
}
