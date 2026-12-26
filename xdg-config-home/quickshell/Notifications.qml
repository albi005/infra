import QtQuick
import QtQuick.Layouts
import Quickshell
import Quickshell.Io
import Quickshell.Services.Notifications
import Quickshell.Wayland

Scope {
    id: root

    property bool dnd: false
    property bool drawerOpen: false
    property var popups: []
    readonly property int count: server.trackedNotifications.values.length

    function toggleDrawer() {
        drawerOpen = !drawerOpen
    }

    function toggleDnd() {
        dnd = !dnd
    }

    function clearAll() {
        popups = []
        const list = [...server.trackedNotifications.values]
        for (let i = 0; i < list.length; i++) {
            list[i].dismiss()
        }
    }

    function removePopup(id) {
        popups = popups.filter(p => p.id !== id)
    }

    function resolveIcon(n) {
        if (!n) return ""
        if (n.image && n.image.length > 0) {
            if (n.image.startsWith("image://icon/")) {
                const iconName = n.image.slice("image://icon/".length).split("?")[0]
                if (Quickshell.hasThemeIcon(iconName)) return n.image
            } else {
                return n.image
            }
        }
        if (n.appIcon && n.appIcon.length > 0) {
            if (n.appIcon.startsWith("/") || n.appIcon.startsWith("file://"))
                return n.appIcon
            if (Quickshell.hasThemeIcon(n.appIcon))
                return Quickshell.iconPath(n.appIcon, true)
        }
        if (n.desktopEntry && n.desktopEntry.length > 0 && Quickshell.hasThemeIcon(n.desktopEntry)) {
            return Quickshell.iconPath(n.desktopEntry, true)
        }
        return ""
    }

    function isCritical(n) {
        return n && n.urgency === NotificationUrgency.Critical
    }

    function timeoutFor(n) {
        if (!n || isCritical(n)) return 0
        if (n.expireTimeout > 0) return Math.round(n.expireTimeout * 1000)
        return 5000
    }

    IpcHandler {
        target: "notifications"
        function toggle(): void { root.toggleDrawer() }
        function toggleDnd(): void { root.toggleDnd() }
        function clear(): void { root.clearAll() }
    }

    NotificationServer {
        id: server
        keepOnReload: true
        persistenceSupported: true
        bodySupported: true
        bodyMarkupSupported: true
        actionsSupported: true
        imageSupported: true

        onNotification: n => {
            n.tracked = true
            const id = n.id
            const timestamp = Qt.formatDateTime(new Date(), "HH:mm")

            n.closed.connect(() => {
                root.removePopup(id)
            })

            if (root.dnd && !root.isCritical(n))
                return

            const entry = {
                id: id,
                notif: n,
                timestamp: timestamp,
                timeoutMs: root.timeoutFor(n)
            }
            // Replace if same id (synchronous updates like volume / nightlight)
            const filtered = root.popups.filter(p => p.id !== id)
            root.popups = [entry, ...filtered].slice(0, 5)
        }
    }

    // Live toast popups (overlay, top-right, zero input area when empty)
    PanelWindow {
        id: toastWindow
        visible: root.popups.length > 0 && !root.drawerOpen
        anchors {
            top: true
            right: true
        }
        margins {
            top: Theme.barHeight + 8
            right: 10
        }
        WlrLayershell.layer: WlrLayer.Overlay
        WlrLayershell.namespace: "quickshell-notifications"
        exclusiveZone: 0
        color: "transparent"
        implicitWidth: 372
        implicitHeight: Math.max(1, toastColumn.implicitHeight)

        Column {
            id: toastColumn
            width: parent.width
            spacing: 8

            Repeater {
                model: root.popups

                delegate: NotificationCard {
                    required property var modelData
                    width: toastColumn.width
                    notif: modelData.notif
                    timestamp: modelData.timestamp
                    autoCloseMs: modelData.timeoutMs
                    iconSource: root.resolveIcon(modelData.notif)
                    critical: root.isCritical(modelData.notif)

                    onTimedOut: {
                        root.removePopup(modelData.id)
                        if (modelData.notif && modelData.notif.transient)
                            modelData.notif.expire()
                    }
                    onDismissRequested: {
                        root.removePopup(modelData.id)
                        if (modelData.notif)
                            modelData.notif.dismiss()
                    }
                    onActionTriggered: action => {
                        action.invoke()
                        root.removePopup(modelData.id)
                        if (modelData.notif && !modelData.notif.resident)
                            modelData.notif.dismiss()
                    }
                }
            }
        }
    }

    // Notification history & DND drawer
    PanelWindow {
        id: drawerWindow
        visible: root.drawerOpen
        anchors {
            top: true
            right: true
        }
        margins {
            top: Theme.barHeight + 8
            right: 10
        }
        WlrLayershell.layer: WlrLayer.Overlay
        WlrLayershell.namespace: "quickshell-notifications"
        exclusiveZone: 0
        color: "transparent"
        implicitWidth: 392
        implicitHeight: Math.min(640, drawerCard.implicitHeight)

        Rectangle {
            id: drawerCard
            width: parent.width
            implicitHeight: drawerLayout.implicitHeight + 24
            radius: 12
            color: Qt.rgba(Theme.mantle.r, Theme.mantle.g, Theme.mantle.b, 0.96)
            border.width: 1
            border.color: Theme.surface1

            ColumnLayout {
                id: drawerLayout
                anchors {
                    top: parent.top
                    left: parent.left
                    right: parent.right
                    margins: 12
                }
                spacing: 10

                // Header
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8

                    Text {
                        text: root.count > 0 ? ("Notifications (" + root.count + ")") : "Notifications"
                        renderType: Text.NativeRendering
                        color: Theme.text
                        font.family: Theme.fontSans
                        font.pixelSize: 14
                        font.bold: true
                        font.hintingPreference: Font.PreferVerticalHinting
                        Layout.fillWidth: true
                    }

                    // DND toggle pill
                    Rectangle {
                        radius: 6
                        color: root.dnd ? Theme.yellow : Theme.surface0
                        implicitHeight: 24
                        implicitWidth: dndLabel.implicitWidth + 14

                        Text {
                            id: dndLabel
                            anchors.centerIn: parent
                            renderType: Text.NativeRendering
                            text: root.dnd ? "DND On" : "DND"
                            color: root.dnd ? Theme.crust : Theme.subtext1
                            font.family: Theme.fontSans
                            font.pixelSize: 12
                            font.bold: true
                            font.hintingPreference: Font.PreferVerticalHinting
                        }

                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: root.toggleDnd()
                        }
                    }

                    // Clear all button
                    Rectangle {
                        visible: root.count > 0
                        radius: 6
                        color: clearMa.containsMouse ? Theme.surface1 : Theme.surface0
                        implicitHeight: 24
                        implicitWidth: clearLabel.implicitWidth + 14

                        Text {
                            id: clearLabel
                            anchors.centerIn: parent
                            renderType: Text.NativeRendering
                            text: "Clear"
                            color: Theme.text
                            font.family: Theme.fontSans
                            font.pixelSize: 12
                            font.bold: true
                            font.hintingPreference: Font.PreferVerticalHinting
                        }

                        MouseArea {
                            id: clearMa
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: root.clearAll()
                        }
                    }

                    // Close drawer button
                    Rectangle {
                        radius: 6
                        color: closeDrawerMa.containsMouse ? Theme.surface1 : "transparent"
                        implicitHeight: 24
                        implicitWidth: 24

                        Text {
                            anchors.centerIn: parent
                            renderType: Text.NativeRendering
                            text: "close"
                            color: Theme.subtext0
                            font.family: Theme.fontIcons
                            font.pixelSize: 16
                            font.hintingPreference: Font.PreferVerticalHinting
                        }

                        MouseArea {
                            id: closeDrawerMa
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: root.drawerOpen = false
                        }
                    }
                }

                // Empty state
                Text {
                    visible: root.count === 0
                    Layout.fillWidth: true
                    Layout.topMargin: 14
                    Layout.bottomMargin: 18
                    horizontalAlignment: Text.AlignHCenter
                    renderType: Text.NativeRendering
                    text: root.dnd ? "Do Not Disturb is enabled" : "No notifications"
                    color: Theme.overlay0
                    font.family: Theme.fontSans
                    font.pixelSize: 13
                    font.hintingPreference: Font.PreferVerticalHinting
                }

                // History list (newest first)
                Flickable {
                    visible: root.count > 0
                    Layout.fillWidth: true
                    Layout.preferredHeight: Math.min(540, historyColumn.implicitHeight)
                    contentHeight: historyColumn.implicitHeight
                    clip: true
                    boundsBehavior: Flickable.StopAtBounds

                    Column {
                        id: historyColumn
                        width: parent.width
                        spacing: 8

                        Repeater {
                            model: [...server.trackedNotifications.values].reverse()

                            delegate: NotificationCard {
                                required property var modelData
                                width: historyColumn.width
                                notif: modelData
                                timestamp: ""
                                autoCloseMs: 0
                                iconSource: root.resolveIcon(modelData)
                                critical: root.isCritical(modelData)

                                onDismissRequested: modelData.dismiss()
                                onActionTriggered: action => {
                                    action.invoke()
                                    if (!modelData.resident)
                                        modelData.dismiss()
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    component NotificationCard: Rectangle {
        id: card
        property var notif
        property string timestamp: ""
        property int autoCloseMs: 0
        property string iconSource: ""
        property bool critical: false

        signal timedOut()
        signal dismissRequested()
        signal actionTriggered(var action)

        radius: 10
        color: Qt.rgba(Theme.base.r, Theme.base.g, Theme.base.b, 0.96)
        border.width: 1
        border.color: critical ? Theme.red : Theme.surface1
        implicitHeight: contentCol.implicitHeight + 20

        Timer {
            interval: card.autoCloseMs
            running: card.autoCloseMs > 0 && !cardHover.containsMouse
            repeat: false
            onTriggered: card.timedOut()
        }

        MouseArea {
            id: cardHover
            anchors.fill: parent
            hoverEnabled: true
            acceptedButtons: Qt.LeftButton | Qt.RightButton
            onClicked: card.dismissRequested()
        }

        ColumnLayout {
            id: contentCol
            anchors {
                top: parent.top
                left: parent.left
                right: parent.right
                margins: 10
            }
            spacing: 8

            RowLayout {
                Layout.fillWidth: true
                spacing: 10

                // Crisp SVG/image icon or clean vector fallback badge
                Item {
                    Layout.preferredWidth: 38
                    Layout.preferredHeight: 38
                    Layout.alignment: Qt.AlignTop

                    Image {
                        anchors.fill: parent
                        visible: card.iconSource !== "" && status === Image.Ready
                        source: card.iconSource
                        sourceSize.width: 48
                        sourceSize.height: 48
                        fillMode: Image.PreserveAspectFit
                        smooth: true
                    }

                    Rectangle {
                        anchors.fill: parent
                        visible: card.iconSource === ""
                        radius: 9
                        color: card.critical ? Qt.rgba(Theme.red.r, Theme.red.g, Theme.red.b, 0.2) : Theme.surface0

                        Text {
                            anchors.centerIn: parent
                            renderType: Text.NativeRendering
                            text: card.critical ? "error" : "notifications"
                            color: card.critical ? Theme.red : Theme.blue
                            font.family: Theme.fontIcons
                            font.pixelSize: 22
                            font.hintingPreference: Font.PreferVerticalHinting
                            font.variableAxes: ({ "FILL": 1, "wght": 500, "opsz": 22 })
                        }
                    }
                }

                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 2

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 6

                        Text {
                            renderType: Text.NativeRendering
                            text: (card.notif && card.notif.appName) ? card.notif.appName : ""
                            visible: text !== ""
                            color: card.critical ? Theme.red : Theme.subtext0
                            font.family: Theme.fontSans
                            font.pixelSize: 11
                            font.bold: true
                            font.hintingPreference: Font.PreferVerticalHinting
                            elide: Text.ElideRight
                            Layout.fillWidth: true
                        }

                        Text {
                            renderType: Text.NativeRendering
                            text: card.timestamp
                            visible: text !== ""
                            color: Theme.overlay0
                            font.family: Theme.fontMono
                            font.pixelSize: 11
                            font.hintingPreference: Font.PreferVerticalHinting
                        }

                        Rectangle {
                            width: 18
                            height: 18
                            radius: 9
                            color: closeBtnMa.containsMouse ? Theme.surface1 : "transparent"

                            Text {
                                anchors.centerIn: parent
                                renderType: Text.NativeRendering
                                text: "close"
                                color: Theme.overlay0
                                font.family: Theme.fontIcons
                                font.pixelSize: 14
                                font.hintingPreference: Font.PreferVerticalHinting
                            }

                            MouseArea {
                                id: closeBtnMa
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: card.dismissRequested()
                            }
                        }
                    }

                    Text {
                        Layout.fillWidth: true
                        renderType: Text.NativeRendering
                        text: card.notif ? card.notif.summary : ""
                        color: Theme.text
                        font.family: Theme.fontSans
                        font.pixelSize: 13
                        font.bold: true
                        font.hintingPreference: Font.PreferVerticalHinting
                        wrapMode: Text.Wrap
                        maximumLineCount: 2
                        elide: Text.ElideRight
                    }

                    Text {
                        Layout.fillWidth: true
                        visible: text !== ""
                        renderType: Text.NativeRendering
                        text: card.notif ? card.notif.body : ""
                        color: Theme.subtext1
                        font.family: Theme.fontSans
                        font.pixelSize: 12
                        font.hintingPreference: Font.PreferVerticalHinting
                        wrapMode: Text.Wrap
                        maximumLineCount: 4
                        elide: Text.ElideRight
                    }
                }
            }

            // Notification actions
            RowLayout {
                visible: card.notif && card.notif.actions && card.notif.actions.length > 0
                Layout.fillWidth: true
                spacing: 6

                Repeater {
                    model: card.notif ? card.notif.actions : []

                    delegate: Rectangle {
                        required property var modelData
                        Layout.fillWidth: true
                        implicitHeight: 26
                        radius: 6
                        color: actMa.containsMouse ? Theme.surface1 : Theme.surface0

                        Text {
                            anchors.centerIn: parent
                            renderType: Text.NativeRendering
                            text: modelData.text
                            color: Theme.text
                            font.family: Theme.fontSans
                            font.pixelSize: 12
                            font.bold: true
                            font.hintingPreference: Font.PreferVerticalHinting
                            elide: Text.ElideRight
                            width: parent.width - 12
                            horizontalAlignment: Text.AlignHCenter
                        }

                        MouseArea {
                            id: actMa
                            anchors.fill: parent
                            hoverEnabled: true
                            cursorShape: Qt.PointingHandCursor
                            onClicked: card.actionTriggered(modelData)
                        }
                    }
                }
            }
        }
    }
}
