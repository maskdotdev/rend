#include "pieces.h"
#include "cartridge.h"
#include "../pieces/native/painters.h"
#ifdef REND_PIECES_TILES
#include "../pieces/native/tiles.h"
#endif
#include <SDL3/SDL.h>
#include <stdlib.h>
#include <string.h>
#if defined(SDL_PLATFORM_APPLE) || defined(SDL_PLATFORM_LINUX)
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#define MAPPED 1 // Pages that no painter reads never leave the disk.
#endif

enum { DROP = 1, UPLOAD, PAINT, FETCH, FORGET, ACT = 8, JOBS = 2 * PAINTERS, SIDE = SESSION_PIECES_SIDE, ROUND = 3000000, STILL = 20000000 }; // Nanoseconds.

// The memory of one stage. The job and its painter hold it, and it goes with the last. `soft` is where the second values begin.
typedef struct { size_t soft; unsigned held; _Alignas(16) uint8_t bytes[]; } Sheet;

struct Pieces {
    Game *game;
    Quads *quads;
    Slice world, desk;
    void *files;
    size_t size;
    uint32_t cells, pack[2], spent; // Microseconds.
    uint64_t last;
    bool begun, steady, painters;
    uint32_t list; // where the desk keeps the tickets of the tiles for a job, in words
    struct { uint32_t ticket; Sheet *sheet; } jobs[JOBS];
    Sheet *painting[PAINTERS];
    const char *said; // It tries again for as long as the piece is in view.
};

#define DESK p->desk.at, 1
#define ASK(method, ...) ask(p, method, (uint32_t[]){__VA_ARGS__}, sizeof((uint32_t[]){__VA_ARGS__}) / sizeof(uint32_t), error)

static uint32_t ask(Pieces *p, Method method, uint32_t *cells, size_t count, char *error) {
    return !*error && vm_call(p->game, method, cells, count, error) ? cells[0] : 0;
}

static bool refuse(char *error, const char *why) {
    if (!*error) SDL_strlcpy(error, why, REND_ERROR);
    return false;
}

static uint32_t milliseconds(void) { return (uint32_t)SDL_GetTicks(); }

static void leave(Sheet *sheet) { if (sheet && !--sheet->held) free(sheet); }

static unsigned job_of(const Pieces *p, uint32_t ticket) {
    unsigned i = 0;
    while (i < JOBS && p->jobs[i].ticket != ticket) i++;
    return i;
}

static void finish(Pieces *p, uint32_t ticket) {
    const unsigned i = job_of(p, ticket);
    if (i == JOBS) return;
    leave(p->jobs[i].sheet);
    p->jobs[i].ticket = 0;
    p->jobs[i].sheet = NULL;
}

static bool paint(Pieces *p, const uint32_t *act) {
    const uint32_t width = act[4], height = act[5];
    const size_t pixels = (size_t)width * height, blocks = (size_t)((width + 3) & ~3u) * ((height + 3) & ~3u);
    const size_t colors = p->pack[0] ? blocks : 4 * pixels, soft = !SESSION_PIECES_BESIDE ? 0 : p->pack[1] ? blocks / 2 : pixels;
    const unsigned i = job_of(p, 0);
    if (i == JOBS || act[1] >= SESSION_PIECES_PAINTERS || p->painting[act[1]]) return false;
    Sheet *sheet = malloc(sizeof *sheet + colors + soft);
    if (!sheet) return false;
    *sheet = (Sheet){.soft = colors, .held = 2};
    PainterJob job = {
        .ticket = act[0], .stage = act[2], .width = width, .height = height, .band = act[6], .pack = {p->pack[0], p->pack[1]},
        .order = vm_view(p->game, p->desk) + ACT, .words = act[3], .color = sheet->bytes, .soft = soft ? sheet->bytes + colors : NULL,
    };
#ifdef REND_PIECES_TILES
    PainterTile tiles[PAINTER_TILES];
    const bool laid = tiles_lend(act[1], vm_view(p->game, p->desk) + p->list, act[7], tiles);
    job.tiles = tiles;
    job.tiled = act[7];
    if (!laid || !painters_paint(act[1], &job)) {
        if (laid) tiles_return(act[1]);
#else
    if (!painters_paint(act[1], &job)) {
#endif
        free(sheet);
        return false;
    }
    p->jobs[i].ticket = act[0];
    p->jobs[i].sheet = p->painting[act[1]] = sheet;
    return true;
}

static void copy(Pieces *p, const uint32_t *act) {
    const uint32_t y = act[1], second = act[5];
    const unsigned i = job_of(p, act[0]);
    if (i == JOBS) return;
    // A row of blocks has four of the picture.
    const bool blocks = p->pack[second];
    const uint32_t width = blocks ? (act[4] + 3) & ~3u : act[4], rows = blocks ? (act[2] + 3) & ~3u : act[2];
    const size_t row = blocks ? (size_t)width / (second ? 2 : 1) : (size_t)width * (second ? 1 : 4);
    const Sheet *sheet = p->jobs[i].sheet;
    quads_piece(p->quads, second, act[3], y, width, rows, sheet->bytes + (second ? sheet->soft : 0) + y * row);
}

// Without `began` nothing goes to the card. A painter that is done gets its next piece at once, whatever the display does.
static bool work(Pieces *p, uint64_t began, char *error) {
    bool shown = false;
    while (!*error) {
        const uint32_t busy = began ? (uint32_t)((SDL_GetTicksNS() - began) / 1000) : UINT32_MAX;
        const uint32_t what = ASK(VM_DESK_NEXT, p->world.at, p->world.words, DESK, milliseconds(), busy);
        uint32_t act[ACT];
        if (*error) break;
        memcpy(act, vm_view(p->game, p->desk), sizeof act); // The next call may move it.
        if (what == DROP) {
            finish(p, act[0]);
            painters_stop(act[0]);
        } else if (what == UPLOAD) {
            copy(p, act);
            p->spent = (uint32_t)((SDL_GetTicksNS() - began) / 1000); // What a painter needs to begin comes later and does not count.
            if (!act[6]) continue;
            finish(p, act[0]);
            shown = true;
        } else if (what == PAINT) {
            if (!paint(p, act)) ASK(VM_DESK_ENDED, DESK, act[1], act[0], 1, milliseconds());
#ifdef REND_PIECES_TILES
        } else if (what == FETCH) {
            if (!tiles_fetch(act[0], act[1], act[2], act[3], act[4])) ASK(VM_DESK_ARRIVED, DESK, act[0], 0, 1, milliseconds());
        } else if (what == FORGET) {
            tiles_forget(act[0]);
#endif
        } else break;
    }
    return shown;
}

// Whether a painter is free again, or gets what it waited for.
static bool hear(Pieces *p, char *error) {
    bool ended = false;
    painters_listen();
    PainterNews news;
    for (unsigned i = 0; i < SESSION_PIECES_PAINTERS; i++) {
        if (!painters_heard(i, &news)) continue;
#ifdef REND_PIECES_TILES
        if (news.asked) ASK(VM_DESK_MISSES, DESK, news.ticket, news.misses);
        if (news.ended) tiles_return(i);
#endif
        if (news.failed) {
            if (p->said != news.failed) SDL_Log("%s: %s", SESSION_NAME, p->said = news.failed);
            finish(p, news.ticket);
        } else if (news.rows) ASK(VM_DESK_PAINTED, DESK, news.ticket, news.rows, news.soft);
        if (!news.ended) continue;
        leave(p->painting[i]);
        p->painting[i] = NULL;
        ASK(VM_DESK_ENDED, DESK, i, news.ticket, news.failed != NULL, milliseconds());
        ended = true;
    }
#ifdef REND_PIECES_TILES
    TileNews tile;
    while (tiles_heard(&tile)) {
        if (tile.said) SDL_Log("%s: %s", SESSION_NAME, tile.said);
        ASK(VM_DESK_ARRIVED, DESK, tile.ticket, tile.size, tile.how, milliseconds());
        ended = true;
    }
#endif
    return ended;
}

static void nothing(void) {} // The loop comes by with every picture.

static bool read_files(Pieces *p, const char *folder) {
    char name[REND_PATH];
    if (SDL_snprintf(name, sizeof name, "%spieces.bin", folder) >= REND_PATH) return false;
#ifdef MAPPED
    struct stat about;
    const int file = open(name, O_RDONLY | O_CLOEXEC);
    void *at = file < 0 || fstat(file, &about) || about.st_size < 4 ? MAP_FAILED : mmap(NULL, (size_t)about.st_size, PROT_READ, MAP_PRIVATE, file, 0);
    if (file >= 0) close(file);
    if (at == MAP_FAILED) return false;
    p->files = at;
    p->size = (size_t)about.st_size;
#else
    p->files = SDL_LoadFile(name, &p->size);
#endif
    return p->files != NULL;
}

Pieces *pieces_open(Game *game, Slice world, const char *folder, char *error) {
    Pieces *p = calloc(1, sizeof *p);
    if (!p) {
        refuse(error, "Out of memory for the pieces");
        return NULL;
    }
    p->game = game;
    p->world = world;
    uint32_t size[1] = {0};
    if (vm_call(game, VM_DESK_SIZE, size, 0, error) && vm_slice(game, "desk", (size[0] + 3) / 4, &p->desk, error)) {
        p->painters = read_files(p, folder) && painters_open(SESSION_PIECES_PAINTERS, p->files, p->size, nothing);
        if (!p->painters) refuse(error, "pieces.bin is missing or damaged");
#ifdef REND_PIECES_TILES
        static const TileSource sources[] = {SESSION_PIECES_SOURCES};
        uint32_t list[1];
        if (vm_call(game, VM_DESK_LIST, list, 0, error)) p->list = list[0] / 4;
        if (p->painters && !tiles_open(sources, sizeof sources / sizeof *sources, nothing)) refuse(error, "Cannot fetch the tiles of this game");
#endif
        if (!*error) return p;
    }
    pieces_close(p);
    return NULL;
}

bool pieces_show(Pieces *p, Quads *quads, char *error) {
    p->quads = quads;
    p->pack[0] = p->pack[1] = 0;
#ifdef REND_PIECES_BLOCKS
    quads_pack(p->pack);
    if (!SESSION_PIECES_BESIDE) p->pack[1] = 0;
#endif
    for (;;) {
        // Half bytes of a pixel, because a block of one channel has one.
        const uint64_t pixel = (p->pack[0] ? 2 : 8) + (SESSION_PIECES_BESIDE ? (p->pack[1] ? 1 : 2) : 0);
        p->cells = (uint32_t)SDL_min(256, ((uint64_t)SESSION_PIECES_MEMORY << 21) / ((uint64_t)SIDE * SIDE * pixel));
        while (p->cells > 1 && !quads_cells(quads, SIDE, p->cells, p->pack, SESSION_PIECES_BESIDE)) p->cells = p->cells == 3 ? 2 : p->cells / 2;
        if (p->cells > 1) break;
        if (!p->pack[0] && !p->pack[1]) return refuse(error, "The graphics card has no memory for two pieces");
        p->pack[0] = p->pack[1] = 0; // A driver may name blocks that it does not take in such a texture.
    }
    const uint32_t packed = (p->pack[0] ? 1 : 0) | (p->pack[1] ? 2 : 0);
    p->last = 0;
    p->steady = false;
    // Each painter has up to two pieces that wait for the card. Together they take half as much as those on it.
    const uint32_t painters = SDL_clamp(p->cells / 4, 1, SESSION_PIECES_PAINTERS);
    if (!p->begun) return p->begun = ASK(VM_DESK_OPEN, DESK, p->cells, painters, packed) || refuse(error, "Give pieces.memoryMiB room for at least two pieces");
    // What was painted for the card before may have other blocks.
    for (unsigned i = 0; i < JOBS; i++) {
        if (!p->jobs[i].ticket) continue;
        painters_stop(p->jobs[i].ticket);
        finish(p, p->jobs[i].ticket);
    }
    ASK(VM_DESK_LOST, DESK, p->cells, packed);
    return !*error;
}

bool pieces_settle(Pieces *p, Slice list, char *error) {
    if (!ASK(VM_DESK_SETTLE, p->world.at, p->world.words, DESK, list.at, list.words, milliseconds())) return refuse(error, "The game drew no valid picture, or a piece that is larger than pieces.side");
    work(p, 0, error);
    return !*error;
}

#ifdef REND_PIECES_COVERS
bool pieces_cover(Pieces *p, Slice list, int width, int height, char *error) {
    ASK(VM_DESK_COVER, DESK, list.at, list.words, (uint32_t)SDL_max(width, 0), (uint32_t)SDL_max(height, 0));
    return !*error;
}
#endif

bool pieces_fill(Pieces *p, bool drawn, char *error) {
    const uint64_t now = SDL_GetTicksNS(), since = now - p->last;
    const bool ended = hear(p, error);
    p->steady = p->steady && drawn;
    if (since < (drawn ? ROUND : STILL)) { // A loop without a picture to draw comes by more often than a display.
        if (ended) work(p, 0, error);
        return false;
    }
    ASK(VM_DESK_BUDGET, DESK, p->spent, p->steady ? (uint32_t)SDL_min(since / 1000, UINT32_MAX) : 0, 16);
    p->last = now;
    p->spent = 0;
    p->steady = true;
    return work(p, now, error);
}

void pieces_told(Pieces *p, uint32_t counts[3], char *error) {
    counts[0] = ASK(VM_DESK_EMPTY, DESK);
    counts[1] = ASK(VM_DESK_UNFINISHED, DESK);
    counts[2] = ASK(VM_DESK_USED, DESK);
}

void pieces_close(Pieces *p) {
    if (!p) return;
    if (p->painters) painters_close();
#ifdef REND_PIECES_TILES
    tiles_close();
#endif
    for (unsigned i = 0; i < JOBS; i++) leave(p->jobs[i].sheet);
    for (unsigned i = 0; i < PAINTERS; i++) leave(p->painting[i]);
#ifdef MAPPED
    if (p->files) munmap(p->files, p->size);
#else
    SDL_free(p->files);
#endif
    free(p);
}

#ifdef REND_PIECES_WATCHED
bool pieces_idle(const Pieces *p) {
    unsigned i = 0;
    while (i < JOBS && !p->jobs[i].ticket) i++;
    return i == JOBS;
}
#endif
