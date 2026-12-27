// Draws lists with the Mac player's own renderer and no window: metal ART, then LIST WIDTH HEIGHT PICTURE for each.
#import <Foundation/Foundation.h>
#include "pixel_packets.h"

int main(int argc, char **argv) {
    @autoreleasepool {
        char error[512] = "expected artwork and four words for every picture";
        NSData *art = argc > 5 && argc % 4 == 2 ? [NSData dataWithContentsOfFile:@(argv[1])] : nil;
        bool drawn = art != nil;
        uint32_t across = 0, down = 0;
        for (int i = 2; drawn && i < argc; i += 4) {
            const uint32_t width = (uint32_t)atoi(argv[i + 1]), height = (uint32_t)atoi(argv[i + 2]);
            NSData *list = [NSData dataWithContentsOfFile:@(argv[i])];
            NSMutableData *picture = [NSMutableData dataWithLength:(size_t)width * height * 4];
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
