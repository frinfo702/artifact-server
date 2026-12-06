import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DocPage } from "./DocPage";
import { ListPage } from "./ListPage";
import { useRoute } from "./router";
import "./styles.css";

function App() {
  const route = useRoute();
  if (route.name === "list") return <ListPage />;
  if (route.name === "artifact") {
    return (
      <DocPage
        key={`${route.id}:${route.checkpoint ?? "live"}`}
        id={route.id}
        checkpoint={route.checkpoint}
      />
    );
  }
  if (route.name === "share") {
    return <DocPage key={`share:${route.token}`} shareToken={route.token} />;
  }
  return (
    <p className="py-24 text-center text-sm text-neutral-500">
      Page not found.{" "}
      <a href="/" className="underline">
        Back to list
      </a>
    </p>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
