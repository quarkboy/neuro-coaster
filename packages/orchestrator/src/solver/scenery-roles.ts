import { SmallSceneryFlag as F, type LoadedObjectSummary } from "@neuro-coaster/protocol";
import { identifierStem } from "./object-kinds.ts";
import { isPlatform } from "./scenery-space.ts";

/** Geometry describes what can support another object. It doesn't say
 * whether the object looks finished when displayed on its own. */
export function sceneryRole(o: LoadedObjectSummary) {
  const stem = identifierStem(o.identifier);
  const flags = o.flags ?? 0;
  if (/^(romroof2|brbase[23]?|sktbaset?|wdbase)$/.test(stem) ||
      /\b(plinth|pedestal|base block|wooden block|stone block)\b/i.test(o.name)) return "base";
  if (/roof|^supp(leg|w)|^corbase|^c[wbf].*crv/.test(stem) ||
      /\b(roofs?|floors?|floorboards?|ceilings?|frames?|supports?|poles?|platforms?|walls?|blocks?|beams?|scaffold(ing)?|rafters?|foundations?|stairs?|window|door|tiles?|pipe section)\b/i.test(o.name)
        && !/\btotem pole\b/i.test(o.name)) return "component";
  if (flags & (F.IS_FOUNTAIN | F.IS_CUPID_FOUNTAIN) || /\bfountains?\b/i.test(o.name)) return "fountain";
  if (/^(tstd|tgs|tsh|thrs|tus|tr[wm]s|tes\d|ters|tge\d|tgc\d|tmm\d|smskull)$/.test(stem) ||
      /\b(statue|monument|sculpture|obelisk|skull|sphinx|needle)\b/i.test(o.name)) return "statue";
  if (stem === "tly" || /\b(water lil(y|ies)|lily pads?)\b/i.test(o.name)) return "aquatic";
  if (flags & F.CAN_WITHER || /\b(gardens?|flowers?|roses?|tulips?)\b/i.test(o.name)) return "flowers";
  if (flags & F.IS_TREE || /\b(trees?|palms?|cactus|cacti|bush|shrubs?|topiary|hedges?)\b/i.test(o.name)) return "plant";
  return isPlatform(o) ? "component" : "prop";
}

export function constructionPart(o: LoadedObjectSummary) {
  const role = sceneryRole(o);
  return role === "component" || role === "base";
}

export function stackBase(objects: readonly LoadedObjectSummary[]) {
  // Prefer a finished plinth, then solid blocks. Open frames, glass roofing
  // and stackable ornaments (including the giant skull) are poor pedestals.
  const rank = (o: LoadedObjectSummary) =>
    identifierStem(o.identifier) === "romroof2" || /plinth|pedestal/i.test(o.name) ? 0 : 1;
  return objects.filter(o => o.availableToBuild && isPlatform(o) && sceneryRole(o) === "base")
    .sort((a, b) => rank(a) - rank(b) || (a.height ?? 0) - (b.height ?? 0) || (a.price ?? 0) - (b.price ?? 0))[0];
}
