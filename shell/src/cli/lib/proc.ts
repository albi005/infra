export const runInteractive = (command: string[], cwd?: string) => {
  if (Bun.spawnSync(command, { cwd, stdio: ["inherit", "inherit", "inherit"] }).exitCode) {
    process.exit(1);
  }
};
