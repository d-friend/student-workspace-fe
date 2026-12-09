import { IconShare } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { copy } from "@/shared/copy/copy";
import { shareWorkspace } from "@/features/share/lib/share";
import { track } from "@/shared/lib/track";
import styles from "@/features/exams/Exam.module.css";

// Opens the phone's share sheet with the link, or copies it. The friend gets their own copy to take: nothing of the sharer's goes with it.
export function ExamShare({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(""), 2500);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  const share = async () => {
    setBusy(true);
    setFeedback("");
    track("exam_shared", { sheet_id: id });
    try {
      if (await shareWorkspace(window.location.origin, `/s/exam/${encodeURIComponent(id)}`, copy.examShareText, navigator, copy.examShareText) === "copied") setFeedback(copy.examShareCopied);
    } catch {
      setFeedback(copy.workspaceShareFailed);
    } finally {
      setBusy(false);
    }
  };
  return <div className={styles.shareRow}>
    <button type="button" className={styles.secondary} disabled={busy} onClick={() => void share()}><IconShare size={18} stroke={1.8} aria-hidden="true" /> {copy.examShare}</button>
    <span role="status" className={styles.muted}>{feedback}</span>
  </div>;
}
