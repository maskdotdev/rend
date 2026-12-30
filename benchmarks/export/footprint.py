#!/usr/bin/env python3
"""Report what archived cartridge releases cost to download, install, draw and update.

  python3 benchmarks/export/footprint.py EXPORT_ROOT [--version 2] [--json]

EXPORT_ROOT is the --out folder of ./rend export. Every package is measured again and must match its
receipt. Sizes are those of tools/export/measure.py, plus:

  textureBytes  atlas.png and lake.png as the RGBA8 textures both renderers upload, without mipmaps.
                0 for the light player, which uploads none and reads atlas.r8 from the installed app.
                The size of atlas.r8 is in files, and its screen surfaces are not textures.
  stagingBytes  file budget for a full replacement, adding the previous install to the new download
                and any unpacked files. Excludes OS caches, allocation units and installer scratch space.

Exit status: 0 within budget, 1 over budget (after the report) or a bad export, 2 bad usage.
Needs Python 3.9+. Only reads files, and unpacks nothing to disk.
"""
import argparse
import hashlib
import json
import pathlib
import re
import struct
import sys
import zipfile
import zlib

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "tools/export"))
from measure import LAYOUTS, LIGHT_ATLAS_BYTES, measure_archive, measure_web, require  # noqa: E402

GAMES = ("sunskip", "wispwake")
PLAYERS = {"macos-arm64-blood": "blood", "macos-arm64-light": "light"}  # Any other folder holds the usual player.
MIB = 1 << 20
COLUMNS = ("download", "shell", "content", "installed", "texture", "staging")
PACKED = ("compressedBytes", "shellBytes", "contentBytes")


def texture(name, png):
    require(len(png) >= 33 and png[:16] == b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR" and
            zlib.crc32(png[12:29]) == int.from_bytes(png[29:33], "big"), f"{name} has no valid PNG header")
    width, height = struct.unpack(">II", png[16:24])
    require(0 < width <= 4096 and 0 < height <= 4096, f"{name} is {width}×{height}, expected 1 to 4096 per side")
    return {"name": name, "width": width, "height": height, "rgba8Bytes": width * height * 4}


def check_memory(memory, files):
    """Check that a light receipt's static limits add up. cartridge_light.blood sets them, and none is a measurement."""
    buffers = memory.get("buffers") if isinstance(memory, dict) else None
    require(isinstance(buffers, dict) and
            all(type(size) is int and size > 0 for size in (memory.get("namedLimitBytes"), *buffers.values())),
            "receipt.json has no valid memory budget")
    packed = {file["name"]: file["bytes"] for file in files}
    require((buffers.get("module"), buffers.get("atlas")) == (packed["game.wasm"], packed["atlas.r8"]),
            "receipt.json memory disagrees with the game files")
    require(memory.get("namedBytes") == sum(buffers.values()) <= memory["namedLimitBytes"],
            "receipt.json memory does not add up within its limit")


def agrees(field, size, receipt):
    """Compare one field. A page's receipt names its compressor, which comes within 10% of the one in Python."""
    told = receipt.get(field)
    if field in PACKED and receipt.get("target") == "web" and "compressor" in receipt:
        return type(told) is int and abs(told - size) * 10 <= size
    return told == size


def read_package(game, version, folder):
    project = json.loads((ROOT / "benchmarks/export/receipts" / f"{game}.json").read_bytes())
    title = project.pop("title")
    web = folder.name == "web"
    player = PLAYERS.get(folder.name)
    light = player == "light"
    key = "macos-arm64" if player else folder.name
    target, arch = ("web", "wasm32") if web else key.rpartition("-")[::2]
    require(web or target in LAYOUTS and arch in ("arm64", "x64"), "not an export target")
    artifact = folder / ("index.html" if web else title + (".apk" if target == "android" else ".zip"))
    data, contents = artifact.read_bytes(), {}
    # Only the light player has other game files, so measuring needs to know it.
    sizes = measure_web(data, contents) if web else measure_archive(
        target, data, contents, (arch, title, player) if light else None)
    receipt = json.loads((folder / "receipt.json").read_bytes())
    require(isinstance(receipt, dict), "receipt.json is not a JSON object")
    require(receipt.get("player") == player, "receipt.json disagrees with the player")
    actual = {"format": "rend.export.1", **project, "version": version, "target": target, "arch": arch,
              "file": artifact.name, "sha256": hashlib.sha256(data).hexdigest(), **sizes}
    wrong = [field for field, value in actual.items() if not agrees(field, value, receipt)]
    require(not wrong, f"receipt.json disagrees with {artifact.name} on {', '.join(wrong)}")
    if light:
        check_memory(receipt.get("memory"), sizes["files"])
    textures = [texture(name, contents[name]) for name in ("atlas.png", "lake.png") if name in contents]
    budgets = {"shellBytes": MIB if web else 8 * MIB, "contentBytes": 8 * MIB}
    return {"game": game, "version": version, "target": folder.name, "artifact": str(artifact),
            "sha256": actual["sha256"], **sizes, "textures": textures,
            "textureBytes": sum(image["rgba8Bytes"] for image in textures), "budgets": budgets,
            "over": [part for part, limit in budgets.items() if sizes[part] > limit]}


def measure(game, version, folder):
    try:
        return read_package(game, version, folder)
    except (OSError, EOFError, RuntimeError, ValueError, zipfile.BadZipFile, zlib.error) as error:
        raise ValueError(f"{folder}: {error}") from None


def report(root, version):
    packages = []
    for game in GAMES:
        versions = {int(path.name[1:]): path for path in (root / game).glob("v*")
                    if re.fullmatch(r"v[1-9][0-9]{0,7}", path.name)}
        current = versions.get(version)
        for folder in sorted(current.iterdir()) if current else ():
            if folder.name.startswith(".") or not folder.is_dir():
                continue
            package = measure(game, version, folder)
            package.update(previous=None, stagingBytes=None)
            older = max((n for n, path in versions.items() if n < version and (path / folder.name).is_dir()), default=None)
            if older is not None:
                installed = measure(game, older, versions[older] / folder.name)["installedBytes"]
                # The browser runs the page it downloaded. Android keeps the APK.
                unpacked = 0 if folder.name.startswith(("web", "android-")) else package["installedBytes"]
                package["previous"] = {"version": older, "installedBytes": installed}
                package["stagingBytes"] = installed + package["downloadBytes"] + unpacked
            packages.append(package)
    require(packages, f"no sunskip or wispwake v{version} in {root}. Pass the folder containing the saved downloads.")
    missing = [game for game in GAMES if all(package["game"] != game for package in packages)]
    return {"format": "rend.footprint.1", "version": version, "missing": missing, "packages": packages}


def show(result):
    print(f"Version {result['version']} in KiB (1,024 bytes). Shell and content are compressed.\n")
    print(f"{'':28}" + "".join(f"{name:>11}" for name in COLUMNS))
    for package in result["packages"]:
        sizes = (package[name + "Bytes"] for name in COLUMNS)
        cells = "".join(f"{'-' if size is None else format(size / 1024, ',.1f'):>11}" for size in sizes)
        print(f"{package['game'] + ' ' + package['target']:28}{cells}{'  OVER' if package['over'] else ''}")
    print("\nTexture is RGBA8 memory. Staging counts the old install, the new download and any unpacked files.")
    if any(PLAYERS.get(package["target"]) == "light" for package in result["packages"]):
        print(f"The light player uploads no texture. It maps atlas.r8, {LIGHT_ATLAS_BYTES / 1024:,.1f} KiB already "
              "counted as installed.")
    for game in result["missing"]:
        print(f"No {game} packages at this version.")


def build_number(text):
    if not re.fullmatch(r"[1-9][0-9]{0,7}", text):
        raise argparse.ArgumentTypeError("expected an integer from 1 to 99999999")
    return int(text)


def main():
    parser = argparse.ArgumentParser(description="Report the footprint of exported sample games.")
    parser.add_argument("root", type=pathlib.Path, metavar="EXPORT_ROOT", help="the --out folder of ./rend export")
    parser.add_argument("--version", type=build_number, default=1, help="build number to report, default 1")
    parser.add_argument("--json", action="store_true", help="print exact bytes, hashes and contents as JSON")
    options = parser.parse_args()
    try:
        result = report(options.root, options.version)
    except (OSError, ValueError) as error:
        sys.exit(f"footprint.py: {error}")
    if options.json:
        print(json.dumps(result, indent=2))
    else:
        show(result)
    sys.stdout.flush()
    for package in result["packages"]:
        for part in package["over"]:
            print(f"footprint.py: {package['game']} {package['target']} {part} is {package[part]:,}, "
                  f"over its budget of {package['budgets'][part]:,}", file=sys.stderr)
    sys.exit(any(package["over"] for package in result["packages"]))


if __name__ == "__main__":
    main()
