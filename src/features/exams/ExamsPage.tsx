"use client";

import { useCallback, useEffect, useState } from "react";
import { ExamRowLink } from "@/features/exams/components/ExamRowLink";
import { ExamUpload } from "@/features/exams/components/ExamUpload";
import { ProfileGate } from "@/shared/ui/ProfileGate";
import { Shell } from "@/shared/ui/Shell";
import { Sidebar } from "@/features/tutor/components/sidebar/Sidebar";
import { useSidebar } from "@/features/tutor/components/sidebar/useSidebar";
import { Bone, InPlace, Loading } from "@/shared/ui/Skeleton";
import { useDesktop } from "@/shared/hooks/useDesktop";
import { useLeaveSession } from "@/shared/hooks/useLeaveSession";
import { ApiError, listExams, resumeSession, retryExam, type ExamRow } from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";
import { POLL_MS } from "@/features/exams/lib/exam";
import styles from "@/features/exams/Exam.module.css";

export function ExamsPage() {
  return <ProfileGate><ExamsContent /></ProfileGate>;
}

function Row({ row, onChanged }: { row: ExamRow; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [gone, setGone] = useState(false);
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
    <ExamRowLink row={row} via="list" />
    {row.status === "failed" && <div className={styles.rowAction}>
      {row.can_retry && !gone
        ? <button type="button" className={styles.secondary} disabled={busy} onClick={() => void retry()}><InPlace busy={busy}>{copy.sheetRetry}</InPlace></button>
        : <ExamUpload kind={row.kind} label={copy.examChooseAgain} />}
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
  const waiting = rows?.some((row) => row.status === "reading" || row.status === "generating" || (row.submitted && row.grading));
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
      <div className={styles.doors}>
        <ExamUpload card />
        <ExamUpload card kind="outline" />
      </div>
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
