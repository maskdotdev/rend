"""Sample one installed Android release throughout play on a dedicated Rend emulator.

Run after tests/android/Export.java. Repeated taps change the game's saved progress.
Only measure the release APK, with no debug tools or instrumentation inside the player.
"""
import argparse
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import time
from pathlib import Path

TAPS = {"sunskip": [(800, 360)], "wispwake": [(620, 386), (980, 386)]}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def usage(text, game):
    process = re.search(r"MEMINFO in pid (\d+) \[([^\]]+)]", text)
    require(process and process[2] == game, f"cannot identify {game} in dumpsys meminfo")
    totals = re.search(r"TOTAL PSS:\s+(\d+)\s+TOTAL RSS:\s+(\d+)\s+TOTAL SWAP PSS:\s+(\d+)", text)
    require(totals, "need an Android version that reports total PSS, RSS and swap PSS")
    return process[1], dict(zip(("pssKiB", "rssKiB", "swapPssKiB"), map(int, totals.groups())))


def measure(serial, apk, seconds):
    require(re.fullmatch(r"emulator-\d+", serial), "choose a dedicated Android emulator")
    require(1 <= seconds <= 86400, "--seconds must be between 1 and 86400")
    game = apk.stem.lower()
    require(game in TAPS and apk.suffix == ".apk", "use an exported Sunskip.apk or Wispwake.apk")
    app = "org.rend." + game
    sha = hashlib.sha256(apk.read_bytes()).hexdigest()
    receipt = json.loads(apk.with_name("receipt.json").read_bytes())
    require(sha == receipt["sha256"] and receipt["id"] == app, "APK and receipt disagree")
    sdk = os.getenv("ANDROID_HOME")
    tool = Path(sdk) / "platform-tools/adb" if sdk else "adb"

    def adb(*args):
        return subprocess.check_output([tool, "-s", serial, *args], text=True, timeout=30).strip()

    def shell(line):
        return adb("shell", line)

    require(adb("emu", "avd", "name").startswith("RendM6"), "use a RendM6 test AVD")
    require("1" in shell("getprop ro.boot.qemu; getprop ro.kernel.qemu").splitlines(), "need an emulator")
    path = shell(f"pm path {app}")
    require(path.startswith("package:") and "\n" not in path, f"install the single APK for {app} first")
    installed = shell("sha256sum " + shlex.quote(path[8:]))
    require(installed.split()[:1] == [sha], "installed APK differs from the download")
    require(shell("wm size").endswith("720x1600"), "set wm size 720x1600 before running")
    android = shell("getprop ro.build.version.sdk")
    shell("input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard")
    launch = shell(f"am start -W -n {app}/org.rend.game.MainActivity")
    require("Status: ok" in launch, f"could not start {app}")
    time.sleep(3)

    def check_focus():
        focus = shell("dumpsys window | grep 'mCurrentFocus='")
        require(app + "/" in focus, f"{app} lost focus")

    # Compare the same live process throughout. A restart could hide growth.
    def sample():
        check_focus()
        process, values = usage(shell(f"dumpsys meminfo {app}"), app)
        at = round(time.monotonic() - start, 3)
        print(f"{at:8.2f} s   PSS {values['pssKiB']} KiB   RSS {values['rssKiB']} KiB", file=sys.stderr, flush=True)
        samples.append({"elapsedSeconds": at, **values})
        return process

    samples = []
    taps = TAPS[game]
    count = 0
    start = time.monotonic()
    pid = sample()
    due = min(seconds, 30)
    while True:
        now = time.monotonic() - start
        if now >= due:
            require(sample() == pid, f"{app} restarted")
            if due == seconds:
                break
            due = min(seconds, due + 30)
        else:
            check_focus()
            x, y = taps[count % len(taps)]
            shell(f"input tap {x} {y}")
            count += 1
            # Slow adb calls must not trigger a burst of delayed inputs.
            wake = start + min(now + .8, due)
            time.sleep(max(0, wake - time.monotonic()))
    require(count, "the run was too short to send input")
    return {"format": "rend.android-memory.1", "id": app, "version": receipt["version"], "sha256": sha,
            "emulatorApi": android, "seconds": seconds, "tapCount": count, "tapPattern": taps,
            "samples": samples, "note": "Absolute process memory on a virtual device. GPU memory can be outside the process."}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("serial")
    parser.add_argument("apk", type=Path)
    parser.add_argument("--seconds", type=int, default=1200)
    args = parser.parse_args()
    try:
        print(json.dumps(measure(args.serial, args.apk, args.seconds), indent=2))
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        sys.exit(f"Android memory check failed. {error}")
