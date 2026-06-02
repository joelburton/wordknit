import { useEffect, useRef, useState } from "react";
import { HttpError, shareBoard } from "../api";
import styles from "./ShareDialog.module.css";

type Props = {
  boardId: string;
  onClose: () => void;
};

type LogLine = { kind: "ok" | "info" | "err"; text: string };

export function ShareDialog({ boardId, onClose }: Props) {
  const [handle, setHandle] = useState("");
  const [pending, setPending] = useState(false);
  const [log, setLog] = useState<LogLine[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function share(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = handle.trim();
    if (!trimmed || pending) return;
    setPending(true);
    try {
      const res = await shareBoard(boardId, trimmed);
      setLog((prev) => [
        ...prev,
        res.alreadyMember
          ? { kind: "info", text: `${res.handle} is already a member` }
          : { kind: "ok", text: `shared with ${res.handle}` },
      ]);
      setHandle("");
    } catch (e) {
      let msg = "share failed";
      if (e instanceof HttpError) {
        if (e.status === 404) msg = "no user with that handle";
        else if (e.status === 400) msg = "that handle doesn't look right";
        else if (e.status === 403) msg = "you're not a member of this board";
      }
      setLog((prev) => [...prev, { kind: "err", text: msg }]);
    } finally {
      setPending(false);
      inputRef.current?.focus();
    }
  }

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <div className={styles.card} onClick={(e) => e.stopPropagation()}>
        <header className={styles.header}>
          <h2>Share this board</h2>
          <button className={styles.close} onClick={onClose} aria-label="close">
            ×
          </button>
        </header>
        <p className={styles.tag}>
          Enter the handle of a Connections user. They'll see this board on
          their home page.
        </p>
        <form onSubmit={share} className={styles.form}>
          <input
            ref={inputRef}
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
            placeholder="handle"
          />
          <button type="submit" disabled={pending || !handle.trim()}>
            {pending ? "..." : "Share"}
          </button>
        </form>
        {log.length > 0 && (
          <ul className={styles.log}>
            {log.map((line, i) => (
              <li key={i} className={styles[line.kind]}>
                {line.text}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
