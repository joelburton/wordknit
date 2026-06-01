import { useEffect, useState } from "react";

export type Route = { kind: "home" } | { kind: "board"; id: string } | { kind: "notFound" };

function parse(path: string): Route {
  if (path === "/" || path === "") return { kind: "home" };
  const m = path.match(/^\/b\/([^/]+)\/?$/);
  if (m) return { kind: "board", id: m[1]! };
  return { kind: "notFound" };
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parse(window.location.pathname));
  useEffect(() => {
    const onPop = () => setRoute(parse(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return route;
}

export function navigate(path: string): void {
  window.history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
