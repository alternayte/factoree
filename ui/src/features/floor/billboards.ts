import * as THREE from "three";
import {
  CHARACTER_FRAMES,
  CHARACTER_HEIGHT,
  CHARACTER_ROLES,
  CHARACTER_SPRITES,
  FLOOR_TILES,
  SPRITE_BASE,
  STATION_ICONS,
  type CharacterRole,
  type FloorTileName,
  type IconName,
} from "./sprites";

/**
 * docs/specs/factory-floor.md, docs/specs/floor-active.md, docs/specs/floor-growth.md. The retro
 * office look: every machine, crew member and item is a pixel-art cutout that stands upright on
 * the floor. The scene's camera only pans and zooms, never turns, and it is orthographic, so one
 * THREE.Sprite billboard (which always faces the camera, with no perspective distance scaling)
 * reads as a crisp, undistorted 2D sprite from every position on the floor, exactly as the source
 * game assets were drawn. `sizeAttenuation: false` keeps a sprite's world-unit scale constant
 * under the orthographic projection, matching every other object on the floor.
 */

export interface SpriteAssets {
  floor: Record<FloorTileName, THREE.Texture>;
  icons: Record<IconName, THREE.Texture>;
  characters: Record<CharacterRole, { idle: THREE.Texture; run: THREE.Texture }>;
}

const loadTexture = (loader: THREE.TextureLoader, path: string, tiled: boolean): Promise<THREE.Texture> =>
  loader.loadAsync(`${SPRITE_BASE}${path}`).then((texture) => {
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.NearestFilter;
    // A tiled floor texture keeps mipmaps, so it does not shimmer zoomed out; a single icon or
    // character frame never needs one, and skipping them keeps its edges pixel-crisp.
    texture.minFilter = tiled ? THREE.NearestMipmapLinearFilter : THREE.NearestFilter;
    texture.generateMipmaps = tiled;
    if (tiled) {
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
    }
    return texture;
  });

/** Loads every sprite of the scene once, so a line is built without waiting. */
export const loadSprites = async (): Promise<SpriteAssets> => {
  const loader = new THREE.TextureLoader();
  const floorEntries = await Promise.all(
    (Object.keys(FLOOR_TILES) as FloorTileName[]).map(async (name) => [name, await loadTexture(loader, FLOOR_TILES[name], true)] as const),
  );
  const iconEntries = await Promise.all(
    (Object.keys(STATION_ICONS) as IconName[]).map(async (name) => [name, await loadTexture(loader, STATION_ICONS[name], false)] as const),
  );
  const characterEntries = await Promise.all(
    CHARACTER_ROLES.map(async (role) => {
      const spec = CHARACTER_SPRITES[role];
      const [idle, run] = await Promise.all([loadTexture(loader, spec.idle, false), loadTexture(loader, spec.run, false)]);
      return [role, { idle, run }] as const;
    }),
  );
  return {
    floor: Object.fromEntries(floorEntries) as Record<FloorTileName, THREE.Texture>,
    icons: Object.fromEntries(iconEntries) as Record<IconName, THREE.Texture>,
    characters: Object.fromEntries(characterEntries) as Record<CharacterRole, { idle: THREE.Texture; run: THREE.Texture }>,
  };
};

/**
 * A flat, upright cutout of a texture, standing at the origin with its base on the floor. `frames`
 * is the horizontal frame count of an animation strip: the aspect of one frame, not of the whole
 * strip image, sizes the sprite, since `texture.repeat`/`offset` already pick one frame's U range.
 */
export const makeBillboard = (texture: THREE.Texture, height: number, frames = 1): THREE.Sprite => {
  const image = texture.image as { width: number; height: number } | undefined;
  const aspect = image !== undefined && image.height > 0 ? image.width / frames / image.height : 1;
  const material = new THREE.SpriteMaterial({ map: texture, alphaTest: 0.5, depthWrite: true, sizeAttenuation: false });
  const sprite = new THREE.Sprite(material);
  sprite.center.set(0.5, 0);
  sprite.scale.set(height * aspect, height, 1);
  return sprite;
};

/** One character: a down-facing cutout that switches between its idle and run loop, and can tint. */
export interface Character {
  sprite: THREE.Sprite;
  /** `working` plays the run loop (busy, stepping in place); otherwise the idle loop (standing). */
  update: (now: number, working: boolean) => void;
  setTint: (color: number) => void;
  dispose: () => void;
}

const IDLE_FRAME_MS = 220;
const RUN_FRAME_MS = 85;

export const makeCharacter = (textures: { idle: THREE.Texture; run: THREE.Texture }, height = CHARACTER_HEIGHT): Character => {
  // Each instance clones its two textures, so its own animation frame (the texture's offset) never
  // collides with another figure using the same character.
  const idle = textures.idle.clone();
  const run = textures.run.clone();
  idle.repeat.set(1 / CHARACTER_FRAMES, 1);
  run.repeat.set(1 / CHARACTER_FRAMES, 1);
  const sprite = makeBillboard(idle, height, CHARACTER_FRAMES);
  const material = sprite.material;
  let shownFrame = -1;
  let shownRun = false;
  return {
    sprite,
    update: (now, working) => {
      const texture = working ? run : idle;
      const frame = Math.floor(now / (working ? RUN_FRAME_MS : IDLE_FRAME_MS)) % CHARACTER_FRAMES;
      if (frame === shownFrame && working === shownRun) return;
      shownFrame = frame;
      shownRun = working;
      texture.offset.x = frame / CHARACTER_FRAMES;
      if (material.map !== texture) material.map = texture;
    },
    setTint: (color) => material.color.setHex(color),
    dispose: () => {
      idle.dispose();
      run.dispose();
      material.dispose();
    },
  };
};
