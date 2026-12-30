// Hooks for the Mac player that ./rend pace builds, the same stopwatch as platform/web/pace.mjs. Release players never
// include them. The game plays itself over the whole screen. After a warm-up every picture gives a row, and the end
// writes them to the file REND_PACE.
#import <Metal/Metal.h>
#include <libproc.h>
#include <stdatomic.h>
#include <mach/mach_time.h>
#include <sys/resource.h>
#include <sys/time.h>

enum { PACE_ROWS = 1 << 18, PACE_SAMPLES = 1 << 12 }; // Half an hour at 120 Hz, and a sample a second.
static uint32_t calls, stop_at = UINT32_MAX, pace_rows;
static const bool qa_finished = false, qa_controls = true;
static bool pace_hidden, pace_replay;
static double pace_warm, pace_long, pace_first = -1, pace_last, pace_tick, pace_draw, pace_show; // Seconds.
static float pace_kept[PACE_ROWS][12];
static uint8_t pace_limit[PACE_ROWS]; // Per submission. Compress changes only after the measurement.
static unsigned pace_draws, pace_sent, pace_masked, pace_panels;
static double pace_arrived, pace_refresh[PACE_ROWS], pace_submitted[PACE_ROWS];
static _Atomic double pace_seen[PACE_ROWS], pace_card[PACE_ROWS];
static uint32_t pace_ticks, pace_before; // Ticks up to the last picture and up to the first row.
static double pace_opened, pace_measured; // When the process began and the first row did.
static double pace_sample[PACE_SAMPLES][5];
static unsigned pace_samples;
static NSUserDefaults *const preferences = nil; // The demo has no save.

#define PACE_TIMED(sum, call) ({ const double began_ = CACurrentMediaTime(); const uint32_t status_ = call; \
    sum += CACurrentMediaTime() - began_; status_; })
// Keep the arrival time already read by the scheduler. A deferred submission still belongs
// to the same refresh. A newer refresh supersedes the pending submission.
#define quads_deadline(stamp, target, arrived, first) quads_deadline(stamp, target, (pace_arrived = (arrived)), first)
#define rend_advance(...) PACE_TIMED(pace_tick, rend_advance(__VA_ARGS__))
#define rend_draw(...) (++pace_draws, PACE_TIMED(pace_draw, rend_draw(__VA_ARGS__)))
#define quads_show(...) PACE_TIMED(pace_show, quads_show(__VA_ARGS__))

static _Noreturn void die(NSString *why);
static void toggle_fullscreen(void);

// Each submission has its own slot, including warm-up. Neither callback can be confused with one for a later image.
// Read what has arrived at the end of the run without making the game wait for either callback.
static void pace_watch(id<MTLCommandBuffer> work, id<CAMetalDrawable> next) {
    if (pace_sent == PACE_ROWS) die(@"Too many pictures for this measurement.");
    const unsigned i = pace_sent++;
    [work addCompletedHandler:^(id<MTLCommandBuffer> finished) {
        pace_card[i] = (finished.GPUEndTime - finished.GPUStartTime) * 1000;
    }];
    [next addPresentedHandler:^(id<MTLDrawable> seen) {
        pace_seen[i] = seen.presentedTime > 0 ? seen.presentedTime : -1;
    }];
    pace_refresh[i] = pace_arrived;
    pace_submitted[i] = CACurrentMediaTime();
}

static struct rusage_info_v6 pace_use(void) {
    struct rusage_info_v6 use;
    if (proc_pid_rusage(getpid(), RUSAGE_INFO_V6, (rusage_info_t *)&use)) die(@"could not read its own use");
    return use;
}

// Once a second: time, processor time, memory, energy as the system bills it to this process, and thermal state.
static void pace_look(double target) {
    if (pace_samples == PACE_SAMPLES || (pace_samples && target - pace_measured < pace_samples)) return;
    static mach_timebase_info_data_t base;
    if (!base.denom) mach_timebase_info(&base);
    const struct rusage_info_v6 use = pace_use();
    double *sample = pace_sample[pace_samples++];
    sample[0] = (target - pace_measured) * 1000;
    sample[1] = (double)(use.ri_user_time + use.ri_system_time) * base.numer / base.denom / 1e6;
    sample[2] = (double)use.ri_phys_footprint;
    sample[3] = (double)use.ri_energy_nj / 1e6;
    sample[4] = NSProcessInfo.processInfo.thermalState;
}

static void qa_start(void) {
    struct proc_bsdinfo self;
    if (proc_pidinfo(getpid(), PROC_PIDTBSDINFO, 0, &self, sizeof self) != sizeof self) die(@"could not read when it began");
    struct timeval wall;
    gettimeofday(&wall, NULL);
    pace_opened = CACurrentMediaTime() - ((double)wall.tv_sec - (double)self.pbi_start_tvsec + ((double)wall.tv_usec - (double)self.pbi_start_tvusec) / 1e6);
    pace_warm = atof(getenv("REND_WARM") ?: "3");
    pace_long = atof(getenv("REND_SECONDS") ?: "20");
    if ((!demo && !watching) || rematch || !getenv("REND_PACE")) die(@"This build only measures a demo or a replay.");
    pace_replay = watching;
    quads_watch = pace_watch;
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
    const struct rusage_info_v6 use = pace_use();
    FILE *f = fopen(getenv("REND_PACE"), "wx");
    if (!f) die(@"could not write the measurements");
    fprintf(f, "{\"gpu\":\"%s\",\"hidden\":%s,\"size\":[%.0f,%.0f],\"refresh\":%ld,\"surfaceLimit\":%lu,\"footprint\":%llu,\"peak\":%llu,\"rows\":[",
        quads_card().name.UTF8String, pace_hidden ? "true" : "false", picture.drawableSize.width, picture.drawableSize.height,
        (long)window.screen.maximumFramesPerSecond, (unsigned long)picture.maximumDrawableCount, use.ri_phys_footprint, use.ri_lifetime_max_phys_footprint);
    for (uint32_t i = 0; i < pace_rows; i++) {
        const float *row = pace_kept[i];
        fprintf(f, "%s[%.3f,%.3f,%.3f,%.3f,%.0f,%.3f,%.3f,%.3f,%.0f,%.0f,%.0f,%.0f]", i ? "," : "",
            row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[8], row[9], row[10], row[11]);
    }
    fputs("],\"surfaceChanges\":[", f);
    for (uint32_t i = 0; i < pace_rows; i++) {
        if (!i || pace_limit[i] != pace_limit[i - 1])
            fprintf(f, "%s[%u,%u]", i ? "," : "", i, (unsigned)pace_limit[i]);
    }
    fputs("],\"samples\":[", f);
    for (unsigned i = 0; i < pace_samples; i++) {
        const double *sample = pace_sample[i];
        fprintf(f, "%s[%.0f,%.1f,%.0f,%.1f,%.0f]", i ? "," : "", sample[0], sample[1], sample[2], sample[3], sample[4]);
    }
    fprintf(f, "],\"ticks\":%u", pace_ticks - pace_before);
    for (unsigned i = 0; i < pace_sent; i++) {
        const double seen = pace_seen[i];
        if (seen <= 0) continue;
        fprintf(f, ",\"startup\":{\"firstPicture\":%.1f,\"clock\":\"process start to the first presentation\"}", (seen - pace_opened) * 1000);
        break;
    }
    const unsigned first = pace_sent - pace_rows;
    const double origin = pace_submitted[first];
    fprintf(f, ",\"mask\":{\"pictures\":%u,\"panels\":%u},\"receipts\":[", pace_masked, pace_panels);
    for (unsigned i = first; i < pace_sent; ++i) {
        const double seen = pace_seen[i];
        fprintf(f, "%s[%.3f,", i == first ? "" : ",", (pace_submitted[i] - origin) * 1000);
        if (seen > 0) fprintf(f, "%.3f", (seen - origin) * 1000);
        else fputs(seen < 0 ? "-1" : "null", f);
        fprintf(f, ",%.3f]", (pace_refresh[i] - origin) * 1000);
    }
    fputs("],\"card\":[", f);
    bool comma = false;
    for (unsigned i = first; i < pace_sent; ++i) {
        const double card = pace_card[i];
        if (card > 0) { fprintf(f, "%s%.3f", comma ? "," : "", card); comma = true; }
    }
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
    else if (target - pace_first >= pace_warm && pace_rows < PACE_ROWS) {
        // Sample after submission, before the player asks for the next surface.
        pace_limit[pace_rows] = (uint8_t)picture.maximumDrawableCount;
        if (!pace_rows) { pace_before = pace_ticks; pace_measured = pace_last; }
        pace_look(target);
        float *row = pace_kept[pace_rows++];
        const double parts[] = {target - pace_last, pace_tick, pace_draw, MAX(0, pace_show), 0, quads_waited,
            quads_delays.list, quads_delays.longest};
        for (unsigned i = 0; i < 8; i++) row[i] = (float)(parts[i] * 1000);
        row[4] = packets[32];
        row[8] = quads_delays.list_misses;
        row[9] = quads_delays.picture_misses;
        row[10] = pace_draws - 1;
        row[11] = quads_delays.resumed;
        // Count only the lists in this measurement, once per submission even after a retry.
        pace_masked += quads_masked != 0;
        pace_panels += quads_masked;
    }
    pace_last = target;
    pace_ticks = calls;
    pace_tick = pace_draw = pace_show = quads_waited = 0;
    quads_delays = (QuadDelays){0};
    pace_draws = 0;
    if (target - pace_first >= pace_warm + pace_long) pace_finish();
}
