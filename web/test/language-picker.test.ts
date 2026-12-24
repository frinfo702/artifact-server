import { expect, test } from "bun:test";
import { searchLanguages } from "../src/components/LanguagePicker";

const L = {
  typescript: { name: "TypeScript", aliases: ["ts"] },
  tsx: { name: "TSX" },
  javascript: { name: "JavaScript", aliases: ["js"] },
  json: { name: "JSON" },
};
const ids = (q: string) => searchLanguages(L, q).map(([id]) => id);

test("search ranks exact, then prefix, then substring", () => {
  expect(ids("")).toEqual(["javascript", "json", "tsx", "typescript"]);
  expect(ids("TS")).toEqual(["typescript", "tsx"]); // exact alias beats prefix
  expect(ids("script")).toEqual(["javascript", "typescript"]);
  expect(ids("cobol")).toEqual([]);
});
