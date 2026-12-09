// The extra parts of a review card that came from an uploaded exam (documents/exam-sheet/spec-v3.md §4.7).
import { IconChevronDown, IconMinus, IconQuestionMark, IconX } from "@tabler/icons-react";
import { useCallback, useEffect, useState } from "react";
import { Bone, InPlace } from "@/shared/ui/Skeleton";
import { disputeExamItem, getExam, getExamSolution, type Exam } from "@/shared/api/api";
import { Md, MathInline } from "@/shared/ui/md";
import { useCopy } from "@/features/tutor/workspace/WorkspaceCopy";
import styles from "@/features/review/components/ReviewBody.module.css";

/** The exam behind a review: the student's answers and verdicts. Null until loaded, and for someone else's copy. */
export function useReviewExam(id: string | undefined) {
  const [exam, setExam] = useState<Exam | null>(null);
  const load = useCallback(() => id ? getExam(id).then((next) => setExam(next.exam), () => {}) : Promise.resolve(), [id]);
  useEffect(() => { void load(); }, [load]);
  return { exam, reload: load };
}

export function ExamVerdict({ verdict, said }: { verdict: "wrong" | "unknown" | "ungraded" | "correct"; said: string | null }) {
  const copy = useCopy();
  const [Icon, label] = verdict === "ungraded" ? [IconMinus, copy.examMarkUngraded]
    : verdict === "unknown" ? [IconQuestionMark, copy.sheetMarkUnknown] : [IconX, copy.sheetMarkWrong];
  return <span className={styles.examVerdict} data-verdict={verdict}>
    <Icon size={16} stroke={2.5} role="img" aria-label={label} />
    {/* "chưa chấm" and "Không biết" need their words; a wrong answer is said by what was entered. */}
    {verdict !== "wrong" && <span aria-hidden="true">{label}</span>}
    {said && <span className={styles.examSaid}>{verdict !== "wrong" && "· "}{said}</span>}
  </span>;
}

type Solution = { solution: string | null; answer_text: string | null };

export function useSolution(examId: string, position: number) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Solution | null>(null);
  const [failed, setFailed] = useState(false);
  // Fetched on the first tap, then kept: opening is what the server logs.
  const fetchIt = () => {
    setFailed(false);
    getExamSolution(examId, position).then(setData, () => setFailed(true));
  };
  const toggle = () => {
    if (!open && !data) fetchIt();
    setOpen(!open);
  };
  return { open, data, failed, toggle, retry: fetchIt };
}

export function SolutionToggle({ solution, controls }: { solution: ReturnType<typeof useSolution>; controls: string }) {
  const copy = useCopy();
  return <button type="button" className={styles.secondary} aria-expanded={solution.open} aria-controls={controls} onClick={solution.toggle}>
    {solution.open ? copy.examHideSolution : copy.examShowSolution}<IconChevronDown size={18} aria-hidden="true" className={styles.chevron} />
  </button>;
}

export function SolutionPanel({ id, solution, examId, position, disputed, onDisputed }: {
  id: string; solution: ReturnType<typeof useSolution>; examId: string; position: number; disputed: boolean; onDisputed: () => Promise<unknown>;
}) {
  const copy = useCopy();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!solution.open) return null;
  const dispute = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await disputeExamItem(examId, position);
      setSent(true);
      await onDisputed();
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  const { data } = solution;
  return <div id={id} className={styles.solution} aria-busy={!data && !solution.failed}>
    {solution.failed ? <>
      <p role="alert" className={styles.solutionNote}>{copy.examSolutionFailed}</p>
      <button type="button" className={styles.secondary} onClick={solution.retry}>{copy.sheetRetry}</button>
    </> : !data ? <><Bone w="88%" h={14} /><Bone w="70%" h={14} /><Bone w="40%" h={14} /></> : <>
      {data.solution ? <div className={styles.prose}><Md text={data.solution} /></div> : <p className={styles.solutionNote}>{copy.examNoSolution}</p>}
      {data.answer_text && <p className={styles.answer}><b>{copy.examAnswerLabel}: <MathInline text={data.answer_text} /></b></p>}
      {data.solution && <footer className={styles.solutionFoot}>
        <p className={styles.solutionNote}>{copy.examSolutionNote}</p>
        {disputed || sent
          ? <p className={styles.solutionNote} role="status">{copy.examDisputed}</p>
          : <button type="button" className={styles.text} disabled={busy} onClick={() => void dispute()}><InPlace busy={busy}>{copy.examDisputeSolution}</InPlace></button>}
        {failed && <p role="alert" className={styles.solutionNote}>{copy.examDisputeFailed}</p>}
      </footer>}
    </>}
  </div>;
}
