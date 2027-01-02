import {
  BlockNoteSchema,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs,
} from "@blocknote/core";
import { Callout } from "./CalloutBlock";
import { CodeBlock } from "./CodeBlock";
import { DrawingBlock } from "./DrawingBlock";
import { Footnote, FootnoteRef } from "./Footnotes";
import { ImageBlock } from "./ImageBlock";
import { InlineMath } from "./InlineMath";
import { ArtifactMention } from "./MentionInline";
import { Kbd, Sub, Sup } from "./marks";
import { NumberedListBlock } from "./NumberedList";
import { HeadingBlock, ToggleBlock } from "./ToggleBlock";

export const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    heading: HeadingBlock(),
    callout: Callout(),
    codeBlock: CodeBlock(),
    toggleListItem: ToggleBlock(),
    numberedListItem: NumberedListBlock(),
    image: ImageBlock(),
    footnote: Footnote(),
    drawing: DrawingBlock(),
  },
  inlineContentSpecs: {
    ...defaultInlineContentSpecs,
    artifactMention: ArtifactMention,
    math: InlineMath,
    footnoteRef: FootnoteRef,
  },
  styleSpecs: { ...defaultStyleSpecs, kbd: Kbd, sub: Sub, sup: Sup },
});

export type Editor = typeof schema.BlockNoteEditor;
export type BnBlock = typeof schema.Block;
export type BnPartialBlock = typeof schema.PartialBlock;
