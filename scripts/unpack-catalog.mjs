#!/usr/bin/env node
// The committed snapshot is catalog.json.gz: the plugin directory refuses a plugin
// with any file over 5 MiB, and the plain catalog is about 12 MB. This writes the
// untracked catalog.json that the server, scripts and tests read. A catalog.json
// newer than the snapshot (a local build, or CI's published copy) is left alone.

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const packed = new URL("../catalog.json.gz", import.meta.url);
const plain = new URL("../catalog.json", import.meta.url);

if (!existsSync(plain) || statSync(plain).mtimeMs < statSync(packed).mtimeMs) {
  writeFileSync(plain, gunzipSync(readFileSync(packed)));
}
