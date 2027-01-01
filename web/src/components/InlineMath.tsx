import { createReactInlineContentSpec } from "@blocknote/react";
import * as Popover from "@radix-ui/react-popover";
import { useEffect, useRef, useState } from "react";
import { katexNow, loadKatex, renderMathSync } from "./rich-render";

/** KaTeX html for the TeX, re-rendered once KaTeX has loaded. */
function useTex(tex: string) {
  const [katex, setKatex] = useState(katexNow);
  useEffect(() => {
    if (!katex) void loadKatex().then(setKatex);
  }, [katex]);
  return katex ? renderMathSync(katex, tex, false) : {};
}

function MathView({ tex }: { tex: string }) {
  const r = useTex(tex);
  if (!tex) return <span className="artifact-math-empty">TeX</span>;
  // biome-ignore lint/security/noDangerouslySetInnerHtml: KaTeX output, with trust off.
  if (r.html) return <span dangerouslySetInnerHTML={{ __html: r.html }} />;
  return (
    <code className="artifact-math-raw" data-error={r.error ? "" : undefined}>
      {tex}
    </code>
  );
}

function MathEditor({
  tex,
  onCommit,
  onClose,
  cancelled,
}: {
  tex: string;
  onCommit: (tex: string) => void;
  onClose: () => void;
  cancelled: { current: boolean };
}) {
  const [draft, setDraft] = useState(tex);
  // Closing by clicking away keeps the edit; Esc (cancelled) drops it.
  const latest = useRef(draft);
  latest.current = draft;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only on unmount, to commit the last draft.
  useEffect(() => () => void (cancelled.current || onCommit(latest.current.trim())), []);
  const r = useTex(draft);
  return (
    <div className="artifact-math-editor">
      <textarea
        spellCheck={false}
        aria-label="TeX source"
        value={draft}
        rows={Math.min(6, Math.max(draft.split("\n").length, Math.ceil(draft.length / 44)))}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onClose();
          }
        }}
      />
      <div className="artifact-math-editor-foot" role="status">
        {draft.trim() && r.error ? (
          <span className="artifact-math-error">{r.error}</span>
        ) : (
          <span>Enter to apply · Esc to cancel</span>
        )}
      </div>
    </div>
  );
}

export const InlineMath = createReactInlineContentSpec(
  {
    type: "math",
    propSchema: { latex: { default: "" } },
    content: "none",
  },
  {
    render: ({ inlineContent, updateInlineContent, editor }) => {
      const tex = inlineContent.props.latex;
      // A freshly inserted (empty) equation opens its editor straight away.
      const [open, setOpen] = useState(() => editor.isEditable && !tex);
      const cancelled = useRef(false);
      if (!editor.isEditable) {
        return (
          <span className="artifact-math" title={tex}>
            <MathView tex={tex} />
          </span>
        );
      }
      return (
        <Popover.Root
          open={open}
          onOpenChange={(o) => {
            if (o) cancelled.current = false;
            setOpen(o);
          }}
        >
          <Popover.Trigger asChild>
            {/* biome-ignore lint/a11y/useSemanticElements: an inline atom in editable text; a <button> would break the line and the caret. */}
            <span
              className="artifact-math"
              role="button"
              tabIndex={0}
              aria-label={`Equation: ${tex || "empty"}. Edit`}
              data-open={open || undefined}
            >
              <MathView tex={tex} />
            </span>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              className="artifact-math-pop"
              onEscapeKeyDown={() => (cancelled.current = true)}
              side="bottom"
              align="start"
              sideOffset={6}
              collisionPadding={12}
            >
              <MathEditor
                tex={tex}
                cancelled={cancelled}
                onCommit={(latex) =>
                  latex !== tex && updateInlineContent({ type: "math", props: { latex } })
                }
                onClose={() => {
                  setOpen(false);
                  editor.focus();
                }}
              />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      );
    },
  },
);
