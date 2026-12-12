"""Saved-profile D-Bus contract tests without system bus access."""

import os
from pathlib import Path
import pwd
import sys
import unittest

import dbus
from dbus.lowlevel import MethodCallMessage

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "helpers"))
import wifi_profiles as profiles

OWNER = ":1.37"
UUID = "dbdbd82a-838b-4d59-887c-319092bbe76d"
PROFILE = profiles.ROOT + "/Settings/1"
DEVICE = profiles.ROOT + "/Devices/1"
ACTIVE = profiles.ROOT + "/ActiveConnection/1"
USERNAME = pwd.getpwuid(os.getuid()).pw_name


class Bus:
    def __init__(self):
        self.flags = 0
        self.version = 177
        self.device_active = ACTIVE
        self.calls = []
        self.config = {
            "connection": {
                "uuid": UUID, "type": "802-11-wireless", "id": "test-network",
                "permissions": dbus.Array([f"user:{USERNAME}:"], signature="s"),
                "autoconnect": dbus.Boolean(False),
            },
            "802-11-wireless": {"ssid": dbus.ByteArray(b"Lab")},
            "802-11-wireless-security": {"key-mgmt": "wpa-psk", "psk-flags": dbus.UInt32(0)},
            "ipv4": {"method": "auto"},
        }

    def get_object(self, owner, path, *, introspect):
        assert owner == OWNER and introspect is False
        return self

    def get_dbus_method(self, name, _interface):
        return getattr(self, name)

    def ListConnections(self, **_kwargs):
        return [PROFILE, PROFILE, profiles.ROOT + "/Devices/7"]

    def GetConnectionByUuid(self, uuid, **_kwargs):
        assert UUID == uuid
        return PROFILE

    def Get(self, _interface, field, **_kwargs):
        self.calls.append(field)
        return {
            "Flags": dbus.UInt32(self.flags),
            "VersionId": dbus.UInt64(self.version),
            "ActiveConnection": self.device_active,
        }[field]

    def GetAll(self, name, **_kwargs):
        assert name == profiles.ACTIVE
        return {"Uuid": UUID, "Type": "802-11-wireless", "Devices": [DEVICE], "Connection": PROFILE, "State": 2}

    def GetSettings(self, **_kwargs):
        self.calls.append("GetSettings")
        return {key: value.copy() for key, value in self.config.items()}

    def Update2(self, *args, signature, **_kwargs):
        message = MethodCallMessage(OWNER, PROFILE, profiles.PROFILE, "Update2")
        message.append(*args, signature=signature)
        self.calls.append(message)

    def Delete(self, **_kwargs):
        self.calls.append("Delete")

    def DeactivateConnection(self, path, *, signature=None, **_kwargs):
        message = MethodCallMessage(OWNER, profiles.ROOT, profiles.NM, "DeactivateConnection")
        message.append(path, signature=signature)
        self.calls.append(message)


class ProfileTests(unittest.TestCase):
    def setUp(self):
        self.bus = Bus()

    def command(self, name, **request):
        return profiles.change_profile(self.bus, OWNER, name, request)

    def test_list_only_supported_private_persistent_profiles(self):
        listed = self.command("list")
        self.assertEqual(listed, [{
            "uuid": UUID, "ssid": list(b"Lab"), "security": "wpa2-personal", "autoConnect": False,
        }])
        for flags in (1, 2, 4, 8):
            self.bus.flags = flags
            self.assertEqual(self.command("list"), [])
        self.bus.flags = 0
        self.bus.config["connection"]["permissions"] = []
        self.assertEqual(self.command("list"), [])
        with self.assertRaisesRegex(profiles.ProfileError, "PROFILE_NOT_FOUND"):
            self.command("forget", uuid=UUID)
        self.assertNotIn("Delete", self.bus.calls)

    def test_update_changes_only_autoconnect_and_passes_version(self):
        self.command("update", uuid=UUID, autoConnect=True)
        self.assertEqual(self.bus.calls[:3], ["VersionId", "Flags", "GetSettings"])
        message = self.bus.calls[-1]
        self.assertEqual(message.get_signature(), "a{sa{sv}}ua{sv}")
        config, flags, options = message.get_args_list(byte_arrays=True)
        self.assertEqual(config["connection"]["autoconnect"], True)
        self.assertEqual(config["ipv4"]["method"], "auto")
        self.assertNotIn("psk", config["802-11-wireless-security"])
        self.assertEqual(flags, 0x41)
        self.assertEqual(options["version-id"], 177)

    def test_update_without_version_fails_closed(self):
        self.bus.version = 0
        with self.assertRaisesRegex(profiles.ProfileError, "PROFILE_FAILED"):
            self.command("update", uuid=UUID, autoConnect=True)

    def test_remember_promotes_only_the_current_volatile_profile(self):
        self.bus.flags = profiles.UNSAVED | profiles.VOLATILE
        self.command("remember", uuid=UUID, device=DEVICE, active=ACTIVE)
        config, flags, _ = self.bus.calls[-1].get_args_list(byte_arrays=True)
        self.assertEqual(config["connection"]["id"], "Lab")
        self.assertEqual(config["connection"]["autoconnect"], False)
        self.assertEqual(config["connection"]["uuid"], UUID)
        self.assertEqual(flags, 0x41)
        self.bus.device_active = "/"
        with self.assertRaisesRegex(profiles.ProfileError, "PROFILE_CHANGED"):
            self.command("remember", uuid=UUID, device=DEVICE, active=ACTIVE)
        self.assertEqual(sum(isinstance(item, MethodCallMessage) for item in self.bus.calls), 1)

    def test_forget_and_disconnect_use_only_the_resolved_uuid_and_active_path(self):
        self.command("disconnect", uuid=UUID, device=DEVICE, active=ACTIVE)
        message = self.bus.calls[-1]
        self.assertEqual(message.get_signature(), "o")
        self.assertEqual(message.get_args_list(), [ACTIVE])
        self.command("forget", uuid=UUID)
        self.assertEqual(self.bus.calls[-1], "Delete")


if __name__ == "__main__":
    unittest.main()
