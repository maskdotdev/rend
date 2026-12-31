// Plays a game with painted pieces, a library or both through the Mac player's own renderer and threads, without a window: pieces ART
// EMPTY, then for each step KEYS TICKS PAUSE UNTIL PICTURE. EMPTY is the color of a place without its piece, as RRGGBB. PAUSE are the
// milliseconds between two ticks. UNTIL says when to take the picture: "now", "draft" with something in every place, "rest" or
// "idle", which is "rest", and before each tick the painters end all that they have to do, however busy this computer is, or a number,
// which waits until so many are unfinished.
// A preview also takes ">" and a revision, which it exchanges the game for after the ticks. REND_PREVIEW names its folder, as for the app,
// and the answer goes beside the picture. Then it waits like "rest".
// The words of the world and the list go beside it, and each step prints how many pieces and pictures were empty, unfinished and on the
// card, the most empty ones of any tick, the most pixels of that color since the last one, and which blocks they are in, or 0.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#ifdef REND_PIECES
#include "pixel_pieces.h"
#endif
#ifdef REND_LIBRARY
#include "pixel_named.h"
#endif
#include "pixel_quads.h"
#include "project.h"
#include "game.h"
#ifdef REND_PREVIEW
#include "pixel_preview.h"
#endif
#include <stdalign.h>
#include <string.h>

enum { WORLD = REND_WORLD_SPAN, HISTORY = REND_HISTORY, OUTPUTS = 16, REPLAY = 3, RECORDING = 2, PIXELS = REND_WIDTH * REND_HEIGHT };
static alignas(16) uint32_t run[REND_WORDS], previous[REND_WORDS], history[HISTORY ?: 1], out[OUTPUTS], wall[REND_BACKDROP ? PIXELS : 1];
static alignas(16) uint32_t list[REND_FRAME_WORDS], picture[PIXELS];
static const uint32_t *art;
static uint32_t words, hole;

#define SESSION run, WORLD, history, HISTORY, previous, WORLD, out, OUTPUTS

// One refresh: what the threads finished goes to the card, and then the picture is drawn.
static bool refresh(char *error) {
    CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.001, false);
    *error = 0;
    const double began = CACurrentMediaTime();
#ifdef REND_PIECES
    pieces_fill(began, error);
    if (*error) return false;
#endif
#ifdef REND_LIBRARY
    named_fill(began, error);
    if (*error) return false;
#endif
    if (!rend_draw(run, WORLD, history, HISTORY, previous, WORLD, art, words, wall, REND_BACKDROP ? PIXELS : 0, 256, list, REND_FRAME_SPAN, out, OUTPUTS)) {
        strlcpy(error, "the game drew nothing", 512);
        return false;
    }
#ifdef REND_PIECES
    if (!pieces_settle(list, REND_FRAME_WORDS, error)) return false;
#endif
#ifdef REND_LIBRARY
    if (!named_settle(list, REND_FRAME_WORDS, REND_WIDTH, REND_HEIGHT, error)) return false;
#endif
#ifdef REND_PIECES_COVERS
    if (!pieces_cover(list, REND_FRAME_WORDS, REND_WIDTH, REND_HEIGHT, error)) return false;
#endif
    return packet_present(list, picture, error);
}

static bool begin(char *error) {
#ifdef REND_PIECES
    if (!pieces_open(run, error)) return false;
#endif
#ifdef REND_LIBRARY
    if (!named_open(run, error)) return false;
#endif
    return true;
}

// Whether no painter has anything left to do. A finished piece may still get a better version.
static bool still(void) {
#ifdef REND_PIECES
    return pieces_idle();
#else
    return true;
#endif
}

static void tell(uint32_t told[3]) {
    memset(told, 0, 12);
    uint32_t part[3];
#ifdef REND_PIECES
    pieces_told(part);
    for (int i = 0; i < 3; i++) told[i] += part[i];
#endif
#ifdef REND_LIBRARY
    named_told(part);
    for (int i = 0; i < 3; i++) told[i] += part[i];
#endif
}

// Shows pictures until every piece that is in view or comes soon lies on the card.
static bool idle(char *error) {
#ifdef REND_PIECES
    const double end = CACurrentMediaTime() + 20;
    while (!pieces_idle()) @autoreleasepool {
        if (CACurrentMediaTime() > end) strlcpy(error, "the painters found no end", 512);
        if (*error || !refresh(error)) return false;
    }
#else
    (void)error;
#endif
    return true;
}

static unsigned bare(void) {
    unsigned n = 0;
    for (unsigned i = 0; i < PIXELS; i++) n += (picture[i] & 0xffffff) == hole;
    return n;
}

#ifdef REND_PREVIEW
static const void *const unasked[] __attribute__((used)) = {preview_asked, preview_answer}; // Only the app has them.

// What reload() in pixels.m does.
static bool exchange(const char *revision, const char *answer, char *error) {
    const PreviewSession session = {
        .run = run, .history = history, .previous = previous, .output = out, .wall = wall, .art = (uint32_t **)(uintptr_t)&art, .art_words = &words,
        .words = REND_WORDS, .world = WORLD, .history_words = HISTORY, .wall_words = REND_BACKDROP ? PIXELS : 0, .pixels = PIXELS,
        .seed = 5, .version = REND_TAPE_VERSION, .access = REPLAY,
    };
    NSString *home = @(getenv("REND_PREVIEW")), *receipt = [home stringByAppendingPathComponent:@"receipt"];
    [NSFileManager.defaultManager removeItemAtPath:receipt error:nil];
    [@(revision) writeToFile:[home stringByAppendingPathComponent:@"next"] atomically:YES encoding:NSUTF8StringEncoding error:nil];
    for (int i = 0; i < 2 * PREVIEW_POLL; i++) @autoreleasepool {
        if (!refresh(error)) return false;
        if (preview_refresh(&session)) {
#ifdef REND_PIECES
            if (!pieces_exchange(error)) return false;
#endif
#ifdef REND_LIBRARY
            if (!named_exchange(error)) return false;
#endif
        }
        if (![NSFileManager.defaultManager fileExistsAtPath:receipt]) continue;
        return [[NSData dataWithContentsOfFile:receipt] writeToFile:[@(answer) stringByAppendingString:@".receipt"] atomically:NO];
    }
    strlcpy(error, "the preview took no revision", 512);
    return false;
}
#endif

int main(int argc, char **argv) {
    @autoreleasepool {
        char error[512] = "expected artwork, a color and five words for every step";
        quads_start();
        NSData *file = argc > 3 && argc % 5 == 3 ? [NSData dataWithContentsOfFile:@(argv[1])] : nil;
        bool good = file.length;
        if (good) {
            NSMutableData *copy = [file mutableCopy]; // Blood unpacks the background in place.
            art = CFRetain((__bridge CFTypeRef)copy) ? copy.bytes : NULL;
            words = (uint32_t)(copy.length / 4);
            hole = (uint32_t)strtoul(argv[2], NULL, 16);
            good = rend_prepare(copy.mutableBytes, words, wall, REND_BACKDROP ? PIXELS : 0) && packet_prepare(art, words, REND_WIDTH, REND_HEIGHT, error) &&
                begin(error) && rend_open(5, 0, REND_TAPE_VERSION, REPLAY, SESSION);
        }
        for (int i = 3; good && i < argc; i += 5) {
            const uint32_t keys = (uint32_t)atoi(argv[i]);
            const char *until = argv[i + 3];
            uint32_t told[3], worst = 0;
            unsigned most = 0;
            for (int t = atoi(argv[i + 1]); good && t > 0; t--) @autoreleasepool {
                good = rend_advance(keys, 0, 0, RECORDING, SESSION) && refresh(error);
                tell(told);
                worst = MAX(worst, told[0]);
                most = MAX(most, bare());
                if (atoi(argv[i + 2])) usleep((useconds_t)atoi(argv[i + 2]) * 1000);
                if (*until == 'i') good = good && idle(error);
            }
#ifdef REND_PREVIEW
            if (*until == '>') good = good && exchange(until + 1, argv[i + 4], error);
#endif
            const double end = CACurrentMediaTime() + 20;
            for (bool first = true; good; first = false) @autoreleasepool {
                good = refresh(error);
                most = MAX(most, bare());
                tell(told);
                // Something that came between two pictures shows in the next.
                const bool number = *until >= '0' && *until <= '9';
                if (!strcmp(until, "now") || (number && told[1] == (uint32_t)atoi(until) && still()) || (!first && !number && !told[*until != 'd'] && (*until == 'd' ? told[1] != 0 : still()))) break;
                if (CACurrentMediaTime() > end) {
                    snprintf(error, sizeof error, "%u stayed empty and %u unfinished", told[0], told[1]);
                    good = false;
                }
            }
            good = good && [[NSData dataWithBytes:picture length:sizeof picture] writeToFile:@(argv[i + 4]) atomically:NO] &&
                [[NSData dataWithBytes:run length:sizeof run] writeToFile:[@(argv[i + 4]) stringByAppendingString:@".world"] atomically:NO] &&
                [[NSData dataWithBytes:list length:sizeof list] writeToFile:[@(argv[i + 4]) stringByAppendingString:@".list"] atomically:NO];
            uint32_t pack = 0, named = 0;
#ifdef REND_PIECES_BLOCKS
            if (quads_card().supportsBCTextureCompression) pack = 4;
#endif
#ifdef REND_LIBRARY_BLOCKS
            if (quads_card().supportsBCTextureCompression) named = 4;
#endif
            if (good) printf("%u %u %u %u %u %u %u\n", told[0], told[1], told[2], worst, most, pack, named);
            fflush(stdout); // A test may wait for the end of a step.
        }
        if (!good) fprintf(stderr, "pieces: %s\n", error);
#ifdef REND_PIECES
        pieces_close();
#endif
#ifdef REND_LIBRARY
        named_close();
#endif
        return !good;
    }
}
