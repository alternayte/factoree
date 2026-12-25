// A small picture of the invented shop, which stands in for the screenshot that an explorer took.
import { loadSharp } from "./sharp.js";

const text = (x: number, y: number, size: number, fill: string, value: string, weight = 400): string =>
  `<text x="${x}" y="${y}" font-family="Helvetica, Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}">${value}</text>`;
const box = (x: number, y: number, width: number, height: number, fill: string, stroke = fill): string =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="6" fill="${fill}" stroke="${stroke}"/>`;

const page = (width: number, height: number, body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width * 2}" height="${height * 2}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#fbfaf7"/>${body}</svg>`;

const png = (svg: string): Promise<Buffer> => loadSharp()(Buffer.from(svg)).png({ palette: true, compressionLevel: 9, effort: 7, dither: 0 }).toBuffer();

/** The address form after a save with an empty name: a server error, and no message. */
export const addressPicture = (): Promise<Buffer> =>
  png(
    page(
      900,
      460,
      [
        box(0, 0, 900, 56, "#1f2a24"),
        text(28, 35, 18, "#ffffff", "Acme Home", 700),
        text(720, 35, 14, "#cfd8d2", "Account    Cart (2)"),
        text(60, 108, 24, "#1f2a24", "Edit address", 700),
        text(60, 148, 13, "#5c665f", "Name"),
        box(60, 158, 380, 38, "#ffffff", "#c9cec9"),
        text(60, 226, 13, "#5c665f", "Street"),
        box(60, 236, 380, 38, "#ffffff", "#c9cec9"),
        text(74, 260, 14, "#1f2a24", "14 Harbour Street"),
        text(60, 304, 13, "#5c665f", "Post code"),
        box(60, 314, 180, 38, "#ffffff", "#c9cec9"),
        text(74, 338, 14, "#1f2a24", "20457"),
        box(60, 384, 150, 42, "#2f6b4f"),
        text(84, 410, 15, "#ffffff", "Save address", 700),
        box(500, 158, 340, 92, "#fdecea", "#e3a49c"),
        text(520, 192, 15, "#8f2b1f", "500 Internal Server Error", 700),
        text(520, 220, 13, "#8f2b1f", "PUT /api/addresses/7"),
      ].join(""),
    ),
  );

/** The cart at the width of a phone, where the cookie bar lies over the button. */
export const cartPicture = (): Promise<Buffer> =>
  png(
    page(
      420,
      620,
      [
        box(0, 0, 420, 52, "#1f2a24"),
        text(20, 33, 17, "#ffffff", "Acme Home", 700),
        text(24, 94, 22, "#1f2a24", "Your cart", 700),
        ...[["Linen cushion, sand", "2 x 24.00"], ["Oak side table", "1 x 189.00"], ["Beeswax candle, set of 4", "1 x 18.50"]].map(([name, price], index) => box(24, 116 + index * 84, 56, 56, "#e3dfd3") + text(96, 140 + index * 84, 15, "#1f2a24", name!, 700) + text(96, 162 + index * 84, 13, "#5c665f", price!)),
        text(24, 398, 16, "#1f2a24", "Total", 700),
        text(318, 398, 16, "#1f2a24", "255.50", 700),
        box(24, 494, 372, 48, "#2f6b4f"),
        text(150, 524, 16, "#ffffff", "Go to checkout", 700),
        `<rect x="0" y="500" width="420" height="120" fill="#2b2f36"/>`,
        text(20, 540, 14, "#ffffff", "We use cookies to keep your cart."),
        box(20, 560, 110, 36, "#ffffff"),
        text(46, 583, 14, "#2b2f36", "Accept", 700),
      ].join(""),
    ),
  );
