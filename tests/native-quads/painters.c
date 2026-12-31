// Has the painters of a native player paint, without a card, a window or a game:
// painters FILES SIDE PAINTERS JOBS PLACES, then for each order FILE,... DATA,... paints JOBS square pieces one after another. Their places go
// round from 0, and so do the painters and the orders. FILES is the pieces.bin of an export. Each job prints its first pixel, the bytes that the heap holds more than before the first job,
// a hash of all its colors, which optional tiles could change it and what failed. The last line has the milliseconds that all of them
// took, the most bytes held and those after the painters closed. With tiles each piece has one that is empty and 32 that never came.
#include "../../platform/pieces/native/painters.h"
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#ifdef __APPLE__
#include <malloc/malloc.h>
static long long held(void) {
    malloc_statistics_t all;
    malloc_zone_statistics(NULL, &all);
    return (long long)all.size_in_use;
}
#else // The linker leads every call for memory here, also those of the painter's library.
#include <malloc.h>
static atomic_llong sum;
void *__real_malloc(size_t);
void *__real_calloc(size_t, size_t);
void *__real_realloc(void *, size_t);
int __real_posix_memalign(void **, size_t, size_t);
void __real_free(void *);
static void *more(void *at) {
    atomic_fetch_add(&sum, (long long)malloc_usable_size(at));
    return at;
}
void *__wrap_malloc(size_t size) { return more(__real_malloc(size)); }
void *__wrap_calloc(size_t count, size_t size) { return more(__real_calloc(count, size)); }
void *__wrap_realloc(void *old, size_t size) {
    const long long before = (long long)malloc_usable_size(old);
    void *at = __real_realloc(old, size);
    if (at || !size) atomic_fetch_sub(&sum, before);
    return more(at);
}
int __wrap_posix_memalign(void **at, size_t align, size_t size) {
    const int failed = __real_posix_memalign(at, align, size);
    if (!failed) more(*at);
    return failed;
}
void __wrap_free(void *at) {
    atomic_fetch_sub(&sum, (long long)malloc_usable_size(at));
    __real_free(at);
}
static long long held(void) { return atomic_load(&sum); }
#endif

enum { HEAD = 291, FINAL_END = 14, OPTIONS_END = 15, FILED = 17, COUNT = 290, FINISHED = 3 }; // Words of rend.Order in engine/src/pieces.blood.
static atomic_bool rung;
static void ring(void) { atomic_store(&rung, true); }

#ifdef REND_PIECES_BLOCKS
#undef rend_pack // Only painters.c is built with another name for it.
#include "painter.h"
// painters.c calls this. At place 5 it gives Blood the same memory to read and to write, which traps.
uint32_t faulty_pack(uint32_t *color, size_t colors, const uint8_t *soft, size_t softs, uint32_t *packed, size_t packs, uint32_t width,
                     uint32_t rows, uint32_t hue, uint32_t beside);
static uint32_t place;
uint32_t faulty_pack(uint32_t *color, size_t colors, const uint8_t *soft, size_t softs, uint32_t *packed, size_t packs, uint32_t width,
                     uint32_t rows, uint32_t hue, uint32_t beside) {
    return rend_pack(color, colors, soft, softs, place == 5 ? color : packed, packs, width, rows, hue, beside);
}
#endif

static uint32_t list(const char *text, uint32_t *out, uint32_t most) {
    uint32_t n = 0;
    for (char *end; *text && n < most; text = *end ? end + 1 : end) out[n++] = (uint32_t)strtoul(text, &end, 10);
    return n;
}

static double now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (double)t.tv_sec * 1e3 + (double)t.tv_nsec / 1e6;
}

int main(int argc, char **argv) {
    if (argc < 8 || argc % 2) return 2;
    FILE *file = fopen(argv[1], "rb");
    if (!file || fseek(file, 0, SEEK_END)) return 2;
    const size_t size = (size_t)ftell(file);
    rewind(file);
    void *files = malloc(size);
    if (!files || fread(files, 1, size, file) != size) return 2;
    fclose(file);
    const uint32_t side = (uint32_t)atoi(argv[2]), painters = (uint32_t)atoi(argv[3]), jobs = (uint32_t)atoi(argv[4]),
                   places = (uint32_t)atoi(argv[5]), pixels = side * side;
    static uint32_t order[HEAD + 64];
    order[0] = 1;
    order[3] = order[4] = side;
    PainterJob job = {.stage = FINISHED, .width = side, .height = side, .band = side, .order = order};
#ifdef REND_PIECES_TILES
    static const PainterTile none;
    order[FINAL_END] = job.tiled = 1;
    order[OPTIONS_END] = 33;
    job.tiles = &none;
#endif
#ifdef REND_PIECES_BLOCKS
    job.pack[0] = 4; // BC7
    job.pack[1] = 5; // BC4
#endif
    uint32_t *color = malloc(4 * (size_t)pixels);
    uint8_t *soft = malloc(pixels);
    if (!color || !soft || !painters_open(painters, files, size, ring)) return 2;
    printf("\n"); // Its buffer is not a painter's.
    const long long before = held();
    long long most = 0;
    double took = 0;
    for (uint32_t i = 0; i < jobs; i++) {
        char **const given = argv + 6 + 2 * (i % ((uint32_t)(argc - 6) / 2));
        order[1] = i % places;
        order[FILED] = list(given[0], order + FILED + 1, 16);
        order[COUNT] = list(given[1], order + HEAD, 64);
        job.ticket = i + 1;
        job.words = HEAD + order[COUNT];
        job.color = (uint8_t *)color;
        job.soft = soft;
#ifdef REND_PIECES_BLOCKS
        place = order[1];
#endif
        memset(color, 0, 4 * (size_t)pixels);
        painters_listen();
        atomic_store(&rung, false);
        const double began = now();
        if (!painters_paint(i % painters, &job)) return 1;
        while (!atomic_load(&rung)) usleep(50);
        took += now() - began;
        PainterNews news;
        if (!painters_heard(i % painters, &news) || !news.ended) return 1;
        const long long more = held() - before;
        if (more > most) most = more;
        uint32_t hash = 2166136261u;
        for (uint32_t p = 0; p < pixels; p++) hash = (hash ^ color[p]) * 16777619u;
        printf("%u %lld %u %u %s\n", color[0], more, hash, news.asked ? news.misses : 0, news.failed ? news.failed : "");
    }
    painters_close();
    printf("%.1f %lld %lld\n", took, most, held() - before);
    return 0;
}
