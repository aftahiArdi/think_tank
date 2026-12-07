import test from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findLinks } from "../lib/links";

const cases: { text: string; links: string[] }[] = JSON.parse(readFileSync(join(process.cwd(), "verify/link-cases.json"), "utf8"));

for (const c of cases) {
  test(`links in ${JSON.stringify(c.text)}`, () => {
    const hrefs = [...new Set(findLinks(c.text).map((l) => l.href))];
    assert.deepStrictEqual(hrefs, c.links);
  });
}
test("each link covers exactly its text", () => {
  const text = "see psychonautwiki.org/wiki/LSD. ok";
  const [l] = findLinks(text);
  assert.strictEqual(text.slice(l.start, l.end), "psychonautwiki.org/wiki/LSD");
  assert.strictEqual(l.text, "psychonautwiki.org/wiki/LSD");
});
