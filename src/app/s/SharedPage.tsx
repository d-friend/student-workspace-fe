"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Bone, Loading } from "@/shared/ui/Skeleton";
import { copy } from "@/shared/copy/copy";
import { ApiError, openSharedSession, openSharedWorkspace, resumeSession } from "@/shared/api/api";
import styles from "./[id]/page.module.css";

const requests = new Map<string, Promise<{ sessionId: string }>>();

export function SharedPage({ scope }: { scope: "workspace" | "session" }) {
  const { id } = useParams<{ id: string }>();
  const [state, setState] = useState<"loading" | "missing" | "not-ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    // Reuse the creation request across mounts and when resume needs a retry.
    const key = `${scope}:${id}`;
    let creation = requests.get(key);
    if (!creation) {
      creation = scope === "session" ? openSharedSession(id) : openSharedWorkspace(id);
      requests.set(key, creation);
      const created = creation;
      void created.catch(() => {
        if (requests.get(key) === created) requests.delete(key);
      });
    }
    void (async () => {
      try {
        const { sessionId } = await creation;
        if (!active) return;
        await resumeSession(sessionId);
        // As with the history sidebar, resume selects the server's current session; home restores it.
        if (active) window.location.replace("/");
      } catch (error) {
        if (active) setState(error instanceof ApiError && error.status === 404 ? "missing" : error instanceof ApiError && error.status === 409 && error.code === "workspace_not_ready" ? "not-ready" : "error");
      }
    })();
    return () => { active = false; };
  }, [id, attempt, scope]);

  return (
    <main className={styles.page}>
      <div className={styles.content}>
        <Loading busy={state === "loading"} label={copy.loadingShared} skeleton={<SharedSkeleton />}>
        {state === "missing" ? (
          <>
            <h1>Không tìm thấy bài được chia sẻ</h1>
            <p>Liên kết này không còn khả dụng.</p>
            <Link className={styles.action} href="/">Bắt đầu</Link>
          </>
        ) : (
          <>
            <h1>Chưa thể mở bài</h1>
            <p role="alert">{state === "not-ready" ? "Bài này chưa dựng xong, hãy thử lại sau" : "Bạn thử lại nhé."}</p>
            <button type="button" className={styles.action} onClick={() => {
              setState("loading");
              setAttempt((value) => value + 1);
            }}>Thử lại</button>
          </>
        )}
        </Loading>
      </div>
    </main>
  );
}

// The lesson being opened, as a title and a few lines in the column the page draws its messages in.
function SharedSkeleton() {
  return <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, width: "min(440px, 80vw)" }}>
    <Bone w="70%" h={28} />
    <Bone w="100%" h={18} />
    <Bone w="85%" h={18} />
    <Bone w={140} h={44} style={{ marginTop: 8, borderRadius: "var(--radius-md)" }} />
  </div>;
}
