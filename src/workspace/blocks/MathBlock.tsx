import { TeX } from "@/shared/ui/TeX";
import type { BlockProps } from "@/workspace/types";
import type { Block } from "@/shared/api/types";
import styles from "./blocks.module.css";

export function MathBlock({ block }: BlockProps<Extract<Block, { type: "math" }>>) {
  return (
    <div className={styles.math}>
      <TeX tex={block.tex} display />
    </div>
  );
}
