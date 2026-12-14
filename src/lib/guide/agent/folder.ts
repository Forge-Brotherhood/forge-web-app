import { MAX_FILE_CHARS, MAX_FILES, MAX_FOLDER_CHARS } from "./config";

/**
 * The guide's folder for one person, held in memory for a step (contract §5). Writes are kept here
 * and saved together when the step succeeds. A write over a limit is refused with words the agent
 * can act on.
 */

export const FILE_PATH = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)?\.md$/i;

export type Folder = { files: Map<string, string>; written: Set<string> };

export const newFolder = (files: Record<string, string>): Folder => ({ files: new Map(Object.entries(files)), written: new Set() });

/** Writes one file whole, or says why not. Empty content deletes it. */
export function writeFile(folder: Folder, path: string, content: string): string | null {
  if (!FILE_PATH.test(path)) return 'Not written. A file is named like "memory.md" or "decisions/work.md".';
  const text = content.trim() ? `${content.trim()}\n` : "";
  if (text.length > MAX_FILE_CHARS) return `Not written. A file holds at most ${MAX_FILE_CHARS} characters and this one has ${text.length}. Prune it and send it again.`;
  const others = [...folder.files].filter(([name]) => name !== path);
  if (text && !folder.files.has(path) && others.length >= MAX_FILES) return `Not written. The folder holds at most ${MAX_FILES} files. Fold this into one you have, or empty one you no longer need.`;
  const total = others.reduce((sum, [, body]) => sum + body.length, 0) + text.length;
  if (total > MAX_FOLDER_CHARS) return `Not written. The folder holds at most ${MAX_FOLDER_CHARS} characters in all and this would make ${total}. Prune your files and try again.`;
  if (text) folder.files.set(path, text);
  else folder.files.delete(path);
  folder.written.add(path);
  return null;
}

/** Replaces the one place `old` occurs in a file with `next`, or appends `next` when `old` is empty; or says why not. */
export function editFile(folder: Folder, path: string, old: string, next: string): string | null {
  if (!FILE_PATH.test(path)) return 'Not written. A file is named like "memory.md" or "decisions/work.md".';
  const body = folder.files.get(path) ?? "";
  if (!old) return writeFile(folder, path, body + next);
  if (!folder.files.has(path)) return `Not written. There is no ${path}. Create it with write_file, or append to it with empty old text.`;
  const at = body.indexOf(old);
  if (at < 0) return `Not written. The old text is not in ${path}. Copy it exactly as the file has it, and send the edit again.`;
  if (body.indexOf(old, at + 1) >= 0) return `Not written. The old text occurs more than once in ${path}. Include enough of the lines around it to make it occur once, and send the edit again.`;
  return writeFile(folder, path, body.slice(0, at) + next + body.slice(at + old.length));
}

/** The vault writes for the files written this step: a value, or null to delete. */
export const folderWrites = (folder: Folder, now: Date) =>
  [...folder.written].map((path) => {
    const content = folder.files.get(path);
    return { collection: "guide_file", id: path, value: content === undefined ? null : { path, content, updatedAt: now.toISOString() } };
  });
