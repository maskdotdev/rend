#include "tiles.h"
#include "fetch.h"
#include "painter.h" // Generated from the painter's Blood exports.
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef __linux__
#include <sys/resource.h>
#endif

enum { MOST = 1024 + 256, ADDRESS = 4096, FIRST = 16384 }; // The desk knows 1,024, and some that it gave up wait to be forgotten.
enum { STACK = 8 << 20 }; // Bytes.
enum { DAMAGED = 0xffffffff, FLOOD = 0xfffffffe }; // What rend_unpack answers.

struct Tile {
    Tile *next; // among those that arrived, or before that among those that are still packed
    uint32_t ticket, most, size, room, held; // `held` belongs to the thread of the host.
    int status;
    bool large;
    uint8_t *bytes;
};

static const TileSource *sources;
static unsigned count;
static uint32_t tickets[MOST]; // 0 for a free place
static Tile *tiles[MOST]; // NULL while it is on its way
static struct { Tile *tiles[PAINTER_TILES]; unsigned count; } lent[PAINTERS];
static pthread_mutex_t door = PTHREAD_MUTEX_INITIALIZER;
static Tile *first, **last = &first;
static Tile *packed, **end = &packed;
static pthread_cond_t moved = PTHREAD_COND_INITIALIZER; // for `packed` and `closing`
static pthread_t thread;
static bool started, closing;
static Tile *heard; // taken from the list and not told yet
static void (*wake)(void);
static char said[80];

static void leave(Tile *tile) {
    if (!tile || --tile->held) return;
    free(tile->bytes);
    free(tile);
}

static unsigned place_of(uint32_t ticket) {
    unsigned i = 0;
    while (i < MOST && tickets[i] != ticket) i++;
    return i;
}

bool tile_add(Tile *tile, const void *bytes, size_t size) {
    if (tile->large || size > tile->most - tile->size) {
        tile->large = true;
        return false;
    }
    if (size > tile->room - tile->size) {
        size_t room = tile->room ? 2 * (size_t)tile->room : FIRST;
        while (room < tile->size + size) room *= 2;
        if (room > tile->most) room = tile->most;
        uint8_t *more = realloc(tile->bytes, room);
        if (!more) return false; // The fetch ends without a status.
        tile->bytes = more;
        tile->room = (uint32_t)room;
    }
    memcpy(tile->bytes + tile->size, bytes, size);
    tile->size += (uint32_t)size;
    return true;
}

// Memory that nobody writes to costs nothing.
static void unpack(Tile *tile) {
    uint8_t *plain = malloc(tile->most);
    const uint32_t size = plain ? rend_unpack(tile->bytes, tile->size, plain, tile->most) : DAMAGED;
    const bool trapped = painter_last_trap_code();
    if (size == FLOOD) tile->large = true;
    else if (size == DAMAGED || trapped) tile->status = 0;
    free(tile->bytes);
    tile->bytes = plain;
    tile->room = tile->most;
    tile->size = tile->large || !tile->status ? 0 : size;
}

static void arrive(Tile *tile) {
    if (tile->room > tile->size) { // It may stay for long.
        uint8_t *less = tile->size ? realloc(tile->bytes, tile->size) : NULL;
        if (!tile->size) free(tile->bytes);
        if (less || !tile->size) tile->bytes = less;
    }
    pthread_mutex_lock(&door);
    const bool alone = !first;
    *last = tile;
    last = &tile->next;
    pthread_mutex_unlock(&door);
    if (alone) wake();
}

// One tile at a time, so that they never need the memory of many, and none that is plain waits for one that is not.
static void *work(void *none) {
    (void)none;
#ifdef __APPLE__
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INITIATED, 0);
#elif defined(__linux__)
    setpriority(PRIO_PROCESS, 0, 5); // Of this thread alone.
#endif
    pthread_mutex_lock(&door);
    while (!closing) {
        if (!packed) {
            pthread_cond_wait(&moved, &door);
            continue;
        }
        pthread_mutex_unlock(&door);
        painter_thread_enter();
        for (;;) {
            pthread_mutex_lock(&door);
            Tile *tile = closing ? NULL : packed;
            if (!tile) break;
            packed = tile->next;
            if (!packed) end = &packed;
            tile->next = NULL;
            pthread_mutex_unlock(&door);
            unpack(tile);
            arrive(tile);
        }
        pthread_mutex_unlock(&door);
        painter_thread_leave(); // It keeps no memory while it rests.
        pthread_mutex_lock(&door);
    }
    pthread_mutex_unlock(&door);
    return NULL;
}

// Some servers send packed files without saying so.
void tile_end(Tile *tile, int status) {
    tile->status = status;
    if (status != 200 || tile->large) tile->size = 0;
    if (tile->size < 2 || tile->bytes[0] != 0x1f || tile->bytes[1] != 0x8b) {
        arrive(tile);
        return;
    }
    pthread_mutex_lock(&door);
    if (!started) {
        pthread_attr_t how;
        pthread_attr_init(&how);
        pthread_attr_setstacksize(&how, STACK);
        started = !pthread_create(&thread, &how, work, NULL);
        pthread_attr_destroy(&how);
    }
    const bool goes = started;
    if (goes) {
        *end = tile;
        end = &tile->next;
        pthread_cond_signal(&moved);
    }
    pthread_mutex_unlock(&door);
    if (goes) return;
    tile->size = 0;
    tile->status = 0;
    arrive(tile);
}

bool tiles_open(const TileSource *from, unsigned number, void (*call)(void)) {
    sources = from;
    wake = call;
    *said = 0;
    if (!fetch_open()) return false;
    count = number;
    return true;
}

bool tiles_fetch(uint32_t ticket, uint32_t source, uint32_t z, uint32_t x, uint32_t y) {
    const unsigned at = place_of(0);
    if (at == MOST || !source || source > count) return false;
    char address[ADDRESS];
    size_t n = 0;
    for (const char *from = sources[source - 1].address; *from;) {
        const bool number = *from == '{'; // The settings allow no other brackets.
        const int more = number ? snprintf(address + n, ADDRESS - n, "%u", from[1] == 'z' ? z : from[1] == 'x' ? x : y) : 1;
        if (n + (size_t)more >= ADDRESS) return false;
        if (!number) address[n] = *from;
        n += (size_t)more;
        from += number ? 3 : 1;
    }
    address[n] = 0;
    Tile *tile = calloc(1, sizeof *tile);
    if (!tile) return false;
    tile->ticket = ticket;
    tile->most = sources[source - 1].most;
    tile->held = 1;
    tickets[at] = ticket;
#ifdef REND_TRIAL
    // The trial of an update judges the game and not the network. Each tile counts as one that the server does not have.
    if (getenv("REND_TRIAL_FILE") && !getenv("REND_TRIAL_KEEP")) tile_end(tile, 204);
    else
#endif
    fetch_start(tile, ticket, address);
    return true;
}

void tiles_forget(uint32_t ticket) {
    const unsigned i = place_of(ticket);
    if (!ticket || i == MOST) return;
    tickets[i] = 0;
    if (tiles[i]) leave(tiles[i]);
    else fetch_stop(ticket);
    tiles[i] = NULL;
}

bool tiles_heard(TileNews *news) {
    for (;;) {
        if (!heard) {
            pthread_mutex_lock(&door);
            heard = first;
            first = NULL;
            last = &first;
            pthread_mutex_unlock(&door);
        }
        Tile *tile = heard;
        if (!tile) return false;
        heard = tile->next;
        const unsigned i = place_of(tile->ticket);
        if (i == MOST) { // Nobody waits for one that was forgotten meanwhile.
            leave(tile);
            continue;
        }
        const bool there = !tile->large && (tile->status == 200 || tile->status == 204 || tile->status == 404);
        *news = (TileNews){.ticket = tile->ticket, .size = tile->size, .how = there ? 0 : tile->large ? 2 : 1};
        if (there) {
            tiles[i] = tile;
            return true;
        }
        char now[sizeof said];
        if (tile->large) snprintf(now, sizeof now, "A tile is larger than its mostKiB");
        else if (tile->status) snprintf(now, sizeof now, "A tile did not come: the server said %d", tile->status);
        else snprintf(now, sizeof now, "A tile did not come");
        if (strcmp(now, said)) news->said = memcpy(said, now, sizeof said);
        tickets[i] = 0;
        leave(tile);
        return true;
    }
}

bool tiles_lend(unsigned painter, const uint32_t *wanted, unsigned number, PainterTile *out) {
    if (painter >= PAINTERS || number > PAINTER_TILES || lent[painter].count) return false;
    for (unsigned n = 0; n < number; n++) {
        const unsigned i = place_of(wanted[n]);
        if (!wanted[n] || i == MOST || !tiles[i]) {
            tiles_return(painter);
            return false;
        }
        tiles[i]->held++;
        lent[painter].tiles[lent[painter].count++] = tiles[i];
        out[n] = (PainterTile){tiles[i]->bytes, tiles[i]->size};
    }
    return true;
}

void tiles_return(unsigned painter) {
    for (unsigned n = 0; n < lent[painter].count; n++) leave(lent[painter].tiles[n]);
    lent[painter].count = 0;
}

// The painters are closed by now.
void tiles_close(void) {
    if (!count) return;
    fetch_close();
    pthread_mutex_lock(&door);
    closing = true;
    pthread_cond_signal(&moved);
    pthread_mutex_unlock(&door);
    if (started) pthread_join(thread, NULL);
    started = closing = false;
    for (Tile *tile = packed, *next; tile; tile = next) {
        next = tile->next;
        leave(tile);
    }
    packed = NULL;
    end = &packed;
    TileNews news;
    while (tiles_heard(&news)) {}
    for (unsigned i = 0; i < PAINTERS; i++) tiles_return(i);
    for (unsigned i = 0; i < MOST; i++) {
        leave(tiles[i]);
        tiles[i] = NULL;
        tickets[i] = 0;
    }
    count = 0;
}
