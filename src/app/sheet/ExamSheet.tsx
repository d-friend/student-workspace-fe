"use client";

import { IconCheck, IconQuestionMark, IconX } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, createGuest, resumeSession, startSheetReview, submitSheet, type ExamItem, type SheetAnswer, type SheetGraded, type SheetVerdict, type SheetView } from "@/lib/api";
import { copy } from "@/lib/copy";
import { Md, MathInline } from "@/workspace/md";
import styles from "./ExamSheet.module.css";

type Draft = Record<string, SheetAnswer>;
type Row = (boolean | number | string | null)[];

const UNKNOWN = "unknown";
const DONE = "done";
const MAX_ANSWER = 100;
const letter = (index: number) => "abcdefghij"[index];

const size = (item: ExamItem) =>
  (item.kind === "true_false" ? item.question.statements : item.kind === "match" ? item.question.rows : item.question.parts)?.length ?? 0;
const rowsOf = (item: ExamItem, answer: SheetAnswer | undefined): Row =>
  Array.isArray(answer) ? answer : Array.from({ length: size(item) }, () => null);
const empty = (value: unknown) => value === undefined || value === null || (typeof value === "string" && !value.trim());

function filled(item: ExamItem, answer: SheetAnswer | undefined) {
  if (answer === UNKNOWN) return true;
  if (item.kind === "choice" || item.kind === "short") return !empty(answer);
  return Array.isArray(answer) && answer.every((value) => !empty(value));
}

// What the API takes: every question present, an untouched one as "unknown", an empty row or part as null.
function toSubmit(item: ExamItem, answer: SheetAnswer | undefined): SheetAnswer {
  const tidy = (value: Row[number]) => typeof value === "string" ? value.trim() || null : value;
  if (Array.isArray(answer)) {
    const values = answer.map(tidy);
    return values.every((value) => value === null) ? UNKNOWN : values;
  }
  return empty(answer) ? UNKNOWN : typeof answer === "string" ? answer.trim() : answer!;
}

function Toggle({ on, onClick, children, label, className }: { on: boolean; onClick: () => void; children: React.ReactNode; label?: string; className?: string }) {
  return <button type="button" className={`${styles.toggle} ${className ?? ""}`} aria-pressed={on} aria-label={label} onClick={onClick}>{children}</button>;
}

function Mark({ verdict }: { verdict: SheetVerdict }) {
  const [Icon, label] = verdict === "correct" ? [IconCheck, copy.sheetMarkCorrect] : verdict === "wrong" ? [IconX, copy.sheetMarkWrong] : [IconQuestionMark, copy.sheetMarkUnknown];
  return <span role="img" aria-label={label} className={styles.mark} data-verdict={verdict}><Icon size={16} stroke={2.5} aria-hidden="true" /></span>;
}

// The question's text with its rows or parts. `control` is what sits beside each: an input while answering, a mark after.
function Question({ item, control, choice }: { item: ExamItem; control: (index: number) => React.ReactNode; choice: (index: number, option: string) => React.ReactNode }) {
  const { md, options = [], statements = [], rows = [], parts = [] } = item.question;
  return <>
    <div className={styles.prose}><Md text={md} /></div>
    {/* eslint-disable-next-line @next/next/no-img-element */}
    {item.figure && <img className={styles.figure} src={item.figure} alt={copy.sheetFigureAlt(item.label)} />}
    {item.kind === "choice" && <ul className={styles.list}>{options.map((option, i) => <li key={i}>{choice(i, option)}</li>)}</ul>}
    {item.kind === "match" && <ul className={styles.legend}>{options.map((option, i) => <li key={i}><b>{letter(i)})</b> <MathInline text={option} /></li>)}</ul>}
    {item.kind === "true_false" && <ul className={styles.list}>{statements.map((statement, i) => <li key={i} className={styles.row}>
      <span><b>{letter(i)})</b> <MathInline text={statement} /></span>{control(i)}
    </li>)}</ul>}
    {item.kind === "match" && <ul className={styles.list}>{rows.map((row, i) => <li key={i} className={styles.row}>
      <span><b>{i + 1})</b> <MathInline text={row} /></span>{control(i)}
    </li>)}</ul>}
    {item.kind === "essay" && <ul className={styles.list}>{parts.map((part, i) => <li key={i} className={styles.row}>
      {(part.prompt || parts.length > 1) && <span><b>{part.label})</b> {part.prompt && <MathInline text={part.prompt} />}</span>}{control(i)}
    </li>)}</ul>}
  </>;
}

function Answering({ item, answer, onChange }: { item: ExamItem; answer: SheetAnswer | undefined; onChange: (answer: SheetAnswer | undefined) => void }) {
  const rows = rowsOf(item, answer);
  const setRow = (index: number, value: Row[number]) => onChange(rows.map((old, i) => i === index ? value : old));
  const pick = (index: number, value: boolean | number | string) => setRow(index, rows[index] === value ? null : value);
  // The hint sits under every typed answer: on some only, it would say which questions have several values.
  const typed = (value: string, onValue: (value: string) => void, label: string) => <span className={styles.typed}>
    <input type="text" aria-label={label} maxLength={MAX_ANSWER} autoComplete="off" autoCapitalize="none" spellCheck={false} value={value} onChange={(event) => onValue(event.target.value)} />
    <span className={styles.hint}>{copy.sheetMulti}</span>
  </span>;
  const control = (index: number) => {
    if (item.kind === "true_false") return <span className={styles.group}>
      <Toggle on={rows[index] === true} onClick={() => pick(index, true)}>{copy.sheetTrue}</Toggle>
      <Toggle on={rows[index] === false} onClick={() => pick(index, false)}>{copy.sheetFalse}</Toggle>
    </span>;
    if (item.kind === "match") return <span className={styles.group}>
      {item.question.options!.map((_, i) => <Toggle key={i} on={rows[index] === i} onClick={() => pick(index, i)}>{letter(i)}</Toggle>)}
    </span>;
    const part = item.question.parts![index];
    if (part.self_report) return <span className={styles.group}>
      <Toggle on={rows[index] === DONE} onClick={() => pick(index, DONE)}>{copy.sheetCan}</Toggle>
      <Toggle on={rows[index] === UNKNOWN} onClick={() => pick(index, UNKNOWN)}>{copy.sheetCannot}</Toggle>
    </span>;
    const value = rows[index];
    return typed(typeof value === "string" ? value : "", (next) => setRow(index, next), `${copy.sheetAnswer} ${part.label}`);
  };
  return <>
    <Question item={item} control={control} choice={(i, option) => <Toggle className={styles.option} on={answer === i} onClick={() => onChange(answer === i ? undefined : i)}>
      <b>{letter(i).toUpperCase()}</b><span><MathInline text={option} /></span>
    </Toggle>} />
    {item.kind === "short" && typed(answer === UNKNOWN || typeof answer !== "string" ? "" : answer, onChange, copy.sheetAnswer)}
    {/* Every part self-reported already has "Chưa làm được" for the same thing. */}
    {!item.question.parts?.every((part) => part.self_report) && <Toggle className={styles.unknown} on={answer === UNKNOWN} onClick={() => onChange(answer === UNKNOWN ? undefined : UNKNOWN)}>{copy.sheetUnknown}</Toggle>}
  </>;
}

function Questions({ items, render }: { items: ExamItem[]; render: (item: ExamItem, head: React.ReactNode) => React.ReactNode }) {
  return items.map((item, i) => {
    const section = item.question.section;
    const id = `question-${item.position}`;
    return <div key={item.position} className={styles.entry}>
      {section && section !== items[i - 1]?.question.section && <h2 className={styles.section}>{section}</h2>}
      <section className={styles.card} role="group" aria-labelledby={id}>{render(item, <h3 id={id} className={styles.label}>{item.label}</h3>)}</section>
    </div>;
  });
}

// The student's own answer in words, for what was wrong. Never the key.
function said(item: ExamItem, answer: SheetAnswer | undefined, index?: number) {
  const value = index === undefined ? answer : Array.isArray(answer) ? answer[index] : null;
  if (item.kind === "choice") return typeof value === "number" ? copy.sheetYouChose(letter(value).toUpperCase()) : null;
  if (item.kind === "match") return typeof value === "number" ? copy.sheetYouChose(letter(value)) : null;
  if (typeof value === "boolean") return copy.sheetYouChose(value ? copy.sheetTrue : copy.sheetFalse);
  return typeof value === "string" && value !== UNKNOWN && value !== DONE ? copy.sheetYouWrote(value) : null;
}

function Result({ sheet, graded }: { sheet: SheetView; graded: SheetGraded }) {
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const missed = Object.values(graded.results).filter((result) => result.verdict !== "correct").length;
  const review = async () => {
    setOpening(true);
    setFailed(false);
    try {
      const { sessionId } = await startSheetReview(sheet.id);
      await resumeSession(sessionId);
      // Resume selects the server's current session; home restores it.
      window.location.replace("/");
    } catch {
      setOpening(false);
      setFailed(true);
    }
  };
  return <>
    <p className={styles.score}>{copy.sheetScore(graded.correct, graded.total)}</p>
    <Questions items={sheet.exam!} render={(item, head) => {
      const result = graded.results[String(item.position)];
      if (!result) return head;
      const answer = graded.answers[String(item.position)];
      const own = (verdict: SheetVerdict, index?: number) => {
        const text = verdict === "wrong" ? said(item, answer, index) : null;
        return text && <span className={styles.own}>{text}</span>;
      };
      return <>
        <div className={styles.head}>{head}<Mark verdict={result.verdict} /></div>
        <Question item={item} control={(i) => result.parts && <span className={styles.verdict}>{own(result.parts[i], i)}<Mark verdict={result.parts[i]} /></span>}
          choice={(i, option) => <span className={styles.shown}><b>{letter(i).toUpperCase()}</b><span><MathInline text={option} /></span></span>} />
        {!result.parts && own(result.verdict)}
      </>;
    }} />
    {failed && <p role="alert" className={styles.error}>{copy.sheetReviewFailed}</p>}
    <div className={styles.bar}>
      <span className={styles.count}>{copy.sheetScore(graded.correct, graded.total)}</span>
      {missed === 0
        ? <span className={styles.allRight}>{copy.sheetAllRight}</span>
        : <button type="button" className={styles.primary} disabled={opening} onClick={() => void review()}>{copy.sheetReview(missed)}</button>}
    </div>
  </>;
}

function Form({ sheet, onGraded, onNameLost }: { sheet: SheetView; onGraded: (graded: SheetGraded) => void; onNameLost: () => void }) {
  const items = sheet.exam!;
  // null until the saved draft is read, so a reload never writes an empty one over it.
  const [draft, setDraft] = useState<Draft | null>(null);
  const key = useRef("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const confirm = useRef<HTMLDialogElement>(null);
  const [unfilled, setUnfilled] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      // The draft is one guest's: a shared classroom computer must not show it to the next one.
      const guest = await createGuest().then((g) => g.guestId, () => "");
      if (!active) return;
      key.current = `df-sheet-draft:${sheet.id}:${guest}`;
      let saved: Draft = {};
      try { saved = JSON.parse(localStorage.getItem(key.current) ?? "{}"); } catch { /* storage is optional */ }
      setDraft(saved);
    })();
    return () => { active = false; };
  }, [sheet.id]);

  useEffect(() => {
    if (unfilled !== null) confirm.current?.showModal();
  }, [unfilled]);

  if (!draft) return <p role="status">{copy.sheetOpening}</p>;

  const change = (position: number, answer: SheetAnswer | undefined) => {
    const next: Draft = { ...draft, [position]: answer! };
    if (answer === undefined) delete next[position];
    setDraft(next);
    try { localStorage.setItem(key.current, JSON.stringify(next)); } catch { /* storage is optional */ }
  };
  const count = items.filter((item) => filled(item, draft[item.position])).length;
  const send = async () => {
    setUnfilled(null);
    setSending(true);
    setFailed(false);
    try {
      const graded = await submitSheet(sheet.id, Object.fromEntries(items.map((item) => [String(item.position), toSubmit(item, draft[item.position])])));
      try { localStorage.removeItem(key.current); } catch { /* storage is optional */ }
      onGraded(graded);
      window.scrollTo?.({ top: 0 });
    } catch (error) {
      setSending(false);
      if (error instanceof ApiError && error.code === "name_required") onNameLost();
      else setFailed(true);
    }
  };
  return <>
    <Questions items={items} render={(item, head) => <>{head}<Answering item={item} answer={draft[item.position]} onChange={(answer) => change(item.position, answer)} /></>} />
    {failed && <p role="alert" className={styles.error}>{copy.sheetSubmitFailed}</p>}
    <div className={styles.bar}>
      <span className={styles.count}>{copy.sheetFilled(count, items.length)}</span>
      <button type="button" className={styles.primary} disabled={sending} onClick={() => count < items.length ? setUnfilled(items.length - count) : void send()}>
        {sending ? copy.sheetSubmitting : copy.sheetSubmit}
      </button>
    </div>
    {unfilled !== null && <dialog ref={confirm} className={styles.confirm} onClose={() => setUnfilled(null)} aria-labelledby="sheet-confirm">
      <p id="sheet-confirm">{copy.sheetConfirm(unfilled)}</p>
      <div className={styles.confirmActions}>
        <button type="button" className={styles.secondary} onClick={() => void send()}>{copy.sheetSubmitNow}</button>
        <button type="button" className={styles.primary} autoFocus onClick={() => setUnfilled(null)}>{copy.sheetKeepFilling}</button>
      </div>
    </dialog>}
  </>;
}

export function ExamSheet({ sheet, onNameLost }: { sheet: SheetView; onNameLost: () => void }) {
  const [graded, setGraded] = useState(sheet.graded);
  return <main className={styles.page}>
    <h1 className={styles.title}>{sheet.title}</h1>
    {graded ? <Result sheet={sheet} graded={graded} /> : <Form sheet={sheet} onGraded={setGraded} onNameLost={onNameLost} />}
  </main>;
}
