"use client";

import { IconArrowLeft, IconClock, IconInfoCircle } from "@tabler/icons-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Form, Result } from "@/features/exams/ExamSheet";
import { ExamBlueprint } from "@/features/exams/components/ExamBlueprint";
import { MinutesStepper, TimeChips } from "@/features/exams/components/Minutes";
import { ExamShare } from "@/features/exams/components/ExamShare";
import { ExamSubject } from "@/features/exams/components/ExamSubject";
import { ExamUpload } from "@/features/exams/components/ExamUpload";
import { ProfileGate } from "@/shared/ui/ProfileGate";
import { Bone, InPlace, Loading } from "@/shared/ui/Skeleton";
import { ApiError, disputeExamItem, getExam, retryExam, startExam, startExamReview, submitExam, type Exam, type ExamItem, type SheetAnswer, type SheetVerdict } from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";
import { track } from "@/shared/lib/track";
import { clock, POLL_MS, suggestedMinutes, WARN_MS } from "@/features/exams/lib/exam";
import { MdInline } from "@/shared/ui/md";
import styles from "@/features/exams/Exam.module.css";

export function ExamPage() {
  const { id } = useParams<{ id: string }>();
  return <ProfileGate><ExamContent key={id} id={id} /></ProfileGate>;
}

// Work that goes on without the student: reading the file, or writing a new paper from it.
function Working({ title, label, done, total, note }: { title: string; label: string; done?: number; total?: number; note: string }) {
  return <div className={styles.card} role="status">
    <p className={styles.cardTitle}>{title}</p>
    {total
      ? <progress className={styles.progress} aria-label={label} value={done} max={total} />
      : <Bone h={8} />}
    <Bone w="92%" h={14} /><Bone w="76%" h={14} /><Bone w="84%" h={14} />
    <p className={styles.muted}>{note}</p>
  </div>;
}

function Failed({ exam, reload }: { exam: Exam; reload: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState(false);
  // Nothing to ask about in the file: a second read finds the same, so there is no Thử lại.
  const noContent = exam.error === "no_questions";
  const canRetry = exam.can_retry && !gone && !noContent;
  const retry = async () => {
    setBusy(true);
    setError(false);
    try {
      await retryExam(exam.id);
      await reload();
    } catch (err) {
      if (err instanceof ApiError && err.code === "upload_again") setGone(true);
      else if (err instanceof ApiError && err.code === "exam_busy") await reload();
      else setError(true);
    }
    setBusy(false);
  };
  return <div className={styles.card}>
    <p role="alert" className={styles.cardTitle}>{noContent ? copy.examNoContent : exam.kind === "outline"
      ? canRetry ? copy.examOutlineFailed : copy.examOutlineFailedGone
      : canRetry ? copy.examReadFailed : copy.examReadFailedGone}</p>
    {error && <p role="alert" className={styles.fieldError}>{copy.sheetRetryHint}</p>}
    <div className={styles.actions}>
      {canRetry && <button type="button" className={styles.primary} disabled={busy} onClick={() => void retry()}><InPlace busy={busy}>{copy.sheetRetry}</InPlace></button>}
      <ExamUpload kind={exam.kind} label={noContent ? copy.examChooseOther : canRetry && exam.kind !== "outline" ? copy.examChoose : copy.examChooseAgain} className={canRetry ? styles.secondary : styles.primary} />
    </div>
  </div>;
}

const KINDS = ["choice", "true_false", "match", "short", "essay"] as const;

function Setup({ exam, reload }: { exam: Exam; reload: () => Promise<unknown> }) {
  const [timed, setTimed] = useState(true);
  const [minutes, setMinutes] = useState(() => exam.blueprint?.minutes ?? suggestedMinutes(exam.items));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const first = exam.items[0];
  const set = (next: number) => {
    setMinutes(next);
    setTimed(true);
  };
  const start = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await startExam(exam.id, timed ? minutes * 60 : null);
      await reload();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return <>
    <p className={styles.counts}>
      {[copy.examCount(exam.items.length), ...KINDS.flatMap((kind) => {
        const n = exam.items.filter((item) => item.kind === kind).length;
        return n ? [`${n} ${copy.examKinds[kind]}`] : [];
      })].join(" · ")}
    </p>
    {exam.dropped > 0 && <p className={styles.warning}>{copy.examDropped(exam.dropped)}</p>}
    {/* The first question, so they see it read the right file. */}
    {first && <blockquote className={styles.peek}><p><b>{first.label}.</b> <MdInline text={first.question.md.split(/\n\s*\n/)[0]} /></p></blockquote>}
    <fieldset className={styles.timing}>
      <legend>{copy.examTimedQuestion}</legend>
      <div className={styles.choice} data-on={timed || undefined}>
        <label><input type="radio" name="timing" checked={timed} onChange={() => setTimed(true)} />{copy.examTimed}</label>
        <MinutesStepper minutes={minutes} onChange={set} />
        <TimeChips minutes={timed ? minutes : null} onChange={set} />
      </div>
      <div className={styles.choice} data-on={!timed || undefined}>
        <label><input type="radio" name="timing" checked={!timed} onChange={() => setTimed(false)} />{copy.examUntimed}</label>
      </div>
    </fieldset>
    <p className={styles.honest}><IconInfoCircle size={18} aria-hidden="true" />{exam.has_doc_key ? copy.examAiNoteDoc : copy.examAiNote}</p>
    {failed && <p role="alert" className={styles.fieldError}>{copy.examStartFailed}</p>}
    <div className={styles.bottom}>
      <button type="button" className={styles.primary} disabled={busy || !exam.items.length} onClick={() => void start()}><InPlace busy={busy}>{copy.examStart}</InPlace></button>
    </div>
  </>;
}

// Milliseconds left, from the server's start time on the server's clock: never counted down from page load.
function useRemaining(exam: Exam | null, skewMs: number): number | null {
  const deadline = exam?.started_at && exam.time_limit_s && !exam.submitted ? Date.parse(exam.started_at) + exam.time_limit_s * 1000 : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (deadline === null) return;
    const update = () => setNow(Date.now());
    update();
    const timer = setInterval(update, 250);
    // A phone coming back from sleep catches up at once.
    document.addEventListener("visibilitychange", update);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", update); };
  }, [deadline]);
  // Never more than the limit: the Date header drops the milliseconds.
  return deadline === null ? null : Math.min(exam!.time_limit_s! * 1000, deadline - (now + skewMs));
}

function Doing({ exam, remaining, expired, submit }: {
  exam: Exam; remaining: number | null; expired: boolean; submit: (answers: Record<string, SheetAnswer>) => Promise<void>;
}) {
  const warn = remaining !== null && remaining <= WARN_MS;
  const before = remaining === null ? null : <>
    <span className={styles.timer} role="timer" aria-label={copy.examTimeLeft}><IconClock size={18} aria-hidden="true" />{clock(remaining)}</span>
  </>;
  return <>
    {/* Said once, when the bar turns: the region is there before its text. */}
    <span className={styles.srOnly} aria-live="polite">{warn ? copy.examFiveLeft : ""}</span>
    <Form id={exam.id} items={exam.items} submit={submit} expired={expired} topBar={{ before, warn }} essayHint={copy.examResultField} />
  </>;
}

function Grading({ exam }: { exam: Exam }) {
  const { settled, total } = exam.key_progress;
  return <div className={styles.card} role="status">
    <p className={styles.cardTitle}>{copy.examGrading(settled, total)}</p>
    <progress className={styles.progress} aria-label={copy.examStatusGrading} value={settled} max={total || 1} />
    <p className={styles.muted}>{copy.examGradingNote}</p>
  </div>;
}

function Graded({ exam, reload }: { exam: Exam; reload: () => Promise<unknown> }) {
  const [picked, setPicked] = useState<{ item: ExamItem; verdict: SheetVerdict } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (picked) dialog.current?.showModal(); }, [picked]);

  const results = exam.results!;
  const ungraded = Object.entries(results).filter(([, result]) => result.verdict === "ungraded").map(([position]) => Number(position));
  const disputed = ungraded.filter((position) => exam.disputed?.includes(position)).length;
  const dispute = async () => {
    if (!picked) return;
    setBusy(true);
    setFailed(false);
    try {
      await disputeExamItem(exam.id, picked.item.position);
      await reload();
      setPicked(null);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  return <>
    <Result items={exam.items} graded={{ correct: exam.correct ?? 0, total: exam.total ?? 0, results, answers: exam.answers ?? {}, skills: exam.skills ?? [] }}
      review={() => startExamReview(exam.id)}
      onPick={(item, verdict) => { setFailed(false); setPicked({ item, verdict }); }}
      note={<div className={styles.scoreNote}>
        {ungraded.length > 0 && <p className={styles.ungraded}>
          {(disputed === 0 ? copy.examUngraded : disputed === ungraded.length ? copy.examUngradedDisputed : copy.examUngradedMixed)(ungraded.length)}
        </p>}
        <p className={styles.honest}><IconInfoCircle size={18} aria-hidden="true" />{copy.examResultNote}</p>
      </div>} />
    {picked && <dialog ref={dialog} className={styles.sheet} aria-labelledby="exam-dispute" onClose={() => setPicked(null)}>
      <h2 id="exam-dispute">{picked.item.label} · {picked.verdict === "correct" ? copy.sheetMarkCorrect : copy.sheetMarkWrong}</h2>
      <p>{copy.examDisputeBody}</p>
      {failed && <p role="alert" className={styles.fieldError}>{copy.examDisputeFailed}</p>}
      <div className={styles.sheetActions}>
        <button type="button" className={styles.primary} disabled={busy} onClick={() => void dispute()}><InPlace busy={busy}>{copy.examDispute}</InPlace></button>
        <button type="button" className={styles.secondary} autoFocus onClick={() => setPicked(null)}>{copy.sheetClose}</button>
      </div>
    </dialog>}
  </>;
}

// The sheet over the page when the clock reaches zero. It can be closed only once there is nothing left to wait for.
function TimeUp({ text, action }: { text: string; action?: string }) {
  const [closed, setClosed] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  if (closed) return null;
  return <dialog ref={dialog} className={styles.sheet} aria-labelledby="exam-time-up" onCancel={(event) => event.preventDefault()}>
    <span className={styles.sheetIcon}><IconClock size={28} aria-hidden="true" /></span>
    <h2 id="exam-time-up" role="status">{text}</h2>
    {action && <div className={styles.sheetActions}><button type="button" className={styles.primary} autoFocus onClick={() => setClosed(true)}>{action}</button></div>}
  </dialog>;
}

function ExamContent({ id }: { id: string }) {
  const [data, setData] = useState<{ exam: Exam; skewMs: number } | null>(null);
  const [error, setError] = useState<"missing" | "failed" | null>(null);
  const [timeUp, setTimeUp] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);

  const load = useCallback(() => getExam(id).then((next) => {
    setData(next);
    setError(null);
    return next.exam;
  }), [id]);
  const fail = useCallback((err: unknown) => setError(err instanceof ApiError && err.status === 404 ? "missing" : "failed"), []);
  useEffect(() => { load().catch(fail); }, [load, fail]);

  const exam = data?.exam ?? null;
  // Once per opening of a marked exam: a dispute reloads it, and that is not a second view.
  const viewed = useRef(false);
  const marked = !!exam?.submitted && !!exam.results;
  useEffect(() => {
    if (!marked || viewed.current) return;
    viewed.current = true;
    track("exam_result_viewed", { sheet_id: id });
  }, [marked, id]);
  // subject_pending: the subject is being named right after the read; it always ends, filed or not.
  const waiting = !!exam && (exam.status === "reading" || exam.status === "generating" || (exam.submitted && !exam.results) || !!exam.subject_pending);
  // While reading, naming or marking, ask again every 2 s; a failed ask is simply asked again.
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => void load().catch(() => {}).finally(() => setAsked((n) => n + 1)), POLL_MS);
    return () => clearTimeout(timer);
  }, [waiting, asked, load]);

  const remaining = useRemaining(exam, data?.skewMs ?? 0);
  const expired = remaining !== null && remaining <= 0;
  if (expired && !timeUp) setTimeUp(true);

  const submit = async (answers: Record<string, SheetAnswer>) => {
    try {
      await submitExam(id, answers);
      await load();
    } catch (err) {
      setSendFailed(true);
      throw err;
    }
  };

  const body = () => {
    if (!exam) return null;
    if (exam.status === "reading") {
      const { pages } = exam;
      return <Working title={pages ? copy.examReadingPage(pages.done, pages.total) : copy.examReading} label={copy.examReading} done={pages?.done} total={pages?.total} note={copy.examMayLeave} />;
    }
    if (exam.status === "blueprint") return <ExamBlueprint exam={exam} reload={load} />;
    if (exam.status === "generating") return <Working title={copy.examGenerating} label={copy.examGenerating} note={copy.examGeneratingNote} />;
    if (exam.status === "failed") return <Failed exam={exam} reload={load} />;
    if (exam.submitted) return exam.results ? <Graded exam={exam} reload={load} /> : <Grading exam={exam} />;
    if (exam.started_at) return <Doing exam={exam} remaining={remaining} expired={expired} submit={submit} />;
    return <Setup exam={exam} reload={load} />;
  };

  return <main className={styles.page}>
    <Link className={styles.back} href="/exams"><IconArrowLeft size={18} aria-hidden="true" />{copy.examBack}</Link>
    {exam && <h1 className={styles.title}>{exam.title}</h1>}
    {/* Out of the way of a running exam; the student can file it before or after. */}
    {exam && !(exam.started_at && !exam.submitted) && <ExamSubject exam={exam} reload={load} />}
    {exam?.status === "ready" && !(exam.started_at && !exam.submitted) && <ExamShare id={exam.id} />}
    {error && !exam ? <div className={styles.card}>
      <p role="alert" className={styles.cardTitle}>{error === "missing" ? copy.examMissing : copy.examLoadFailed}</p>
      {error === "failed" && <button type="button" className={styles.secondary} onClick={() => void load().catch(fail)}>{copy.sheetRetry}</button>}
    </div> : <Loading busy={!exam} label={copy.sheetOpening} skeleton={<div className={styles.card}><Bone w="60%" h={22} /><Bone h={14} /><Bone w="80%" h={14} /><Bone h={44} /></div>}>
      {body()}
    </Loading>}
    {timeUp && <TimeUp
      text={exam?.submitted ? copy.examTimeUpSent : sendFailed ? copy.examTimeUpFailed : copy.examTimeUpSending}
      action={exam?.submitted ? copy.examSee : undefined} />}
  </main>;
}
