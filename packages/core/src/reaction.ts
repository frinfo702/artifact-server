import type { Actor, Reaction } from "./schema.js";

/** Distinct emoji one block or message can carry. */
export const MAX_REACTION_KINDS = 20;

const MAX_EMOJI_BYTES = 64;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** One emoji, as one grapheme: a pictograph, a flag (regional indicators) or a keycap (U+20E3).
 *  The byte cap matters because combining marks can make a single grapheme arbitrarily long. */
export function isReactionEmoji(s: string): boolean {
  if (!s || new TextEncoder().encode(s).length > MAX_EMOJI_BYTES) return false;
  const [first, second] = segmenter.segment(s);
  return (
    !second && first.segment === s && /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u.test(s)
  );
}

/** `list` with `me`'s `emoji` on or off, whatever it was before; a chip nobody holds goes away.
 *  Stating the outcome (not toggling) keeps it right when applied over a newer list. */
export function withReaction(list: Reaction[], emoji: string, me: Actor, on: boolean): Reaction[] {
  const hit = list.find((r) => r.emoji === emoji);
  if (Boolean(hit?.actors.some((a) => a.id === me.id)) === on) return list;
  if (!hit) return [...list, { emoji, actors: [me] }];
  const actors = on ? [...hit.actors, me] : hit.actors.filter((a) => a.id !== me.id);
  return actors.length
    ? list.map((r) => (r.emoji === emoji ? { ...r, actors } : r))
    : list.filter((r) => r.emoji !== emoji);
}
