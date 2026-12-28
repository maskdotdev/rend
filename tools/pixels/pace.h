// Hooks for the Mac player that ./rend pace builds, the same stopwatch as platform/web/pace.mjs. Release players never
// include them. The game plays itself over the whole screen. After a warm-up every picture gives a row, and the end
// writes them to the file REND_PACE.
#import <Metal/Metal.h>
#include <libproc.h>
#include <stdatomic.h>
#include <sys/resource.h>

enum { PACE_ROWS = 1 << 17 };
static uint32_t calls, stop_at = UINT32_MAX, pace_rows;
static const bool qa_finished = false, qa_controls = true;
static bool pace_hidden, pace_replay;
static double pace_warm, pace_long, pace_first = -1, pace_last, pace_tick, pace_draw, pace_show; // Seconds.
static float pace_kept[PACE_ROWS][6], pace_card[PACE_ROWS];
static atomic_uint pace_carded;
static NSUserDefaults *const preferences = nil; // The demo has no save.

#define PACE_TIMED(sum, call) ({ const double began_ = CACurrentMediaTime(); const uint32_t status_ = call; \
    sum += CACurrentMediaTime() - began_; status_; })
#define rend_advance(...) PACE_TIMED(pace_tick, rend_advance(__VA_ARGS__))
#define rend_draw(...) PACE_TIMED(pace_draw, rend_draw(__VA_ARGS__))
#define quads_show(...) PACE_TIMED(pace_show, quads_show(__VA_ARGS__))

static _Noreturn void die(NSString *why);
static void toggle_fullscreen(void);

static void qa_start(void) {
    pace_warm = atof(getenv("REND_WARM") ?: "3");
    pace_long = atof(getenv("REND_SECONDS") ?: "20");
    if ((!demo && !watching) || rematch || !getenv("REND_PACE")) die(@"This build only measures a demo or a replay.");
    pace_replay = watching;
    quads_timed = ^(double seconds) {
        const unsigned i = atomic_load(&pace_carded);
        if (i < PACE_ROWS) { pace_card[i] = (float)(seconds * 1000); atomic_store(&pace_carded, i + 1); }
    };
}

static void qa_events(void) {
    if (fullscreen) return;
    toggle_fullscreen();
    window.level = NSScreenSaverWindowLevel; // Above the menu bar, which stays when another application is in front.
}
static void qa_input(uint32_t *keys, uint32_t *x, uint32_t *y) { (void)keys; (void)x; (void)y; }
static void qa_ticked(uint32_t keys, uint32_t x, uint32_t y) { (void)keys; (void)x; (void)y; calls++; }
static void qa_hidden(void) { pace_hidden = true; }

static void pace_finish(void) {
    struct rusage_info_v4 use;
    if (proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&use)) die(@"could not read its memory");
    FILE *f = fopen(getenv("REND_PACE"), "wx");
    if (!f) die(@"could not write the measurements");
    fprintf(f, "{\"gpu\":\"%s\",\"hidden\":%s,\"size\":[%.0f,%.0f],\"refresh\":%ld,\"footprint\":%llu,\"peak\":%llu,\"rows\":[",
        quads_card().name.UTF8String, pace_hidden ? "true" : "false", picture.drawableSize.width, picture.drawableSize.height,
        (long)window.screen.maximumFramesPerSecond, use.ri_phys_footprint, use.ri_lifetime_max_phys_footprint);
    for (uint32_t i = 0; i < pace_rows; i++) {
        const float *row = pace_kept[i];
        fprintf(f, "%s[%.3f,%.3f,%.3f,%.3f,%.0f,%.3f]", i ? "," : "", row[0], row[1], row[2], row[3], row[4], row[5]);
    }
    fputs("],\"card\":[", f);
    const unsigned carded = atomic_load(&pace_carded);
    for (unsigned i = 0; i < carded; i++) fprintf(f, "%s%.3f", i ? "," : "", pace_card[i]);
    fputc(']', f);
    // Outside the timing window. The host checks this exact prefix against the headless session.
    if (pace_replay) fprintf(f, ",\"replay\":{\"ticks\":%u,\"hash\":%u}", played, tape_hash(run, WORDS));
    fputs("}\n", f);
    if (fclose(f)) die(@"could not write the measurements");
    [NSApp terminate:nil];
}

static void qa_frame(IOSurfaceRef surface, uint32_t alpha, double work, double target) {
    (void)surface;
    (void)alpha;
    (void)work; // It leaves out the ticks of a refresh that showed nothing.
    if (pace_replay && !watching) die(@"The replay stopped before the measurement ended.");
    if (pace_first < 0) pace_first = target;
    else if (target - pace_first < pace_warm) atomic_store(&pace_carded, 0);
    else if (pace_rows < PACE_ROWS) {
        const double parts[] = {target - pace_last, pace_tick, pace_draw, MAX(0, pace_show - quads_waited), 0, quads_waited};
        for (unsigned i = 0; i < 6; i++) pace_kept[pace_rows][i] = (float)(parts[i] * 1000);
        pace_kept[pace_rows++][4] = packets[32];
    }
    pace_last = target;
    pace_tick = pace_draw = pace_show = quads_waited = 0;
    if (target - pace_first >= pace_warm + pace_long) pace_finish();
}
