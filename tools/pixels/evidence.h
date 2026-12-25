// Hooks for the developer Mac player that evidence.mjs builds. Release players never include them.
// They stop at the end of a recording and keep a bounded number of the surfaces the window showed,
// then the tape the player recorded. Nothing here reads the game's state.
enum {
    CAPTURE_GAP = 45,             // Inputs between captured surfaces, at least.
    CAPTURE_LIMIT = 32,           // Surfaces. Large pictures get fewer.
    CAPTURE_BYTES = 64 * 1024 * 1024
};

static uint32_t calls, stop_at, qa_next_capture;
static bool qa_finished;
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

static void qa_start(void) {
    static dispatch_source_t parent;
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
    (void)work; (void)target;
    const bool done = calls >= stop_at;
    if (qa_finished || (!done && calls < qa_next_capture)) return;
    // The first and last surfaces, and as many evenly spaced ones as the limit leaves.
    const uint32_t limit = MIN(CAPTURE_LIMIT, MAX(3, CAPTURE_BYTES / (PIXELS * 4)));
    qa_next_capture = calls + MAX(CAPTURE_GAP, stop_at / (limit - 2) + 1);
    char name[40];
    snprintf(name, sizeof name, "%u-%u.bgra", calls, alpha);
    if (IOSurfaceLock(surface, kIOSurfaceLockReadOnly, NULL)) qa_fail("could not lock a surface");
    qa_write(name, IOSurfaceGetBaseAddress(surface), PIXELS * 4);
    IOSurfaceUnlock(surface, kIOSurfaceLockReadOnly, NULL);
    if (!done) return;
    qa_finished = true;
    size_t bytes;
    const void *tape = tape_bytes(&recording, run, &bytes);
    qa_write("recording." REND_TAPE_EXTENSION, tape, bytes);
    dispatch_async(dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });
}
