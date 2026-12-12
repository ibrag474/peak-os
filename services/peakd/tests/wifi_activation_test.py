"""Contract tests for the helper using dbus-python's real wire argument encoder."""

import contextlib
import importlib.util
import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch

import dbus
from dbus.lowlevel import MethodCallMessage

spec = importlib.util.spec_from_file_location(
    "wifi_activate", Path(__file__).resolve().parents[1] / "helpers" / "wifi-activate.py"
)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)

DEVICE = helper.ROOT + "/Devices/1"
AP = helper.ROOT + "/AccessPoint/2"
ACTIVE = helper.ROOT + "/ActiveConnection/3"
OWNER = ":1.19"
SECRET = "fictional-test-passphrase"


class Loop:
    running = False

    def is_running(self):
        return self.running

    def quit(self):
        self.running = False


class Bus:
    def __init__(self, mode):
        self.mode = mode
        self.signals = {}
        self.close_count = 0
        self.request = None
        self.loop = Loop()

    def get_name_owner(self, name):
        assert name == helper.NM
        return OWNER

    def get_object(self, owner, path, *, introspect):
        assert owner == OWNER and introspect is False
        return path

    def add_signal_receiver(self, callback, *, signal_name, **_match):
        self.signals[signal_name] = callback

    def call_on_disconnection(self, callback):
        self.disconnected = callback

    def Get(self, interface, name, **_options):
        if (interface, name) == (helper.WIRELESS, "AccessPoints"):
            return [] if self.mode == "stale" else [AP]
        assert (interface, name) == (helper.ACTIVE, "State")
        return 2 if self.mode == "already-active" else 1

    def GetAll(self, interface, **_options):
        assert interface == helper.NM + ".AccessPoint"
        return {"Ssid": b"Guest" if self.mode != "changed" else b"Other",
                "Flags": 1, "WpaFlags": 0, "RsnFlags": 0x400}

    def AddAndActivateConnection2(self, *args, signature, reply_handler, error_handler, **_options):
        msg = MethodCallMessage(OWNER, helper.ROOT, helper.NM, "AddAndActivateConnection2")
        msg.append(*args, signature=signature)
        self.request = msg

        def run():
            self.loop.running = True
            signal = self.signals["StateChanged"]
            if self.mode == "denied":
                error_handler(dbus.DBusException("private details", name=helper.NM + ".PermissionDenied"))
            elif self.mode in ("auth", "ip", "removed"):
                signal(3, {"auth": 9, "ip": 5, "removed": 14}[self.mode], ACTIVE)
                reply_handler("/profile", ACTIVE, {})
            elif self.mode == "bus-gone":
                self.disconnected(self)
            else:
                reply_handler("/profile", ACTIVE, {})
                if self.mode != "already-active":
                    signal(2, 0, helper.ROOT + "/ActiveConnection/99")
                    signal(2, 0, ACTIVE)
                signal(3, 2, ACTIVE)
            assert not self.loop.running

        self.loop.run = run

    def close(self):
        self.close_count += 1


class ActivationTest(unittest.TestCase):
    def simulate(self, mode, security="wpa3-personal"):
        request = {
            "id": "ef8be3f8-ec8b-4261-8e7c-5f832e7a87a4", "device": DEVICE, "ap": AP,
            "ssid": list(b"Guest"), "flags": [1, 0, 0x400], "security": security, "password": SECRET,
        }
        bus = Bus(mode)
        output = io.StringIO()
        with (
            patch.object(helper, "DBusGMainLoop"),
            patch.object(helper.dbus, "SystemBus", return_value=bus) as system_bus,
            patch.object(helper.dbus, "Interface", return_value=bus),
            patch.object(helper.GLib, "MainLoop", return_value=bus.loop),
            patch.object(helper.GLib, "io_add_watch"),
            contextlib.redirect_stdout(output),
        ):
            helper.activate(request)
        system_bus.assert_called_once_with(private=True)
        self.assertEqual(bus.close_count, 1)
        self.assertNotIn(SECRET, output.getvalue())
        return bus.request, [json.loads(line) for line in output.getvalue().splitlines()]

    def test_saved_activation_cancels_only_its_active_path_or_releases_monitoring(self):
        for keep in (False, True):
            with self.subTest(keep=keep):
                bus = Bus("already-active")
                profile_path = helper.ROOT + "/Settings/1"
                calls = []
                request = {
                    "profileId": "ef8be3f8-ec8b-4261-8e7c-5f832e7a87a4",
                    "device": DEVICE, "ap": AP, "ssid": list(b"Guest"),
                    "flags": [1, 0, 0x400], "security": "wpa3-personal",
                }

                class Input:
                    buffer = io.BytesIO(b"K" if keep else b"")

                    def fileno(self):
                        return 0

                def watch(fd, _priority, condition, callback):
                    bus.parent_closed = lambda: callback(fd, condition)

                def activate(profile, device, ap, *, signature, reply_handler, **_kwargs):
                    self.assertEqual((profile, device, ap, signature), (profile_path, DEVICE, AP, "ooo"))

                    def run():
                        bus.loop.running = True
                        if not keep:
                            bus.parent_closed()
                        reply_handler(ACTIVE)
                        if keep:
                            bus.parent_closed()
                        self.assertFalse(bus.loop.running)

                    bus.loop.run = run

                bus.ActivateConnection = activate
                def deactivate(path, *, signature=None, **_kwargs):
                    message = MethodCallMessage(OWNER, helper.ROOT, helper.NM, "DeactivateConnection")
                    message.append(path, signature=signature)
                    calls.append(message)

                bus.DeactivateConnection = deactivate
                output = io.StringIO()
                with (
                    patch.object(helper, "DBusGMainLoop"),
                    patch.object(helper.dbus, "SystemBus", return_value=bus),
                    patch.object(helper.dbus, "Interface", return_value=bus),
                    patch.object(helper.GLib, "MainLoop", return_value=bus.loop),
                    patch.object(helper.GLib, "io_add_watch", side_effect=watch),
                    patch.object(helper.sys, "stdin", Input()),
                    patch.object(helper, "require_profile", return_value=(profile_path, (
                        None, None, {"ssid": request["ssid"], "security": request["security"]},
                    ))),
                    contextlib.redirect_stdout(output),
                ):
                    helper.activate(request)
                if keep:
                    self.assertEqual(json.loads(output.getvalue()), {"status": "connected", "path": ACTIVE})
                    self.assertEqual(calls, [])
                else:
                    self.assertEqual(output.getvalue(), "")
                    self.assertEqual(len(calls), 1)
                    self.assertEqual(calls[0].get_signature(), "o")
                    self.assertEqual(calls[0].get_args_list(), [ACTIVE])

    def test_sae_wire_settings_bind_to_client_and_limit_access(self):
        message, output = self.simulate("connect")
        self.assertEqual(message.get_signature(), "a{sa{sv}}ooa{sv}")
        settings, device, ap, options = message.get_args_list(byte_arrays=True)
        self.assertEqual((device, ap), (DEVICE, AP))
        self.assertEqual(dict(options), {"persist": "volatile", "bind-activation": "dbus-client"})
        self.assertEqual(settings["802-11-wireless"]["ssid"], b"Guest")
        self.assertFalse(settings["connection"]["autoconnect"])
        self.assertEqual(len(settings["connection"]["permissions"]), 1)
        self.assertTrue(settings["connection"]["permissions"][0].startswith("user:"))
        security = settings["802-11-wireless-security"]
        self.assertEqual((security["key-mgmt"], security["psk"], security["pmf"]), ("sae", SECRET, 3))
        self.assertEqual(output, [{"status": "connected", "path": ACTIVE}])

    def test_open_network_sends_no_security_settings(self):
        message, output = self.simulate("already-active", "open")
        settings, *_ = message.get_args_list()
        self.assertNotIn("802-11-wireless-security", settings)
        self.assertEqual(output, [{"status": "connected", "path": ACTIVE}])

    def test_wpa2_uses_rsn_without_sae(self):
        message, _ = self.simulate("connect", "wpa2-personal")
        settings, *_ = message.get_args_list()
        security = settings["802-11-wireless-security"]
        self.assertEqual((security["key-mgmt"], list(security["proto"])), ("wpa-psk", ["rsn"]))

    def test_stale_access_point_never_reaches_activation(self):
        for mode in ("stale", "changed"):
            with self.subTest(mode=mode):
                message, output = self.simulate(mode)
                self.assertIsNone(message)
                self.assertEqual(output, [{"status": "failed", "code": "NETWORK_NOT_FOUND"}])

    def test_bus_disconnection_closes_the_helper_without_exposing_credentials(self):
        message, output = self.simulate("bus-gone")
        self.assertIsNotNone(message)
        self.assertEqual(output, [])

    def test_ip_failure_and_adapter_removal_have_specific_results(self):
        for mode, code in (("ip", "IP_CONFIG_FAILED"), ("removed", "ADAPTER_UNAVAILABLE")):
            _, output = self.simulate(mode)
            self.assertEqual(output, [{"status": "failed", "code": code}])

    def test_auth_failure_and_policy_denial_have_sanitized_results(self):
        for mode, code in (("auth", "AUTHENTICATION_FAILED"), ("denied", "CONNECTION_DENIED")):
            with self.subTest(mode=mode):
                _, output = self.simulate(mode)
                self.assertEqual(output, [{"status": "failed", "code": code}])


if __name__ == "__main__":
    unittest.main()
