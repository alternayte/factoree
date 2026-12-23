import type { StackFrame } from "~/domain/error-watch/error-tool.js";

/** A stack trace over this is cut, so a hostile text costs no time. */
const MAX_LINES = 400;
const MAX_LINE = 500;

/** `Class.method(File.java:12)`: the file has no folder there, and the class name gives it. */
const JAVA = /^\s*at\s+([\w.$<>]+)\.[\w$<>]+\(([\w$]+\.(?:java|kt|scala|groovy)):(\d+)\)/;
const PYTHON = /^\s*File "([^"]+)", line (\d+)(?:, in (.+))?/;
/** `at name (path:12:3)`, `at path:12:3`, `in /path/File.cs:line 12`, `path.rb:12:in name`, `/path/file.go:12 +0x1d`. */
const PATH = /((?:[A-Za-z]:)?[\w@$.~+ /\\-]*[\w)\]]\.[A-Za-z]{1,6}):(?:line )?(\d+)/;
const LIBRARY = /node_modules|site-packages|dist-packages|[/\\]vendor[/\\]|[/\\]gems[/\\]|node:internal|\/usr\/(?:local\/)?(?:lib|go)|\.m2[/\\]|\.nuget/;

/**
 * The frames of a stack trace that the tool gives as one text, the one that failed first. Python writes
 * the newest frame last. A line of an unknown form gives no frame.
 */
export const framesOfText = (stack: string): StackFrame[] => {
  const frames: StackFrame[] = [];
  let python = false;
  for (const raw of stack.split("\n").slice(0, MAX_LINES)) {
    const line = raw.slice(0, MAX_LINE);
    const java = JAVA.exec(line);
    if (java !== null) {
      const folders = java[1]!.split(".").slice(0, -1).join("/");
      frames.push({ file: folders === "" ? java[2]! : `${folders}/${java[2]!}`, line: Number(java[3]), function: java[1]!, inApp: !/^(?:java|javax|jdk|sun|kotlin|scala|org\.springframework)\./.test(java[1]!) });
      continue;
    }
    const py = PYTHON.exec(line);
    if (py !== null) {
      python = true;
      frames.push({ file: py[1]!, line: Number(py[2]), function: py[3]?.trim() ?? null, inApp: !LIBRARY.test(py[1]!) });
      continue;
    }
    const path = PATH.exec(line);
    if (path === null) continue;
    const file = path[1]!.replace(/^\s*(?:at|in)\s+/, "").trim();
    const called = /^\s*at\s+(?:async\s+)?([^\s(]+)\s+(?:\(|in\s)/.exec(line)?.[1] ?? null;
    frames.push({ file, line: Number(path[2]), function: called, inApp: !LIBRARY.test(file) });
  }
  return python ? frames.reverse() : frames;
};
