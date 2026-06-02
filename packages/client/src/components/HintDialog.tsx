import { useEffect, useState } from "react";
import { getHint, type Hint } from "../api";
import styles from "./HintDialog.module.css";

type Props = {
  boardId: string;
  onClose: () => void;
};

const LEVEL_BG = ["#f9df6d", "#a0c35a", "#b0c4ef", "#ba81c5"];

/** Small "hint" popover: a coloured square per group with the first
 *  word from that group. Deliberate spoiler — players have to click
 *  the "hint" link to summon it. Server-fetched on open so the
 *  hint is never sitting in the client until requested. */
export function HintDialog({ boardId, onClose }: Props) {
  const [hints, setHints] = useState<Hint[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getHint(boardId)
      .then((h) => {
        if (!cancelled) setHints(h);
      })
      .catch((e) => {
        if (!cancelled) setErr((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [boardId]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <div className={styles.card} onClick={(e) => e.stopPropagation()}>
        <header className={styles.header}>
          <h2>Hint</h2>
          <button onClick={onClose} className={styles.close} aria-label="close">
            ×
          </button>
        </header>
        {err && <p className={styles.err}>{err}</p>}
        {!hints && !err && <p className={styles.loading}>…</p>}
        {hints && (
          <ul className={styles.rows}>
            {hints.map((h) => (
              <li key={h.level} className={styles.row}>
                <span className={styles.swatch} style={{ background: LEVEL_BG[h.level] }} />
                <span className={styles.word}>{h.firstWord}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
