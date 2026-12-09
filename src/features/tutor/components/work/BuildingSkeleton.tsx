import type { Preview, PreviewSteps } from "@/shared/api/api";
import { copy, copyFor } from "@/shared/copy/copy";
import { MdInline } from "@/shared/ui/md";
import { renderBlock } from "@/features/tutor/workspace/blocks";
import { PartHeading } from "@/features/tutor/workspace/PartHeading";
import { WorkspaceCopy } from "@/features/tutor/workspace/WorkspaceCopy";
import { workspaceLocale } from "@/features/tutor/workspace/workspaceLocale";
import type { QueuedAnswer } from "@/features/tutor/workspace/queued";
import type { BlockCtx } from "@/features/tutor/workspace/types";
import type { Block, SolveMode } from "@/shared/api/types";
import { SolveChoice } from "@/features/tutor/workspace/SolveChoice";
import styles from "./BuildingSkeleton.module.css";

const asSteps = (block: PreviewSteps): Extract<Block, { type: "steps" }> => ({
  ...block, problem_id: block.problem_id ?? "", input: block.input ?? "math", roadmap: block.roadmap ?? undefined,
});
const firstItemKey = (block: PreviewSteps) => {
  const item = block.scaffold?.[0];
  return JSON.stringify([block.id, item?.kind, item?.kind === "choice" ? item.prompt : item?.template]);
};

// Grey shapes in the shape of the doc being built: learn is a title, text and an image; solve (also practice) is a
// problem card and step rows; review is the three-segment bar over note cards.
export function BuildingSkeleton({
  variant = "solve",
  problem,
  preview,
  onQueue,
  mode,
  onMode,
}: {
  variant?: "learn" | "solve" | "review";
  problem?: string; // Keep the student's problem visible while the preview loads.
  preview?: Preview | null;
  onQueue?: (answer: QueuedAnswer) => void;
  mode?: SolveMode | null; // the solve choice; with `onMode`, a solve or practice preview asks for it
  onMode?: (mode: SolveMode) => void;
}) {
  const b = (cls: string) => <span className={`${styles.block} ${cls}`} />;
  const ctx: BlockCtx = {
    phase: preview?.phase ?? "solve", workspaceId: "preview", report: () => {},
    overrides: {}, hintCount: 0, onSolved: () => {}, help: null,
    check: () => new Promise(() => {}),
  };
  const previewCtx = (block: PreviewSteps): BlockCtx => ({
    ...ctx, preview: { pending: block.pending },
    check: (blockId, answer, _previous, index) => {
      const item = block.scaffold?.[0];
      if (index === 0 && item?.kind === "choice") {
        const optionText = item.options[Number(answer)];
        if (optionText !== undefined) onQueue?.({ blockId, item: 0, input: "choice", prompt: item.prompt, optionText });
      } else if (index === 0 && item?.kind === "blank") {
        onQueue?.({ blockId, item: 0, input: "blank", template: item.template, value: answer });
      }
      return new Promise(() => {});
    },
  });
  const asks = !!onMode && (preview?.phase === "solve" || preview?.phase === "practice");
  const choosing = asks && !mode;
  // "Tự giải" shows no step before its plan question, which only the finished doc has: keep the building rows.
  const stepsHidden = choosing || (asks && mode === "self");
  const readySteps = !stepsHidden && preview?.blocks.some((blk) => blk.type === "steps" && !!blk.scaffold?.length);
  const previewCopy = preview ? copyFor(workspaceLocale({
    version: 1, phase: preview.phase, title: preview.title ?? "", sources: [],
    blocks: preview.blocks.flatMap((blk) => blk.type === "stub" ? [] : [blk.type === "steps" ? asSteps(blk) : blk]),
  })) : copy;
  return (
    <WorkspaceCopy.Provider value={previewCopy}>
      <section className={styles.wrap} aria-busy="true" data-variant={variant}>
        {variant === "review" ? (
          <div className={styles.stack}>
            <div className={styles.bar}>
              {[0, 1, 2].map(i => <div key={i} className={styles.seg} data-active={i === 0 || undefined}>{b(styles.segLabel)}{b(styles.segCount)}</div>)}
            </div>
            {b(styles.sectionLabel)}
            {[0, 1].map(i => <div key={i} className={styles.lesson}>
              {b(styles.lessonName)}
              <div className={styles.noteCard}>{b(styles.line)}{b(styles.line)}{b(styles.line)}{b(styles.line)}{b(styles.lineShort)}</div>
              {i === 1 && <div className={styles.mistakeCard}>{b(styles.mistakeLabel)}{b(styles.line)}</div>}
            </div>)}
            {b(styles.button)}
          </div>
        ) : variant === "learn" && preview && preview.blocks.length > 0 ? (
          <div className={styles.stack}>
            {preview.title && (
              <h1 className={styles.previewTitle}>
                <MdInline text={preview.title} />
              </h1>
            )}
            {preview.blocks.map((blk) =>
              blk.type === "stub" ? <div key={blk.id}>{b(styles.box)}</div> : <div key={blk.id}>{renderBlock(blk.type === "steps" ? asSteps(blk) : blk, ctx)}</div>,
            )}
            {b(styles.line)}
            {b(styles.lineShort)}
          </div>
        ) : variant === "learn" ? (
          <div className={styles.stack}>
            {b(styles.title)}
            <div className={styles.lines}>
              {b(styles.line)}
              {b(styles.line)}
              {b(styles.line)}
              {b(styles.lineShort)}
            </div>
            {b(styles.box)}
          </div>
        ) : (
          <div className={styles.stack}>
            {preview?.blocks.some((blk) => blk.type === "problem") ? preview.blocks.filter((blk) => blk.type === "problem").map((blk) =>
              <div key={blk.id}>{renderBlock(blk, ctx)}</div>,
            ) : <div className={styles.card}>
              {problem ? (
                <>
                  <h2 className={styles.problemLabel}>{previewCopy.problemLabel}</h2>
                  <p className={styles.problem}>{problem}</p>
                </>
              ) : (
                <>
                  {b(styles.label)}
                  {b(styles.line)}
                  {b(styles.lineShort)}
                </>
              )}
            </div>}
            {preview?.blocks.filter((blk) => blk.type !== "problem").map((blk) => {
              if (blk.type === "stub") return <div key={blk.id}>{b(styles.box)}</div>;
              if (blk.type === "steps") {
                if (stepsHidden || !blk.scaffold?.length) return null;
                // As in the built doc, only the first part of a multi-part problem is open.
                const later = !!blk.label && blk.id !== preview.blocks.find((other) => other.type === "steps")?.id;
                return <div key={firstItemKey(blk)}>
                  {blk.label && <PartHeading label={blk.label} status={later ? "later" : undefined} />}
                  {!later && renderBlock(asSteps(blk), previewCtx(blk))}
                </div>;
              }
              return <div key={blk.id}>{renderBlock(blk, ctx)}</div>;
            })}
            {choosing && <SolveChoice onPick={onMode} />}
            {!choosing && !readySteps && <div className={styles.card}>
              {[0, 1, 2].map((i) => (
                <div key={i} className={styles.entry}>
                  {b(styles.num)}
                  {b(styles.input)}
                </div>
              ))}
            </div>}
          </div>
        )}
      </section>
    </WorkspaceCopy.Provider>
  );
}
