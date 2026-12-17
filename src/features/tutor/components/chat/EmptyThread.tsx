import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { IconArrowRight, IconArrowsShuffle, IconCalendarEvent, IconCheck, IconFileTypePdf, IconPhotoPlus } from "@tabler/icons-react";
import { Spin, Bone } from "@/shared/ui/Skeleton";
import { copy } from "@/shared/copy/copy";
import { PackUpload } from "@/features/packs/components/PackUpload";
import { getSurpriseCard, type Pack, type ProgressItem, type SurpriseCard } from "@/shared/api/api";
import { progressDateLabel } from "@/features/progress/lib/progress";
import { track, type TrackEvents } from "@/shared/lib/track";
import { MdInline } from "@/shared/ui/md";
import styles from "./EmptyThread.module.css";

type Starter = "derivative" | "geometry";

// One event per tap on a home card, so a way back in from the card is not mistaken for the history list.
const tap = (card: TrackEvents["home_card_tapped"]["card"]) => track("home_card_tapped", { card });

export type EmptyThreadProps = {
  onStarter: (starter: Starter) => void | Promise<void>;
  onSurprise: (id?: string) => void | Promise<void>;
  progress?: { item: ProgressItem; onOpen: () => void } | null;
  onPackUploaded?: (pack: Pack, photos: string[]) => void; // "Tải vở / sách": the page owns the status sheet
  onReview?: () => void; // "Sắp kiểm tra?": a new session that opens with a request to review
  review?: { due: number; projectId: string; subject: string; examTomorrow: boolean } | null; // the subject with the most cards waiting; the chip starts its follow-up review
  onReviewChip?: () => void;
};

// Four cards of one size and style: a next step (or, with no progress yet, one sample), a surprise, the notes upload, and a review.
// Each is label on top, content, and an arrow: the card is the action.
export function EmptyThread({ onStarter, onSurprise, progress, onPackUploaded, review, onReview, onReviewChip }: EmptyThreadProps) {
  return (
    <section className={styles.emptyThread}>
      <div className={styles.hello}>
        <h1 className={styles.title}>{copy.entryTitle}</h1>
        <p className={styles.sub}>{copy.entrySub}</p>
      </div>
      {review && review.due > 0 && <button type="button" className={styles.chip} onClick={onReviewChip}>
        {review.examTomorrow ? copy.homeReviewChipExam(review.subject, review.due) : copy.homeReviewChip(review.due)}
      </button>}
      <div className={styles.tiles}>
        {progress ? <NextStep {...progress} /> : <Sample onOpen={() => onStarter("derivative")} />}
        <Surprise onOpen={onSurprise} />
        {onPackUploaded && <PackUpload onUploaded={onPackUploaded} card={{
          onTap: () => tap("upload_notes"), className: styles.tile, cellClassName: styles.cell,
          children: busy => <>
            <span className={styles.label}>{copy.packUpload}</span>
            <span className={styles.main}>
              <IconPhotoPlus size={24} aria-hidden="true" className={styles.lead} />
              <span className={`${styles.text} ${styles.name}`}>{copy.homeUploadHint}</span>
              {busy ? <span className={styles.arrow}><Spin /></span> : <IconArrowRight size={20} aria-hidden="true" className={styles.arrow} />}
            </span>
          </>,
        }} />}
        {onReview && <section className={styles.tile} aria-label={copy.reviewHomeLabel}>
          <div className={styles.head}><h2>{copy.reviewHomeLabel}</h2></div>
          <button type="button" className={`${styles.main} ${styles.pair}`} onClick={() => { tap("review"); onReview(); }}>
            <IconCalendarEvent size={24} aria-hidden="true" className={styles.lead} />
            <span className={styles.text}><span className={styles.name}>{copy.reviewHomeMain}</span></span>
            <IconArrowRight size={20} aria-hidden="true" className={styles.arrow} />
          </button>
          {/* One door for test prep: the second way in is the student's own paper. */}
          <Link className={styles.also} href="/exams" onClick={() => track("exam_door_tapped", { via: "home" })}>
            <IconFileTypePdf size={24} aria-hidden="true" className={styles.lead} />
            <span className={styles.text}><span className={styles.name}>{copy.examHomeLink}</span></span>
            <IconArrowRight size={20} aria-hidden="true" className={styles.arrow} />
          </Link>
        </section>}
      </div>
      <p className={styles.foot}>{copy.entryFoot}</p>
    </section>
  );
}

// A tile whose action waits on the network: ignores a second tap and shows progress where its arrow is.
function usePending<A extends unknown[]>(act: (...args: A) => void | Promise<void>) {
  const [pending, setPending] = useState(false);
  const run = async (...args: A) => {
    if (pending) return;
    setPending(true);
    try { await act(...args); } finally { setPending(false); }
  };
  return [pending, run] as const;
}
const arrow = (pending: boolean) => pending ? <span className={styles.arrow}><Spin /></span> : <IconArrowRight size={20} aria-hidden="true" className={styles.arrow} />;

function Sample({ onOpen }: { onOpen: () => void | Promise<void> }) {
  const [pending, open] = usePending(async () => { tap("starter"); await onOpen(); });
  return <section className={styles.tile} aria-label={copy.samplesLabel} aria-busy={pending || undefined}>
    <div className={styles.head}><h2>{copy.samplesLabel}</h2></div>
    <button type="button" className={styles.main} aria-disabled={pending || undefined} onClick={() => void open()}>
      <span className={styles.text}>
        <span className={styles.name}>{copy.starter1}</span>
        <span className={styles.meta}>{copy.starter1Sub}</span>
      </span>
      {arrow(pending)}
    </button>
  </section>;
}

function NextStep({ item, onOpen }: { item: ProgressItem; onOpen: () => void }) {
  const next = item.next?.[0];
  const continuing = !next && item.steps && !item.steps.done;
  // Some existing next labels already include "Học tiếp:". Keep their wording once.
  const main = next ? (/^(học tiếp|learn next|next)\s*:/i.test(next) ? next : copy.entryLearn + next)
    : continuing ? copy.entryContinue + item.title : item.title;
  return <section className={styles.tile} aria-label={copy.entryNext}>
    <div className={styles.head}>
      <h2>{copy.entryNext}</h2>
      <Link className={styles.corner} href="/progress">{copy.progressSeeAll}</Link>
    </div>
    <button type="button" className={styles.main} onClick={() => { tap("next_step"); onOpen(); }}>
      <span className={styles.text}>
        <span className={styles.nextMain}>
          {!next && !continuing && <IconCheck size={18} className={styles.done} aria-hidden="true" />}
          <span className={styles.name}><MdInline text={main} /></span>
        </span>
        <span className={styles.metaRow}>
          {next && <span className={`${styles.meta} ${styles.ellipsis}`}><MdInline text={item.title} /></span>}
          <time className={`${styles.meta} ${styles.date}`} dateTime={item.created_at}>{progressDateLabel(item.created_at)}</time>
        </span>
      </span>
      <IconArrowRight size={20} aria-hidden="true" className={styles.arrow} />
    </button>
  </section>;
}

function Surprise({ onOpen }: { onOpen: (id?: string) => void | Promise<void> }) {
  const [opening, open] = usePending(async (...args: [id?: string]) => { tap("surprise"); await onOpen(...args); });
  const [state, setState] = useState<{ card: SurpriseCard | null; loading: boolean }>({ card: null, loading: true });
  const request = useRef<Promise<SurpriseCard> | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    // Retain the first request across StrictMode's effect replay.
    request.current ??= getSurpriseCard();
    void request.current.then(card => {
      if (mounted.current) setState({ card, loading: false });
    }, () => {
      if (mounted.current) setState({ card: null, loading: false });
    });
    return () => { mounted.current = false; };
  }, []);
  const shuffle = async () => {
    if (inFlight.current || state.loading) return;
    inFlight.current = true;
    setState(current => ({ ...current, loading: true }));
    try {
      const card = await getSurpriseCard(state.card?.id);
      if (mounted.current) setState({ card, loading: false });
    } catch {
      if (mounted.current) setState({ card: null, loading: false });
    } finally {
      inFlight.current = false;
    }
  };
  if (!state.loading && !state.card) return <section className={styles.tile} aria-label={copy.surpriseHeading} aria-busy={opening || undefined}>
    <div className={styles.head}><h2>{copy.surpriseHeading}</h2></div>
    <button type="button" className={styles.main} aria-disabled={opening || undefined} onClick={() => void open()}>
      <span className={styles.text}><span className={styles.name}>{copy.surprise}</span></span>
      {arrow(opening)}
    </button>
  </section>;
  return <section className={styles.tile} aria-label={copy.surpriseHeading} aria-busy={state.loading || opening || undefined}>
    <div className={styles.head}>
      <h2>{copy.surpriseHeading}</h2>
      {!state.loading && <button type="button" className={styles.corner} aria-label={copy.surpriseShuffle}
        onClick={(event) => { event.stopPropagation(); void shuffle(); }}>
        <IconArrowsShuffle size={18} aria-hidden="true" />
      </button>}
    </div>
    {state.loading ? <div className={`${styles.main} ${styles.skeleton}`} role="status" aria-label={copy.surpriseLoading}>
      <Bone w={28} h={28} style={{ flex: "none" }} /><Bone w="60%" h={16} />
    </div> : <button type="button" className={styles.main} title={state.card!.teaser} aria-disabled={opening || undefined} onClick={() => void open(state.card!.id)}>
      <span className={styles.emoji} aria-hidden="true">{state.card!.emoji}</span>
      <span className={styles.text}><span className={styles.name}><MdInline text={state.card!.title} /></span></span>
      {arrow(opening)}
    </button>}
  </section>;
}
