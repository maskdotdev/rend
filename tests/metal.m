// A real GPU, independent of AppKit and the macOS presenter. The first 303 pictures are the
// same round as tests/light-frames.c. The rest exercise the parts of the shader Sunskip doesn't use.
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#include "../platform/raster/raster.h"
#include "../platform/desktop/stage.h"
#include "linked.h"
#include "gpu.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "metal.m:%d: %s\n", __LINE__, #x); exit(1); } } while (0)
enum { WIDTH = 320, HEIGHT = 180, PITCH = WIDTH * 4, WORDS = 12, SHOWS = 303 };
static uint32_t request[REND_INPUT] = {2, 0, 0, 480, 270, 3, UINT32_MAX}, frame[REND_WORDS];
static uint32_t reference[WIDTH * HEIGHT];
static uint64_t state[WORDS], times[SHOWS];
static unsigned shown;
static struct { uint32_t palette[256]; uint8_t indices[512 * 256]; } atlas;
static IOSurfaceRef surfaces[4];

static uint32_t checked(uint32_t result) {
    if (gpu_last_trap_code()) {
        fprintf(stderr, "Metal trap: %s\n", gpu_last_trap_msg());
        exit(1);
    }
    return result;
}

static void compare(bool record) {
    CHECK(rp_raster(frame, REND_WORDS, atlas.palette, 256, atlas.indices, sizeof atlas.indices, reference, WIDTH * HEIGHT));
    IOSurfaceRef surface = surfaces[shown % 3];
    uint64_t start = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    uint32_t code = checked(rp_metal_draw(state, WORDS, (uintptr_t)surface, frame, REND_WORDS));
    uint64_t elapsed = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - start;
    if (code != 1) fprintf(stderr, "Metal draw failed at step %u\n", code);
    CHECK(code == 1);
    CHECK(!IOSurfaceLock(surface, kIOSurfaceLockReadOnly, NULL));
    const uint32_t *pixels = IOSurfaceGetBaseAddress(surface);
    CHECK(pixels && !memcmp(pixels, reference, sizeof reference));
    if (record) {
        CHECK(shown < SHOWS);
        times[shown] = elapsed;
        CHECK(fwrite(pixels, sizeof reference, 1, stdout) == 1);
    }
    CHECK(!IOSurfaceUnlock(surface, kIOSurfaceLockReadOnly, NULL));
    shown++;
}

static void turn(uint32_t ticks, uint32_t op) {
    request[1] = ticks;
    request[2] = op;
    CHECK(rend_frame(request, REND_INPUT, frame, REND_WORDS) == 1 && !game_last_trap_code());
    memcpy(request + 8, frame, REND_STATE * 4);
    if (op != 1) compare(true); // A tap is a down and an up before the same presentation.
}

static void exercise(void) {
    // A translucent clipped rectangle, a tinted 5 × 7 sprite and a stack of overlapping packets.
    const uint32_t box[12] = {0, 4096 - 300, 4096, 1200, 540, 0, 0, 0, 0, 0x33669980};
    const uint32_t sprite[12] = {1, 4096 - 21, 4096 - 33, 600, 840, 3, 5, 40, 40, 0x80ff40a0};
    for (unsigned n = 1; n <= 64; ++n) {
        frame[32] = n;
        uint32_t *p = frame + 40 + (n - 1) * 12;
        memcpy(p, n % 2 ? box : sprite, sizeof box);
        p[1] += n * 12;
        p[2] += n * 6;
        p[9] += n * 0x00408125;
        compare(false);
    }
    // The three texture slots are fixed. Bad packets must not reach the GPU or displace a surface.
    CHECK(checked(rp_metal_draw(state, WORDS, (uintptr_t)surfaces[3], frame, REND_WORDS)) == 8);
    frame[40 + 63 * 12 + 7] = 0;
    CHECK(checked(rp_metal_draw(state, WORDS, (uintptr_t)surfaces[0], frame, REND_WORDS)) == 0);
    frame[32] = 1;
    compare(false);
}

static void refuse_wrong_size(void) {
    NSDictionary *layout = @{(id)kIOSurfaceWidth:@16, (id)kIOSurfaceHeight:@16,
                             (id)kIOSurfaceBytesPerElement:@4, (id)kIOSurfacePixelFormat:@((uint32_t)'BGRA')};
    IOSurfaceRef small = IOSurfaceCreate((__bridge CFDictionaryRef)layout);
    CHECK(small);
    CHECK(checked(rp_metal_draw(state, WORDS, (uintptr_t)small, frame, REND_WORDS)) == 9);
    CFRelease(small);
}

static int ascending(const void *l, const void *r) {
    uint64_t a = *(const uint64_t *)l, b = *(const uint64_t *)r;
    return (a > b) - (a < b);
}

int main(int argc, char **argv) {
    @autoreleasepool {
        CHECK(argc == 3 && !isatty(STDOUT_FILENO));
        NSData *shader = [NSData dataWithContentsOfFile:@(argv[1])];
        NSData *art = [NSData dataWithContentsOfFile:@(argv[2])];
        CHECK(shader.length && art.length == sizeof atlas);
        memcpy(&atlas, art.bytes, sizeof atlas);
        for (int i = 0; i < 4; ++i) {
            NSDictionary *layout = @{(id)kIOSurfaceWidth:@(WIDTH), (id)kIOSurfaceHeight:@(HEIGHT),
                                     (id)kIOSurfaceBytesPerElement:@4, (id)kIOSurfaceBytesPerRow:@(PITCH),
                                     (id)kIOSurfacePixelFormat:@((uint32_t)'BGRA')};
            surfaces[i] = IOSurfaceCreate((__bridge CFDictionaryRef)layout);
            CHECK(surfaces[i] && IOSurfaceGetBytesPerRow(surfaces[i]) == PITCH);
        }
        // Exercise partial initialization and release with a broken library, then open again.
        uint8_t invalid[16] = {0};
        CHECK(checked(rp_metal_open(invalid, sizeof invalid, art.bytes, art.length, state, WORDS)) == 4);
        for (int i = 0; i < WORDS; ++i) CHECK(!state[i]);
        uint32_t code = checked(rp_metal_open(shader.bytes, shader.length, art.bytes, art.length, state, WORDS));
        if (code != 1) fprintf(stderr, "Metal setup failed at step %u\n", code);
        CHECK(code == 1);
        CHECK(!checked(rp_metal_open(shader.bytes, shader.length, art.bytes, art.length, state, WORDS)));
        turn(0, 0);
        refuse_wrong_size(); // Even after this rejection all three slots must remain usable.
        turn(0, 1);
        turn(0, 2);
        for (int i = 1; i <= 300; ++i) {
            turn(1, 0);
            if (i == 125) { turn(0, 1); turn(0, 2); }
        }
        CHECK(shown == SHOWS && frame[1] == 300 && frame[2] == 1 && frame[6] == 2);
        exercise();
        CHECK(checked(rp_metal_close(state, WORDS)) == 1);
        CHECK(checked(rp_metal_close(state, WORDS)) == 1);
        for (int i = 0; i < WORDS; ++i) CHECK(!state[i]);
        for (int i = 0; i < 4; ++i) CFRelease(surfaces[i]);
        qsort(times + 1, SHOWS - 1, sizeof *times, ascending);
        fprintf(stderr, "Metal matched %u frames. Submit through completion, first %.1f us, median %.1f us, p95 %.1f us.\n",
                shown, times[0] * 0.001, times[151] * 0.001, times[287] * 0.001);
        CHECK(!fflush(stdout));
    }
}
