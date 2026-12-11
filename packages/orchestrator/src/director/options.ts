/**
 * The choices actions offer that are defined by the planners which carry
 * them out: colour themes, landscaping targets and styles, coaster tuning.
 * The director's schemas, engine interface and handlers take them from here,
 * so a new action adds one line to this file rather than another import to
 * each of those.
 */
export type { CoasterBuilderView, CoasterModeName, CoasterTuneOptions, DraftResult } from "../coaster/session.ts";
export { COLOR_THEMES, type ColorTheme } from "../solver/color-themes.ts";
export {
  DECORATE_DENSITIES,
  DECORATE_TARGET_TYPES,
  type DecorateDensity,
  type DecorateTargetType,
} from "../solver/scenery.ts";
export {
  GROUND_STYLES,
  TERRAFORM_OPERATIONS,
  type GroundStyle,
  type TerraformOperation,
} from "../solver/terraform.ts";
export { FURNISH_ITEMS, FURNISH_TARGET_TYPES, type FurnishItemKind, type FurnishTargetType } from "../solver/upkeep.ts";
