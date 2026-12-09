"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Bone, Loading } from "@/shared/ui/Skeleton";
import { ApiError, openSharedExam } from "@/shared/api/api";
import { copy } from "@/shared/copy/copy";
import styles from "./[id]/page.module.css";

const requests = new Map<string, Promise<{ examId: string }>>();

// /s/exam/{id}: the visitor gets their own copy of the exam (the same link again returns the same copy) and lands on its setup.
export function SharedExamPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [state, setState] = useState<"loading" | "gone" | "not-ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    let creation = requests.get(id);
    if (!creation) {
      creation = openSharedExam(id);
      requests.set(id, creation);
      const created = creation;
      void created.catch(() => { if (requests.get(id) === created) requests.delete(id); });
    }
    creation.then(
      ({ examId }) => { if (active) router.replace(`/exams/${examId}`); },
      (error) => { if (active) setState(error instanceof ApiError && error.status === 404 ? "gone" : error instanceof ApiError && error.status === 409 ? "not-ready" : "error"); },
    );
    return () => { active = false; };
  }, [id, attempt, router]);

  const retry = <button type="button" className={styles.action} onClick={() => { setState("loading"); setAttempt((n) => n + 1); }}>{copy.sheetRetry}</button>;
  return <main className={styles.page}>
    <div className={styles.content}>
      <Loading busy={state === "loading"} label={copy.sheetOpening} skeleton={<div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, width: "min(440px, 80vw)" }}>
        <Bone w="70%" h={28} /><Bone w="100%" h={18} /><Bone w="85%" h={18} />
      </div>}>
        {state === "gone" ? <>
          <h1>{copy.examSharedGone}</h1>
          <p>{copy.examSharedGoneBody}</p>
          <Link className={styles.action} href="/exams">{copy.examTitle}</Link>
        </> : state === "not-ready" ? <>
          <h1>{copy.examSharedNotReady}</h1>
          <p role="alert">{copy.examSharedNotReadyBody}</p>
          {retry}
        </> : <>
          <h1>{copy.examSharedFailed}</h1>
          <p role="alert">{copy.examSharedRetryHint}</p>
          {retry}
        </>}
      </Loading>
    </div>
  </main>;
}
