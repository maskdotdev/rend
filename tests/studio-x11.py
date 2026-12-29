"""Check real pointer and key events against Studio's MCP observations in a private X server."""
import base64
import ctypes
import json
import os
from pathlib import Path
import re
import select
import subprocess
import sys
import tempfile
import time


def check(studio, small, work, code_mode):
    x = ctypes.CDLL("libX11.so.6")
    xt = ctypes.CDLL("libXtst.so.6")
    x.XOpenDisplay.restype = ctypes.c_void_p
    display = ctypes.c_void_p(x.XOpenDisplay(None))
    assert display.value

    def key(name, down):
        code = x.XKeysymToKeycode(display, x.XStringToKeysym(name.encode()))
        assert code and xt.XTestFakeKeyEvent(display, code, down, 0)
        x.XSync(display, 0)

    def tap(name):
        key(name, True)
        key(name, False)

    def button(px, py, down):
        assert xt.XTestFakeMotionEvent(display, -1, px, py, 0)
        assert xt.XTestFakeButtonEvent(display, 1, down, 0)
        x.XSync(display, 0)

    def request(method, params, number):
        message = dict(jsonrpc="2.0", method=method, params=params)
        if number is not None:
            message["id"] = number
        studio.stdin.write(json.dumps(message) + "\n")
        studio.stdin.flush()
        if number is not None:
            assert select.select([studio.stdout], [], [], 10)[0], method
            return json.loads(studio.stdout.readline())["result"]

    request("initialize", {"protocolVersion": "2025-11-25", "capabilities": {},
                           "clientInfo": {"name": "x11-test", "version": "1"}}, 1)
    request("notifications/initialized", {}, None)
    tree = subprocess.check_output(["xwininfo", "-root", "-tree"], text=True)
    window = re.search(r'(0x[0-9a-f]+) "Rend Studio"', tree)
    assert window, tree
    # MCP can answer before the first frame has mapped the window. XSetInputFocus
    # on an unmapped window raises BadMatch, especially during a software GPU start.
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        info = subprocess.check_output(["xwininfo", "-id", window[1]], text=True)
        if "IsViewable" in info:
            break
        time.sleep(0.025)
    else:
        raise AssertionError(info)
    width = int(re.search(r"Width: (\d+)", info)[1])
    height = int(re.search(r"Height: (\d+)", info)[1])
    if small:
        assert 900 <= width <= 1024 and 600 <= height <= 728, tree
    else:
        assert (width, height) == (1280, 800), tree
    x.XSetInputFocus(display, int(window[1], 16), 1, 0)
    x.XSync(display, 0)

    # Read the actual screen. Sample the grass at the old left edge, the center
    # and the new right edge of the third platform, inside the selection marks.
    x.XDefaultRootWindow.restype = ctypes.c_ulong
    screen = ctypes.c_ulong(x.XDefaultRootWindow(display))
    x.XGetImage.restype = ctypes.c_void_p
    x.XGetPixel.restype = ctypes.c_ulong

    def platform_moved(moved):
        image = ctypes.c_void_p(x.XGetImage(display, screen, 450, 446, 136, 1, ctypes.c_ulong(0xffffff), 2))
        assert image.value
        try:
            left, center, right = (x.XGetPixel(image, col, 0) for col in (0, 54, 135))
            return left != right and center == (right if moved else left)
        finally:
            x.XDestroyImage(image)

    def call(name="studio_code" if code_mode else "inspect_scene", **arguments):
        result = request("tools/call", dict(name=name, arguments=arguments), 2)
        assert not result["isError"], result
        return json.loads(result["content"][0]["text"])

    def until(ready):
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline:
            state = call()
            if ready(state):
                return state
            time.sleep(0.025)
        raise AssertionError(state)

    if code_mode:
        # Release an unchanged drag and commit the reviewed sheet with the
        # same window open. The next Ctrl+Z must undo the entire script.
        until(lambda s: s["frames"] == 1 and platform_moved(False))
        draft = call(code="for i=1,11 do duplicate(i) end fps(10) hold(2,3) edit{op='set',id=5,x=146} return animation().frames")
        assert draft["result"] == 12 and not draft["committed"]
        assert not (work / "ridge.json").exists()
        save = dict(draft=draft["draft"], commit=True, revision=draft["revision"])
        button(504, 460, True)
        until(lambda s: s["busy"])
        assert request("tools/call", dict(name="studio_code", arguments=save), 3)["isError"]
        button(504, 460, False)
        until(lambda s: not s["busy"])
        assert call(**save)["revision"] == 1
        until(lambda s: s["frames"] == 12 and s["fps"] == 10 and platform_moved(True))
        assert call(code="return animation().holds[2]")["result"] == 3
        key("Control_L", True)
        tap("z")
        key("Control_L", False)
        state = until(lambda s: s["revision"] == 2 and s["frames"] == 1 and platform_moved(False))
        assert not state["can_undo"] and state["can_redo"]
        print("Code mode preview, busy drag protection, shared window and single-step human undo passed")
        return

    if small:
        # Clicking the width stepper verifies the inspector is laid out at the actual window size.
        until(lambda s: s["selected"] == 5)
        button(width - 32, height - 89, True)
        button(width - 32, height - 89, False)
        after = until(lambda s: s["document"]["revision"] == 1)
        assert after["document"]["objects"][4]["width"] == 45, after
        # The center of the level is inside Platform 3, slightly below the middle of the canvas.
        cx, cy = (width - 245) // 2, height // 2 + 56
        button(cx, cy, True)
        until(lambda s: s["busy"])
        button(cx + 18, cy, False)
        moved = until(lambda s: s["document"]["revision"] == 2)
        assert moved["document"]["objects"][4]["x"] == 148, moved
        # The entire starter list fits. Scrolling should still reach the sixteenth object.
        def select_last(count):
            button(width - 110, height - 274, True)
            button(width - 110, height - 274, False)
            until(lambda s: s["selected"] == count)

        select_last(10)
        call("edit_scene", revision=2, edits=[dict(op="add", kind="crystal", x=i*16, y=8) for i in range(6)])
        call("control_scene", revision=3, action="select", id=0)
        for _ in range(10):
            assert xt.XTestFakeButtonEvent(display, 5, True, 0)
            assert xt.XTestFakeButtonEvent(display, 5, False, 0)
        x.XSync(display, 0)
        time.sleep(0.35)
        select_last(16)
        print("Opening window, canvas and inspector fit a 1024 × 768 desktop")
        return

    # The third platform starts at (140, 92). Shift must preserve this 6 px move.
    until(lambda s: platform_moved(False))
    key("Shift_L", True)
    button(504, 460, True)
    until(lambda s: s["busy"])
    button(522, 460, False)
    key("Shift_L", False)
    after = until(lambda s: not s["busy"] and platform_moved(True))
    assert after["document"]["objects"][4]["x"] == 146, after
    # Leave room to hold a key beyond X11's first auto-repeat without falling.
    call("edit_scene", revision=1, edits=[dict(op="set", id=3, width=320)])
    tap("Return")
    until(lambda s: s["preview"] and s["preview"]["tick"] > 0)
    for name, mask in (("Right", 2), ("a", 1), ("d", 2), ("space", 4), ("w", 4), ("Up", 4)):
        key(name, True)
        until(lambda s: s["preview"]["keys"] == mask)
        if name == "Right":
            time.sleep(0.9)
            assert call()["preview"]["keys"] == mask
        key(name, False)
        stopped = until(lambda s: s["preview"]["keys"] == 0)["preview"]
        later = until(lambda s: s["preview"]["tick"] >= stopped["tick"] + 3)["preview"]
        assert later["x"] == stopped["x"] and later["keys"] == 0
    tap("Escape")
    until(lambda s: s["preview"] is None)
    key("Control_L", True)
    tap("z")
    key("Control_L", False)
    undone = until(lambda s: s["document"]["revision"] == 3)
    assert undone["document"]["objects"][2]["width"] == 64
    print("Displayed Shift drag, real key presses, repeat, releases, play, stop and human undo of an agent edit passed")

    # Round-trip the starter's PNG through the native picker. Read the model over
    # MCP to check that no partial strokes or unaccepted conversions are exposed.
    original = request("tools/call", dict(name="inspect_sprite", arguments={}), 3)
    png = base64.b64decode(original["content"][1]["data"])
    (work / "runner.png").write_bytes(png)
    tap("b")
    key("Control_L", True)
    tap("o")
    key("Control_L", False)
    until(lambda s: s["busy"])
    button(305, 208, True)
    button(305, 208, False)
    time.sleep(0.15)
    assert call()["document"]["revision"] == 3
    assert request("tools/call", dict(name="set_sprite", arguments=dict(revision=3, reset=True)), 4)["isError"]
    tap("Return")
    imported = until(lambda s: s["document"]["revision"] == 4 and not s["busy"])
    assert imported["document"]["sprite"] == json.loads(original["content"][0]["text"])["sprite"]
    button(77, 169, True)
    pending = until(lambda s: s["busy"])
    assert pending["document"] == imported["document"]
    button(293, 169, False)
    drawn = until(lambda s: s["document"]["revision"] == 5)
    assert drawn["document"]["sprite"]["rows"][0].startswith("AAAAAAA")
    call("control_scene", revision=5, action="undo")
    key("Control_L", True)
    tap("s")
    key("Control_L", False)
    until(lambda s: s["busy"])
    tap("Return")
    until(lambda s: not s["busy"])
    assert (work / "ridge-player.png").read_bytes() == png
    print("Native sprite import, deferred commit, stroke interpolation, agent undo and PNG save passed")

    def chord(k):
        key("Control_L", True)
        tap(k)
        key("Control_L", False)

    def click(px, py):
        button(px, py, True)
        button(px, py, False)
        time.sleep(0.12)

    chord("d")
    until(lambda s: s["animation"] and s["animation"]["frames"] == 2)
    click(159, 158)
    until(lambda s: s["document"]["revision"] == 8)
    assert call("inspect_sprite", frame=1)["sprite"]["rows"][0][0] == "."
    assert call("inspect_sprite", frame=2)["sprite"]["rows"][0][0] == "A"
    tap("space")
    time.sleep(0.34)
    tap("Left")
    assert call()["document"]["revision"] == 8
    chord("s")
    until(lambda s: s["busy"])
    tap("Return")
    until(lambda s: not s["busy"])
    sheet = (work / "ridge-sheet.png").read_bytes()
    assert sheet == base64.b64decode(request("tools/call", dict(name="inspect_animation",
                                        arguments=dict(image=True)), 5)["content"][1]["data"])
    call("set_sprite", revision=8, reset=True)
    chord("o")
    until(lambda s: s["busy"])
    click(305, 244)  # ridge-sheet.png
    click(195, 98)  # Sprite sheet
    click(43, 682)  # 48 × 16 strip, change the suggested three square cells to two 24 × 16 frames
    tap("Return")
    state = until(lambda s: s["document"]["revision"] == 10 and not s["busy"])
    assert state["animation"]["frames"] == 2 and state["animation"]["width"] == 24, state
    assert call("inspect_sprite", frame=2)["sprite"]["rows"][0][0] == "A"
    tap("Delete")
    until(lambda s: s["document"]["format"] == 2)
    chord("z")
    until(lambda s: s["document"]["format"] == 3)
    click(126, 714)  # select the second thumbnail
    click(415, 665)  # hold it twice as long
    timed = until(lambda s: s["document"]["format"] == 4)
    assert timed["animation"]["holds"] == [1, 2]
    click(319, 665)
    even = until(lambda s: s["document"]["format"] == 3)
    assert "holds" not in even["animation"]
    print("Native duplicate, per-frame drawing, playback, holds, sheet export, grid correction, import and undo passed")


if __name__ == "__main__":
    if len(sys.argv) == 1:
        root = Path(__file__).resolve().parents[1]
        binary = subprocess.check_output(["./rend", "studio", "build"], cwd=root, text=True).strip()
        for size, flags in [("1024x768", ["--direct-tools"]), ("1500x950", ["--direct-tools"]), ("1500x950", [])]:
            subprocess.run(["xvfb-run", "-a", "-s", f"-screen 0 {size}x24",
                            sys.executable, __file__, binary, size, *flags], check=True)
        sys.exit(0)
    with tempfile.TemporaryDirectory() as work:
        env = dict(os.environ, XDG_RUNTIME_DIR=work)
        env.pop("WAYLAND_DISPLAY", None)
        env.pop("WAYLAND_SOCKET", None)
        with subprocess.Popen([sys.argv[1], "--mcp", "--window", "--project", "ridge.json", "--images", work, *sys.argv[3:]],
                              cwd=work, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as process:
            try:
                check(process, "1024x768" in sys.argv, Path(work), "--direct-tools" not in sys.argv)
                process.stdin.close()
                assert process.wait(timeout=5) == 0
            finally:
                if process.poll() is None:
                    process.kill()
