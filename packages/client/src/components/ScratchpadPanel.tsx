import { useEffect, useRef, useState } from "react";
import type { ClientMessage } from "@connections/shared";
import styles from "./ScratchpadPanel.module.css";

type Props = {
  open: boolean;
  onClose: () => void;
  text: string;
  lockedBy: { name: string; color: string } | null;
  myIdentity: { name: string; color: string };
  onSend: (msg: ClientMessage) => void;
};

/** Shared scratchpad with a single-editor lock. The current text + lock
 *  state is wholly server-driven; this component only sends intent
 *  messages (takeover / edit / release) and renders whatever the server
 *  has broadcast back. */
export function ScratchpadPanel({ open, onClose, text, lockedBy, myIdentity, onSend }: Props) {
  const iHoldLock =
    lockedBy !== null && lockedBy.name === myIdentity.name && lockedBy.color === myIdentity.color;
  const [draft, setDraft] = useState(text);
  const taRef = useRef<HTMLTextAreaElement>(null);

  // Keep the editable draft in sync with the server's text whenever
  // the lock is NOT ours. If we hold the lock, ignore inbound updates
  // (which echo our own edits anyway) so the cursor doesn't jump.
  useEffect(() => {
    if (!iHoldLock) setDraft(text);
  }, [text, iHoldLock]);

  // When we just acquired the lock, focus the textarea.
  useEffect(() => {
    if (iHoldLock && taRef.current) taRef.current.focus();
  }, [iHoldLock]);

  if (!open) return null;

  function onChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    setDraft(e.target.value);
    onSend({ type: "scratchpadEdit", text: e.target.value });
  }

  return (
    <aside className={styles.panel}>
      <header className={styles.header}>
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
              <span style={{ color: lockedBy.color, fontWeight: 600 }}>{lockedBy.name}</span> is
              editing —{" "}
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
  );
}
