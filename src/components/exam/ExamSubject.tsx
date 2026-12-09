import { useState } from "react";
import { SubjectChooser } from "@/features/packs/components/SubjectChooser";
import { setExamSubject, type Exam } from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";
import styles from "@/features/exams/Exam.module.css";

// The subject the exam is filed under, with "Đổi môn"; while it is unfiled, the question instead. Never blocks the exam: the page below works either way.
export function ExamSubject({ exam, reload }: { exam: Exam; reload: () => Promise<unknown> }) {
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (exam.status !== "ready" || exam.subject_pending) return null; // nothing to file until it is read and named
  const current = exam.subject?.name;
  const choose = async (subject: string) => {
    setBusy(true);
    setFailed(false);
    try {
      await setExamSubject(exam.id, subject);
      await reload();
      setChanging(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const guesses = exam.subject_guesses ?? [];
  const asking = !current; // unfiled: D-Friend was unsure (guesses as chips) or its call failed (only "Môn khác")
  return <>
    {!asking && <div className={styles.subjectBar}>
      <p>{copy.examSubjectLine(current)}</p>
      <button type="button" className={styles.linkButton} aria-expanded={changing} onClick={() => setChanging((v) => !v)}>{copy.packChangeSubject}</button>
    </div>}
    {(asking || changing) && <div className={styles.card}>
      <SubjectChooser ask={copy.examAskSubject} busy={busy} onChoose={(subject) => void choose(subject)}
        options={(asking || guesses.length ? guesses : copy.packSubjectStandard).filter((s) => s !== current)} />
      {failed && <p role="alert" className={styles.fieldError}>{copy.examSubjectFailed}</p>}
    </div>}
  </>;
}
