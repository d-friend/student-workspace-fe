"use client";

import { IconListCheck, IconUpload, IconX } from "@tabler/icons-react";
import { useRouter } from "next/navigation";
import { type ChangeEvent, useId, useRef, useState } from "react";
import { InPlace } from "@/shared/ui/Skeleton";
import { ApiError, createExam, type ExamSource } from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";
import { isPhoto, MAX_EXAM_PHOTOS, pdfError, readBase64 } from "@/features/exams/lib/exam";
import { JPEG_PREFIX, readPhoto } from "@/shared/lib/photo";
import styles from "@/features/exams/Exam.module.css";

const failure = (error: unknown, photos: boolean) => {
  const code = error instanceof ApiError ? error.code : "";
  if (code === "exam_uploads_day") return copy.examDailyLimit;
  if (code === "exam_unavailable") return copy.examUnavailable;
  if (code === "pdf_too_large" || code === "too_large") return photos ? copy.examPhotosTooBig : copy.examTooBig;
  if (code === "invalid_pdf") return copy.examNotPdf;
  if (code === "invalid_image") return copy.examBadPhoto;
  return copy.examUploadFailed;
};

// A PDF goes up as soon as it is picked; the exam's own page takes over once it is in.
// Photos wait in a tray first: a camera gives one at a time, and the student checks the page order.
// `card`: the large drop area on /exams. Otherwise a small button with `label`.
// `kind`: "outline" makes a new paper from a đề cương; the upload is otherwise the same.
export function ExamUpload({ card, kind, label = kind === "outline" && card ? copy.examOutline : copy.examChoose, className }: {
  card?: boolean; kind?: ExamSource; label?: string; className?: string;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const note = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);
  const [photos, setPhotos] = useState<{ key: string; data: string }[]>([]); // data: the resized JPEG, base64

  const send = async (upload: () => Promise<{ id: string }>, ofPhotos: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const { id } = await upload();
      router.push(`/exams/${id}`);
    } catch (err) {
      // For an outline: not set up, or no more reads today. Either way the door is shut for now.
      if (kind === "outline" && err instanceof ApiError && err.code === "exam_unavailable") setClosed(true);
      setError(failure(err, ofPhotos));
      setBusy(false);
    }
  };

  const addPhotos = async (files: File[]) => {
    if (photos.length + files.length > MAX_EXAM_PHOTOS) return setError(copy.examTooManyPhotos);
    setBusy(true);
    setError(null);
    try {
      const read: { key: string; data: string }[] = [];
      // One at a time: 20 decoded phone photos at once can run a phone out of memory.
      for (const file of files) read.push({ key: crypto.randomUUID(), data: (await readPhoto(file)).data });
      setPhotos((before) => [...before, ...read]);
    } catch {
      setError(copy.examBadPhoto);
    }
    setBusy(false);
  };

  const onFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (!files.length) return;
    if (files.every(isPhoto)) return void addPhotos(files);
    if (files.length > 1) return setError(copy.examOneKind);
    const [file] = files;
    const refused = pdfError(file);
    setError(refused);
    if (refused) return;
    setPhotos([]);
    void send(async () => createExam(await readBase64(file), file.name, kind), false);
  };

  if (closed) return <p role="status" className={styles.muted}>{copy.examOutlineClosed}</p>;

  const title = photos.length ? copy.examAddPhotos : label;
  return <div className={card ? styles.upload : styles.uploadInline}>
    <button type="button" className={card ? styles.drop : className ?? styles.secondary} disabled={busy} aria-busy={busy || undefined} aria-describedby={card ? note : undefined} onClick={() => input.current?.click()}>
      {card ? <>
        <span className={styles.dropIcon}>{kind === "outline" ? <IconListCheck size={22} aria-hidden="true" /> : <IconUpload size={22} aria-hidden="true" />}</span>
        <span className={styles.dropText}>
          <b>{busy ? copy.examUploading : title}</b>
          <span aria-hidden="true">{kind === "outline" ? copy.examOutlineHint : copy.examLimits}</span>
          {/* A privacy notice: read as the button's description, so it stays out of the button's name. */}
          <span id={note} aria-hidden="true">{copy.examRetention}</span>
        </span>
      </> : <InPlace busy={busy}>{title}</InPlace>}
    </button>
    <input ref={input} type="file" accept="application/pdf,image/*" multiple hidden aria-label={label} onChange={onFiles} />
    {photos.length > 0 && <>
      <ol className={styles.photos}>
        {photos.map((photo, i) => <li key={photo.key}>
          {/* eslint-disable-next-line @next/next/no-img-element -- a data URL of a photo still on this device */}
          <img src={JPEG_PREFIX + photo.data} alt={copy.examPhotoPage(i + 1)} />
          <span aria-hidden="true">{i + 1}</span>
          <button type="button" aria-label={copy.examPhotoRemove(i + 1)} disabled={busy} onClick={() => { setError(null); setPhotos((all) => all.filter((p) => p.key !== photo.key)); }}>
            <IconX size={18} aria-hidden="true" />
          </button>
        </li>)}
      </ol>
      <button type="button" className={styles.primary} disabled={busy} onClick={() => void send(() => createExam(photos.map((p) => p.data), undefined, kind), true)}>
        {copy.examSendPhotos(photos.length)}
      </button>
    </>}
    {error && <p role="alert" className={styles.fieldError}>{error}</p>}
  </div>;
}
