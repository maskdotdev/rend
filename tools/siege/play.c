// Plays the Blood siege without a window, for tools/siege/search.mjs. The rules all live in the game.
//
//   play SEED TICKS            reads SCRIPT and plays it from a new siege until TICKS
//   snapshot SEED TICKS        as play, followed by the complete binary state for cross-checking
//   agent SEED TICKS           runs the same controller as the clients and emits its casts
//   search SEED AT TICKS JOBS  reads SCRIPT, COUNT and COUNT more SCRIPTs. Plays the first until AT,
//                              then each of the others from a copy of that state for TICKS more.
//                              Those come in order of their first cast, with empty ones last
//   sweep SEED TRIALS TICKS JOBS AGENT
//                              plays TRIALS seeds in a row until TICKS. AGENT is 0 or 1
//   orders SEED TRIALS TICKS JOBS
//                              reads SCRIPT and plays it on each seed of such a sweep. Where a siege
//                              ends first, its later casts are dropped
//
// SCRIPT is a number of casts, then TICK ACTION X Y for each. Ticks count from the start of the siege.
// All input is unsigned decimals between spaces. Each outcome is one line, in the order of `print`.
// `play` prints one. `search` prints the state at AT, one for each script, then
// JOBS PLAYED WALL_NS CPU_NS, where PLAYED counts the ticks its threads really played.
// `sweep` and `orders` print one for each seed in order, then the same last line.
// Anything the game refuses is explained on stderr with exit status 2 and nothing on stdout.
#include "siege.h"
#include <inttypes.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

// All layouts share a header and the final 744 words for orders.
// In Legions velocities live in the three-word soldiers, so there is no separate stride array.
enum { Duration = 3600, Tick = 2, Phase = 3, Gate = 4, Kills = 5, Losses = 6, Cooldowns = 16,
       HeaderEnd = 20, Fighters = 128, Logged = 23, ToggleAgent = 8,
#ifdef SIEGE_GRAND
       Words = 301056, FightersEnd = Fighters + 100000 * 3, Strides = Words - 744,
#elif defined SIEGE_LEGION
       Words = 32768, FightersEnd = Fighters + 10000 * 3, Strides = Words - 744,
#else
       Words = 16384, FightersEnd = Fighters + 1000 * 12, Strides = 14640,
#endif
       LogStart = Words - 744 };
enum { MaxCasts = 4096, MaxScripts = 1000000, MaxSeeds = 100000, MaxJobs = 1024 };

typedef struct { uint32_t tick, action, x, y; } Cast;
typedef struct { uint32_t count; Cast *casts; } Script;
typedef struct {
    uint32_t casts, tick, phase, gate, kills, losses, cooldowns[3];
    uint64_t field;  // Every fighter.
    uint64_t digest; // Fighters, movement and battle header. Excludes the UI and scratch grid.
} Outcome;

// Shared by the threads of a search or sweep. Each claims the next script or seed until none are left,
// so a fast core plays more of them. Only the thread that claimed one writes its outcome.
typedef struct {
    const uint32_t *start;
    const Script *scripts;
    Outcome *outcomes;
    uint32_t count, end;
    uint32_t seed, agent; // For a sweep, which has no start. All its seeds play scripts[0].
    uint32_t jobs;        // The threads asked for, then lowered to those really used.
    uint64_t took;        // Nanoseconds from starting the threads to joining them.
    uint64_t cpu;         // Process CPU nanoseconds across those same workers.
    atomic_uint next;     // The first unclaimed trial. Passes `count` once for each thread.
    atomic_ullong played; // The ticks all threads played.
    atomic_uint failed;
    char error[256]; // Only the first failed worker writes. Main reads after joining everyone.
} Batch;

#define FAIL(...) (fprintf(stderr, __VA_ARGS__), fputc('\n', stderr), exit(2))

static void *allocate(size_t count, size_t size) {
    void *memory = calloc(count ? count : 1, size);
    if (!memory) FAIL("out of memory");
    return memory;
}

static uint32_t number(const char *text, uint32_t max) {
    char *end;
    unsigned long long value = strtoull(text, &end, 10);
    if (*text < '0' || *text > '9' || *end || value > max) FAIL("expected a number up to %u, got '%s'", max, text);
    return (uint32_t)value;
}

static uint32_t read_number(uint32_t max) {
    char text[16];
    if (scanf("%15s", text) != 1) FAIL("the input ended early");
    return number(text, max);
}

static Script read_script(void) {
    Script script = {read_number(MaxCasts), NULL};
    script.casts = allocate(script.count, sizeof(Cast));
    for (uint32_t i = 0; i < script.count; ++i) {
        Cast *c = &script.casts[i];
        c->tick = read_number(UINT32_MAX);
        c->action = read_number(UINT32_MAX);
        c->x = read_number(UINT32_MAX);
        c->y = read_number(UINT32_MAX);
    }
    return script;
}

// Never exit the process from a simulation worker. Stop accepting work
// and let every thread finish its current call and release its Blood state.
// A single-seed command has no other threads and can report immediately.
static Outcome failure(Batch *pool, const char *format, ...) {
    if (pool && atomic_exchange_explicit(&pool->failed, 1, memory_order_relaxed)) return (Outcome){0};
    va_list args;
    va_start(args, format);
    if (!pool) {
        vfprintf(stderr, format, args);
        va_end(args);
        fputc('\n', stderr);
        exit(2);
    }
    atomic_store_explicit(&pool->next, pool->count, memory_order_relaxed);
    vsnprintf(pool->error, sizeof pool->error, format, args);
    va_end(args);
    return (Outcome){0};
}

static Outcome refused(Batch *pool, const char *what) {
    if (game_last_trap_code()) return failure(pool, "%s: the game trapped: %s", what, game_last_trap_msg());
    return failure(pool, "%s: the game refused it", what);
}

static uint64_t hash(uint64_t h, const uint32_t *words, size_t count) {
    for (size_t i = 0; i < count; ++i) {
        h = (h ^ words[i]) * 0x100000001b3;
        h ^= h >> 32;
    }
    return h;
}

// Plays on to `end`. Stops before a cast if the siege is over by then.
static Outcome run(Batch *pool, uint32_t *state, Script script, uint32_t end) {
    uint32_t cast = 0;
    for (; cast < script.count; ++cast) {
        Cast c = script.casts[cast];
        if (c.tick < state[Tick] || c.tick > end) return failure(pool, "cast %u at tick %u is out of order", cast + 1, c.tick);
        if (siege_play(c.tick - state[Tick], 0, 0, 0, state, Words) != 1) return refused(pool, "waiting");
        if (state[Phase]) break;
        if (c.action == 0) return failure(pool, "cast %u has no spell", cast + 1);
        uint32_t status = siege_play(0, c.action, c.x, c.y, state, Words);
        if (status == 2) return failure(pool, "cast %u at tick %u is not ready: its cooldown has not finished", cast + 1, c.tick);
        if (status != 1) return refused(pool, "casting");
    }
    if (siege_play(end - state[Tick], 0, 0, 0, state, Words) != 1) return refused(pool, "waiting");
    uint64_t field = hash(0xcbf29ce484222325, state + Fighters, FightersEnd - Fighters);
    return (Outcome){cast, state[Tick], state[Phase], state[Gate], state[Kills], state[Losses],
                     {state[Cooldowns], state[Cooldowns + 1], state[Cooldowns + 2]},
                     field, hash(hash(field, state + Strides, LogStart - Strides), state, HeaderEnd)};
}

static Outcome open_siege(uint32_t *state, uint32_t seed, uint32_t until) {
    Script script = read_script();
    if (siege_reset(seed, state, Words) != 1) return refused(NULL, "starting");
    Outcome outcome = run(NULL, state, script, until);
    if (outcome.casts < script.count)
        FAIL("cast %u at tick %u comes too late: the siege ended at tick %u",
             outcome.casts + 1, script.casts[outcome.casts].tick, outcome.tick);
    free(script.casts);
    return outcome;
}

static void print(Outcome o) {
    printf("%u %u %u %u %u %u %u %u %u %016" PRIx64 " %016" PRIx64 "\n", o.casts, o.tick, o.phase, o.gate, o.kills,
           o.losses, o.cooldowns[0], o.cooldowns[1], o.cooldowns[2], o.field, o.digest);
}

// Plays a new siege with the agent, a script or neither. Clearing a reused state first makes its
// outcome the same as in a new process, whatever was played in it before.
static Outcome fresh(Batch *pool, uint32_t *state, uint32_t seed, uint32_t until, uint32_t agent, Script script) {
    memset(state, 0, Words * sizeof *state);
    if (siege_reset(seed, state, Words) != 1) return refused(pool, "starting");
    if (agent && siege_input(ToggleAgent, 0, 0, state, Words) != 1) return refused(pool, "enabling agent");
    Outcome result = run(pool, state, script, until);
    if (agent) {
        result.casts = state[Logged];
        if (result.casts > (Words - LogStart) / 2) return failure(pool, "agent exceeded the action log");
    }
    return result;
}

// Save decisions rather than a request to run the AI again. Cases stay useful if its policy changes.
static void autopilot(uint32_t *state, uint32_t seed, uint32_t until) {
    Outcome result = fresh(NULL, state, seed, until, 1, (Script){0});
    print(result);
    for (uint32_t i = 0; i < result.casts; ++i) {
        uint32_t cast = state[LogStart + 2 * i], xy = state[LogStart + 2 * i + 1];
        printf("%u %u %u %u\n", cast & 65535, cast >> 16, xy & 65535, xy >> 16);
    }
}

// One world per worker for sweeps. A branch search also keeps a copy
// advanced to the previous script's first cast so it can reuse the wait.
static void *work(void *argument) {
    Batch *s = argument;
    (void)game_thread_enter();
    uint32_t *state = calloc(s->start ? 2 : 1, Words * sizeof *state);
    if (!state) {
        failure(s, "out of memory");
        game_thread_leave();
        return NULL;
    }
    uint32_t *idle = s->start ? state + Words : NULL;
    if (idle) memcpy(idle, s->start, Words * sizeof *idle);
    uint64_t ticks = 0;
    for (uint32_t i; (i = atomic_fetch_add_explicit(&s->next, 1, memory_order_relaxed)) < s->count;) {
        if (!idle) {
            s->outcomes[i] = fresh(s, state, s->seed + i, s->end, s->agent, s->scripts[0]);
            ticks += s->outcomes[i].tick;
            continue;
        }
        Script script = s->scripts[i];
        uint32_t before = idle[Tick], cast = script.count ? script.casts[0].tick : s->end;
        if (cast < before || cast > s->end) {
            failure(s, "script %u is out of order", i + 1);
            break;
        }
        if (siege_play(cast - before, 0, 0, 0, idle, Words) != 1) {
            refused(s, "waiting");
            break;
        }
        memcpy(state, idle, Words * sizeof *state);
        s->outcomes[i] = run(s, state, script, s->end);
        if (s->outcomes[i].tick >= before) ticks += s->outcomes[i].tick - before;
    }
    atomic_fetch_add_explicit(&s->played, ticks, memory_order_relaxed);
    free(state);
    game_thread_leave();
    return NULL;
}

static uint64_t now(clockid_t clock) {
    struct timespec t;
    if (clock_gettime(clock, &t) != 0) FAIL("could not read the benchmark clock");
    return (uint64_t)t.tv_sec * 1000000000 + (uint64_t)t.tv_nsec;
}

// Never start more jobs than there are cores or outcomes to fill.
static void parallel(Batch *s) {
    long cores = sysconf(_SC_NPROCESSORS_ONLN);
    if (cores < 1) cores = 1;
    if (s->jobs > cores) s->jobs = (uint32_t)cores;
    if (s->jobs > s->count) s->jobs = s->count;
    if (s->jobs < 1) s->jobs = 1;
    pthread_t *threads = allocate(s->jobs, sizeof *threads);
    uint64_t cpu = now(CLOCK_PROCESS_CPUTIME_ID);
    uint64_t began = now(CLOCK_MONOTONIC);
    uint32_t started = 0;
    for (; started < s->jobs; ++started)
        if (pthread_create(&threads[started], NULL, work, s)) {
            failure(s, "could not start a thread");
            break;
        }
    for (uint32_t j = 0; j < started; ++j)
        if (pthread_join(threads[j], NULL)) FAIL("could not finish a thread");
    s->took = now(CLOCK_MONOTONIC) - began;
    s->cpu = now(CLOCK_PROCESS_CPUTIME_ID) - cpu;
    free(threads);
    if (atomic_load(&s->failed)) FAIL("%s", s->error);
}

static void report(Batch *s) {
    for (uint32_t i = 0; i < s->count; ++i) print(s->outcomes[i]);
    uint64_t played = atomic_load_explicit(&s->played, memory_order_relaxed);
    printf("%u %" PRIu64 " %" PRIu64 " %" PRIu64 "\n", s->jobs, played, s->took, s->cpu);
}

static void search(uint32_t *state, uint32_t seed, uint32_t at, uint32_t ticks, uint32_t jobs) {
    if (ticks > Duration - at) FAIL("the search runs past tick %u", Duration);
    Outcome start = open_siege(state, seed, at);
    if (start.phase) FAIL("the siege ended at tick %u, so nothing can branch from tick %u", start.tick, at);
    uint32_t count = read_number(MaxScripts);
    Script *scripts = allocate(count, sizeof *scripts);
    // Check the ordering before assigning any work. Otherwise refusal could depend on which
    // worker happened to see two out-of-order scripts.
    uint32_t earliest = at;
    for (uint32_t i = 0; i < count; ++i) {
        scripts[i] = read_script();
        uint32_t first = scripts[i].count ? scripts[i].casts[0].tick : at + ticks;
        if (first < earliest || first > at + ticks) FAIL("script %u is out of order", i + 1);
        earliest = first;
    }
    Outcome *outcomes = allocate(count, sizeof *outcomes);
    Batch shared = {.start = state, .scripts = scripts, .outcomes = outcomes, .count = count,
                     .end = at + ticks, .jobs = jobs};
    parallel(&shared);
    print(start);
    report(&shared);
}

static void sweep(uint32_t seed, uint32_t trials, uint32_t ticks, uint32_t jobs, uint32_t agent, int ordered) {
    if (!trials || !ticks || !jobs) FAIL("a sweep needs at least one trial, tick and job");
    if (trials - 1 > UINT32_MAX - seed) FAIL("the sweep runs past seed %u", UINT32_MAX);
    Script script = ordered ? read_script() : (Script){0};
    // Check the complete input even if every seed falls before the last
    // order. The Blood game owns acceptance and cooldowns.
    for (uint32_t i = 0; i < script.count; i++) {
        Cast c = script.casts[i];
        if (c.tick > ticks || (i && c.tick < script.casts[i - 1].tick))
            FAIL("cast %u at tick %u is out of order", i + 1, c.tick);
        if (!c.action || c.action > 3 || c.x >= 1536 || c.y >= 864)
            FAIL("invalid spell or target for cast %u", i + 1);
    }
    Batch shared = {.scripts = &script, .outcomes = allocate(trials, sizeof(Outcome)), .count = trials,
                     .end = ticks, .seed = seed, .agent = agent, .jobs = jobs};
    parallel(&shared);
    report(&shared);
    free(script.casts);
    free(shared.outcomes);
}

int main(int argc, char **argv) {
    static uint32_t state[Words];
    static const uint32_t ranges[] = {UINT32_MAX, MaxSeeds, Duration, MaxJobs, 1};
    static const uint32_t single[] = {UINT32_MAX, Duration, Duration, MaxJobs};
    int sweeping = argc == 7 && !strcmp(argv[1], "sweep");
    int ordered = argc == 6 && !strcmp(argv[1], "orders");
    const uint32_t *limits = sweeping || ordered ? ranges : single;
    uint32_t n[5] = {0};
    if (argc >= 4 && (argc <= 6 || sweeping))
        for (int i = 2; i < argc; ++i) n[i - 2] = number(argv[i], limits[i - 2]);
    (void)game_thread_enter();
    if (argc == 4 && !strcmp(argv[1], "play")) print(open_siege(state, n[0], n[1]));
    else if (argc == 4 && !strcmp(argv[1], "snapshot")) {
        print(open_siege(state, n[0], n[1]));
        if (fwrite(state, sizeof state, 1, stdout) != 1) FAIL("could not write the snapshot");
    }
    else if (argc == 4 && !strcmp(argv[1], "agent")) autopilot(state, n[0], n[1]);
    else if (argc == 6 && !strcmp(argv[1], "search")) search(state, n[0], n[1], n[2], n[3]);
    else if (sweeping || ordered) sweep(n[0], n[1], n[2], n[3], n[4], ordered);
    else FAIL("usage: play SEED TICKS | agent SEED TICKS | search SEED AT TICKS JOBS, with scripts on stdin"
              " | sweep SEED TRIALS TICKS JOBS AGENT | orders SEED TRIALS TICKS JOBS, with a script on stdin");
    game_thread_leave();
    if (fflush(stdout) || ferror(stdout)) FAIL("could not write the result");
    return 0;
}
