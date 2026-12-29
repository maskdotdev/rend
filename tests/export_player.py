#!/usr/bin/env python3
"""Check tools/export/player.py against small made-up players, held in memory.

  python3 tests/export_player.py
"""
import io
import pathlib
import plistlib
import struct
import sys
import unittest
import zipfile

sys.dont_write_bytecode = True
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "tools/export"))
from player import check_player  # noqa: E402

MAIN, SDL = "lib/arm64-v8a/libmain.so", "lib/arm64-v8a/libSDL3.so"
MAC, PHONE = "Sunskip.app/Contents/MacOS/Sunskip", "Sunskip.app/Sunskip"
MAC_PLIST, PHONE_PLIST = "Sunskip.app/Contents/Info.plist", "Sunskip.app/Info.plist"


def elf(number, kind=3, entry=0x1000, bits=2):
    return b"\x7fELF" + bytes([bits, 1, 1]) + bytes(9) + struct.pack("<HHIQ", kind, number, 1, entry) + bytes(200)


def pe(number, flags=0x22, magic=0x20B):
    header = b"PE\0\0" + struct.pack("<HHIIIHHH", number, 5, 0, 0, 0, 240, flags, magic)
    return b"MZ" + bytes(58) + struct.pack("<I", 120) + bytes(56) + header + bytes(200)


def mach_o(number, kind=2):
    return struct.pack("<8I", 0xFEEDFACF, number, 0, kind, 9, 0, 0, 0) + bytes(200)


def plist(platform, title="Sunskip", form=plistlib.FMT_XML, **extra):
    return plistlib.dumps({"CFBundleExecutable": title, "CFBundleSupportedPlatforms": [platform], **extra}, fmt=form)


ELF_ARM, ELF_X64, PE_ARM, PE_X64 = elf(183), elf(62), pe(0xAA64), pe(0x8664)
MACH_ARM, MACH_X64 = mach_o(0x0100000C), mach_o(0x01000007)
LIBRARY = elf(183, entry=0)
APK = {MAIN: LIBRARY + b"\0JNI_OnLoad\0SDL_main\0", "classes.dex": b"dex\n039\0" + bytes(100)}
PLAYERS = {
    ("linux", "arm64"): {"Sunskip": ELF_ARM},
    ("linux", "x64"): {"Sunskip": ELF_X64},
    ("windows", "arm64"): {"Sunskip.exe": PE_ARM},
    ("windows", "x64"): {"Sunskip.exe": PE_X64},
    ("android", "arm64"): APK,
    ("macos", "arm64"): {MAC: MACH_ARM, MAC_PLIST: plist("MacOSX")},
    ("macos", "x64"): {MAC: MACH_X64, MAC_PLIST: plist("MacOSX")},
    ("ios", "arm64"): {PHONE: MACH_ARM, PHONE_PLIST: plist("iPhoneOS")},
    ("ios-simulator", "arm64"): {PHONE: MACH_ARM, PHONE_PLIST: plist("iPhoneSimulator", form=plistlib.FMT_BINARY)},
}


class Player(unittest.TestCase):
    def check(self, target, arch, changes={}, mode=0o755, title="Sunskip", **player):
        """Check a good player after replacing some of its files, or removing those changed to None."""
        packed = io.BytesIO()
        with zipfile.ZipFile(packed, "w") as archive:
            for name, data in {**PLAYERS[target, arch], **changes}.items():
                if data is not None:
                    entry = zipfile.ZipInfo(name)
                    entry.external_attr = (0o100000 | mode) << 16
                    archive.writestr(entry, data, zipfile.ZIP_DEFLATED)
        with zipfile.ZipFile(packed) as archive:
            check_player(archive, target, arch, title, **player)

    def refuse(self, reason, *args, **options):
        with self.subTest(reason=reason, args=args[:2]):
            with self.assertRaises(ValueError) as caught:
                self.check(*args, **options)
            self.assertIn(reason, str(caught.exception))

    def test_every_target_accepts_its_own_player(self):
        for target, arch in PLAYERS:
            with self.subTest(target=target, arch=arch):
                self.check(target, arch)
        self.check("linux", "x64", {"Sunskip": elf(62, kind=2)})  # Linked at a fixed address.
        self.check("linux", "x64", mode=0o700)
        self.check("windows", "x64", mode=0o644)
        self.check("android", "arm64", mode=0)

    def test_the_wrong_processor_is_refused(self):
        arm, x64 = "is built for arm64, expected x64", "is built for x64, expected arm64"
        self.refuse("'Sunskip' " + arm, "linux", "x64", {"Sunskip": ELF_ARM})
        self.refuse("'Sunskip' " + x64, "linux", "arm64", {"Sunskip": ELF_X64})
        self.refuse("'Sunskip.exe' " + arm, "windows", "x64", {"Sunskip.exe": PE_ARM})
        self.refuse("'Sunskip.exe' " + x64, "windows", "arm64", {"Sunskip.exe": PE_X64})
        self.refuse(f"{MAC!r} {arm}", "macos", "x64", {MAC: MACH_ARM})
        self.refuse(f"{MAC!r} {x64}", "macos", "arm64", {MAC: MACH_X64})
        for target in "ios", "ios-simulator":
            self.refuse(f"{PHONE!r} {x64}", target, "arm64", {PHONE: MACH_X64})
        for name in MAIN, SDL:
            self.refuse(f"{name!r} {x64}", "android", "arm64", {MAIN: LIBRARY, name: elf(62, entry=0)})
        self.refuse("processor 0x14c", "windows", "x64", {"Sunskip.exe": pe(0x14C, magic=0x10B)})

    def test_missing_files_are_named(self):
        for (target, arch), files in PLAYERS.items():
            for name in files:
                self.refuse(f"there is no {name!r}", target, arch, {name: None})
        self.refuse("there is no 'Wispwake'", "linux", "x64", title="Wispwake")
        self.refuse("there is no 'Sunskip'", "linux", "x64", {"Sunskip": None, "Sunskip/": b""})

    def test_android_needs_sdl_in_either_place(self):
        self.check("android", "arm64", {MAIN: LIBRARY, SDL: LIBRARY})  # An older package.
        self.refuse(f"there is no {SDL!r}", "android", "arm64", {MAIN: LIBRARY})

    def test_unix_players_need_the_executable_bit(self):
        for target, arch in PLAYERS:
            if target not in ("windows", "android"):
                self.refuse("has no executable permission", target, arch, mode=0o644)

    def test_foreign_and_truncated_files_are_refused(self):
        cases = [
            ("linux", "x64", "Sunskip", "not a 64-bit ELF", ELF_X64[:63], MACH_X64, elf(62, bits=1)),
            ("windows", "x64", "Sunskip.exe", "not a Windows executable", PE_X64[:140], PE_X64[:40], ELF_X64),
            ("macos", "arm64", MAC, "not a 64-bit Mach-O", MACH_ARM[:31], ELF_ARM, b"\xca\xfe\xba\xbe" + bytes(60)),
            ("android", "arm64", MAIN, "not a 64-bit ELF", LIBRARY[:20], MACH_ARM),
            ("android", "arm64", "classes.dex", "not Android bytecode", b"dex\n039", b"PK\3\4" + bytes(60)),
        ]
        for target, arch, name, reason, *bad in cases:
            for data in (b"", *bad):
                self.refuse(reason, target, arch, {name: data})

    def test_the_wrong_kind_of_binary_is_refused(self):
        self.refuse("not an executable", "linux", "x64", {"Sunskip": elf(62, kind=1)})
        self.refuse("not an executable", "linux", "x64", {"Sunskip": elf(62, entry=0)})
        self.refuse("not a shared library", "android", "arm64", {MAIN: elf(183, kind=2)})
        self.refuse("is a DLL", "windows", "x64", {"Sunskip.exe": pe(0x8664, flags=0x2022)})
        self.refuse("not PE32+", "windows", "x64", {"Sunskip.exe": pe(0x8664, magic=0x10B)})
        self.refuse("not an executable", "macos", "arm64", {MAC: mach_o(0x0100000C, kind=6)})

    def test_apple_apps_name_their_platform_and_program(self):
        wrong = "CFBundleSupportedPlatforms ['iPhoneSimulator'], expected ['iPhoneOS']"
        self.refuse(wrong, "ios", "arm64", {PHONE_PLIST: plist("iPhoneSimulator")})
        self.refuse("expected ['iPhoneSimulator']", "ios-simulator", "arm64", {PHONE_PLIST: plist("iPhoneOS")})
        self.refuse("expected ['MacOSX']", "macos", "x64", {MAC_PLIST: plist("iPhoneOS")})
        self.refuse("CFBundleExecutable 'Player'", "macos", "x64", {MAC_PLIST: plist("MacOSX", "Player")})
        self.refuse("CFBundleExecutable None", "macos", "x64", {MAC_PLIST: plistlib.dumps({})})
        self.refuse("not a dictionary", "macos", "x64", {MAC_PLIST: plistlib.dumps([])})
        for data in b"", b"bplist00", b"<plist><dict>":
            self.refuse("not a property list", "macos", "x64", {MAC_PLIST: data})

    def test_only_the_blood_player_names_itself(self):
        blood = {MAC_PLIST: plist("MacOSX", RendPlayer="blood")}
        self.check("macos", "arm64", blood, player="blood")
        self.refuse("RendPlayer 'blood', expected None", "macos", "arm64", blood)
        self.refuse("RendPlayer None, expected 'blood'", "macos", "arm64", player="blood")
        for label in "sdl", "Blood", "", ["blood"]:
            changes = {MAC_PLIST: plist("MacOSX", RendPlayer=label)}
            self.refuse(f"RendPlayer {label!r}, expected None", "macos", "arm64", changes)
            self.refuse(f"RendPlayer {label!r}, expected 'blood'", "macos", "arm64", changes, player="blood")
        self.refuse("RendPlayer 'blood', expected None", "ios", "arm64",
                    {PHONE_PLIST: plist("iPhoneOS", RendPlayer="blood")})

    def test_a_player_no_target_has_is_refused(self):
        for target, arch in PLAYERS:
            if (target, arch) != ("macos", "arm64"):
                self.refuse(f"no 'blood' player for {target} {arch}", target, arch, player="blood")
        for player in "sdl", "both", "", ["blood"]:
            self.refuse(f"no {player!r} player for macos arm64", "macos", "arm64", player=player)

    def test_separate_stream_decoder(self):
        for target, arch, name, library, wrong, program in [
            ("windows", "arm64", "stream.dll", pe(0xAA64, flags=0x2022), pe(0x8664, flags=0x2022), PE_ARM),
            ("macos", "x64", "Sunskip.app/Contents/Frameworks/stream.dylib",
             mach_o(0x01000007, 6), mach_o(0x0100000C, 6), MACH_X64),
        ]:
            self.check(target, arch, {name: library}, stream_library=True)
            self.refuse("there is no", target, arch, stream_library=True)
            self.refuse("is built for", target, arch, {name: wrong}, stream_library=True)
            self.refuse("is not a", target, arch, {name: program}, stream_library=True)

    def test_unknown_requests_are_refused(self):
        with zipfile.ZipFile(io.BytesIO(), "w") as archive:
            for target, arch, reason in ("web", "x64", "no native player"), ("linux", "x86", "unknown architecture"):
                with self.subTest(target=target), self.assertRaisesRegex(ValueError, reason):
                    check_player(archive, target, arch, "Sunskip")


if __name__ == "__main__":
    unittest.main()
