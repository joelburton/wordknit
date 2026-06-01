import { useEffect, useState } from "react";
import type { PublicUser } from "@connections/shared";
import { getMe } from "./api";
import { HomePage } from "./components/HomePage";
import { LandingPage } from "./components/LandingPage";
import { PuzzleView } from "./components/PuzzleView";
import { useRoute } from "./routing";

type AuthState =
  | { kind: "loading" }
  | { kind: "anon" }
  | { kind: "authed"; user: PublicUser };

export function App() {
  const route = useRoute();
  const [auth, setAuth] = useState<AuthState>({ kind: "loading" });

  useEffect(() => {
    getMe()
      .then((user) => setAuth(user ? { kind: "authed", user } : { kind: "anon" }))
      .catch(() => setAuth({ kind: "anon" }));
  }, []);

  // Board page is public — anyone with the URL can play, authed or not.
  if (route.kind === "board") {
    return (
      <PuzzleView
        boardId={route.id}
        user={auth.kind === "authed" ? auth.user : null}
        onLogout={() => setAuth({ kind: "anon" })}
      />
    );
  }

  if (auth.kind === "loading") {
    return <main style={{ padding: "2rem", textAlign: "center", color: "#666" }}>loading…</main>;
  }

  if (route.kind === "home") {
    if (auth.kind === "anon") {
      return <LandingPage onAuthed={(user) => setAuth({ kind: "authed", user })} />;
    }
    return <HomePage user={auth.user} onLogout={() => setAuth({ kind: "anon" })} />;
  }

  return (
    <main style={{ padding: "2rem", textAlign: "center" }}>
      <h1>404</h1>
      <p>
        <a href="/">go home</a>
      </p>
    </main>
  );
}
