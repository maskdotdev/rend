// Compares the Blood scene linked as a static library with the same scene interpreted by WAMR.
// Usage: compare <scene.wasm>, using only a module built from this repository.
#define _DEFAULT_SOURCE

#include <errno.h>
#include <inttypes.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "wasm_export.h"

_Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "scene buffers are little endian");

#include "scene.h"   // Generated from the actual Blood export.

enum {
    VERSION = 1,
    SEED = 1234,
    MAX_TICKS = 1800,
    ACTORS = 768,
    COMBAT_EVENTS = 64,
    HEADER_WORDS = 4,
    INPUT_WORDS = HEADER_WORDS + COMBAT_EVENTS,
    SUMMARY_WORDS = 8,
    PACKET_WORDS = 4,
    OUTPUT_WORDS = SUMMARY_WORDS + ACTORS * PACKET_WORDS,

    COLD_SAMPLES = 50,
    WARM_SAMPLES = 100,
    WARMUP_RUNS = 10,
    COPY_REPEATS = 256,
    WASM_STACK_BYTES = 256 * 1024,
};

// Fills output buffers before each run, so words the scene leaves alone can be recognized.
static const uint32_t UNWRITTEN = 0xa5a5a5a5u;

static const char *const SUMMARY_NAMES[SUMMARY_WORDS] = {
    "version", "ticks", "actors", "combat events", "busy HUD activations", "glyphs", "state low", "state high",
};

typedef struct {
    uint8_t *bytes;
    uint32_t size;
} File;

typedef struct {
    wasm_module_t module;
    wasm_module_inst_t instance;
    wasm_exec_env_t env;
    wasm_function_inst_t scene;
    wasm_function_inst_t alloc;
    wasm_function_inst_t release;
    uint32_t input_at;
    uint32_t output_at;
} Guest;

typedef struct {
    uint32_t code;
    double call_us;
    double round_trip_us; // The call plus copying the request in and the result out.
    uint32_t output[OUTPUT_WORDS];
} Run;

typedef struct {
    double read_us;
    double init_us;
    double wasm_call_us;
    double native_call_us;
} ColdSample;

__attribute__((format(printf, 1, 2))) static _Noreturn void fail(const char *format, ...)
{
    va_list args;
    va_start(args, format);
    fputs("compare: ", stderr);
    vfprintf(stderr, format, args);
    fputc('\n', stderr);
    va_end(args);
    exit(1);
}

static uint64_t now_ns(void)
{
    struct timespec at;
    // On macOS, CLOCK_MONOTONIC only has microsecond resolution.
    if (clock_gettime(CLOCK_MONOTONIC_RAW, &at) != 0) fail("clock_gettime: %s", strerror(errno));
    return (uint64_t)at.tv_sec * 1000000000u + (uint64_t)at.tv_nsec;
}

static double elapsed_us(uint64_t start, uint64_t end)
{
    return (double)(end - start) / 1000.0;
}

static File read_file(const char *path)
{
    FILE *stream = fopen(path, "rb");
    if (!stream) fail("%s: %s", path, strerror(errno));
    if (fseek(stream, 0, SEEK_END) != 0) fail("%s: %s", path, strerror(errno));
    long size = ftell(stream);
    if (size <= 0 || (uint64_t)size > UINT32_MAX) fail("%s: unusable file size %ld", path, size);
    rewind(stream);

    File file = {malloc((size_t)size), (uint32_t)size};
    if (!file.bytes) fail("out of memory reading %s", path);
    if (fread(file.bytes, 1, file.size, stream) != file.size) fail("%s: incomplete read", path);
    fclose(stream);
    return file;
}

static wasm_function_inst_t find_export(const Guest *guest, const char *name, uint32_t params, uint32_t results)
{
    wasm_function_inst_t function = wasm_runtime_lookup_function(guest->instance, name);
    if (!function) fail("module does not export the function %s", name);

    uint32_t actual_params = wasm_func_get_param_count(function, guest->instance);
    uint32_t actual_results = wasm_func_get_result_count(function, guest->instance);
    if (actual_params != params || actual_results != results) {
        fail("%s has %" PRIu32 " parameters and %" PRIu32 " results, expected %" PRIu32 " and %" PRIu32, name,
             actual_params, actual_results, params, results);
    }

    wasm_valkind_t kinds[8] = {0};
    if (params + results > sizeof kinds) fail("%s has too many parameters to check", name);
    wasm_func_get_param_types(function, guest->instance, kinds);
    wasm_func_get_result_types(function, guest->instance, kinds + params);
    for (uint32_t i = 0; i < params + results; i++) {
        if (kinds[i] != WASM_I32) fail("%s must only take and return i32", name);
    }
    return function;
}

// `args` also receives the result.
static void call_guest(const Guest *guest, wasm_function_inst_t function, const char *name, uint32_t count,
                       uint32_t *args)
{
    if (wasm_runtime_call_wasm(guest->env, function, count, args)) return;
    const char *exception = wasm_runtime_get_exception(guest->instance);
    fail("wasm %s trapped: %s", name, exception ? exception : "no exception text");
}

// Look this up again after every call: growing guest memory can move it.
static uint32_t *guest_words(const Guest *guest, uint32_t at, uint32_t words)
{
    if (!wasm_runtime_validate_app_addr(guest->instance, at, (uint64_t)words * sizeof(uint32_t))) {
        fail("%" PRIu32 " words at 0x%08" PRIx32 " are outside wasm memory", words, at);
    }
    return wasm_runtime_addr_app_to_native(guest->instance, at);
}

static uint32_t guest_alloc(const Guest *guest, uint32_t words)
{
    uint32_t args[2] = {words * (uint32_t)sizeof(uint32_t), 16};
    call_guest(guest, guest->alloc, "blood_alloc", 2, args);
    if (args[0] == 0 || args[0] % 16 != 0) {
        fail("blood_alloc returned 0x%08" PRIx32 " for %" PRIu32 " words", args[0], words);
    }
    return args[0];
}

static void guest_free(const Guest *guest, uint32_t at, uint32_t words)
{
    uint32_t args[2] = {at, words * (uint32_t)sizeof(uint32_t)};
    call_guest(guest, guest->release, "blood_free", 2, args);
}

// WAMR modifies the file's bytes and refers to them until `close_guest`.
static Guest open_guest(File file)
{
    Guest guest = {0};
    char error[256] = "";
    if (!wasm_runtime_init()) fail("WAMR did not start");
    if (wasm_runtime_is_running_mode_supported(Mode_Fast_JIT)
        || wasm_runtime_is_running_mode_supported(Mode_LLVM_JIT)) {
        fail("WAMR was built with a JIT, expected only the interpreter");
    }

    guest.module = wasm_runtime_load(file.bytes, file.size, error, sizeof error);
    if (!guest.module) fail("WAMR rejected the module: %s", error);
    if (wasm_runtime_get_import_count(guest.module) != 0) {
        wasm_import_t import = {0};
        wasm_runtime_get_import_type(guest.module, 0, &import);
        fail("module must import nothing, found %s.%s", import.module_name, import.name);
    }

    // Instantiation also runs an exported __wasm_call_ctors when WAMR has bulk memory enabled, its default.
    // Calling it here as well would run the constructors twice.
    guest.instance = wasm_runtime_instantiate(guest.module, WASM_STACK_BYTES, 0, error, sizeof error);
    if (!guest.instance) fail("WAMR could not instantiate the module: %s", error);
    guest.env = wasm_runtime_create_exec_env(guest.instance, WASM_STACK_BYTES);
    if (!guest.env) fail("WAMR could not create an execution environment");

    guest.scene = find_export(&guest, "rend_scene", 4, 1);
    guest.alloc = find_export(&guest, "blood_alloc", 2, 1);
    guest.release = find_export(&guest, "blood_free", 2, 0);
    guest.input_at = guest_alloc(&guest, INPUT_WORDS);
    guest.output_at = guest_alloc(&guest, OUTPUT_WORDS);
    return guest;
}

static void close_guest(const Guest *guest)
{
    guest_free(guest, guest->input_at, INPUT_WORDS);
    guest_free(guest, guest->output_at, OUTPUT_WORDS);
    wasm_runtime_destroy_exec_env(guest->env);
    wasm_runtime_deinstantiate(guest->instance);
    wasm_runtime_unload(guest->module);
    wasm_runtime_destroy();
}

static void make_request(uint32_t ticks, bool draw, uint32_t input[INPUT_WORDS])
{
    input[0] = VERSION;
    input[1] = SEED;
    input[2] = ticks;
    input[3] = draw;
    uint32_t event = 0x9e3779b9u;
    for (uint32_t i = HEADER_WORDS; i < INPUT_WORDS; i++) {
        event ^= event << 13;
        event ^= event >> 17;
        event ^= event << 5;
        input[i] = event;
    }
}

// Runs the native scene when `guest` is NULL. The lengths are what the scene is told; buffers are full size.
static void run_scene(const Guest *guest, const uint32_t input[INPUT_WORDS], uint32_t input_words,
                      uint32_t output_words, Run *run)
{
    for (uint32_t i = 0; i < OUTPUT_WORDS; i++) run->output[i] = UNWRITTEN;

    if (!guest) {
        uint64_t start = now_ns();
        run->code = rend_scene(input, input_words, run->output, output_words);
        run->call_us = elapsed_us(start, now_ns());
        if (blood_last_trap_code() != 0) fail("native rend_scene trapped: %s", blood_last_trap_msg());
        run->round_trip_us = run->call_us;
        return;
    }

    memcpy(guest_words(guest, guest->output_at, OUTPUT_WORDS), run->output, sizeof run->output);
    uint32_t args[4] = {guest->input_at, input_words, guest->output_at, output_words};
    uint32_t read_words = input[3] == 1 ? OUTPUT_WORDS : SUMMARY_WORDS;

    uint64_t start = now_ns();
    memcpy(guest_words(guest, guest->input_at, INPUT_WORDS), input, INPUT_WORDS * sizeof(uint32_t));
    uint64_t called = now_ns();
    call_guest(guest, guest->scene, "rend_scene", 4, args);
    uint64_t returned = now_ns();
    memcpy(run->output, guest_words(guest, guest->output_at, read_words), read_words * sizeof(uint32_t));
    uint64_t end = now_ns();

    run->code = args[0];
    run->call_us = elapsed_us(called, returned);
    run->round_trip_us = elapsed_us(start, end);
    memcpy(run->output, guest_words(guest, guest->output_at, OUTPUT_WORDS), sizeof run->output);
}

static void print_summary(const char *label, const Run *run)
{
    fprintf(stderr, "  %s: code %" PRIu32, label, run->code);
    for (uint32_t i = 0; i < SUMMARY_WORDS; i++) {
        fprintf(stderr, ", %s 0x%08" PRIx32, SUMMARY_NAMES[i], run->output[i]);
    }
    fputc('\n', stderr);
}

static void expect_same(const char *what, const Run *expected, const Run *actual)
{
    uint32_t first = OUTPUT_WORDS;
    uint32_t different = 0;
    for (uint32_t i = 0; i < OUTPUT_WORDS; i++) {
        if (expected->output[i] == actual->output[i]) continue;
        if (different == 0) first = i;
        different++;
    }
    if (different == 0 && expected->code == actual->code) return;

    print_summary("expected", expected);
    print_summary("actual", actual);
    if (different == 0) fail("%s: same output but different return codes", what);
    char name[64];
    if (first < SUMMARY_WORDS) {
        snprintf(name, sizeof name, "%s", SUMMARY_NAMES[first]);
    } else {
        uint32_t packet = first - SUMMARY_WORDS;
        snprintf(name, sizeof name, "actor %" PRIu32 " packet word %" PRIu32, packet / PACKET_WORDS,
                 packet % PACKET_WORDS);
    }
    fail("%s: %" PRIu32 " words differ, first is word %" PRIu32 " (%s): expected 0x%08" PRIx32 ", got 0x%08" PRIx32,
         what, different, first, name, expected->output[first], actual->output[first]);
}

static uint32_t unwritten_words(const Run *run, uint32_t from)
{
    uint32_t count = 0;
    for (uint32_t i = from; i < OUTPUT_WORDS; i++) count += run->output[i] == UNWRITTEN;
    return count;
}

static uint64_t checksum(const Run *run)
{
    uint64_t hash = 0xcbf29ce484222325u; // FNV-1a over the little-endian bytes.
    for (uint32_t i = 0; i < OUTPUT_WORDS; i++) {
        for (uint32_t shift = 0; shift < 32; shift += 8) {
            hash ^= (run->output[i] >> shift) & 0xffu;
            hash *= 0x100000001b3u;
        }
    }
    return hash;
}

// Checks both engines with drawing off and on, and leaves the native runs in `reference`.
static void check_scene(const Guest *guest, uint32_t ticks, Run reference[2])
{
    static Run wasm;
    const uint32_t packet_words = OUTPUT_WORDS - SUMMARY_WORDS;
    const uint32_t expected[] = {VERSION, ticks, ACTORS, COMBAT_EVENTS * ticks};
    char what[64];
    for (uint32_t draw = 0; draw < 2; draw++) {
        uint32_t input[INPUT_WORDS];
        make_request(ticks, draw, input);
        Run *native = &reference[draw];
        run_scene(NULL, input, INPUT_WORDS, OUTPUT_WORDS, native);
        snprintf(what, sizeof what, "%" PRIu32 " ticks, draw %" PRIu32, ticks, draw);
        if (native->code != 0) fail("native, %s: returned %" PRIu32, what, native->code);
        for (uint32_t i = 0; i < sizeof expected / sizeof expected[0]; i++) {
            if (native->output[i] != expected[i]) {
                fail("native, %s: %s is %" PRIu32 ", expected %" PRIu32, what, SUMMARY_NAMES[i], native->output[i],
                     expected[i]);
            }
        }
        bool untouched = unwritten_words(native, SUMMARY_WORDS) == packet_words;
        if (draw && untouched) fail("native, %s: wrote no draw packets", what);
        if (!draw && !untouched) fail("native, %s: wrote past the summary", what);

        run_scene(guest, input, INPUT_WORDS, OUTPUT_WORDS, &wasm);
        snprintf(what, sizeof what, "wasm against native, %" PRIu32 " ticks, draw %" PRIu32, ticks, draw);
        expect_same(what, native, &wasm);
    }
    if (memcmp(reference[0].output, reference[1].output, SUMMARY_WORDS * sizeof(uint32_t)) != 0) {
        print_summary("draw 0", &reference[0]);
        print_summary("draw 1", &reference[1]);
        fail("%" PRIu32 " ticks: drawing changed the summary", ticks);
    }

    const uint32_t *summary = reference[1].output;
    uint64_t state = ((uint64_t)summary[7] << 32) | summary[6];
    printf("%" PRIu32 " tick%s: %" PRIu32 " busy HUD activations, %" PRIu32 " glyphs, state %016" PRIx64
           ", output checksum %016" PRIx64 "\n",
           ticks, ticks == 1 ? "" : "s", summary[4], summary[5], state, checksum(&reference[1]));
}

static void check_rejections(const Guest *guest)
{
    static const struct {
        const char *name;
        uint32_t word, value, input_words, output_words;
    } cases[] = {
        {"unknown version", 0, VERSION + 1, INPUT_WORDS, OUTPUT_WORDS},
        {"zero ticks", 2, 0, INPUT_WORDS, OUTPUT_WORDS},
        {"too many ticks", 2, MAX_TICKS + 1, INPUT_WORDS, OUTPUT_WORDS},
        {"unknown draw flag", 3, 2, INPUT_WORDS, OUTPUT_WORDS},
        {"short input", 0, VERSION, INPUT_WORDS - 1, OUTPUT_WORDS},
        {"short output", 0, VERSION, INPUT_WORDS, OUTPUT_WORDS - 1},
    };
    static Run native, wasm;
    const size_t count = sizeof cases / sizeof cases[0];
    for (size_t i = 0; i < count; i++) {
        uint32_t input[INPUT_WORDS];
        make_request(1, true, input);
        input[cases[i].word] = cases[i].value;
        run_scene(NULL, input, cases[i].input_words, cases[i].output_words, &native);
        if (native.code == 0) fail("native accepted a request with %s", cases[i].name);
        if (unwritten_words(&native, 0) != OUTPUT_WORDS) fail("native wrote output for %s", cases[i].name);
        run_scene(guest, input, cases[i].input_words, cases[i].output_words, &wasm);
        expect_same(cases[i].name, &native, &wasm);
    }
    printf("%zu malformed requests: same nonzero codes, output untouched\n", count);
}

static int compare_doubles(const void *left, const void *right)
{
    double a = *(const double *)left;
    double b = *(const double *)right;
    return (a > b) - (a < b);
}

// Nearest rank, from sorted samples.
static double percentile(const double *sorted, size_t count, size_t percent)
{
    return sorted[(count * percent + 99) / 100 - 1];
}

static void print_heading(const char *title)
{
    printf("\n%-44s %21s %21s\n", title, "native", "wasm");
    printf("%-44s %10s %10s %10s %10s %10s\n", "  microseconds", "p50", "p95", "p50", "p95", "p50 ratio");
}

// Sorts both sample sets. `native` is NULL for work that only the wasm side does.
static void print_row(const char *label, double *native, double *wasm, size_t count)
{
    qsort(wasm, count, sizeof *wasm, compare_doubles);
    double wasm_p50 = percentile(wasm, count, 50);
    double wasm_p95 = percentile(wasm, count, 95);
    if (!native) {
        printf("  %-42s %10s %10s %10.3f %10.3f %10s\n", label, "-", "-", wasm_p50, wasm_p95, "-");
        return;
    }
    qsort(native, count, sizeof *native, compare_doubles);
    double native_p50 = percentile(native, count, 50);
    printf("  %-42s %10.3f %10.3f %10.3f %10.3f", label, native_p50, percentile(native, count, 95), wasm_p50,
           wasm_p95);
    if (native_p50 > 0 && wasm_p50 > 0) {
        printf(" %9.1fx\n", wasm_p50 / native_p50);
    } else {
        printf(" %10s\n", "-");
    }
}

static ColdSample measure_cold(const char *path)
{
    static Run wasm, native;
    uint32_t input[INPUT_WORDS];
    make_request(1, true, input);

    ColdSample sample;
    uint64_t start = now_ns();
    File file = read_file(path);
    uint64_t loaded = now_ns();
    Guest guest = open_guest(file);
    uint64_t ready = now_ns();
    run_scene(&guest, input, INPUT_WORDS, OUTPUT_WORDS, &wasm);
    run_scene(NULL, input, INPUT_WORDS, OUTPUT_WORDS, &native);
    expect_same("first call, wasm against native", &native, &wasm);

    sample.read_us = elapsed_us(start, loaded);
    sample.init_us = elapsed_us(loaded, ready);
    sample.wasm_call_us = wasm.call_us;
    sample.native_call_us = native.call_us;
    return sample;
}

// Must run before this process uses either engine, so that every child starts without their state.
static void report_cold(const char *path)
{
    static double read_us[COLD_SAMPLES], init_us[COLD_SAMPLES], wasm_us[COLD_SAMPLES], native_us[COLD_SAMPLES];
    for (size_t i = 0; i < COLD_SAMPLES; i++) {
        int ends[2];
        if (pipe(ends) != 0) fail("pipe: %s", strerror(errno));
        fflush(stdout);
        pid_t child = fork();
        if (child < 0) fail("fork: %s", strerror(errno));
        if (child == 0) {
            close(ends[0]);
            ColdSample sample = measure_cold(path);
            _exit(write(ends[1], &sample, sizeof sample) == (ssize_t)sizeof sample ? 0 : 1);
        }
        close(ends[1]);
        ColdSample sample;
        ssize_t received = read(ends[0], &sample, sizeof sample);
        close(ends[0]);
        int status = 0;
        if (waitpid(child, &status, 0) != child) fail("waitpid: %s", strerror(errno));
        if (WIFSIGNALED(status)) fail("cold sample %zu was killed by signal %d", i + 1, WTERMSIG(status));
        if (status != 0 || received != (ssize_t)sizeof sample) fail("cold sample %zu failed", i + 1);
        read_us[i] = sample.read_us;
        init_us[i] = sample.init_us;
        wasm_us[i] = sample.wasm_call_us;
        native_us[i] = sample.native_call_us;
    }

    char title[64];
    snprintf(title, sizeof title, "cold, %d forked processes", COLD_SAMPLES);
    print_heading(title);
    print_row("read .wasm file, usually from OS cache", NULL, read_us, COLD_SAMPLES);
    print_row("init to ready buffers, no file I/O", NULL, init_us, COLD_SAMPLES);
    print_row("first call, 1 tick, draw on, no copies", native_us, wasm_us, COLD_SAMPLES);
}

static void report_warm(const Guest *guest, uint32_t ticks, const Run reference[2])
{
    enum { NATIVE, WASM, ENGINES };
    static double simulation[ENGINES][WARM_SAMPLES], drawing[ENGINES][WARM_SAMPLES];
    static double packets[ENGINES][WARM_SAMPLES], round_trip[ENGINES][WARM_SAMPLES];
    static Run run[2];
    uint32_t input[2][INPUT_WORDS];
    make_request(ticks, false, input[0]);
    make_request(ticks, true, input[1]);

    // Each engine runs as one block, so the other does not disturb its caches.
    for (int engine = NATIVE; engine < ENGINES; engine++) {
        const Guest *target = engine == WASM ? guest : NULL;
        for (int i = -WARMUP_RUNS; i < WARM_SAMPLES; i++) {
            for (uint32_t draw = 0; draw < 2; draw++) {
                run_scene(target, input[draw], INPUT_WORDS, OUTPUT_WORDS, &run[draw]);
                expect_same(engine == WASM ? "repeated wasm run" : "repeated native run", &reference[draw], &run[draw]);
            }
            if (i < 0) continue;
            simulation[engine][i] = run[0].call_us;
            drawing[engine][i] = run[1].call_us;
            packets[engine][i] = run[1].call_us - run[0].call_us;
            round_trip[engine][i] = run[1].round_trip_us;
        }
    }

    char title[64];
    snprintf(title, sizeof title, "warm, %" PRIu32 " tick%s per call, %d samples", ticks, ticks == 1 ? "" : "s",
             WARM_SAMPLES);
    print_heading(title);
    print_row("simulation (draw off)", simulation[NATIVE], simulation[WASM], WARM_SAMPLES);
    print_row("draw packets (on minus off, paired)", packets[NATIVE], packets[WASM], WARM_SAMPLES);
    print_row("simulation and packets (draw on)", drawing[NATIVE], drawing[WASM], WARM_SAMPLES);
    print_row("draw on, with buffer copies", round_trip[NATIVE], round_trip[WASM], WARM_SAMPLES);
}

// One copy is too short for the clock, so each sample averages many, including the address checks.
static void report_copies(const Guest *guest)
{
    static double request[WARM_SAMPLES], summary[WARM_SAMPLES], result[WARM_SAMPLES];
    static uint32_t output[OUTPUT_WORDS];
    uint32_t input[INPUT_WORDS];
    make_request(1, true, input);

    for (int i = -WARMUP_RUNS; i < WARM_SAMPLES; i++) {
        uint64_t start = now_ns();
        for (int n = 0; n < COPY_REPEATS; n++) {
            memcpy(guest_words(guest, guest->input_at, INPUT_WORDS), input, sizeof input);
        }
        uint64_t written = now_ns();
        for (int n = 0; n < COPY_REPEATS; n++) {
            memcpy(output, guest_words(guest, guest->output_at, SUMMARY_WORDS), SUMMARY_WORDS * sizeof(uint32_t));
            __asm__ volatile("" : : "r"(output) : "memory"); // Keeps every repeated copy.
        }
        uint64_t summarized = now_ns();
        for (int n = 0; n < COPY_REPEATS; n++) {
            memcpy(output, guest_words(guest, guest->output_at, OUTPUT_WORDS), sizeof output);
            __asm__ volatile("" : : "r"(output) : "memory");
        }
        uint64_t end = now_ns();
        if (i < 0) continue;
        request[i] = elapsed_us(start, written) / COPY_REPEATS;
        summary[i] = elapsed_us(written, summarized) / COPY_REPEATS;
        result[i] = elapsed_us(summarized, end) / COPY_REPEATS;
    }

    char title[64];
    snprintf(title, sizeof title, "buffer copies, %d samples of %d", WARM_SAMPLES, COPY_REPEATS);
    print_heading(title);
    print_row("request in, 272 bytes", NULL, request, WARM_SAMPLES);
    print_row("final read, summary only, 32 bytes", NULL, summary, WARM_SAMPLES);
    print_row("final read, with packets, 12320 bytes", NULL, result, WARM_SAMPLES);
}

int main(int argc, char **argv)
{
    if (argc != 2) {
        fputs("usage: compare <scene.wasm>\n", stderr);
        return 2;
    }

    uint32_t major, minor, patch;
    wasm_runtime_get_version(&major, &minor, &patch);
    printf("static Blood against WAMR %" PRIu32 ".%" PRIu32 ".%" PRIu32 " interpreter: %d actors, %d combat events "
           "per tick, seed %d\n",
           major, minor, patch, ACTORS, COMBAT_EVENTS, SEED);
    report_cold(argv[1]);

    static Run one_tick[2], thirty_ticks[2], longest[2];
    File file = read_file(argv[1]);
    Guest guest = open_guest(file);
    puts("\nexact output comparison");
    check_scene(&guest, 1, one_tick);
    check_scene(&guest, 30, thirty_ticks);
    check_scene(&guest, MAX_TICKS, longest);
    check_rejections(&guest);

    report_warm(&guest, 1, one_tick);
    report_warm(&guest, 30, thirty_ticks);
    report_copies(&guest);
    close_guest(&guest);
    free(file.bytes);
    puts("\nok: every native and wasm output matched");
    return 0;
}
