import "@blocknote/core/fonts/inter.css";
import "@blocknote/shadcn/style.css";

import {
  FormattingToolbarExtension,
  filterSuggestionItems,
  SideMenuExtension,
  SuggestionMenu,
  TableHandlesExtension,
} from "@blocknote/core/extensions";
import {
  AddButton,
  BasicTextStyleButton,
  BlockTypeSelect,
  ColorStyleButton,
  type Components,
  CreateLinkButton,
  DeleteButton,
  DragHandleMenu,
  ExtendButton,
  type ExtendButtonProps,
  FormattingToolbar,
  FormattingToolbarController,
  SideMenu,
  SideMenuController,
  SuggestionMenuController,
  TableCellButton,
  type TableCellButtonProps,
  TableHandle,
  type TableHandleMenuProps,
  type TableHandleProps,
  TableHandlesController,
  useBlockNoteEditor,
  useComponentsContext,
  useCreateBlockNote,
  useEditorState,
  useExtension,
  useExtensionState,
} from "@blocknote/react";
import { BlockNoteView, ShadCNDefaultComponents } from "@blocknote/shadcn";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import {
  type Block as CoreBlock,
  type BlockContent,
  type CommentAnchor,
  type InlineNode,
  type Reaction,
  type TableContent,
  type TextStyles,
  type TreeInputNode,
  blocksToTree,
  type BlockTreeNode,
  isTableContent,
  normalizeBlockProps,
} from "@artifact/core";
import {
  Bot,
  ChevronDown,
  Eraser,
  FileText,
  GripVertical,
  MessageSquarePlus,
  Palette,
  Plus,
  SmilePlus,
} from "lucide-react";
import { type FC, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { PeerPresence } from "../sync-client";
import { collectFootnotes, setFootnoteNotes } from "./Footnotes";
import { MarkdownInputRules, markdownPasteHandler, pasteMarkdown } from "./MarkdownInput";
import { ReactionMenu } from "./Reactions";
import { applyRemoteBlocks } from "./remote";
import { MentionMenu, type MenuItem, SlashMenu, slashItems } from "./SlashMenu";
import { TableDrop } from "./TableDrop";
import { TableKeys } from "./TableKeys";
import { type BnPartialBlock, schema } from "./schema";
import { ToggleKeys } from "./ToggleBlock";

// BlockNote's JSON as the converters below read and write it. Looser than the schema's own
// types: blocks built from core data reach BlockNote through one cast, in coreBlocksToBn.
interface BnInline {
  type: string;
  text?: string;
  href?: string;
  styles?: TextStyles;
  props?: Record<string, unknown>;
  content?: BnInline[];
}
interface BnCell {
  type: "tableCell";
  props?: { textAlignment?: string };
  content?: BnInline[];
}
interface BnTable {
  type: "tableContent";
  columnWidths?: (number | undefined)[];
  headerRows?: number;
  rows?: { cells?: (BnInline[] | BnCell)[] }[];
}
interface BnJson {
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: BnInline[] | BnTable;
  children?: BnJson[];
}

function coreInlineToBn(nodes: InlineNode[]): BnInline[] {
  return nodes.map((n) => {
    if (n.type === "math") return { type: "math", props: { latex: n.latex } };
    if (n.type === "footnoteRef") return { type: "footnoteRef", props: { label: n.label } };
    if (n.type === "artifactMention") {
      return {
        type: "artifactMention",
        props: { artifactId: n.artifactId, title: n.title ?? n.artifactId },
      };
    }
    if (n.type === "link") {
      return {
        type: "link",
        href: n.href,
        content: n.content.map((c) => ({ type: "text", text: c.text, styles: c.styles ?? {} })),
      };
    }
    return { type: "text", text: n.text, styles: n.styles ?? {} };
  });
}

function bnInlineToCore(nodes: BnInline[] | undefined): InlineNode[] {
  if (!Array.isArray(nodes)) return [];
  const out: InlineNode[] = [];
  for (const n of nodes) {
    if (n.type === "artifactMention") {
      out.push({
        type: "artifactMention",
        artifactId: String(n.props?.artifactId ?? ""),
        title: n.props?.title ? String(n.props.title) : undefined,
      });
    } else if (n.type === "link") {
      out.push({
        type: "link",
        href: String(n.href ?? ""),
        content: (Array.isArray(n.content) ? n.content : []).map((c) => ({
          type: "text" as const,
          text: String(c.text ?? ""),
          ...(c.styles && Object.keys(c.styles).length ? { styles: c.styles } : {}),
        })),
      });
    } else if (n.type === "math") {
      out.push({ type: "math", latex: String(n.props?.latex ?? "") });
    } else if (n.type === "footnoteRef") {
      out.push({ type: "footnoteRef", label: String(n.props?.label ?? "") });
    } else if (n.type === "text") {
      out.push({
        type: "text",
        text: String(n.text ?? ""),
        ...(n.styles && Object.keys(n.styles).length ? { styles: n.styles } : {}),
      });
    }
  }
  return out;
}

function coreTreeNodeToBn(node: BlockTreeNode): BnJson {
  const type = node.type;
  let content: BnJson["content"];
  if (isTableContent(node.content)) {
    knownAlign.set(node.id, node.content.columnAlign);
    content = {
      type: "tableContent",
      columnWidths: node.content.columnWidths ?? [],
      headerRows: node.content.headerRows ?? 1,
      rows: node.content.rows.map((r) => ({
        cells: r.cells.map((c, i) => {
          // GFM column alignment lives on each cell in BlockNote.
          const align = (node.content as TableContent).columnAlign?.[i];
          return align
            ? { type: "tableCell", props: { textAlignment: align }, content: coreInlineToBn(c) }
            : coreInlineToBn(c);
        }),
      })),
    };
  } else if (type === "divider" || type === "image" || type === "file") {
    content = undefined;
  } else {
    content = coreInlineToBn(node.content);
  }
  return {
    id: node.id,
    // An image with strokes is the editor's drawing block.
    type: type === "image" && node.props.drawing ? "drawing" : type,
    props: normalizeBlockProps(node.type, node.props),
    ...(content !== undefined ? { content } : {}),
    children: node.children.map(coreTreeNodeToBn),
  };
}

export function coreBlocksToBn(blocks: CoreBlock[]): BnPartialBlock[] {
  const tree = blocksToTree(blocks);
  if (tree.length === 0) {
    return [{ type: "paragraph", content: [] }];
  }
  return tree.map(coreTreeNodeToBn) as BnPartialBlock[];
}

// Last known column alignment per table. BlockNote can't tell an explicit left (`:---`) from none,
// so a column that was explicitly left and is still left in the editor stays explicit.
const knownAlign = new Map<string, TableContent["columnAlign"]>();

/** GFM alignment per column, read from the first row's cells; omitted when no column has one. */
function columnAlign(
  id: string,
  cells: (BnInline[] | BnCell)[] | undefined,
): Pick<TableContent, "columnAlign"> {
  const before = knownAlign.get(id);
  const align = (cells ?? []).map((c, i) => {
    const a = Array.isArray(c) ? undefined : c?.props?.textAlignment;
    if (a === "center" || a === "right") return a;
    return (!a || a === "left") && before?.[i] === "left" ? "left" : null;
  });
  knownAlign.set(id, align);
  return align.some(Boolean) ? { columnAlign: align } : {};
}

// Props our block wrappers add, dropped when at their default so ordinary blocks don't carry them.
const ADDED_DEFAULTS: Record<string, Record<string, unknown>> = {
  codeBlock: { view: "sheet" },
  toggleListItem: { style: "chevron" },
  image: { href: "", darkUrl: "", view: "bare", textAlignment: "center" },
};
function withoutDefaults(type: string, props: Record<string, unknown>) {
  const defaults = ADDED_DEFAULTS[type];
  if (!defaults) return props;
  return Object.fromEntries(
    Object.entries(props).filter(([k, v]) => !(k in defaults) || defaults[k] !== v),
  );
}

export function bnBlocksToTreeInput(bnBlocks: BnJson[]): TreeInputNode[] {
  return bnBlocks.map((b) => {
    let content: BlockContent;
    if (b.content && !Array.isArray(b.content) && b.content.type === "tableContent") {
      const tc: TableContent = {
        type: "tableContent",
        columnWidths: b.content.columnWidths,
        headerRows: b.content.headerRows,
        ...columnAlign(String(b.id), b.content.rows?.[0]?.cells),
        rows: (b.content.rows ?? []).map((r) => ({
          cells: (r.cells ?? []).map((c) =>
            Array.isArray(c) ? bnInlineToCore(c) : bnInlineToCore(c?.content),
          ),
        })),
      };
      content = tc;
    } else {
      content = bnInlineToCore(Array.isArray(b.content) ? b.content : undefined);
    }
    const type = b.type === "drawing" ? "image" : b.type;
    return {
      id: String(b.id),
      type: type as TreeInputNode["type"],
      props: withoutDefaults(type, b.props ?? {}),
      content,
      children: b.children ? bnBlocksToTreeInput(b.children) : [],
    };
  });
}

// shadcn wraps every Tooltip in its own delay-0 Provider, so the toolbar's shared
// Provider never groups them. Use the bare Root and set the delays on the shared one:
// the first tooltip waits, the next ones open at once. The arrow is hidden in CSS,
// so sideOffset keeps the tooltip off the toolbar.
const { TooltipContent } = ShadCNDefaultComponents.Tooltip;
const shadCNComponents = {
  Tooltip: {
    ...ShadCNDefaultComponents.Tooltip,
    Tooltip: (props: TooltipPrimitive.TooltipProps) => <TooltipPrimitive.Root {...props} />,
    TooltipProvider: (props: TooltipPrimitive.TooltipProviderProps) => (
      <TooltipPrimitive.Provider {...props} delayDuration={500} skipDelayDuration={300} />
    ),
    TooltipContent: (props: React.ComponentProps<typeof TooltipContent>) => (
      <TooltipContent sideOffset={6} {...props} />
    ),
  },
};

function ClearFormattingButton() {
  const editor = useBlockNoteEditor();
  const Components = useComponentsContext() as Components;
  return (
    <Components.FormattingToolbar.Button
      label="Clear formatting"
      mainTooltip="Clear formatting"
      icon={<Eraser className="size-3.5" strokeWidth={1.6} />}
      onClick={() => {
        editor.removeStyles({
          bold: true,
          italic: true,
          underline: true,
          strike: true,
          code: true,
          textColor: "default",
          backgroundColor: "default",
        });
      }}
    />
  );
}

function MinimalAddBlockButton() {
  const Components = useComponentsContext() as Components;
  const editor = useBlockNoteEditor(schema);
  const suggestionMenu = useExtension(SuggestionMenu);
  const block = useExtensionState(SideMenuExtension, {
    editor,
    selector: (state) => state?.block,
  });

  const onClick = useCallback(() => {
    if (!block) return;
    const isEmpty = Array.isArray(block.content) && block.content.length === 0;
    if (isEmpty) {
      editor.setTextCursorPosition(block);
      suggestionMenu.openSuggestionMenu("/");
    } else {
      const inserted = editor.insertBlocks([{ type: "paragraph" }], block, "after")[0];
      editor.setTextCursorPosition(inserted);
      suggestionMenu.openSuggestionMenu("/");
    }
  }, [block, editor, suggestionMenu]);

  if (!block) return null;

  return (
    <Components.SideMenu.Button
      className="bn-button artifact-side-btn artifact-side-add"
      label="Add block"
      onClick={onClick}
      icon={<Plus className="size-3" strokeWidth={1.6} data-test="dragHandleAdd" />}
    />
  );
}

function MinimalDragHandleButton() {
  const Components = useComponentsContext() as Components;
  const editor = useBlockNoteEditor(schema);
  const sideMenu = useExtension(SideMenuExtension);
  const block = useExtensionState(SideMenuExtension, {
    editor,
    selector: (state) => state?.block,
  });
  const [open, setOpen] = useState(false);

  if (!block) return null;

  return (
    <Components.Generic.Menu.Root
      onOpenChange={(open: boolean) => {
        setOpen(open);
        if (open) {
          sideMenu.freezeMenu();
        } else {
          sideMenu.unfreezeMenu();
        }
      }}
      position="left"
    >
      <Components.Generic.Menu.Trigger>
        <Components.SideMenu.Button
          className="bn-button artifact-side-btn artifact-side-drag"
          label="Drag block"
          draggable={true}
          onDragStart={(e) => sideMenu.blockDragStart(e, block)}
          onDragEnd={sideMenu.blockDragEnd}
          icon={<GripVertical className="size-3" strokeWidth={1.6} data-test="dragHandle" />}
        />
      </Components.Generic.Menu.Trigger>
      <DragHandleMenu />
      {/* Frame the code block the menu acts on. A style rule, because ProseMirror owns the block's DOM. */}
      {open && block.type === "codeBlock" && (
        <style>{`.bn-block[data-id="${CSS.escape(block.id)}"] > .bn-block-content { outline: 2px solid #3165c4; outline-offset: 1px; }`}</style>
      )}
    </Components.Generic.Menu.Root>
  );
}

// BlockNote anchors the side menu to the hovered block, which indents it with nesting.
// Shift it back by that indent so + and the drag handle stay in the left gutter.
const SIDE_MENU_OPTIONS = {
  useFloatingOptions: {
    middleware: [
      {
        name: "gutter",
        fn: ({ x, elements }: { x: number; elements: { reference: unknown } }) => {
          const ref = elements.reference as Element & { contextElement?: Element };
          const root = ref.contextElement?.closest(".bn-editor")?.firstElementChild;
          if (!root) return {};
          return { x: x - ref.getBoundingClientRect().x + root.getBoundingClientRect().x };
        },
      },
    ],
  },
};

// No fade on BlockNote's wrapper. "/" opens at once: a fade makes typing feel slow.
// .mention-menu animates itself, and the fade would switch off its glass blur meanwhile.
const SUGGESTION_MENU_OPTIONS = { useTransitionStylesProps: { duration: 0 } };

function MinimalSideMenu() {
  return (
    <SideMenu>
      <MinimalAddBlockButton />
      <MinimalDragHandleButton />
    </SideMenu>
  );
}

const ALIGNMENTS = ["left", "center", "right"] as const;

const { DropdownMenuContent } = ShadCNDefaultComponents.DropdownMenu;

/** Row and column actions. GFM aligns whole columns, so alignment lives here, not per cell. */
function TableMenu(props: TableHandleMenuProps) {
  const Components = useComponentsContext() as Components;
  const editor = useBlockNoteEditor(schema);
  const table = useExtensionState(TableHandlesExtension, {
    editor,
    selector: (state) =>
      state && {
        block: state.block,
        col: state.colIndex,
        row: state.rowIndex,
        colWidth: state.referencePosCell?.width ?? 0,
      },
  });
  const align = (textAlignment: (typeof ALIGNMENTS)[number]) => {
    const block = table?.block && editor.getBlock(table.block.id);
    if (!block || table.col === undefined) return;
    const content = block.content as unknown as BnTable;
    const rows = content.rows?.map((r) => ({
      cells: (r.cells as BnCell[]).map((c, i) =>
        i === table.col ? { ...c, props: { ...c.props, textAlignment } } : c,
      ),
    }));
    editor.updateBlock(block, { type: "table", content: { ...content, rows } } as never);
  };
  const row = props.orientation === "row";
  const index = row ? table?.row : table?.col;
  const cells = row
    ? `tr:nth-child(${(index ?? 0) + 1}) > *`
    : `tr > :nth-child(${(index ?? 0) + 1})`;

  return (
    // Not BlockNote's TableHandleMenu: it can't be placed, and would open on top of the tinted cells.
    // Row: end-aligned to the handle, so the menu stays left of the table. Column:
    // the handle (15px) is centred on the column, so this offset starts the menu at the column's right edge.
    // sticky: by default Radix caps the offset at the handle's own edge.
    <DropdownMenuContent
      className="bn-table-handle-menu"
      {...(row
        ? { align: "end" }
        : {
            align: "start",
            sticky: "always",
            alignOffset: ((table?.colWidth ?? 0) + 15) / 2 + 4,
          })}
    >
      {/* Tint the row or column the open menu acts on. A style rule, because ProseMirror owns the cells' DOM.
          Inside the menu content, which only mounts while open; TableMenu itself mounts on hover. */}
      {table?.block && index !== undefined && (
        <style>{`.bn-block[data-id="${CSS.escape(table.block.id)}"] > .bn-block-content ${cells} { background-color: #e3ecfa !important; }`}</style>
      )}
      <DeleteButton orientation={props.orientation} />
      {row ? (
        <>
          <AddButton orientation="row" side="above" />
          <AddButton orientation="row" side="below" />
        </>
      ) : (
        <>
          <AddButton orientation="column" side="left" />
          <AddButton orientation="column" side="right" />
          {ALIGNMENTS.map((a) => (
            <Components.Generic.Menu.Item key={a} onClick={() => align(a)}>
              Align {a}
            </Components.Generic.Menu.Item>
          ))}
        </>
      )}
    </DropdownMenuContent>
  );
}

function MinimalTableHandle(props: TableHandleProps) {
  return (
    <div
      className={
        props.orientation === "column" ? "artifact-table-col-handle" : "artifact-table-row-handle"
      }
    >
      <TableHandle {...props} tableHandleMenu={TableMenu as FC}>
        <GripVertical className="size-2.5" strokeWidth={1.6} data-test="tableHandle" />
      </TableHandle>
    </div>
  );
}

function MinimalExtendButton(props: ExtendButtonProps) {
  return (
    <ExtendButton {...props}>
      <Plus className="size-3" strokeWidth={1.6} data-test="extendButton" />
    </ExtendButton>
  );
}

function MinimalTableCellButton(props: TableCellButtonProps) {
  return (
    <TableCellButton {...props}>
      <ChevronDown className="size-2.5" strokeWidth={1.75} data-test="tableCellHandle" />
    </TableCellButton>
  );
}

export interface BlockEditorProps {
  docKey: string;
  initialBlocks: CoreBlock[];
  editable: boolean;
  canComment: boolean;
  peers: PeerPresence[];
  highlightedBlockId?: string | null;
  onTreeChange: (tree: TreeInputNode[]) => void;
  onCursorBlockChange: (blockId: string | null) => void;
  onRequestComment: (anchor: CommentAnchor) => void;
  /** Block reactions, the viewer's actor id, and how to toggle one: the selection toolbar's
   *  reaction button shows only when onReactBlock is given. */
  blockReactions?: Record<string, Reaction[]>;
  reactorId?: string;
  onReactBlock?: (blockId: string, emoji: string) => void;
  externalBlocksSignal?: { seq: number; blocks: CoreBlock[] };
}

export function BlockEditor({
  docKey,
  initialBlocks,
  editable,
  canComment,
  peers,
  highlightedBlockId,
  onTreeChange,
  onCursorBlockChange,
  onRequestComment,
  blockReactions = {},
  reactorId = "",
  onReactBlock,
  externalBlocksSignal,
}: BlockEditorProps) {
  // The toolbar reads these through a ref: they change on every parent render, and a new toolbar
  // component would remount it and close whatever it has open (the reaction picker, the link box).
  const live = useRef({ onRequestComment, blockReactions, reactorId, onReactBlock });
  live.current = { onRequestComment, blockReactions, reactorId, onReactBlock };
  const suppressRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const [guestBubble, setGuestBubble] = useState<{
    top: number;
    left: number;
    anchor: CommentAnchor;
  } | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the editor is built once per doc; later blocks arrive through externalBlocksSignal.
  const initialBn = useMemo(() => coreBlocksToBn(initialBlocks), [docKey]);

  const editor = useCreateBlockNote(
    {
      schema,
      initialContent: initialBn,
      uploadFile: (file: File) => api.uploadBlob(file),
      pasteHandler: markdownPasteHandler(coreBlocksToBn),
      extensions: [MarkdownInputRules, TableKeys(), TableDrop(), ToggleKeys()],
    },
    [docKey],
  );

  // BlockNote's defaultPasteHandler (our handler's fallback) still calls editor.pasteMarkdown, whose
  // remark HTML turns footnotes into links that open a new tab; send it through our importer too.
  useEffect(() => {
    editor.pasteMarkdown = (md: string) => pasteMarkdown(editor, md, coreBlocksToBn);
    // Paste, drop and the slash menu turn the empty paragraph into the image, and BlockNote keeps the
    // paragraph's attrs: its textAlignment "left" would override the image's centred default.
    const updateBlock = editor.updateBlock.bind(editor);
    editor.updateBlock = (ref, update) => {
      const from = editor.getBlock(ref)?.type;
      const to = update.type as string | undefined;
      const props = update.props as { textAlignment?: string; isToggleable?: boolean } | undefined;
      if ((to === "image" || to === "drawing") && from !== to && props?.textAlignment === undefined)
        update = { ...update, props: { ...props, textAlignment: "center" } } as typeof update;
      // A toggle made a heading from the slash menu or a shortcut stays a toggle, as with typed `## `.
      if (from === "toggleListItem" && to === "heading" && props?.isToggleable === undefined)
        update = { ...update, props: { ...props, isToggleable: true } } as typeof update;
      return updateBlock(ref, update);
    };
    return () => {
      editor.updateBlock = updateBlock;
    };
  }, [editor]);

  // Footnote numbers and texts, shared by refs and notes; recomputed whenever the doc changes.
  const refreshFootnotes = useCallback(
    () => setFootnoteNotes(collectFootnotes(editor.document)),
    [editor],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: seq is the trigger: a remote change renumbers footnotes too.
  useEffect(refreshFootnotes, [refreshFootnotes, externalBlocksSignal?.seq]);

  const getSlashItems = useCallback(
    async (query: string) =>
      slashItems(editor, query, () => editor.getExtension(SuggestionMenu)?.openSuggestionMenu(":")),
    [editor],
  );

  // Sync external / remote OT state into BlockNote cleanly without triggering local diff emission
  // biome-ignore lint/correctness/useExhaustiveDependencies: seq is the trigger; each bump carries the blocks to apply once.
  useEffect(() => {
    if (!externalBlocksSignal || externalBlocksSignal.seq === 0) return;
    suppressRef.current = true;
    try {
      applyRemoteBlocks(editor, coreBlocksToBn(externalBlocksSignal.blocks));
    } finally {
      suppressRef.current = false;
    }
  }, [externalBlocksSignal?.seq]);

  const extractCurrentAnchor = useCallback((): CommentAnchor | null => {
    try {
      const pos = editor.getTextCursorPosition();
      const block = pos.block;
      const selText = editor.getSelectedText() || "";
      const fullText = Array.from(
        Array.isArray(block.content)
          ? block.content.map((c) => (c.type === "text" ? c.text : "")).join("")
          : "",
      );
      const quote = selText.trim();
      if (quote) {
        const joined = fullText.join("");
        const idx = joined.indexOf(quote);
        if (idx >= 0) {
          const start_offset = Array.from(joined.slice(0, idx)).length;
          const end_offset = start_offset + Array.from(quote).length;
          return { block_id: block.id, quote, start_offset, end_offset };
        }
      }
      return { block_id: block.id, ...(quote ? { quote } : {}) };
    } catch {
      return null;
    }
  }, [editor]);

  // Read-only / comment-only guest selection bubble
  useEffect(() => {
    if (editable || !canComment) {
      setGuestBubble(null);
      return;
    }
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim() || !containerRef.current) {
        setGuestBubble(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (!containerRef.current.contains(range.commonAncestorContainer)) {
        setGuestBubble(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      const containerRect = containerRef.current.getBoundingClientRect();
      const el = (
        range.startContainer instanceof Element
          ? range.startContainer
          : range.startContainer.parentElement
      )?.closest<HTMLElement>("[data-id]");
      const blockId = el?.dataset.id;
      if (!blockId) return;
      setGuestBubble({
        top: rect.top - containerRect.top - 36,
        left: Math.max(0, rect.left - containerRect.left + rect.width / 2 - 52),
        anchor: { block_id: blockId, quote: sel.toString().trim() },
      });
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [editable, canComment]);

  // Peer cursors and the selected comment, as a stylesheet keyed by block id. ProseMirror
  // redraws block DOM while editing, so classes or styles set on it from outside get wiped.
  const markerCss = useMemo(() => {
    const outer = (id: string) => `.bn-block-outer[data-id="${CSS.escape(id)}"]`;
    const rules: string[] = [];
    for (const p of peers) {
      if (p.blockIds.length === 0) continue;
      const color = /^#[0-9a-f]{3,8}$/i.test(p.actor.color ?? "") ? p.actor.color : "#2563eb";
      // An agent's range pulses while it works, so people can tell it is live and keep out.
      const pulse =
        p.actor.kind === "agent" ? " animation: peer-pulse 1.6s ease-in-out infinite;" : "";
      // Room for the bar on the left, given back with a negative margin: the text keeps its
      // width, so a cursor arriving in or leaving a block never re-wraps its lines.
      for (const id of p.blockIds) {
        rules.push(
          `${outer(id)} { box-shadow: inset 2px 0 0 ${color}; padding-left: 10px; margin-left: -10px;${pulse} }`,
        );
      }
      const first = outer(p.blockIds[0]);
      rules.push(
        `${first} { position: relative; }`,
        `${first}::after { content: ${JSON.stringify(p.actor.name)}; position: absolute; top: 0; right: 0; transform: translateY(-100%); padding: 0 6px; border-radius: 4px 4px 0 0; background: ${color}; color: #fff; font: 500 11px/18px system-ui, sans-serif; white-space: nowrap; max-width: min(240px, 100%); overflow: hidden; text-overflow: ellipsis; pointer-events: none; }`,
      );
    }
    if (rules.length > 0) {
      rules.push(
        "@keyframes peer-pulse { 50% { box-shadow: inset 2px 0 0 transparent; } }",
        "@media (prefers-reduced-motion: reduce) { .bn-block-outer { animation: none !important; } }",
      );
    }
    if (highlightedBlockId) {
      const o = outer(highlightedBlockId);
      rules.push(
        `${o} { position: relative; border-radius: 6px; background: rgba(250, 204, 21, 0.14); }`,
        // A callout paints its own background, so it gets a yellow ring instead.
        `${o}:has(> .bn-block > .node-callout) { background: transparent; }`,
        `${o} > .bn-block:has(> .node-callout) { box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--k) 13%, transparent), 0 0 0 3px rgba(250, 204, 21, 0.45); }`,
      );
    }
    return rules.join("\n");
  }, [peers, highlightedBlockId]);

  // The picker's search box takes the document selection when it gets focus, so the selected
  // text would lose its highlight. Paint it as a highlight until the editor has focus again or
  // the toolbar closes.
  const releaseSelection = useCallback(() => {
    CSS.highlights?.delete("kept-selection");
  }, []);
  const keepSelection = useCallback(() => {
    const sel = getSelection();
    if (!sel?.rangeCount || sel.isCollapsed || !CSS.highlights) return;
    // A selected image (a node selection) already has its outline; the highlight would paint over it.
    if ("node" in editor.prosemirrorState.selection) return;
    CSS.highlights.set("kept-selection", new Highlight(sel.getRangeAt(0).cloneRange()));
    editor.domElement?.addEventListener("focus", releaseSelection, { once: true });
  }, [editor, releaseSelection]);

  const CustomToolbar = useCallback(() => {
    // biome-ignore lint/correctness/useHookAtTopLevel: CustomToolbar is a component, rendered by the toolbar.
    const Components = useComponentsContext() as Components;
    // biome-ignore lint/correctness/useHookAtTopLevel: same
    const blockId = useEditorState({
      editor,
      selector: ({ editor }) => editor.getTextCursorPosition().block.id,
    });
    const { blockReactions, reactorId, onReactBlock } = live.current;
    // biome-ignore lint/correctness/useHookAtTopLevel: same
    useEffect(() => releaseSelection, []);
    return (
      <FormattingToolbar>
        {canComment && (
          <>
            <Components.FormattingToolbar.Button
              label="Add comment"
              mainTooltip="Add comment"
              icon={<MessageSquarePlus className="size-3.5" strokeWidth={1.6} />}
              onClick={() => {
                const anchor = extractCurrentAnchor();
                if (!anchor) return;
                // The comment box takes focus; the toolbar would otherwise hover over it.
                editor.getExtension(FormattingToolbarExtension)?.store.setState(false);
                live.current.onRequestComment(anchor);
              }}
            />
            {onReactBlock && (
              <ReactionMenu
                reactions={blockReactions[blockId] ?? []}
                me={reactorId}
                hover={false}
                onOpen={keepSelection}
                onPick={(emoji) => {
                  onReactBlock(blockId, emoji);
                  editor.getExtension(FormattingToolbarExtension)?.store.setState(false);
                  editor.focus();
                }}
                trigger={(t) => (
                  <Components.FormattingToolbar.Button
                    {...t}
                    label="Add reaction"
                    mainTooltip="Add reaction"
                    icon={<SmilePlus className="size-3.5" strokeWidth={1.6} />}
                  />
                )}
              />
            )}
            <span className="artifact-toolbar-sep" aria-hidden="true" />
          </>
        )}
        <BlockTypeSelect key="blockTypeSelect" />
        <span className="artifact-toolbar-sep" aria-hidden="true" />
        <BasicTextStyleButton basicTextStyle="bold" key="boldStyleButton" />
        <BasicTextStyleButton basicTextStyle="italic" key="italicStyleButton" />
        <BasicTextStyleButton basicTextStyle="underline" key="underlineStyleButton" />
        <BasicTextStyleButton basicTextStyle="strike" key="strikeStyleButton" />
        <BasicTextStyleButton basicTextStyle="code" key="codeStyleButton" />
        <ColorStyleButton key="colorStyleButton" />
        <ClearFormattingButton key="clearFormatting" />
        <span className="artifact-toolbar-sep" aria-hidden="true" />
        <CreateLinkButton key="createLinkButton" />
      </FormattingToolbar>
    );
  }, [canComment, editor, extractCurrentAnchor, keepSelection, releaseSelection]);
  // BlockNote follows a block's alignment only when its default is "left"; images default to centre.
  const toolbarPlacement = useEditorState({
    editor,
    selector: ({ editor }) => {
      const a = (editor.getTextCursorPosition().block.props as { textAlignment?: string })
        .textAlignment;
      return (a === "center" ? "top" : a === "right" ? "top-end" : "top-start") as
        | "top"
        | "top-end"
        | "top-start";
    },
  });
  const toolbarOptions = useMemo(
    () => ({ useFloatingOptions: { placement: toolbarPlacement } }),
    [toolbarPlacement],
  );
  const ToolbarHost = useCallback(
    () => (
      <div className="artifact-floating-toolbar-wrap">
        <CustomToolbar />
      </div>
    ),
    [CustomToolbar],
  );

  const getMentionItems = useCallback(
    async (query: string) => {
      const items = await api.list({ q: query || undefined }).catch(() => []);
      const mentionables: MenuItem[] = [
        {
          id: "agent",
          title: "agent (Ask AI assistant)",
          icon: Bot,
          header: "Agents",
          onItemClick: () => {
            editor.insertInlineContent([
              { type: "artifactMention", props: { artifactId: "agent", title: "agent" } },
              " ",
            ]);
          },
        },
        ...items.map((it) => ({
          id: it.artifact_id,
          title: it.title,
          icon: it.kind === "design" ? Palette : FileText,
          hint: it.kind === "design" && <span className="sg-hint">Design</span>,
          onItemClick: () => {
            editor.insertInlineContent([
              {
                type: "artifactMention",
                props: { artifactId: it.artifact_id, title: it.title },
              },
              " ",
            ]);
          },
        })),
      ];
      const found = filterSuggestionItems(mentionables, query);
      const first = found.find((m) => m.id !== "agent");
      if (first) first.header = "Documents & Designs";
      return found;
    },
    [editor],
  );

  return (
    <div ref={containerRef} className="relative min-h-[420px]">
      <style>{markerCss}</style>
      {guestBubble && (
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            onRequestComment(guestBubble.anchor);
            setGuestBubble(null);
          }}
          style={{ top: guestBubble.top, left: guestBubble.left }}
          className="no-print absolute z-30 inline-flex h-7 items-center gap-1.5 rounded-lg border border-black/[0.08] bg-[#fdfdfc]/96 px-2.5 text-xs font-medium text-[#111] shadow-[0_4px_16px_-2px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.04)] backdrop-blur hover:bg-[#f5f5f3] active:scale-[0.97] transition"
        >
          <MessageSquarePlus className="size-3.5" strokeWidth={1.6} />
          Comment
        </button>
      )}
      <div className="artifact-editor-shell">
        <BlockNoteView
          editor={editor}
          editable={editable}
          theme="light"
          shadCNComponents={shadCNComponents}
          formattingToolbar={false}
          sideMenu={false}
          tableHandles={false}
          slashMenu={false}
          onChange={() => {
            refreshFootnotes();
            if (suppressRef.current || !editable) return;
            onTreeChange(bnBlocksToTreeInput(editor.document));
          }}
          onSelectionChange={() => {
            try {
              onCursorBlockChange(editor.getTextCursorPosition().block.id);
            } catch {
              onCursorBlockChange(null);
            }
          }}
        >
          {editable && (
            <SideMenuController sideMenu={MinimalSideMenu} floatingUIOptions={SIDE_MENU_OPTIONS} />
          )}
          {editable && (
            <TableHandlesController
              tableHandle={MinimalTableHandle}
              extendButton={MinimalExtendButton}
              tableCellHandle={MinimalTableCellButton}
            />
          )}
          <div className="artifact-toolbar-host">
            <FormattingToolbarController
              formattingToolbar={ToolbarHost}
              floatingUIOptions={toolbarOptions}
            />
          </div>
          <SuggestionMenuController
            triggerCharacter="@"
            getItems={getMentionItems}
            suggestionMenuComponent={MentionMenu}
            onItemClick={(item) => item.onItemClick()}
            floatingUIOptions={SUGGESTION_MENU_OPTIONS}
          />
          {editable && (
            <SuggestionMenuController
              triggerCharacter="/"
              getItems={getSlashItems}
              suggestionMenuComponent={SlashMenu}
              onItemClick={(item) => item.onItemClick()}
              floatingUIOptions={SUGGESTION_MENU_OPTIONS}
            />
          )}
        </BlockNoteView>
      </div>
    </div>
  );
}
