// Runs inside an artifact page (usercontent host, CSP sandbox => opaque origin).
// Agentation captures annotations; we hand them to the review app via postMessage.
import { Agentation, type Annotation } from "agentation";
import { createRoot } from "react-dom/client";

const parentOrigin = document.currentScript?.dataset.parent;

// Opaque origins throw on localStorage access, and Agentation touches it
// unguarded in a few places. Give it per-page memory storage instead.
function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}
for (const name of ["localStorage", "sessionStorage"] as const) {
  try {
    void window[name].length;
  } catch {
    Object.defineProperty(window, name, { value: memoryStorage(), configurable: true });
  }
}

function send(type: string, annotation: Annotation) {
  if (parentOrigin) window.parent.postMessage({ type, annotation }, parentOrigin);
}

const host = document.createElement("div");
host.id = "artifact-annotate";
document.body.append(host);
createRoot(host).render(
  <Agentation
    copyToClipboard={false}
    onAnnotationAdd={(a) => send("annotation:add", a)}
    onAnnotationUpdate={(a) => send("annotation:update", a)}
    onAnnotationDelete={(a) => send("annotation:delete", a)}
  />,
);
