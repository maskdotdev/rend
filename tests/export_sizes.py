#!/usr/bin/env python3
"""Check tools/export/measure.py through its command line, using small made-up exports.

  python3 tests/export_sizes.py
"""
import base64
import gzip
import hashlib
import json
import pathlib
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
import warnings
import zipfile
import zlib

MEASURE = pathlib.Path(__file__).resolve().parent.parent / "tools/export/measure.py"
SUNSKIP = {
    "game.wasm": b"\0asm\1\0\0\0" + b"rules" * 200,
    "atlas.png": b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 3,
    "stage.vert": b"void main() {}\n" * 9,
    "stage.frag": b"uniform sampler2D uAtlas;\n" * 9,
}
WISPWAKE = {**SUNSKIP, "lake.png": b"\x89PNG\r\n\x1a\nlake"}
APP = "Sunskip.app/Contents/"
SHELLS = {
    "macos": ({APP + "MacOS/Sunskip": b"mach-o" * 90, APP + "Info.plist": b"<plist/>"}, APP + "Resources/game/"),
    "linux": ({"Sunskip/sunskip": b"elf" * 90}, "Sunskip/game/"),
    "windows": ({"sunskip.exe": b"MZ" * 90}, "game/"),
    "android": ({"AndroidManifest.xml": b"axml", "classes.dex": b"dex" * 90}, "assets/game/"),
    "ios": ({"Sunskip.app/Sunskip": b"mach-o" * 90}, "Sunskip.app/game/"),
    "ios-simulator": ({"Sunskip.app/Sunskip": b"mach-o" * 90}, "Sunskip.app/Resources/game/"),
}
OPEN = '<script id="cartridge" type="application/json">'


def identities(game):
    return [{"name": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
            for name, data in game.items()]


def deflated(data):
    coder = zlib.compressobj(zlib.Z_DEFAULT_COMPRESSION, zlib.DEFLATED, -15)
    return len(coder.compress(data) + coder.flush())


def page(payload):
    return f'<!doctype html><title>Sunskip</title>{OPEN}{payload}</script><script>start()</script>'.encode()


def cartridge(game):
    return json.dumps({name: base64.b64encode(data).decode() for name, data in game.items()})


class Measure(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.artifact = pathlib.Path(folder.name) / "artifact"

    def run_measure(self, *args, **options):
        return subprocess.run([sys.executable, "-I", MEASURE, *args], capture_output=True, text=True, **options)

    def batch(self, *jobs):
        """Save the bytes of each (target, bytes or None, options) as its artifact and return the answers."""
        requests = []
        for number, (target, data, options) in enumerate(jobs):
            path = self.artifact.with_name(f"package {number}")
            if data is not None:
                path.write_bytes(data)
            requests.append({"target": target, "artifact": str(path), **options})
        done = self.run_measure("--batch", input=json.dumps(requests))
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        answers = [json.loads(line) for line in done.stdout.splitlines()]
        self.assertEqual(len(answers), len(jobs))
        return answers

    def measure(self, target, artifact):
        self.artifact.write_bytes(artifact)
        done = self.run_measure(target, self.artifact)
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        result = json.loads(done.stdout)
        self.assertEqual(result["shellBytes"] + result["contentBytes"], result["compressedBytes"])
        return result

    def refuse(self, target, artifact, reason):
        self.artifact.write_bytes(artifact)
        done = self.run_measure(target, self.artifact)
        self.assertEqual((done.returncode, done.stdout), (1, ""), done.stderr)
        self.assertIn(reason, done.stderr)
        self.assertEqual(done.stderr.count("\n"), 1, done.stderr)

    def pack(self, entries, method=zipfile.ZIP_DEFLATED):
        """Write (name or ZipInfo, bytes) pairs, keeping any duplicates."""
        with warnings.catch_warnings(), zipfile.ZipFile(self.artifact, "w", method) as archive:
            warnings.simplefilter("ignore")
            for name, data in entries:
                archive.writestr(name, data)
        return self.artifact.read_bytes()

    def export(self, target, game=SUNSKIP, extra=()):
        shell, folder = SHELLS[target]
        return self.pack([*shell.items(), *((folder + name, data) for name, data in game.items()), *extra])

    def test_an_intact_game_folder_alone_cannot_pass_as_a_player(self):
        self.artifact.write_bytes(self.pack([("game/" + key, data) for key, data in SUNSKIP.items()]))
        done = self.run_measure("linux", self.artifact, "--player", "x64", "Sunskip")
        self.assertEqual((done.returncode, done.stdout), (1, ""))
        self.assertIn("there is no 'Sunskip'", done.stderr)

    def test_archives_report_the_same_game_on_every_target(self):
        for target, (shell, _) in SHELLS.items():
            for game in SUNSKIP, WISPWAKE:
                with self.subTest(target=target, files=len(game)):
                    artifact = self.export(target, game)
                    result = self.measure(target, artifact)
                    unpacked = sum(map(len, [*shell.values(), *game.values()]))
                    self.assertEqual(result["files"], identities(game))
                    self.assertEqual(result["downloadBytes"], len(artifact))
                    self.assertEqual(result["compressedBytes"], len(artifact))
                    self.assertEqual(result["contentBytes"], sum(map(deflated, game.values())))
                    self.assertEqual(result["installedBytes"], len(artifact) if target == "android" else unpacked)
                    self.assertEqual(result.get("expandedBytes"), unpacked if target == "android" else None)

    def test_web_splits_the_gzipped_page(self):
        for game in SUNSKIP, WISPWAKE:
            with self.subTest(files=len(game)):
                html = page(cartridge(game))
                result = self.measure("web", html)
                self.assertEqual(result["files"], identities(game))
                self.assertEqual((result["downloadBytes"], result["installedBytes"]), (len(html), len(html)))
                self.assertEqual(result["compressedBytes"], len(gzip.compress(html, 9)))
                self.assertEqual(result["shellBytes"], len(gzip.compress(page("{}"), 9)))

    def test_notices_and_folder_entries_are_shell(self):
        plain = self.measure("linux", self.export("linux"))
        extra = [("Sunskip/game/", b""), ("Sunskip/game/Notices.txt", b"SDL, WAMR")]
        noticed = self.measure("linux", self.export("linux", extra=extra))
        self.assertEqual(noticed["files"], plain["files"])
        self.assertEqual(noticed["contentBytes"], plain["contentBytes"])
        self.assertGreater(noticed["shellBytes"], plain["shellBytes"])

    def test_archives_refuse_a_wrong_game_folder(self):
        without = {name: data for name, data in SUNSKIP.items() if name != "stage.frag"}
        self.refuse("linux", self.export("linux", without), "missing game files: stage.frag")
        self.refuse("linux", self.pack([("sunskip", b"elf")]), "found none")
        for name in "debug.map", "Atlas.PNG.bak", "maps/one", "maps/", "lake.png/":
            with self.subTest(name=name):
                self.refuse("linux", self.export("linux", extra=[("Sunskip/game/" + name, b"")]), "unexpected")
        extra = [("__MACOSX/Sunskip.app/game/Notices.txt", b"")]
        self.refuse("ios", self.export("ios", extra=extra), "expected one game folder, found")
        self.refuse("macos", self.export("ios"), "does not read its game from 'Sunskip.app/game'")
        self.refuse("windows", self.pack([("Game/" + name, data) for name, data in SUNSKIP.items()]), "'Game'")

    def test_archives_refuse_unsafe_entries(self):
        link = zipfile.ZipInfo("Sunskip/current")
        link.create_system, link.external_attr = 3, (stat.S_IFLNK | 0o777) << 16
        cases = [
            (link, "is a link or special file"),
            ("Sunskip/game/atlas.png", "duplicate path"),
            ("Sunskip/SUNSKIP", "duplicate path"),
            ("Sunskip/../sunskip", "unsafe path"),
            ("/sunskip", "unsafe path"),
            ("Sunskip//sunskip", "unsafe path"),
            ("Sunskip\\sunskip", "unsafe path"),
        ]
        for name, reason in cases:
            with self.subTest(name=name):
                self.refuse("linux", self.export("linux", extra=[(name, b"sunskip")]), reason)

    def test_module_must_fit_both_players_even_when_it_compresses_well(self):
        limit = 8 << 20
        for n in (0, limit + 1):
            game = {**SUNSKIP, "game.wasm": bytes(n)}
            data = self.export("linux", game)
            self.assertLess(len(data), 16 * 1024)
            self.refuse("linux", data, "8 MiB unpacked")
            self.refuse("web", page(cartridge(game)), "8 MiB unpacked")
        accepted = self.export("linux", {**SUNSKIP, "game.wasm": bytes(limit)})
        self.assertEqual(self.measure("linux", accepted)["files"][0]["bytes"], limit)

    def test_archives_refuse_damage_and_foreign_formats(self):
        self.refuse("linux", b"not a zip", "not a zip file")
        self.refuse("linux", self.pack([("sunskip", b"elf")], zipfile.ZIP_LZMA), "compression method 14")
        executable = bytes(150_000) + b"executable"
        damaged = self.pack([("sunskip", executable)], zipfile.ZIP_STORED).replace(b"executable", b"executablE", 1)
        self.refuse("linux", damaged, "Bad CRC-32")
        encrypted = bytearray(self.pack([("sunskip", b"elf")]))
        encrypted[encrypted.index(b"PK\1\2") + 8] |= 1
        self.refuse("linux", encrypted, "is encrypted")

    def test_android_must_be_an_apk_with_mappable_libraries(self):
        self.refuse("linux", self.export("android"), "this is an APK, not a linux export")
        self.refuse("android", self.export("windows"), "this is not an APK")
        library = zipfile.ZipInfo("lib/arm64-v8a/libmain.so")
        self.measure("android", self.export("android", extra=[(library, b"elf" * 90)]))
        library.compress_type = zipfile.ZIP_DEFLATED
        self.refuse("android", self.export("android", extra=[(library, b"elf" * 90)]), "cannot map it")

    def test_web_refuses_a_bad_cartridge(self):
        good = cartridge(SUNSKIP)
        cases = [
            (b"<!doctype html>", "found 0"),
            (page(good) + page(good), "found 2"),
            (page(good) + b'<p id="cartridge">', "no other cartridge id"),
            (page(good).split(b"</script>")[0], "not closed"),
            (page("nope"), "not JSON"),
            (page("[]"), "not a JSON object"),
            (page("{}"), "missing game files: game.wasm, atlas.png, stage.vert, stage.frag"),
            (page(good[:-1] + ', "atlas.png": ""}'), "repeats 'atlas.png'"),
            (page(good[:-1] + ', "Notices.txt": ""}'), "unexpected file 'Notices.txt'"),
        ]
        cases += [(page(good[:-1] + f', "lake.png": {value}}}'), "'lake.png' is not canonical base64")
                  for value in ("null", "7", '"A"', '"QUJ="', '"QU I="', '"é"')]
        for html, reason in cases:
            with self.subTest(reason=reason):
                self.refuse("web", html, reason)

    def test_a_batch_measures_like_single_runs(self):
        settings = '{"id": "org.rend.sunskip"}'
        web = page(cartridge(SUNSKIP)) + f'<script id="game" type="application/json">{settings}</script>'.encode()
        apk = self.export("android", WISPWAKE)
        answers = self.batch(("web", web, {"wasm": True}), ("android", apk, {}))
        self.assertEqual(base64.b64decode(answers[0].pop("wasm")), SUNSKIP["game.wasm"])
        self.assertEqual(answers[0].pop("page"), {"title": "Sunskip", "game": settings})
        for target, data, answer in ("web", web, answers[0]), ("android", apk, answers[1]):
            self.assertEqual(answer.pop("sha256"), hashlib.sha256(data).hexdigest())
            self.assertEqual(answer, self.measure(target, data))

    def test_a_batch_answers_every_job_in_order(self):
        good, bad, web = self.export("linux"), b"not a zip", page(cartridge(SUNSKIP))
        digest = hashlib.sha256(good).hexdigest()
        config = b'<script id="game" type="application/json">{}</script>'
        large = self.export("linux", {**SUNSKIP, "game.wasm": bytes((8 << 20) + 1)})
        cases = [
            ("linux", None, {}, "No such file"),
            ("linux", bad, {}, "not a zip file"),
            ("linux", good, {"player": ["x64", "Sunskip"]}, "there is no 'Sunskip'"),
            ("console", good, {}, "unknown target 'console'"),
            ("web", web, {}, "no other game id, found 0"),
            ("web", web + config * 2, {}, "no other game id, found 2"),
            ("linux", large, {"wasm": True}, "8 MiB unpacked"),
        ]
        *refused, changed, last = self.batch(
            *(case[:3] for case in cases), ("linux", bad, {"sha256": digest}), ("linux", good, {"sha256": digest}))
        for answer, (*_, reason) in zip(refused, cases):
            with self.subTest(reason=reason):
                self.assertEqual(list(answer), ["error"])
                self.assertIn(reason, answer["error"])
        self.assertEqual(changed, {"sha256": hashlib.sha256(bad).hexdigest()})
        self.assertEqual((last["sha256"], last["files"]), (digest, identities(SUNSKIP)))

    def parts(self, target):
        done = self.run_measure(target, self.artifact, "--parts")
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        parts = json.loads(done.stdout)
        self.assertEqual(sum(part["bytes"] for part in parts), self.artifact.stat().st_size)
        self.assertEqual(parts, sorted(parts, key=lambda part: (-part["bytes"], part["name"])))
        return {part["name"]: part["bytes"] for part in parts}

    def test_parts_name_every_byte_of_a_package(self):
        def stored(name, size, extra=b""):
            entry = zipfile.ZipInfo(name)
            entry.extra = extra
            return entry, b"x" * size
        library = "lib/arm64-v8a/"
        self.export("android", extra=[
            stored(library + "libmain.so", 5000), stored(library + "libSDL3.so", 9000, struct.pack("<HH40x", 0xD935, 40)),
            stored(library + "libgame.so", 400), stored(library + "libpainter.so", 300), stored(library + "libopener.so", 200), stored("resources.arsc", 60), stored("res/a.png", 50),
            stored("assets/Notices.txt", 40), stored("META-INF/CERT.RSA", 30)])
        parts = self.parts("android")
        self.assertEqual({name: parts[name] for name in ("SDL", "player", "game machine code", "alignment", "icon", "notices", "signatures")},
                         {"SDL": 9000, "player": 5000, "game machine code": 900, "alignment": 44, "icon": 50, "notices": 40, "signatures": 30})
        self.assertEqual(parts["game rules"], deflated(SUNSKIP["game.wasm"]))
        self.assertEqual(parts["Java"], deflated(b"dex" * 90))
        for target in SHELLS:
            with self.subTest(target=target):
                self.export(target)
                self.assertLessEqual({"game rules", "art", "ZIP directory"}, set(self.parts(target)))

    def test_the_signature_block_of_an_apk_is_no_padding(self):
        data = self.export("android")
        # Signers put the block between the files and the directory, and move the directory's recorded start.
        at = struct.unpack("<I", data[-6:-2])[0]
        block = b"s" * 4080 + b"APK Sig Block 42"
        self.artifact.write_bytes(data[:at] + block + data[at:-6] + struct.pack("<I", at + len(block)) + data[-2:])
        parts = self.parts("android")
        self.assertEqual((parts["signatures"], parts.get("alignment")), (4096, None))

    def test_parts_need_an_archive(self):
        self.artifact.write_bytes(b"<!doctype html>")
        self.assertEqual(self.run_measure("web", self.artifact, "--parts").returncode, 2)
        done = self.run_measure("android", self.artifact, "--parts")
        self.assertEqual((done.returncode, done.stderr.count("\n")), (1, 1), done.stderr)

    def test_usage(self):
        for args in [], ["web"], ["console", self.artifact]:
            self.assertEqual(self.run_measure(*args).returncode, 2)
        missing = self.run_measure("web", self.artifact)
        self.assertEqual((missing.returncode, missing.stdout), (1, ""))
        self.assertIn("No such file", missing.stderr)


if __name__ == "__main__":
    unittest.main()
