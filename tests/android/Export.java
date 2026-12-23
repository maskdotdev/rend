import java.awt.image.BufferedImage;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipFile;
import javax.imageio.ImageIO;

/**
 * Plays the exported Android games, then updates both and checks that each goes on where it was.
 *   "$JAVA_HOME/bin/java" -Djava.awt.headless=true tests/android/Export.java emulator-5590 ROOT EVIDENCE
 * The emulator is new, booted, 1600 by 720 and has an AVD name beginning with RendM6. ROOT is the --out
 * folder of ./rend export with versions 1 and 2 of sunskip and wispwake. EVIDENCE, new or empty, gets
 * every screenshot and the package records. The games stay installed, so each run needs a new AVD.
 *
 * A release build keeps its save private. Progress is read off the screen, by finding art from the APK.
 */
public final class Export {
    static final int WIDTH = 1600, HEIGHT = 720, LEFT = 160; // The stage is 1280 by 720 in the middle.
    static final int WHITE = 0xffffff, CREAM = 0xfff3d2, DUSK = 0xa9a2d8;
    static final int WAIT = 90; // Seconds. One screenshot can take several on a busy computer.
    static final String UNKNOWN = "no known screen";

    static String serial;
    static Path root, evidence;
    static int shots;

    record Shot(Path file, BufferedImage image, String seen) {}

    final String title, name, id;
    final int zoom; // Stage pixels per atlas pixel.
    BufferedImage atlas, screen;
    String installed; // When version 1 was.

    Export(String title, int zoom) {
        this.title = title;
        this.zoom = zoom;
        name = title.toLowerCase(Locale.ROOT);
        id = "org.rend." + name;
    }

    public static void main(String[] args) throws Exception {
        if (args.length != 3) {
            System.err.println("Usage  java -Djava.awt.headless=true tests/android/Export.java emulator-PORT ROOT EVIDENCE");
            System.exit(2);
        }
        Export sunskip = new Export("Sunskip", 3), wispwake = new Export("Wispwake", 1);
        try {
            prepare(args, List.of(sunskip, wispwake));
            sunskip.playSunskip();
            wispwake.playWispwake();
            System.out.println("Both games played, resumed, reopened and went on after the update. Evidence: " + evidence);
        } catch (IOException e) {
            System.err.println("tests/android/Export: " + e.getMessage());
            System.exit(1);
        }
    }

    /** Changes nothing on the emulator. */
    static void prepare(String[] args, List<Export> games) throws Exception {
        serial = args[0];
        if (!serial.matches("emulator-\\d+")) throw new IOException("'" + serial + "' is not an emulator such as emulator-5590");
        root = Path.of(args[1]).toAbsolutePath().normalize();
        for (Export game : games) for (int version : new int[] {1, 2}) game.apk(version);

        String avd = adb(30, null, "emu", "avd", "name").lines().findFirst().orElse("").trim();
        if (!avd.startsWith("RendM6")) throw new IOException(serial + " runs '" + avd + "', not an AVD whose name begins with RendM6");
        if (!shell("getprop ro.boot.qemu; getprop ro.kernel.qemu").contains("1")) throw new IOException(serial + " is not an emulator");
        if (!shell("getprop sys.boot_completed").equals("1")) throw new IOException(serial + " has not finished booting");
        for (Export game : games) { // -u also lists a removed app whose data was kept.
            if (shell("pm list packages -u " + game.id).lines().anyMatch(("package:" + game.id)::equals)) {
                throw new IOException(game.id + " is already installed. Create a new RendM6 AVD for each run.");
            }
        }
        evidence = Path.of(args[2]).toAbsolutePath().normalize();
        Files.createDirectories(evidence);
        try (var files = Files.list(evidence)) {
            if (files.findAny().isPresent()) throw new IOException(evidence + " is not empty");
        }
    }

    void playSunskip() throws Exception {
        install(1);
        open("title, score 0, best 0");
        startRun("0");
        // Nobody jumps, so the first crab ends the run.
        String over = await("the end of the run", s -> s.startsWith("over")).seen;
        // A jump about 1.95 to 2.2 s into a run clears that crab. Each input command takes its own time
        // to start, so try several waits. One shell runs both taps, which keeps adb out of the timing.
        for (String wait : List.of("2.0", "1.8", "1.6", "1.4", "1.2", "1.0")) {
            if (!over.endsWith("best 0")) break;
            shell(tap(480, 270) + "; sleep " + wait + "; " + tap(480, 270));
            over = await("the end of a timed run", s -> s.startsWith("over")).seen;
        }
        reopenAndUpdate(over);
        startRun(over.substring(over.lastIndexOf(' ') + 1));
        if (over.endsWith("best 0")) System.out.println("No timed jump cleared a crab, so no best score above 0 was tested.");
    }

    /** Without a jump a run lasts 2.3 seconds. If the screenshots missed all of it, starts another. */
    void startRun(String best) throws Exception {
        String playing = "playing, score 0, best " + best;
        for (int i = 0; i < 5; i++) {
            shell(tap(480, 270));
            Thread.sleep(300); // Lets the end of the last run leave the screen.
            if (await(playing, s -> s.equals(playing) || s.startsWith("over")).seen.equals(playing)) return;
        }
        throw new IOException("Five runs ended before a screenshot showed '" + playing + "'. The emulator is too slow.");
    }

    void playWispwake() throws Exception {
        install(1);
        open("score 000000, streak 0");
        String last = "";
        for (int i = 1; i <= 5; i++) last = hit("ADDAD".charAt(i - 1), i); // The first tune.
        reopenAndUpdate(last);
        hit('D', 6); // The second tune begins with the coral fox.
    }

    String hit(char spirit, int streak) throws Exception {
        shell(tap(spirit == 'A' ? 345 : 615, 290));
        String expected = String.format(Locale.ROOT, "score %06d, streak %d", streak * 100, streak);
        return await(expected, expected::equals).seen;
    }

    /** Returns to the running game, then to one that was ended, then to the new version. */
    void reopenAndUpdate(String state) throws Exception {
        String process = shell("pidof " + id + " || true");
        home();
        open(state);
        if (process.isEmpty() || !shell("pidof " + id + " || true").equals(process)) {
            throw new IOException(title + " did not keep running in the background");
        }
        home();
        String left = shell("am force-stop " + id + "; sleep 1; pidof " + id + " || true");
        if (!left.isEmpty()) throw new IOException(title + " did not stop");
        open(state);
        home();
        install(2);
        open(state);
    }

    /** Opens the game and waits for `state`, twice. The first picture may be Android's still of the last visit. */
    void open(String state) throws Exception {
        shell("input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard"); // Neither does anything on a screen in use.
        String started = shell("am start -n " + id + "/org.rend.game.MainActivity");
        if (started.contains("Error")) throw new IOException(title + " did not start. " + started);
        Shot first = await(state, state::equals);
        Thread.sleep(3000); // Android's full-screen hint also arrives late, and would take the next tap.
        Shot now = await(state, state::equals);
        if (Arrays.equals(pixels(first), pixels(now))) throw new IOException(title + " is not moving. See " + now.file);
    }

    void home() throws Exception {
        shell("input keyevent KEYCODE_HOME");
        long start = System.nanoTime();
        for (String front = front(); front.isEmpty() || front.startsWith(id); front = front()) {
            if (seconds(start) > WAIT) throw new IOException(title + " did not go into the background");
            Thread.sleep(200);
        }
        shoot("home");
        Thread.sleep(2000); // The player saves as it leaves. A release build gives no sign when it has.
    }

    void install(int version) throws Exception {
        String apk = apk(version).toString();
        if (version == 1) adb(300, null, "install", apk);
        else adb(300, null, "install", "-r", apk);
        String proof = shell("dumpsys package " + id);
        Files.writeString(evidence.resolve(name + "-v" + version + "-package.txt"), proof + "\n");
        String code = find(proof, "versionCode=(\\d+)"), first = find(proof, "firstInstallTime=(.+)");
        if (!code.equals("" + version)) throw new IOException(id + " has version '" + code + "' after installing " + version);
        if (installed == null) installed = first;
        if (first.isEmpty() || !first.equals(installed)) throw new IOException(id + " was installed anew, not updated");
        try (ZipFile zip = new ZipFile(apk); InputStream art = zip.getInputStream(zip.getEntry("assets/game/atlas.png"))) {
            atlas = ImageIO.read(art);
        }
        System.out.println(title + " has version " + version + ", first installed " + first);
    }

    /** The APK, if it is still the one its receipt describes. */
    Path apk(int version) throws Exception {
        Path folder = root.resolve(name + "/v" + version + "/android-arm64"), apk = folder.resolve(title + ".apk");
        if (!Files.isRegularFile(apk)) throw new IOException("there is no " + apk);
        String hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(apk)));
        if (!Files.readString(folder.resolve("receipt.json")).contains(hash)) throw new IOException(apk + " differs from its receipt");
        return apk;
    }

    Shot await(String what, Predicate<String> test) throws Exception {
        long start = System.nanoTime();
        while (true) {
            Shot shot = shoot(what);
            if (test.test(shot.seen)) return shot;
            if (seconds(start) > WAIT) {
                throw new IOException(title + " did not show '" + what + "' in " + WAIT + " s. " + shot.file + " shows '" + shot.seen +
                    "'. The display is " + find(shell("dumpsys power"), "mWakefulness=(\\w+)") + " and the front window is '" + front() + "'.");
            }
            if (shot.seen.equals(UNKNOWN)) closeHint();
            Thread.sleep(200);
        }
    }

    Shot shoot(String what) throws Exception {
        Path file = evidence.resolve(String.format("%03d-%s-%s.png", ++shots, name, what.replaceAll("[^a-z0-9]+", "-")));
        adb(60, file, "exec-out", "screencap -p 2>/dev/null");
        screen = ImageIO.read(file.toFile());
        String seen = screen == null ? "no screenshot"
            : screen.getWidth() != WIDTH || screen.getHeight() != HEIGHT ? "a screen of " + screen.getWidth() + " by " + screen.getHeight()
            : name.equals("sunskip") ? readSunskip() : readWispwake();
        System.out.println(file.getFileName() + " shows " + seen);
        return new Shot(file, screen, seen);
    }

    /** The first full-screen app on a new Android gets a hint over it. Closes that as a player would. */
    static void closeHint() throws Exception {
        if (!shell("dumpsys window").contains(" ImmersiveModeConfirmation}")) return;
        String file = "/data/local/tmp/rend-window.xml";
        String windows = shell("uiautomator dump --windows " + file + " >/dev/null && cat " + file + "; rm -f " + file);
        Matcher button = Pattern.compile("resource-id=\"[^\"]*:id/ok\"[^>]* bounds=\"\\[(\\d+),(\\d+)]\\[(\\d+),(\\d+)]\"").matcher(windows);
        if (!button.find()) return;
        int[] edge = new int[4];
        for (int i = 0; i < 4; i++) edge[i] = Integer.parseInt(button.group(i + 1));
        shell("input tap " + (edge[0] + edge[2]) / 2 + " " + (edge[1] + edge[3]) / 2);
        System.out.println("Closed Android's full-screen hint.");
    }

    // Reading the screen. Places are in atlas-sized pixels: 320 by 180 for Sunskip, 960 by 540 for Wispwake.

    /** Places and art are from draw() in examples/sunskip/src/sunskip.blood. */
    String readSunskip() {
        String phase = shown(0, 208, 192, 40, 64, 23, WHITE) > 0 && prompt(56) ? "title"
            : shown(320, 116, 156, 24, 82, 46, WHITE) > 0 && prompt(76) ? "over"
            : prompt(96) ? "playing" : null; // Until the first point.
        if (phase == null) return UNKNOWN;
        return phase + ", score " + number(320, 152, 9, 12, 52, 6, 9, WHITE) + ", best " + number(320, 152, 9, 12, 258, 6, 9, WHITE);
    }

    boolean prompt(int y) { return shown(320, y, 156, 20, 82, 74, WHITE) > 0 || shown(320, y, 156, 20, 82, 75, WHITE) > 0; }

    /** Places and colors are from draw_score() in examples/wispwake/src/hud.blood. */
    String readWispwake() {
        // draw_letter starts one pixel before the pen, at x - scale.
        String score = number(256, 344, 16, 24, 71, 47, 14, CREAM); // Gold just after a hit.
        String streak = number(256, 344, 16, 24, 209, 36, 14, CREAM);
        if (streak.isEmpty()) streak = number(256, 344, 16, 24, 209, 36, 14, DUSK); // No streak.
        return score.isEmpty() && streak.isEmpty() ? UNKNOWN : "score " + score + ", streak " + streak;
    }

    /** Reads digits `step` apart. The atlas has 0 at (x, y) and the others to its right. */
    String number(int x, int y, int w, int h, int left, int top, int step, int tint) {
        String digits = "";
        while (digits.length() < 6) {
            int best = -1, most = 0;
            for (int d = 0; d < 10; d++) {
                // One digit's strokes can all be in another's. The digit on screen explains the most pixels.
                int pixels = shown(x + d * w, y, w, h, left + digits.length() * step, top, tint);
                if (pixels > most) {
                    most = pixels;
                    best = d;
                }
            }
            if (best < 0) break;
            digits += best;
        }
        return digits;
    }

    /** How many opaque pixels this art has if it is on screen at (left, top), or 0 if it is not. */
    int shown(int x, int y, int w, int h, int left, int top, int tint) {
        int opaque = 0, wrong = 0;
        for (int j = 0; j < h; j++) {
            for (int i = 0; i < w; i++) {
                int art = atlas.getRGB(x + i, y + j);
                if (art >>> 24 != 255) continue;
                opaque++;
                // The middle of this pixel on screen, where the stage is 4/3 of its logical size.
                int color = screen.getRGB(LEFT + (2 * (left + i) + 1) * zoom * 2 / 3, (2 * (top + j) + 1) * zoom * 2 / 3);
                for (int shift = 0; shift < 24; shift += 8) {
                    int expected = (art >> shift & 255) * (tint >> shift & 255) / 255;
                    if (Math.abs(expected - (color >> shift & 255)) <= 16) continue;
                    wrong++;
                    break;
                }
            }
        }
        return wrong * 200 > opaque ? 0 : opaque;
    }

    static int[] pixels(Shot shot) { return shot.image.getRGB(0, 0, WIDTH, HEIGHT, null, 0, WIDTH); }

    // adb

    /** The command that taps a place on the 960 by 540 stage. */
    static String tap(int x, int y) { return "input tap " + (LEFT + x * 4 / 3) + " " + y * 4 / 3; }

    static String front() throws Exception { return find(shell("dumpsys window"), "mCurrentFocus=Window\\{\\S+ u\\d+ ([^}]+)}"); }

    static String shell(String command) throws Exception { return adb(60, null, "shell", command); }

    /** Runs adb on this emulator only. Returns what it prints, unless that goes to the file `out`. */
    static String adb(int limit, Path out, String... args) throws Exception {
        String sdk = System.getenv("ANDROID_HOME"), line = "adb " + String.join(" ", args);
        if (sdk == null || sdk.isEmpty()) sdk = System.getenv("ANDROID_SDK_ROOT");
        List<String> command = new ArrayList<>(List.of(sdk == null || sdk.isEmpty() ? "adb" : sdk + "/platform-tools/adb", "-s", serial));
        command.addAll(List.of(args));
        Path file = out != null ? out : Files.createTempFile("rend-adb-", ".txt");
        try {
            Process process = new ProcessBuilder(command).redirectErrorStream(true).redirectOutput(file.toFile()).start();
            process.getOutputStream().close();
            if (!process.waitFor(limit, TimeUnit.SECONDS)) {
                process.destroyForcibly();
                throw new IOException(line + " did not finish in " + limit + " s");
            }
            if (out != null && process.exitValue() == 0) return "";
            String text = new String(Files.readAllBytes(file), StandardCharsets.UTF_8).trim();
            if (process.exitValue() != 0) throw new IOException(line + " failed. " + text);
            return text;
        } finally {
            if (out == null) Files.delete(file);
        }
    }

    static long seconds(long start) { return (System.nanoTime() - start) / 1_000_000_000; }

    static String find(String text, String pattern) {
        Matcher match = Pattern.compile(pattern).matcher(text);
        return match.find() ? match.group(1).trim() : "";
    }
}
