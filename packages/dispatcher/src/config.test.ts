import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadConfig } from "./config";

/** A temp tree: a knowledge-base copy with the given role, and a plain work folder. */
function tree(role: string) {
  const root = mkdtempSync(join(tmpdir(), "dispatcher-config-"));
  const copy = join(root, "knowledge-base");
  const nested = join(copy, "areas", "docs");
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(copy, ".knowledge-root.json"), JSON.stringify({ kind: "knowledge-root", role }));
  const work = join(root, "scratch", "dispatcher");
  mkdirSync(work, { recursive: true });
  return { root, copy, nested, work };
}

function env(root: string, settings: Record<string, unknown>): Record<string, string> {
  const file = join(root, "config.json");
  writeFileSync(file, JSON.stringify({ surfaces: ["docs"], docsProject: "kb-1", canvasT3Project: root, promptT3Project: root, ...settings }));
  return { DISPATCHER_CONFIG: file };
}

test("refuses a t3Project inside a knowledge-base mirror or backup, and names the work-folder fix", async () => {
  for (const role of ["mirror", "backup"]) {
    const { root, nested } = tree(role);
    const load = loadConfig(env(root, { t3Project: nested }));
    await expect(load).rejects.toThrow(`t3Project ${nested} is inside a knowledge-base ${role}`);
    await expect(load).rejects.toThrow(/set "workFolder" \(DISPATCHER_WORK_FOLDER\) or "t3Project"/);
    await expect(load).rejects.toThrow(/knowledge-system and docs tools/);
  }
});

test("refuses a mirror t3Project from the env var too, even when the file names a work folder", async () => {
  const { root, copy, work } = tree("mirror");
  const load = loadConfig({ ...env(root, { t3Project: work }), DISPATCHER_T3_PROJECT: copy });
  await expect(load).rejects.toThrow(`t3Project ${copy} is inside a knowledge-base mirror`);
});

test("starts docs threads in a normal work folder, and workFolder wins over t3Project", async () => {
  const { root, work } = tree("mirror");
  expect((await loadConfig(env(root, { t3Project: work }))).t3Project).toBe(work);
  const other = join(root, "scratch");
  const config = await loadConfig(env(root, { t3Project: other, workFolder: work }));
  expect(config.t3Project).toBe(work);
  expect(config.workFolder).toBe(work);
});

test("accepts a folder under a knowledge root whose role is not a copy, and a T3 project id", async () => {
  const { root, nested } = tree("primary");
  expect((await loadConfig(env(root, { t3Project: nested }))).t3Project).toBe(nested);
  expect((await loadConfig(env(root, { t3Project: "project-abc123" }))).t3Project).toBe("project-abc123");
});

test("a workFolder fixes a stale mirror t3Project: the refusal's own fix starts", async () => {
  const { root, copy, work } = tree("mirror");
  const fromFile = await loadConfig(env(root, { t3Project: copy, workFolder: work }));
  expect(fromFile.t3Project).toBe(work);
  const fromEnv = await loadConfig({ ...env(root, { t3Project: copy }), DISPATCHER_WORK_FOLDER: work });
  expect(fromEnv.t3Project).toBe(work);
  await expect(loadConfig(env(root, { t3Project: work, workFolder: copy }))).rejects.toThrow(`workFolder ${copy} is inside a knowledge-base mirror`);
});

test("a refused workFolder names the setting once", async () => {
  const { root, copy, work } = tree("mirror");
  const load = loadConfig(env(root, { t3Project: work, workFolder: copy }));
  await expect(load).rejects.toThrow(/set "workFolder" \(DISPATCHER_WORK_FOLDER\) in /);
});
