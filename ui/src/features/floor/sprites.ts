import type { StationKey } from "./model";

/**
 * docs/specs/factory-floor.md. The retro office pixel-art assets the floor draws, bundled under
 * ui/public so the CSP default-src 'self' holds. Two packs: "Modern Office Revamped" (commercial
 * use allowed; floor tiles and station icons) and "Modern tiles_Free 2" (non-commercial only; the
 * four crew character sprites), used here for this prototype branch by explicit product decision.
 */
export const SPRITE_BASE = "/floor-sprites/";

/** The office floor tile, and the two walkway tiles the belts draw. */
export const FLOOR_TILES = {
  main: "floor/tile.png",
  path: "floor/path.png",
  repairPath: "floor/path-repair.png",
} as const;
export type FloorTileName = keyof typeof FLOOR_TILES;

/** One office prop stands in for each station's machine, and for the reject bin. */
export type IconName = Exclude<StationKey, "yard"> | "bin";
export const STATION_ICONS: Record<IconName, string> = {
  intake: "icons/intake.png",
  refinery: "icons/refinery.png",
  prep: "icons/prep.png",
  workshop: "icons/workshop.png",
  test: "icons/test.png",
  lab: "icons/lab.png",
  inspect: "icons/inspect.png",
  dock: "icons/dock.png",
  gate: "icons/gate.png",
  bin: "icons/bin.png",
};
/** The world height of each icon; its width follows the sprite's own aspect ratio. */
export const ICON_SIZE: Record<IconName, number> = {
  intake: 2,
  refinery: 2.6,
  prep: 2.2,
  workshop: 2.8,
  test: 2.3,
  lab: 2.6,
  inspect: 2.3,
  dock: 2,
  gate: 2.2,
  bin: 1.8,
};

/** The crew: the four named characters of the free pack, one per agent role, and a consultant. */
export const CHARACTER_ROLES = ["refiner", "implementer", "validator", "reviewer", "consultant"] as const;
export type CharacterRole = (typeof CHARACTER_ROLES)[number];
export const CHARACTER_SPRITES: Record<CharacterRole, { idle: string; run: string }> = {
  refiner: { idle: "characters/refiner-idle.png", run: "characters/refiner-run.png" },
  implementer: { idle: "characters/implementer-idle.png", run: "characters/implementer-run.png" },
  validator: { idle: "characters/validator-idle.png", run: "characters/validator-run.png" },
  reviewer: { idle: "characters/reviewer-idle.png", run: "characters/reviewer-run.png" },
  consultant: { idle: "characters/consultant-idle.png", run: "characters/consultant-run.png" },
};
/** Each idle and run strip is a 12-frame loop of square frames, down-facing. */
export const CHARACTER_FRAMES = 12;
/** The world height a character sprite stands at. Twice a station icon's own body height, so the
 * crew reads clearly next to the machines and the crates. */
export const CHARACTER_HEIGHT = 3.2;

/** The agent role at each station that has one (docs/specs/floor-growth.md STATION_CREW). */
export const AGENT_ROLE: Partial<Record<StationKey, CharacterRole>> = {
  refinery: "refiner",
  workshop: "implementer",
  lab: "validator",
  inspect: "reviewer",
};
