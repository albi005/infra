#!/usr/bin/env node
/**
 * Generate @gtkx/gi ESM + TypeScript bindings from Nix-provided .gir + .typelib directories.
 * Used both by the Nix `gtkxGi` derivation and locally if ever regenerating manually.
 */
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";

// Node 24 polyfill for ES2026 Map/WeakMap.prototype.getOrInsertComputed used by @gtkx/codegen
if (!WeakMap.prototype.getOrInsertComputed) {
  WeakMap.prototype.getOrInsertComputed = function (key, compute) {
    if (this.has(key)) return this.get(key);
    const value = compute(key);
    this.set(key, value);
    return value;
  };
}
if (!Map.prototype.getOrInsertComputed) {
  Map.prototype.getOrInsertComputed = function (key, compute) {
    if (this.has(key)) return this.get(key);
    const value = compute(key);
    this.set(key, value);
    return value;
  };
}

const args = process.argv.slice(2);
const flag = (name) => {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : undefined;
};

const girDir = flag("--gir-dir") || process.env.SHELL_GIR_DIR;
if (!girDir) {
  console.error("Usage: node scripts/gen-gi.mjs --gir-dir <path-to-share/gir-1.0> [--out-dir <path>]");
  process.exit(1);
}

const projectRoot = resolve(import.meta.dirname, "../..");
const outDir = flag("--out-dir");

const { runCodegen, resolveStore } = await import("@gtkx/codegen");

const libraries = [
  "Gtk-4.0",
  "Gtk4LayerShell-1.0",
  "AstalBattery-0.1",
  "AstalMpris-0.1",
  "AstalNotifd-0.1",
  "AstalTray-0.1",
  "AstalWp-0.1",
];

if (outDir) {
  const workDir = resolve(outDir, ".codegen-tmp");
  const storeDir = resolve(workDir, "store");
  const linkDir = resolve(workDir, "link/@gtkx/gi");
  mkdirSync(workDir, { recursive: true });
  const res = await runCodegen({
    libraries,
    girPath: [girDir],
    gi: {
      storeDir,
      linkDir,
      version: "2.12.1",
    },
    isForced: true,
  });
  // Copy the resolved store contents directly into outDir (dereferencing internal generation symlink)
  cpSync(linkDir, outDir, { recursive: true, dereference: true });
  rmSync(workDir, { recursive: true, force: true });
  console.log(`Generated @gtkx/gi (${res.namespaces} namespaces) in ${res.duration}ms -> ${outDir}`);
} else {
  const store = resolveStore(projectRoot);
  const res = await runCodegen({
    libraries,
    girPath: [girDir],
    gi: store.gi,
    isForced: true,
  });
  console.log(`Generated @gtkx/gi (${res.namespaces} namespaces) in ${res.duration}ms`);
}
