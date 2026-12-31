// What createPieces in platform/web/pictures.mjs does for a page. The painters write into memory that the card reads, so a row is
// copied once, by the card.
#import <Metal/Metal.h>
#include "pixel_pieces.h"
#include "pixel_quads.h"
#include "project.h"
#include "game.h" // Generated from its Blood exports.
#include "../../pieces/native/painters.h"
#ifdef REND_PIECES_TILES
#include "../../pieces/native/tiles.h"
#endif
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef REND_PREVIEW
#ifdef REND_PIECES_TILES
#define TILED(X) X(desk_arrived) X(desk_misses)
#else
#define TILED(X)
#endif
#ifdef REND_PIECES_COVERS
#define COVERED(X) X(desk_cover)
#else
#define COVERED(X)
#endif
#define ENTRIES(X) X(desk_size) X(desk_open) X(desk_settle) X(desk_next) X(desk_painted) X(desk_ended) X(desk_budget) X(desk_lost) \
    X(desk_empty) X(desk_unfinished) X(desk_used) TILED(X) COVERED(X)
#include "pixel_exchange.h"
#define rend_desk_open game.desk_open
#define rend_desk_settle game.desk_settle
#define rend_desk_next game.desk_next
#define rend_desk_painted game.desk_painted
#define rend_desk_ended game.desk_ended
#define rend_desk_budget game.desk_budget
#define rend_desk_lost game.desk_lost
#define rend_desk_empty game.desk_empty
#define rend_desk_unfinished game.desk_unfinished
#define rend_desk_used game.desk_used
#define rend_desk_cover game.desk_cover
#define rend_desk_arrived game.desk_arrived
#define rend_desk_misses game.desk_misses
#define game_last_trap_code game.code
#define game_last_trap_msg game.trap
#endif

enum { DROP = 1, UPLOAD, PAINT, FETCH, FORGET, JOBS = 2 * PAINTERS, SIDE = REND_PIECES_SIDE };

static const void *world;
#ifdef REND_PIECES_TILES
static pieces_TiledDesk *desk;
#define TOP desk->desk
#else
static pieces_Desk *desk;
#define TOP (*desk)
#endif
static id<MTLTexture> stacks[2]; // The colors and what lies beside them.
static NSData *files;
// A sheet has the memory of one stage. The job, its painter and a copy that the card still makes keep it, and it goes with the last.
// `soft` is where the second values begin.
static struct { uint32_t ticket; id<MTLBuffer> sheet; NSUInteger soft; } jobs[JOBS];
static id<MTLBuffer> painting[PAINTERS];
static uint32_t pack[2], cells, packed;
static double last, spent; // Seconds.
static atomic_bool spoiled;
#ifdef REND_TRIAL
static const char *failed; // By a painter. The trial of a release takes that for the release's fault.
#endif

static uint32_t milliseconds(void) { return (uint32_t)(uint64_t)(CACurrentMediaTime() * 1000); }

static bool refuse(char *error, const char *why) {
    snprintf(error, 512, "%s", why);
    return false;
}

static unsigned job_of(uint32_t ticket) {
    unsigned i = 0;
    while (i < JOBS && jobs[i].ticket != ticket) i++;
    return i;
}

static void finish(uint32_t ticket) {
    const unsigned i = job_of(ticket);
    if (i == JOBS) return;
    jobs[i].ticket = 0;
    jobs[i].sheet = nil;
}

static bool paint(const uint32_t *act) {
    const uint32_t width = act[4], height = act[5];
    const NSUInteger pixels = (NSUInteger)width * height, blocks = (NSUInteger)((width + 3) & ~3u) * ((height + 3) & ~3u);
    const NSUInteger colors = pack[0] ? blocks : 4 * pixels, soft = !REND_PIECES_BESIDE ? 0 : pack[1] ? blocks / 2 : pixels;
    const unsigned i = job_of(0);
    id<MTLBuffer> sheet = i < JOBS ? [quads_card() newBufferWithLength:colors + soft options:MTLResourceStorageModeShared] : nil;
    if (!sheet) return false;
    uint8_t *to = sheet.contents;
    PainterJob job = {
        .ticket = act[0], .stage = act[2], .width = width, .height = height, .band = act[6], .pack = {pack[0], pack[1]},
        .order = (const uint32_t *)&TOP.order, .words = act[3], .color = to, .soft = soft ? to + colors : NULL,
    };
#ifdef REND_PIECES_TILES
    PainterTile tiles[PAINTER_TILES];
    if (!tiles_lend(act[1], desk->list, act[7], tiles)) return false;
    job.tiles = tiles;
    job.tiled = act[7];
#endif
    if (!painters_paint(act[1], &job)) {
#ifdef REND_PIECES_TILES
        tiles_return(act[1]);
#endif
        return false;
    }
    jobs[i].ticket = act[0];
    jobs[i].soft = colors;
    jobs[i].sheet = painting[act[1]] = sheet;
    return true;
}

static void copy(id<MTLBlitCommandEncoder> to, const uint32_t *act) {
    const uint32_t y = act[1], second = act[5];
    const unsigned i = job_of(act[0]);
    if (i == JOBS) return;
    // A row of blocks has four of the picture.
    const bool blocks = pack[second];
    const NSUInteger width = blocks ? (act[4] + 3) & ~3u : act[4], rows = blocks ? (act[2] + 3) & ~3u : act[2];
    const NSUInteger pitch = width * (blocks ? (second ? 2 : 4) : (second ? 1 : 4));
    [to copyFromBuffer:jobs[i].sheet sourceOffset:(second ? jobs[i].soft : 0) + (blocks ? y / 4 : y) * pitch sourceBytesPerRow:pitch
        sourceBytesPerImage:0 sourceSize:MTLSizeMake(width, rows, 1) toTexture:stacks[second] destinationSlice:act[3]
        destinationLevel:0 destinationOrigin:MTLOriginMake(0, y, 0)];
}

// Without `began` nothing goes to the card. A painter that is done gets its next piece at once, whatever the display does.
static bool work(double began, char *error) {
    id<MTLCommandBuffer> copies = nil;
    id<MTLBlitCommandEncoder> to = nil;
    bool shown = false;
    for (;;) {
        const uint32_t busy = began ? (uint32_t)((CACurrentMediaTime() - began) * 1e6) : UINT32_MAX;
        const uint32_t what = rend_desk_next(world, 1, desk, 1, milliseconds(), busy);
        const uint32_t *act = TOP.act;
        if (what == DROP) {
            finish(act[0]);
            painters_stop(act[0]);
        } else if (what == UPLOAD) {
            if (!to) {
                copies = quads_aside(&spoiled, error);
                to = [copies blitCommandEncoder];
                if (!to) {
                    [copies commit]; // It counts as work until then.
                    if (!*error) refuse(error, "could not copy the painted pieces");
                    return false;
                }
            }
            copy(to, act);
            spent = CACurrentMediaTime() - began; // What a painter needs to begin comes later and does not count.
            if (!act[6]) continue;
            finish(act[0]); // The copy keeps the memory until the card has made it.
            shown = true;
        } else if (what == PAINT) {
            if (!paint(act)) rend_desk_ended(desk, 1, act[1], act[0], 1, milliseconds());
#ifdef REND_PIECES_TILES
        } else if (what == FETCH) {
            if (!tiles_fetch(act[0], act[1], act[2], act[3], act[4])) rend_desk_arrived(desk, 1, act[0], 0, 1, milliseconds());
        } else if (what == FORGET) {
            tiles_forget(act[0]);
#endif
        } else break;
    }
    // The last call has no other answer for a trap than nothing to do.
    if (game_last_trap_code() && !*error) snprintf(error, 512, "rend_desk_next: %s", game_last_trap_msg() ?: "a trap");
    if (!copies) return false;
    const double sent = CACurrentMediaTime();
    [to endEncoding];
    [copies commit];
    spent += CACurrentMediaTime() - sent;
    return shown;
}

static void hear(void) {
    painters_listen();
    PainterNews news;
    for (unsigned i = 0; i < REND_PIECES_PAINTERS; i++) {
        if (!painters_heard(i, &news)) continue;
#ifdef REND_PIECES_TILES
        if (news.asked) rend_desk_misses(desk, 1, news.ticket, news.misses);
        if (news.ended) tiles_return(i);
#endif
        if (news.failed) {
            static const char *said; // It tries again for as long as the piece is in view.
            if (said != news.failed) NSLog(@"%s: %s", REND_NAME, said = news.failed);
#ifdef REND_TRIAL
            failed = news.failed;
#endif
            finish(news.ticket);
        } else if (news.rows) rend_desk_painted(desk, 1, news.ticket, news.rows, news.soft);
        if (!news.ended) continue;
        painting[i] = nil;
        rend_desk_ended(desk, 1, i, news.ticket, news.failed != NULL, milliseconds());
    }
#ifdef REND_PIECES_TILES
    TileNews tile;
    while (tiles_heard(&tile)) {
        if (tile.said) NSLog(@"%s: %s", REND_NAME, tile.said);
        rend_desk_arrived(desk, 1, tile.ticket, tile.size, tile.how, milliseconds());
    }
#endif
}

static void wake(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!desk) return;
        char error[512] = "";
        hear();
        // A hidden window has no refreshes. What nobody sees can wait for them.
        if (CACurrentMediaTime() - last < 0.25) work(0, error);
    });
}

static id<MTLTexture> stack(MTLPixelFormat format, NSUInteger cells) {
    MTLTextureDescriptor *form = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:format width:SIDE height:SIDE mipmapped:NO];
    form.textureType = MTLTextureType2DArray;
    form.arrayLength = cells;
    form.storageMode = MTLStorageModePrivate;
    form.usage = MTLTextureUsageShaderRead;
    return [quads_card() newTextureWithDescriptor:form];
}

static bool make_stacks(void) {
#ifdef REND_PIECES_BLOCKS
    if (quads_card().supportsBCTextureCompression) {
        pack[0] = 4; // BC7
        pack[1] = REND_PIECES_BESIDE ? 5 : 0; // BC4
    }
#endif
    // Half bytes of a pixel, because BC4 has one.
    const uint64_t pixel = (pack[0] ? 2 : 8) + (REND_PIECES_BESIDE ? (pack[1] ? 1 : 2) : 0);
    cells = (uint32_t)MIN(256, ((uint64_t)REND_PIECES_MEMORY << 21) / ((uint64_t)SIDE * SIDE * pixel));
    for (; cells > 1; cells = cells == 3 ? 2 : cells / 2) {
        stacks[0] = stack(pack[0] ? MTLPixelFormatBC7_RGBAUnorm : MTLPixelFormatRGBA8Unorm, cells);
        if (REND_PIECES_BESIDE) stacks[1] = stack(pack[1] ? MTLPixelFormatBC4_RUnorm : MTLPixelFormatR8Unorm, cells);
        if (stacks[0] && (stacks[1] || !REND_PIECES_BESIDE)) break;
        stacks[0] = stacks[1] = nil;
    }
    packed = (pack[0] ? 1 : 0) | (pack[1] ? 2 : 0);
    return cells > 1;
}

bool pieces_open(const void *of, char error[512]) {
    world = of;
    NSString *path = [NSBundle.mainBundle pathForResource:@"pieces" ofType:@"bin"];
    files = path ? [NSData dataWithContentsOfFile:path options:NSDataReadingMappedIfSafe error:nil] : nil;
    // A game that takes over has the same settings and gets the same memory.
    if (!stacks[0] && !make_stacks()) return refuse(error, "The graphics card has no memory for two pieces");
    desk = calloc(1, sizeof *desk);
    // Each painter has up to two pieces that wait for the card. Together they take half as much as those on it.
    if (!desk || !rend_desk_open(desk, 1, cells, MIN(MAX(cells / 4, 1), REND_PIECES_PAINTERS), packed))
        return refuse(error, "Give pieces.memoryMiB room for at least two pieces");
    if (!painters_open(REND_PIECES_PAINTERS, files.bytes, files.length, wake)) return refuse(error, "pieces.bin is missing or damaged");
#ifdef REND_PIECES_TILES
    static const TileSource sources[] = {REND_PIECES_SOURCES};
    if (!tiles_open(sources, sizeof sources / sizeof *sources, wake)) return refuse(error, "Cannot fetch the tiles of this game");
#endif
    return quads_stacks(stacks[0], stacks[1], error);
}

bool pieces_settle(uint32_t *list, uint32_t words, char error[512]) {
    if (!rend_desk_settle(world, 1, desk, 1, list, words, milliseconds())) return refuse(error, "The game drew no valid picture, or a piece that is larger than pieces.side");
    *error = 0;
    work(0, error);
    return !*error;
}

#ifdef REND_PIECES_COVERS
bool pieces_cover(uint32_t *list, uint32_t words, uint32_t across, uint32_t down, char error[512]) {
    // Blood fits the stage into what it is given. Here it already fits, and fitting it twice can lose a pixel on odd sizes. One
    // more on the side that has room gives back the very size that is drawn. If nothing does, all is drawn.
    uint32_t w = 0, h = 0;
    for (unsigned i = 0; i < 3 && !w; i++) {
        uint32_t place[4];
        quads_fit(across + (i == 1), down + (i == 2), MAX(list[36], 1), MAX(list[37], 1), place);
        if (place[2] != across || place[3] != down) continue;
        w = across + (i == 1);
        h = down + (i == 2);
    }
    *error = 0;
    if (!rend_desk_cover(desk, 1, list, words, w, h) && game_last_trap_code())
        snprintf(error, 512, "rend_desk_cover: %s", game_last_trap_msg() ?: "a trap");
    return !*error;
}
#endif

bool pieces_fill(double now, char error[512]) {
    *error = 0;
    hear();
#ifdef REND_TRIAL
    if (failed && getenv("REND_TRIAL_FILE") && !getenv("REND_TRIAL_KEEP")) return refuse(error, failed);
#endif
    if (atomic_exchange(&spoiled, false)) { // Nobody knows which rows arrived.
        for (unsigned i = 0; i < JOBS; i++) {
            if (!jobs[i].ticket) continue;
            painters_stop(jobs[i].ticket);
            finish(jobs[i].ticket);
        }
        rend_desk_lost(desk, 1, cells, packed);
    }
    // The first refresh may have begun before the picture that came without one.
    const double gap = last ? (now - last) * 1e6 : 0;
    rend_desk_budget(desk, 1, (uint32_t)(spent * 1e6), gap > 0 && gap < 1e9 ? (uint32_t)gap : 0, 16);
    last = now;
    spent = 0;
    return work(CACurrentMediaTime(), error);
}

void pieces_told(uint32_t counts[3]) {
    counts[0] = rend_desk_empty(desk, 1);
    counts[1] = rend_desk_unfinished(desk, 1);
    counts[2] = rend_desk_used(desk, 1);
}

void pieces_close(void) {
    painters_close();
#ifdef REND_PIECES_TILES
    tiles_close();
#endif
    free(desk);
    desk = NULL;
}

#ifdef REND_PREVIEW
const char *pieces_try(void *library, const void *copy, uint32_t *list, uint32_t words) {
    Game g;
    // The desk of another engine has another size, and only a restart can follow it.
    if (!game_find(library, &g) || g.desk_size() != sizeof *desk) return "desk_size";
    __typeof__(desk) trial = calloc(1, sizeof *desk);
    // As much room as there can be, so that all that is in view or comes soon has its turn.
    const char *wrong = !trial || !g.desk_open(trial, 1, 256, 1, packed) ? "desk_open" : !g.desk_settle(copy, 1, trial, 1, list, words, 0) ? "desk_settle" : NULL;
    const uint32_t *act = (const uint32_t *)trial;
#ifdef REND_PIECES_TILES
    uint32_t asked[64], waiting = 0; // They come together, because the desk goes through all it has after each arrival.
#endif
    // Every job is done at once, until there is none in two pictures.
    for (uint32_t now = 1, still = 0; !wrong && still < 2 && now < 1 << 16; now++) {
        const uint32_t what = g.desk_next(copy, 1, trial, 1, now, 0);
        still = what ? 0 : still + 1;
        if (!what && g.code()) wrong = "desk_next"; // It has no other answer for that.
        else if (!what) g.desk_budget(trial, 1, 0, 16000, 16);
        if (what == PAINT) {
            const uint32_t ticket = act[0], painter = act[1];
            g.desk_painted(trial, 1, ticket, act[5], 0);
            g.desk_ended(trial, 1, painter, ticket, 0, now);
        }
#ifdef REND_PIECES_TILES
        if (what == FETCH) asked[waiting++] = act[0];
        if (what != FETCH || waiting == 64) {
            if (waiting) still = 0;
            while (waiting) g.desk_arrived(trial, 1, asked[--waiting], 1, 0, now);
        }
#endif
    }
    if (!wrong && g.desk_unfinished(trial, 1) && g.desk_used(trial, 1) < 256)
        wrong = "a piece in view has an order that asks for too much, see rend.Order in engine/src/pieces.blood";
    free(trial);
    if (!wrong) tried = g;
    return wrong;
}

bool pieces_exchange(char error[512]) {
    pieces_close(); // It waits for the painters, so nothing of the old game comes later.
    for (unsigned i = 0; i < JOBS; i++) {
        jobs[i].ticket = 0;
        jobs[i].sheet = nil;
    }
    for (unsigned i = 0; i < PAINTERS; i++) painting[i] = nil;
    last = spent = 0;
    atomic_store(&spoiled, false);
    game = tried;
    return pieces_open(world, error);
}
#endif

#ifdef REND_PIECES_WATCHED
bool pieces_idle(void) {
    unsigned i = 0;
    while (i < JOBS && !jobs[i].ticket) i++;
    return i == JOBS;
}
#endif
