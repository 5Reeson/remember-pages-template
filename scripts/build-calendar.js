import { build } from "esbuild";
import { copyFile } from "node:fs/promises";

await build({
  stdin: { contents: 'import lunar from "lunar-javascript"; export const { Solar, Lunar, LunarMonth, LunarYear } = lunar;', resolveDir: process.cwd() },
  bundle: true, format: "esm", minify: true, outfile: "site/vendor/lunar.js",
  banner: { js: "// lunar-javascript 1.7.8, MIT, Copyright (c) 2018 6tail. See lunar.LICENSE." },
});
await copyFile("node_modules/lunar-javascript/LICENSE", "site/vendor/lunar.LICENSE");
