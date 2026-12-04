import { createStyleSpec } from "@blocknote/core";

// <kbd>, <sub>, <sup> as text styles. kbd looks like a raised key (styles.css).
const tagStyle = (type: "kbd" | "sub" | "sup") =>
  createStyleSpec(
    { type, propSchema: "boolean" },
    {
      render: () => {
        const dom = document.createElement(type);
        return { dom, contentDOM: dom };
      },
      parse: (el) => (el.tagName === type.toUpperCase() ? true : undefined),
    },
  );

export const Kbd = tagStyle("kbd");
export const Sub = tagStyle("sub");
export const Sup = tagStyle("sup");
