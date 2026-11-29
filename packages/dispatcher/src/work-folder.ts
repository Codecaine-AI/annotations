import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** The marker file at the root of a knowledge-base folder. */
export const KNOWLEDGE_ROOT_FILE = ".knowledge-root.json";
/** Roles that mark a knowledge-base copy. A write there is reverted or lost. */
export const COPY_ROLES = ["mirror", "backup"] as const;
export type CopyRole = (typeof COPY_ROLES)[number];

/** Whether a T3 project value is a folder path. Anything else is a T3 project id. */
export function isFolderPath(value: string): boolean {
  return value.startsWith("/") || value.startsWith("~") || value.startsWith(".");
}

/** Expands a leading `~` and makes the path absolute. */
export function expandFolder(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return resolve(value);
}

/**
 * The knowledge-base copy that holds `folder`: the nearest `.knowledge-root.json`
 * at `folder` or an ancestor whose role is `mirror` or `backup`, else null.
 */
export function knowledgeCopyAt(folder: string): { root: string; role: CopyRole } | null {
  let current = expandFolder(folder);
  for (;;) {
    const role = readRole(join(current, KNOWLEDGE_ROOT_FILE));
    if (role !== null) return (COPY_ROLES as readonly string[]).includes(role) ? { root: current, role: role as CopyRole } : null;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function readRole(file: string): string | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(text) as { role?: unknown };
    return typeof parsed.role === "string" ? parsed.role : "";
  } catch {
    // A marker we cannot parse still marks a knowledge-base root. Treat it as not a copy.
    return "";
  }
}

/** Throws when a configured T3 project folder sits inside a knowledge-base copy. */
export function assertWorkFolder(key: string, envKey: string, value: string, file: string): void {
  if (!isFolderPath(value)) return;
  const copy = knowledgeCopyAt(value);
  if (!copy) return;
  throw new Error(
    `${key} ${value} is inside a knowledge-base ${copy.role} (${join(copy.root, KNOWLEDGE_ROOT_FILE)}), and writes there are reverted. ` +
      `Start threads in a work folder instead: set ${key === "workFolder" ? `"workFolder" (DISPATCHER_WORK_FOLDER)` : `"workFolder" (DISPATCHER_WORK_FOLDER) or "${key}" (${envKey})`} in ${file} to a work folder, such as a scratch folder. ` +
      `Knowledge-base writes go through the central knowledge-system and docs tools.`,
  );
}
