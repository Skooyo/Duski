import fs from 'node:fs';
import path from 'node:path';
import { relink } from '../shared/relink';
import { AGENT_HOME } from './config';

// Older versions of each note, as plain files: .history/<note id>/<time of that text, ms>.md in the agent folder.
// Outside notes/, so they never show up as notes or in a search.

const DIR = path.join(AGENT_HOME, '.history');
const EVERY_MS = 10 * 60 * 1000;
const MAX_VERSIONS = 100;
const BIG_CUT = 200; // characters
const NAME = /^(\d+)\.md$/;

const lastKept = new Map<string, number>(); // note id → when a version was last kept

const dirOf = (id: string) => path.join(DIR, ...id.split('/'));

/**
 * Keeps `old`, the text a change replaces. While you type, one version per 10 minutes is enough, except before a big cut.
 * `always`: a change from outside this app's editor (the chat agent, another editor) or a restore.
 */
export function keepVersion(id: string, old: { text: string; mtime: number }, next: string, always: boolean): void {
  const now = Date.now();
  if (!old.text.trim()) return;
  if (!always && now - (lastKept.get(id) ?? 0) < EVERY_MS && next.length > old.text.length - BIG_CUT) return;
  try {
    const dir = dirOf(id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${Math.floor(old.mtime)}.md`), old.text);
    lastKept.set(id, now);
    for (const at of versions(id).slice(MAX_VERSIONS)) fs.rmSync(path.join(dir, `${at}.md`), { force: true });
  } catch (err) {
    console.error(`Could not keep a version of ${id}:`, err); // the note itself is saved; that matters more
  }
}

/** The times of the kept versions, newest first. */
export function versions(id: string): number[] {
  try {
    return fs.readdirSync(dirOf(id)).flatMap((f) => NAME.exec(f)?.[1] ?? []).map(Number).sort((a, b) => b - a);
  } catch {
    return []; // none yet
  }
}

export function readVersion(id: string, at: unknown): string | null {
  if (!versions(id).includes(at as number)) return null;
  return fs.readFileSync(path.join(dirOf(id), `${at}.md`), 'utf8');
}

/** The versions follow a renamed note, with links that work from its new folder. */
export function moveVersions(from: string, to: string): void {
  if (!fs.existsSync(dirOf(from))) return;
  try {
    if (from.toLowerCase() === to.toLowerCase()) fs.renameSync(dirOf(from), dirOf(to));
    else {
      fs.mkdirSync(dirOf(to), { recursive: true }); // can exist: versions of a deleted note with this name
      for (const at of versions(from)) fs.writeFileSync(path.join(dirOf(to), `${at}.md`), relink(readVersion(from, at) ?? '', from, to));
      fs.rmSync(dirOf(from), { recursive: true, force: true });
    }
  } catch (err) {
    console.error(`Could not move the versions of ${from}:`, err);
  }
}
