import type { ReactNode, Ref } from "react";
import { copy } from "@/shared/copy/copy";
import { FeedbackButton } from "./FeedbackButton";
import { ThemeToggle } from "./ThemeToggle";
import styles from "./Shell.module.css";

// `tabsRef` receives the slot where the workspace's tab strip is rendered, so tabs and buttons share one bar.
// `flush`: start the slot at the panel's content edge instead of the doc column's (a left-aligned page, like a subject's).
export function PanelActions({ tabsRef, children, flush = false }: { tabsRef?: Ref<HTMLDivElement>; children?: ReactNode; flush?: boolean }) {
  return <div className={styles.panelActions} data-panel-header data-flush={flush || undefined}><div ref={tabsRef} className={styles.tabsSlot}>{children}</div><FeedbackButton /><ThemeToggle /></div>;
}

// The main content is inert while the mobile sidebar is open.
export function Shell({
  bar,
  menuRef,
  sidebar,
  side,
  work,
  layer,
  chatOpen = false,
  floatingPanels = false,
  showCornerActions = true,
  inert = false,
}: {
  sidebar?: ReactNode;
  side?: "open" | "rail";
  bar?: ReactNode;
  menuRef?: Ref<HTMLDivElement>;
  work: ReactNode;
  layer: ReactNode;
  chatOpen?: boolean;
  floatingPanels?: boolean;
  showCornerActions?: boolean;
  inert?: boolean;
}) {
  return (
    <div className={styles.shell} data-chat={chatOpen || undefined} data-floating-panels={floatingPanels || undefined} data-side={sidebar ? side ?? "rail" : undefined} data-sidebar={sidebar ? true : undefined} data-top-bar={!!bar || undefined}>
      {sidebar && <aside className={styles.sidebar} data-shell-panel>{sidebar}</aside>}
      <div className={styles.stage} inert={inert}>
        {bar && <header className={styles.topBar}>
          <div className={styles.menuSlot} ref={menuRef} />
          {bar}
          <FeedbackButton />
          <ThemeToggle />
        </header>}
        <main aria-label={copy.workLabel} className={styles.work}>
          {work}
        </main>
        {!bar && !chatOpen && showCornerActions && <><FeedbackButton /><ThemeToggle /></>}
      </div>
      {layer}
    </div>
  );
}
