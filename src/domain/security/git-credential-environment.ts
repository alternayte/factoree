/**
 * Builds the git environment that carries a repository credential. The credential never reaches
 * the process argument list, because `ps` and `/proc/<pid>/cmdline` are world readable. SDD
 * section 30 forbids that exposure. The environment of a process is readable by the same user
 * only, so it is the safe carrier.
 *
 * The module sits in `src/domain/security` because three callers need it and no two of them may
 * import each other: the trusted checkout of the publication, the sandbox checkout of a Run, and
 * the repository reader of context discovery. One copy keeps the three from drifting apart.
 *
 * A local path remote needs no header. The header is harmless on such a remote. This function
 * returns an empty environment only when the caller supplies no token or no `http` URL.
 */
export const credentialEnvironment = (
  cloneUrl: string,
  token: string | undefined,
): Record<string, string> => {
  if (token === undefined || token === "") return {};
  let origin: string;
  try {
    const parsed = new URL(cloneUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return {};
    origin = parsed.origin;
  } catch {
    return {};
  }
  const basic = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${origin}/.extraheader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
  };
};

/**
 * The environment of a git command on the worker. The worker environment holds the App private
 * key, the secret key and the admin token, so git and anything git starts receive none of it,
 * and no global or system git config applies.
 */
export const isolatedGitEnvironment = (home: string): Record<string, string> => ({
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: home,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  // docs/specs/secret-in-patch.md. A `refs/replace` object must not change what a trusted read sees.
  GIT_NO_REPLACE_OBJECTS: "1",
});
