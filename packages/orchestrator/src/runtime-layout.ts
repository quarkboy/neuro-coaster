import path from "node:path";

// Replaced at bundle time. A checkout can never accidentally pick up a staged release.
declare const NC_PORTABLE: boolean;
export const portable = typeof NC_PORTABLE !== "undefined" && NC_PORTABLE;

export function runtimeLayout(root: string, bundled: boolean, platform: NodeJS.Platform) {
  const windows = platform === "win32";
  const game = bundled ? "game" : "vendor/openrct2-build";
  return {
    gui: path.join(root, game, windows ? "openrct2.exe" : "openrct2"),
    cli: path.join(root, game, windows ? "openrct2.com" : "openrct2-cli"),
    data: bundled ? "game/data" : "vendor/openrct2-app/usr/share/openrct2",
    plugin: bundled ? "app/neuro-coaster.js" : "dist/plugin/neuro-coaster.js",
    assets: bundled ? "rct2" : "vendor/rct2",
    profile: bundled ? "profile" : "run/openrct2-user",
  };
}
