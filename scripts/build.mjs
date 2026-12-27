#!/usr/bin/env node
// Bundles the server and the installer with the packages they use into dist/, so that
// `npx claude-omakase` downloads one package. Not minified: people and scanners read it.
//
// Files resolved relative to the module (catalog.json, profiles/, handpicked/, skills/, hooks/)
// need each module to stay as deep in dist/ as in src/ or hooks/. Shared chunks land in dist/
// itself; the two entries below that are deeper are listed under their own path.

import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
rmSync(join(root, "dist"), { recursive: true, force: true });

const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: {
    server: "src/server.ts",
    "cli/install": "src/cli/install.ts",
    "adapters/index": "src/adapters/index.ts",
  },
  outdir: "dist",
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "node",
  target: "node20.12",
  charset: "utf8",
  metafile: true,
});

// Their licences ask for the text to travel with the code.
const packages = new Set();
for (const { inputs } of Object.values(metafile.outputs)) {
  for (const path of Object.keys(inputs)) {
    const m = /^.*node_modules\/(@[^/]+\/)?[^/]+/.exec(path);
    if (m) packages.add(m[0]);
  }
}
const notices = [...packages].sort().map((path) => {
  const dir = join(root, path);
  const { name, version, license } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const files = readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f));
  if (files.length === 0) throw new Error(`${name}: no licence file to ship with the bundle`);
  return [`${name} ${version} (${license})`, ...files.map((f) => readFileSync(join(dir, f), "utf8").trim())].join("\n\n");
});
writeFileSync(join(root, "dist", "THIRD-PARTY-LICENSES.txt"), notices.join(`\n\n${"-".repeat(72)}\n\n`) + "\n");
