import app from "ags/gtk4/app"
import { createBinding, For, This } from "ags"
import style from "./style.scss"
import Bar from "./widget/Bar"
import {
  NotificationDrawer,
  NotificationPopups,
  notificationState,
} from "./widget/Notifications"
import { OSD, showBrightnessOsd, showMicOsd } from "./widget/OSD"
import { QuickMenu, quickMenuState } from "./widget/QuickMenu"

app.start({
  instanceName: "ags",
  css: style,
  gtkTheme: "adw-gtk3-dark",
  requestHandler(argv: string[], res: (response: string) => void) {
    const cmd = argv.join(" ").trim()
    switch (cmd) {
      case "notifications toggle":
        quickMenuState.close()
        notificationState.toggleDrawer()
        res("ok")
        return
      case "notifications toggleDnd":
        notificationState.toggleDnd()
        res(notificationState.dnd.get() ? "dnd on" : "dnd off")
        return
      case "notifications clear":
        notificationState.clearAll()
        res("ok")
        return
      case "quick toggle":
        quickMenuState.toggle()
        res("ok")
        return
      case "osd brightness":
        void showBrightnessOsd()
        res("ok")
        return
      case "osd mic":
        showMicOsd()
        res("ok")
        return
      default:
        res(`unknown request: ${cmd}`)
    }
  },
  main() {
    const monitors = createBinding(app, "monitors")

    NotificationPopups({ suppressed: quickMenuState.open })
    NotificationDrawer()
    QuickMenu()
    OSD()

    return (
      <For each={monitors}>
        {(monitor, index) => (
          <This this={app}>
            <Bar
              gdkmonitor={monitor}
              monitorIndex={index.get()}
              isMultiMonitor={monitors.get().length > 1}
            />
          </This>
        )}
      </For>
    )
  },
})
