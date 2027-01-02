import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { commentAnchor, findRange } from "../src/components/Comments";

test("Callout comments count only body text in both edit and guest views", () => {
  const { document, CSS, NodeFilter } = new Window();
  Object.assign(globalThis, { document, CSS, NodeFilter });
  try {
    const root = document.createElement("div");
    root.innerHTML = `<div class="bn-block-outer" data-id="a"><div class="bn-block">
      <div class="bn-block-content"><div class="artifact-callout">
        <div class="artifact-callout-label" contenteditable="false"><select>
          <option>Note</option><option>Important</option>
        </select></div>
        <div class="artifact-callout-text">Note Note</div>
      </div></div></div></div>`;
    const body = root.querySelector(".artifact-callout-text")?.firstChild;
    const label = root.querySelector(".artifact-callout-label");
    if (!body || !label) throw new Error("Missing Callout body or label");
    const selection = document.createRange();
    selection.setStart(body, 0);
    selection.setEnd(body, 4);
    const anchor = commentAnchor(root, "a", selection);
    expect(findRange(root, anchor)?.startContainer).toBe(body);
    // Guest view replaces the kind picker with the selected label.
    label.textContent = "Note";
    expect(commentAnchor(root, "a", selection)).toEqual(anchor);
    expect(anchor).toMatchObject({ quote: "Note", start_offset: 0, end_offset: 4 });
    const highlight = findRange(root, anchor);
    expect(highlight?.startContainer).toBe(body);
    expect(highlight?.startOffset).toBe(0);
    expect(highlight?.toString()).toBe("Note");
  } finally {
    for (const key of ["document", "CSS", "NodeFilter"]) Reflect.deleteProperty(globalThis, key);
  }
});
