// The real Mac player before it opens a window, with the clock stopped so each press and delivery has a known tick. What
// messages.c does for the SDL player. Only the Mac test app includes this file.
//   CASE=play     follows a recording, plays on and writes both recordings, the first to FIRST and the second to SECOND
//   CASE=limits   fills a recording with ticks and with messages. Play goes on.
//   CASE=load     WORDS words for each of TICKS ticks, and how long the slowest ones took
//   CASE=full, kind, long, silent    what stops the player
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
static void lose_focus(void);
static void set_visible(bool visible);
static void report_rest(void);
static uint32_t pending[(2 + TAPE_MESSAGE_WORDS) * TAPE_QUEUE], pending_count;

static uint32_t sent, reports, asked, budget;
static bool stopped, answer = true;

static void hear_rest(void *state, bool now) {
    assert(!state && (!reports || stopped != now));
    stopped = now;
    reports++;
}

static void reply(void *state, const uint32_t *words, uint32_t count) {
    assert(!state && count == 2 && words[0] == run[0] && words[1] == run[1] && !stopped);
    sent++;
    if (answer) assert(rend_deliver(state, 16, words, 1));
}

static void swallow(void *state, const uint32_t *words, uint32_t count) { (void)state; (void)words; (void)count; sent++; }

// The words of a tick in as few messages as hold them, so that several arrive together.
static void feed(void *state) {
    static uint32_t words[TAPE_MESSAGE_WORDS];
    assert(!state && !stopped && rend_room(state) == TAPE_QUEUE);
    asked++;
    for (uint32_t left = budget; left;) {
        const uint32_t count = MIN(left, TAPE_MESSAGE_WORDS);
        for (uint32_t i = 0; i < count; i++) words[i] = asked * 2654435761u + i;
        assert(rend_deliver(state, 16 + left % 7, words, count));
        left -= count;
    }
}

static void press(void) { pace[TAPS] |= REND_PRIMARY; tick(); }

static void keep(const char *name) {
    size_t bytes = 0;
    const uint32_t *data = tape_bytes(&recording, run, &bytes);
    assert(data && [[NSData dataWithBytes:data length:bytes] writeToFile:@(getenv(name)) atomically:YES]);
}

static int later(const void *a, const void *b) { return (*(const double *)a > *(const double *)b) - (*(const double *)a < *(const double *)b); }

static void play(void) {
    assert(watching && reports == 1 && stopped);
    while (watching) tick();
    keep("FIRST");
    // The end of a recording alone must not start asking.
    assert(stopped && rend_deliver(NULL, 17, NULL, 0));
    tick();
    assert(!sent && pending_count == 1);
    press();
    assert(sent == 1 && pending_count == 1 && pending[0] == 16 && reports == 2 && !stopped);
    key_held[kVK_Space] = REND_PRIMARY;
    lose_focus();
    assert(!key_held[kVK_Space] && stopped == !REND_CONTINUOUS);
    tick();
    assert(sent == 1 + REND_CONTINUOUS && pending_count == 1);
    press();
    tick(); // Release the key before asking for another press.
    assert(!stopped);
    set_visible(false);
    assert(stopped && rend_deliver(NULL, 17, NULL, 0));
    set_visible(true);
    assert(stopped == !REND_CONTINUOUS);
    press();
    assert(!stopped && pending_count == 1);
    for (int i = 0; i < 100; i++) tick();
    keep("SECOND");
    closed = true; // As during an alert.
    report_rest();
    assert(stopped && !rend_deliver(NULL, 17, NULL, 0) && pending_count == 1);
}

static void limits(void) {
    for (unsigned pass = 0; pass < 2; pass++) {
        answer = pass == 0;
        reset_game();
        assert(stopped == !REND_CONTINUOUS);
        press();
        // An answer takes a kind, a length and a word, and its tick a number and a length.
        const uint32_t limit = answer ? TAPE_MESSAGE_LIMIT / 5 : TAPE_MAX_TICKS;
        const uint32_t before = sent;
        while (recording.length < MIN(limit, TAPE_MAX_TICKS)) { tick(); assert(!recording.failed); }
        const uint32_t length = recording.length;
        if (limit > TAPE_MAX_TICKS) continue;
        for (int i = 0; i < 10; i++) tick();
        assert(recording.failed && recording.length == length && sent >= before + limit);
        size_t bytes;
        assert(!tape_bytes(&recording, run, &bytes));
    }
}

static void load(void) {
    const uint32_t ticks = (uint32_t)atoi(getenv("TICKS"));
    double *took = calloc(ticks, sizeof *took), all = 0;
    budget = (uint32_t)atoi(getenv("WORDS"));
    rend_on_send(NULL, swallow);
    rend_on_tick(NULL, feed);
    press(); // The one that ends the wait takes what is there and does not ask.
    assert(asked == REND_CONTINUOUS);
    asked = 0;
    for (uint32_t i = 0; i < ticks; i++) {
        const double from = CACurrentMediaTime();
        tick();
        all += took[i] = CACurrentMediaTime() - from;
    }
    assert(asked == ticks && !pending_count);
    if (!recording.failed) keep("SECOND");
    qsort(took, ticks, sizeof *took, later);
    printf("{\"ticks\":%u,\"words\":%u,\"kept\":%u,\"recorded\":%s,\"averageUs\":%.2f,\"slowest1Us\":%.2f,\"longestUs\":%.2f}\n", ticks, budget,
           recording.length, recording.failed ? "false" : "true", all / ticks * 1e6, took[ticks - 1 - ticks / 100] * 1e6, took[ticks - 1] * 1e6);
}

// The player ends itself after a mistake. Whoever speaks for the server has to know.
static void farewell(void) { if (!stopped) _exit(7); }

static void qa_start(void) {
    const char *what = getenv("CASE");
    // It never reaches a run loop, but it can be paused.
    display_link = [NSScreen.mainScreen displayLinkWithTarget:host selector:@selector(displayRefreshed:)];
    rend_on_rest(NULL, hear_rest);
    if (strcmp(what, "silent")) rend_on_send(NULL, reply);
    reset_game();
    if (!strcmp(what, "play")) play();
    else if (!strcmp(what, "limits")) limits();
    else if (!strcmp(what, "load")) load();
    else atexit(farewell);
    if (!strcmp(what, "silent")) press();
    else if (!strcmp(what, "kind")) rend_deliver(NULL, 15, NULL, 0);
    else if (!strcmp(what, "long")) rend_deliver(NULL, 16, run, TAPE_MESSAGE_WORDS + 1);
    else if (!strcmp(what, "full")) {
        assert(rend_room(NULL) == TAPE_QUEUE);
        for (unsigned i = 0; i < TAPE_QUEUE; i++) assert(rend_deliver(NULL, 18, NULL, 0) && rend_room(NULL) == TAPE_QUEUE - 1 - i);
        rend_deliver(NULL, 18, NULL, 0);
    }
    exit(0);
}
