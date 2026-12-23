// Calls the release Blood renderer through its C header and compares it with a plain C version.
//
//   blood build raster.draw --release --opt 3 --emit staticlib -o .rend/libraster.a
//   cc -std=c11 -O2 -Wall -Wextra -Werror tests/raster.c .rend/libraster.a -o .rend/raster && .rend/raster
#include "../platform/raster/raster.h"
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { WORDS = 12328, COUNT = 32, PACKETS = 40, STRIDE = 12, GUARD = 64 };

static uint32_t frame[WORDS], palette[RP_RASTER_COLORS], expected[RP_RASTER_PIXELS];
static uint32_t pixels[GUARD + RP_RASTER_PIXELS + GUARD];
static uint32_t *const dst = pixels + GUARD;
static uint8_t texels[RP_RASTER_TEXELS];

#define CHECK(ok) do { if (!(ok)) { \
    fprintf(stderr, "raster.c:%d: %s\n", __LINE__, #ok); exit(1); } } while (0)

static uint32_t next(void) {
    static uint32_t x = 2463534242u;
    x ^= x << 13;
    x ^= x >> 17;
    return x ^= x << 5;
}

static uint32_t draw(void) {
    memset(pixels, 0x5a, sizeof pixels);
    uint32_t result = rp_raster(frame, WORDS, palette, RP_RASTER_COLORS, texels, RP_RASTER_TEXELS, dst, RP_RASTER_PIXELS);
    for (int i = 0; i < GUARD; i++) CHECK(pixels[i] == 0x5a5a5a5a && dst[RP_RASTER_PIXELS + i] == 0x5a5a5a5a);
    return result;
}

static bool untouched(void) {
    for (int i = 0; i < RP_RASTER_PIXELS; i++) if (dst[i] != 0x5a5a5a5a) return false;
    return true;
}

static void sprite(int x, int y, uint32_t ax, uint32_t ay, uint32_t w, uint32_t h) {
    uint32_t *p = frame + PACKETS + STRIDE * frame[COUNT]++;
    const uint32_t words[STRIDE] = {1, (uint32_t)(x * 3 + 4096), (uint32_t)(y * 3 + 4096), w * 3, h * 3,
                                    ax, ay, w, h, 0xffffffff, 0, 0};
    memcpy(p, words, sizeof words);
    for (int row = 0; row < (int)h; row++) {
        for (int column = 0; column < (int)w; column++) {
            int to_x = x + column, to_y = y + row;
            if (to_x < 0 || to_x >= RP_RASTER_WIDTH || to_y < 0 || to_y >= RP_RASTER_HEIGHT) continue;
            uint32_t color = palette[texels[(ay + (uint32_t)row) * 512 + ax + (uint32_t)column]];
            uint32_t *under = &expected[to_y * RP_RASTER_WIDTH + to_x], alpha = color >> 24, out = 0xff000000;
            for (int k = 0; k < 24; k += 8)
                out |= (((color >> k & 255) * alpha + (*under >> k & 255) * (255 - alpha) + 127) / 255) << k;
            *under = out;
        }
    }
}

int main(void) {
    for (uint32_t i = 0; i < RP_RASTER_COLORS; i++)
        palette[i] = i % 3 == 0 ? next() & 0xffffff : i % 3 == 1 ? next() | 0xff000000 : next();
    for (uint32_t i = 0; i < RP_RASTER_TEXELS; i++) texels[i] = (uint8_t)(next() >> 24);
    frame[36] = 960;
    frame[37] = 540;

    for (int run = 0; run < 500; run++) {
        for (int i = 0; i < RP_RASTER_PIXELS; i++) expected[i] = 0xff000000;
        frame[COUNT] = 0;
        sprite(0, 0, 0, 0, RP_RASTER_WIDTH, RP_RASTER_HEIGHT);
        for (int i = 0; i < 64; i++) {
            uint32_t w = 1 + next() % 64, h = 1 + next() % 64;
            sprite((int)(next() % 400) - 70, (int)(next() % 260) - 70, next() % (513 - w), next() % (257 - h), w, h);
        }
        CHECK(draw() == 1);
        CHECK(!memcmp(dst, expected, sizeof expected));

        // Exercise the exported strip ABI with a different crop of each reference picture.
        unsigned first = next() % RP_RASTER_HEIGHT;
        size_t count = (1 + next() % (RP_RASTER_HEIGHT - first)) * RP_RASTER_WIDTH;
        memset(pixels, 0x5a, sizeof pixels);
        CHECK(rp_raster_rows(frame, WORDS, palette, 256, texels, RP_RASTER_TEXELS, first, dst, count) == 1);
        CHECK(!memcmp(dst, expected + first * RP_RASTER_WIDTH, count * sizeof *dst));
        CHECK(dst[-1] == 0x5a5a5a5a && dst[count] == 0x5a5a5a5a);
    }

    // Lengths count elements, and an empty buffer may be null.
    size_t used = PACKETS + STRIDE * (size_t)frame[COUNT];
    CHECK(rp_raster(frame, used, palette, 256, texels, RP_RASTER_TEXELS, dst, RP_RASTER_PIXELS) == 1);
    memset(pixels, 0x5a, sizeof pixels);
    CHECK(rp_raster(frame, used - 1, palette, 256, texels, RP_RASTER_TEXELS, dst, RP_RASTER_PIXELS) == 0);
    CHECK(rp_raster(frame, used, palette, 255, texels, RP_RASTER_TEXELS, dst, RP_RASTER_PIXELS) == 0);
    CHECK(rp_raster(frame, used, palette, 256, texels, RP_RASTER_TEXELS - 1, dst, RP_RASTER_PIXELS) == 0);
    CHECK(rp_raster(frame, used, palette, 256, texels, RP_RASTER_TEXELS, dst, RP_RASTER_PIXELS - 1) == 0);
    CHECK(rp_raster(NULL, 0, NULL, 0, NULL, 0, NULL, 0) == 0);
    CHECK(!rp_raster_rows(frame, used, palette, 256, texels, RP_RASTER_TEXELS, 179, dst, 640));
    CHECK(!rp_raster_rows(frame, used, palette, 256, texels, RP_RASTER_TEXELS, UINT32_MAX, dst, 320));
    CHECK(!rp_raster_rows(frame, used, palette, 256, texels, RP_RASTER_TEXELS, 0, NULL, 0));
    CHECK(untouched());

    // Any garbage in a packet is refused or drawn inside the buffer. It never traps.
    int refused = 0;
    for (int run = 0; run < 20000; run++) {
        uint32_t *word = frame + PACKETS + next() % (STRIDE * frame[COUNT]), before = *word;
        *word = run % 2 ? next() : next() % 9000;
        if (!draw()) {
            CHECK(untouched());
            refused++;
        }
        *word = before;
    }
    CHECK(refused > 0 && draw() == 1);
    puts("raster: ok");
    return 0;
}
