// Replay the actual Mac proof frames in memory. Time only the draw on
// this thread. The shell, simulation, capture and disk stay outside it.
#include "siege.h"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <zlib.h>

#ifdef SIEGE_GRAND
enum { FIGHTERS = 100000, WORDS = 301056 };
#else
enum { FIGHTERS = 10000, WORDS = 32768 };
#endif
enum { TICK = 2, MODE = 20, SELECTED = 21, CAMERA = 128 + FIGHTERS * 3, UNLIT = CAMERA + 4, LIGHT = 18 };
enum { CACHE = WORDS * 11, PIXELS = 1536 * 864, ROUNDS = 12, REPEATS = 4 };
static uint32_t state[WORDS], original[WORDS], cache[CACHE], picture[PIXELS], reference[PIXELS];
static uint32_t art[512 * 1024], art_words;

static void require(int ok, const char *what) {
    if (!ok) {
        fprintf(stderr, "siege lighting, tick %u: %s\n", state[TICK], what);
        exit(1);
    }
}

// The driver supplies exactly the bytes covered by the recorded hashes.
// First the deflated field, then pairs of state and RGBA picture.
static void read_bytes(void *dst, size_t n) {
    require(fread(dst, 1, n, stdin) == n, "missing or truncated input");
}

static void load_art(size_t size) {
    require(size > 4 && size - 4 <= sizeof picture, "invalid field size");
    read_bytes(&art_words, 4);
    require(art_words && art_words <= sizeof art / 4, "invalid art header");
    read_bytes(picture, size - 4);
    uLong bytes = art_words * 4;
    require(uncompress((Bytef *)art, &bytes, (const Bytef *)picture, size - 4) == Z_OK &&
        bytes == art_words * 4 && siege_prepare(art, art_words, 0) == 1, "could not prepare the field");
}

static void draw(void) {
    require(siege_draw(state, WORDS, art, art_words, state[MODE], state[SELECTED],
        UINT32_MAX, UINT32_MAX, picture, PIXELS) == 1, "invalid draw");
}

static void lighting(uint32_t off) {
    if (state[UNLIT] != off)
        require(siege_event(LIGHT, 0, 0, state, WORDS, cache, CACHE) == 1, "could not toggle lighting");
    require(state[UNLIT] == off, "incorrect lighting mode");
}

static uint64_t cpu_ns(void) {
    struct timespec ts;
    require(!clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts), "missing thread clock");
    return (uint64_t)ts.tv_sec * 1000000000 + ts.tv_nsec;
}

static void measure(unsigned index, uint32_t tick) {
    read_bytes(state, sizeof state);
    read_bytes(reference, sizeof reference);
    require(state[TICK] == tick && state[UNLIT] == 0, "expected a lit tour frame");
    memcpy(original, state, sizeof state);
    draw();
    require(!memcmp(reference, picture, sizeof picture), "pixels differ from the Mac capture");
    lighting(1);
    draw();
    int changed = 0;
    for (int i = 0; i < PIXELS; i++) changed += picture[i] != reference[i];
    require(changed > 0, "lighting left every pixel unchanged");

    // Change which variant goes first each round, and again at each frame.
    double samples[2][ROUNDS];
    for (unsigned i = 0; i < ROUNDS; i++) {
        for (unsigned j = 0; j < 2; j++) {
            unsigned off = (i + j + index) % 2;
            lighting(off);
            uint64_t start = cpu_ns();
            for (int k = 0; k < REPEATS; k++) draw();
            samples[off][i] = (double)(cpu_ns() - start) / (1e6 * REPEATS);
        }
    }
    lighting(0);
    draw();
    require(!memcmp(reference, picture, sizeof picture), "restoring lighting changed the picture");
    require(!memcmp(state, original, sizeof state), "the benchmark changed the battle");
    int zoom = state[CAMERA] >> 31 ? 12 : state[CAMERA] ? 3 : 1;
    printf("%s{\"tick\":%u,\"zoom\":%d,\"changedPixels\":%d", index ? ",\n" : "", tick, zoom, changed);
    for (int m = 0; m < 2; m++) {
        printf(",\"%s\":[", m ? "unlitMs" : "litMs");
        for (int i = 0; i < ROUNDS; i++) printf("%s%.6f", i ? "," : "", samples[m][i]);
        putchar(']');
    }
    puts("}");
}

int main(int argc, char **argv) {
    if (argc < 3) return 2;
    (void)game_thread_enter();
    load_art(strtoul(argv[1], NULL, 10));
    printf("{\"rounds\":%d,\"drawsPerRound\":%d,\"frames\":[\n", ROUNDS, REPEATS);
    for (int i = 2; i < argc; i++) measure(i - 2, (uint32_t)strtoul(argv[i], NULL, 10));
    require(fgetc(stdin) == EOF, "unexpected trailing frame data");
    puts("]}");
    game_thread_leave();
}
