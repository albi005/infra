export const runInteractive = (
  command: string[],
  cwd?: string,
  env?: Record<string, string | undefined>,
) => {
  if (
    Bun.spawnSync(command, {
      cwd,
      env: env ? { ...process.env, ...env } : undefined,
      stdio: ["inherit", "inherit", "inherit"],
    }).exitCode
  ) {
    process.exit(1);
  }
};
