import { IconChevronRight } from "@tabler/icons-react";
import Link from "next/link";
import type { ExamRow } from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";
import { progressDateLabel } from "@/features/progress/lib/progress";
import { track } from "@/shared/lib/track";
import styles from "@/features/exams/Exam.module.css";

const when = (iso: string) => {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  return minutes >= 0 && minutes < 60 ? copy.examMinutesAgo(minutes) : progressDateLabel(iso);
};

function status(row: ExamRow): { tone: string; text: string } {
  if (row.status === "failed") return { tone: "failed", text: row.kind === "outline" ? copy.examStatusNotMade : copy.examStatusFailed };
  if (row.status === "blueprint") return { tone: "doing", text: copy.examStatusBlueprint };
  if (row.status === "generating") return { tone: "busy", text: copy.examStatusGenerating };
  if (row.status === "reading") return { tone: "busy", text: copy.examStatusReading };
  if (row.submitted) {
    return row.grading || row.correct === null || row.total === null
      ? { tone: "busy", text: copy.examStatusGrading }
      : { tone: "score", text: row.ungraded ? copy.examScoreUngraded(row.correct, row.total, row.ungraded) : copy.examScoreShort(row.correct, row.total) };
  }
  return row.started_at ? { tone: "doing", text: copy.examStatusDoing } : { tone: "ready", text: copy.examStatusReady };
}

// One exam as a row that opens it: shared by /exams (via "list") and the subject's page (via "project", where the chip would repeat the page).
export function ExamRowLink({ row, via }: { row: ExamRow; via: "list" | "project" }) {
  const { tone, text } = status(row);
  // A subject is only missing once the exam is read; while reading or after a failure there is nothing to file yet.
  const chip = row.subject ? row.subject.name : row.status === "ready" ? copy.examNoSubject : null;
  return <Link className={styles.row} href={`/exams/${row.id}`} onClick={() => track("exam_opened", { sheet_id: row.id, via })}>
    <span className={styles.rowText}>
      <span className={styles.rowTitle}>{row.title}</span>
      <span className={styles.rowSub}>
        <time className={styles.rowWhen} dateTime={row.created_at}>{when(row.created_at)}</time>
        {via === "list" && chip && <span className={styles.subject} data-unfiled={!row.subject || undefined}>{chip}</span>}
      </span>
    </span>
    <span className={styles.status} data-tone={tone}>{text}</span>
    <IconChevronRight size={18} className={styles.chevron} aria-hidden="true" />
  </Link>;
}
