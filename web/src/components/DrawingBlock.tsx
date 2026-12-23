import { createReactBlockSpec } from "@blocknote/react";
import type { DrawHandle, Stroke } from "drawesome";
import { PencilLine } from "lucide-react";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../api";
import { ImageBlock } from "./ImageBlock";

// A drawing embedded in the page. In core it is an image block (url = the PNG, so read views,
// Markdown and agents see a picture) plus `drawing`: the URL of its strokes, which is what
// makes it editable again.

// Strokes are stored in board units, so every screen draws on the same board, scaled to fit.
const BOARD = { w: 720, h: 480 };
/** `drawing` before the first stroke is saved. */
const NEW = "new";

const Draw = lazy(async () => {
  const [mod] = await Promise.all([import("drawesome"), import("drawesome/styles.css")]);
  return { default: mod.Draw };
});

// A tenth of a board unit is invisible, and full floats more than double the saved file.
const round = (n: number, per: number) => Math.round(n * per) / per;
const compact = (strokes: Stroke[]) =>
  strokes.map((s) => ({
    ...s,
    points: s.points.map(([x, y, p]) => [round(x, 10), round(y, 10), round(p, 100)]),
  }));

interface CanvasProps {
  blockId: string;
  url: string;
  drawing: string;
  onSave: (props: { url: string; drawing: string }) => void;
}

function Canvas({ blockId, url, drawing, onSave }: CanvasProps) {
  const draw = useRef<DrawHandle>(null);
  const mounted = useRef(true);
  // Read now: by the time a late save finishes, the address is another page's.
  const [[, route, key]] = useState(() => location.pathname.match(/^\/(a|s)\/([^/]+)/) ?? []);
  const share = route === "s" ? key : undefined;
  // Until asked to draw, this is only the picture: no toolbar, library or strokes to load.
  const [open, setOpen] = useState(false);
  const [initial, setInitial] = useState<Stroke[]>();
  const [error, setError] = useState("");
  // The strokes URL the canvas already shows, and the strokes that came from it.
  const shown = useRef(NEW);
  const loaded = useRef<Stroke[]>([]);
  const timer = useRef(0);
  const edited = useRef(false);
  const uploads = useRef(Promise.resolve());
  // The bar has to fit on a phone's much smaller board.
  const [narrow] = useState(() => matchMedia("(max-width: 640px)").matches);

  // First load, and later another editor's save. ponytail: last save wins, no stroke merging.
  useEffect(() => {
    if (!open) return;
    if (drawing === shown.current) {
      setInitial((s) => s ?? []);
      return;
    }
    // Editor undo can take a drawing back to before its first save: that is an empty board.
    if (drawing === NEW) {
      window.clearTimeout(timer.current);
      timer.current = 0;
      shown.current = NEW;
      loaded.current = [];
      draw.current?.setStrokes(loaded.current);
      return;
    }
    let stale = false;
    fetch(drawing)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((saved: Stroke[]) => {
        if (stale) return;
        // drawesome numbers new strokes from 1 on every page load: move saved ids out of the way.
        const strokes = saved.map((s, i) => ({ ...s, id: -i - 1 }));
        shown.current = drawing;
        loaded.current = strokes;
        if (draw.current) draw.current.setStrokes(strokes);
        else setInitial(strokes);
      })
      .catch((e) => !stale && setError(`Drawing failed to load (${e.message})`));
    return () => {
      stale = true;
    };
  }, [drawing, open]);

  // Closing the tab drops a save that is waiting, uploading or failed: ask first.
  const unsaved = useRef(0);
  const failed = useRef(false);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (timer.current || unsaved.current || failed.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    // Keeps guarding after the block is gone, until the last save settles.
    return () => void uploads.current.then(() => window.removeEventListener("beforeunload", warn));
  }, []);

  const save = () => {
    window.clearTimeout(timer.current);
    timer.current = 0;
    const canvas = draw.current;
    if (!canvas) return;
    const json = JSON.stringify(compact(canvas.getStrokes()));
    const png = canvas.toPng(2);
    unsaved.current++;
    const write = async () => {
      const upload = (body: BlobPart, name: string, type: string) =>
        api.uploadBlob(new File([body], name, { type }), share);
      const [url, strokes] = await Promise.all([
        png.then((b) => upload(b, "drawing.png", "image/png")),
        upload(json, "drawing.json", "application/json"),
      ]);
      shown.current = strokes;
      const props = { url, drawing: strokes };
      if (mounted.current) onSave(props);
      else if (key) await api.setBlockProps(key, blockId, props, share);
    };
    uploads.current = uploads.current
      .then(async () => {
        for (;;) {
          try {
            await write();
            failed.current = false;
            setError("");
            return;
          } catch (e) {
            failed.current = true;
            const message = `Drawing not saved (${(e as Error).message})`;
            setError(message);
            // Once the page is left there is nowhere to show the error: ask instead.
            if (mounted.current || !confirm(`${message}. Retry?`)) return;
          }
        }
      })
      .finally(() => unsaved.current--);
  };
  const latestSave = useRef(save);
  latestSave.current = save;
  // Leaving the page inside the debounce still saves (a layout cleanup: the canvas is still there).
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current || failed.current) latestSave.current();
    };
  }, []);

  const changed = (strokes: Stroke[]) => {
    // Also fires on mount and after a load: neither is an edit.
    if (
      strokes === loaded.current ||
      (!strokes.length && !loaded.current.length && !edited.current)
    )
      return;
    edited.current = true;
    loaded.current = [];
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => latestSave.current(), 800);
  };

  const picture = url ? <img src={url} alt="Drawing" loading="lazy" /> : null;
  return (
    <>
      <div className="artifact-drawing-board" style={{ aspectRatio: `${BOARD.w} / ${BOARD.h}` }}>
        {initial ? (
          <Suspense fallback={picture}>
            <Draw
              ref={draw}
              board={BOARD}
              initialStrokes={initial}
              onChange={changed}
              // Its shortcuts listen on the window, so typing in the page would switch pens.
              shortcuts={false}
              tools={narrow ? ["pen", "marker"] : undefined}
              controls={
                narrow
                  ? { undo: false, clear: false, size: false, opacity: false, custom: false }
                  : undefined
              }
              inset={narrow ? 8 : 16}
            />
          </Suspense>
        ) : (
          picture
        )}
        {!open && (
          <button
            type="button"
            className="artifact-drawing-open"
            aria-label="Edit drawing"
            title="Edit drawing"
            onClick={() => setOpen(true)}
          >
            <PencilLine size={18} strokeWidth={1.75} aria-hidden />
          </button>
        )}
      </div>
      {error && (
        <div role="alert" className="text-xs text-red-600">
          {error}
        </div>
      )}
    </>
  );
}

export const DrawingBlock = createReactBlockSpec(
  {
    type: "drawing",
    // Every image prop too: one missing here would be erased by the next edit anywhere.
    propSchema: { ...ImageBlock().config.propSchema, drawing: { default: NEW } },
    content: "none",
  },
  {
    render: ({ block, editor }) => (
      <div className="artifact-drawing" contentEditable={false}>
        {editor.isEditable ? (
          <Canvas
            blockId={block.id}
            url={block.props.url}
            drawing={block.props.drawing}
            onSave={(props) =>
              editor.getBlock(block.id) && editor.updateBlock(block.id, { props } as never)
            }
          />
        ) : (
          block.props.url && <img src={block.props.url} alt={block.props.caption || "Drawing"} />
        )}
        {block.props.caption && (
          <div className="artifact-drawing-caption">{block.props.caption}</div>
        )}
      </div>
    ),
  },
);
