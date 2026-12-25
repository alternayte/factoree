/**
 * Draws each Mermaid code block of the page. The block keeps its source in the HTML, so a reader
 * with no JavaScript and an agent get the text. The library loads only on a page with a diagram.
 */
const sourceOf = (pre: HTMLElement): string =>
  [...pre.querySelectorAll<HTMLElement>(".ec-line")].map((line) => line.textContent?.replace(/\n$/, "") ?? "").join("\n");

const token = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const themeVariables = () => ({
  fontFamily: "Geist Sans, system-ui, sans-serif",
  fontSize: "15px",
  background: token("--diagram-ground"),
  primaryColor: token("--diagram-node"),
  primaryTextColor: token("--sl-color-white"),
  primaryBorderColor: token("--diagram-border"),
  secondaryColor: token("--diagram-node-2"),
  tertiaryColor: token("--diagram-ground"),
  lineColor: token("--diagram-line"),
  textColor: token("--sl-color-gray-1"),
  clusterBkg: token("--diagram-cluster"),
  clusterBorder: token("--diagram-border"),
  edgeLabelBackground: token("--diagram-ground"),
  noteBkgColor: token("--diagram-node-2"),
  noteTextColor: token("--sl-color-white"),
  noteBorderColor: token("--diagram-border"),
  actorBkg: token("--diagram-node"),
  actorBorder: token("--diagram-border"),
  signalColor: token("--diagram-line"),
  signalTextColor: token("--sl-color-gray-1"),
  labelBoxBkgColor: token("--diagram-node-2"),
  activationBkgColor: token("--sl-color-accent-low"),
  activationBorderColor: token("--sl-color-accent"),
});

/** The share of its natural size below which the text of a diagram is too small to read. */
const READABLE = 0.75;

/** The same flowchart in the other direction, or null for a diagram of another kind. */
const turned = (source: string): string | null => {
  if (/^flowchart LR\b/m.test(source)) return source.replace(/^flowchart LR\b/m, "flowchart TD");
  if (/^flowchart (TD|TB)\b/m.test(source)) return source.replace(/^flowchart (TD|TB)\b/m, "flowchart LR");
  return null;
};

const widthOf = (svg: string): number => Number(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+)/.exec(svg)?.[1] ?? 0);

const diagrams = [...document.querySelectorAll<HTMLElement>('pre[data-language="mermaid"]')].map((pre) => {
  const block = pre.closest<HTMLElement>(".expressive-code") ?? pre;
  const figure = document.createElement("div");
  figure.className = "diagram";
  return { source: sourceOf(pre), block, figure };
});

if (diagrams.length > 0) {
  // The first code block of a page holds the stylesheet of all of them. It must outlive a replaced block.
  for (const { block } of diagrams) document.head.append(...block.querySelectorAll('link[rel="stylesheet"]'));
  const { default: mermaid } = await import("mermaid");
  let pass = 0;
  const draw = async (): Promise<void> => {
    pass += 1;
    await document.fonts.ready;
    mermaid.initialize({ startOnLoad: false, theme: "base", themeVariables: themeVariables(), securityLevel: "strict", flowchart: { curve: "basis", padding: 14 }, sequence: { mirrorActors: false } });
    for (const [index, diagram] of diagrams.entries()) {
      if (!diagram.figure.isConnected) diagram.block.replaceWith(diagram.figure);
      const style = getComputedStyle(diagram.figure);
      const room = diagram.figure.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      let { svg } = await mermaid.render(`diagram-${pass}-${index}`, diagram.source);
      // A flowchart that is too wide for the column is drawn in the other direction when that is narrower.
      const other = widthOf(svg) * READABLE > room ? turned(diagram.source) : null;
      if (other !== null) {
        const second = await mermaid.render(`diagram-${pass}-${index}-turned`, other);
        if (widthOf(second.svg) < widthOf(svg)) svg = second.svg;
      }
      diagram.figure.innerHTML = svg;
      // What is still too wide scrolls inside its frame.
      const drawn = diagram.figure.querySelector("svg");
      if (drawn !== null) drawn.style.minWidth = `${Math.round(widthOf(svg) * READABLE)}px`;
    }
  };
  await draw();
  new MutationObserver(() => void draw()).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
}
