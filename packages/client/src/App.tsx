import { HomePage } from "./components/HomePage";
import { PuzzleView } from "./components/PuzzleView";
import { useRoute } from "./routing";

export function App() {
  const route = useRoute();
  if (route.kind === "home") return <HomePage />;
  if (route.kind === "board") return <PuzzleView boardId={route.id} />;
  return (
    <main style={{ padding: "2rem", textAlign: "center" }}>
      <h1>404</h1>
      <p>
        <a href="/">go home</a>
      </p>
    </main>
  );
}
