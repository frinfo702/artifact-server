import { createExtension } from "@blocknote/core";
import { addRowAfter, goToNextCell, isInTable } from "@tiptap/pm/tables";

/** Tab stays inside a table: past the last cell it adds a row, rather than indenting the table. */
export const TableKeys = createExtension(({ editor }) => {
  const move = (dir: 1 | -1) => () => {
    const view = editor.prosemirrorView;
    if (!isInTable(view.state)) return false;
    if (!goToNextCell(dir)(view.state, view.dispatch) && dir === 1) {
      addRowAfter(view.state, view.dispatch);
      goToNextCell(1)(view.state, view.dispatch);
    }
    return true;
  };
  return { key: "tableKeys", keyboardShortcuts: { Tab: move(1), "Shift-Tab": move(-1) } };
});
