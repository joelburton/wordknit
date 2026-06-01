import { useCallback, useEffect, useMemo, useState } from "react";
import type { BoardState, FoundGroup, GuessRecord, PublicUser, Snapshot } from "@connections/shared";
import { getBoardState, HttpError, logout } from "../api";
import { identityForUser } from "../chatIdentity";
import { useBoardSocket } from "../useBoardSocket";
import styles from "./PuzzleView.module.css";

type Props = {
  boardId: string;
  user: PublicUser | null;
  onLogout: () => void;
};

const LEVEL_CLASSES = [styles.level0, styles.level1, styles.level2, styles.level3];

export function PuzzleView({ boardId, user, onLogout }: Props) {
  const [state, setState] = useState<BoardState | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  /** Local-only display order. Starts as snapshot.tileOrder. The Shuffle
   *  button reorders it for *this player only* — by design (per spec). */
  const [displayOrder, setDisplayOrder] = useState<string[] | null>(null);
  const [shakeKey, setShakeKey] = useState(0);
  const [shakeTiles, setShakeTiles] = useState<string[] | null>(null);
  const identity = useMemo(() => identityForUser(user), [user]);

  useEffect(() => {
    let cancelled = false;
    getBoardState(boardId)
      .then((s) => {
        if (cancelled) return;
        setState(s);
        setDisplayOrder(s.snapshot.tileOrder);
      })
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof HttpError && e.status === 404) {
          setErr("no such board");
        } else {
          setErr((e as Error).message);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [boardId]);

  const onMessage = useCallback((msg: import("@connections/shared").ServerMessage) => {
    setState((prev) => {
      if (!prev) return prev;
      const snap = prev.snapshot;
      const cloneSnap = (s: Snapshot): Snapshot => ({
        ...s,
        foundGroups: s.foundGroups.slice(),
        guesses: s.guesses.slice(),
        tileOrder: s.tileOrder.slice(),
      });
      switch (msg.type) {
        case "snapshot":
          return { ...prev, snapshot: msg.snapshot };
        case "groupFound": {
          if (msg.version <= snap.version) return prev;
          const next = cloneSnap(snap);
          next.version = msg.version;
          next.mistakes = msg.mistakes;
          if (!next.foundGroups.some((g) => g.group === msg.group)) {
            next.foundGroups.push({ level: msg.level, group: msg.group, members: msg.members });
          }
          if (!next.guesses.some((g) => g.ts === msg.version)) {
            next.guesses.push({
              tiles: msg.members,
              result: "correct",
              level: msg.level,
              ts: Date.now(),
            });
          }
          return { ...prev, snapshot: next };
        }
        case "wrongGuess": {
          if (msg.version <= snap.version) return prev;
          const next = cloneSnap(snap);
          next.version = msg.version;
          next.mistakes = msg.mistakes;
          next.guesses.push({ tiles: msg.tiles, result: msg.result, ts: Date.now() });
          return { ...prev, snapshot: next };
        }
        case "puzzleSolved": {
          return { ...prev, snapshot: { ...snap, status: "solved" } };
        }
        case "puzzleLost": {
          const next = cloneSnap(snap);
          next.status = "lost";
          for (const g of msg.revealedGroups) {
            if (!next.foundGroups.some((f) => f.group === g.group)) {
              next.foundGroups.push(g);
            }
          }
          return { ...prev, snapshot: next };
        }
        default:
          return prev;
      }
    });
    // Tile-shake feedback on a wrong/oneAway guess.
    if (msg.type === "wrongGuess") {
      setShakeTiles(msg.tiles);
      setShakeKey((k) => k + 1);
      setSelection([]);
    } else if (msg.type === "groupFound") {
      setSelection([]);
    }
  }, []);

  const { status, send } = useBoardSocket(boardId, identity, { onMessage });

  if (err) return <main className={styles.page}><p className={styles.err}>{err}</p></main>;
  if (!state || !displayOrder) {
    return <main className={styles.page}><p>loading…</p></main>;
  }

  const { snapshot } = state;
  const foundMembers = new Set(snapshot.foundGroups.flatMap((g) => g.members));
  const remainingTiles = displayOrder.filter((t) => !foundMembers.has(t));
  const sortedFound = snapshot.foundGroups.slice().sort((a, b) => a.level - b.level);
  const finished = snapshot.status !== "in_progress";

  function toggle(tile: string) {
    if (finished) return;
    if (foundMembers.has(tile)) return;
    setSelection((prev) => {
      const next = prev.includes(tile) ? prev.filter((t) => t !== tile) : prev.length < 4 ? [...prev, tile] : prev;
      send({ type: "selectionChanged", tiles: next });
      return next;
    });
  }

  function shuffleLocal() {
    setDisplayOrder((prev) => {
      if (!prev) return prev;
      const arr = prev.slice();
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j]!, arr[i]!];
      }
      return arr;
    });
  }

  function deselectAll() {
    setSelection([]);
    send({ type: "deselectAll" });
  }

  function submit() {
    if (selection.length !== 4) return;
    send({ type: "submitGuess", tiles: selection });
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <a className={styles.title} href="/" onClick={(e) => { e.preventDefault(); window.history.pushState(null, "", "/"); window.dispatchEvent(new PopStateEvent("popstate")); }}>
          ← Connections
        </a>
        <div className={styles.meta}>
          <span>{state.meta.date ?? ""}</span>
          {user && (
            <button
              className={styles.linkBtn}
              onClick={async () => {
                await logout();
                onLogout();
              }}
            >
              log out @{user.handle}
            </button>
          )}
          {status !== "open" && <span className={styles.statusDot}>{status}</span>}
        </div>
      </header>

      <section className={styles.foundStack}>
        {sortedFound.map((g) => (
          <FoundBand key={g.group} group={g} />
        ))}
      </section>

      {!finished && remainingTiles.length > 0 && (
        <section className={styles.grid}>
          {remainingTiles.map((tile) => (
            <TileButton
              key={tile}
              tile={tile}
              selected={selection.includes(tile)}
              shake={shakeKey > 0 && shakeTiles?.includes(tile) === true}
              shakeKey={shakeKey}
              onClick={() => toggle(tile)}
            />
          ))}
        </section>
      )}

      {!finished && (
        <div className={styles.controls}>
          <div className={styles.mistakes}>
            <span className={styles.mistakeLabel}>Mistakes:</span>
            {[0, 1, 2, 3].map((i) => (
              <span
                key={i}
                className={`${styles.mistakeDot} ${i < snapshot.mistakes ? styles.mistakeUsed : ""}`}
              />
            ))}
          </div>
          <div className={styles.buttons}>
            <button onClick={shuffleLocal}>Shuffle</button>
            <button onClick={deselectAll} disabled={selection.length === 0}>
              Deselect all
            </button>
            <button onClick={submit} disabled={selection.length !== 4} className={styles.submit}>
              Submit
            </button>
          </div>
        </div>
      )}

      {finished && (
        <div className={styles.banner} role="status">
          {snapshot.status === "solved" ? "You solved it!" : "Out of mistakes. The answers are above."}
        </div>
      )}

      <GuessHistory guesses={snapshot.guesses} />
    </main>
  );
}

function FoundBand({ group }: { group: FoundGroup }) {
  return (
    <div className={`${styles.foundBand} ${LEVEL_CLASSES[group.level]}`}>
      <div className={styles.foundTitle}>{group.group}</div>
      <div className={styles.foundMembers}>{group.members.join(", ")}</div>
    </div>
  );
}

function TileButton({
  tile,
  selected,
  shake,
  shakeKey,
  onClick,
}: {
  tile: string;
  selected: boolean;
  shake: boolean;
  shakeKey: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`${styles.tile} ${selected ? styles.tileSelected : ""} ${shake ? styles.tileShake : ""}`}
      key={`${tile}-${shake ? shakeKey : 0}`}
      onClick={onClick}
    >
      {tile}
    </button>
  );
}

function GuessHistory({ guesses }: { guesses: GuessRecord[] }) {
  if (guesses.length === 0) return null;
  return (
    <section className={styles.history}>
      <h2>Guesses</h2>
      <ol>
        {guesses.map((g, i) => (
          <li key={i} className={resultClass(g)}>
            <span className={styles.histTiles}>{g.tiles.join(" · ")}</span>
            <span className={styles.histResult}>
              {g.result === "correct" ? "✓" : g.result === "oneAway" ? "one away" : "✗"}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function resultClass(g: GuessRecord): string {
  if (g.result === "correct" && g.level !== undefined) {
    return `${styles.histRow} ${LEVEL_CLASSES[g.level]}`;
  }
  if (g.result === "oneAway") return `${styles.histRow} ${styles.histOneAway}`;
  return `${styles.histRow} ${styles.histWrong}`;
}
