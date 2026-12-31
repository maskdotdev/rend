// Has the library of a native player open its pictures, without a card, a window or a game:
// library FILE FORMAT ROUNDS TOGETHER REFUSED [OPENS] opens every picture ROUNDS times in turn, TOGETHER at once. FILE is the library.bin of an
// export. With REFUSED the system has no memory for the opener's allocation of that number in each odd picture until the last round, or for all
// with 0. All of it happens OPENS times, each with a new thread. Each picture prints its number, whether it came, a hash of all its copies and the bytes
// that the heap holds more than before. The last line has the milliseconds of all, the most bytes held and those after the end.
// library.c is built with another name for malloc, so that only the opener's own calls are counted for REFUSED.
#include "../../platform/pieces/native/library.h"
#include <errno.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#undef malloc

static _Thread_local uint32_t asked, refused; // Allocations of the opener for this picture, and which one fails.
void *host_malloc(size_t size);
#ifdef __APPLE__
#include <malloc/malloc.h>
void *host_malloc(size_t size) { return malloc(size); }
static long long held(void) {
    malloc_statistics_t all;
    malloc_zone_statistics(NULL, &all);
    return (long long)all.size_in_use;
}
#else // The linker leads every call for memory here, also those of the opener.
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
static bool none(void) { return ++asked == refused; }
void *host_malloc(size_t size) { return more(__real_malloc(size)); }
void *__wrap_malloc(size_t size) { return none() ? NULL : more(__real_malloc(size)); }
void *__wrap_calloc(size_t count, size_t size) { return more(__real_calloc(count, size)); }
void *__wrap_realloc(void *old, size_t size) {
    const long long before = (long long)malloc_usable_size(old);
    void *at = none() ? NULL : __real_realloc(old, size);
    if (at || !size) atomic_fetch_sub(&sum, before);
    return at ? more(at) : NULL;
}
int __wrap_posix_memalign(void **at, size_t align, size_t size) {
    const int failed = none() ? ENOMEM : __real_posix_memalign(at, align, size);
    if (!failed) more(*at);
    return failed;
}
void __wrap_free(void *at) {
    atomic_fetch_sub(&sum, (long long)malloc_usable_size(at));
    __real_free(at);
}
static long long held(void) { return atomic_load(&sum); }
#endif

enum { MOST = 8, UPLOAD = 2, LOAD }; // library.blood numbers them so.

typedef struct { uint32_t ticket, picture, wide, high, strip, came, sent, hash; bool told, failed, done; } Picture; // On its way.

static Picture ways[MOST];
static uint8_t *file;
static size_t size, head;
static uint32_t count, format, refuse, rounds, tries[4096], together, next, end, tickets;
static long long before, most;
static uint64_t now;

bool library_read(size_t at, size_t bytes, void *to) {
    if (at > size || bytes > size - at) return false;
    memcpy(to, file + at, bytes);
    asked = refused = 0;
    if (!refuse || at < head) return true;
    const uint32_t *places = (const uint32_t *)(const void *)(file + 4) + 3 * count;
    for (uint32_t i = 1; i < count; i += 2) if (places[2 * i] == at - head && ++tries[i] % rounds) refused = refuse;
    return true;
}
bool library_room(size_t bytes, LibraryRoom *room) { return (room->bytes = host_malloc(bytes)) != NULL; }
void library_leave(LibraryRoom room) { free(room.bytes); }
void library_copy(LibraryRoom room, const LibraryCopy *copy) {
    // The test puts each picture eight pixels farther along the sheet, before reducing it.
    const uint32_t slot = (copy->x << copy->level) / 8;
    if (slot >= together || !ways[slot].ticket) abort();
    Picture *p = &ways[slot];
    for (size_t i = 0; i < copy->size; i++) p->hash = (p->hash ^ room.bytes[copy->at + i]) * 16777619u;
}
uint64_t library_clock(void) { return now += 5000000; } // Every call of library_fill may do something.
void library_say(const char *what, bool damaged) { fprintf(stderr, "%s: %s\n", damaged ? "damaged" : "refused", what); }

static Picture *way(uint32_t ticket) {
    for (unsigned i = 0; i < MOST; i++) if (ways[i].ticket == ticket) return &ways[i];
    abort();
}

// Asks for one picture after another and sends each strip to the card as soon as it came.
uint32_t library_ask(LibraryCall call, uint32_t a, uint32_t b, uint32_t act[8]) {
    if (call == LIBRARY_BUDGET) return 0;
    if (call == LIBRARY_ARRIVED) { way(a)->came += b; way(a)->told |= !b; return 1; } // Its file is told of with 0 rows.
    if (call == LIBRARY_FAILED) { way(a)->failed = way(a)->done = true; return 0; }
    if (call == LIBRARY_DECODE) {
        for (unsigned i = 0; i < MOST; i++) if (ways[i].ticket && ways[i].told) { ways[i].told = false; return ways[i].ticket; }
        return 0;
    }
    if (b == UINT32_MAX) return 0;
    for (unsigned i = 0; i < MOST; i++) {
        Picture *p = &ways[i];
        if (!p->ticket || p->done || p->sent == p->came) continue;
        const uint32_t left = p->high - p->sent, rows = left < p->strip ? left : p->strip;
        act[0] = p->ticket;
        act[1] = p->sent;
        act[2] = rows;
        act[3] = i;
        act[4] = p->wide;
        act[5] = p->done = (p->sent += rows) == p->high;
        act[6] = p->strip;
        return UPLOAD;
    }
    for (unsigned i = 0; i < together && next < end; i++) {
        if (ways[i].ticket) continue;
        const uint32_t picture = next++ % count, more = format ? 31 : 7, sides = ((const uint32_t *)(const void *)(file + 4))[3 * picture + 1];
        const uint32_t wide = ((sides & 0xffff) + more) & ~more, high = ((sides >> 16) + more) & ~more;
        ways[i] = (Picture){.ticket = ++tickets, .picture = picture, .wide = wide, .high = high, .strip = 262144 / wide & ~more, .hash = 2166136261u};
        act[0] = tickets;
        act[1] = picture;
        act[2] = 0;
        return LOAD;
    }
    return 0;
}

static double clock_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (double)t.tv_sec * 1e3 + (double)t.tv_nsec / 1e6;
}

int main(int argc, char **argv) {
    if (argc < 6) return 2;
    FILE *from = fopen(argv[1], "rb");
    if (!from || fseek(from, 0, SEEK_END)) return 2;
    size = (size_t)ftell(from);
    rewind(from);
    if (!(file = host_malloc(size)) || fread(file, 1, size, from) != size) return 2;
    fclose(from);
    memcpy(&count, file, 4);
    head = (4 + 20 * (size_t)count + 15) & ~(size_t)15;
    format = (uint32_t)atoi(argv[2]);
    rounds = (uint32_t)atoi(argv[3]);
    end = count * rounds;
    together = (uint32_t)atoi(argv[4]);
    refuse = (uint32_t)atoi(argv[5]);
    if (!rounds || !together || together > MOST || count > 4096) return 2;
    printf("\n"); // Its buffer is not the opener's.
    before = held();
    const double began = clock_ms();
    for (int opens = argc > 6 ? atoi(argv[6]) : 1; opens > 0; opens--) {
        if (!library_open(size)) return 1;
        library_card(format);
        next = 0;
        for (uint32_t ended = 0; ended < end;) {
            library_fill(true, 0);
            for (unsigned i = 0; i < together; i++) {
                Picture *p = &ways[i];
                if (!p->ticket || !p->done) continue;
                const long long more = held() - before;
                if (more > most) most = more;
                printf("%u %d %u %lld\n", p->picture, !p->failed, p->failed ? 0 : p->hash, more);
                *p = (Picture){0};
                ended++;
            }
            usleep(20);
        }
        library_close();
    }
    const double took = clock_ms() - began;
    printf("%.1f %lld %lld\n", took, most, held() - before);
    return 0;
}
