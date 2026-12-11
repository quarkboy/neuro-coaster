import type { LoadedObjectSummary } from "@neuro-coaster/protocol";

/**
 * Telling loaded objects apart.
 *
 * The game says little about what an object is for: a footpath item or a
 * terrain surface has no flags at all. What it does give is a stable
 * identifier (`rct2.footpath_item.litter1`), and for the objects that ship
 * with the game those identifiers are a fixed, known set. So stock objects
 * are recognised by identifier, never by name: names are translated, and a
 * word like "bin" or "tv" turns up inside unrelated ones.
 *
 * A custom object has an identifier nobody can know in advance. For those,
 * and only those, the planners fall back to looking for whole words in the
 * name.
 */

/** Namespaces of the objects that ship with OpenRCT2 and the RCT games. */
const STOCK_NAMESPACES: ReadonlySet<string> = new Set([
  "rct1",
  "rct1aa",
  "rct1ll",
  "rct1beta",
  "rct2",
  "rct2tt",
  "rct2ww",
  "openrct2",
]);

/** True for an object that ships with the game, whose identifier is therefore known. */
export function isStockObject(obj: Pick<LoadedObjectSummary, "identifier">): boolean {
  return STOCK_NAMESPACES.has(obj.identifier.split(".")[0]!.toLowerCase());
}

/** The last part of an identifier: `litter1` for `rct2.footpath_item.litter1`. */
export function identifierStem(identifier: string): string {
  return identifier.slice(identifier.lastIndexOf(".") + 1).toLowerCase();
}

/** One kind of object: the stock identifier stems that are it, and the words that suggest it in a custom object's name. */
export interface ObjectKindRule<K extends string> {
  kind: K;
  /** Identifier stems of the stock objects of this kind, in order of preference. */
  stems: readonly string[];
  /** Whole words looked for in the name of a custom object. */
  words: RegExp;
}

/** The first rule `obj` satisfies, or undefined: by identifier when it is a stock object, by name otherwise. */
export function classifyObject<K extends string>(
  obj: LoadedObjectSummary,
  rules: ReadonlyArray<ObjectKindRule<K>>,
): K | undefined {
  if (isStockObject(obj)) {
    const stem = identifierStem(obj.identifier);
    return rules.find((r) => r.stems.includes(stem))?.kind;
  }
  return rules.find((r) => r.words.test(obj.name))?.kind;
}
