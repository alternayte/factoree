import type { Sandbox, SandboxRef } from "./sandbox.js";

/** The largest file that Factoree reads from a sandbox, such as a coverage report of a large repository. */
export const MAX_SANDBOX_FILE_BYTES = 64 * 1024 * 1024;

/** One command prints this many bytes as base64, about 5.4 MiB. Kiln keeps the last 8 MiB of an output. */
const CHUNK_BYTES = 4 * 1024 * 1024;

export type SandboxFile = { kind: "text"; text: string } | { kind: "missing" } | { kind: "too_large"; bytes: number };

/** The size on the first line, then the first chunk, so a small file takes one command. */
const FIRST = '[ -f "$0" ] || exit 1; wc -c < "$0" && head -c "$1" "$0" | base64';
const NEXT = 'tail -c "+$1" "$0" | head -c "$2" | base64';

/**
 * DI-21.564. Reads a text file at an absolute path in chunks. Kiln fails a command that prints more
 * than it keeps, so one `cat` of a large report throws there. The chunks travel as base64: a cut inside
 * a character changes nothing, and the text comes back byte for byte on each provider.
 */
export const readSandboxFile = async (sandbox: Sandbox, ref: SandboxRef, path: string, maxBytes = MAX_SANDBOX_FILE_BYTES): Promise<SandboxFile> => {
  const shell = (script: string, ...args: string[]) => sandbox.exec(ref, { file: "/bin/sh", args: ["-c", script, path, ...args], cwd: "/", isolated: true });
  const first = await shell(FIRST, String(CHUNK_BYTES));
  if (first.exitCode !== 0) return { kind: "missing" };
  const end = first.stdout.indexOf("\n");
  const bytes = Number(first.stdout.slice(0, end).trim());
  if (end === -1 || !Number.isInteger(bytes)) throw new Error(`the sandbox gave no size for ${path}`);
  if (bytes > maxBytes) return { kind: "too_large", bytes };
  const chunks = [Buffer.from(first.stdout.slice(end + 1), "base64")];
  for (let offset = CHUNK_BYTES; offset < bytes; offset += CHUNK_BYTES) {
    const next = await shell(NEXT, String(offset + 1), String(CHUNK_BYTES));
    if (next.exitCode !== 0) throw new Error(`the sandbox stopped the read of ${path} at byte ${String(offset)}`);
    chunks.push(Buffer.from(next.stdout, "base64"));
  }
  const content = Buffer.concat(chunks);
  if (content.length !== bytes) throw new Error(`the file ${path} changed while Factoree read it`);
  return { kind: "text", text: content.toString("utf8") };
};

/** Why Factoree does not read a file over the cap. */
export const tooLargeLine = (name: string, bytes: number): string =>
  `${name} has ${String(Math.ceil(bytes / 1024 / 1024))} MiB, and Factoree reads at most ${String(MAX_SANDBOX_FILE_BYTES / 1024 / 1024)} MiB`;
