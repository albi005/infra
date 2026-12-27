import GLib from "gi://GLib"
import Gio from "gi://Gio"
import { Accessor, createState, getScope, onCleanup } from "gnim"

export function createPoll<T>(initial: T, intervalMs: number, compute: () => T): Accessor<T> {
  const [value, setValue] = createState<T>(initial)
  const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, intervalMs, () => {
    setValue(compute())
    return GLib.SOURCE_CONTINUE
  })
  try {
    if (getScope()) onCleanup(() => GLib.source_remove(id))
  } catch {
    // Module-level poll lives for the lifetime of the shell process
  }
  return value
}

export function execAsync(argv: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      const proc = Gio.Subprocess.new(
        argv,
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
      )
      proc.communicate_utf8_async(null, null, (_src, res) => {
        try {
          const [, stdout, stderr] = proc.communicate_utf8_finish(res)
          if (proc.get_successful()) {
            resolve((stdout ?? "").trimEnd())
          } else {
            reject(new Error((stderr ?? "").trim() || `${argv[0]} exited with ${proc.get_exit_status()}`))
          }
        } catch (err) {
          reject(err)
        }
      })
    } catch (err) {
      reject(err)
    }
  })
}
