import { useState } from "react";
import type { PublicUser } from "@connections/shared";
import { HttpError, login, register } from "../api";
import styles from "./LandingPage.module.css";

type Tab = "login" | "register";
type Props = { onAuthed: (user: PublicUser) => void };

export function LandingPage({ onAuthed }: Props) {
  const [tab, setTab] = useState<Tab>("login");
  return (
    <main className={styles.page}>
      <h1>Connections</h1>
      <p className={styles.tag}>collaborative NYT Connections player</p>
      <div className={styles.tabs}>
        <button
          className={tab === "login" ? styles.tabActive : styles.tab}
          onClick={() => setTab("login")}
        >
          Log in
        </button>
        <button
          className={tab === "register" ? styles.tabActive : styles.tab}
          onClick={() => setTab("register")}
        >
          Sign up
        </button>
      </div>
      {tab === "login" ? (
        <LoginForm onAuthed={onAuthed} />
      ) : (
        <RegisterForm onAuthed={onAuthed} />
      )}
      <p className={styles.invite}>
        Connections is invite-only. Ask a friend for a code, or wait for one to
        invite you to a game. If a friend sent you a board URL, just open it
        — you don't need an account to play.
      </p>
    </main>
  );
}

function LoginForm({ onAuthed }: Props) {
  const [handle, setHandle] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setPending(true);
    try {
      const user = await login(handle, password);
      onAuthed(user);
    } catch (e) {
      setErr(e instanceof HttpError && e.status === 401 ? "wrong handle or password" : (e as Error).message);
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className={styles.form}>
      <label>
        Handle
        <input value={handle} onChange={(e) => setHandle(e.target.value)} autoFocus />
      </label>
      <label>
        Password
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <button type="submit" disabled={pending || !handle || !password}>
        {pending ? "..." : "Log in"}
      </button>
      {err && <p className={styles.err}>{err}</p>}
    </form>
  );
}

function RegisterForm({ onAuthed }: Props) {
  const [handle, setHandle] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setPending(true);
    try {
      const user = await register(handle, password, inviteCode);
      onAuthed(user);
    } catch (e) {
      if (e instanceof HttpError) {
        if (e.status === 409) setErr("that handle is taken");
        else if (e.status === 400) setErr(humanRegisterError(e.message));
        else setErr(e.message);
      } else {
        setErr((e as Error).message);
      }
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className={styles.form}>
      <label>
        Handle
        <input value={handle} onChange={(e) => setHandle(e.target.value)} autoFocus />
        <span className={styles.hint}>2–24 chars; letters, digits, _ . -</span>
      </label>
      <label>
        Password
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <span className={styles.hint}>6+ characters</span>
      </label>
      <label>
        Invite code
        <input value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} />
      </label>
      <button type="submit" disabled={pending || !handle || !password || !inviteCode}>
        {pending ? "..." : "Sign up"}
      </button>
      {err && <p className={styles.err}>{err}</p>}
    </form>
  );
}

function humanRegisterError(raw: string): string {
  try {
    const body = JSON.parse(raw) as { error?: string };
    switch (body.error) {
      case "bad-handle":
        return "handle must be 2–24 chars: letters, digits, _ . -";
      case "bad-password":
        return "password must be at least 6 characters";
      case "bad-invite-code":
        return "invite code not recognized";
      default:
        return body.error ?? raw;
    }
  } catch {
    return raw;
  }
}
