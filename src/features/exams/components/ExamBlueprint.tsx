// The plan of a paper made from a đề cương, shown before it is written: the student drops skills and sets the time.
import { IconInfoCircle } from "@tabler/icons-react";
import { useState } from "react";
import { ExamUpload } from "@/features/exams/components/ExamUpload";
import { MinutesStepper, TimeChips } from "@/features/exams/components/Minutes";
import { MAX_MINUTES, MIN_MINUTES } from "@/features/exams/lib/exam";
import { ApiError, generateExam, pickBlueprintSubject, type Exam } from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";
import { InPlace } from "@/shared/ui/Skeleton";
import { MdInline } from "@/shared/ui/md";
import styles from "@/features/exams/Exam.module.css";

const codeOf = (error: unknown) => error instanceof ApiError ? error.code : "";

// Before the skills can be matched: which curriculum subject and grade the đề cương is for.
function PickSubject({ exam, reload }: { exam: Exam; reload: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null); // the error's code
  const subjects = exam.blueprint?.subjects ?? [];
  const choose = async (subjectId: string) => {
    setBusy(true);
    setFailed(null);
    try {
      await pickBlueprintSubject(exam.id, subjectId);
      await reload();
    } catch (error) {
      // The sheet may have moved on, or the list changed: ask before offering the pick again.
      await reload().catch(() => {});
      setFailed(codeOf(error));
    }
    setBusy(false);
  };
  if (!subjects.length) return <div className={styles.card}>
    <p className={styles.cardTitle}>{copy.examOutlineUnsupported}</p>
    <ExamUpload label={copy.examOutlineAsExam} className={styles.primary} />
  </div>;
  return <div className={styles.card} aria-busy={busy || undefined}>
    <p className={styles.cardTitle}>{copy.examAskGrade}</p>
    {/* A closed list, all of it: only these have skills to match. */}
    <div className={styles.actions}>
      {subjects.map((subject) => <button key={subject.id} type="button" className={styles.secondary} disabled={busy} onClick={() => void choose(subject.id)}>{subject.name}</button>)}
    </div>
    {busy && <p role="status" className={styles.muted}>{copy.examMatching}</p>}
    {failed !== null && <p role="alert" className={styles.fieldError}>
      {failed === "mapping_failed" ? copy.examMatchFailed : failed === "exam_unavailable" ? copy.examOutlineClosed : copy.examSubjectFailed}
    </p>}
  </div>;
}

export function ExamBlueprint({ exam, reload }: { exam: Exam; reload: () => Promise<unknown> }) {
  return <>
    {exam.switched_from === "exam" && <p className={styles.muted}>{copy.examSwitched}</p>}
    {exam.blueprint?.subject ? <Plan exam={exam} reload={reload} /> : <PickSubject exam={exam} reload={reload} />}
  </>;
}

function Plan({ exam, reload }: { exam: Exam; reload: () => Promise<unknown> }) {
  const plan = exam.blueprint!;
  const [minutes, setMinutes] = useState(plan.minutes);
  const [dropped, setDropped] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // One row per skill; it can hold several kinds of question.
  const skills = [...new Map(plan.items.map((item) => [item.skill_id, item.skill]))].map(([id, name]) => ({
    id, name, parts: plan.items.filter((item) => item.skill_id === id),
  }));
  const total = plan.items.reduce((sum, item) => sum + (dropped.includes(item.skill_id) ? 0 : item.count), 0);
  const create = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await generateExam(exam.id, dropped, minutes);
      await reload();
    } catch (error) {
      // It may have started all the same (a second tab, a lost answer): ask before saying it failed.
      await reload().catch(() => {});
      setFailed(codeOf(error));
      setBusy(false);
    }
  };
  return <>
    <p className={styles.subjectName}>{copy.examSubjectLine(plan.subject!.name)}</p>
    {skills.length === 0 ? <p className={styles.warning}>{copy.examNoSkills}</p> : <>
      <p className={styles.counts}>{copy.examBlueprintCount(total)}</p>
      <fieldset className={styles.timing}>
        {/* open: topics cut from the đề cương itself, not curriculum skills */}
        <legend>{plan.subject!.id.startsWith("open:") ? copy.examTopics : copy.examSkills}</legend>
        {skills.map((skill) => {
          const on = !dropped.includes(skill.id);
          return <div key={skill.id} className={styles.choice} data-on={on || undefined}>
            <label>
              <input type="checkbox" checked={on} onChange={() => setDropped((all) => on ? [...all, skill.id] : all.filter((id) => id !== skill.id))} />
              <span className={styles.skill}>{skill.name}<small>{skill.parts.map((part) => `${part.count} ${copy.examKinds[part.kind]}`).join(" · ")}</small></span>
            </label>
          </div>;
        })}
      </fieldset>
      <fieldset className={styles.timing}>
        <legend>{copy.examTimed}</legend>
        <div className={styles.choice}>
          <MinutesStepper minutes={minutes} onChange={setMinutes} />
          <TimeChips minutes={minutes} onChange={setMinutes} />
        </div>
      </fieldset>
    </>}
    {plan.unmatched.length > 0 && <section>
      <h2 className={styles.unmatched}>{copy.examUnmatched}</h2>
      {plan.unmatched.map((excerpt, i) => <blockquote key={i} className={styles.peek}><p><MdInline text={excerpt} /></p></blockquote>)}
    </section>}
    <p className={styles.honest}><IconInfoCircle size={18} aria-hidden="true" />{copy.examOutlineAiNote}</p>
    {failed !== null && <p role="alert" className={styles.fieldError}>{failed === "exam_unavailable" ? copy.examOutlineClosed : copy.examGenerateFailed}</p>}
    {skills.length > 0 && <div className={styles.bottom}>
      <button type="button" className={styles.primary} disabled={busy || total === 0 || minutes < MIN_MINUTES || minutes > MAX_MINUTES} onClick={() => void create()}><InPlace busy={busy}>{copy.examGenerate}</InPlace></button>
    </div>}
  </>;
}
