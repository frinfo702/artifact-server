import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

function App() {
  const [health, setHealth] = useState("…");
  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((j: { ok: boolean }) => setHealth(j.ok ? "ok" : "ng"))
      .catch(() => setHealth("unreachable"));
  }, []);
  return (
    <main>
      <h1>Artifacts</h1>
      <p>API: {health}</p>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
