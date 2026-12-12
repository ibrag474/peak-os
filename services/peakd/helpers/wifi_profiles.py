"""NetworkManager saved-profile operations for the launching user."""

import os
import pwd
import re
import uuid

import dbus

NM = "org.freedesktop.NetworkManager"
ROOT = "/org/freedesktop/NetworkManager"
PROPERTIES = "org.freedesktop.DBus.Properties"
ACTIVE = NM + ".Connection.Active"
SETTINGS = NM + ".Settings"
PROFILE = SETTINGS + ".Connection"
UNSAVED = 1
VOLATILE = 4
INELIGIBLE_FLAGS = UNSAVED | 2 | VOLATILE | 8
UPDATE_TO_DISK = 1 | 0x40  # persist changes without reapplying unrelated active settings


class ProfileError(Exception):
    pass


def profile_error(error):
    if isinstance(error, ProfileError):
        return str(error)
    name = error.get_dbus_name() or ""
    if name.endswith((".PermissionDenied", ".AccessDenied", ".NotAuthorized", ".AuthFailed")):
        return "PROFILE_DENIED"
    if name.endswith((".UnknownObject", ".InvalidConnection", ".ConnectionNotAvailable", ".ConnectionNotActive")):
        return "PROFILE_NOT_FOUND"
    if name.endswith(".VersionIdMismatch"):
        return "PROFILE_CHANGED"
    return "PROFILE_FAILED"


def owns_profile(config):
    username = pwd.getpwuid(os.getuid()).pw_name
    permissions = config.get("connection", {}).get("permissions", [])
    return list(permissions) == [f"user:{username}:"]


def profile_summary(config):
    connection = config.get("connection", {})
    wifi = config.get("802-11-wireless", {})
    secured = config.get("802-11-wireless-security")
    if (
        connection.get("type") != "802-11-wireless"
        or not owns_profile(config)
        or wifi.get("mode", "infrastructure") != "infrastructure"
        or wifi.get("hidden", False)
        or "802-1x" in config
    ):
        return None
    security = "open" if secured is None else {
        "wpa-psk": "wpa2-personal", "sae": "wpa3-personal",
    }.get(secured.get("key-mgmt"))
    raw = wifi.get("ssid", b"")
    if not security or not 1 <= len(raw) <= 32 or not any(raw):
        return None
    try:
        profile_id = str(uuid.UUID(connection.get("uuid", "")))
    except ValueError:
        return None
    return {
        "uuid": profile_id, "ssid": list(raw), "security": security,
        "autoConnect": bool(connection.get("autoconnect", True)),
    }


def interface(bus, owner, path, name):
    return dbus.Interface(bus.get_object(owner, path, introspect=False), name)


def settings_manager(bus, owner):
    return interface(bus, owner, ROOT + "/Settings", SETTINGS)


def read_profile(bus, owner, path, *, volatile=False, for_update=False):
    if not re.fullmatch(ROOT + r"/Settings/[0-9]+", path):
        return None
    props = interface(bus, owner, path, PROPERTIES)
    version = props.Get(PROFILE, "VersionId", timeout=2) if for_update else None
    flags = int(props.Get(PROFILE, "Flags", timeout=2))
    if (not volatile and flags & INELIGIBLE_FLAGS) or (
        volatile and flags & INELIGIBLE_FLAGS != (UNSAVED | VOLATILE)
    ):
        return None
    profile = interface(bus, owner, path, PROFILE)
    # GetSettings excludes secrets. NetworkManager retains existing secrets on Update2.
    config = profile.GetSettings(byte_arrays=True, timeout=2)
    summary = profile_summary(config)
    return (profile, config, summary, version) if summary else None


def require_profile(bus, owner, profile_id, *, volatile=False, for_update=False):
    path = settings_manager(bus, owner).GetConnectionByUuid(profile_id, timeout=2)
    record = read_profile(bus, owner, path, volatile=volatile, for_update=for_update)
    if not record or record[2]["uuid"] != profile_id:
        raise ProfileError("PROFILE_NOT_FOUND")
    return path, record


def verified_active(bus, owner, request):
    path = request["active"]
    device = request["device"]
    if not re.fullmatch(ROOT + r"/ActiveConnection/[0-9]+", path) or not re.fullmatch(
        ROOT + r"/Devices/[0-9]+", device
    ):
        raise ProfileError("PROFILE_CHANGED")
    props = interface(bus, owner, path, PROPERTIES).GetAll(ACTIVE, timeout=2)
    if (
        props.get("Type") != "802-11-wireless"
        or props.get("Uuid") != request["uuid"]
        or props.get("State") != 2
        or device not in props.get("Devices", [])
    ):
        raise ProfileError("PROFILE_CHANGED")
    selected = interface(bus, owner, device, PROPERTIES).Get(
        NM + ".Device", "ActiveConnection", timeout=2,
    )
    if selected != path:
        raise ProfileError("PROFILE_CHANGED")
    return props.get("Connection")


def change_profile(bus, owner, command, request):
    if command == "list":
        results = []
        paths = settings_manager(bus, owner).ListConnections(timeout=2)
        for path in sorted(set(paths))[:256]:
            try:
                entry = read_profile(bus, owner, path)
                if entry:
                    results.append(entry[2])
            except dbus.DBusException as error:
                if profile_error(error) not in ("PROFILE_NOT_FOUND", "PROFILE_DENIED"):
                    raise
        return results

    promote = command == "remember"
    path, (profile, config, summary, version) = require_profile(
        bus, owner, request["uuid"], volatile=promote, for_update=command in ("update", "remember"),
    )
    if command in ("remember", "disconnect") and verified_active(bus, owner, request) != path:
        raise ProfileError("PROFILE_CHANGED")

    if command == "forget":
        profile.Delete(timeout=4)
    elif command == "disconnect":
        # The exact activation may disappear, but this cannot disconnect its replacement.
        interface(bus, owner, ROOT, NM).DeactivateConnection(request["active"], signature="o", timeout=4)
    elif command in ("update", "remember"):
        if command == "update" and request["autoConnect"] == summary["autoConnect"]:
            return None
        if not version:
            raise ProfileError("PROFILE_FAILED")
        connection = config["connection"]
        connection["autoconnect"] = dbus.Boolean(False if promote else request["autoConnect"], variant_level=1)
        if promote:
            name = bytes(summary["ssid"]).decode("utf-8", "replace")
            connection["id"] = dbus.String("".join(c if c.isprintable() else "�" for c in name), variant_level=1)
        profile.Update2(
            config, UPDATE_TO_DISK, {"version-id": dbus.UInt64(version)},
            signature="a{sa{sv}}ua{sv}", timeout=4,
        )
    else:
        raise ProfileError("PROFILE_FAILED")
    return None
