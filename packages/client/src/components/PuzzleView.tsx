import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BoardState, ChatMessage, FoundGroup, GuessRecord, PublicUser, Snapshot } from "@connections/shared";
import { getBoardState, HttpError, logout } from "../api";
import { identityForUser } from "../chatIdentity";
import { useAutoFitFont } from "../useAutoFitFont";
import { useBoardSocket } from "../useBoardSocket";
import { ChatPanel } from "./ChatPanel";
import { ScratchpadPanel } from "./ScratchpadPanel";
import { ShareDialog } from "./ShareDialog";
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
  const [shareOpen, setShareOpen] = useState(false);
  /** Transient banner ("you already tried that"). Auto-clears. */
  const [transient, setTransient] = useState<string | null>(null);
  /** Per-peer selections, keyed by color (the most stable
   *  per-presence identifier — name can change but color is per
   *  browser). Pure UI state; not persisted; cleared on peer-left. */
  const [peers, setPeers] = useState<Map<string, { name: string; tiles: string[] }>>(
    () => new Map(),
  );
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatUnread, setChatUnread] = useState(0);
  const [scratchpadOpen, setScratchpadOpen] = useState(false);
  const [scratchpad, setScratchpad] = useState<{ text: string; lockedBy: { name: string; color: string } | null }>(
    () => ({ text: "", lockedBy: null }),
  );
  // The onMessage callback closes over the initial value of chatOpen
  // (it's memoised with [] so it doesn't get re-created every send).
  // The ref lets it see the *current* open state to decide whether
  // an incoming chat counts as unread.
  const chatOpenRef = useRef(false);
  useEffect(() => {
    chatOpenRef.current = chatOpen;
    if (chatOpen) setChatUnread(0);
  }, [chatOpen]);
  // Auto-clear the transient banner after a short delay.
  useEffect(() => {
    if (!transient) return;
    const t = setTimeout(() => setTransient(null), 2500);
    return () => clearTimeout(t);
  }, [transient]);

  // Keyboard shortcuts:
  //   /       open chat (unless typing in a field)
  //   Alt+S   open scratchpad
  //   Escape  close whichever panel is open
  // Use `e.code` for the Alt-letter combo so macOS dead-key remapping
  // doesn't make Alt+S deliver "ß" instead.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const inEditable =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      if (e.key === "Escape") {
        if (chatOpen || scratchpadOpen || shareOpen) {
          e.preventDefault();
          setChatOpen(false);
          setScratchpadOpen(false);
          setShareOpen(false);
        }
        return;
      }
      if (e.altKey && e.code === "KeyS" && !inEditable) {
        e.preventDefault();
        setScratchpadOpen(true);
        return;
      }
      if (e.key === "/" && !inEditable && !chatOpen) {
        e.preventDefault();
        setChatOpen(true);
        return;
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chatOpen, scratchpadOpen, shareOpen]);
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
    if (msg.type === "wrongGuess") {
      // Shake the guessed tiles but keep the selection intact — players
      // usually want to swap one tile and try again, not rebuild from
      // scratch.
      setShakeTiles(msg.tiles);
      setShakeKey((k) => k + 1);
    } else if (msg.type === "groupFound") {
      // Those four tiles are about to disappear; prune them from both
      // local selection and every peer's selection so what's left
      // stays consistent. (For a normal submit the whole union was the
      // group, so this leaves both empty.)
      const foundSet = new Set(msg.members);
      setSelection((prev) => prev.filter((t) => !foundSet.has(t)));
      setPeers((prev) => {
        const next = new Map(prev);
        for (const [color, peer] of next) {
          const filtered = peer.tiles.filter((t) => !foundSet.has(t));
          if (filtered.length !== peer.tiles.length) {
            next.set(color, { ...peer, tiles: filtered });
          }
        }
        return next;
      });
    } else if (msg.type === "duplicateGuess") {
      // Server rejected the guess as a repeat; keep selection intact
      // and flash a short banner.
      setTransient("you already tried that");
    } else if (msg.type === "peerSelection") {
      setPeers((prev) => {
        const next = new Map(prev);
        if (msg.tiles.length === 0) next.delete(msg.color);
        else next.set(msg.color, { name: msg.name, tiles: msg.tiles });
        return next;
      });
    } else if (msg.type === "peerLeft") {
      setPeers((prev) => {
        if (!prev.has(msg.color)) return prev;
        const next = new Map(prev);
        next.delete(msg.color);
        return next;
      });
    } else if (msg.type === "chatHistory") {
      setChatMessages(msg.messages);
    } else if (msg.type === "chatMessage") {
      setChatMessages((prev) => [...prev, msg.message]);
      setChatUnread((u) => (chatOpenRef.current ? u : u + 1));
    } else if (msg.type === "scratchpadState") {
      setScratchpad({ text: msg.text, lockedBy: msg.lockedBy });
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
  /** color → tile reverse map so each TileButton can render pips. */
  const peerColorsByTile = new Map<string, Array<{ color: string; name: string }>>();
  for (const [color, peer] of peers) {
    for (const t of peer.tiles) {
      const list = peerColorsByTile.get(t) ?? [];
      list.push({ color, name: peer.name });
      peerColorsByTile.set(t, list);
    }
  }
  /** A guess is the union of *every* connected player's contribution.
   *  Submit is enabled iff the union has exactly 4 distinct tiles, so
   *  two players can each pick two and either of them can commit. */
  const submittableTiles: string[] = [];
  const seen = new Set<string>();
  for (const t of selection) {
    if (!seen.has(t)) {
      seen.add(t);
      submittableTiles.push(t);
    }
  }
  for (const peer of peers.values()) {
    for (const t of peer.tiles) {
      if (!seen.has(t)) {
        seen.add(t);
        submittableTiles.push(t);
      }
    }
  }
  const canSubmit = !finished && submittableTiles.length === 4;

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
    if (submittableTiles.length !== 4) return;
    send({ type: "submitGuess", tiles: submittableTiles });
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <a className={styles.title} href="/" onClick={(e) => { e.preventDefault(); window.history.pushState(null, "", "/"); window.dispatchEvent(new PopStateEvent("popstate")); }}>
          ← Connections
        </a>
        <div className={styles.meta}>
          <span>{state.meta.date ?? ""}</span>
          <button className={styles.linkBtn} onClick={() => setScratchpadOpen((v) => !v)}>
            scratchpad
          </button>
          <button className={styles.linkBtn} onClick={() => setChatOpen((v) => !v)}>
            chat
            {chatUnread > 0 && <span className={styles.unread}>{chatUnread}</span>}
          </button>
          {user && (
            <>
              <button className={styles.linkBtn} onClick={() => setShareOpen(true)}>
                share
              </button>
              <button
                className={styles.linkBtn}
                onClick={async () => {
                  await logout();
                  onLogout();
                }}
              >
                log out @{user.handle}
              </button>
            </>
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
              peers={peerColorsByTile.get(tile) ?? []}
              shake={shakeKey > 0 && shakeTiles?.includes(tile) === true}
              shakeKey={shakeKey}
              onClick={() => toggle(tile)}
            />
          ))}
        </section>
      )}

      {transient && <div className={styles.transient}>{transient}</div>}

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
            <button onClick={submit} disabled={!canSubmit} className={styles.submit}>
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

      {shareOpen && <ShareDialog boardId={boardId} onClose={() => setShareOpen(false)} />}

      <ChatPanel
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        messages={chatMessages}
        onSend={(text) => send({ type: "chat", text })}
      />

      <ScratchpadPanel
        open={scratchpadOpen}
        onClose={() => setScratchpadOpen(false)}
        text={scratchpad.text}
        lockedBy={scratchpad.lockedBy}
        myIdentity={identity}
        onSend={send}
      />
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
  peers,
  shake,
  shakeKey,
  onClick,
}: {
  tile: string;
  selected: boolean;
  peers: Array<{ color: string; name: string }>;
  shake: boolean;
  shakeKey: number;
  onClick: () => void;
}) {
  const textRef = useAutoFitFont<HTMLSpanElement>(tile);
  // Stack one inset box-shadow per peer so multiple co-selectors
  // produce concentric coloured frames. Each ring is 3px wide.
  const frame =
    peers.length > 0
      ? peers
          .map((p, i) => `inset 0 0 0 ${3 + i * 3}px ${p.color}`)
          .join(", ")
      : undefined;
  return (
    <button
      type="button"
      className={`${styles.tile} ${selected ? styles.tileSelected : ""} ${shake ? styles.tileShake : ""}`}
      key={`${tile}-${shake ? shakeKey : 0}`}
      style={frame ? { boxShadow: frame } : undefined}
      title={peers.length > 0 ? peers.map((p) => p.name).join(", ") : undefined}
      onClick={onClick}
    >
      <span ref={textRef} className={styles.tileText}>
        {tile}
      </span>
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
