"""One private system-bus client that owns a single volatile Wi-Fi activation."""

import json
import os
import pwd
import re
import sys
from collections import deque

import dbus
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

NM = "org.freedesktop.NetworkManager"
ROOT = "/org/freedesktop/NetworkManager"
PROPERTIES = "org.freedesktop.DBus.Properties"
ACTIVE = NM + ".Connection.Active"
WIRELESS = NM + ".Device.Wireless"
ACTIVATED = 2
DEACTIVATING = 3
AUTH_REASONS = (9, 10)  # NoSecrets, LoginFailed


def send(status, **fields):
    print(json.dumps({"status": status, **fields}), flush=True)


def call_error(error):
    name = error.get_dbus_name() or ""
    if name.endswith((".PermissionDenied", ".AccessDenied", ".NotAuthorized", ".AuthFailed")):
        return "CONNECTION_DENIED"
    if name.endswith((".UnknownObject", ".UnknownAccessPoint", ".AccessPointNotFound")):
        return "NETWORK_NOT_FOUND"
    return "CONNECTION_FAILED"


def settings(request):
    username = pwd.getpwuid(os.getuid()).pw_name
    config = {
        "connection": {
            "id": "Peak OS temporary Wi-Fi",
            "type": "802-11-wireless",
            "uuid": request["id"],
            "autoconnect": False,
            "permissions": dbus.Array([f"user:{username}:"], signature="s"),
        },
        "802-11-wireless": {"ssid": dbus.ByteArray(bytes(request["ssid"])), "mode": "infrastructure"},
    }
    if request["security"] != "open":
        config["802-11-wireless-security"] = {
            "key-mgmt": {"wpa2-personal": "wpa-psk", "wpa3-personal": "sae"}[request["security"]],
            "proto": dbus.Array(["rsn"], signature="s"),
            "psk": request["password"],
            "wps-method": dbus.UInt32(1),
        }
        if request["security"] == "wpa3-personal":
            config["802-11-wireless-security"]["pmf"] = dbus.Int32(3)
    return config


def activate(request):
    device, ap = request["device"], request["ap"]
    if not re.fullmatch(ROOT + r"/Devices/[0-9]+", device) or not re.fullmatch(
        ROOT + r"/AccessPoint/[0-9]+", ap
    ):
        send("failed", code="NETWORK_NOT_FOUND")
        return

    DBusGMainLoop(set_as_default=True)
    bus = dbus.SystemBus(private=True)
    loop = GLib.MainLoop()
    try:
        # Bind reads, signals and activation to one NetworkManager owner.
        owner = bus.get_name_owner(NM)
        properties = dbus.Interface(bus.get_object(owner, device, introspect=False), PROPERTIES)
        if ap not in properties.Get(WIRELESS, "AccessPoints", timeout=3):
            send("failed", code="NETWORK_NOT_FOUND")
            return
        ap_properties = dbus.Interface(bus.get_object(owner, ap, introspect=False), PROPERTIES)
        observed = ap_properties.GetAll(NM + ".AccessPoint", byte_arrays=True, timeout=3)
        if list(observed["Ssid"]) != request["ssid"] or [
            int(observed[key]) for key in ("Flags", "WpaFlags", "RsnFlags")
        ] != request["flags"]:
            send("failed", code="NETWORK_NOT_FOUND")
            return

        early = deque(maxlen=32)
        active = None
        connected = False

        def update(state, reason, path):
            nonlocal connected
            if active is None:
                early.append((state, reason, path))
            elif path == active:
                if state >= DEACTIVATING:
                    if not connected:
                        code = "CONNECTION_FAILED"
                        if reason in AUTH_REASONS and request["security"] != "open":
                            code = "AUTHENTICATION_FAILED"
                        send("failed", code=code)
                    loop.quit()
                elif state == ACTIVATED and not connected:
                    connected = True
                    send("connected", path=active)

        def accepted(_profile, path, _result):
            nonlocal active
            active = str(path)
            for change in early:
                update(*change)
                if not loop.is_running():
                    return
            early.clear()
            if not connected:
                # The method can return after activation. Read the initial state as well
                # as listening for subsequent changes and their reason codes.
                props = dbus.Interface(bus.get_object(owner, active, introspect=False), PROPERTIES)
                try:
                    if props.Get(ACTIVE, "State", timeout=3) == ACTIVATED:
                        update(ACTIVATED, 0, active)
                except dbus.DBusException:
                    pass  # A terminal signal may already be queued.

        def failed(error):
            send("failed", code=call_error(error))
            loop.quit()

        def owner_changed(_name, previous, _current):
            if previous == owner:
                if not connected:
                    send("failed", code="CONNECTION_FAILED")
                loop.quit()

        def parent_closed(_fd, _condition):
            loop.quit()
            return GLib.SOURCE_REMOVE

        bus.call_on_disconnection(lambda _bus: loop.quit())
        bus.add_signal_receiver(
            update, signal_name="StateChanged", dbus_interface=ACTIVE,
            bus_name=owner, path_keyword="path",
        )
        bus.add_signal_receiver(
            owner_changed, signal_name="NameOwnerChanged", dbus_interface="org.freedesktop.DBus",
            bus_name="org.freedesktop.DBus", path="/org/freedesktop/DBus", arg0=NM,
        )
        # No more input is expected once the activation request has been read.
        GLib.io_add_watch(
            sys.stdin.fileno(), GLib.PRIORITY_DEFAULT,
            GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, parent_closed,
        )
        manager = dbus.Interface(bus.get_object(owner, ROOT, introspect=False), NM)
        manager.AddAndActivateConnection2(
            settings(request), device, ap,
            {"persist": "volatile", "bind-activation": "dbus-client"},
            signature="a{sa{sv}}ooa{sv}", timeout=8, reply_handler=accepted, error_handler=failed,
        )
        request.pop("password", None)
        loop.run()
    finally:
        bus.close()


def main():
    if len(sys.argv) == 2 and sys.argv[1] == "--check":
        return
    if len(sys.argv) != 1 or os.getuid() == 0:
        sys.exit(1)
    try:
        line = sys.stdin.buffer.readline(4097)
        if not line.endswith(b"\n") or len(line) > 4096:
            raise ValueError()
        request = json.loads(line)
        del line
        activate(request)
    except dbus.DBusException as error:
        send("failed", code=call_error(error))
    except Exception:
        # Never print exception details or echo input.
        send("failed", code="CONNECTION_FAILED")


if __name__ == "__main__":
    main()
