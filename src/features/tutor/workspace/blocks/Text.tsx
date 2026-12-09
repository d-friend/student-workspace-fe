import { Md } from "@/shared/ui/md";
import type { BlockProps } from "@/features/tutor/workspace/types";
import type { Block } from "@/shared/api/types";
import styles from "./blocks.module.css";

export function Text({ block }: BlockProps<Extract<Block, { type: "text" }>>) {
  return (
    <div className={styles.prose}>
      <Md text={block.md} />
    </div>
  );
}
