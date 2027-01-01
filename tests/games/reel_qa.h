// The Mac player of a game with tape.pieces before it opens a window, with the clock stopped. Only the Mac test app includes
// this file, for tools/checks/src/reel_mac.blood, which plays the same ticks in the module of a page.
//   CASE=run     plays TICKS ticks after a shorter run, writes its first 700 to FIRST and all of it to SECOND
//   CASE=follow  follows an ordinary recording, writes it to FIRST and what came after it to SECOND
//   CASE=reload  what a reload during play leaves of the recording
//   CASE=wait    a game that waits for a press, which writes to SECOND
#undef NDEBUG
#include <assert.h>

static NSUserDefaults *const preferences = nil;
static const bool qa_controls = false, qa_finished = false;
static const uint32_t stop_at = UINT32_MAX;
static uint32_t calls;
static void qa_events(void) {}
static void qa_hidden(void) {}
static void qa_input(uint32_t *k, uint32_t *x, uint32_t *y) { (void)k; (void)x; (void)y; }
static void qa_ticked(uint32_t k, uint32_t x, uint32_t y) { (void)k; (void)x; (void)y; calls++; }
static void qa_frame(IOSurfaceRef surface, uint32_t alpha, double work, double target) { (void)surface; (void)alpha; (void)work; (void)target; }

// A missing safeguard often ends a case with an assertion, a trap or a bad address. The app then says so and ends quietly, without a
// report of a crash. No case may end with 3.
static void fell(int number) {
    char line[] = "The test app ended by signal 00.\n";
    line[sizeof line - 5] = (char)('0' + number / 10);
    line[sizeof line - 4] = (char)('0' + number % 10);
    (void)!write(STDERR_FILENO, line, sizeof line - 1);
    _exit(3);
}
__attribute__((constructor)) static void end_quietly(void) {
    const int ends[] = { SIGABRT, SIGTRAP, SIGILL, SIGBUS, SIGSEGV };
    for (size_t i = 0; i < sizeof ends / sizeof *ends; i++) signal(ends[i], fell);
}

static void tick(void);
static void reset_game(void);
static const uint32_t *recorded(size_t *bytes);
static bool reeling;
static NSMutableArray<NSData *> *reel_kept;

static void keep(const char *name) {
    size_t bytes = 0;
    const uint32_t *data = recorded(&bytes);
    assert(data && [[NSData dataWithBytes:data length:bytes] writeToFile:@(getenv(name)) atomically:YES]);
}

static bool any(void) { size_t bytes = 0; return recorded(&bytes) != NULL; }

static void swallow(void *state, const uint32_t *words, uint32_t count) { (void)state; (void)words; (void)count; }

// What a server says: something before, at and after every joint, and twice in the first tick of a piece.
static void feed(void *state) {
    const uint32_t t = recording.length, at = t % (60 * REND_REELS), word = t / 7 + 3;
    if (at < 2 || at == 77 || at == 60 * REND_REELS - 1) assert(rend_deliver(state, 16, &word, 1));
    if (!at) assert(rend_deliver(state, 17, NULL, 0));
}

static void press(void) { pace[TAPS] |= REND_PRIMARY; tick(); }

static void play(uint32_t ticks) {
    for (uint32_t end = recording.length + ticks; recording.length < end;) {
        const uint32_t before = recording.length;
        key_held[kVK_Space] = before / 37 % 2 ? REND_PRIMARY : 0;
        tick();
        assert(recording.length == before + 1 && !recording.failed);
    }
}

static void run_on(uint32_t ticks) {
    // Nothing of this run may be in the next one, neither its pieces nor the one that it was writing.
    play(700);
    reset_game();
    assert(!any());
    if (ticks <= 700) { play(ticks); keep("SECOND"); return; }
    play(700);
    keep("FIRST"); // This ends no piece.
    play(ticks - 700);
    keep("SECOND");
}

static void follow(void) {
    assert(watching);
    while (watching) tick();
    keep("FIRST");
    press(); // The end of a recording waits for one.
    play(699);
    keep("SECOND");
    reset_game(); // The next run is an own one.
    assert(reeling);
}

static void reload(void) {
    play(700);
    recording.failed = true; // As pixel_preview.h says it.
    for (unsigned i = 0; i < 700; i++) tick();
    assert(!any() && reel_kept.count == 1);
    reset_game();
    play(20);
    assert(any());
}

static void await_press(void) {
    for (unsigned i = 0; i < 5; i++) tick();
    assert(!any() && !recording.length);
    press();
    assert(recording.length == 1);
    for (unsigned i = 0; i < 9; i++) tick();
    keep("SECOND");
}

static void qa_start(void) {
    const char *what = getenv("CASE");
    // It never reaches a run loop, but it can be paused.
    display_link = [NSScreen.mainScreen displayLinkWithTarget:host selector:@selector(displayRefreshed:)];
    rend_on_send(NULL, swallow);
    if (strcmp(what, "wait")) rend_on_tick(NULL, feed);
    if (!watching) seed = 7;
    reset_game();
    if (!strcmp(what, "run")) run_on((uint32_t)atoi(getenv("TICKS")));
    else if (!strcmp(what, "follow")) follow();
    else if (!strcmp(what, "reload")) reload();
    else if (!strcmp(what, "wait")) await_press();
    else abort();
    exit(0);
}
