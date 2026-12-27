import { unlinkSync } from "node:fs";

const runtimeDir = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 1000}`;
export const SOCKET_PATH = `${runtimeDir}/desktop-shell.sock`;

export interface IpcServer {
  stop(): void;
}

/**
 * Line-oriented Unix domain socket server used by `desktop-shell-ctl` and `bun dev`.
 */
export function startIpcServer(handler: (cmd: string) => string | Promise<string>): IpcServer {
  try {
    unlinkSync(SOCKET_PATH);
  } catch {
    // Ignore when socket does not exist
  }

  const buffers = new WeakMap<object, string>();

  const listener = Bun.listen({
    unix: SOCKET_PATH,
    socket: {
      open(sock) {
        buffers.set(sock, "");
      },
      data(sock, chunk) {
        const next = (buffers.get(sock) ?? "") + new TextDecoder().decode(chunk);
        const nl = next.indexOf("\n");
        if (nl === -1) {
          buffers.set(sock, next);
          return;
        }
        const cmd = next.slice(0, nl).trim();
        buffers.delete(sock);

        void (async () => {
          let reply = "ok";
          try {
            reply = await handler(cmd);
          } catch (err) {
            reply = `error: ${String(err)}`;
          }
          try {
            sock.write(`${reply}\n`);
            sock.end();
          } catch {
            // Client already disconnected
          }
        })();
      },
      close(sock) {
        buffers.delete(sock);
      },
      error(sock) {
        buffers.delete(sock);
      },
    },
  });

  return {
    stop() {
      listener.stop(true);
      try {
        unlinkSync(SOCKET_PATH);
      } catch {
        // Ignore cleanup errors
      }
    },
  };
}
