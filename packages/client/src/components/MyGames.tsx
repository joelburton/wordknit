import { useEffect, useState } from "react";
import { leaveBoard, listMyBoards, type MyBoardRow } from "../api";
import { navigate } from "../routing";
import styles from "./MyGames.module.css";

/** Your-games section. Renders the user's board memberships
 *  (owned + shared-with-me), newest first, with members and a live
 *  badge.  Phase-3-only: anon home page never sees this. */
export function MyGames() {
  const [rows, setRows] = useState<MyBoardRow[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    listMyBoards()
      .then((r) => {
        if (!cancelled) setRows(r);
      })
      .catch(() => {
        if (!cancelled) setRows([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (rows === null) return null; // loading silently
  if (rows.length === 0) return null; // no games yet — no header

  async function onLeave(id: string) {
    if (!confirm("Remove this game from your list?")) return;
    await leaveBoard(id);
    setRows((prev) => prev?.filter((r) => r.id !== id) ?? null);
  }

  return (
    <section className={styles.section}>
      <h2 className={styles.h2}>Your games</h2>
      <ul className={styles.list}>
        {rows.map((r) => (
          <li key={r.id} className={`${styles.row} ${statusClass(r.status)}`}>
            <button
              className={styles.openBtn}
              onClick={() => navigate(`/b/${r.id}`)}
            >
              <span className={styles.date}>{r.date ?? "—"}</span>
              <span className={styles.progress}>{r.progress}</span>
              <span className={styles.mistakes}>
                {r.mistakes > 0 ? `${r.mistakes} miss${r.mistakes === 1 ? "" : "es"}` : ""}
              </span>
              <span className={styles.members}>
                {r.members.length > 0 && (
                  <>with {r.members.join(", ")}</>
                )}
              </span>
              {r.isLive && <span className={styles.liveBadge}>● live</span>}
            </button>
            <button
              className={styles.leaveBtn}
              onClick={() => onLeave(r.id)}
              title="remove from your list"
            >
              ×
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function statusClass(status: string): string {
  if (status === "solved") return styles.statusSolved!;
  if (status === "lost") return styles.statusLost!;
  return styles.statusInProgress!;
}
