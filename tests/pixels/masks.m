// Each list and its ordinary painter's-order control must produce exactly the same bytes.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include "pixel_quads.h"
#include <assert.h>

int main(int argc, char **argv) {
    @autoreleasepool {
        char error[512] = {0};
        assert(argc > 2 && (argc - 2) % 5 == 0);
        quads_start();
        NSData *art = [NSData dataWithContentsOfFile:@(argv[1])];
        for (int i = 2; i < argc; i += 5) @autoreleasepool {
            const unsigned w = atoi(argv[i]), h = atoi(argv[i + 1]), panels = atoi(argv[i + 2]);
            if (!packet_prepare(art.bytes, (uint32_t)(art.length / 4), w, h, error)) {
                fprintf(stderr, "%s\n", error);
                return 1;
            }
            NSMutableData *images[2];
            for (unsigned j = 0; j < 2; ++j) {
                NSData *list = [NSData dataWithContentsOfFile:@(argv[i + 3 + j])];
                images[j] = [NSMutableData dataWithLength:(size_t)w * h * 4];
                quads_masked = 0;
                if (!list || !packet_present(list.bytes, images[j].mutableBytes, error)) {
                    fprintf(stderr, "%s\n", error);
                    return 1;
                }
                const unsigned expected = !j && [quads_card() supportsFamily:MTLGPUFamilyApple1] ? panels : 0;
                if (quads_masked != expected) {
                    fprintf(stderr, "%s: expected %u panels, drew %u first\n", argv[i + 3 + j], expected, quads_masked);
                    return 1;
                }
            }
            if (![images[0] isEqualToData:images[1]]) {
                const uint32_t *a = images[0].bytes, *b = images[1].bytes;
                int n = 0;
                for (unsigned k = 0; k < w * h; k++)
                    if (a[k] != b[k] && ++n < 8) fprintf(stderr, "%u,%u %08x %08x\n", k % w, k / w, a[k], b[k]);
                fprintf(stderr, "%s: changed %d pixels behind a panel\n", argv[i + 3], n);
                return 1;
            }
            if (i == 2) assert(quads_trim(true, 0));
        }
        packet_close();
    }
    return 0;
}
