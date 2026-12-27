import { dirname } from "node:path";
import { $ } from "bun";
import { Effect } from "effect";
import { Command, Flag, Prompt } from "effect/cli";
import { runInteractive } from "../lib/proc.ts";

const editorChoices = ["hx", "nvim --clean", "nano"] as const;
const hostNamePattern = /^[a-z]([a-z0-9-]*[a-z0-9])?$/;
const hostNameError = "Use lowercase letters, digits, and hyphens (start with a letter)";

const editorFlag = Flag.Literals("editor", editorChoices).pipe(
  Flag.withDescription("Editor to open flake.nix and configuration.nix"),
  Flag.withFallbackPrompt(
    Prompt.Select({
      message: "Editor",
      choices: editorChoices.map((value) => ({ title: value, value })),
    }),
  ),
);

const hostNameFlag = Flag.String("hostname").pipe(
  Flag.withDescription("NixOS host name (default: nixos)"),
  Flag.filter((value) => hostNamePattern.test(value), () => hostNameError),
  Flag.withFallbackPrompt(
    Prompt.String({
      message: "Hostname (default: nixos)",
      validate: (value) => {
        const resolved = value || "nixos";
        return hostNamePattern.test(resolved) ? Effect.succeed(resolved) : Effect.fail(hostNameError);
      },
    }),
  ),
  Flag.withDefault("nixos"),
);

const skipEditorFlag = Flag.Boolean("no-edit").pipe(
  Flag.withDescription("Skip opening editor before rebuild"),
  Flag.withoutNegation,
  Flag.withDefault(false),
);

const skipRebuildFlag = Flag.Boolean("no-rebuild").pipe(
  Flag.withDescription("Skip running nixos-rebuild switch"),
  Flag.withoutNegation,
  Flag.withDefault(false),
);

export const initCommand = Command.make("init", {
  editor: editorFlag,
  hostName: hostNameFlag,
  skipEditor: skipEditorFlag,
  skipRebuild: skipRebuildFlag,
}).pipe(
  Command.withDescription("Initialize a NixOS host from albi005/infra"),
  Command.withHandler(({ editor, hostName, skipEditor, skipRebuild }) =>
    Effect.promise(async () => {
      const repoDirectory = process.env.INFRA_DIR || `${process.env.HOME}/src/infra`;
      const configDirectory = process.env.XDG_CONFIG_HOME || `${process.env.HOME}/.config`;
      const hostConfigDirectory = `${repoDirectory}/hosts/${hostName}`;
      const hostConfigFile = `${hostConfigDirectory}/configuration.nix`;

      await $`mkdir -p ${dirname(repoDirectory)}`;
      await $`rm -rf ${repoDirectory}`;
      await $`git clone --recurse-submodules https://github.com/albi005/infra.git ${repoDirectory}`;

      await $`mkdir -p ${dirname(configDirectory)}`;
      await $`rm -rf ${configDirectory}`;
      await $`ln -s ${repoDirectory}/xdg-config-home ${configDirectory}`;

      await $`mkdir -p ${hostConfigDirectory}`;
      await $`cp /etc/nixos/hardware-configuration.nix ${hostConfigDirectory}/`;

      if (!(await Bun.file(hostConfigFile).exists())) {
        const templateContent = await Bun.file(`${repoDirectory}/hosts/template.nix`).text();
        await Bun.write(hostConfigFile, templateContent.replaceAll("HOSTNAME", hostName));
      }

      if (!skipEditor) runInteractive([...editor.split(" "), "flake.nix", hostConfigFile], repoDirectory);
      await $`git -C ${repoDirectory} add .`;
      if (!skipRebuild) runInteractive(["sudo", "nixos-rebuild", "switch", "--flake", `${repoDirectory}#${hostName}`]);
      console.log(`Done! Push hosts/${hostName}/ + flake.nix to main (or run: comin suspend).`);
    }),
  ),
);
