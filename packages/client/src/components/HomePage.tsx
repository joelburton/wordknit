import { useState } from "react";
import { createBoardFromDate, HttpError } from "../api";
import { navigate } from "../routing";
import styles from "./HomePage.module.css";

/** Phase 1: minimal home page. Pick a puzzle date, click Play.
 *  The status-coloured calendar lands once accounts exist (phase 2/3). */
export function HomePage() {
  const [date, setDate] = useState<string>("2023-06-12");
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function play() {
    setErr(null);
    setPending(true);
    try {
      const { boardId } = await createBoardFromDate(date);
      navigate(`/b/${boardId}`);
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) {
        setErr(`no puzzle for ${date}`);
      } else {
        setErr((e as Error).message);
      }
      setPending(false);
    }
  }

  return (
    <main className={styles.page}>
      <h1>Connections</h1>
      <p className={styles.tag}>collaborative NYT Connections player</p>
      <div className={styles.row}>
        <label>
          Puzzle date{" "}
          <input
            type="date"
            value={date}
            min="2023-06-12"
            max="2026-05-17"
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <button onClick={play} disabled={pending || !date}>
          {pending ? "..." : "Play"}
        </button>
      </div>
      {err && <p className={styles.err}>{err}</p>}
    </main>
  );
}
