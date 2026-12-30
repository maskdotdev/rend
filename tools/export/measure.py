#!/usr/bin/env python3
"""Measure one exported game and identify the game files inside it.

  python3 tools/export/measure.py TARGET ARTIFACT [--player ARCH TITLE]
  python3 tools/export/measure.py TARGET ARTIFACT --parts
  python3 tools/export/measure.py --batch < JOBS

ARTIFACT is index.html for web, an APK for android, and otherwise a ZIP of the .app or of the
executable beside its game/ folder. Prints one JSON object:

  downloadBytes    size of ARTIFACT as it stands
  compressedBytes  the same for an archive, gzip -9 of the page for web
  installedBytes   sum of the unpacked file sizes, or ARTIFACT itself for web and android
  contentBytes     the part of compressedBytes spent on game files
  shellBytes       the rest of compressedBytes: player, icons, notices, signatures, ZIP headers
  expandedBytes    android only, sum of the unpacked entry sizes
  files            name, bytes and sha256 of each game file as the player reads it

--parts prints a list instead, the largest first, of what the bytes of an APK or ZIP are spent on. The
parts add up to the file, with alignment, signatures and the ZIP directory as parts of their own.

--batch serves ./rend export. JOBS is a JSON array of {target, artifact, player: [ARCH, TITLE],
sha256, wasm}, and each job gets one line of JSON, in order. It adds the artifact's sha256, the title
and game settings of a page, and with wasm the module as base64. A bad artifact gets only an error,
and one whose hash differs from the job's gets only its actual sha256. The other players for
macOS are [ARCH, TITLE, "blood"] and [ARCH, TITLE, "light"]. Only light has a game folder of its own
kind, with game.wasm and atlas.r8.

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
import struct
import sys
import zipfile
import zlib

REQUIRED = ("game.wasm", "atlas.png", "stage.vert", "stage.frag")
GAME_FILES = (*REQUIRED, "lake.png")
LIGHT_FILES = ("game.wasm", "atlas.r8")
LIGHT_MODULE_BYTES = 16 << 10
LIGHT_ATLAS_BYTES = 256 * 4 + 512 * 256  # A BGRA palette and one index per pixel.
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
BAD_ARTIFACT = (OSError, EOFError, RuntimeError, ValueError, zipfile.BadZipFile, zlib.error)


def require(passed, message):
    if not passed:
        raise ValueError(message)


def check_module_size(size):
    # MAX_MODULE_BYTES in platform/web/game.mjs and platform/portable/interpreter.c.
    require(0 < size <= 8 << 20, "game.wasm must be 1 byte to 8 MiB unpacked")


def check_light_size(name, size):
    if name == "game.wasm":
        require(0 < size <= LIGHT_MODULE_BYTES, "game.wasm must be 1 byte to 16 KiB unpacked for the light player")
    elif name == "atlas.r8":
        require(size == LIGHT_ATLAS_BYTES, f"atlas.r8 is {size} bytes unpacked, expected {LIGHT_ATLAS_BYTES}")


def identify(contents, required=REQUIRED, names=GAME_FILES):
    missing = [name for name in required if name not in contents]
    require(not missing, f"missing game files: {', '.join(missing)}")
    return [{"name": name, "bytes": len(contents[name]), "sha256": hashlib.sha256(contents[name]).hexdigest()}
            for name in names if name in contents]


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
    if name == "game.wasm":
        check_module_size(len(data))
    return data


def script_span(html, name):
    """Locate the only script with this id without copying the embedded game."""
    opening = f'<script id="{name}" type="application/json">'.encode()
    count = html.count(opening)
    require(count == 1 and html.count(f'id="{name}"'.encode()) == 1,
            f"expected one {opening.decode()} and no other {name} id, found {count}")
    start = html.index(opening) + len(opening)
    end = html.find(b"</script>", start)
    require(end != -1, f"{name} script is not closed")
    return start, end


def measure_web(html, payload_out=None):
    start, end = script_span(html, "cartridge")
    try:
        cartridge = json.loads(html[start:end].decode(), object_pairs_hook=unique_object)
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        raise ValueError(f"cartridge is not JSON: {error}") from None
    require(isinstance(cartridge, dict), "cartridge is not a JSON object")
    contents = {name: decode(name, value) for name, value in cartridge.items()}
    files = identify(contents)
    if payload_out is not None:
        payload_out.update(contents)

    whole = len(gzip.compress(html, 9, mtime=0))
    shell = len(gzip.compress(html[:start] + b"{}" + html[end:], 9, mtime=0))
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


def measure_picture(file, source):
    # Bound inspection to one strip even when a package carries many rooms.
    digest = hashlib.sha256()
    body_crc = None
    def take(n):
        nonlocal body_crc
        chunk = source.read(n)
        require(len(chunk) == n, f"truncated picture {file}")
        digest.update(chunk)
        if body_crc is not None:
            body_crc = zlib.crc32(chunk, body_crc)
        return chunk

    def record(limit):
        length, crc = struct.unpack("<II", take(8))
        require(0 < length <= limit, f"invalid strip length in {file}")
        data = take(length)
        require(zlib.crc32(data) == crc, f"damaged picture strip in {file}")
        return data

    def mip(width, height, level):
        w, h = width >> level, height >> level
        step = 65536 // w // 4 * 4
        for y in range(0, h, step):
            packed = record(70000)
            size = w * min(step, h-y)
            decoder = zlib.decompressobj()
            require(len(decoder.decompress(packed, size+1)) == size and decoder.eof and not decoder.unused_data,
                    f"invalid GPU strip in {file}")

    magic, width, height, codec = struct.unpack("<4sIII", take(16))
    preview = magic == b"RMP1"
    if preview:
        count, expected = struct.unpack("<II", take(8))
        require(codec in (1, 3) and 0 < width <= 4096 and 0 < height <= 4096 and
                not (width % 32 or height % 32), f"invalid mip prefix in {file}")
        mip(width, height, 3)
        require(source.tell() == count + 24, f"invalid mip length in {file}")
        body_crc = 0
        magic, w, h, actual = struct.unpack("<4sIII", take(16))
        require((w,h) == (width,height) and actual in (4,8,32+codec), f"wrong refinement in {file}")
        codec = actual
    require(magic == b"RPI2" and (preview or codec in (1, 4, 8, 17, 19)) and 0 < width <= 4096 and 0 < height <= 4096
            and not (width % 8 or height % 8), f"invalid picture {file}")
    channels = 1 if codec == 1 else 4
    if codec >= 17:
        require(not (width % 32 or height % 32), f"unaligned GPU picture {file}")
        for level in (range(2, -1, -1) if preview else range(4)):
            mip(width, height, level)
    else:
        if codec == 8:
            record(4096)
        step = 16 if codec == 8 else 262144 // width if codec == 1 else 49152 // width // 8 * 8
        for _ in range(0, height, step):
            part = record(280000)
            if codec == 8:
                a = int.from_bytes(part[:4], "little")
                require(a + 28 <= len(part) and a + 28 + int.from_bytes(part[a+24:a+28], "little") <= len(part),
                        f"invalid VP8 row in {file}")
    require(not preview or body_crc == expected, f"mismatched mip in {file}")
    require(not source.read(1), f"trailing data in {file}")
    return {"name": file, "bytes": source.tell(), "sha256": digest.hexdigest(), "channels": channels}


def measure_gpu(file, source):
    header = source.read(24)
    require(len(header) == 24, f"truncated GPU atlas {file}")
    magic, w, h, mode, levels, original = struct.unpack("<4sIIIII", header)
    require(magic == b"RGT1" and 0 < w <= 4096 and 0 < h <= 4096 and not (w % 32 or h % 32)
            and mode in (1, 2, 3) and levels in (1, 4), f"invalid GPU atlas {file}")
    digest = hashlib.sha256(header)
    crc = zlib.crc32(header)
    left = w*h if levels == 1 else w*h//64*85
    while left:
        chunk = source.read(min(left, 65536))
        require(chunk, f"short GPU atlas {file}")
        crc = zlib.crc32(chunk, crc)
        digest.update(chunk)
        left -= len(chunk)
    tail = source.read(5)
    require(tail == struct.pack("<I", crc), f"damaged GPU atlas {file}")
    digest.update(tail)
    return {"name": file, "bytes": source.tell(), "sha256": digest.hexdigest(), "format": mode,
            "levels": levels, "sourceCRC": original, "width": w, "height": h}


def measure_archive(target, data, payload_out=None, player=None):
    android = target == "android"
    light = bool(player) and len(player) == 3 and player[2] == "light"
    compiled = bool(player) and len(player) == 3 and player[2] == "compiled"
    stream_library = bool(player) and len(player) == 3 and player[2] == "stream"
    session = compiled or stream_library or bool(player) and len(player) == 3 and player[2] == "session"
    required, names = (LIGHT_FILES, LIGHT_FILES) if light else (REQUIRED, GAME_FILES)
    if session:
        required, names = ("game.wasm",), ("game.wasm", "game.bin", "pieces.bin", "library.bin")
    seen, folders, contents = set(), set(), {}
    pictures, atlases = [], []
    expanded = content = 0
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for entry in archive.infolist():
            check_entry(entry, seen)
            name = entry.filename
            require(not (android and name.endswith(".so")) or entry.compress_type == zipfile.ZIP_STORED,
                    f"{name!r} is compressed, so Android cannot map it from the APK")
            inside = re.match(r"((?:[^/]+/)*?game)/", name, re.IGNORECASE)
            if not inside:
                # Read through EOF for the CRC without retaining a copy of the executable.
                with archive.open(entry) as source:
                    while chunk := source.read(64 * 1024):
                        expanded += len(chunk)
                continue
            folders.add(inside[1])
            file = name[inside.end():]
            if session and re.fullmatch(r"a(?:[1-9]|1[0-4])\.rgt", file):
                with archive.open(entry) as source:
                    atlases.append(measure_gpu(file, source))
                expanded += atlases[-1]["bytes"]
                content += entry.compress_size
                continue
            if session and re.fullmatch(r"p[1-9][0-9]{0,9}\.rpi", file):
                with archive.open(entry) as source:
                    pictures.append(measure_picture(file, source))
                expanded += pictures[-1]["bytes"]
                content += entry.compress_size
                continue
            require(file in ("", NOTICES, *names), f"unexpected {name!r} in the game folder")
            if light:
                check_light_size(file, entry.file_size)
            elif file == "game.wasm":
                check_module_size(entry.file_size)
            elif session and file == "game.bin":
                require(0 < entry.file_size <= 16 << 20 and entry.file_size % 4 == 0, "invalid session artwork size")
            unpacked = archive.read(entry)
            if light:
                check_light_size(file, len(unpacked))  # The ZIP directory can promise more than it holds.
            expanded += len(unpacked)
            if file in names:
                contents[file] = unpacked
                content += entry.compress_size
        if player:
            from player import check_compiled, check_player
            check_player(archive, target, *(player[:2] if session else player), stream_library=stream_library)
            if compiled:
                check_compiled(archive, target, player[0])
    require(android == ("androidmanifest.xml" in seen),
            "no AndroidManifest.xml, so this is not an APK" if android else f"this is an APK, not a {target} export")
    require(len(folders) == 1, f"expected one game folder, found {', '.join(sorted(folders)) or 'none'}")
    folder = folders.pop()
    require(re.fullmatch(LAYOUTS[target], folder), f"the {target} player does not read its game from {folder!r}")
    files = identify(contents, required, names)
    files.extend(sorted(pictures, key=lambda f: int(f["name"][1:-4])))
    files.extend(sorted(atlases, key=lambda f: int(f["name"][1:-4])))
    if payload_out is not None:
        payload_out.update(contents)

    sizes = {"downloadBytes": len(data), "installedBytes": len(data) if android else expanded,
             "compressedBytes": len(data), "shellBytes": len(data) - content, "contentBytes": content}
    if android:
        sizes["expandedBytes"] = expanded
    return {**sizes, "files": files}


def part_of(name):
    """What a file in a package is for. export_inside.blood has the same names and shares no code with this."""
    file = name.rsplit("/", 1)[-1]
    inside = re.search(r"(^|/)game/", name)
    if file == NOTICES:
        return "notices"
    if inside:
        return "game rules" if file == "game.wasm" else "art"
    if file in ("libgame.so", "libpainter.so", "libopener.so"):
        return "game machine code"
    if file == "libSDL3.so":
        return "SDL"
    if re.fullmatch(r"(lib)?stream\.(so|dll|dylib)", file):
        return "picture decoder"
    if file.endswith(".dex"):
        return "Java"
    if "/_CodeSignature/" in name or name.startswith("META-INF/"):
        return "signatures"
    if name.startswith("res/") or file.endswith((".icns", ".png", ".car")):
        return "icon"
    if file in ("AndroidManifest.xml", "resources.arsc", "PkgInfo") or file.endswith((".plist", ".lproj", ".strings")):
        return "metadata"
    return "player"


def itemize(data):
    """Attribute every byte of an archive to one part."""
    parts = {}

    def add(part, size):
        if size:
            parts[part] = parts.get(part, 0) + size

    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        at, directory = 0, archive.start_dir
        for entry in sorted(archive.infolist(), key=lambda entry: entry.header_offset):
            name, extra = struct.unpack_from("<HH", data, entry.header_offset + 26)
            add("alignment", entry.header_offset - at + extra)
            add("ZIP directory", 30 + name)
            add(part_of(entry.filename), entry.compress_size)
            at = entry.header_offset + 30 + name + extra + entry.compress_size
    # The only thing between the last file and the directory is the signature of an APK.
    add("signatures" if data[directory - 16:directory] == b"APK Sig Block 42" else "alignment", directory - at)
    add("ZIP directory", len(data) - directory)
    require(sum(parts.values()) == len(data) and min(parts.values()) > 0, "the files in the ZIP overlap")
    return [{"name": name, "bytes": size} for name, size in sorted(parts.items(), key=lambda part: (-part[1], part[0]))]


def measure(target, data, player=None, with_wasm=False):
    contents = {}
    if target == "web":
        require(not player, "the web export has no native player")
        result = measure_web(data, contents)
    else:
        require(target in LAYOUTS, f"unknown target {target!r}")
        result = measure_archive(target, data, contents, player)
    if with_wasm:
        result["wasm"] = base64.b64encode(contents["game.wasm"]).decode("ascii")
        if "game.bin" in contents:
            result["art"] = base64.b64encode(contents["game.bin"]).decode("ascii")
    return result


def answer(job):
    target, result = job["target"], {}
    try:
        data = pathlib.Path(job["artifact"]).read_bytes()
        result["sha256"] = hashlib.sha256(data).hexdigest()
        if job.get("sha256") not in (None, result["sha256"]):
            return result
        if target == "web":
            title = re.search(rb"<title>(.*?)</title>", data, re.DOTALL)
            start, end = script_span(data, "game")
            result["page"] = {"title": title and title[1].decode(), "game": data[start:end].decode()}
        result.update(measure(target, data, job.get("player"), job.get("wasm")))
    except BAD_ARTIFACT as error:
        return {"error": str(error)}
    return result


def main():
    if sys.argv[1:] == ["--batch"]:
        for job in json.load(sys.stdin.buffer):
            print(json.dumps(answer(job)))
        return
    parser = argparse.ArgumentParser(description="Measure one exported game and identify its game files.")
    parser.add_argument("target", choices=("web", *LAYOUTS))
    parser.add_argument("artifact", type=pathlib.Path)
    parser.add_argument("--player", nargs=2, metavar=("ARCH", "TITLE"),
                        help="Also check the packaged native player and processor.")
    parser.add_argument("--with-wasm", action="store_true", help="Include the packed game module as base64")
    parser.add_argument("--parts", action="store_true", help="List what the bytes of an APK or ZIP are spent on")
    options = parser.parse_args()
    if options.parts and options.target == "web":
        parser.error("--parts reads an APK or ZIP. node tools/baseline.mjs splits a page")
    try:
        result = itemize(options.artifact.read_bytes()) if options.parts else measure(options.target, options.artifact.read_bytes(), options.player, options.with_wasm)
    except BAD_ARTIFACT as error:
        sys.exit(f"measure.py: {options.artifact}: {error}")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
    main()
