"use client";

import { IconUpload } from "@tabler/icons-react";
import { useRouter } from "next/navigation";
import { type ChangeEvent, useRef, useState } from "react";
import { InPlace } from "@/components/Skeleton";
import { ApiError, createExam } from "@/lib/api";
import { copy } from "@/lib/copy";
import { pdfError, readBase64 } from "@/lib/exam";
import styles from "@/app/exams/Exam.module.css";

const failure = (error: unknown) => {
  const code = error instanceof ApiError ? error.code : "";
  if (code === "exam_uploads_day") return copy.examDailyLimit;
  if (code === "exam_unavailable") return copy.examUnavailable;
  if (code === "pdf_too_large" || code === "too_large") return copy.examTooBig;
  if (code === "invalid_pdf") return copy.examNotPdf;
  return copy.examUploadFailed;
};

// One tap opens the OS file picker; the exam's own page takes over as soon as the file is in.
// `card`: the large drop area on /exams. Otherwise a small button with `label`.
export function ExamUpload({ card, label = copy.examChoose, className }: { card?: boolean; label?: string; className?: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    const refused = pdfError(file);
    setError(refused);
    if (refused) return;
    setBusy(true);
    try {
      const { id } = await createExam(await readBase64(file), file.name);
      router.push(`/exams/${id}`);
    } catch (err) {
      setError(failure(err));
      setBusy(false);
    }
  };

  return <div className={card ? styles.upload : styles.uploadInline}>
    <button type="button" className={card ? styles.drop : className ?? styles.secondary} disabled={busy} aria-busy={busy || undefined} onClick={() => input.current?.click()}>
      {card ? <>
        <span className={styles.dropIcon}><IconUpload size={22} aria-hidden="true" /></span>
        <span className={styles.dropText}>
          <b>{busy ? copy.examUploading : label}</b>
          <span aria-hidden="true">{copy.examLimits}</span>
        </span>
      </> : <InPlace busy={busy}>{label}</InPlace>}
    </button>
    <input ref={input} type="file" accept="application/pdf" hidden aria-label={label} onChange={(event) => void onFile(event)} />
    {error && <p role="alert" className={styles.fieldError}>{error}</p>}
  </div>;
}
