// The real Mac player with a rend.Server before it opens a window, and this test as its adapter. The clock stands still, so each tick is
// known. What facts.c does for the SDL player. Only the Mac test app includes this file.
//   CASE=play              follows a recording, plays on and writes both recordings, the first to FIRST and the second to SECOND
//   CASE=many, fact, row   what stops the player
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
static void read_flags(void);
static uint32_t pending[(2 + TAPE_MESSAGE_WORDS) * TAPE_QUEUE], pending_count, facts_sent;

enum { SHIPS, TIDE, CREW };
enum { STEERS = 1, BURST = 2, ANEW = 4, WIDE = 8, MANY = 10000 };
enum { COUNTS = 11 + REND_ASKS }; // Where the world keeps the length of each list.
static RendAsk heard[16];
static uint32_t words[16][WIDE], hears, fleet[MANY + 5][WIDE];

static void hear(void *state, const RendAsk *ask) {
    assert(!state && hears < 16);
    memcpy(words[hears], ask->words, ask->count * sizeof(uint32_t));
    heard[hears++] = *ask;
}

static void turn_to(uint32_t keys) {
    hears = 0;
    pace[TAPS] |= keys;
    tick();
}

static void keep(const char *name) {
    size_t bytes = 0;
    const uint32_t *data = tape_bytes(&recording, run, &bytes);
    assert(data && [[NSData dataWithBytes:data length:bytes] writeToFile:@(getenv(name)) atomically:YES]);
}

static void play(void) {
    assert(watching);
    for (uint32_t i = 0; i < MANY + 5; i++) for (uint32_t j = 0; j < WIDE; j++) fleet[i][j] = j ? i * 7919 + j : i + 1;
    // The adapter speaks while a recording plays. Its world stays as it was recorded, and nothing is asked.
    const uint32_t tide[] = {30, 31};
    assert(rend_fact(NULL, SHIPS, fleet[0], MANY + 5) && rend_fact(NULL, TIDE, tide, 1));
    while (watching) { tick(); assert(!hears); }
    keep("FIRST");

    // The first tick of play brings all of it, the next one nothing.
    turn_to(0);
    assert(!facts_sent && run[COUNTS] == 9); // it still waits for a press, so nothing is compared
    turn_to(STEERS);
    assert(facts_sent && run[COUNTS] == MANY && run[COUNTS + REND_FACTS] == MANY + 5);
    turn_to(0);
    assert(!facts_sent && rend_fact(NULL, TIDE, tide, 1)); // the same again
    turn_to(0);
    assert(!facts_sent);

    // Three things in one tick, in order. The numbers go on.
    pointer_x = 2;
    turn_to(STEERS | BURST);
    assert(hears == 3 && heard[0].latest && !heard[1].latest && heard[0].count == 3 && words[0][0] == 5 && words[0][1] == 2);
    assert(words[1][1] == 0 && words[2][1] == 1 && heard[1].number == heard[0].number + 1 && heard[2].number == heard[1].number + 1);
    const RendAsk old = heard[0];
    turn_to(0);
    assert(!hears && rend_answer(NULL, old.run, old.number, 20, tide, 1) && pending_count == 1 && pending[1] == 2 && pending[2] == old.number);

    // A game that throws its world away gets everything again. So does a new run, and an answer to the old one is dropped.
    turn_to(ANEW);
    assert(run[COUNTS] == 0);
    turn_to(0);
    assert(facts_sent && run[COUNTS] == MANY);
    // It throws its world away and then has to wait. What is missing still comes with the first tick after that.
    turn_to(ANEW);
    assert(run[COUNTS] == 0);
    rend_rest(out, OUTPUTS);
    read_flags();
    key_held[kVK_Space] = STEERS; // a new press that the world refuses to count as one: it was held before
    out[HELD] = STEERS;
    for (int i = 0; i < 3; i++) { turn_to(0); assert(!facts_sent && run[COUNTS] == 0); }
    key_held[kVK_Space] = 0;
    turn_to(0);
    turn_to(STEERS);
    assert(facts_sent && run[COUNTS] == MANY);
    reset_game();
    assert(run[COUNTS] == 0 && !rend_answer(NULL, old.run, old.number, 20, tide, 1) && !pending_count);
    turn_to(STEERS);
    assert(run[COUNTS] == MANY && hears == 1 && heard[0].number == 1 && heard[0].run == old.run + 1);
    // One row changes, and the list turns around.
    fleet[77][5] = 1234567;
    assert(rend_fact(NULL, SHIPS, fleet[0], 100));
    turn_to(0);
    assert(facts_sent && facts_sent < 30 && run[COUNTS] == 100);
    for (uint32_t i = 0; i < 50; i++) for (uint32_t j = 0; j < WIDE; j++) {
        const uint32_t row = fleet[i][j];
        fleet[i][j] = fleet[99 - i][j];
        fleet[99 - i][j] = row;
    }
    assert(rend_fact(NULL, SHIPS, fleet[0], 100));
    turn_to(0);
    assert(facts_sent == 2 + 3 + 50);
    keep("SECOND");
}

static void qa_start(void) {
    const char *what = getenv("CASE");
    const uint32_t tide[] = {30, 31};
    // It never reaches a run loop, but it can be paused.
    display_link = [NSScreen.mainScreen displayLinkWithTarget:host selector:@selector(displayRefreshed:)];
    reset_game();
    rend_on_ask(NULL, hear);
    if (!strcmp(what, "play")) play();
    else if (!strcmp(what, "fact")) rend_fact(NULL, REND_FACTS, tide, 1);
    else if (!strcmp(what, "row")) rend_fact(NULL, TIDE, tide, 2);
    else if (!strcmp(what, "many")) {
        pointer_x = 7;
        turn_to(STEERS | BURST);
        turn_to(BURST);
    }
    exit(0);
}
