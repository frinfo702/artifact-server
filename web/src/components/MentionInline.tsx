import { createReactInlineContentSpec } from "@blocknote/react";
import { navigate } from "../router";

export const ArtifactMention = createReactInlineContentSpec(
  {
    type: "artifactMention",
    propSchema: {
      artifactId: { default: "" },
      title: { default: "Untitled" },
    },
    content: "none",
  },
  {
    render: (props) => {
      const { artifactId, title } = props.inlineContent.props;
      const label = `@${title || artifactId}`;
      if (artifactId === "agent" || !artifactId) {
        return (
          <span className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 bg-purple-100 text-purple-800 text-[0.9em] font-medium align-baseline">
            {label}
          </span>
        );
      }
      return (
        <a
          href={`/a/${artifactId}`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            navigate(`/a/${artifactId}`);
          }}
          className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 bg-neutral-100 hover:bg-neutral-200 text-neutral-800 text-[0.9em] font-medium cursor-pointer underline decoration-black/20 underline-offset-2 align-baseline transition-colors"
        >
          {label}
        </a>
      );
    },
  },
);
