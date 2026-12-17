import Link from "next/link";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { usePack } from "@/features/packs/hooks/usePack";
import { retryPack, setPackSubject, type Pack } from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";
import { badPages, packMessage, packStage, retryable, retryStage, type PackStart } from "@/features/packs/lib/pack";
import { MAX_PHOTOS } from "@/shared/lib/photo";
import { track } from "@/shared/lib/track";
import { PackUpload } from "./PackUpload";
import { SubjectChooser } from "./SubjectChooser";
import styles from "./Pack.module.css";

const NOTE_MAX = 200;

// What a notes upload offers the moment it lands: review it or solve from it, in every state, with the same photos and an optional note.
// Under that, the status of the pack: reading photos (2/5), finding the subject, updating the tree, done. Closing it leaves the pack running.
// photos: what the student sent (base64); the first MAX_PHOTOS go to the chat. onStart resolves false when no session could be started.
// inProject: the upload came from the subject's own page, so there is nowhere else to open and no subject to announce.
export function PackSheet({ initial, photos, onStart, onReplaced, onClose, onSettled, inProject = false }: {
  initial: Pack; photos: string[]; onStart: (start: PackStart) => Promise<boolean>; onReplaced: (pack: Pack, photos: string[]) => void;
  onClose: () => void; onSettled: () => void; inProject?: boolean;
}) {
  const { pack, set } = usePack(initial.id, initial);
  const current = pack ?? initial;
  const stage = packStage(current);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const dialog = useRef<HTMLElement>(null);
  const settled = useRef(false);
  const [note, setNote] = useState("");
  const [startFailed, setStartFailed] = useState(false);
  const [starting, setStarting] = useState(false);
  const starts = useRef(false); // a double tap must not start two sessions
  const shownAt = useRef(0);
  const shown = useRef(false);
  const done = stage === "ready" || stage === "partial" || stage === "failed";

  useEffect(() => {
    dialog.current?.focus();
    if (shown.current) return;
    shown.current = true;
    shownAt.current = Date.now();
    track("pack_sheet_shown", { pack_id: initial.id, stage: packStage(initial) });
  }, [initial]);
  useEffect(() => {
    if (!done || settled.current) return;
    settled.current = true;
    onSettled();
  }, [done, onSettled]);

  const act = async (run: () => Promise<Pack>) => {
    setBusy(true);
    setFailed(false);
    try { set(await run()); settled.current = false; } catch { setFailed(true); } finally { setBusy(false); }
  };
  const retry = () => {
    track("pack_retry_clicked", { pack_id: current.id, stage: retryStage(current) });
    void act(() => retryPack(current.id));
  };
  const choose = async (intent: "review" | "solve") => {
    if (starts.current) return;
    starts.current = true;
    setStarting(true);
    setStartFailed(false);
    track("pack_intent_chosen", { pack_id: current.id, intent, stage, ms_since_shown: Date.now() - shownAt.current, has_note: note.trim().length > 0 });
    let started = false;
    try {
      started = await onStart({ via: intent === "review" ? "pack_review" : "pack_solve", text: packMessage(intent, note), photos: photos.slice(0, MAX_PHOTOS), packId: current.id });
    } catch { /* the sheet stays open below */ }
    if (started) return; // the page closes the sheet or leaves
    starts.current = false;
    setStarting(false);
    setStartFailed(true);
  };
  const replaced = (next: Pack, nextPhotos: string[]) => {
    track("pack_intent_chosen", { pack_id: current.id, intent: "replace", stage, ms_since_shown: Date.now() - shownAt.current, has_note: note.trim().length > 0 });
    onReplaced(next, nextPhotos);
  };
  const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };

  const bad = badPages(current);
  const total = current.files.length;
  const created = current.nodes.filter(n => n.created).length;
  const line =
    stage === "reading" ? copy.packReading(current.files.filter(f => f.status !== "pending").length, total)
    : stage === "subject" ? copy.packFindingSubject
    : stage === "merging" ? copy.packMerging
    : stage === "needs_subject" ? copy.packAskSubject
    : stage === "ready" ? copy.packDone(created, current.nodes.length - created)
    : stage === "partial" ? copy.packDonePartial(bad.length)
    : current.error === "extract:unreadable" ? copy.packFailedNoText : current.error === "concepts:empty" ? copy.packNoMap : copy.packFailed;
  const canRetry = retryable(current);
  const unclear = current.files.some(f => f.unclear);

  const filed = !inProject && (stage === "ready" || stage === "partial");
  return <div className={styles.backdrop} onKeyDown={onKeyDown}>
    <section ref={dialog} tabIndex={-1} className={styles.sheet} role="dialog" aria-modal="true" aria-labelledby="pack-sheet-title">
      <h2 id="pack-sheet-title" className={styles.sheetTitle}>{copy.packSheetTitle}</h2>
      <label className={styles.noteField}>
        <span>{copy.packNoteLabel}</span>
        <input className={styles.input} value={note} maxLength={NOTE_MAX} placeholder={copy.packNotePlaceholder} onChange={e => setNote(e.target.value)} />
      </label>
      <div className={styles.intents}>
        <button type="button" className={styles.primary} disabled={starting} onClick={() => void choose("review")}>{copy.packReview}</button>
        <button type="button" className={styles.primary} disabled={starting} onClick={() => void choose("solve")}>{copy.packSolve}</button>
      </div>
      {photos.length > MAX_PHOTOS && <p className={styles.hint}>{copy.packSendsFirst(MAX_PHOTOS)}</p>}
      {startFailed && <p className={styles.error} role="alert">{copy.packStartFailed}</p>}
      {unclear && <p className={styles.hint}>{copy.packUnclear}</p>}
      <p className={styles.status} role="status" aria-live="polite" data-stage={stage === "failed" && current.error === "concepts:empty" ? "empty" : stage}>{stage === "needs_subject" ? null : line}</p>
      {filed && current.subject && <p className={styles.filed}>{copy.packFiledInto(current.subject.name)}</p>}
      {!done && stage !== "needs_subject" && <div className={styles.bar} aria-hidden="true"><span /></div>}
      {bad.length > 0 && <ul className={styles.issues}>
        {bad.map(p => <li key={p.n}>{p.status === "unreadable" ? copy.packPhotoBlurry(p.n) : copy.packPhotoFailed(p.n)}</li>)}
      </ul>}
      {failed && <p className={styles.error} role="alert">{copy.packUploadFailed}</p>}
      {stage === "needs_subject" && <SubjectChooser ask={copy.packSaveToSubject} options={current.guesses ?? copy.packSubjectStandard}
        busy={busy} onChoose={subject => void act(() => setPackSubject(current.id, subject))} />}
      <div className={styles.actions}>
        {canRetry && <button type="button" className={styles.secondary} disabled={busy} onClick={retry}>{copy.packRetry}</button>}
        <PackUpload rowClassName={styles.secondary} label={copy.packPickOther} projectId={inProject ? current.project_id ?? undefined : undefined} onUploaded={replaced} />
        {filed && (current.project_id
          ? <Link className={styles.secondary} href={`/projects/${current.project_id}`}
            onClick={() => track("project_opened", { project_id: current.project_id!, via: "pack_sheet" })}>{copy.packOpenProject}</Link>
          : <Link className={styles.secondary} href={`/packs/${current.id}?via=status_sheet`}>{copy.packOpen}</Link>)}
        <button type="button" className={styles.secondary} onClick={onClose}>{copy.packClose}</button>
      </div>
    </section>
  </div>;
}
