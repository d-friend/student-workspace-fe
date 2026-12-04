"use client";

import { IconChevronRight } from "@tabler/icons-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ExamUpload } from "@/components/exam/ExamUpload";
import { ProfileGate } from "@/components/ProfileGate";
import { Shell } from "@/components/Shell";
import { Sidebar } from "@/components/sidebar/Sidebar";
import { useSidebar } from "@/components/sidebar/useSidebar";
import { Bone, InPlace, Loading } from "@/components/Skeleton";
import { useDesktop } from "@/hooks/useDesktop";
import { useLeaveSession } from "@/hooks/useLeaveSession";
import { ApiError, listExams, resumeSession, retryExam, type ExamRow } from "@/lib/api";
import { copy } from "@/lib/copy";
import { POLL_MS } from "@/lib/exam";
import { progressDateLabel } from "@/lib/progress";
import styles from "./Exam.module.css";

export function ExamsPage() {
  return <ProfileGate><ExamsContent /></ProfileGate>;
}

const when = (iso: string) => {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  return minutes >= 0 && minutes < 60 ? copy.examMinutesAgo(minutes) : progressDateLabel(iso);
};

function status(row: ExamRow): { tone: string; text: string } {
  if (row.status === "failed") return { tone: "failed", text: copy.examStatusFailed };
  if (row.status === "reading") return { tone: "busy", text: copy.examStatusReading };
  if (row.submitted) {
    return row.grading || row.correct === null || row.total === null
      ? { tone: "busy", text: copy.examStatusGrading }
      : { tone: "score", text: copy.examScoreShort(row.correct, row.total) };
  }
  return row.started_at ? { tone: "doing", text: copy.examStatusDoing } : { tone: "ready", text: copy.examStatusReady };
}

function Row({ row, onChanged }: { row: ExamRow; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [gone, setGone] = useState(false);
  const { tone, text } = status(row);
  const retry = async () => {
    setBusy(true);
    try {
      await retryExam(row.id);
    } catch (error) {
      if (error instanceof ApiError && error.code === "upload_again") setGone(true);
    }
    await onChanged();
    setBusy(false);
  };
  return <li className={styles.item}>
    <Link className={styles.row} href={`/exams/${row.id}`}>
      <span className={styles.rowText}>
        <span className={styles.rowTitle}>{row.title}</span>
        <time className={styles.rowWhen} dateTime={row.created_at}>{when(row.created_at)}</time>
      </span>
      <span className={styles.status} data-tone={tone}>{text}</span>
      <IconChevronRight size={18} className={styles.chevron} aria-hidden="true" />
    </Link>
    {row.status === "failed" && <div className={styles.rowAction}>
      {row.can_retry && !gone
        ? <button type="button" className={styles.secondary} disabled={busy} onClick={() => void retry()}><InPlace busy={busy}>{copy.sheetRetry}</InPlace></button>
        : <ExamUpload label={copy.examChooseAgain} />}
    </div>}
  </li>;
}

function ExamsContent() {
  const [rows, setRows] = useState<ExamRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const fresh = useLeaveSession();
  const side = useSidebar();
  const desktop = useDesktop();

  const load = useCallback(() => listExams().then(
    (next) => { setRows(next); setFailed(false); },
    () => setFailed(true),
  ), []);
  useEffect(() => { void load(); }, [load]);
  // A row that is being read or graded changes on its own.
  const waiting = rows?.some((row) => row.status === "reading" || (row.submitted && row.grading));
  const [asked, setAsked] = useState(0); // counted, so a failed ask is simply asked again
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => void load().finally(() => setAsked((n) => n + 1)), POLL_MS);
    return () => clearTimeout(timer);
  }, [waiting, asked, load]);

  const work = <main className={styles.listPage}>
    <div className={styles.content}>
      <header>
        <h1 className={styles.heading}>{copy.examTitle}</h1>
        <p className={styles.muted}>{copy.examIntro}</p>
      </header>
      {fresh.failed && <p role="alert" className={styles.fieldError}>{copy.sheetRetryHint}</p>}
      <ExamUpload card />
      <section>
        <h2 id="exams-yours" className={styles.group}>{copy.examYours}</h2>
        {failed && !rows ? <div className={styles.card}>
          <p role="alert" className={styles.muted}>{copy.examListFailed}</p>
          <button type="button" className={styles.secondary} onClick={() => void load()}>{copy.sheetRetry}</button>
        </div> : <Loading busy={!rows} label={copy.examYours} skeleton={<div className={styles.list}>
          {["62%", "74%", "55%"].map((w) => <div key={w} className={styles.skeletonRow}><Bone w={w} h={16} /><Bone w={72} h={12} /></div>)}
        </div>}>
          {rows && (rows.length
            ? <ul className={styles.list} aria-labelledby="exams-yours">{rows.map((row) => <Row key={row.id} row={row} onChanged={load} />)}</ul>
            : <p className={styles.empty}>{copy.examEmpty}</p>)}
        </Loading>}
      </section>
    </div>
  </main>;

  return <Shell work={work} layer={null} floatingPanels showCornerActions={!desktop} inert={side.drawerOpen && !desktop}
    sidebar={<Sidebar side={side} progress={{ active: false }} examsActive awayFromHome onNewProblem={() => void fresh.leave("/", true)} refreshKey="exams"
      onOpenSession={(sessionId) => resumeSession(sessionId).then(() => { window.location.assign("/"); return true; }, () => false)} />}
    side={desktop ? side.mode : undefined} />;
}
