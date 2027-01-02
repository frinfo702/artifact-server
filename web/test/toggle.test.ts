import { expect, test } from "bun:test";
import { BlockNoteEditor, BlockNoteSchema, defaultBlockSpecs } from "@blocknote/core";
import { Window } from "happy-dom";
import { HeadingBlock, ToggleBlock, ToggleKeys } from "../src/components/ToggleBlock";

for (const type of ["toggleListItem", "heading"] as const) {
  for (const open of [false, true]) {
    test(`Enter at the end of ${open ? "open" : "closed"} ${type} preserves children`, async () => {
      const window = new Window();
      const { document, CSS, Node, HTMLElement, MutationObserver, getComputedStyle } = window;
      const globals = {
        window,
        document,
        CSS,
        Node,
        HTMLElement,
        MutationObserver,
        getComputedStyle,
      };
      Object.assign(globalThis, globals);
      try {
        const editor = BlockNoteEditor.create({
          schema: BlockNoteSchema.create({
            blockSpecs: {
              ...defaultBlockSpecs,
              heading: HeadingBlock(),
              toggleListItem: ToggleBlock(),
            },
          }),
          extensions: [ToggleKeys()],
          initialContent: [
            {
              id: "title",
              type,
              props: type === "heading" ? { isToggleable: true } : {},
              content: "Title",
              children: [{ id: "child", content: "Body" }],
            },
          ],
        });
        editor.mount(document.body);
        await new Promise<void>((resolve) => editor._tiptapEditor.once("create", () => resolve()));
        const dom = editor.domElement;
        const button = dom?.querySelector<HTMLButtonElement>(".bn-toggle-button");
        if (!dom || !button) throw new Error("Missing toggle button");
        expect(button.querySelector("svg")?.getAttribute("stroke")).toBe("currentColor");
        if (open) button.click();
        editor.setTextCursorPosition("title", "end");
        dom.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", keyCode: 13 }));
        const [title, next] = editor.document;
        const line = editor.getTextCursorPosition().block;
        expect(line.type).toBe(open || type === "heading" ? "paragraph" : "toggleListItem");
        expect(title.children.map((b) => b.id)).toEqual(open ? [line.id, "child"] : ["child"]);
        if (!open) expect(next.id).toBe(line.id);
        editor.unmount();
      } finally {
        for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
      }
    });
  }
}
