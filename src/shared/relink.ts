// A note that moves to another folder: its relative links must still reach the same files.

const LINK = /(\]\(\s*)(<[^>\n]*>|[^\s()<>]+)/g; // the target after `](`, with or without < >
const enc = (s: string) => encodeURIComponent(s).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'));
const folders = (id: string) => id.split('/').slice(0, -1);

/** The note's text with its relative links changed for the move from note id `from` to `to`. Code is left alone. */
export function relink(text: string, from: string, to: string): string {
  const [a, b] = [folders(from), folders(to)];
  if (a.join('/') === b.join('/')) return text;
  let fence = '';
  return text
    .split('\n')
    .map((line) => {
      const f = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (f && !fence) fence = f;
      else if (f && f[0] === fence[0] && f.length >= fence.length) fence = '';
      if (f || fence) return line;
      // Split at inline code; the odd parts are the code.
      return line.split(/(`[^`]*`)/).map((part, i) => (i % 2 ? part : part.replace(LINK, (_m, open, target) => open + moveTarget(target, a, b)))).join('');
    })
    .join('\n');
}

function moveTarget(target: string, a: string[], b: string[]): string {
  const angle = target.startsWith('<');
  const path = angle ? target.slice(1, -1) : target;
  if (!path || /^([a-z][a-z0-9+.-]*:|[/\\#?])/i.test(path)) return target; // a web address, a full path, a place in this note
  const code = angle ? (s: string) => s : enc; // inside < > a space is fine
  const full = a.map(code);
  for (const s of path.split('/')) {
    if (s === '..') {
      if (!full.length) return target; // outside the agent folder
      full.pop();
    } else if (s !== '.') full.push(s);
  }
  const base = b.map(code);
  let same = 0;
  while (same < base.length && same < full.length - 1 && base[same] === full[same]) same++;
  const next = [...base.slice(same).map(() => '..'), ...full.slice(same)].join('/');
  return angle ? `<${next}>` : next;
}
