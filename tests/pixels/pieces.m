// Plays a game with painted pieces through the Mac player's own renderer and painters, without a window: pieces ART EMPTY, then for
// each step KEYS TICKS PAUSE UNTIL PICTURE. EMPTY is the color of a place without its piece, as RRGGBB. PAUSE are the
// milliseconds between two ticks. UNTIL says when to take the picture: "now", "draft" with something in every place or "rest".
// The words of the world and the list go beside it, and each step prints how many pieces were empty, unfinished and on the card, the most
// empty pieces of any tick, and the most pixels of that color since the last one.
#import <Foundation/Foundation.h>
#include "pixel_pieces.h"
#include "pixel_quads.h"
#include "project.h"
#include "game.h"
#include <stdalign.h>
#include <string.h>

enum { WORLD = REND_WORLD_SPAN, HISTORY = REND_HISTORY, OUTPUTS = 16, REPLAY = 3, RECORDING = 2, PIXELS = REND_WIDTH * REND_HEIGHT };
static alignas(16) uint32_t run[REND_WORDS], previous[REND_WORDS], history[HISTORY ?: 1], out[OUTPUTS], wall[REND_BACKDROP ? PIXELS : 1];
static alignas(16) uint32_t list[REND_FRAME_WORDS], picture[PIXELS];
static const uint32_t *art;
static uint32_t words, hole;

#define SESSION run, WORLD, history, HISTORY, previous, WORLD, out, OUTPUTS

// One refresh: what the painters finished goes to the card, and then the picture is drawn.
static bool refresh(char *error) {
    CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.001, false);
    *error = 0;
    pieces_fill(CACurrentMediaTime(), error);
    if (*error) return false;
    if (!rend_draw(run, WORLD, history, HISTORY, previous, WORLD, art, words, wall, REND_BACKDROP ? PIXELS : 0, 256, list, REND_FRAME_SPAN, out, OUTPUTS)) {
        strlcpy(error, "the game drew nothing", 512);
        return false;
    }
    return pieces_settle(list, REND_FRAME_WORDS, error) && packet_present(list, picture, error);
}

static unsigned bare(void) {
    unsigned n = 0;
    for (unsigned i = 0; i < PIXELS; i++) n += (picture[i] & 0xffffff) == hole;
    return n;
}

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
                pieces_open(run, error) && rend_open(5, 0, REND_TAPE_VERSION, REPLAY, SESSION);
        }
        for (int i = 3; good && i < argc; i += 5) {
            const uint32_t keys = (uint32_t)atoi(argv[i]);
            const char *until = argv[i + 3];
            uint32_t told[3], worst = 0;
            unsigned most = 0;
            for (int t = atoi(argv[i + 1]); good && t > 0; t--) @autoreleasepool {
                good = rend_advance(keys, 0, 0, RECORDING, SESSION) && refresh(error);
                pieces_told(told);
                worst = MAX(worst, told[0]);
                most = MAX(most, bare());
                if (atoi(argv[i + 2])) usleep((useconds_t)atoi(argv[i + 2]) * 1000);
            }
            const double end = CACurrentMediaTime() + 20;
            for (bool first = true; good; first = false) @autoreleasepool {
                good = refresh(error);
                most = MAX(most, bare());
                pieces_told(told);
                // Something that came between two pictures shows in the next.
                if (!strcmp(until, "now") || (!first && !told[*until == 'r'] && (*until != 'd' || told[1]))) break;
                if (CACurrentMediaTime() > end) {
                    snprintf(error, sizeof error, "%u pieces stayed empty and %u unfinished", told[0], told[1]);
                    good = false;
                }
            }
            good = good && [[NSData dataWithBytes:picture length:sizeof picture] writeToFile:@(argv[i + 4]) atomically:NO] &&
                [[NSData dataWithBytes:run length:sizeof run] writeToFile:[@(argv[i + 4]) stringByAppendingString:@".world"] atomically:NO] &&
                [[NSData dataWithBytes:list length:sizeof list] writeToFile:[@(argv[i + 4]) stringByAppendingString:@".list"] atomically:NO];
            if (good) printf("%u %u %u %u %u\n", told[0], told[1], told[2], worst, most);
        }
        if (!good) fprintf(stderr, "pieces: %s\n", error);
        pieces_close();
        return !good;
    }
}
