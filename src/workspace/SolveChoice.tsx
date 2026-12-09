import { useId } from "react";
import { useCopy } from "./WorkspaceCopy";
import type { SolveMode } from "@/shared/api/types";
import styles from "./blocks/working.module.css";

// Shown in place of the steps before the student touches a problem, and in the building preview.
export function SolveChoice({ onPick }: { onPick: (mode: SolveMode) => void }) {
  const copy = useCopy();
  const titleId = useId();
  const choices: [SolveMode, string, string][] = [["self", copy.solveSelf, copy.solveSelfNote], ["guided", copy.solveGuided, copy.solveGuidedNote]];
  return (
    <section className={styles.card} role="group" aria-labelledby={titleId} data-solve-choice>
      <p id={titleId} className={styles.choiceTitle}>{copy.solveChoiceTitle}</p>
      <div className={styles.options}>
        {choices.map(([mode, name, note]) => (
          <button key={mode} type="button" className={`${styles.btn} ${styles.choice}`} onClick={() => onPick(mode)}>
            <span className={styles.choiceName}>{name}</span>
            <span className={styles.small}>{note}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
