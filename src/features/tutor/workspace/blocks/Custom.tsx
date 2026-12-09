import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { WorkspaceFrame } from "@/features/tutor/components/work/WorkspaceFrame";
import { useCopy } from "@/features/tutor/workspace/WorkspaceCopy";
import { customFrames, frameDoc } from "@/features/tutor/lib/frame";
import type { BlockProps } from "@/features/tutor/workspace/types";
import type { Block } from "@/shared/api/types";
import styles from "./blocks.module.css";

type CustomBlock = Extract<Block, { type: "custom" }>;

// AI-written HTML in the sandboxed bridge iframe; its events reach the workspace queue via customFrames.
export function Custom({ block, ctx }: BlockProps<CustomBlock>) {
  const copy = useCopy();
  const ref = useRef<HTMLIFrameElement>(null);
  // Empty on the server, so render never reads location.
  const origin = useSyncExternalStore(() => () => {}, () => location.origin, () => "");
  const version = ctx.simulationVersions?.[`${ctx.workspaceId}:${block.id}`] ?? 0;
  const [fit, setFit] = useState<number | null>(null);
  // The frame reports its content height, so a model that picked too small a height cannot cut off the controls.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const h = e.data?.dfriendHeight;
      if (e.source === ref.current?.contentWindow && Number.isFinite(h)) setFit(Math.ceil(h));
    };
    addEventListener("message", onMessage);
    return () => removeEventListener("message", onMessage);
  }, [version]);
  useEffect(() => {
    const win = ref.current?.contentWindow;
    if (!win) return;
    customFrames.set(win, ctx.workspaceId);
    return () => void customFrames.delete(win);
  }, [version, block.html, ctx.workspaceId]);
  if (block.html === null) {
    return ctx.simulationPending?.[`${ctx.workspaceId}:${block.id}`] && !ctx.simulationFailures?.[`${ctx.workspaceId}:${block.id}`] ? (
      <div className={styles.simLoading} aria-busy="true" style={{ minHeight: 360, display: "grid", placeItems: "center", color: "var(--muted)" }}>
        <span>{copy.simulationBuilding}</span>
      </div>
    ) : <p className={styles.failed}>{copy.simulationFailed}</p>;
  }
  return <WorkspaceFrame key={version} srcDoc={frameDoc(block.html, origin)} iframeRef={ref} height={fit ?? block.height ?? undefined} />;
}
