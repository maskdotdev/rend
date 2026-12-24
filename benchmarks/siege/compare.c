// Compare the complete public state *after each tick*. Alternate timing
// order to distribute frequency and temperature changes across the builds.
// Initialization and the state comparison itself are outside the CPU timer.
#define _POSIX_C_SOURCE 200809L
#include <dlfcn.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

enum { GrandWords = 301056, Tick = 2, Phase = 3, Gate = 4, Kills = 5, Losses = 6, Agent = 8 };
typedef uint32_t Word;
typedef struct {
    Word *state;
    int32_t (*enter)(void);
    void (*leave)(void);
    Word (*reset)(Word, Word *, size_t);
    Word (*input)(Word, Word, Word, Word *, size_t);
    Word (*play)(Word, Word, Word, Word, Word *, size_t);
    uint64_t ns;
} Game;

static void fail(const char *reason) {
    fprintf(stderr, "compare-siege: %s\n", reason);
    exit(1);
}

static void *symbol(void *library, const char *name) {
    void *fn = dlsym(library, name);
    if (!fn) fail(dlerror());
    return fn;
}

static Game load(const char *path) {
    int flags = RTLD_LOCAL | RTLD_NOW;
#ifdef RTLD_FIRST
    flags |= RTLD_FIRST;
#endif
    void *lib = dlopen(path, flags);
    if (!lib) fail(dlerror());
    Game g = {
        .state = calloc(GrandWords, sizeof(Word)), .enter = symbol(lib, "game_thread_enter"),
        .leave = symbol(lib, "game_thread_leave"), .reset = symbol(lib, "siege_reset"),
        .input = symbol(lib, "siege_input"), .play = symbol(lib, "siege_play"),
    };
    if (!g.state || g.enter()) fail("Could not start game");
    return g;
}

static uint64_t clock_ns(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t)) fail("No thread CPU clock");
    return (uint64_t)t.tv_sec * 1000000000 + t.tv_nsec;
}

static void compare(Game games[2], unsigned words, Word seed, int agent, const char *base) {
    Word *a = games[0].state, *b = games[1].state;
    for (int i = 0; i < 2; ++i) {
        Game *g = &games[i];
        g->ns = 0;
        if (g->reset(seed, g->state, words) != 1) fail("reset failed");
        if (agent && g->input(Agent, 0, 0, g->state, words) != 1) fail("agent failed to start");
    }
    for (unsigned tick = 0; ; ++tick) {
        if (memcmp(a, b, words * sizeof(Word))) {
            for (size_t j = 0; j < words; ++j) if (a[j] != b[j]) {
                fprintf(stderr, "seed %" PRIu32 " at tick %u, word %zu: %08" PRIx32 " became %08" PRIx32 "\n",
                        seed, tick, j, a[j], b[j]);
                exit(1);
            }
        }
        if (a[Tick] != tick) fail("clock did not advance one tick");
        if (a[Phase]) break;
        if (tick == 3600) fail("no verdict after 3600 ticks");
        for (unsigned k = 0; k < 2; ++k) {
            Game *g = &games[(tick + k) & 1];
            uint64_t start = clock_ns();
            Word code = g->play(1, 0, 0, 0, g->state, words);
            g->ns += clock_ns() - start;
            if (code != 1) fail("step refused");
        }
    }
    printf("{\"baseline\":\"%s\",\"seed\":%" PRIu32 ",\"agent\":%s,\"state_words\":%u,"
           "\"ticks\":%u,\"gate\":%u,\"kills\":%u,\"losses\":%u,\"identical\":true,"
           "\"baseline_cpu_ms\":%.3f,\"current_cpu_ms\":%.3f}\n",
           base, seed, agent ? "true" : "false", words, a[Tick], a[Gate], a[Kills], a[Losses],
           games[0].ns / 1e6, games[1].ns / 1e6);
    fflush(stdout);
}

int main(int argc, char **argv) {
    int all = argc == 5 && !strcmp(argv[4], "--all");
    if (argc != 4 && !all) fail("expected revision, two game libraries and optionally --all");
    Game games[] = {load(argv[2]), load(argv[3])};
    const unsigned rosters[] = {GrandWords, 32768, 16384};
    for (size_t i = 0; i < (all ? 3u : 1u); i++) {
        unsigned words = rosters[i];
        // A new roster starts with empty memory, even in the same process.
        for (unsigned g = 0; g < 2; g++) memset(games[g].state, 0, words * sizeof(Word));
        compare(games, words, 1234, 1, argv[1]);
        compare(games, words, 74, 0, argv[1]);
        compare(games, words, 0, 1, argv[1]);
        compare(games, words, UINT32_MAX, 1, argv[1]);
    }
    for (int i = 0; i < 2; ++i) {
        games[i].leave();
        free(games[i].state);
    }
}
