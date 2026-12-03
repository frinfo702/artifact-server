// Tiny History-API router: real paths (/a/<id>/v/<n>) that the Worker's
// SPA fallback serves, no library.
import { useEffect, useState } from "react";

export type Route =
  | { name: "list" }
  | { name: "artifact"; id: string; checkpoint?: number }
  | { name: "missing" };

export function parse(path: string): Route {
  if (path === "/") return { name: "list" };
  const m = /^\/a\/([A-Za-z0-9_-]+)(?:\/v\/(\d+))?\/?$/.exec(path);
  if (m) return { name: "artifact", id: m[1], checkpoint: m[2] ? Number(m[2]) : undefined };
  return { name: "missing" };
}

export function navigate(to: string, { replace = false } = {}) {
  if (replace) history.replaceState(null, "", to);
  else history.pushState(null, "", to);
  dispatchEvent(new PopStateEvent("popstate"));
}

export function useRoute(): Route {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const onPop = () => setPath(location.pathname);
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  return parse(path);
}

// Plain left-clicks on <a href> go through navigate(); modified clicks keep
// browser behaviour (new tab etc.).
export function onLinkClick(e: React.MouseEvent<HTMLAnchorElement>) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(e.currentTarget.getAttribute("href") ?? "/");
}
