import type { Command, ProcessRef, Sandbox, SandboxRef } from "./sandbox.js";
import { DOCKER_RUNTIME_DIR } from "./services.js";

/** The folders where rootless Docker keeps its images and volumes. `sandbox/factoree-docker-start` chooses one. */
const DOCKER_DATA = ["/var/lib/kiln-data", "/home/agent/.local/share/docker"];

/** The tools of the sandbox image. The mise shims of the checkout read a config that the session cannot open. */
const TOOL_PATH = "/opt/factoree/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/**
 * Covers each folder with an empty one that no one can open, then gives up the rights to undo it: the
 * command runs in one more user namespace, as the user that it was. $1 is the number of folders.
 */
const HIDE = [
  "set -eu",
  'uid="$1"; gid="$2"; count="$3"; shift 3',
  'while [ "$count" -gt 0 ]; do',
  '  if [ -d "$1" ]; then mount -t tmpfs -o mode=000,size=4k none "$1"; fi',
  "  shift; count=$((count - 1))",
  "done",
  "unset MISE_CONFIG_FILE DOCKER_HOST",
  `export PATH=${TOOL_PATH}`,
  'exec unshare --user --map-user="$uid" --map-group="$gid" -- "$@"',
].join("\n");

const NAMESPACE = ["--user", "--map-root-user", "--mount", "--pid", "--fork", "--kill-child", "--mount-proc"];

/** The command in its own user, mount and process namespace. Exported for the test. */
export const hiddenCommand = (folders: readonly string[], command: Pick<Command, "file" | "args">): Pick<Command, "file" | "args"> => ({
  file: "sh",
  args: ["-c", `exec unshare ${NAMESPACE.join(" ")} -- sh -c "$0" sh "$(id -u)" "$(id -g)" "$@"`, HIDE, String(folders.length), ...folders, command.file, ...command.args],
});

/**
 * docs/specs/qa-sweep.md, DI-21.618. The folders that an explorer must not open: each checkout, the
 * records of Factoree beside them, and the socket and the data of Docker, which can hold the source too.
 * The session keeps its own folder and the files that its runner writes for it.
 */
export const sourceFoldersOf = async (sandbox: Sandbox, ref: SandboxRef, sessionFolder: string): Promise<string[]> => {
  const kept = [sessionFolder, `${ref.workspacePath}/.factoree`, `${ref.workspacePath}/.factoree/prompt`, `${ref.workspacePath}/.factoree/models`];
  const listed = await sandbox.exec(ref, {
    file: "sh",
    args: ["-c", 'for each in "$0"/* "$0"/.[!.]* "$0"/.factoree/*; do if [ -d "$each" ]; then printf "%s\\n" "$each"; fi; done', ref.workspacePath],
    cwd: "/",
    isolated: true,
  });
  if (listed.exitCode !== 0) throw new Error("the folders of the sandbox were not listed");
  const inside = listed.stdout.split("\n").filter((folder) => folder !== "" && !kept.includes(folder));
  return [...inside, DOCKER_RUNTIME_DIR, ...DOCKER_DATA];
};

/** The outer process of a hidden command. The kernel ends everything inside with it. */
const STOP = ["pkill", "-KILL", "-f", `^unshare ${NAMESPACE.slice(0, 2).join(" ")}`] as const;

/** The sandbox as a session sees it whose processes cannot open `folders`. */
export const sourceHidingSandbox = (sandbox: Sandbox, folders: readonly string[]): Sandbox =>
  new Proxy(sandbox, {
    get(target, key) {
      if (key === "startProcess") {
        return (ref: SandboxRef, command: Command): Promise<ProcessRef> => target.startProcess(ref, { ...command, ...hiddenCommand(folders, command) });
      }
      if (key === "cancelProcess") {
        // The first process of a namespace can ignore the signal of the adapter. Without this, a hung session goes on beside the next one.
        return async (ref: SandboxRef, process: ProcessRef): Promise<void> => {
          await target.cancelProcess(ref, process);
          const [file, ...args] = STOP;
          await target.exec(ref, { file, args, cwd: "/", isolated: true });
        };
      }
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? (value.bind(target) as unknown) : value;
    },
  });

/**
 * True when a process with the session's own limits cannot read `file`. A sandbox that cannot hide it
 * answers false, and then no explorer starts.
 */
export const hidesFile = async (sandbox: Sandbox, ref: SandboxRef, folders: readonly string[], file: string): Promise<boolean> => {
  const probe = hiddenCommand(folders, { file: "sh", args: ["-c", 'if head -c 1 -- "$0" >/dev/null 2>&1; then echo open; else echo hidden; fi', file] });
  const [seen, plain] = [await sandbox.exec(ref, { ...probe, cwd: "/", isolated: true }), await sandbox.exec(ref, { file: "test", args: ["-r", file], cwd: "/", isolated: true })];
  return seen.exitCode === 0 && seen.stdout.trim() === "hidden" && plain.exitCode === 0;
};
