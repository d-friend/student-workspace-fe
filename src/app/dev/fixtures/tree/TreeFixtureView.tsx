"use client";

import { Shell } from "@/shared/ui/Shell";
import { useDesktop } from "@/shared/hooks/useDesktop";
import { ProgressView } from "@/features/progress/ProgressView";
import { progressFixture, treeFixture } from "./treeFixture";

export function TreeFixtureView() {
  const desktop = useDesktop();
  return <Shell work={<ProgressView items={progressFixture} tree={treeFixture} ready failed={false} onRetry={() => {}} newFailed={false} />}
    layer={null} floatingPanels showCornerActions={!desktop} />;
}
