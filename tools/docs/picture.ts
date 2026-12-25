// The invented shop as small pages. The camera of Factoree takes its real screenshots and videos of
// them, so a picture of the documentation shows what a finding shows.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright";
import { PlaywrightBrowserDriver } from "~/adapters/browser/playwright/playwright-browser-driver.js";
import type { BrowserStep } from "~/domain/validation/validation-plan.js";

const STYLE = `
  * { box-sizing: border-box; margin: 0 }
  body { font: 16px/1.5 Helvetica, Arial, sans-serif; color: #1f2a24; background: #fbfaf7 }
  header { display: flex; align-items: center; gap: 28px; padding: 18px 40px; background: #1f2a24; color: #cfd8d2 }
  header b { color: #fff; font-size: 21px; margin-right: auto }
  main { max-width: 760px; margin: 0 auto; padding: 44px 40px }
  h1 { font-size: 30px; margin-bottom: 24px }
  label { display: block; margin-bottom: 20px; color: #5c665f; font-size: 14px }
  input { display: block; width: 100%; margin-top: 6px; padding: 11px 14px; font: inherit; font-size: 16px; color: #1f2a24; background: #fff; border: 1px solid #c9cec9; border-radius: 6px }
  button { padding: 11px 22px; font: 700 16px Helvetica, Arial, sans-serif; color: #fff; background: #2f6b4f; border: 0; border-radius: 6px }
  li { display: flex; align-items: center; gap: 18px; padding: 16px 0; border-bottom: 1px solid #e3dfd3 }
  li b { flex: 1 }
  li button { color: #1f2a24; background: #e3dfd3; font-weight: 400; padding: 8px 14px }
  ul { padding: 0; margin-bottom: 26px }
  .total { display: flex; justify-content: space-between; font-size: 21px; font-weight: 700; margin-bottom: 26px }
  .cookies { position: fixed; inset: auto 0 0; padding: 20px; color: #fff; background: #2b2f36 }
  .cookies button { display: block; margin-top: 12px; color: #2b2f36; background: #fff }
`;
const page = (body: string, script = ""): string =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Acme Home</title><style>${STYLE}</style><header><b>Acme Home</b><span>Account</span><span>Cart (2)</span></header><main>${body}</main><script>${script}</script></html>`;

const PAGES: Record<string, string> = {
  "/account/addresses/7": page(
    `<h1>Edit address</h1><form><label>Name<input name="name" value="Sam Miller"></label><label>Street<input value="14 Harbour Street"></label><label>Post code<input value="20457"></label><button>Save address</button></form>`,
    `document.forms[0].addEventListener("submit", (event) => { event.preventDefault(); fetch("/api/addresses/7", { method: "PUT" }); });`,
  ),
  "/cart": page(
    `<h1>Your cart</h1><ul><li><b>Linen cushion, sand</b><span id="count">2 x 24.00</span><button aria-label="Remove one" onclick="document.getElementById('count').textContent = '1 x 24.00'">Remove one</button></li><li><b>Oak tray</b><span>1 x 49.50</span></li></ul><p class="total" data-total><span>Total</span> <span>97.50</span></p><button>Go to checkout</button>`,
  ),
  "/cart-phone": page(`<h1>Your cart</h1><ul><li><b>Linen cushion, sand</b><span>2 x 24.00</span></li><li><b>Oak side table</b><span>1 x 189.00</span></li></ul><p class="total"><span>Total</span><span>237.00</span></p><button style="width:100%">Go to checkout</button><div class="cookies">We use cookies to keep your cart.<button>Accept</button></div>`),
};

const withShop = async <T>(work: (baseUrl: string) => Promise<T>): Promise<T> => {
  const server = createServer((request, response) => {
    const body = PAGES[request.url ?? ""];
    response.writeHead(body === undefined ? 500 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await work(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
};

/** The last screenshot and the video of one reproduction. */
export const replayOnShop = (steps: BrowserStep[]): Promise<{ image: Buffer; video: Buffer }> =>
  withShop(async (baseUrl) => {
    const { artifacts } = await new PlaywrightBrowserDriver().run({ baseUrl, steps, captureVideo: true, captureTrace: false, timeoutMs: 20_000, stepTimeoutMs: 1_500, settleMs: 500 });
    const of = (kind: string): Buffer => Buffer.from(artifacts.findLast((artifact) => artifact.kind === kind)!.bytes);
    return { image: of("screenshot"), video: of("video") };
  });

/** The cart at the width of a phone, where the cookie bar lies over the button, as an explorer takes it. */
export const cartOnPhone = (): Promise<Buffer> =>
  withShop(async (baseUrl) => {
    const browser = await chromium.launch({ headless: true });
    try {
      const phone = await browser.newPage({ viewport: { width: 420, height: 490 }, deviceScaleFactor: 2 });
      await phone.goto(`${baseUrl}/cart-phone`);
      return await phone.screenshot();
    } finally {
      await browser.close();
    }
  });
