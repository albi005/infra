import QtQuick
import QtQuick.Layouts
import Quickshell
import Quickshell.Hyprland
import Quickshell.Services.Mpris
import Quickshell.Services.Pipewire
import Quickshell.Services.SystemTray
import Quickshell.Services.UPower
import Quickshell.Wayland
import Quickshell.Widgets

Scope {
    id: root

    required property var notifications

    property string clockText: ""
    readonly property var huDays: ["v.", "h.", "k.", "sze.", "cs.", "p.", "szo."]

    function formatClock(d) {
        return Qt.formatDateTime(d, "yyyy. MM. dd.") + ", " + huDays[d.getDay()] + ", " + Qt.formatDateTime(d, "HH:mm t")
    }

    Timer {
        interval: 1000
        running: true
        repeat: true
        triggeredOnStart: true
        onTriggered: {
            root.clockText = root.formatClock(new Date())
        }
    }

    // Track default PipeWire sink so volume & mute stay reactive
    PwObjectTracker {
        objects: Pipewire.defaultAudioSink ? [Pipewire.defaultAudioSink] : []
    }

    readonly property var audioSink: Pipewire.defaultAudioSink
    readonly property bool audioReady: !!(audioSink && audioSink.audio)
    readonly property bool audioMuted: audioReady ? audioSink.audio.muted : false
    readonly property int audioPercent: audioReady ? Math.round(audioSink.audio.volume * 100) : 0

    function volumeIcon() {
        if (audioMuted) return "volume_off"
        if (audioPercent <= 0) return "volume_mute"
        if (audioPercent < 50) return "volume_down"
        return "volume_up"
    }

    function adjustVolume(delta) {
        if (!audioReady) return
        const next = Math.max(0.0, Math.min(1.5, audioSink.audio.volume + delta))
        audioSink.audio.volume = next
    }

    // Battery (shown only on laptops like water)
    readonly property var battery: UPower.displayDevice
    readonly property bool hasBattery: !!(battery && battery.isLaptopBattery)
    readonly property int batteryPercent: hasBattery ? Math.round(battery.percentage * 100) : 0

    function batteryIcon() {
        if (!hasBattery) return ""
        if (battery.state === UPowerDeviceState.Charging || battery.state === UPowerDeviceState.FullyCharged)
            return "battery_charging_full"
        if (batteryPercent <= 10) return "battery_0_bar"
        if (batteryPercent <= 25) return "battery_1_bar"
        if (batteryPercent <= 40) return "battery_2_bar"
        if (batteryPercent <= 55) return "battery_3_bar"
        if (batteryPercent <= 70) return "battery_4_bar"
        if (batteryPercent <= 85) return "battery_5_bar"
        if (batteryPercent <= 95) return "battery_6_bar"
        return "battery_full"
    }

    // Active MPRIS player (prefer playing, else first available)
    readonly property var activePlayer: {
        const list = Mpris.players.values
        if (!list || list.length === 0) return null
        for (let i = 0; i < list.length; i++) {
            if (list[i].playbackState === MprisPlaybackState.Playing)
                return list[i]
        }
        return list[0]
    }

    function switchWorkspace(ws) {
        if (!ws) return
        // Use Hyprland 0.57 Lua-safe dispatcher syntax (matches hyprland.lua)
        if (/^-?[0-9]+$/.test(ws.name)) {
            Hyprland.dispatch("hl.dsp.focus{ workspace = " + ws.id + " }")
        } else {
            const safe = ws.name.replace(/'/g, "")
            Hyprland.dispatch("hl.dsp.focus{ workspace = 'name:" + safe + "' }")
        }
    }

    Variants {
        model: Quickshell.screens

        PanelWindow {
            id: barWin
            required property var modelData
            screen: modelData

            anchors {
                top: true
                left: true
                right: true
            }
            implicitHeight: Theme.barHeight
            WlrLayershell.layer: WlrLayer.Bottom
            WlrLayershell.namespace: "quickshell-bar"
            color: Theme.base

            readonly property var hyprMonitor: Hyprland.monitorFor(screen)
            readonly property int screenIndex: {
                const list = Quickshell.screens
                for (let i = 0; i < list.length; i++) {
                    if (list[i] === screen) return i
                }
                return 0
            }
            readonly property bool isMultiMonitor: Quickshell.screens.length > 1

            readonly property var monitorWorkspaces: {
                const all = Hyprland.workspaces.values
                if (!all) return []
                const monName = hyprMonitor ? hyprMonitor.name : screen.name
                return all
                    .filter(w => !w.name.startsWith("special:") && w.monitor && w.monitor.name === monName)
                    .sort((a, b) => {
                        const aNum = /^[0-9]+$/.test(a.name)
                        const bNum = /^[0-9]+$/.test(b.name)
                        if (aNum && bNum) return Number(a.name) - Number(b.name)
                        if (aNum !== bNum) return aNum ? -1 : 1
                        return a.name.localeCompare(b.name)
                    })
            }

            // Subtle hairline border along bottom edge
            Rectangle {
                anchors {
                    left: parent.left
                    right: parent.right
                    bottom: parent.bottom
                }
                height: 1
                color: Theme.surface0
            }

            // Left: Media controls (monitor 0) / Media label (monitor 1+, or inline on single-monitor)
            Row {
                anchors {
                    left: parent.left
                    top: parent.top
                    bottom: parent.bottom
                }
                spacing: 0
                visible: root.activePlayer !== null

                // Playback buttons on primary monitor (flush to left edge)
                Row {
                    visible: barWin.screenIndex === 0
                    spacing: 0
                    height: parent.height

                    BarIconButton {
                        visible: root.activePlayer && root.activePlayer.canGoPrevious
                        iconName: "skip_previous"
                        onClicked: root.activePlayer.previous()
                    }
                    BarIconButton {
                        visible: root.activePlayer && root.activePlayer.canTogglePlaying
                        iconName: (root.activePlayer && root.activePlayer.playbackState === MprisPlaybackState.Playing) ? "pause" : "play_arrow"
                        onClicked: root.activePlayer.togglePlaying()
                    }
                    BarIconButton {
                        visible: root.activePlayer && root.activePlayer.canGoNext
                        iconName: "skip_next"
                        onClicked: root.activePlayer.next()
                    }
                }

                // Track label on secondary monitor(s), or inline on single-monitor setups
                Item {
                    visible: (!barWin.isMultiMonitor || barWin.screenIndex > 0) && trackRow.implicitWidth > 0
                    implicitWidth: Math.min(380, trackRow.implicitWidth + 20)
                    height: parent.height
                    clip: true

                    Rectangle {
                        anchors.fill: parent
                        color: trackMa.containsMouse ? Qt.rgba(Theme.surface0.r, Theme.surface0.g, Theme.surface0.b, 0.55) : "transparent"
                    }

                    Row {
                        id: trackRow
                        anchors {
                            left: parent.left
                            leftMargin: 10
                            verticalCenter: parent.verticalCenter
                        }
                        spacing: 8

                        BarText {
                            visible: text !== ""
                            text: (root.activePlayer && root.activePlayer.trackArtist) ? root.activePlayer.trackArtist : ""
                            color: Qt.rgba(Theme.text.r, Theme.text.g, Theme.text.b, 0.6)
                        }
                        BarText {
                            visible: text !== ""
                            text: (root.activePlayer && root.activePlayer.trackTitle) ? root.activePlayer.trackTitle : ""
                            color: Theme.text
                        }
                    }

                    MouseArea {
                        id: trackMa
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            if (root.activePlayer && root.activePlayer.canTogglePlaying)
                                root.activePlayer.togglePlaying()
                        }
                        onWheel: wheel => {
                            if (!root.activePlayer) return
                            if (wheel.angleDelta.y > 0 && root.activePlayer.canGoNext)
                                root.activePlayer.next()
                            else if (wheel.angleDelta.y < 0 && root.activePlayer.canGoPrevious)
                                root.activePlayer.previous()
                        }
                    }
                }
            }

            // Center: Workspaces (exact AGS tab indicator: bold label + 2px bottom accent underline on focused)
            Row {
                anchors.centerIn: parent
                spacing: 2

                Repeater {
                    model: barWin.monitorWorkspaces

                    delegate: Item {
                        required property var modelData
                        readonly property bool isFocused: modelData.active || modelData.focused
                        implicitWidth: Math.max(26, wsLabel.implicitWidth + 14)
                        implicitHeight: Theme.barHeight

                        Rectangle {
                            anchors.fill: parent
                            color: wsMa.containsMouse ? Qt.rgba(Theme.surface0.r, Theme.surface0.g, Theme.surface0.b, 0.55) : "transparent"
                        }

                        BarText {
                            id: wsLabel
                            anchors.centerIn: parent
                            text: modelData.name
                            color: isFocused ? Theme.text : Theme.subtext0
                        }

                        Rectangle {
                            visible: isFocused
                            anchors {
                                left: parent.left
                                right: parent.right
                                bottom: parent.bottom
                            }
                            height: 2
                            color: Theme.blue
                        }

                        MouseArea {
                            id: wsMa
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: root.switchWorkspace(modelData)
                        }
                    }
                }
            }

            // Right: SysTray, Volume, Battery, Notification Bell, Clock (flush to right edge)
            Row {
                anchors {
                    right: parent.right
                    top: parent.top
                    bottom: parent.bottom
                }
                spacing: 0

                // System tray
                Row {
                    visible: SystemTray.items.values.length > 0
                    spacing: 0
                    height: parent.height

                    Repeater {
                        model: SystemTray.items

                        delegate: Item {
                            id: trayItem
                            required property var modelData
                            readonly property string resolvedTrayIcon: {
                                const src = modelData.icon || ""
                                if (src.startsWith("image://icon/") && !src.includes("?path=")) {
                                    const name = src.slice("image://icon/".length).split("?")[0]
                                    if (!Quickshell.hasThemeIcon(name)) return ""
                                }
                                return src
                            }
                            width: 28
                            height: Theme.barHeight

                            Rectangle {
                                anchors.fill: parent
                                color: trayMa.containsMouse ? Qt.rgba(Theme.surface0.r, Theme.surface0.g, Theme.surface0.b, 0.55) : "transparent"
                            }

                            IconImage {
                                anchors.centerIn: parent
                                visible: trayItem.resolvedTrayIcon !== ""
                                implicitSize: 16
                                source: trayItem.resolvedTrayIcon
                            }

                            MaterialIcon {
                                anchors.centerIn: parent
                                visible: trayItem.resolvedTrayIcon === ""
                                iconName: "apps"
                                iconSize: 16
                                color: Theme.subtext1
                            }

                            MouseArea {
                                id: trayMa
                                anchors.fill: parent
                                hoverEnabled: true
                                acceptedButtons: Qt.LeftButton | Qt.RightButton
                                cursorShape: Qt.PointingHandCursor
                                onClicked: mouse => {
                                    if (mouse.button === Qt.LeftButton && !modelData.onlyMenu) {
                                        modelData.activate()
                                    } else if (modelData.hasMenu) {
                                        const pt = trayItem.mapToItem(null, mouse.x, Theme.barHeight)
                                        modelData.display(barWin, Math.round(pt.x), Math.round(pt.y))
                                    }
                                }
                            }
                        }
                    }
                }

                // Volume (click mute, scroll +/- 5%)
                Item {
                    visible: root.audioReady
                    implicitWidth: volRow.implicitWidth + 16
                    height: parent.height

                    Rectangle {
                        anchors.fill: parent
                        color: volMa.containsMouse ? Qt.rgba(Theme.surface0.r, Theme.surface0.g, Theme.surface0.b, 0.55) : "transparent"
                    }

                    Row {
                        id: volRow
                        anchors.centerIn: parent
                        spacing: 5

                        MaterialIcon {
                            iconName: root.volumeIcon()
                            iconSize: 17
                            color: root.audioMuted ? Theme.overlay0 : Theme.text
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        BarText {
                            text: root.audioPercent + "%"
                            color: root.audioMuted ? Theme.overlay0 : Theme.text
                            anchors.verticalCenter: parent.verticalCenter
                        }
                    }

                    MouseArea {
                        id: volMa
                        anchors.fill: parent
                        hoverEnabled: true
                        cursorShape: Qt.PointingHandCursor
                        onClicked: {
                            if (root.audioReady)
                                root.audioSink.audio.muted = !root.audioSink.audio.muted
                        }
                        onWheel: wheel => {
                            if (wheel.angleDelta.y > 0) root.adjustVolume(0.05)
                            else if (wheel.angleDelta.y < 0) root.adjustVolume(-0.05)
                        }
                    }
                }

                // Battery (laptops only)
                Item {
                    visible: root.hasBattery
                    implicitWidth: batRow.implicitWidth + 16
                    height: parent.height

                    Row {
                        id: batRow
                        anchors.centerIn: parent
                        spacing: 4

                        MaterialIcon {
                            iconName: root.batteryIcon()
                            iconSize: 17
                            color: root.batteryPercent <= 15 ? Theme.red : (root.batteryPercent <= 25 ? Theme.yellow : Theme.text)
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        BarText {
                            text: root.batteryPercent + "%"
                            color: root.batteryPercent <= 15 ? Theme.red : Theme.text
                            anchors.verticalCenter: parent.verticalCenter
                        }
                    }
                }

                // Notification bell (left-click drawer, right-click DND)
                Item {
                    implicitWidth: bellRow.implicitWidth + 16
                    height: parent.height

                    Rectangle {
                        anchors.fill: parent
                        color: (root.notifications.drawerOpen || bellMa.containsMouse)
                            ? Qt.rgba(Theme.surface0.r, Theme.surface0.g, Theme.surface0.b, 0.55)
                            : "transparent"
                    }

                    Row {
                        id: bellRow
                        anchors.centerIn: parent
                        spacing: 4

                        MaterialIcon {
                            iconName: root.notifications.dnd
                                ? "notifications_off"
                                : (root.notifications.count > 0 ? "notifications_active" : "notifications")
                            iconSize: 17
                            filled: root.notifications.count > 0 && !root.notifications.dnd
                            color: root.notifications.dnd
                                ? Theme.overlay0
                                : (root.notifications.count > 0 ? Theme.yellow : Theme.subtext1)
                            anchors.verticalCenter: parent.verticalCenter
                        }
                        BarText {
                            visible: root.notifications.count > 0
                            text: String(root.notifications.count)
                            color: root.notifications.dnd ? Theme.overlay0 : Theme.yellow
                            font.pixelSize: 12
                            anchors.verticalCenter: parent.verticalCenter
                        }
                    }

                    MouseArea {
                        id: bellMa
                        anchors.fill: parent
                        hoverEnabled: true
                        acceptedButtons: Qt.LeftButton | Qt.RightButton
                        cursorShape: Qt.PointingHandCursor
                        onClicked: mouse => {
                            if (mouse.button === Qt.RightButton)
                                root.notifications.toggleDnd()
                            else
                                root.notifications.toggleDrawer()
                        }
                    }
                }

                // Clock (flush to right screen edge)
                Item {
                    implicitWidth: clockLabel.implicitWidth + 20
                    height: parent.height

                    BarText {
                        id: clockLabel
                        anchors.centerIn: parent
                        text: root.clockText
                        color: Theme.text
                    }
                }
            }
        }
    }

    component BarText: Text {
        renderType: Text.NativeRendering
        font.family: Theme.fontSans
        font.pixelSize: 13
        font.weight: Font.DemiBold
        font.hintingPreference: Font.PreferVerticalHinting
        font.variableAxes: ({ "wght": 600 })
    }

    component MaterialIcon: Text {
        property string iconName: ""
        property int iconSize: 18
        property bool filled: true
        text: iconName
        renderType: Text.NativeRendering
        font.family: Theme.fontIcons
        font.pixelSize: iconSize
        font.hintingPreference: Font.PreferVerticalHinting
        font.variableAxes: ({ "FILL": filled ? 1 : 0, "wght": 450, "opsz": iconSize })
    }

    component BarIconButton: Item {
        property string iconName: ""
        signal clicked()
        width: 30
        height: Theme.barHeight

        Rectangle {
            anchors.fill: parent
            color: btnMa.containsMouse ? Qt.rgba(Theme.surface0.r, Theme.surface0.g, Theme.surface0.b, 0.55) : "transparent"
        }

        MaterialIcon {
            anchors.centerIn: parent
            iconName: parent.iconName
            iconSize: 18
            color: Theme.text
        }

        MouseArea {
            id: btnMa
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onClicked: parent.clicked()
        }
    }
}
