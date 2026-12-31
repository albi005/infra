export const RUNTIME_DIR =
  process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 1000}`;

export const SOCKET_PATH = `${RUNTIME_DIR}/desktop-shell.sock`;
