#!/usr/bin/env python3
"""Check how tools/export tells a light macOS app from the other players, using small made-up apps.

  python3 tests/export_light.py
"""
import base64
import hashlib
import io
import json
import pathlib
import plistlib
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
APP = "Sunskip.app/Contents/"
GAME = APP + "Resources/game/"
ATLAS = 132_096
LIGHT = {"game.wasm": b"\0asm\1\0\0\0" + b"rules" * 200, "atlas.r8": bytes(range(256)) * (ATLAS // 256)}
USUAL = {"game.wasm": LIGHT["game.wasm"], "atlas.png": b"\x89PNG", "stage.vert": b"void", "stage.frag": b"main"}


def app(game, label="light", extra=()):
    info = {"CFBundleExecutable": "Sunskip", "CFBundleSupportedPlatforms": ["MacOSX"]}
    if label:
        info["RendPlayer"] = label
    entries = [(APP + "MacOS/Sunskip", struct.pack("<8I", 0xFEEDFACF, 0x0100000C, 0, 2, 9, 0, 0, 0)),
               (APP + "Info.plist", plistlib.dumps(info)), (GAME + "Notices.txt", b"WAMR"),
               *((GAME + name, data) for name, data in game.items()), *extra]
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, "w") as archive:
        for name, data in entries:
            entry = zipfile.ZipInfo(name)
            entry.external_attr = 0o100755 << 16
            archive.writestr(entry, data, zipfile.ZIP_DEFLATED)
    return packed.getvalue()


class Light(unittest.TestCase):
    def measure(self, data, player=("arm64", "Sunskip", "light"), target="macos"):
        with tempfile.NamedTemporaryFile() as file:
            file.write(data)
            file.flush()
            job = {"target": target, "artifact": file.name, "player": player, "wasm": True}
            done = subprocess.run([sys.executable, "-I", ROOT / "tools/export/measure.py", "--batch"],
                                  input=json.dumps([job]), capture_output=True, text=True)
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        return json.loads(done.stdout)

    def refuse(self, reason, *args, **options):
        with self.subTest(reason=reason):
            answer = self.measure(*args, **options)
            self.assertEqual(list(answer), ["error"])
            self.assertIn(reason, answer["error"])

    def test_a_light_app_reports_exactly_its_two_files(self):
        data = app(LIGHT)
        result = self.measure(data)
        self.assertEqual(result["files"], [
            {"name": name, "bytes": len(content), "sha256": hashlib.sha256(content).hexdigest()}
            for name, content in LIGHT.items()])
        self.assertEqual(base64.b64decode(result["wasm"]), LIGHT["game.wasm"])
        self.assertEqual(result["shellBytes"] + result["contentBytes"], len(data))
        largest = self.measure(app({**LIGHT, "game.wasm": bytes(16_384)}))
        self.assertEqual(largest["files"][0]["bytes"], 16_384)

    def test_the_two_layouts_never_mix(self):
        for player in ("arm64", "Sunskip"), ("arm64", "Sunskip", "blood"):
            self.refuse("unexpected", app(LIGHT, label=player[2:] and "blood"), player)
            usual = self.measure(app(USUAL, label=player[2:] and "blood"), player)
            self.assertEqual([file["name"] for file in usual["files"]], list(USUAL))
        self.refuse("unexpected", app(USUAL))
        for name in "atlas.png", "stage.frag", "lake.png", "Atlas.r8", "atlas.r8.bak":
            game = {"game.wasm": LIGHT["game.wasm"]} if name == "Atlas.r8" else LIGHT
            self.refuse("unexpected", app({**game, name: b"extra"}))
        for name in LIGHT:
            rest = {key: data for key, data in LIGHT.items() if key != name}
            self.refuse(f"missing game files: {name}", app(rest))

    def test_both_files_have_a_fixed_budget(self):
        for size in 0, 16_385:
            self.refuse("16 KiB unpacked", app({**LIGHT, "game.wasm": bytes(size)}))
        for size in 0, ATLAS - 1, ATLAS + 1:
            self.refuse(f"atlas.r8 is {size} bytes", app({**LIGHT, "atlas.r8": bytes(size)}))

    def test_a_directory_cannot_promise_a_larger_atlas_than_it_holds(self):
        short = bytes(100)
        data = bytearray(app({**LIGHT, "atlas.r8": short}))
        # The central directory follows the files and repeats each name 46 bytes into its record.
        record = data.rindex((GAME + "atlas.r8").encode()) - 46
        self.assertEqual(data[record:record + 4], b"PK\1\2")
        struct.pack_into("<I", data, record + 24, ATLAS)
        self.refuse("atlas.r8 is 100 bytes", bytes(data))

    def test_the_app_must_name_the_light_player(self):
        self.refuse("RendPlayer None, expected 'light'", app(LIGHT, label=None))
        self.refuse("RendPlayer 'blood', expected 'light'", app(LIGHT, label="blood"))
        self.refuse("RendPlayer 'light', expected None", app(USUAL), ("arm64", "Sunskip"))
        self.refuse("RendPlayer 'light', expected 'blood'", app(USUAL), ("arm64", "Sunskip", "blood"))

    def test_only_apple_silicon_macs_have_a_light_player(self):
        self.refuse("no 'light' player for macos x64", app(LIGHT), ("x64", "Sunskip", "light"))
        for target in "ios", "ios-simulator", "linux", "windows":
            self.refuse(f"no 'light' player for {target} arm64", app(LIGHT), target=target)


if __name__ == "__main__":
    unittest.main()
