#!/usr/bin/env nix-shell
/*
#!nix-shell -i "bun --install=fallback" -p bun git neovim helix nixd nano
*/
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect } from "effect";
import { Command } from "effect/cli";
import { configCommand } from "./cli/commands/config.ts";
import { initCommand } from "./cli/commands/init.ts";
import { updateCommand } from "./cli/commands/update.ts";

const rootCommand = Command.make("dev").pipe(
  Command.withDescription("Personal NixOS & dotfiles tooling"),
  Command.withSubcommands([configCommand, initCommand, updateCommand]),
);

Command.run(rootCommand, { version: "1.0.0" }).pipe(
  Effect.provide(BunServices.layer),
  BunRuntime.runMain,
);
