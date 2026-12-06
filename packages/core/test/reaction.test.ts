import { describe, expect, it } from "vitest";
import { isReactionEmoji, withReaction } from "../src/reaction.js";

describe("isReactionEmoji", () => {
  it("takes one emoji of any kind", () => {
    for (const e of ["👍", "❤️", "👍🏽", "👨‍👩‍👧‍👦", "🇯🇵", "1️⃣", "#️⃣", "©️"]) {
      expect(isReactionEmoji(e), e).toBe(true);
    }
  });
  it("refuses text, two emoji, and padded or overlong input", () => {
    for (const e of ["", "a", "ok", "👍👍", " 👍", "👍 ", "1", `👍${"́".repeat(40)}`]) {
      expect(isReactionEmoji(e), JSON.stringify(e)).toBe(false);
    }
  });
});

describe("withReaction", () => {
  const me = { id: "human:me", name: "Me", kind: "human" as const };
  const maya = { id: "human:maya", name: "Maya", kind: "human" as const };
  it("adds, keeps, and removes only the given actor's emoji", () => {
    const list = [{ emoji: "👍", actors: [maya] }];
    const on = withReaction(list, "👍", me, true);
    expect(on).toEqual([{ emoji: "👍", actors: [maya, me] }]);
    expect(withReaction(on, "👍", me, true)).toBe(on); // already there: unchanged
    expect(withReaction(on, "👍", me, false)).toEqual(list);
    expect(withReaction(list, "🎉", me, true)).toEqual([...list, { emoji: "🎉", actors: [me] }]);
  });
  it("drops a chip nobody holds, and ignores removing what isn't there", () => {
    const mine = [{ emoji: "👀", actors: [me] }];
    expect(withReaction(mine, "👀", me, false)).toEqual([]);
    expect(withReaction(mine, "🎉", me, false)).toBe(mine);
  });
});
