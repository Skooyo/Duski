/** A markdown table as cells. Row 0 is the header; every row has the same number of cells. */
export interface TableData {
  aligns: ('' | 'left' | 'center' | 'right')[];
  rows: string[][];
}

/** One line of a table → its cells. A pipe with a backslash before it is text. */
function cells(line: string): string[] {
  const parts = line.trim().replace(/^\|/, '').split(/(?<!\\)\|/);
  if (parts.length > 1 && !parts[parts.length - 1].trim()) parts.pop(); // after the closing pipe
  return parts.map((c) => c.trim().replace(/\\\|/g, '|'));
}

export function parseTable(src: string): TableData {
  const [head, marks, ...body] = src.split('\n');
  const rows = [head, ...body].map(cells);
  const width = Math.max(...rows.map((r) => r.length)); // a row that is too long keeps its text
  for (const r of rows) while (r.length < width) r.push('');
  const aligns = cells(marks).map((m) => (/^:-*:$/.test(m) ? 'center' : m.endsWith(':') ? 'right' : m.startsWith(':') ? 'left' : ''));
  while (aligns.length < width) aligns.push('');
  return { aligns: aligns.slice(0, width) as TableData['aligns'], rows };
}

/** The markdown, with the columns lined up so the file is easy to read in any editor. */
export function formatTable({ aligns, rows }: TableData): string {
  const text = rows.map((r) => r.map((c) => c.replace(/\s*\n\s*/g, ' ').trim().replace(/\|/g, '\\|')));
  const widths = aligns.map((_, c) => Math.max(3, ...text.map((r) => r[c].length)));
  const row = (r: string[]) => `| ${r.map((c, i) => c.padEnd(widths[i])).join(' | ')} |`;
  const marks = aligns.map((a, i) => (a === 'left' || a === 'center' ? ':' : '-') + '-'.repeat(widths[i] - 2) + (a === 'right' || a === 'center' ? ':' : '-'));
  return [row(text[0]), row(marks), ...text.slice(1).map(row)].join('\n');
}
