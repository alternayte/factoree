import { lookup as resolve } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

/** An address that is not on the public internet. The message names the host only. */
export class NonPublicAddressError extends Error {
  constructor(host: string) {
    super(`${host} does not resolve to a public address`);
    this.name = "NonPublicAddressError";
  }
}

/** The part of `fetch` that a credential test uses. */
export type HttpGet = (
  url: string,
  init: { headers: Record<string, string>; redirect: "manual"; signal: AbortSignal },
) => Promise<{ status: number; headers: Headers }>;

const reserved = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) {
  reserved.addSubnet(network, prefix, "ipv4");
}
// Teredo and the other protocol assignments, the documentation range, and 6to4, which holds an IPv4 address.
reserved.addSubnet("2001::", 23, "ipv6");
reserved.addSubnet("2001:db8::", 32, "ipv6");
reserved.addSubnet("2002::", 16, "ipv6");
const global = new BlockList();
global.addSubnet("2000::", 3, "ipv6");

// RFC 6052. DNS64 puts the IPv4 address of a host in the last 32 bits, and NAT64 connects to that address.
const nat64 = new BlockList();
nat64.addSubnet("64:ff9b::", 96, "ipv6");

/** The IPv4 address inside a NAT64 address. `URL` writes each form of the address as `64:ff9b::<hex>:<hex>`. */
const embeddedIpv4 = (address: string): string => {
  const groups = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::")[1]!.split(":");
  const [high, low] = [groups.at(-2), groups.at(-1)].map((group) => Number.parseInt(group === undefined || group === "" ? "0" : group, 16));
  return [high! >> 8, high! & 255, low! >> 8, low! & 255].join(".");
};

/** True for an address on the public internet. A NAT64 address counts as the IPv4 address inside it. Every IPv6 address outside 2000::/3 is refused. */
export const isPublicAddress = (address: string): boolean => {
  const family = isIP(address);
  if (family === 4) return !reserved.check(address, "ipv4");
  if (family === 6 && nat64.check(address, "ipv6")) return !reserved.check(embeddedIpv4(address), "ipv4");
  return family === 6 && global.check(address, "ipv6") && !reserved.check(address, "ipv6");
};

/** The connection uses the address that this lookup checked, so a second DNS answer cannot change it. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  resolve(hostname, { ...options, all: true }, (error, addresses) => {
    if (error !== null) return callback(error, "", 0);
    const first = addresses[0];
    if (first === undefined || !addresses.every((entry) => isPublicAddress(entry.address))) return callback(new NonPublicAddressError(hostname), "", 0);
    return options.all === true ? callback(null, addresses) : callback(null, first.address, first.family);
  });
};

/**
 * docs/specs/host-credential-health.md, DI-21.585. One HTTPS GET to a public address. It never follows
 * a redirect, so a header goes to the named host only, and it reads no body.
 */
export const publicGet: HttpGet = (url, init) =>
  new Promise((done, fail) => {
    const target = new URL(url);
    if (target.protocol !== "https:") return fail(new Error("the request needs https"));
    if (isIP(target.hostname.replace(/^\[|\]$/g, "")) !== 0 && !isPublicAddress(target.hostname.replace(/^\[|\]$/g, ""))) {
      return fail(new NonPublicAddressError(target.hostname));
    }
    const sent = request(
      target,
      { method: "GET", agent: false, headers: { "user-agent": "factoree", accept: "*/*", ...init.headers }, lookup: publicLookup, signal: init.signal },
      (response) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
        done({ status: response.statusCode ?? 0, headers });
        response.destroy();
      },
    );
    sent.on("error", fail);
    sent.end();
  });
