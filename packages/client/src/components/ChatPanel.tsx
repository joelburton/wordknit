import { useEffect, useRef, useState } from "react";
import { Rnd } from "react-rnd";
import type { ChatMessage } from "@connections/shared";
import { useDraggablePanel, type Rect } from "../draggablePanel";
import { linkify } from "../linkify";
import styles from "./ChatPanel.module.css";

type Props = {
  open: boolean;
  onClose: () => void;
  messages: ChatMessage[];
  onSend: (text: string) => void;
};

const PANEL_OPTS = {
  storageKey: "connections.chatRect",
  minWidth: 240,
  minHeight: 200,
  viewportPad: 8,
  defaultRect(): Rect {
    const w = Math.min(340, window.innerWidth - 16);
    const h = Math.min(460, window.innerHeight - 60);
    return {
      x: Math.max(8, window.innerWidth - w - 8),
      y: 44,
      width: w,
      height: h,
    };
  },
};

/** Draggable + resizable chat panel. Position/size persist in
 *  localStorage (`connections.chatRect`); re-clamped against the
 *  current viewport on mount + on window resize so it can't end up
 *  off-screen. */
export function ChatPanel({ open, onClose, messages, onSend }: Props) {
  const [draft, setDraft] = useState("");
  const { rect, onDragStop, onResizeStop } = useDraggablePanel(PANEL_OPTS);
  const inputRef = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // Auto-scroll to newest, but only if the reader was at the bottom.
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
    <Rnd
      className={styles.rnd}
      size={{ width: rect.width, height: rect.height }}
      position={{ x: rect.x, y: rect.y }}
      minWidth={PANEL_OPTS.minWidth}
      minHeight={PANEL_OPTS.minHeight}
      bounds="window"
      dragHandleClassName={styles.dragHandle}
      onDragStop={(_e, d) => onDragStop(d.x, d.y)}
      onResizeStop={(_e, _dir, refEl, _delta, pos) =>
        onResizeStop(pos.x, pos.y, refEl.offsetWidth, refEl.offsetHeight)
      }
    >
      <aside className={styles.panel} aria-label="Chat">
        <header className={`${styles.header} ${styles.dragHandle}`}>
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
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="say something…"
          />
          <button type="submit" disabled={!draft.trim()}>
            Send
          </button>
        </form>
      </aside>
    </Rnd>
  );
}
