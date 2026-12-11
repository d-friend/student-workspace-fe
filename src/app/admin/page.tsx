"use client";

import { FormEvent, useEffect, useState } from "react";
import { ApiError } from "@/shared/api/api";
import { adminGet, clearToken, readToken, saveToken } from "@/features/admin/lib/admin";
import { CostSection, FeaturesSection, FeedbackSection, GuestsSection, GuestTimeline, HealthSection, LatencySection, SheetsSection, ThesisSection, UsersSection } from "@/features/admin/sections";
import { BusinessSection } from "@/features/admin/BusinessSection";
import { LearningSection } from "@/features/admin/LearningSection";
import styles from "@/features/admin/admin.module.css";

const DAYS = [
  [1, "Today"],
  [7, "7 days"],
  [30, "30 days"],
  [90, "90 days"],
] as const;
const TABS = ["Business", "Learning", "Ops", "Tools"] as const;

export default function AdminPage() {
  const [token, setToken] = useState<string | null>(null);
  const [savedToken] = useState(() => readToken());
  const [input, setInput] = useState("");
  const [days, setDays] = useState(7);
  const [custom, setCustom] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [openGuest, setOpenGuest] = useState<string | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]>("Business");

  const validate = async (candidate: string, selectedDays = days) => {
    setChecking(true);
    setError(null);
    try {
      await adminGet(`/health?days=${selectedDays}`, candidate);
      saveToken(candidate);
      setToken(candidate);
      return true;
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 404) {
        clearToken();
        setToken(null);
      }
      setError(reason instanceof ApiError && reason.status === 404 ? "That token is not valid." : "Could not reach the admin service.");
      return false;
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (savedToken) queueMicrotask(() => void validate(savedToken));
    // Validate the stored token only once; days changes are validated below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (input.trim()) void validate(input.trim());
  };

  // The backend takes whole days from 1 to 90; anything else is ignored and the box resets.
  const applyCustom = () => {
    const value = Number(custom);
    if (Number.isInteger(value) && value >= 1 && value <= 90) {
      if (value !== days) changeDays(value);
    } else setCustom(DAYS.some(([preset]) => preset === days) ? "" : String(days));
  };

  const changeDays = (nextDays: number) => {
    setDays(nextDays);
    setCustom(DAYS.some(([value]) => value === nextDays) ? "" : String(nextDays));
    if (token) void validate(token, nextDays);
  };

  const signOut = () => {
    clearToken();
    setToken(null);
    setInput("");
    setError(null);
  };

  if (!token) {
    return (
      <main className={styles.gate}>
        <form className={styles.tokenForm} onSubmit={submit}>
          <p className={styles.eyebrow}>D-Friend</p>
          <h1>Admin access</h1>
          <label htmlFor="admin-token">Admin token</label>
          <input id="admin-token" type="password" value={input} onChange={(event) => setInput(event.target.value)} autoComplete="off" />
          {error && <p className={styles.error} role="alert">{error}</p>}
          <button type="submit" disabled={checking}>{checking ? "Checking…" : "Continue"}</button>
        </form>
      </main>
    );
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>D-Friend</p>
          <h1>Admin dashboard</h1>
        </div>
        <div className={styles.controls}>
          <div className={styles.days} aria-label="Date range">
            {DAYS.map(([value, label]) => (
              <button key={value} type="button" aria-pressed={days === value} onClick={() => changeDays(value)}>{label}</button>
            ))}
            <form onSubmit={(event) => { event.preventDefault(); applyCustom(); }}>
              <input type="number" inputMode="numeric" min={1} max={90} placeholder="Days" aria-label="Custom number of days (1 to 90)" value={custom} data-active={!DAYS.some(([value]) => value === days) || undefined} onChange={(event) => setCustom(event.target.value)} onBlur={applyCustom} />
            </form>
          </div>
          <button type="button" className={styles.signOut} onClick={signOut}>Sign out</button>
        </div>
      </header>
      <div className={styles.content} aria-label="Admin dashboard content">
        <div className={styles.adminTabs} role="tablist" aria-label="Admin sections">
          {TABS.map((item, index) => <button key={item} id={`admin-tab-${item}`} type="button" role="tab" aria-selected={tab === item} aria-controls={`admin-panel-${item}`} tabIndex={tab === item ? 0 : -1} onClick={() => setTab(item)} onKeyDown={(event) => {
            let next = index;
            if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
            else if (event.key === "ArrowLeft") next = (index + TABS.length - 1) % TABS.length;
            else if (event.key === "Home") next = 0;
            else if (event.key === "End") next = TABS.length - 1;
            else return;
            event.preventDefault();
            setTab(TABS[next]);
            document.getElementById(`admin-tab-${TABS[next]}`)?.focus();
          }}>{item}</button>)}
        </div>
        <div role="tabpanel" id={`admin-panel-${tab}`} aria-labelledby={`admin-tab-${tab}`}>
        {tab === "Business" && <BusinessSection token={token} days={days} onGuestOpen={setOpenGuest}>{openGuest && <GuestTimeline key={openGuest} token={token} guestId={openGuest} onGuestOpen={setOpenGuest} onClose={() => setOpenGuest(null)} />}</BusinessSection>}
        {tab === "Learning" && <LearningSection token={token} days={days} onGuestOpen={setOpenGuest}>{openGuest && <GuestTimeline key={openGuest} token={token} guestId={openGuest} onGuestOpen={setOpenGuest} onClose={() => setOpenGuest(null)} />}</LearningSection>}
        {tab === "Ops" && <>
        <UsersSection token={token} days={days} />
        <HealthSection token={token} days={days} />
        <CostSection token={token} days={days} />
        <LatencySection token={token} days={days} onGuestOpen={setOpenGuest} />
        <FeaturesSection token={token} days={days} />
        <ThesisSection token={token} days={days} />
        {openGuest && <GuestTimeline key={openGuest} token={token} guestId={openGuest} onGuestOpen={setOpenGuest} onClose={() => setOpenGuest(null)} />}
        </>}
        {tab === "Tools" && <>
        <SheetsSection token={token} />
        <FeedbackSection token={token} onGuestOpen={setOpenGuest} />
        {openGuest ? <GuestTimeline key={openGuest} token={token} guestId={openGuest} onGuestOpen={setOpenGuest} onClose={() => setOpenGuest(null)} /> : <GuestsSection token={token} onGuestOpen={setOpenGuest} />}
        </>}
        </div>
        {TABS.filter(item => item !== tab).map(item => <div key={item} role="tabpanel" id={`admin-panel-${item}`} aria-labelledby={`admin-tab-${item}`} hidden />)}
      </div>
    </main>
  );
}
