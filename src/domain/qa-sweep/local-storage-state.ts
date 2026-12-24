interface StoredCookie {
  name: string;
  domain: string;
  secure?: boolean;
  sameSite?: string;
  [field: string]: unknown;
}

/**
 * docs/specs/qa-sweep.md. The browser state of an account that signed in at the public URL of the
 * preview, for a browser inside the sandbox that opens the same app at `localhost`. A cookie or a
 * storage entry of another host stays as it is.
 */
export const localStorageState = (state: string, exposedUrl: string, localUrl: string): string => {
  const exposed = new URL(exposedUrl);
  const local = new URL(localUrl);
  const { cookies = [], origins = [] } = JSON.parse(state) as { cookies?: StoredCookie[]; origins?: Array<{ origin: string; [field: string]: unknown }> };
  const isOwn = (domain: string): boolean => {
    const name = domain.replace(/^\./, "");
    return exposed.hostname === name || exposed.hostname.endsWith(`.${name}`);
  };
  return JSON.stringify({
    cookies: cookies.map((cookie) => {
      if (!isOwn(cookie.domain)) return cookie;
      // The browser takes a cookie with one of these name prefixes only when it is secure, and localhost counts as secure.
      if (/^__(Host|Secure)-/.test(cookie.name) || local.protocol === "https:") return { ...cookie, domain: local.hostname };
      return { ...cookie, domain: local.hostname, secure: false, sameSite: cookie.sameSite === "None" ? "Lax" : cookie.sameSite };
    }),
    origins: origins.map((entry) => (entry.origin === exposed.origin ? { ...entry, origin: local.origin } : entry)),
  });
};
