import { useEffect, useRef, useState } from "react";
import type { ChatMessage } from "@connections/shared";
import { linkify } from "../linkify";
import styles from "./ChatPanel.module.css";

type Props = {
  open: boolean;
  onClose: () => void;
  messages: ChatMessage[];
  onSend: (text: string) => void;
};

export function ChatPanel({ open, onClose, messages, onSend }: Props) {
  const [draft, setDraft] = useState("");
  const logRef = useRef<HTMLDivElement>(null);

  // Auto-scroll to the newest message whenever the log changes — but
  // only if the user was already at the bottom, so a back-scrolled
  // reader doesn't get yanked.
  useEffect(() => {
    const el = logRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (atBottom) el.scrollTop = el.scrollHeight;
  }, [messages, open]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft("");
  }

  if (!open) return null;

  return (
    <aside className={styles.panel}>
      <header className={styles.header}>
        <h2>Chat</h2>
        <button onClick={onClose} aria-label="close" className={styles.close}>
          ×
        </button>
      </header>
      <div ref={logRef} className={styles.log}>
        {messages.length === 0 ? (
          <p className={styles.empty}>No messages yet. Say hi.</p>
        ) : (
          messages.map((m, i) => (
            <div key={i} className={styles.message}>
              <span className={styles.name} style={{ color: m.color }}>
                {m.name}
              </span>
              <span className={styles.text}>{linkify(m.text)}</span>
            </div>
          ))
        )}
      </div>
      <form onSubmit={submit} className={styles.form}>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="say something…"
          autoFocus
        />
        <button type="submit" disabled={!draft.trim()}>
          Send
        </button>
      </form>
    </aside>
  );
}
