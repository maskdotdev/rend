// Draws lists with the Mac player's own renderer and no window: metal ART [BAD_ART], then LIST WIDTH HEIGHT PICTURE for each.
#import <Foundation/Foundation.h>
#include "pixel_quads.h"
#include <string.h>

int main(int argc, char **argv) {
    @autoreleasepool {
        char error[512] = "expected artwork and four words for every picture";
        const int first = argc % 4 == 3 ? 3 : 2;
        quads_start();
        NSData *art = argc > 5 && argc % 4 == first ? [NSData dataWithContentsOfFile:@(argv[1])] : nil;
        NSData *bad = first == 3 ? [NSData dataWithContentsOfFile:@(argv[2])] : nil;
        bool drawn = art && (first == 2 || bad);
        uint32_t across = 0, down = 0;
        for (int i = first; drawn && i < argc; i += 4) {
            const uint32_t width = (uint32_t)atoi(argv[i + 1]), height = (uint32_t)atoi(argv[i + 2]);
            NSData *list = [NSData dataWithContentsOfFile:@(argv[i])];
            NSMutableData *picture = [NSMutableData dataWithLength:(size_t)width * height * 4];
            // Refuse a cold load and then a reload. A successful retry must work
            // and the first picture's bank must survive the second refusal.
            if (bad && i <= first + 4) {
                char why[512] = {0};
                if (packet_prepare(bad.bytes, (uint32_t)(bad.length / 4), width, height, why) ||
                    !strstr(why, "decode a background page")) {
                    fprintf(stderr, "metal: expected a refused background, got %s\n", why);
                    return 1;
                }
            }
            // Keep the same live textures across consecutive frames of a stage.
            if (width != across || height != down) {
                drawn = packet_prepare(art.bytes, (uint32_t)(art.length / 4), width, height, error);
                across = width;
                down = height;
            }
            drawn = drawn && list && packet_present(list.bytes, picture.mutableBytes, error) &&
                [picture writeToFile:@(argv[i + 3]) atomically:NO];
        }
        if (!drawn) fprintf(stderr, "metal: %s\n", error);
        return !drawn;
    }
}
