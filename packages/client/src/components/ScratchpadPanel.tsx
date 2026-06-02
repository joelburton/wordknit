import { useEffect, useRef, useState } from "react";
import { Rnd } from "react-rnd";
import type { ClientMessage } from "@connections/shared";
import { useDraggablePanel, type Rect } from "../draggablePanel";
import styles from "./ScratchpadPanel.module.css";

type Props = {
  open: boolean;
  onClose: () => void;
  text: string;
  lockedBy: { name: string; color: string } | null;
  myIdentity: { name: string; color: string };
  onSend: (msg: ClientMessage) => void;
};

const PANEL_OPTS = {
  storageKey: "connections.scratchpadRect",
  minWidth: 240,
  minHeight: 160,
  viewportPad: 8,
  defaultRect(): Rect {
    const w = Math.min(340, window.innerWidth - 16);
    const h = Math.min(320, window.innerHeight - 60);
    return { x: 8, y: 44, width: w, height: h };
  },
};

/** Shared scratchpad with a single-editor lock. Draggable + resizable;
 *  rect persists in localStorage. */
export function ScratchpadPanel({ open, onClose, text, lockedBy, myIdentity, onSend }: Props) {
  const iHoldLock =
    lockedBy !== null && lockedBy.name === myIdentity.name && lockedBy.color === myIdentity.color;
  const [draft, setDraft] = useState(text);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const { rect, onDragStop, onResizeStop } = useDraggablePanel(PANEL_OPTS);

  useEffect(() => {
    if (!iHoldLock) setDraft(text);
  }, [text, iHoldLock]);

  useEffect(() => {
    if (open && iHoldLock && taRef.current) taRef.current.focus();
  }, [open, iHoldLock]);

  function onChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setDraft(e.target.value);
    onSend({ type: "scratchpadEdit", text: e.target.value });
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
      <aside className={styles.panel} aria-label="Scratchpad">
        <header className={`${styles.header} ${styles.dragHandle}`}>
          <h2>Scratchpad</h2>
          <button onClick={onClose} aria-label="close" className={styles.close}>
            ×
          </button>
        </header>
        <div className={styles.status}>
          {lockedBy ? (
            iHoldLock ? (
              <>
                you're editing —{" "}
                <button
                  className={styles.linkBtn}
                  onClick={() => onSend({ type: "scratchpadRelease" })}
                >
                  release
                </button>
              </>
            ) : (
              <>
                <span style={{ color: lockedBy.color, fontWeight: 600 }}>{lockedBy.name}</span>{" "}
                is editing —{" "}
                <button
                  className={styles.linkBtn}
                  onClick={() => onSend({ type: "scratchpadTakeover" })}
                >
                  take over
                </button>
              </>
            )
          ) : (
            <button
              className={styles.linkBtn}
              onClick={() => onSend({ type: "scratchpadTakeover" })}
            >
              claim to edit
            </button>
          )}
        </div>
        {iHoldLock ? (
          <textarea
            ref={taRef}
            className={styles.editor}
            value={draft}
            onChange={onChange}
            placeholder="theories, anagrams, etc."
            maxLength={10000}
          />
        ) : (
          <div className={styles.readonly}>
            {text || <span className={styles.empty}>empty</span>}
          </div>
        )}
      </aside>
    </Rnd>
  );
}
