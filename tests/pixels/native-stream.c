// Stand in for GL to check the bytes and bounds before driver conversion.
// Compile and run with node tests/pixels/native-pages.mjs --sdl.
#include "pictures.h"
#include "cartridge.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static unsigned frame, total, strips, frames, received[4];
static bool finished;
static FILE *reference;
static unsigned char scratch[256 * 1024];

bool quads_places(Quads *q, unsigned first, unsigned count, char *error) {
    (void)q; (void)error;
    return first == SESSION_FIRST && count == SESSION_PLACES;
}

void quads_drop(Quads *q, unsigned page) {
    (void)q;
    assert(page == SESSION_FIRST);
}

bool quads_strip(Quads *q, unsigned page, unsigned channels, unsigned width, unsigned height,
                 unsigned compression, unsigned level, unsigned y, unsigned rows, const void *pixels, bool last, int lod, char *error) {
    (void)q; (void)error;
    assert(!compression && lod == -1);
    assert(page == SESSION_FIRST && !finished && channels == SESSION_CHANNELS);
    assert(level < channels && rows && y + rows <= (height >> level));
    assert(y == received[level]);
    received[level] += rows;
    if (last) for (unsigned i = 0; i < channels; i++) assert(received[i] == (height >> i));
    const unsigned bytes = (width >> level) * rows * channels;
    frame += bytes;
    assert(frame <= sizeof scratch);
    if (reference) {
        unsigned at = y * (width >> level) * channels;
        for (unsigned i = 0; i < level; i++) at += (width >> i) * (height >> i) * channels;
        assert(fseek(reference, at, SEEK_SET) == 0);
        assert(fread(scratch, 1, bytes, reference) == bytes);
        assert(!memcmp(scratch, pixels, bytes));
    }
    total += bytes;
    strips++;
    finished = last;
    return true;
}

int main(int argc, char **argv) {
    (void)argv;
    char error[REND_ERROR] = {0};
    const bool measure = argc > 1;
    if (!measure) {
        reference = fopen("pixels", "rb");
        assert(reference);
    }
    const uint32_t waiting[] = {0x80000001, 0}, corrupt[] = {0x80000002, 0}, resident[] = {1, 0};
    const uint32_t batch[] = {SESSION_ARRIVAL, 2, 0, 1}, duplicate[] = {SESSION_ARRIVAL, 4, 0, 1, 0, 1};
    uint32_t inbox[6];
    Pictures *s = pictures_open("", NULL, error);
    assert(s);
    if (!measure) {
        pictures_follow(s, waiting);
        SDL_Delay(20); // Let the producer fill the queue and block.
        pictures_follow(s, corrupt);
        assert(pictures_ready(s, corrupt, batch, 4) == -1);
        SDL_Delay(5);
    }
    pictures_follow(s, waiting);
    assert(pictures_ready(s, waiting, batch, 3) == -1);
    assert(pictures_ready(s, waiting, duplicate, 6) == -1);
    assert(!pictures_ready(s, waiting, batch, 4));
    Uint64 start = SDL_GetTicksNS();
    while (!finished) {
        assert(!pictures_arrivals(s, waiting, inbox));
        assert(!pictures_ready(s, resident, NULL, 0));
        frame = 0;
        assert(pictures_upload(s, error));
        if (frame) frames++;
        else SDL_DelayNS(100000);
        assert(SDL_GetTicksNS() - start < 10000000000ull);
    }
    printf("%u bytes, %u strips, %u upload passes, %.2f ms without frame pacing or GPU\n",
           total, strips, frames, (SDL_GetTicksNS() - start) / 1e6);
    assert(pictures_arrivals(s, waiting, inbox) == 4 && !memcmp(inbox, batch, sizeof batch));
    assert(pictures_ready(s, waiting, batch, 4) == 1);
    assert(pictures_ready(s, resident, NULL, 0) == 1);
    assert(!pictures_arrivals(s, resident, inbox));
    if (!measure) {
        assert(fgetc(reference) == EOF);
        fclose(reference);
        pictures_follow(s, corrupt);
        while (pictures_upload(s, error)) {
            SDL_Delay(1);
            assert(SDL_GetTicksNS() - start < 10000000000ull);
        }
        assert(strstr(error, "damaged picture 2"));
        pictures_follow(s, waiting);
        SDL_Delay(20); // Shutdown must wake a producer blocked on a full queue.
    }
    pictures_close(s);
    return 0;
}
