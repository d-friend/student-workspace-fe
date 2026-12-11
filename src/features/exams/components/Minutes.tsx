import { IconMinus, IconPlus } from "@tabler/icons-react";
import { copy } from "@/shared/copy/copy";
import { MAX_MINUTES, MIN_MINUTES, TIME_CHIPS } from "@/features/exams/lib/exam";
import styles from "@/features/exams/Exam.module.css";

const clamp = (minutes: number) => Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, minutes));

export function MinutesStepper({ minutes, onChange }: { minutes: number; onChange: (minutes: number) => void }) {
  return <div className={styles.stepper}>
    <button type="button" aria-label={copy.examLess} disabled={minutes <= MIN_MINUTES} onClick={() => onChange(clamp(minutes - 5))}><IconMinus size={18} aria-hidden="true" /></button>
    <output aria-label={copy.examTimed} aria-live="polite">{copy.examMinutes(minutes)}</output>
    <button type="button" aria-label={copy.examMore} disabled={minutes >= MAX_MINUTES} onClick={() => onChange(clamp(minutes + 5))}><IconPlus size={18} aria-hidden="true" /></button>
  </div>;
}

export function TimeChips({ minutes, onChange }: { minutes: number | null; onChange: (minutes: number) => void }) {
  return <div className={styles.chips}>
    {TIME_CHIPS.map((chip) => <button key={chip} type="button" aria-pressed={minutes === chip} onClick={() => onChange(chip)}>{chip}</button>)}
  </div>;
}
