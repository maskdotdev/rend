"""Check that a finished export holds a player its target can start, built for the right processor.

Reads only headers and Info.plist, straight from the archive. Does not check signatures, minimum OS
versions or linked libraries.
"""
import plistlib
import re
import struct
from xml.parsers.expat import ExpatError

# How each executable format numbers its processors.
ELF = {183: "arm64", 62: "x64"}
PE = {0xAA64: "arm64", 0x8664: "x64"}
MACH_O = {0x0100000C: "arm64", 0x01000007: "x64"}
APPLE = {"macos": "MacOSX", "ios": "iPhoneOS", "ios-simulator": "iPhoneSimulator"}


def require(passed, message):
    if not passed:
        raise ValueError(message)


def read(archive, name, size=-1):
    try:
        with archive.open(name) as file:
            return file.read(size)
    except KeyError:
        raise ValueError(f"the player is incomplete, there is no {name!r}") from None


def check_cpu(name, numbers, number, arch):
    found = numbers.get(number, f"processor {number:#x}")
    require(found == arch, f"{name!r} is built for {found}, expected {arch}")


def check_mode(archive, name):
    # Unpacking restores the Unix mode, which ZIP keeps in the high half of the attributes.
    require(archive.getinfo(name).external_attr >> 16 & 0o100, f"{name!r} has no executable permission")


def check_elf(archive, name, arch, shared):
    header = read(archive, name, 64)
    require(len(header) == 64 and header[:6] == b"\x7fELF\2\1", f"{name!r} is not a 64-bit ELF file")
    kind, number, entry = struct.unpack_from("<HH4xQ", header, 16)
    check_cpu(name, ELF, number, arch)
    # A position independent program has the type of a shared library, but also an entry point.
    if shared:
        require(kind == 3, f"{name!r} is not a shared library")
    else:
        require(kind in (2, 3) and entry, f"{name!r} is not an executable")


def check_pe(archive, name, arch, shared=False):
    header = read(archive, name, 4096)
    start = int.from_bytes(header[60:64], "little")
    pe = header[start:start + 26]
    require(header[:2] == b"MZ" and len(pe) == 26 and pe[:4] == b"PE\0\0", f"{name!r} is not a Windows executable")
    number, flags, magic = struct.unpack_from("<H16xHH", pe, 4)
    check_cpu(name, PE, number, arch)
    require(magic == 0x20B, f"{name!r} is not PE32+")
    if shared:
        require(flags & 0x2002 == 0x2002, f"{name!r} is not a linked DLL")
    else:
        require(flags & 0x2002 == 2, f"{name!r} is a DLL or was not fully linked")


def check_mach(archive, name, arch, shared=False):
    header = read(archive, name, 32)
    require(len(header) == 32 and header[:4] == b"\xcf\xfa\xed\xfe",
            f"{name!r} is not a 64-bit Mach-O file for one processor")
    number, kind = struct.unpack_from("<I4xI", header, 4)
    check_cpu(name, MACH_O, number, arch)
    if shared:
        require(kind == 6, f"{name!r} is not a dynamic library")
    else:
        require(kind == 2, f"{name!r} is not an executable")
    check_mode(archive, name)


def check_apple(archive, target, arch, title, player):
    contents = f"{title}.app/" + ("Contents/" if target == "macos" else "")
    name = contents + ("MacOS/" if target == "macos" else "") + title
    check_mach(archive, name, arch)
    plist = contents + "Info.plist"
    data = read(archive, plist)
    try:
        info = plistlib.loads(data)
    except (ExpatError, ValueError) as error:
        raise ValueError(f"{plist!r} is not a property list: {error}") from None
    require(isinstance(info, dict), f"{plist!r} is not a dictionary")
    # The Blood and light players name themselves. An SDL app has no RendPlayer.
    for key, expected in (("CFBundleExecutable", title), ("CFBundleSupportedPlatforms", [APPLE[target]]),
                          ("RendPlayer", player)):
        require(info.get(key) == expected, f"{plist!r} has {key} {info.get(key)!r}, expected {expected!r}")


def check_player(archive, target, arch, title, player=None, stream_library=False):
    """Raise ValueError unless the open ZipFile holds the player ./rend export builds for target and arch.

    player is "blood" or "light" for those macOS players and None for SDL.
    """
    require(arch in ("arm64", "x64"), f"unknown architecture {arch!r}, expected arm64 or x64")
    require(player is None or (target, arch) == ("macos", "arm64") and player in ("blood", "light"),
            f"there is no {player!r} player for {target} {arch}")
    if target in ("ios", "ios-simulator", "android"):
        require(arch == "arm64", f"{target} exports require arm64")
    if target in APPLE:
        check_apple(archive, target, arch, title, player)
    elif target == "linux":
        check_elf(archive, title, arch, shared=False)
        check_mode(archive, title)
    elif target == "windows":
        check_pe(archive, title + ".exe", arch)
    elif target == "android":
        check_elf(archive, "lib/arm64-v8a/libmain.so", arch, shared=True)
        # SDL answers Java through JNI_OnLoad. Older packages have it in a library of its own.
        if b"\0JNI_OnLoad\0" not in read(archive, "lib/arm64-v8a/libmain.so"):
            check_elf(archive, "lib/arm64-v8a/libSDL3.so", arch, shared=True)
        require(re.fullmatch(rb"dex\n\d{3}\0", read(archive, "classes.dex", 8)), "'classes.dex' is not Android bytecode")
    else:
        raise ValueError(f"{target!r} has no native player")
    if stream_library:
        if target == "windows":
            check_pe(archive, "stream.dll", arch, shared=True)
        elif target == "macos":
            check_mach(archive, f"{title}.app/Contents/Frameworks/stream.dylib", arch, shared=True)
        else:
            raise ValueError(f"no separate stream decoder for {target!r}")


def check_compiled(archive, target, arch):
    """Raise ValueError when the machine code that this player starts with is missing. Elsewhere it is in the executable."""
    if target == "windows":
        require("game.dll" in archive.namelist() and read(archive, "game.dll", 2) == b"MZ", "game.dll is missing")
    elif target == "android":
        check_elf(archive, "lib/arm64-v8a/libgame.so", arch, shared=True)
