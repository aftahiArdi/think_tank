// The one rule for "this is a link" in the app. links.py on the server is the
// same rule in Python; both are tested against verify/link-cases.json.
//
// A link is either
//   - anything starting with http:// or https:// (any case), or
//   - a bare domain such as psychonautwiki.org, www.example.com or
//     sub.domain.co.uk/path, opened as https://. Its last part must be a known
//     ending (TLDS), so README.md, app.py or "1.2.3" are not links. Endings that
//     are also short English words ("do.it", "done.It") count only with www. or
//     a path, since they are usually a missed space. An email address is not a link.
// Trailing punctuation is left out, and a closing bracket only stays if the link
// opened one, as in wikipedia's Mercury_(planet).

export interface FoundLink {
  start: number;
  end: number;
  /** As written. */
  text: string;
  /** What to open: the text, with https:// added to a bare domain. */
  href: string;
}

const TLDS = [
  "com", "org", "net", "edu", "gov", "mil", "int", "io", "co", "ai", "app", "dev", "info", "xyz", "biz", "pro",
  "ca", "uk", "us", "de", "fr", "jp", "au", "nz", "tv", "fm", "gg", "ly", "cc", "ru", "ch", "nl", "se", "fi",
  "es", "eu", "pl", "br", "mx", "ie", "dk", "kr", "cn", "tw", "hk", "sg", "in", "it", "be", "at", "no", "me",
  "so", "to", "is", "my", "im", "sh", "gl", "wiki", "blog", "shop", "store", "site", "online", "tech", "news",
  "art", "page", "link", "live", "life", "world", "space", "studio", "design", "music", "social", "club",
  "games", "media", "network", "email", "cloud", "website", "zone", "today", "fyi", "lol", "wtf",
];
/** Endings that are also everyday short words: need www. or a path. */
const WORDLIKE = new Set(["in", "it", "be", "at", "no", "me", "so", "to", "is", "my", "im", "us", "co", "sh"]);

const SCHEME = /https?:\/\/[^\s<>"]+/gi;
const BARE = new RegExp(
  String.raw`(?<![\w@./:-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(` + TLDS.join("|") +
    String.raw`))(?![\w@-])((?::\d{2,5})?(?:[/?#][^\s<>"]*)?)`,
  "gi",
);

/** Drop trailing punctuation, and closing brackets the link didn't open. */
function trim(s: string): string {
  for (;;) {
    const last = s[s.length - 1];
    if (/[.,;:!?'"]/.test(last)) s = s.slice(0, -1);
    else if (last === ")" && count(s, "(") < count(s, ")")) s = s.slice(0, -1);
    else if (last === "]" && count(s, "[") < count(s, "]")) s = s.slice(0, -1);
    else return s;
  }
}
const count = (s: string, c: string) => s.split(c).length - 1;

export function findLinks(text: string): FoundLink[] {
  const found: FoundLink[] = [];
  for (const m of text.matchAll(SCHEME)) {
    const t = trim(m[0]);
    if (/^https?:\/\/[^/?#\s]*[a-z0-9]/i.test(t)) found.push({ start: m.index!, end: m.index! + t.length, text: t, href: t });
  }
  const taken = (i: number) => found.some((f) => i >= f.start && i < f.end);
  for (const m of text.matchAll(BARE)) {
    if (taken(m.index!)) continue;
    const host = m[1], tld = m[2], rest = m[3];
    // A typo such as "done.It": an ending in capitals, written without www./a path.
    if (tld !== tld.toLowerCase() && !rest) continue;
    if (WORDLIKE.has(tld.toLowerCase()) && !rest && !/^www\./i.test(host)) continue;
    const t = trim(host + rest);
    found.push({ start: m.index!, end: m.index! + t.length, text: t, href: "https://" + t });
  }
  return found.sort((a, b) => a.start - b.start);
}

/** Distinct links to open, in order. */
export const linkHrefs = (text: string) => [...new Set(findLinks(text).map((l) => l.href))];
