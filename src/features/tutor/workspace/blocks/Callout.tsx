import { IconAlertTriangle, IconBookmark, IconBulb, IconNotes, IconRepeat } from "@tabler/icons-react";
import { useCopy } from "@/features/tutor/workspace/WorkspaceCopy";
import { Md } from "@/shared/ui/md";
import type { BlockProps } from "@/features/tutor/workspace/types";
import type { Block } from "@/shared/api/types";
import styles from "./blocks.module.css";

const TONES = { idea: IconBulb, remember: IconBookmark, warning: IconAlertTriangle, note: IconNotes, mistake: IconRepeat };

export function Callout({ block }: BlockProps<Extract<Block, { type: "callout" }>>) {
  const copy = useCopy();
  const Icon = TONES[block.tone];
  const label = { idea: copy.calloutIdea, remember: copy.calloutRemember, warning: copy.calloutWarning, note: copy.reviewSegNotes, mistake: copy.reviewMistake }[block.tone];
  return (
    <aside className={`${styles.card} ${block.tone === "idea" ? styles.idea : ""}`}>
      <p className={styles.label}>
        <Icon size={20} stroke={2} aria-hidden="true" />
        {label}
      </p>
      <div className={styles.prose}>
        <Md text={block.md} />
      </div>
    </aside>
  );
}
