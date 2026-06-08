import { useEffect } from "react";
import type { BoardStatus, FoundGroup } from "@connections/shared";
import { navigate } from "../routing";
import styles from "./SolvedDialog.module.css";

type Props = {
  status: BoardStatus;
  foundGroups: FoundGroup[];
  mistakes: number;
  date: string | null;
  nextDate: string | null;
  onPlayNext: () => void;
  onClose: () => void;
};

const LEVEL_BG = ["#f9df6d", "#a0c35a", "#b0c4ef", "#ba81c5"];

/** End-of-game celebration / commiseration. Renders the four groups
 *  in difficulty order with their members, mistakes used, and a
 *  "play another" affordance back to the home calendar. */
export function SolvedDialog({ status, foundGroups, mistakes, date, nextDate, onPlayNext, onClose }: Props) {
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

  const sorted = foundGroups.slice().sort((a, b) => a.level - b.level);
  const solved = status === "solved";

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <div className={styles.card} onClick={(e) => e.stopPropagation()}>
        <header className={styles.header}>
          <h2>{solved ? "Solved!" : "Out of mistakes"}</h2>
          <button onClick={onClose} className={styles.close} aria-label="close">
            ×
          </button>
        </header>

        {date && <p className={styles.date}>{date}</p>}

        <p className={styles.summary}>
          {solved ? (
            <>
              You found all four groups with{" "}
              <strong>
                {mistakes} mistake{mistakes === 1 ? "" : "s"}
              </strong>
              .
            </>
          ) : (
            <>
              Better luck tomorrow. Here are the answers:
            </>
          )}
        </p>

        <ul className={styles.groups}>
          {sorted.map((g) => (
            <li
              key={g.group}
              className={styles.group}
              style={{ background: LEVEL_BG[g.level] }}
            >
              <div className={styles.groupTitle}>{g.group}</div>
              <div className={styles.groupMembers}>{g.members.join(", ")}</div>
            </li>
          ))}
        </ul>

        <div className={styles.buttons}>
          <button className={styles.secondary} onClick={onClose}>
            Close
          </button>
          <button className={styles.secondary} onClick={() => navigate("/")}>
            Play another
          </button>
          {nextDate && (
            <button className={styles.primary} onClick={onPlayNext}>
              Play next
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
