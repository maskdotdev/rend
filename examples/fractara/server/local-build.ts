// Builds the local Go tools. macOS scans every new executable file on its first
// launch, which takes seconds, so unchanged tools keep launching the same file.
import { join } from "node:path";
import { createHash } from "node:crypto";
import { constants, existsSync, readFileSync, writeFileSync } from "node:fs";
import { copyFile, link, lstat, open, rename, rm } from "node:fs/promises";

// One reviewed version of Fractara eagerly builds every dungeon layout even
// in the outdoor seeder. Its only reader is Default(). Let the first call do
// the same work once. Never edit the checkout or guess about a newer version.
const LAYOUT_SOURCE = "0245a973a94c0185bcd6e019ba6aa5783fe3546ef3dfd955a17aa93a440f7c48";

export function previewFlags(server: string, bin: string, stock: boolean): string[] {
  const source = join(server, "internal/world/dungeons/layout/precompute.go");
  if (stock || !existsSync(source)) return [];
  const go = readFileSync(source, "utf8");
  if (createHash("sha256").update(go).digest("hex") !== LAYOUT_SOURCE) return [];
  const deferred = go.replace("import (", 'import (\n\t"sync"')
    .replace("var processRegistry = mustPrecompute()", "var processRegistry = sync.OnceValue(mustPrecompute)")
    .replace("return processRegistry }", "return processRegistry() }");
  const file = join(bin, "precompute.go");
  const overlay = join(bin, "overlay.json");
  writeFileSync(file, deferred);
  writeFileSync(overlay, JSON.stringify({ Replace: { [source]: file } }));
  return ["-overlay", overlay];
}

const COMPARE_BYTES = 1 << 20;

async function sameContent(left: string, right: string): Promise<boolean> {
  await using a = await open(left);
  await using b = await open(right);
  const [x, y] = [Buffer.allocUnsafe(COMPARE_BYTES), Buffer.allocUnsafe(COMPARE_BYTES)];
  for (let at = 0; ; ) {
    const [p, q] = await Promise.all([a.read(x, 0, COMPARE_BYTES, at), b.read(y, 0, COMPARE_BYTES, at)]);
    if (p.bytesRead !== q.bytesRead) return false;
    if (p.bytesRead === 0) return true;
    if (!x.subarray(0, p.bytesRead).equals(y.subarray(0, q.bytesRead))) return false;
    at += p.bytesRead;
  }
}

/** Replaces `output` with a link to the saved file if both are the same program. */
async function reuse(output: string, saved: string): Promise<boolean> {
  // Linking first pins one file, so a rename over `saved` cannot swap what is compared.
  const pinned = `${output}.saved`;
  try {
    await link(saved, pinned);
  } catch {
    return false; // Nothing is saved yet, or links are not allowed here.
  }
  const [ours, theirs] = await Promise.all([lstat(output), lstat(pinned)]);
  // The mode includes the file type.
  if (ours.mode === theirs.mode && ours.uid === theirs.uid && ours.size === theirs.size && await sameContent(output, pinned)) {
    await rename(pinned, output);
    return true;
  }
  await rm(pinned);
  return false;
}

/**
 * Builds one command at `output`, a path private to the calling pool and on the
 * same filesystem as `saved`. Go starts from a copy of the last saved binary,
 * which it keeps if it is current and relinks if not. Call it once per pool.
 *
 * Finished binaries may be shared through hard links, so nothing may write to
 * them in place. `saved` only ever changes by rename, which leaves the file that
 * a running pool launches untouched. Links go away with the pool's directory.
 */
export async function buildLocal(
  command: string[],
  output: string,
  saved: string,
  run: (command: string[]) => Promise<unknown>,
): Promise<string> {
  // An earlier output may be linked to `saved`, and Go may rewrite its output in place.
  await rm(output, { force: true });
  if (existsSync(saved)) await copyFile(saved, output, constants.COPYFILE_FICLONE);
  await run(["go", "build", "-o", output, ...command]);
  if (await reuse(output, saved)) return output;
  const next = `${output}.next`;
  // Saving the launched file itself lets the next pool skip the scan too.
  await link(output, next).catch(() => copyFile(output, next, constants.COPYFILE_FICLONE));
  await rename(next, saved);
  return output;
}
