// Loaded into the API of the demo install. It answers the Sayso of the demo company, whose address does
// not exist, so the product page can show the mode of each repository.
const MODES: Record<string, string> = { "acme/shop-api": "gate", "acme/shop-web": "comment", "acme/storefront-theme": "shadow" };

const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.host !== "sayso.acme.example") return real(input, init);
  const repository = url.searchParams.get("repository");
  return Promise.resolve(Response.json({ version: "0.6.0", app_slug: "sayso-acme", ...(repository === null ? {} : { mode: MODES[repository] ?? "off" }) }));
};
