"""Recompress Emberfall's embedded streams and write a reproducible ZIP: page on stdin, ZIP on stdout."""
import base64
import io
import re
import sys
import zipfile
import zlib

NAME = "Emberfall.html"
MAX_ZIP = 1024 * 1024


def inflate(stream, limit):
    decoder = zlib.decompressobj()
    raw = decoder.decompress(stream, limit + 1)
    if len(raw) > limit or not decoder.eof or decoder.unused_data:
        raise ValueError("bad or oversized zlib stream")
    return raw


def repack(page, tag, prefix, limit):
    def shrink(match):
        data = base64.b64decode(match[2], validate=True)
        head, old = data[:prefix], data[prefix:]
        raw = inflate(old, limit)
        if prefix and int.from_bytes(head, "little") * 4 != len(raw):
            raise ValueError("field size mismatch")
        if not prefix and not raw.startswith(b"\0asm"):
            raise ValueError("invalid game module")
        best = min(old, zopfli_compress(raw, numiterations=10), key=len)
        if inflate(best, limit) != raw:
            raise ValueError("recompressed stream does not match")
        return match[1] + base64.b64encode(head + best) + match[3]

    pattern = rb'(<script type="application/octet-stream" id="%s">)([^<]*)(</script>)' % tag
    page, count = re.subn(pattern, shrink, page)
    if count != 1:
        raise ValueError(f"expected one {tag.decode()} script, found {count}")
    return page


def make_zip(page):
    info = zipfile.ZipInfo(NAME, (1980, 1, 1, 0, 0, 0))
    info.create_system = 3  # fixed archive metadata
    info.external_attr = 0o644 << 16
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr(info, page, zipfile.ZIP_DEFLATED, 9)
    with zipfile.ZipFile(buffer) as archive:
        if archive.namelist() != [NAME] or archive.read(NAME) != page:
            raise ValueError("ZIP verification failed")
    return buffer.getvalue()


try:
    html = sys.stdin.buffer.read()
    html.decode("utf-8")
    # Drain the pipe before reporting a missing build dependency.
    from zopfli.zlib import compress as zopfli_compress

    # The standalone player and the showcase have different element names.
    player = b'<script type="application/octet-stream" id="battle">' in html
    html = repack(html, b"battle" if player else b"program", 0, 512 * 1024)
    html = repack(html, b"field" if player else b"art", 4, 2 * 1024 * 1024)
    result = make_zip(html)
    if len(result) >= MAX_ZIP:
        raise ValueError(f"ZIP is {len(result)} bytes and must be under {MAX_ZIP}")
    sys.stdout.buffer.write(result)
    sys.stdout.buffer.flush()
except ImportError:
    sys.exit("The ZIP builder needs Python zopfli. See docs/legions.md or save as .html.")
except Exception as error:
    sys.exit(f"compact packaging failed: {error}")
