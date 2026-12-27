// Hooks for the developer Mac player that evidence.mjs builds. Release players never include them.
// They stop at the end of a recording and keep a bounded number of the surfaces the window showed,
// then the tape the player recorded. Nothing here reads the game's state.
// REND_MEASURE=SECONDS also leaves the finished game running that long, then writes measured.json.
#include <libproc.h>
#include <sys/resource.h>

enum {
    CAPTURE_GAP = 45,             // Inputs between captured surfaces, at least.
    CAPTURE_LIMIT = 32,           // Surfaces. Large pictures get fewer.
    CAPTURE_BYTES = 64 * 1024 * 1024
};

static uint32_t calls, stop_at, qa_next_capture;
static bool qa_finished, qa_resting;
static double qa_rest = -1, qa_began, qa_ended, qa_work, qa_slowest; // Seconds. Negative rest measures nothing.
static uint32_t qa_frames;
static NSUserDefaults *const preferences = nil; // A replay has no save.

static _Noreturn void qa_fail(const char *why) {
    fprintf(stderr, "%s: %s after input %u\n", REND_NAME, why, calls);
    exit(2);
}

// A test can add a header that defines qa_events, called before each tick, to act in the window.
#ifdef QA_EVENTS
static const bool qa_controls = true;
static void qa_events(void);
#else
static const bool qa_controls = false;
static void qa_events(void) {}
#endif

static void qa_write(const char *file, const void *data, size_t bytes) {
    FILE *f = fopen(file, "wx");
    if (!f || !data || fwrite(data, 1, bytes, f) != bytes || fclose(f)) qa_fail("could not write evidence");
}

// Memory as the system charges it to this process, and the submissions up to the end of the recording.
static void qa_measure(void) {
    struct rusage_info_v4 use;
    if (proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&use)) qa_fail("could not read its memory");
    size_t held = 0;
    for (unsigned i = 0; i < surface_count; i++) held += IOSurfaceGetAllocSize(surfaces[i]);
    char text[400];
    // A current reading can be a page or two above the lifetime counter.
    const int n = snprintf(text, sizeof text, "{\"inputs\":%u,\"frames\":%u,\"seconds\":%.3f,"
        "\"workMs\":{\"mean\":%.3f,\"max\":%.3f},\"peakBytes\":%llu,\"restSeconds\":%.1f,\"restingBytes\":%llu,"
        "\"surfaces\":%u,\"surfaceBytes\":%zu}\n", stop_at, qa_frames, qa_ended - qa_began,
        qa_work * 1000 / qa_frames, qa_slowest * 1000, MAX(use.ri_lifetime_max_phys_footprint, use.ri_phys_footprint),
        qa_rest, use.ri_phys_footprint, surface_count, held);
    if (n < 0 || (size_t)n >= sizeof text) qa_fail("could not describe its memory");
    qa_write("measured.json", text, (size_t)n);
}

static void qa_start(void) {
    static dispatch_source_t parent;
    const char *measure = getenv("REND_MEASURE");
    if (measure) qa_rest = atof(measure);
    const pid_t owner = getppid();
    const char *dir = getenv("REND_PROOF");
    if (!watching || persistent || !dir || chdir(dir)) qa_fail("needs a replay and a folder");
    stop_at = replay.length;
    // The window must not outlive the command that opened it, even if that was killed.
    parent = dispatch_source_create(DISPATCH_SOURCE_TYPE_PROC, (uintptr_t)owner, DISPATCH_PROC_EXIT,
                                    dispatch_get_main_queue());
    dispatch_source_set_event_handler(parent, ^{ exit(2); });
    dispatch_activate(parent);
    if (owner == 1 || getppid() != owner) qa_fail("lost the command that opened it"); // Killed during the launch.
}

static void qa_input(uint32_t *keys, uint32_t *x, uint32_t *y) { (void)keys; (void)x; (void)y; }
static void qa_ticked(uint32_t keys, uint32_t x, uint32_t y) { (void)keys; (void)x; (void)y; calls++; }

// A hidden window has no display link and drops held keys, so the run cannot finish.
static void qa_hidden(void) {
    if (calls > 1 && !qa_finished) qa_fail("the window was hidden");
}

static void qa_frame(IOSurfaceRef surface, uint32_t alpha, double work, double target) {
    (void)surface;
    (void)target;
    if (qa_finished || qa_resting) return;
    const bool done = calls >= stop_at;
    qa_ended = CACurrentMediaTime();
    if (!qa_frames++) qa_began = qa_ended;
    qa_work += work;
    qa_slowest = MAX(qa_slowest, work);
    if (!done && calls < qa_next_capture) return;
    // The first and last surfaces, and as many evenly spaced ones as the limit leaves.
    const uint32_t limit = MIN(CAPTURE_LIMIT, MAX(3, CAPTURE_BYTES / (PIXELS * 4)));
    qa_next_capture = calls + MAX(CAPTURE_GAP, stop_at / (limit - 2) + 1);
    char name[40];
    snprintf(name, sizeof name, "%u-%u.bgra", calls, alpha);
    static uint32_t pixels[PIXELS];
    if (!read_front(pixels)) qa_fail("could not read the picture");
    qa_write(name, pixels, PIXELS * 4);
#ifdef REND_PACKED
    snprintf(name, sizeof name, "%u-%u.packets", calls, alpha);
#ifdef REND_QUADS
    qa_write(name, packets, (40 + (packets[32] + packets[33]) * 8 + packets[38] * 4) * sizeof *packets);
#else
    qa_write(name, packets, (40 + packets[32] * 12) * sizeof *packets);
#endif
#endif
    if (!done) return;
    size_t bytes;
    const void *tape = tape_bytes(&recording, run, &bytes);
    qa_write("recording." REND_TAPE_EXTENSION, tape, bytes);
    const uint32_t end = stop_at;
    if (qa_rest > 0) { // Play on as the player would, so the rest is the host's own.
        qa_resting = true;
        stop_at = UINT32_MAX;
    } else qa_finished = true;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(MAX(qa_rest, 0) * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        stop_at = end;
        qa_finished = true;
        if (qa_rest >= 0) qa_measure();
        [NSApp terminate:nil];
    });
}
