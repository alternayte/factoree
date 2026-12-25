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

const diagrams = [...document.querySelectorAll<HTMLElement>('pre[data-language="mermaid"]')].map((pre) => {
  const block = pre.closest<HTMLElement>(".expressive-code") ?? pre;
  const figure = document.createElement("div");
  figure.className = "diagram";
  return { source: sourceOf(pre), block, figure };
});

if (diagrams.length > 0) {
  const { default: mermaid } = await import("mermaid");
  let pass = 0;
  const draw = async (): Promise<void> => {
    pass += 1;
    await document.fonts.ready;
    mermaid.initialize({ startOnLoad: false, theme: "base", themeVariables: themeVariables(), securityLevel: "strict", flowchart: { curve: "basis", padding: 14 }, sequence: { mirrorActors: false } });
    for (const [index, diagram] of diagrams.entries()) {
      const { svg } = await mermaid.render(`diagram-${pass}-${index}`, diagram.source);
      diagram.figure.innerHTML = svg;
      if (!diagram.figure.isConnected) diagram.block.replaceWith(diagram.figure);
    }
  };
  await draw();
  new MutationObserver(() => void draw()).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
}
