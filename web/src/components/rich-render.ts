// KaTeX and mermaid load only when a doc first shows math or a diagram.

type Katex = typeof import("katex").default;
type Mermaid = typeof import("mermaid").default;

/** The loaded KaTeX, if any: lets math render synchronously once it has loaded. */
export let katexNow: Katex | null = null;
let katexReady: Promise<Katex> | null = null;
export const loadKatex = () =>
  (katexReady ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(
    ([m]) => (katexNow = m.default),
  ));

export async function renderMath(
  tex: string,
  display: boolean,
): Promise<{ html?: string; error?: string }> {
  return renderMathSync(await loadKatex(), tex, display);
}

export function renderMathSync(
  katex: Katex,
  tex: string,
  display: boolean,
): { html?: string; error?: string } {
  try {
    return { html: katex.renderToString(tex, { displayMode: display, throwOnError: true }) };
  } catch (e) {
    return { error: String((e as Error).message).replace(/^KaTeX parse error: /, "") };
  }
}

// Product-tinted base theme: white nodes on neutral lines, one blue accent.
const MERMAID_CONFIG = {
  startOnLoad: false,
  suppressErrorRendering: true,
  securityLevel: "strict",
  theme: "base",
  fontFamily: '"Inter Variable", "Hiragino Sans", system-ui, sans-serif',
  themeVariables: {
    fontSize: "14px",
    primaryColor: "#ffffff",
    primaryBorderColor: "#cfcfca",
    primaryTextColor: "#111111",
    secondaryColor: "#f0f0ed",
    tertiaryColor: "#fdfdfc",
    lineColor: "#8c8c87",
    textColor: "#111111",
    edgeLabelBackground: "#fdfdfc",
    actorBkg: "#ffffff",
    actorBorder: "#cfcfca",
    actorTextColor: "#111111",
    signalColor: "#55554f",
    signalTextColor: "#111111",
    activationBorderColor: "#3165c4",
    activationBkgColor: "#e8eefa",
    noteBkgColor: "#e8eefa",
    noteBorderColor: "#3165c4",
    noteTextColor: "#111111",
  },
} as const;

let mermaidReady: Promise<Mermaid> | null = null;
const loadMermaid = () =>
  (mermaidReady ??= import("mermaid").then(({ default: m }) => {
    m.initialize(MERMAID_CONFIG as Parameters<Mermaid["initialize"]>[0]);
    return m;
  }));

let seq = 0;
export async function renderMermaid(source: string): Promise<{ svg?: string; error?: string }> {
  const m = await loadMermaid();
  const id = `mmd-${++seq}`;
  try {
    return { svg: (await m.render(id, source)).svg };
  } catch (e) {
    // First line of the parse error ("Parse error on line 3:"), plus what it expected.
    const lines = String(e instanceof Error ? e.message : e)
      .split("\n")
      .filter(Boolean);
    return {
      error: [lines[0], lines.find((l) => l.startsWith("Expecting"))].filter(Boolean).join(" "),
    };
  } finally {
    // mermaid leaves its scratch element behind when a render throws
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
  }
}
