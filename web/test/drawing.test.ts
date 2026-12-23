import { expect, test } from "bun:test";
import { type Block } from "@artifact/core";
import { BlockNoteEditor } from "@blocknote/core";
import { bnBlocksToTreeInput, coreBlocksToBn } from "../src/components/BlockEditor";
import { schema } from "../src/components/schema";

test("a drawing keeps its image props through the editor", () => {
  const props = {
    url: "/api/blobs/a",
    drawing: "/api/blobs/b",
    caption: "c",
    name: "n",
    previewWidth: 400,
    view: "captioned",
    href: "https://example.com",
    darkUrl: "/api/blobs/d",
    textAlignment: "right",
  };
  const blocks = [
    { id: "blk_1", type: "image", props, content: [], parent_id: null, sort_key: "a0" },
  ] as unknown as Block[];
  const editor = BlockNoteEditor.create({ schema, initialContent: coreBlocksToBn(blocks) });
  expect(editor.document[0].type).toBe("drawing");
  const [out] = bnBlocksToTreeInput(editor.document as never);
  expect(out.type).toBe("image");
  expect(out.props).toMatchObject(props);
});
