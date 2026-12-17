/**
 * The choices actions offer that are defined by the planners which carry
 * them out: colour themes, landscaping targets and styles, coaster tuning.
 * The director's schemas, engine interface and handlers take them from here,
 * so a new action adds one line to this file rather than another import to
 * each of those.
 */
export type { CoasterModeName, CoasterTuneOptions } from "../coaster/operating-modes.ts";
export type { CoasterBuilderView, DraftResult } from "../coaster/session.ts";
export { COLOR_THEMES, type ColorTheme } from "../solver/color-themes.ts";
export {
  CREATIVITY,
  type CreativeOptions,
  DECORATE_DENSITIES,
  DECORATE_LAYOUTS,
  DECORATE_MODES,
  DECORATE_TARGET_TYPES,
  type DecorateDensity,
  type DecorateLayout,
  type DecorateMode,
  type DecorateTargetType,
} from "../solver/scenery.ts";
export {
  GROUND_STYLES,
  TERRAFORM_OPERATIONS,
  type GroundStyle,
  type TerraformOperation,
} from "../solver/terraform.ts";
export {
  FURNISH_MODES,
  FURNISH_STYLES,
  FURNISH_ITEMS,
  FURNISH_PRIORITIES,
  FURNISH_TARGET_TYPES,
  type FurnishOptions,
  type FurnishItemKind,
  type FurnishPriority,
  type FurnishTargetType,
} from "../solver/upkeep.ts";

export { DECORATE_PLACEMENTS, type DecoratePlacement } from "../solver/scenery-space.ts";
