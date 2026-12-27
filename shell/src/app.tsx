import { For, This } from "gnim"
import shellApp from "./lib/app"
import Bar from "./widget/Bar"
import {
  NotificationDrawer,
  NotificationPopups,
  notificationState,
} from "./widget/Notifications"
import { OSD, showBrightnessOsd, showMicOsd } from "./widget/OSD"
import { QuickMenu, quickMenuState } from "./widget/QuickMenu"

shellApp.start({
  gtkTheme: "adw-gtk3-dark",
  async requestHandler(cmd: string) {
    switch (cmd) {
      case "notifications toggle":
        quickMenuState.close()
        notificationState.toggleDrawer()
        return "ok"
      case "notifications toggleDnd":
        notificationState.toggleDnd()
        return notificationState.dnd.get() ? "dnd on" : "dnd off"
      case "notifications clear":
        notificationState.clearAll()
        return "ok"
      case "quick toggle":
        quickMenuState.toggle()
        return "ok"
      case "osd brightness":
        await showBrightnessOsd()
        return "ok"
      case "osd mic":
        showMicOsd()
        return "ok"
      default:
        return `unknown request: ${cmd}`
    }
  },
  main(monitors) {
    NotificationPopups({ suppressed: quickMenuState.open })
    NotificationDrawer()
    QuickMenu()
    OSD()

    return (
      <For each={monitors}>
        {(monitor, index) => (
          <This this={shellApp.gtkApp}>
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
