import { useEffect, useMemo, useState } from "react";
import type { BoardStatus } from "@connections/shared";
import { createBoardFromDate, getCalendar, listPuzzles, type CalendarEntry } from "../api";
import { navigate } from "../routing";
import styles from "./Calendar.module.css";

type DateStatus = BoardStatus | "untouched";

type LoadedState =
  | { kind: "loading" }
  | { kind: "ready"; available: Set<string>; statuses: Map<string, DateStatus> }
  | { kind: "error"; message: string };

/** Month-grid calendar. Each cell:
 *    - has a color encoding the player's status (or grey for untouched)
 *    - is enabled only if a puzzle exists for that date
 *    - on click, hits POST /api/boards which soft-dedups and navigates.
 *
 *  Dates earlier than the first available puzzle (2023-06-12) or later
 *  than today don't have puzzles, so they render as disabled. */
export function Calendar() {
  const [state, setState] = useState<LoadedState>({ kind: "loading" });
  const [pendingDate, setPendingDate] = useState<string | null>(null);
  // Cursor month — first day of the displayed month. Default to the
  // most recent puzzle's month.
  const [cursor, setCursor] = useState<Date>(() => {
    // Initialised after data loads; placeholder for now.
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  useEffect(() => {
    let cancelled = false;
    Promise.all([listPuzzles(), getCalendar()])
      .then(([puzzles, entries]) => {
        if (cancelled) return;
        const available = new Set(puzzles.map((p) => p.date));
        const statuses = new Map<string, DateStatus>(
          entries.map((e: CalendarEntry): [string, DateStatus] => [e.date, e.status]),
        );
        setState({ kind: "ready", available, statuses });
        // Snap cursor to the latest available month for convenience.
        if (puzzles.length > 0) {
          const latest = new Date(`${puzzles[0]!.date}T00:00:00`);
          setCursor(new Date(latest.getFullYear(), latest.getMonth(), 1));
        }
      })
      .catch((e) => {
        if (cancelled) return;
        setState({ kind: "error", message: (e as Error).message });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const month = useMemo(() => monthGrid(cursor), [cursor]);

  if (state.kind === "loading") return <p className={styles.loading}>loading puzzles…</p>;
  if (state.kind === "error") return <p className={styles.error}>{state.message}</p>;

  function statusFor(date: string): DateStatus {
    if (state.kind !== "ready") return "untouched";
    return state.statuses.get(date) ?? "untouched";
  }

  async function openDate(date: string) {
    setPendingDate(date);
    try {
      const { boardId } = await createBoardFromDate(date);
      navigate(`/b/${boardId}`);
    } catch (e) {
      // Fall through; on 401 the App re-renders into anon mode on the
      // next /me check, but we don't have a hook for that here. The
      // user can refresh; this is an edge case (session expired).
      setPendingDate(null);
      // eslint-disable-next-line no-console
      console.error(e);
    }
  }

  function moveMonth(delta: number) {
    setCursor((c) => new Date(c.getFullYear(), c.getMonth() + delta, 1));
  }

  return (
    <section className={styles.calendar}>
      <div className={styles.nav}>
        <button onClick={() => moveMonth(-1)} aria-label="previous month">
          ‹
        </button>
        <span className={styles.monthLabel}>{monthName(cursor)}</span>
        <button onClick={() => moveMonth(1)} aria-label="next month">
          ›
        </button>
      </div>
      <div className={styles.weekHeader}>
        {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
          <span key={i}>{d}</span>
        ))}
      </div>
      <div className={styles.grid}>
        {month.map((cell, i) => {
          if (!cell) return <span key={i} className={styles.empty} />;
          const date = isoDate(cell);
          const exists = state.kind === "ready" && state.available.has(date);
          if (!exists)
            return (
              <span key={i} className={styles.unavailable}>
                {cell.getDate()}
              </span>
            );
          const status = statusFor(date);
          return (
            <button
              key={i}
              className={`${styles.cell} ${styles[`status_${status}`]}`}
              onClick={() => openDate(date)}
              disabled={pendingDate === date}
              title={`${date} — ${humanStatus(status)}`}
            >
              {cell.getDate()}
            </button>
          );
        })}
      </div>
      <Legend />
    </section>
  );
}

function Legend() {
  return (
    <ul className={styles.legend}>
      <li>
        <span className={`${styles.swatch} ${styles.status_untouched}`} /> not played
      </li>
      <li>
        <span className={`${styles.swatch} ${styles.status_in_progress}`} /> in progress
      </li>
      <li>
        <span className={`${styles.swatch} ${styles.status_solved}`} /> solved
      </li>
      <li>
        <span className={`${styles.swatch} ${styles.status_lost}`} /> lost
      </li>
    </ul>
  );
}

function humanStatus(s: DateStatus): string {
  switch (s) {
    case "solved":
      return "solved";
    case "lost":
      return "lost";
    case "in_progress":
      return "in progress";
    case "untouched":
      return "not played yet";
  }
}

function monthName(d: Date): string {
  return d.toLocaleString(undefined, { month: "long", year: "numeric" });
}

function isoDate(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/** 6 weeks × 7 days, padded with nulls before the first and after the
 *  last so the calendar grid stays a constant size and aligns under
 *  the Sun..Sat header. */
function monthGrid(cursor: Date): Array<Date | null> {
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const startOffset = first.getDay(); // 0..6, Sun..Sat
  const last = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0);
  const days = last.getDate();
  const cells: Array<Date | null> = [];
  for (let i = 0; i < startOffset; i++) cells.push(null);
  for (let d = 1; d <= days; d++) cells.push(new Date(cursor.getFullYear(), cursor.getMonth(), d));
  while (cells.length < 42) cells.push(null);
  return cells;
}
