// What a search box text means, and which #tags a note has. Used by the main process and the notes windows.

export interface Query {
  /** Lowercase words and "quoted phrases". A note must have all of them, in its title or its text. */
  words: string[];
  /** Lowercase tags, without '#'. */
  tags: string[];
}

export function parseQuery(text: string): Query {
  const q: Query = { words: [], tags: [] };
  for (const [, phrase, word] of text.toLowerCase().matchAll(/"([^"]*)"?|(\S+)/g)) {
    const w = (phrase ?? word).trim();
    if (word && /^#./.test(word)) q.tags.push(word.slice(1));
    else if (w && w !== '#') q.words.push(w);
  }
  return q;
}

/** Where the query's words are in `text`, in order and without overlaps: for the highlight. */
export function matches(text: string, q: Query): [from: number, to: number][] {
  const lower = text.toLowerCase();
  const found: [number, number][] = [];
  for (const w of [...q.words, ...q.tags.map((t) => `#${t}`)]) {
    for (let i = lower.indexOf(w); i >= 0; i = lower.indexOf(w, i + w.length)) found.push([i, i + w.length]);
  }
  found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out: [number, number][] = [];
  for (const f of found) if (!out.length || f[0] >= out[out.length - 1][1]) out.push(f);
  return out;
}

const TAG = /(?<=^|[\s(,;])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu;
const HEX = /^(?=.*\d)[\da-f]{3,8}$/i; // a color like #4fd88a
const blank = (s: string) => ' '.repeat(s.length);

/** The #tags in one line: `from` is the '#'. Not inline code, numbers (#287) or colors. */
export function tagsInLine(line: string): { tag: string; from: number; to: number }[] {
  if (!line.includes('#')) return [];
  return [...line.replace(/`[^`]*`/g, blank).matchAll(TAG)]
    .map((m) => ({ tag: m[1].replace(/[/-]+$/, ''), from: m.index }))
    .filter(({ tag }) => /\p{L}/u.test(tag) && !HEX.test(tag))
    .map((t) => ({ ...t, to: t.from + 1 + t.tag.length }));
}

/** The different tags of a note, code blocks left out. */
export function tagsOf(text: string): string[] {
  const out = new Map<string, string>(); // lowercase → as first written
  let fence = '';
  for (const line of text.split('\n')) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (f) {
      if (!fence) fence = f;
      else if (f[0] === fence[0] && f.length >= fence.length) fence = '';
    } else if (!fence) for (const { tag } of tagsInLine(line)) if (!out.has(tag.toLowerCase())) out.set(tag.toLowerCase(), tag);
  }
  return [...out.values()];
}
