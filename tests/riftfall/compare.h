// A real-time comparison of the same recording in both Mac players.
// The hooks only exist in developer builds. No readback or capture while timing.
#include <libproc.h>
#include <stdatomic.h>
#include <sys/resource.h>

enum { MAX_SAMPLES = 65536 };
static uint32_t calls, stop_at, samples;
static bool qa_finished;
static const bool qa_controls = true;
static NSUserDefaults *const preferences = nil;
static double last_submit, last_target, ticking, drawing;
static struct { unsigned tick, count, mode, enemies; double gap, advance, draw, work, wait, target_gap; } rows[MAX_SAMPLES];
static struct rusage_info_v4 end_usage;
static double began_cpu, ended_cpu;
static _Noreturn void die(NSString *why);
#ifdef REND_QUADS
static atomic_uint finished;
static double gpu[MAX_SAMPLES];
#endif

// Measure the Blood entry points inside the regular display link callback.
#define TIMED(sum, call) ({ const double start_ = CACurrentMediaTime(); const uint32_t ok_ = call; \
    sum += CACurrentMediaTime() - start_; ok_; })
#define rend_advance(...) TIMED(ticking, rend_advance(__VA_ARGS__))
#define rend_draw(...) TIMED(drawing, rend_draw(__VA_ARGS__))

static double cpu_time(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &t)) die(@"Cannot read process time");
    return t.tv_sec + t.tv_nsec / 1e9;
}

static void qa_start(void) {
    const char *dir = getenv("REND_COMPARE");
    if (!watching || persistent || !dir || chdir(dir)) die(@"Expected a recording and an empty output directory");
    stop_at = replay.length;
    const pid_t owner = getppid();
    static dispatch_source_t parent;
    parent = dispatch_source_create(DISPATCH_SOURCE_TYPE_PROC, (uintptr_t)owner, DISPATCH_PROC_EXIT, dispatch_get_main_queue());
    dispatch_source_set_event_handler(parent, ^{ exit(2); });
    dispatch_activate(parent);
    if (owner == 1 || getppid() != owner) die(@"The comparison stopped");
#ifdef REND_QUADS
    // One serial Metal queue, in submission order. Include the last command buffer.
    quads_timed = ^(double seconds) {
        const unsigned i = atomic_load(&finished);
        if (i < MAX_SAMPLES) { gpu[i] = seconds; atomic_store(&finished, i + 1); }
    };
#endif
}
static void qa_events(void) {
#ifdef REND_QUADS
    // Same logical window at the resolution of the CPU surface, for the matched-size control.
    if (!calls && getenv("REND_1X")) picture.drawableSize = CGSizeMake(WIDTH, HEIGHT);
#endif
}
static void qa_input(uint32_t *keys, uint32_t *x, uint32_t *y) { (void)keys; (void)x; (void)y; }
static void qa_ticked(uint32_t keys, uint32_t x, uint32_t y) { (void)keys; (void)x; (void)y; calls++; }
static void qa_hidden(void) { if (calls > 1 && !qa_finished) die(@"The window was hidden"); }

static void finish(void) {
    CGSize size = CGSizeMake(WIDTH, HEIGHT);
#ifdef REND_QUADS
    if (atomic_load(&finished) != samples) die(@"Missing GPU timings");
    size = picture.drawableSize;
    if (getenv("REND_1X") && (size.width != WIDTH || size.height != HEIGHT)) die(@"The window size changed");
#endif
    size_t bytes = 0;
    const void *data = tape_bytes(&recording, run, &bytes);
    FILE *f = fopen("actual.rfr", "wx");
    if (!data || !f || fwrite(data, 1, bytes, f) != bytes || fclose(f)) die(@"Cannot save the replay");
    f = fopen("timings.json", "wx");
    if (!f) die(@"Cannot create output");
    fprintf(f, "{\"size\":[%.0f,%.0f],\"refresh\":%ld,\"peakBytes\":%llu,\"footprintBytes\":%llu,\"cpuSeconds\":%.6f,\"rows\":[",
        size.width, size.height, (long)window.screen.maximumFramesPerSecond,
        MAX(end_usage.ri_lifetime_max_phys_footprint, end_usage.ri_phys_footprint), end_usage.ri_phys_footprint,
        ended_cpu - began_cpu);
    for (uint32_t i = 0; i < samples; i++) {
        const __auto_type r = rows[i];
        fprintf(f, "%s[%u,%u,%.5f,%.5f,%.5f,%.5f,%.5f", i ? "," : "", r.tick, r.count, r.gap * 1000,
            r.advance * 1000, r.draw * 1000, r.work * 1000, r.wait * 1000);
#ifdef REND_QUADS
        fprintf(f, ",%.5f", gpu[i] * 1000);
#else
        fputs(",null", f);
#endif
        fprintf(f, ",%u,%u,%.5f]", r.mode, r.enemies, r.target_gap * 1000);
    }
    fputs("]}\n", f);
    if (fclose(f)) die(@"Cannot write output");
    [NSApp terminate:nil];
}

static void qa_frame(IOSurfaceRef surface, uint32_t alpha, double work, double target) {
    (void)surface; (void)alpha;
    const double submitted = CACurrentMediaTime();
    if (qa_finished) return;
    if (samples == MAX_SAMPLES) die(@"Recording too long");
    if (!samples) began_cpu = cpu_time();
    __auto_type r = &rows[samples++];
    r->tick = calls;
    r->mode = run[0]; // MODE and ALIVE in state.blood. Keep menus separate from combat.
    r->enemies = run[34];
    // The target can repeat when a menu gives way to combat. Measure what was submitted.
    r->gap = last_submit ? submitted - last_submit : 0;
    r->target_gap = last_target ? target - last_target : 0;
    last_submit = submitted;
    r->advance = ticking;
    r->draw = drawing;
    r->work = work;
#ifdef REND_QUADS
    r->count = packets[32] + packets[33];
    r->wait = quads_waited;
    quads_waited = 0;
#endif
    last_target = target;
    ticking = drawing = 0;
    if (calls < stop_at) return;
    ended_cpu = cpu_time();
    if (proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&end_usage)) die(@"Cannot read memory use");
    qa_finished = true;
    display_link.paused = YES;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 4), dispatch_get_main_queue(), ^{ finish(); });
}
