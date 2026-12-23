#!/usr/bin/env python3
"""Measure one exported game and identify the game files inside it.

  python3 tools/export/measure.py TARGET ARTIFACT [--player ARCH TITLE]

ARTIFACT is index.html for web, an APK for android, and otherwise a ZIP of the .app or of the
executable beside its game/ folder. Prints one JSON object:

  downloadBytes    size of ARTIFACT as it stands
  compressedBytes  the same for an archive, gzip -9 of the page for web
  installedBytes   sum of the unpacked file sizes, or ARTIFACT itself for web and android
  contentBytes     the part of compressedBytes spent on game files
  shellBytes       the rest of compressedBytes: player, icons, notices, signatures, ZIP headers
  expandedBytes    android only, sum of the unpacked entry sizes
  files            name, bytes and sha256 of each game file as the player reads it

Exit status: 0 measured, 1 the artifact is malformed or unreadable, 2 bad usage.
Needs Python 3.9+. Only reads ARTIFACT, and unpacks nothing to disk.
"""
import argparse
import base64
import gzip
import hashlib
import io
import json
import pathlib
import re
import stat
import sys
import zipfile
import zlib

REQUIRED = ("game.wasm", "atlas.png", "stage.vert", "stage.frag")
GAME_FILES = (*REQUIRED, "lake.png")
NOTICES = "Notices.txt"

# Where each player looks for its game folder.
LAYOUTS = {
    "macos": r"[^/]+\.app/Contents/Resources/game",
    "linux": r"([^/]+/)?game",
    "windows": r"([^/]+/)?game",
    "android": r"assets/game",
    "ios": r"[^/]+\.app/(Resources/)?game",
    "ios-simulator": r"[^/]+\.app/(Resources/)?game",
}
CARTRIDGE = b'<script id="cartridge" type="application/json">'


def require(passed, message):
    if not passed:
        raise ValueError(message)


def identify(contents):
    missing = [name for name in REQUIRED if name not in contents]
    require(not missing, f"missing game files: {', '.join(missing)}")
    return [{"name": name, "bytes": len(contents[name]), "sha256": hashlib.sha256(contents[name]).hexdigest()}
            for name in GAME_FILES if name in contents]


def unique_object(pairs):
    names = [name for name, _ in pairs]
    for name in names:
        require(names.count(name) == 1, f"cartridge repeats {name!r}")
    return dict(pairs)


def decode(name, value):
    require(name in GAME_FILES, f"cartridge has an unexpected file {name!r}")
    try:
        data = base64.b64decode(value, validate=True)
    except (TypeError, ValueError):
        data = None
    # Encoding again also catches stray padding and unused bits.
    require(data is not None and base64.b64encode(data).decode() == value,
            f"cartridge file {name!r} is not canonical base64")
    return data


def measure_web(html, payload_out=None):
    count = html.count(CARTRIDGE)
    require(count == 1 and html.count(b'id="cartridge"') == 1,
            f"expected one {CARTRIDGE.decode()} and no other cartridge id, found {count}")
    head, rest = html.split(CARTRIDGE)
    payload, closing, tail = rest.partition(b"</script>")
    require(closing, "cartridge script is not closed")
    try:
        cartridge = json.loads(payload.decode(), object_pairs_hook=unique_object)
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        raise ValueError(f"cartridge is not JSON: {error}") from None
    require(isinstance(cartridge, dict), "cartridge is not a JSON object")
    contents = {name: decode(name, value) for name, value in cartridge.items()}
    files = identify(contents)
    if payload_out is not None:
        payload_out.update(contents)

    whole = len(gzip.compress(html, 9, mtime=0))
    shell = len(gzip.compress(head + CARTRIDGE + b"{}" + closing + tail, 9, mtime=0))
    return {"downloadBytes": len(html), "installedBytes": len(html), "compressedBytes": whole,
            "shellBytes": shell, "contentBytes": whole - shell, "files": files}


def check_entry(entry, seen):
    name = entry.filename
    path = name[:-1] if entry.is_dir() else name
    # zipfile rewrites names holding a NUL, or a backslash on Windows. Neither belongs in a ZIP.
    require(name == entry.orig_filename and "\\" not in name and not {"", ".", ".."} & set(path.split("/")),
            f"unsafe path {entry.orig_filename!r}")
    # macOS and Windows would merge names that differ only in case.
    require(path.casefold() not in seen, f"duplicate path {name!r}")
    seen.add(path.casefold())
    kind = stat.S_IFMT(entry.external_attr >> 16)
    require(kind in (0, stat.S_IFDIR if entry.is_dir() else stat.S_IFREG), f"{name!r} is a link or special file")
    require(not entry.flag_bits & 1, f"{name!r} is encrypted")
    require(entry.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED),
            f"{name!r} uses compression method {entry.compress_type}, expected stored or deflate")


def measure_archive(target, data, payload_out=None, player=None):
    android = target == "android"
    seen, folders, contents = set(), set(), {}
    expanded = content = 0
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for entry in archive.infolist():
            check_entry(entry, seen)
            name = entry.filename
            unpacked = archive.read(entry)  # Checks the CRC of shell files too.
            expanded += len(unpacked)
            require(not (android and name.endswith(".so")) or entry.compress_type == zipfile.ZIP_STORED,
                    f"{name!r} is compressed, so Android cannot map it from the APK")
            inside = re.match(r"((?:[^/]+/)*?game)/", name, re.IGNORECASE)
            if not inside:
                continue
            folders.add(inside[1])
            file = name[inside.end():]
            require(file in ("", NOTICES, *GAME_FILES), f"unexpected {name!r} in the game folder")
            if file in GAME_FILES:
                contents[file] = unpacked
                content += entry.compress_size
        if player:
            from player import check_player
            check_player(archive, target, *player)
    require(android == ("androidmanifest.xml" in seen),
            "no AndroidManifest.xml, so this is not an APK" if android else f"this is an APK, not a {target} export")
    require(len(folders) == 1, f"expected one game folder, found {', '.join(sorted(folders)) or 'none'}")
    folder = folders.pop()
    require(re.fullmatch(LAYOUTS[target], folder), f"the {target} player does not read its game from {folder!r}")
    files = identify(contents)
    if payload_out is not None:
        payload_out.update(contents)

    sizes = {"downloadBytes": len(data), "installedBytes": len(data) if android else expanded,
             "compressedBytes": len(data), "shellBytes": len(data) - content, "contentBytes": content}
    if android:
        sizes["expandedBytes"] = expanded
    return {**sizes, "files": files}


def main():
    parser = argparse.ArgumentParser(description="Measure one exported game and identify its game files.")
    parser.add_argument("target", choices=("web", *LAYOUTS))
    parser.add_argument("artifact", type=pathlib.Path)
    parser.add_argument("--player", nargs=2, metavar=("ARCH", "TITLE"),
                        help="Also check the packaged native player and processor.")
    parser.add_argument("--with-wasm", action="store_true", help="Include the packed game module as base64")
    options = parser.parse_args()
    try:
        data = options.artifact.read_bytes()
        files = {} if options.with_wasm else None
        if options.target == "web":
            require(not options.player, "the web export has no native player")
            result = measure_web(data, files)
        else:
            result = measure_archive(options.target, data, files, options.player)
        if files is not None:
            result["wasm"] = base64.b64encode(files["game.wasm"]).decode("ascii")
    except (OSError, EOFError, RuntimeError, ValueError, zipfile.BadZipFile, zlib.error) as error:
        sys.exit(f"measure.py: {options.artifact}: {error}")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
    main()
