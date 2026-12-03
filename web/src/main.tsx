import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DocPage } from "./DocPage";
import { ListPage } from "./ListPage";
import { useRoute } from "./router";
import "./styles.css";

function App() {
  const route = useRoute();
  if (route.name === "list") return <ListPage />;
  if (route.name === "artifact") return <DocPage key={route.id} id={route.id} checkpoint={route.checkpoint} />;
  return <p className="notice">ページが見つかりません。<a href="/">一覧へ</a></p>;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
