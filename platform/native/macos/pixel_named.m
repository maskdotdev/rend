// What createLibrary in platform/web/pictures.mjs does for a page. The thread writes into memory that the card reads, so a row is copied
// once, by the card.
#import <Metal/Metal.h>
#include "pixel_named.h"
#include "pixel_quads.h"
#include "project.h"
#include "game.h" // Generated from its Blood exports.
#include "../../pieces/native/library.h"
#include <stdatomic.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>
#include <fcntl.h>
#include <sys/stat.h>
#ifdef REND_PREVIEW
#define ENTRIES(X) X(library_size) X(library_open) X(library_settle) X(library_next) X(library_decode) X(library_arrived) X(library_failed) \
    X(library_budget) X(library_lost) X(library_side) X(library_missing) X(library_unsharp) X(library_used)
#include "pixel_exchange.h"
#define rend_library_size game.library_size
#define rend_library_open game.library_open
#define rend_library_settle game.library_settle
#define rend_library_next game.library_next
#define rend_library_decode game.library_decode
#define rend_library_arrived game.library_arrived
#define rend_library_failed game.library_failed
#define rend_library_budget game.library_budget
#define rend_library_lost game.library_lost
#define rend_library_side game.library_side
#define rend_library_missing game.library_missing
#define rend_library_unsharp game.library_unsharp
#define rend_library_used game.library_used
#endif

static const void *world;
static pieces_Library *state;
static id<MTLTexture> sheet;
static uint32_t layers, held, pack; // `held` are the layers of `sheet`.
static int file = -1;
static id<MTLCommandBuffer> copies; // For what goes to the card in this refresh.
static id<MTLBlitCommandEncoder> to;
static atomic_bool spoiled;
static char *problem; // Of the call that is running.

static bool refuse(char *error, const char *why) {
    if (!*error) snprintf(error, 512, "%s", why);
    return false;
}

uint64_t library_clock(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }

void library_say(const char *what, bool damaged) {
    NSLog(@"%s: %s", REND_NAME, what);
#ifdef REND_TRIAL
    // library_fill says it, so the call that is running ends the trial. That this computer has no memory is no fault of the release.
    if (damaged && getenv("REND_TRIAL_FILE") && !getenv("REND_TRIAL_KEEP")) refuse(problem, what);
#else
    (void)damaged;
#endif
}

bool library_read(size_t at, size_t size, void *bytes) {
    for (size_t got = 0; got < size;) {
        const ssize_t n = pread(file, (char *)bytes + got, size - got, (off_t)(at + got));
        if (n <= 0) return false;
        got += (size_t)n;
    }
    return true;
}

bool library_room(size_t size, LibraryRoom *room) {
    @autoreleasepool { // The thread has none.
        id<MTLBuffer> buffer = [quads_card() newBufferWithLength:size options:MTLResourceStorageModeShared];
        if (!buffer) return false;
        room->bytes = buffer.contents;
        room->own = (void *)CFBridgingRetain(buffer);
        return true;
    }
}

void library_leave(LibraryRoom room) { @autoreleasepool { CFRelease(room.own); } } // A copy keeps the memory until the card has made it.

void library_copy(LibraryRoom room, const LibraryCopy *c) {
    if (*problem) return;
    if (!to) {
        copies = quads_aside(&spoiled, problem);
        to = [copies blitCommandEncoder];
        if (!to) {
            [copies commit]; // It counts as work until then.
            copies = nil;
            refuse(problem, "could not copy the pictures of the library");
            return;
        }
    }
    [to copyFromBuffer:(__bridge id<MTLBuffer>)room.own sourceOffset:c->at sourceBytesPerRow:c->row sourceBytesPerImage:0
        sourceSize:MTLSizeMake(c->width, c->height, 1) toTexture:sheet destinationSlice:0 destinationLevel:c->level
        destinationOrigin:MTLOriginMake(c->x, c->y, 0)];
}

uint32_t library_ask(LibraryCall call, uint32_t a, uint32_t b, uint32_t act[8]) {
    if (*problem) return 0;
    switch (call) {
    case LIBRARY_BUDGET: rend_library_budget(state, 1, a, b, 16); return 0;
    case LIBRARY_NEXT: {
        const uint32_t what = rend_library_next(state, 1, a, b);
        memcpy(act, state, 32);
        return what;
    }
    case LIBRARY_DECODE: return rend_library_decode(state, 1);
    case LIBRARY_ARRIVED: return rend_library_arrived(state, 1, a, b);
    case LIBRARY_FAILED: rend_library_failed(state, 1, a, b); return 0;
    }
    return 0;
}

enum { SIDE = 16384 }; // Every Mac that draws with Metal 3 has textures with sides of so many texels.

static id<MTLTexture> made(void) {
    MTLTextureDescriptor *form = [MTLTextureDescriptor new];
    form.pixelFormat = pack ? MTLPixelFormatBC7_RGBAUnorm : MTLPixelFormatRGBA8Unorm;
    form.width = rend_library_side(state, 1, 0);
    form.height = rend_library_side(state, 1, 1);
    form.mipmapLevelCount = 4;
    form.storageMode = MTLStorageModePrivate;
    form.usage = MTLTextureUsageShaderRead;
    return [quads_card() newTextureWithDescriptor:form];
}

bool named_open(const void *of, char error[512]) {
    world = of;
    problem = error;
    *error = 0;
    NSString *path = [NSBundle.mainBundle pathForResource:@"library" ofType:@"bin"];
    struct stat about;
    file = path ? open(path.fileSystemRepresentation, O_RDONLY | O_CLOEXEC) : -1;
    if (file < 0 || fstat(file, &about) || about.st_size <= 0 || !library_open((size_t)about.st_size)) return refuse(error, "library.bin is missing or damaged");
#ifdef REND_LIBRARY_BLOCKS
    if (quads_card().supportsBCTextureCompression) pack = 4; // BC7
#endif
    size_t words;
    const uint32_t *table = library_table(&words);
    if (rend_library_size() != sizeof *state || !(state = calloc(1, sizeof *state))) return refuse(error, "no memory for the library");
    layers = rend_library_open(state, 1, table, words, REND_LIBRARY_MEMORY * 1024, pack != 0, SIDE);
    if (layers < 2) return refuse(error, "Give library.memoryMiB room for at least two layers");
    if (held) layers = held; // A game that takes over has the same settings and gets the same memory.
    for (;;) {
        rend_library_lost(state, 1, layers);
        if (sheet || (sheet = made())) break;
        if (layers == 2) return refuse(error, "The graphics card has no memory for the pictures of the library");
        layers = layers == 3 ? 2 : layers / 2;
    }
    held = layers;
    library_card(pack);
    quads_library(sheet);
    return true;
}

bool named_settle(uint32_t *list, uint32_t words, uint32_t width, uint32_t height, char error[512]) {
    problem = error;
    *error = 0;
    if (!rend_library_settle(world, 1, state, 1, list, words, width, height, (uint32_t)(library_clock() / 1000000)))
        return refuse(error, "The game drew no valid picture");
    library_settled();
    return true;
}

bool named_fill(double began, char error[512]) {
    problem = error;
    *error = 0;
    if (atomic_exchange(&spoiled, false)) { // Nobody knows which rows arrived.
        rend_library_lost(state, 1, layers);
        library_card(pack);
    }
    const bool shown = library_fill(true, (uint64_t)(began * 1e9));
    if (!to) return shown;
    [to endEncoding];
    [copies commit];
    library_sent();
    to = nil;
    copies = nil;
    return shown;
}

bool named_resting(void) { return library_resting(); }

void named_told(uint32_t counts[3]) {
    counts[0] = rend_library_missing(state, 1);
    counts[1] = rend_library_unsharp(state, 1);
    counts[2] = rend_library_used(state, 1);
}

void named_close(void) {
    library_close();
    if (file >= 0) close(file);
    file = -1;
    free(state);
    state = NULL;
}

#ifdef REND_PREVIEW
const char *named_try(void *library, const void *copy, uint32_t *list, uint32_t words) {
    Game g;
    // The state of another engine has another size, and only a restart can follow it.
    if (!game_find(library, &g) || g.library_size() != sizeof *state) return "library_size";
    size_t size;
    const uint32_t *table = library_table(&size);
    pieces_Library *trial = calloc(1, sizeof *trial);
    const char *wrong = !trial || g.library_open(trial, 1, table, size, REND_LIBRARY_MEMORY * 1024, pack != 0, SIDE) < 2 ? "library_open"
        : !g.library_settle(copy, 1, trial, 1, list, words, REND_WIDTH, REND_HEIGHT, 0) ? "library_settle" : NULL;
    free(trial);
    if (!wrong) tried = g;
    return wrong;
}

bool named_exchange(char error[512]) {
    named_close(); // It waits for the thread, so nothing of the old game comes later.
    atomic_store(&spoiled, false);
    game = tried;
    return named_open(world, error);
}
#endif
