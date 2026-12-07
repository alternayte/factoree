# Floor sprite provenance and licences

docs/specs/factory-floor.md. These pixel-art assets draw the `/floor` factory-floor scene
(`ui/src/features/floor`). Two source packs, each kept under its own terms.

## Floor tiles and station icons: "Modern Office Revamped" (commercial-use pack)

- Files: `floor/*.png`, `icons/*.png`.
- Source: `Modern_Office_Revamped_v1.2` (Room Builder Office and Modern Office Singles sheets,
  48x48).
- Licence, verbatim from the pack's `LICENSE.txt`:

  > YOU CAN:
  > - Edit and use the asset in any commercial or non commercial project
  > - Use the asset in any commercial or non commercial project
  >
  > YOU CAN'T:
  > - Resell or distribute the asset to others
  > - Edit and resell the asset to others
  >
  > Credits are appreciated.

## Crew characters: "Modern tiles_Free 2" (non-commercial pack)

- Files: `characters/*.png` (Bob, Alex, Amelia and Adam's `idle_anim`/`run` 16x16 strips, renamed
  to the agent role each plays: refiner, implementer, validator, reviewer, and a reused consultant
  sprite for the retro agent).
- Source: `Modern tiles_Free 2` (`Characters_free/`), the free sample of a paid asset pack.
- Licence, verbatim from the pack's `LICENSE.txt`:

  > FREE VERSION LICENSE:
  >
  > CAN:
  > YOU CAN USE THE ASSET IN NON COMMERCIAL PROJECTS
  > YOU CAN EDIT THE SPRITES AND USE THEM IN NON COMMERCIAL PROJECTS
  >
  > CAN'T:
  > YOU CAN'T USE THE ASSET IN COMMERCIAL PROJECTS
  > YOU CAN'T EDIT THE SPRITES AND USE THEM IN COMMERCIAL PROJECTS
  > YOU CAN'T EDIT AND RESELL THE SPRITES

  This pack is **non-commercial use only**. It is used here for this prototype branch only, by
  explicit product decision (`docs/build/decisions.md` should record a DI once this branch's
  approach ships past prototype). Before Factoree's `/floor` page ships to a paying product or a
  public repository, replace `characters/*.png` with a commercially licensed or original character
  set.
