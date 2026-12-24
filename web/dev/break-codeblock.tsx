import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { BlockEditor } from "../src/components/BlockEditor";
import "../src/styles.css";
import { FIXTURES, type FixtureName } from "./codeblock-fixtures";

const LABELS: Record<FixtureName, string> = {
  demo: "Demo data",
  worst: "Worst case",
  empty: "Empty",
  one: "One",
  many: "300 blocks",
  diagrams: "Diagrams",
};

function readParams() {
  const q = new URLSearchParams(location.search);
  const data = (q.get("data") ?? "demo") as FixtureName;
  return { data: data in FIXTURES ? data : "demo", edit: q.get("edit") === "1" };
}

function Harness() {
  const [{ data, edit }, setState] = useState(readParams);
  const set = (next: { data: FixtureName; edit: boolean }) => {
    const url = new URL(location.href);
    url.searchParams.set("data", next.data);
    if (next.edit) url.searchParams.set("edit", "1");
    else url.searchParams.delete("edit");
    history.replaceState(null, "", url);
    setState(next);
  };
  const f = FIXTURES[data];

  return (
    <>
      {/* Same column DocPage uses */}
      {/* pb-28 so the last block can scroll clear of the fixed toggle */}
      <div className="mx-auto flex max-w-6xl gap-10 px-12 sm:px-14 pt-12 pb-28">
        <main className="mx-auto w-full max-w-[720px]">
          <h1 className="mb-6 text-3xl font-semibold tracking-tight text-neutral-900">
            Code block — {LABELS[data]}
          </h1>
          <BlockEditor
            key={`${data}:${edit}`}
            docKey={`${data}:${edit}`}
            initialBlocks={f}
            editable={edit}
            canComment={false}
            peers={[]}
            highlightedBlockId={null}
            onTreeChange={() => {}}
            onCursorBlockChange={() => {}}
            onRequestComment={() => {}}
          />
        </main>
      </div>
      <div
        style={{
          position: "fixed",
          bottom: 16,
          left: "50%",
          transform: "translateX(-50%)",
          zIndex: 50,
          display: "flex",
          gap: 2,
          padding: 3,
          borderRadius: 10,
          background: "#e5e5e5",
          font: "12px -apple-system, BlinkMacSystemFont, sans-serif",
        }}
      >
        {(Object.keys(FIXTURES) as FixtureName[]).map((name) => (
          <button
            type="button"
            key={name}
            onClick={() => set({ data: name, edit })}
            style={{
              border: 0,
              borderRadius: 7,
              padding: "5px 10px",
              cursor: "pointer",
              background: name === data ? "#fff" : "transparent",
              color: name === data ? "#111" : "#555",
              boxShadow: name === data ? "0 1px 2px rgba(0,0,0,.12)" : "none",
            }}
          >
            {LABELS[name]}
          </button>
        ))}
        <label
          style={{ display: "flex", alignItems: "center", gap: 4, padding: "0 8px", color: "#555" }}
        >
          <input
            type="checkbox"
            checked={edit}
            onChange={(e) => set({ data, edit: e.target.checked })}
          />
          Editable
        </label>
      </div>
    </>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
