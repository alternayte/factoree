/**
 * docs/specs/qa-sweep.md, DI-21.616. A sign that the app broke while a check ran: an error that no
 * code of the page caught, a response of 500 or more from the preview, or a preview that stopped.
 * Each check records them. Only an entry with `failOnFault` fails on them.
 *
 * docs/specs/caught-crash.md. A `caught_error` is an error that the page wrote to its console. It
 * counts only beside a failed step, because other code can log an error while the page works.
 */
export type FaultSignal =
  | { kind: "page_error"; route: string; message: string }
  | { kind: "caught_error"; route: string; message: string }
  | { kind: "server_error"; route: string; method: string; status: number }
  | { kind: "crash"; message: string };

const MAX_MESSAGE = 300;

/** A text with each id, number, address and quoted value replaced, so one fault reads the same in each run. */
export const withoutValues = (text: string): string =>
  text
    .replace(/https?:\/\/[^\s/'"]+/gi, "")
    .replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi, "#")
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{12,}\b/gi, "#")
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_MESSAGE);

/** The path of a URL without its query, or the text itself when it is no URL. */
export const routeOf = (url: string): string => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};

/** The text that is equal for the same fault in two runs. */
export const signatureOf = (signal: FaultSignal): string => {
  switch (signal.kind) {
    case "page_error":
    case "caught_error":
      return `${signal.kind} ${withoutValues(signal.route)} ${withoutValues(signal.message)}`;
    case "server_error":
      return `server_error ${signal.method} ${withoutValues(signal.route)} ${String(signal.status)}`;
    case "crash":
      return "crash";
  }
};

const shortened = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= MAX_MESSAGE ? flat : `${flat.slice(0, MAX_MESSAGE - 1)}…`;
};

/** One sentence per signal, for a reason that a person reads. */
export const describeSignal = (signal: FaultSignal): string => {
  switch (signal.kind) {
    case "page_error":
      return `The page ${signal.route} raised an error that nothing caught: ${shortened(signal.message)}.`;
    case "caught_error":
      return `The page ${signal.route} broke, and the app caught the error itself: ${shortened(signal.message)}.`;
    case "server_error":
      return `${signal.method} ${signal.route} answered ${String(signal.status)}.`;
    case "crash":
      return `The app stopped: ${shortened(signal.message)}.`;
  }
};
