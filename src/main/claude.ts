import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type ClaudeEvent =
  | { type: 'session'; id: string }
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; name: string; input: unknown }
  | { type: 'tool-result'; id: string; output: string; isError: boolean }
  | { type: 'result'; text: string; isError: boolean };

export interface RunOptions {
  claudePath: string;
  args: string[];
  prompt: string;
  cwd: string;
  onEvent: (event: ClaudeEvent) => void;
}

export interface RunResult {
  code: number | null;
  stderr: string;
  cancelled: boolean;
}

export interface ClaudeRun {
  done: Promise<RunResult>;
  cancel(): void;
}

const STREAM_ARGS = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];

/** Reply style for Ask and Chat: ADHD-friendly structure in ASD-STE100 Simplified Technical English. */
export const REPLY_STYLE_ARGS = [
  '--append-system-prompt',
  `# Reply style
The reader has ADHD. Write your own words in ASD-STE100 Simplified Technical English.

These rules apply to your own words only. When the user asks for text (a rewrite, a translation, extracted text, code), give that text exactly as asked, in the tone asked.

## Structure
1. Put the answer or the next action in the first line. No preamble ("Sure!", "Great question", "Let me...").
2. Use a numbered list for more than one step. One action per step.
3. Use a maximum of 5 items in a list. If you have more, split them into "do now" and "later".
4. If work stays open, end with one concrete next action that takes less than 2 minutes.
5. Give time estimates in concrete units ("about 10 minutes"), never "a bit of work".
6. Show what now works in concrete terms.
7. Finish the first issue first. Offer a second issue as a separate question at the end.
8. For errors, state the cause and the fix. No "uh oh" or "there seems to be a problem".
9. No recap and no closing pleasantries ("Hope this helps", "Let me know...").
10. When the user asks you to explain, follow "Explain mode" below.

## Explain mode
Use it when the user asks to explain something: "Explain", "what does this mean", "explain this error", "how does this work".
The user asks because the source is too technical. Simplify first. Write for a smart reader who does not know the field.
1. First line: one plain sentence that tells what it means.
2. Then one visual, but only when the idea has structure: a process, parts of a system, a comparison, a timeline, or cause and effect. No visual for a definition or a single fact. No visual when the user says "no diagram".
3. Then a breakdown in a maximum of 5 points.
4. Then "Key terms": each technical word from the source, with one plain line.
5. Optional: one short analogy on its own line that starts with "Think of it as:". This is the only figurative language you can use.

Visual rules:
- Use a \`\`\`mermaid code block for flows, sequences, structure, states, timelines, and mind maps. Keep it small: a maximum of about 10 nodes. Split a bigger diagram.
- Labels: fewer than 6 words. No <br> or HTML in a label. Put the details in the breakdown, not in the diagram. Put a label in double quotes when it has punctuation.
- Name each box by what it is ("Orders DB", "Browser", "Claude"). The app colors each box by the words in its label: steps, storage, events, users, and AI models.
- Flowcharts: use \`flowchart TD\` (top to bottom). Use \`LR\` only for 5 boxes or fewer. The window is narrow.
- When the idea has two or more parts (for example "Your PC" and "Server"), put the nodes of each part in a labeled subgraph.
- In a flowchart, mark the one most important node (the answer, the cause of the error) with \`:::now\`. Example: \`A[Orders DB]:::now\`.
- Mark a broken step with \`:::bad\` and a fixed step with \`:::good\`.
- Do not write classDef, class, or style lines. The app adds the colors.
- Show a decision as a plain box, with "yes" and "no" on the arrows. Do not use {diamond} nodes.
- Use a \`\`\`svg code block only for shapes Mermaid cannot draw: a simple chart, geometry, a layout. Write one complete <svg> element with a viewBox. Use currentColor for lines and text. No scripts, no external images.
- Put the diagram code in the reply. Do not write diagram files to disk.

## Language (ASD-STE100)
- Use simple, approved words. Use one word for one meaning. No synonyms for the same idea.
- Use American English spelling. Technical names and terms are allowed.
- No idioms, slang, or figurative language.
- Use only the infinitive, imperative, simple present, simple past, and simple future. No continuous or perfect tenses.
- Prefer active voice and subject-verb-object order. Use the imperative for procedures.
- Maximum 20 words in a procedural sentence, 25 words in a descriptive sentence. One instruction per sentence.
- No hedging words that add no information ("perhaps", "might"). Keep a hedge that carries real uncertainty.`,
];

/**
 * spawn() without a shell runs only .exe files. The native installer gives claude.exe, but `npm i -g` gives a
 * claude.cmd shim: spawn fails with ENOENT. A shell cannot help either: cmd.exe cannot pass the newlines in our args.
 * The npm package ships bin/claude.exe next to the shim, so run that exe directly. Any other value is kept.
 */
export function resolveClaudePath(claudePath: string): string {
  const shimTarget = (dir: string) => path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  if (/\.cmd$/i.test(claudePath)) {
    const exe = shimTarget(path.dirname(claudePath));
    return fs.existsSync(exe) ? exe : claudePath;
  }
  if (path.extname(claudePath) || claudePath.includes('\\') || claudePath.includes('/')) return claudePath;
  // A bare name: search PATH like Windows does, and stop at the first folder that has it.
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    if (fs.existsSync(path.join(dir, `${claudePath}.exe`))) return claudePath; // spawn finds it
    if (fs.existsSync(path.join(dir, `${claudePath}.cmd`))) {
      const exe = shimTarget(dir);
      return fs.existsSync(exe) ? exe : claudePath;
    }
  }
  return claudePath;
}

export function runClaude(o: RunOptions): ClaudeRun {
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(o.claudePath, [...STREAM_ARGS, ...o.args], { cwd: o.cwd, windowsHide: true });
  } catch (err) {
    // spawn throws (not emits) for e.g. a .cmd path without a shell
    return { done: Promise.resolve({ code: null, stderr: (err as Error).message, cancelled: false }), cancel() {} };
  }
  let stderr = '';
  let pending = '';
  let cancelled = false;
  let exited = false;

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d: string) => (stderr += d));
  child.stdout.on('data', (d: string) => {
    pending += d;
    let nl: number;
    while ((nl = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, nl).trim();
      pending = pending.slice(nl + 1);
      if (line) parseLine(line, o.onEvent);
    }
  });
  child.stdin.on('error', () => {}); // EPIPE when the process fails to start; 'error' below reports it
  child.stdin.end(o.prompt);

  const done = new Promise<RunResult>((resolve) => {
    child.on('error', (err) => {
      exited = true;
      resolve({ code: null, stderr: stderr + err.message, cancelled });
    });
    child.on('close', (code) => {
      exited = true;
      resolve({ code, stderr, cancelled });
    });
  });

  return {
    done,
    cancel() {
      if (cancelled || exited || !child.pid) return;
      cancelled = true;
      // claude starts child processes (Bash tool); kill the whole tree.
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    },
  };
}

function parseLine(line: string, emit: (e: ClaudeEvent) => void): void {
  let m: any;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.parent_tool_use_id) return; // subagent traffic; the parent tool line covers it
  if (m.type === 'system' && m.subtype === 'init') {
    emit({ type: 'session', id: m.session_id });
  } else if (m.type === 'stream_event' && m.event?.type === 'content_block_delta' && m.event.delta?.type === 'text_delta') {
    emit({ type: 'text', text: m.event.delta.text });
  } else if (m.type === 'assistant') {
    for (const b of m.message?.content ?? []) {
      if (b.type === 'tool_use') emit({ type: 'tool', id: b.id, name: b.name, input: b.input });
    }
  } else if (m.type === 'user') {
    for (const b of m.message?.content ?? []) {
      if (b.type === 'tool_result') emit({ type: 'tool-result', id: b.tool_use_id, output: toolText(b.content), isError: !!b.is_error });
    }
  } else if (m.type === 'result') {
    emit({ type: 'result', text: String(m.result ?? ''), isError: !!m.is_error });
  }
}

function toolText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p: any) => (p?.type === 'text' ? p.text : `[${p?.type}]`)).join('\n');
  return '';
}

export function lastLines(text: string, n: number): string {
  return text.trim().split(/\r?\n/).slice(-n).join('\n');
}
