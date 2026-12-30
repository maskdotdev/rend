#!/usr/bin/env python3
"""Check benchmarks/export/footprint.py through its command line, using small made-up export trees.

  python3 tests/export_footprint.py
"""
import hashlib
import io
import json
import pathlib
import random
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile
import zlib

sys.dont_write_bytecode = True
ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / "tests"), str(ROOT / "tools/export")]
import export_light as light  # noqa: E402
import export_sizes as samples  # noqa: E402
import measure  # noqa: E402

MIB = 1 << 20


def png(width, height):
    header = b"IHDR" + struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n\0\0\0\r" + header + struct.pack(">I", zlib.crc32(header))


SUNSKIP = {**samples.SUNSKIP, "atlas.png": png(512, 256)}
WISPWAKE = {**samples.WISPWAKE, "atlas.png": png(1024, 512), "lake.png": png(300, 200)}
BUFFERS = {"module": len(light.LIGHT["game.wasm"]), "atlas": light.ATLAS, "display": 737_280}
MEMORY = {"namedBytes": sum(BUFFERS.values()), "namedLimitBytes": sum(BUFFERS.values()), "buffers": BUFFERS}


def package(target, files, padding=b"", player=None):
    if target == "web":
        return samples.page(samples.cartridge(files)) + padding
    if player == "light":
        return light.app(files, extra=[(light.APP + "padding", padding)])
    shell, folder = samples.SHELLS[target]
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, "w") as archive:  # Stored, so padding adds exactly its own size.
        for name, data in [*shell.items(), ("padding", padding), *((folder + name, data) for name, data in files.items())]:
            archive.writestr(name, data)
    return packed.getvalue()


class Footprint(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = pathlib.Path(folder.name)

    def export(self, game, version, key, files, padding=b"", changes={}):
        """Write one package as ./rend export would, with any changes to its receipt. Returns its bytes."""
        usual, _, player = key.partition("macos-arm64-")
        target, arch = ("macos", "arm64") if player else (usual, "wasm32") if key == "web" else usual.rsplit("-", 1)
        project = json.loads((ROOT / "benchmarks/export/receipts" / f"{game}.json").read_text())
        title = project.pop("title")
        data = package(target, files, padding, player)
        name = "index.html" if target == "web" else title + (".apk" if target == "android" else ".zip")
        checked = (arch, title, player) if player == "light" else None
        sizes = measure.measure_web(data) if target == "web" else measure.measure_archive(target, data, player=checked)
        receipt = {"format": "rend.export.1", **project, "version": version, "target": target, "arch": arch,
                   "file": name, "sha256": hashlib.sha256(data).hexdigest(), **sizes,
                   **({"player": player} if player else {}), **({"memory": MEMORY} if checked else {}), **changes}
        folder = self.root / game / f"v{version}" / key
        folder.mkdir(parents=True, exist_ok=True)
        (folder / name).write_bytes(data)
        (folder / "receipt.json").write_text(json.dumps(receipt))
        return data

    def run_report(self, *args):
        command = [sys.executable, "-I", ROOT / "benchmarks/export/footprint.py", self.root, *args]
        return subprocess.run(command, capture_output=True, encoding="utf-8")

    def report(self, *args, status=0):
        done = self.run_report("--json", *args)
        self.assertEqual(done.returncode, status, done.stderr)
        result = json.loads(done.stdout)
        return result, {(item["game"], item["target"]): item for item in result["packages"]}

    def refuse(self, reason, *args):
        done = self.run_report(*args)
        self.assertEqual((done.returncode, done.stdout), (1, ""), done.stderr)
        self.assertIn(reason, done.stderr)
        self.assertEqual(done.stderr.count("\n"), 1, done.stderr)

    def test_blood_and_sdl_report_separately(self):
        folder = self.root / "sunskip/v1"
        self.export("sunskip", 1, "macos-arm64", SUNSKIP, changes={"player": "blood"})
        self.refuse("player")
        (folder / "macos-arm64").rename(folder / "macos-arm64-blood")
        self.export("sunskip", 1, "macos-arm64", SUNSKIP)
        _, found = self.report()
        self.assertEqual(set(found), {("sunskip", "macos-arm64"), ("sunskip", "macos-arm64-blood")})

    def test_mac_players_report_alone_and_together(self):
        players = {"macos-arm64": SUNSKIP, "macos-arm64-blood": SUNSKIP, "macos-arm64-light": light.LIGHT}
        alone = {}
        for version, (key, files) in enumerate(players.items(), 1):
            self.export("sunskip", version, key, files)
            alone[key] = self.report("--version", str(version))[1]["sunskip", key]
            self.assertEqual("light player" in self.run_report("--version", str(version)).stdout, files is light.LIGHT)
        for key, files in players.items():
            self.export("sunskip", 9, key, files)
        _, found = self.report("--version", "9")
        self.assertEqual({target for _, target in found}, set(players))
        for key, files in players.items():
            item = found["sunskip", key]
            self.assertEqual(item.keys(), alone["macos-arm64"].keys())
            self.assertEqual(item["files"], samples.identities(files))
            for size in "downloadBytes", "installedBytes", "shellBytes", "contentBytes", "textureBytes":
                self.assertEqual(item[size], alone[key][size])

    def test_light_counts_no_texture_and_stages_like_other_macs(self):
        key = "macos-arm64-light"
        self.export("sunskip", 1, "macos-arm64", SUNSKIP)  # Another player's install is not the previous one.
        self.export("sunskip", 2, key, light.LIGHT, b"old" * 50)
        self.assertIsNone(self.report("--version", "2")[1]["sunskip", key]["previous"])
        new = self.export("sunskip", 3, key, light.LIGHT, b"new" * 90)
        item = self.report("--version", "3")[1]["sunskip", key]
        self.assertEqual((item["textures"], item["textureBytes"], item["over"]), ([], 0, []))
        self.assertGreater(item["installedBytes"], light.ATLAS)
        self.assertEqual(item["previous"], {"version": 2, "installedBytes": item["installedBytes"] - 120})
        self.assertEqual(item["stagingBytes"], item["installedBytes"] * 2 - 120 + len(new))
        self.assertIn("atlas.r8, 129.0 KiB already counted as installed", self.run_report("--version", "3").stdout)

    def test_light_refuses_the_wrong_player_or_memory(self):
        key = "macos-arm64-light"
        folder = self.root / "sunskip/v1"
        for changes, reason in (
                ({"player": "blood"}, "disagrees with the player"),
                ({"files": []}, "disagrees with Sunskip.zip on files"),
                ({"memory": None}, "no valid memory budget"),
                ({"memory": {**MEMORY, "namedLimitBytes": "1"}}, "no valid memory budget"),
                ({"memory": {**MEMORY, "buffers": {**BUFFERS, "module": 1}}}, "memory disagrees with the game files"),
                ({"memory": {**MEMORY, "namedBytes": 1}}, "does not add up"),
                ({"memory": {**MEMORY, "namedLimitBytes": MEMORY["namedBytes"] - 1}}, "does not add up")):
            with self.subTest(changes=changes):
                self.export("sunskip", 1, key, light.LIGHT, changes=changes)
                self.refuse(reason)
        (folder / key / "Sunskip.zip").write_bytes(light.app(light.LIGHT, label="blood"))
        self.refuse("RendPlayer 'blood', expected 'light'")
        (folder / key / "Sunskip.zip").write_bytes(light.app(light.USUAL))
        self.refuse("unexpected")
        self.export("sunskip", 1, key, light.LIGHT)
        (folder / key).rename(folder / "macos-arm64")
        self.refuse("unexpected")
        (folder / "macos-arm64").rename(folder / "macos-x64-light")
        self.refuse("macos-x64-light: not an export target")

    def test_measures_every_target(self):
        keys = "web", "macos-arm64", "linux-x64", "windows-x64", "android-arm64", "ios-arm64", "ios-simulator-arm64"
        sent = {(game, key): self.export(game, 1, key, files)
                for game, files in (("sunskip", SUNSKIP), ("wispwake", WISPWAKE)) for key in keys}
        (self.root / "sunskip/v1/.stage-x").mkdir()
        (self.root / "sunskip/v1/.DS_Store").touch()
        result, found = self.report()
        self.assertEqual((found.keys(), result["missing"]), (sent.keys(), []))
        for (game, key), data in sent.items():
            with self.subTest(game=game, target=key):
                item, files = found[game, key], SUNSKIP if game == "sunskip" else WISPWAKE
                self.assertEqual(item["downloadBytes"], len(data))
                self.assertEqual(item["sha256"], hashlib.sha256(data).hexdigest())
                self.assertEqual(item["files"], samples.identities(files))
                self.assertEqual(item["textureBytes"], 512 * 256 * 4 if game == "sunskip" else (1024 * 512 + 300 * 200) * 4)
                self.assertEqual((item["previous"], item["stagingBytes"], item["over"]), (None, None, []))

    def test_staging_counts_each_file_once(self):
        for key in "web", "android-arm64", "linux-x64":
            self.export("sunskip", 1, key, SUNSKIP)
            old = self.export("sunskip", 3, key, SUNSKIP, b"old" * 50)
            new = self.export("sunskip", 4, key, SUNSKIP, b"new" * 90)
            item = self.report("--version", "4")[1]["sunskip", key]
            self.assertEqual(item["previous"]["version"], 3)
            if key == "linux-x64":
                fixed = sum(map(len, [*samples.SHELLS["linux"][0].values(), *SUNSKIP.values()]))
                self.assertEqual(item["stagingBytes"], (fixed + 150) + len(new) + (fixed + 270))
            else:
                self.assertEqual(item["stagingBytes"], len(old) + len(new))
        self.export("sunskip", 4, "windows-x64", SUNSKIP)
        self.assertIsNone(self.report("--version", "4")[1]["sunskip", "windows-x64"]["stagingBytes"])

    def test_budgets_allow_the_limit_and_mark_one_byte_more(self):
        self.export("sunskip", 1, "linux-x64", SUNSKIP)
        spare = 8 * MIB - self.report()[1]["sunskip", "linux-x64"]["shellBytes"]
        room = 8 * MIB - sum(map(len, SUNSKIP.values()))
        for extra, over in (0, []), (1, ["shellBytes", "contentBytes"]):
            files = {**SUNSKIP, "game.wasm": SUNSKIP["game.wasm"] + bytes(room + extra)}
            self.export("sunskip", 1, "linux-x64", files, bytes(spare + extra))
            self.assertEqual(self.report(status=len(over) and 1)[1]["sunskip", "linux-x64"]["over"], over)
        self.export("sunskip", 1, "web", SUNSKIP, random.Random(6).randbytes(MIB))
        self.assertEqual(self.report(status=1)[1]["sunskip", "web"]["over"], ["shellBytes"])
        done = self.run_report()
        self.assertEqual((done.returncode, done.stdout.count("  OVER\n")), (1, 2))
        self.assertIn("sunskip linux-x64 shellBytes is 8,388,609, over its budget of 8,388,608", done.stderr)

    def test_table_names_units_and_the_missing_game(self):
        self.export("sunskip", 1, "web", SUNSKIP)
        done = self.run_report()
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        for text in "KiB (1,024 bytes)", "sunskip web", "512.0", "No wispwake packages":
            self.assertIn(text, done.stdout)

    def test_only_a_page_that_names_its_compressor_may_be_packed_a_little_differently(self):
        sizes = measure.measure_web(package("web", SUNSKIP))
        for part in "compressedBytes", "shellBytes", "contentBytes":
            near, far = sizes[part] * 19 // 20, sizes[part] * 4 // 5
            for changes, fine in (({part: near, "compressor": "blood-2"}, True), ({part: far, "compressor": "blood-2"}, False),
                                  ({part: None, "compressor": "blood-2"}, False), ({part: near}, False)):
                with self.subTest(part=part, changes=changes):
                    self.export("sunskip", 1, "web", SUNSKIP, changes=changes)
                    if fine:
                        self.report()
                    else:
                        self.refuse(f"receipt.json disagrees with index.html on {part}\n")
        self.export("sunskip", 1, "web", SUNSKIP, changes={"downloadBytes": sizes["downloadBytes"] + 1, "compressor": "blood-2"})
        self.refuse("disagrees with index.html on downloadBytes\n")
        (self.root / "sunskip/v1/web").rename(self.root / "elsewhere")
        packed = measure.measure_archive("macos", package("macos", SUNSKIP))["compressedBytes"]
        self.export("sunskip", 1, "macos-arm64", SUNSKIP, changes={"compressedBytes": packed - 1, "compressor": "blood-2"})
        self.refuse("on compressedBytes\n")

    def test_refuses_what_it_cannot_trust(self):
        self.refuse("no sunskip or wispwake v1")
        for field, value in ("sha256", "0" * 64), ("shellBytes", 1), ("files", []), ("version", 2), ("id", "org.rend.other"):
            with self.subTest(field=field):
                self.export("sunskip", 1, "web", SUNSKIP, changes={field: value})
                self.refuse(f"receipt.json disagrees with index.html on {field}\n")
        for atlas, reason in ((b"\x89PNG", "atlas.png has no valid PNG header"), (png(8, 8)[:-4] + b"nope", "no valid PNG header"),
                              (png(0, 8), "atlas.png is 0×8"), (png(8, 4097), "atlas.png is 8×4097")):
            with self.subTest(reason=reason):
                self.export("sunskip", 1, "web", {**SUNSKIP, "atlas.png": atlas})
                self.refuse(reason)
        self.export("sunskip", 2, "web", SUNSKIP)
        self.refuse("v1/web: atlas.png is 8×4097", "--version", "2")  # The earlier version must be sound too.
        (self.root / "sunskip/v2/web/index.html").write_bytes(b"<!doctype html>")
        self.refuse("v2/web: expected one", "--version", "2")
        (self.root / "sunskip/v3/toaster-x64").mkdir(parents=True)
        self.refuse("toaster-x64: not an export target", "--version", "3")
        for version in "0", "1.5", "v2":
            self.assertEqual(self.run_report("--version", version).returncode, 2)


if __name__ == "__main__":
    unittest.main()
