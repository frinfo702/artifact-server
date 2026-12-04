// Tiny History-API router: / , /a/<id> , /a/<id>/v/<checkpoint_id> , /s/<share_token>
import { useEffect, useState } from "react";

export type Route =
  | { name: "list" }
  | { name: "artifact"; id: string; checkpoint?: string }
  | { name: "share"; token: string }
  | { name: "missing" };

export function parse(path: string): Route {
  if (path === "/") return { name: "list" };
  const art = /^\/a\/([A-Za-z0-9_-]+)(?:\/v\/([A-Za-z0-9_-]+))?\/?$/.exec(path);
  if (art) return { name: "artifact", id: art[1], checkpoint: art[2] || undefined };
  const share = /^\/s\/([A-Za-z0-9_-]+)\/?$/.exec(path);
  if (share) return { name: "share", token: share[1] };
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

export function onLinkClick(e: React.MouseEvent<HTMLAnchorElement>) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  navigate(e.currentTarget.getAttribute("href") ?? "/");
}
