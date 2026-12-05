import { CALLOUT_KINDS } from "@artifact/core";
import { createReactBlockSpec } from "@blocknote/react";
import { Info, Lightbulb, MessageSquareWarning, OctagonAlert, TriangleAlert } from "lucide-react";

// GFM alerts (> [!NOTE] …). The tinted panel itself is CSS on the parent .bn-block
// (styles.css) so nested child blocks sit inside it too.
const KINDS = {
  note: { label: "Note", icon: Info },
  tip: { label: "Tip", icon: Lightbulb },
  important: { label: "Important", icon: MessageSquareWarning },
  warning: { label: "Warning", icon: TriangleAlert },
  caution: { label: "Caution", icon: OctagonAlert },
} as const;

export const Callout = createReactBlockSpec(
  {
    type: "callout",
    propSchema: {
      kind: { default: "note", values: [...CALLOUT_KINDS] },
    },
    content: "inline",
  },
  {
    render: ({ block, editor, contentRef }) => {
      const { label, icon: Icon } = KINDS[block.props.kind as keyof typeof KINDS] ?? KINDS.note;
      return (
        <div className="artifact-callout" role="note">
          <Icon className="artifact-callout-icon" size={16} strokeWidth={1.75} aria-hidden />
          <div className="artifact-callout-label" contentEditable={false}>
            {editor.isEditable ? (
              // Native select dressed as the label: the kind is chosen where it's shown.
              <select
                aria-label="Alert kind"
                value={block.props.kind}
                onChange={(e) =>
                  editor.updateBlock(block, {
                    props: { kind: e.target.value as typeof block.props.kind },
                  })
                }
              >
                {CALLOUT_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {KINDS[k].label}
                  </option>
                ))}
              </select>
            ) : (
              label
            )}
          </div>
          <div className="artifact-callout-text" ref={contentRef} />
        </div>
      );
    },
  },
);
