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
      const isAgent = artifactId === "agent";
      return (
        <span
          role="button"
          tabIndex={0}
          onClick={(e) => {
            if (!isAgent && artifactId) {
              e.preventDefault();
              e.stopPropagation();
              navigate(`/a/${artifactId}`);
            }
          }}
          className={
            isAgent
              ? "inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 bg-purple-100 text-purple-800 text-[0.9em] font-medium align-baseline"
              : "inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 bg-neutral-100 hover:bg-neutral-200 text-neutral-800 text-[0.9em] font-medium cursor-pointer underline decoration-black/20 underline-offset-2 align-baseline transition-colors"
          }
        >
          @{title || artifactId}
        </span>
      );
    },
  },
);
