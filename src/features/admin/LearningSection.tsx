"use client";

import { useState, type ReactNode } from "react";
import type { Learning } from "@/features/admin/lib/admin";
import { Empty, Failure, Metric, Section, percent, useAdmin } from "./sections";
import styles from "./admin.module.css";

type Props = { token: string; days: number; onGuestOpen: (guestId: string) => void; children?: ReactNode };

const share = (count: number, total: number) => total ? `${count} (${percent(count / total)})` : "—";
// Stable identity, so it only runs when the timeline mounts: a click low in a table must bring it into view.
const reveal = (node: HTMLDivElement | null) => node?.scrollIntoView?.({ block: "start" });

function Counts({ title, counts, total }: { title: string; counts: Record<string, number>; total: number }) {
  return <div><h3>{title}</h3><div className={styles.bars}>{Object.entries(counts).sort(([, a], [, b]) => b - a).map(([name, count]) =>
    <div className={styles.barRow} key={name}><span>{name}</span><div><i style={{ width: `${(count / total) * 100}%` }} /></div><b>{count}</b></div>)}</div></div>;
}

export function LearningSection({ token, days, onGuestOpen, children }: Props) {
  const [subject, setSubject] = useState("");
  const [subjects, setSubjects] = useState<Learning["subjects"]>([]);
  const { data, error } = useAdmin<Learning>(subject ? `/learning?subject=${encodeURIComponent(subject)}` : "/learning", token, days);
  // Kept across refetches: data is null while loading, and the select must not lose its options then.
  if (data && data.subjects !== subjects) setSubjects(data.subjects);

  const state = error ? <Failure /> : <p>Loading…</p>;
  const coverage = data?.coverage;
  const crossDay = data?.cross_day;
  const names = new Map(data?.skills.map((skill) => [skill.id, skill.name]));
  // Weakest first; skills nobody attempted go last.
  const skills = [...(data?.skills ?? [])].sort((a, b) => (a.correct_rate ?? 2) - (b.correct_rate ?? 2));
  const student = (row: { guest_id: string; label: string | null }) =>
    <button type="button" className={styles.idButton} title={row.guest_id} onClick={() => onGuestOpen(row.guest_id)}>{row.label ?? row.guest_id.slice(0, 8)}</button>;
  const rates = (cell: { attempts: number; correct_rate: number | null; hint_rate: number | null }) =>
    <>{percent(cell.correct_rate)} correct<small>{cell.attempts} {cell.attempts === 1 ? "attempt" : "attempts"} · {percent(cell.hint_rate)} hints</small></>;

  return <>
    <label className={styles.filter}>Subject
      <select value={subject} onChange={(event) => setSubject(event.target.value)}>
        <option value="">All subjects</option>
        {subjects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </label>
    {children && <div ref={reveal} className={styles.drill}>{children}</div>}
    <Section title="Cross-day evidence">{!crossDay ? state : crossDay.pairs === 0 ? <Empty /> : <>
      <div className={styles.metrics}>
        <Metric label="Improved on a later day" value={crossDay.multi_day ? `${crossDay.improved} / ${crossDay.multi_day}` : "—"} detail="of student × skill pairs seen on 2+ days" />
        <Metric label="Seen on 2+ days" value={share(crossDay.multi_day, crossDay.pairs)} detail={`of ${crossDay.pairs} student × skill pairs`} />
      </div>
      <p className={styles.note}>A pair counts as 2+ days only with different items. Small counts are noisy.</p>
      {crossDay.rows.length > 0 && <div className={styles.tableWrap}><table>
        <thead><tr><th>Student</th><th>Skill</th><th>Days</th><th>Items</th><th>First day</th><th>Later</th></tr></thead>
        <tbody>{crossDay.rows.map((row) => <tr key={`${row.guest_id}-${row.skill_id}`}><td>{student(row)}</td><td>{row.skill}</td><td>{row.days}</td><td>{row.items}</td><td>{percent(row.first_rate)}</td><td>{percent(row.later_rate)}</td></tr>)}</tbody>
      </table></div>}
    </>}</Section>
    <Section title="Coverage">{!coverage ? state : coverage.total === 0 ? <Empty /> : <>
      <div className={styles.metrics}>
        <Metric label="Learner events" value={coverage.total} />
        <Metric label="With a skill node" value={share(coverage.with_node, coverage.total)} />
        <Metric label="On a curriculum skill" value={share(coverage.on_curriculum, coverage.total)} detail={`${coverage.with_node - coverage.on_curriculum} on agent or pack nodes`} />
        <Metric label="Observations since the fix" value={coverage.observations_since_fix} detail="older ones have no node" />
      </div>
      <div className={styles.codeLists}>
        <Counts title="By kind" counts={coverage.by_kind} total={coverage.total} />
        <Counts title="By mode" counts={coverage.by_mode} total={coverage.total} />
      </div>
    </>}</Section>
    <Section title="Skill grid">{!data ? state : !skills.length || !data.grid.length ? <Empty /> : <>
      <p className={styles.note}>Weakest skills first. Grey “low signal” cells are below the engine’s minimum-signal gate: don’t trust them yet.</p>
      <div className={`${styles.tableWrap} ${styles.grid}`}><table>
        <thead><tr><th>Student</th>{skills.map((skill) => <th key={skill.id} title={[skill.chapter, skill.lesson].filter(Boolean).join(" › ")}>{skill.name}</th>)}</tr></thead>
        <tbody>{data.grid.map((row) => <tr key={row.guest_id}><th>{student(row)}</th>{skills.map((skill) => {
          const cell = row.cells[skill.id];
          return cell ? <td key={skill.id} data-ready={cell.ready}>{rates(cell)}{!cell.ready && <small>low signal</small>}</td> : <td key={skill.id}>—</td>;
        })}</tr>)}</tbody>
        <tfoot><tr><th>All students</th>{skills.map((skill) => <td key={skill.id}>{skill.attempts ? <>{rates(skill)}<small>{skill.students} {skill.students === 1 ? "student" : "students"}</small></> : "—"}</td>)}</tr></tfoot>
      </table></div>
    </>}</Section>
    <Section title="Recurring mistakes">{!data ? state : !data.mistakes.length ? <Empty /> : <div className={styles.tableWrap}><table>
      <thead><tr><th>Skill</th><th>Mistake</th><th>Times</th><th>Students</th></tr></thead>
      <tbody>{data.mistakes.map((row) => <tr key={`${row.skill_id}-${row.signature}`}><td>{names.get(row.skill_id) ?? row.skill_id}</td><td>{row.signature}</td><td>{row.count}</td><td>{row.students}</td></tr>)}</tbody>
    </table></div>}</Section>
  </>;
}
