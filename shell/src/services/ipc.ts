import { unlinkSync } from "node:fs";
import { RUNTIME_DIR } from "./system.ts";

export const SOCKET_PATH = `${RUNTIME_DIR}/desktop-shell.sock`;
export interface IpcServer {
  stop(): void;
}

const safeUnlink = (path: string) => {
  try {
    unlinkSync(path);
  } catch {}
};

/** Line-oriented Unix domain socket server for `desktop-shell-ctl` and `bun dev`. */
export function startIpcServer(handler: (cmd: string) => string | Promise<string>): IpcServer {
  safeUnlink(SOCKET_PATH);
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
        if (nl === -1) return void buffers.set(sock, next);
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
          } catch {}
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
      safeUnlink(SOCKET_PATH);
    },
  };
}
