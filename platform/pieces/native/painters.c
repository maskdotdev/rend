#include "painters.h"
#include "painter.h" // Generated from the painter's Blood exports.
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef __linux__
#include <sys/resource.h>
#endif

enum { FILES = 16, BAND = 65536, STACK = 8 << 20, FINAL = 3, // Pixels of a band, bytes, and the stage of a finished piece.
    BARRED = 1, OVER = 2 }; // Answers of platform/pieces/src/traps.blood.

typedef struct {
    pthread_t thread;
    pthread_cond_t given;
    PainterJob job; // Its order lies in `order`.
    rend_Order order;
    bool started, waiting; // For its thread to take the job.
    uint64_t box, before, began; // Its painter, and what its thread had asked for before that began and right after. Only for its thread.
    PainterNews news;
    atomic_uint stopped;
#ifdef REND_PIECES_TILES
    PainterTile tiles[PAINTER_TILES];
    uint32_t spans[2 * PAINTER_TILES];
    uint8_t *tiled; // All tiles of a job in one piece, as Blood takes them. It grows with them.
    size_t held;
#endif
} Artist;

static Artist *artists;
static unsigned count;
static pthread_mutex_t door = PTHREAD_MUTEX_INITIALIZER;
static bool closing;
static atomic_bool told;
static void (*wake)(void);
static const uint32_t *places;
static const uint8_t *bytes;
static size_t numbers, length;
static pieces_Traps traps; // Behind the door.
static char told_traps[sizeof traps.rows / sizeof *traps.rows][400]; // They stay, because a host keeps what it was told.

static void tell(Artist *me, uint32_t rows, bool soft, bool ended, const char *failed) {
    pthread_mutex_lock(&door);
    me->news.rows += rows;
    me->news.soft |= soft;
    me->news.ended |= ended;
    if (failed) me->news.failed = failed;
    pthread_mutex_unlock(&door);
    if (ended && !atomic_exchange(&told, true)) wake(); // Its rows can wait for the next picture, a painter without work cannot.
}

#ifdef REND_PIECES_TILES
static bool lay(Artist *me, size_t *size) {
    size_t all = 0;
    for (uint32_t i = 0; i < me->job.tiled; i++) all += me->tiles[i].size;
    if (all > me->held || (all && me->held > 1 << 20 && me->held / 4 > all)) { // One large piece does not keep its memory for ever.
        free(me->tiled);
        me->tiled = malloc(all);
        me->held = me->tiled ? all : 0;
        if (!me->tiled) return false;
    }
    size_t at = 0;
    for (uint32_t i = 0; i < me->job.tiled; i++) {
        const PainterTile *tile = &me->tiles[i];
        me->spans[2 * i] = (uint32_t)at;
        me->spans[2 * i + 1] = tile->size;
        if (tile->size) memcpy(me->tiled + at, tile->bytes, tile->size);
        at += tile->size;
    }
    *size = at;
    return true;
}
#define LAID me->spans, 2 * job->tiled, me->tiled, tiled
#else
#define LAID NULL, 0, NULL, 0
#endif

#ifdef REND_PIECES_BLOCKS
typedef struct { uint32_t color[BAND]; uint8_t soft[BAND]; uint32_t packed[BAND / 8]; } Band; // before it goes into the job's memory
#endif

// Whether the last call into Blood trapped, and what that said. Any other call forgets it, so this comes right after each one.
static const char *trapped(Artist *me) {
    if (!painter_last_trap_code()) return NULL;
    char said[sizeof *told_traps];
    const char *why = painter_last_trap_msg();
    snprintf(said, sizeof said, "The painter stopped at a piece, which is not painted again. %s", why ? why : "a trap");
    pthread_mutex_lock(&door);
    char *to = told_traps[rend_painter_trapped(&traps, 1, &me->order, 1, me->job.stage, me->before)];
    memcpy(to, said, sizeof said);
    pthread_mutex_unlock(&door);
    return to;
}

static const char *paint(Artist *me, void **room) {
    const PainterJob *job = &me->job;
    const char *trap;
    uint32_t table[3 * FILES];
    if (atomic_load(&me->stopped) == job->ticket) return NULL;
#ifdef REND_PIECES_BLOCKS
    if (!*room) *room = malloc(sizeof(Band));
    Band *scratch = *room;
    if (!scratch) return "No memory for the painter";
#else
    (void)room;
#endif
    if (!me->box) {
        me->before = rend_painter_heap();
        me->box = rend_painter_new();
        if ((trap = trapped(me))) return trap;
        if (!me->box) return "The painter does not begin";
        me->began = rend_painter_heap();
    }
#ifdef REND_PIECES_TILES
    size_t tiled = 0;
    if (!lay(me, &tiled)) return "No memory for the tiles of a piece";
#endif
    const uint32_t files = rend_gather(me->box, &me->order, 1, job->stage, places, numbers, bytes, length, LAID, table, 3 * FILES);
    if ((trap = trapped(me))) return trap;
    if (files > FILES) return "A piece needs files that the project does not have, too many or more than pieces.filesMiB";
    for (uint32_t y = 0; y < job->height; y += job->band) {
        if (atomic_load(&me->stopped) == job->ticket) return NULL;
        const uint32_t rows = job->height - y < job->band ? job->height - y : job->band, pixels = rows * job->width;
        const size_t at = (size_t)y * job->width;
        uint32_t *color = (uint32_t *)job->color + at;
        uint8_t *soft = job->soft ? job->soft + at : NULL;
#ifdef REND_PIECES_BLOCKS
        if (job->pack[0]) color = scratch->color;
        if (soft && job->pack[1]) soft = scratch->soft;
#endif
        const uint32_t got = rend_paint(me->box, &me->order, 1, job->stage, y, y + rows, table, 3 * files, bytes, length, LAID,
                                        color, pixels, soft, soft ? pixels : 0);
        if ((trap = trapped(me))) return trap;
        if (!got) return "The painter refused a piece";
        const bool plain = got == 1 && soft; // Both kinds of blocks and pixels say 255 everywhere with these bytes.
        if (plain && !job->pack[1]) memset(soft, 255, pixels);
#ifdef REND_PIECES_BLOCKS
        if (job->pack[0] || job->pack[1]) {
            // Blocks fill their last column and row. Those of a row of blocks lie together.
            const size_t wide = (job->width + 3) & ~3u, whole = wide * ((rows + 3) & ~3u);
            const uint32_t beside = soft && !plain ? job->pack[1] : 0;
            if (job->pack[0] || beside) {
                const uint32_t packed = rend_pack(color, job->pack[0] ? BAND : pixels, soft, soft ? pixels : 0, scratch->packed, BAND / 8,
                                                  job->width, rows, job->pack[0], beside);
                if ((trap = trapped(me))) return trap;
                if (!packed) return "A piece has no blocks";
            }
            if (job->pack[0]) memcpy(job->color + y * wide, color, whole);
            if (beside) memcpy(job->soft + y * wide / 2, scratch->packed, whole / 2);
            else if (soft && job->pack[1]) memset(job->soft + y * wide / 2, 255, whole / 2);
        }
#endif
#ifdef REND_PIECES_TILES
        if (job->stage == FINAL && y + rows == job->height) { // It comes with the last rows, so that the desk knows it once the piece is whole.
            const uint32_t misses = rend_misses(me->box, &me->order, 1, table, 3 * files, bytes, length, LAID);
            if ((trap = trapped(me))) return trap; // Every mask is valid, also zero and all bits.
            pthread_mutex_lock(&door);
            me->news.misses = misses;
            me->news.asked = true;
            pthread_mutex_unlock(&door);
        }
#endif
        tell(me, rows, got > 1, false, NULL);
    }
    return NULL;
}

static void *work(void *given) {
    Artist *me = given;
#ifdef __APPLE__
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INITIATED, 0); // Somebody waits for it, but the picture goes first.
#elif defined(__linux__)
    setpriority(PRIO_PROCESS, 0, 5); // Of this thread alone.
#endif
    painter_thread_enter();
    void *room = NULL;
    for (;;) {
        pthread_mutex_lock(&door);
        while (!me->waiting && !closing) pthread_cond_wait(&me->given, &door);
        const bool leave = closing;
        me->waiting = false;
        const uint32_t bar = leave ? 0 : rend_painter_bar(&traps, 1, &me->order, 1, me->job.stage);
        pthread_mutex_unlock(&door);
        if (leave) break;
        const char *failed = bar == OVER ? "The painter stopped at too many pieces and paints nothing more until the game starts again"
            : bar ? "The painter does not try a piece again that stopped it" : paint(me, &room);
        if (me->box && bar != BARRED && (failed || rend_painter_full(me->began))) {
            rend_painter_drop(me->box); // It begins anew with its next job.
            me->box = 0;
        }
        tell(me, 0, false, true, failed);
    }
    if (me->box) rend_painter_drop(me->box);
    free(room);
#ifdef REND_PIECES_TILES
    free(me->tiled);
#endif
    painter_thread_leave();
    return NULL;
}

bool painters_open(unsigned want, const void *files, size_t size, void (*call)(void)) {
    const uint32_t *words = files;
    if (artists || !want || want > PAINTERS || size < 4 || size / 8 < words[0]) return false;
    const size_t head = (4 + 8 * (size_t)words[0] + 15) & ~(size_t)15;
    if (size < head) return false;
    places = words + 1;
    numbers = 2 * (size_t)words[0];
    bytes = (const uint8_t *)files + head;
    length = size - head;
    artists = calloc(want, sizeof *artists);
    if (!artists) return false;
    count = want;
    wake = call;
    atomic_store(&told, false);
    closing = false;
    memset(&traps, 0, sizeof traps);
    for (unsigned i = 0; i < want; i++) pthread_cond_init(&artists[i].given, NULL);
    return true;
}

bool painters_paint(unsigned painter, const PainterJob *job) {
    if (painter >= count || job->words > sizeof(rend_Order) / 4 || job->tiled > PAINTER_TILES) return false;
    Artist *me = &artists[painter];
    if (!me->started) {
        pthread_attr_t how;
        pthread_attr_init(&how);
        pthread_attr_setstacksize(&how, STACK);
        me->started = !pthread_create(&me->thread, &how, work, me);
        pthread_attr_destroy(&how);
        if (!me->started) return false;
    }
    // It has ended, so nobody else looks at these.
    me->job = *job;
    me->job.order = NULL;
    me->job.tiles = NULL;
#ifdef REND_PIECES_TILES
    if (job->tiled) memcpy(me->tiles, job->tiles, job->tiled * sizeof *job->tiles);
#endif
    memcpy(&me->order, job->order, job->words * sizeof(uint32_t));
    pthread_mutex_lock(&door);
    me->news = (PainterNews){.ticket = job->ticket};
    me->waiting = true;
    pthread_cond_signal(&me->given);
    pthread_mutex_unlock(&door);
    return true;
}

void painters_stop(uint32_t ticket) {
    for (unsigned i = 0; i < count; i++) if (artists[i].news.ticket == ticket) atomic_store(&artists[i].stopped, ticket);
}

void painters_listen(void) { atomic_store(&told, false); }

bool painters_heard(unsigned painter, PainterNews *news) {
    if (painter >= count) return false;
    Artist *me = &artists[painter];
    pthread_mutex_lock(&door);
    *news = me->news;
    me->news.rows = 0;
    me->news.soft = me->news.ended = me->news.asked = false;
    me->news.failed = NULL;
    pthread_mutex_unlock(&door);
    return news->rows || news->ended;
}

void painters_close(void) {
    if (!artists) return;
    pthread_mutex_lock(&door);
    closing = true;
    for (unsigned i = 0; i < count; i++) {
        atomic_store(&artists[i].stopped, artists[i].news.ticket);
        pthread_cond_signal(&artists[i].given);
    }
    pthread_mutex_unlock(&door);
    for (unsigned i = 0; i < count; i++) {
        if (artists[i].started) pthread_join(artists[i].thread, NULL);
        pthread_cond_destroy(&artists[i].given);
    }
    free(artists);
    artists = NULL;
    count = 0;
}
