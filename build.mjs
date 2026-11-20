// Bundles the extension into dist/. Run with --watch to rebuild on change.
// Optional dev flags:
//   --dev-hosts=https://github.example.com,...  add GitHub Enterprise hosts to the manifest
// A gitignored dev-auth.json ({ "access_token", "account_id" }) is copied into dist/ for local testing.
import * as esbuild from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";

const watch = process.argv.includes("--watch");
const devHosts = (process.argv.find((a) => a.startsWith("--dev-hosts=")) ?? "")
  .slice("--dev-hosts=".length).split(",").map((h) => h.trim().replace(/\/+$/, "")).filter(Boolean);

await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
await cp("static", "dist", { recursive: true });

const manifest = JSON.parse(await readFile("static/manifest.json", "utf8"));
for (const host of devHosts) {
  manifest.host_permissions.push(host + "/*");
  manifest.content_scripts[0].matches.push(host + "/*");
}
await writeFile("dist/manifest.json", JSON.stringify(manifest, null, 2));
if (existsSync("dev-auth.json")) await cp("dev-auth.json", "dist/dev-auth.json");

const options = {
  entryPoints: {
    background: "src/background/index.ts",
    content: "src/content/index.ts",
    options: "src/options/options.ts",
    popup: "src/popup/popup.ts",
  },
  bundle: true,
  format: "esm",
  target: "chrome120",
  outdir: "dist",
  sourcemap: "linked",
  logLevel: "info",
};
// Content scripts are classic scripts; wrap them in an IIFE.
const content = { ...options, entryPoints: { content: "src/content/index.ts" }, format: "iife" };
const pages = { ...options, entryPoints: { background: options.entryPoints.background, options: options.entryPoints.options, popup: options.entryPoints.popup } };

if (watch) {
  await (await esbuild.context(content)).watch();
  await (await esbuild.context(pages)).watch();
} else {
  await esbuild.build(content);
  await esbuild.build(pages);
}
