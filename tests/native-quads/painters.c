// Has the painters of a native player paint, without a card, a window or a game:
// painters FILES SIDE JOBS PLACES, then for each order FILE,... DATA,... paints JOBS square pieces one after another. Their places go
// round from 0, and so do the orders. FILES is the pieces.bin of an export. Each job prints its first pixel, the bytes that the heap holds more than before the first job,
// a hash of all its colors and what failed. The last line has the milliseconds that all of them took and the most bytes held.
#include "../../platform/pieces/native/painters.h"
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#ifdef __APPLE__
#include <malloc/malloc.h>
static size_t held(void) {
    malloc_statistics_t all;
    malloc_zone_statistics(NULL, &all);
    return all.size_in_use;
}
#else // The linker leads every call for memory here, also those of the painter's library.
#include <malloc.h>
static atomic_size_t sum;
void *__real_malloc(size_t);
void *__real_calloc(size_t, size_t);
void *__real_realloc(void *, size_t);
int __real_posix_memalign(void **, size_t, size_t);
void __real_free(void *);
static void *more(void *at) {
    atomic_fetch_add(&sum, malloc_usable_size(at));
    return at;
}
void *__wrap_malloc(size_t size) { return more(__real_malloc(size)); }
void *__wrap_calloc(size_t count, size_t size) { return more(__real_calloc(count, size)); }
void *__wrap_realloc(void *old, size_t size) {
    const size_t before = malloc_usable_size(old);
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
    atomic_fetch_sub(&sum, malloc_usable_size(at));
    __real_free(at);
}
static size_t held(void) { return atomic_load(&sum); }
#endif

enum { HEAD = 291, FILED = 17, COUNT = 290, FINISHED = 3 }; // Words of rend.Order in engine/src/pieces.blood.
static atomic_bool rung;
static void ring(void) { atomic_store(&rung, true); }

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
    if (argc < 7 || argc % 2 == 0) return 2;
    FILE *file = fopen(argv[1], "rb");
    if (!file || fseek(file, 0, SEEK_END)) return 2;
    const size_t size = (size_t)ftell(file);
    rewind(file);
    void *files = malloc(size);
    if (!files || fread(files, 1, size, file) != size) return 2;
    fclose(file);
    const uint32_t side = (uint32_t)atoi(argv[2]), jobs = (uint32_t)atoi(argv[3]), places = (uint32_t)atoi(argv[4]), pixels = side * side;
    static uint32_t order[HEAD + 64];
    order[0] = 1;
    order[3] = order[4] = side;
    uint32_t *color = malloc(4 * (size_t)pixels);
    uint8_t *soft = malloc(pixels);
    if (!color || !soft || !painters_open(1, files, size, ring)) return 2;
    printf("\n"); // Its buffer is not a painter's.
    const size_t before = held();
    size_t most = 0;
    double took = 0;
    for (uint32_t i = 0; i < jobs; i++) {
        char **const given = argv + 5 + 2 * (i % ((uint32_t)(argc - 5) / 2));
        order[1] = i % places;
        order[FILED] = list(given[0], order + FILED + 1, 16);
        order[COUNT] = list(given[1], order + HEAD, 64);
        const PainterJob job = {.ticket = i + 1, .stage = FINISHED, .width = side, .height = side, .band = side, .order = order,
                                .words = HEAD + order[COUNT], .color = (uint8_t *)color, .soft = soft};
        memset(color, 0, 4 * (size_t)pixels);
        painters_listen();
        atomic_store(&rung, false);
        const double began = now();
        if (!painters_paint(0, &job)) return 1;
        while (!atomic_load(&rung)) usleep(50);
        took += now() - began;
        PainterNews news;
        if (!painters_heard(0, &news) || !news.ended) return 1;
        const size_t more = held() - before;
        if (more > most) most = more;
        uint32_t hash = 2166136261u;
        for (uint32_t p = 0; p < pixels; p++) hash = (hash ^ color[p]) * 16777619u;
        printf("%u %zu %u %s\n", color[0], more, hash, news.failed ? news.failed : "");
    }
    painters_close();
    printf("%.1f %zu\n", took, most);
    return 0;
}
