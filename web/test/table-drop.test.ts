import { expect, test } from "bun:test";
import { TableDrop } from "../src/components/TableDrop";

const drag = { draggedCellOrientation: "row", originalIndex: 1, mousePos: 0 };

function mount(draggingState?: object) {
  const editor = { getExtension: () => ({ store: { state: { draggingState } } }) };
  const dom = new EventTarget();
  const root = new EventTarget();
  const { signal } = new AbortController();
  TableDrop()({ editor } as never).mount?.({ dom, root, signal } as never);
  return { dom, root };
}

/** Whether a drop on the editor is kept from the document, where BlockNote moves the row. */
function stopped(synthetic: boolean, draggingState?: object) {
  const drop = Object.assign(new Event("drop", { bubbles: true }), { synthetic });
  let stops = 0;
  drop.stopPropagation = () => stops++;
  mount(draggingState).dom.dispatchEvent(drop);
  return stops === 1;
}

test("only the re-sent drop of a table drag is stopped", () => {
  expect(stopped(true, drag)).toBe(true);
  expect(stopped(false, drag)).toBe(false);
  expect(stopped(true)).toBe(false); // a block dragged by the side menu needs it
});

test("a table drag may enter any element, other drags are left alone", () => {
  const accepted = (draggingState?: object) =>
    !mount(draggingState).root.dispatchEvent(new Event("dragenter", { cancelable: true }));
  expect(accepted(drag)).toBe(true);
  expect(accepted()).toBe(false);
});
