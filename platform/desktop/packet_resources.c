// Shared by the Mac and SDL packet presenters. Names identify a staged revision,
// never file paths supplied by a game. All renderer calls run on the display thread.
#include "packet_resources.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { VERTEX, FRAGMENT, ATLAS, LAKE, PARTS, FOOTER = 11 };

static PacketFile staging[PARTS]; // Only borrowed during renderer_prepare.
static uint64_t revision;

static bool refuse(char *error, const char *why) {
    snprintf(error, REND_ERROR, "%s", why);
    return false;
}

char *packet_shader(const char *name, int *length, char *error) {
    const PacketFile source = staging[name[0] == 'v' ? VERTEX : FRAGMENT];
    if (!source.size || source.size > 256 * 1024) {
        refuse(error, "invalid shader length");
        return NULL;
    }
    char *copy = malloc(source.size);
    if (!copy) {
        refuse(error, "could not allocate shader source");
        return NULL;
    }
    memcpy(copy, source.bytes, source.size);
    *length = (int)source.size;
    return copy;
}

bool packet_dimensions(int w, int h, bool atlas, int limit) {
    if (w < 1 || h < 1 || w > limit || h > limit) return false;
    if (!atlas) return true;
#ifdef REND_SPRITES
    return w == 512 && h == 256;
#elif defined(REND_LARGE_ATLAS)
    return w >= 1024 && h >= 512 && w <= 2048 && h <= 2048;
#else
    return w == 1024 && h == 512;
#endif
}

Image *packet_image(const char *name, bool atlas, uint32_t limit, char *error) {
    const PacketFile file = staging[atlas ? ATLAS : LAKE];
#ifdef REND_NATIVE
    return packet_decode(file, name, atlas, limit, error);
#else
    // SDL supports PNG. The portable packager expands WebP backgrounds to PNG.
    const uint8_t *bytes = file.bytes;
    if (file.size >= 24 && memcmp(bytes, "\x89PNG\r\n\x1a\n\0\0\0\rIHDR", 16) == 0) {
        uint32_t dimensions[2];
        memcpy(dimensions, bytes + 16, sizeof dimensions);
        const int w = (int)SDL_Swap32BE(dimensions[0]), h = (int)SDL_Swap32BE(dimensions[1]);
        if (packet_dimensions(w, h, atlas, (int)limit)) {
            SDL_IOStream *input = SDL_IOFromConstMem(bytes, file.size);
            SDL_Surface *image = input ? SDL_LoadPNG_IO(input, true) : NULL;
            if (image && image->format != SDL_PIXELFORMAT_RGBA32) {
                SDL_Surface *original = image;
                image = SDL_ConvertSurface(original, SDL_PIXELFORMAT_RGBA32);
                SDL_DestroySurface(original);
            }
            if (image && image->w == w && image->h == h) return image;
            SDL_DestroySurface(image);
        }
    }
    snprintf(error, REND_ERROR, "could not decode %s as a bounded PNG", name);
    return NULL;
#endif
}

bool packet_assets(Renderer *renderer, const uint32_t *art, uint32_t words, char *error) {
    if (words < FOOTER) return refuse(error, "missing packet assets");
    const uint32_t *info = art + words - FOOTER;
#ifdef REND_SPRITES
    const uint32_t mode = 1;
#elif defined(REND_LARGE_ATLAS)
    const uint32_t mode = 2;
#else
    const uint32_t mode = 0;
#endif
    if (info[0] != 0x31415052 || info[2] != mode || info[1] % 4) return refuse(error, "wrong packet asset format");
    const size_t size = (words - FOOTER) * sizeof *art;
    PacketFile parts[PARTS];
    size_t at = info[1];
    for (unsigned i = 0; i < PARTS; i++) {
        const uint32_t length = info[3 + i];
        if (at + length > size || (length == 0) != (i == LAKE && mode == 1)) return refuse(error, "truncated packet assets");
        parts[i] = (PacketFile){(const uint8_t *)art + at, length};
        at += length;
    }
    if (size - at >= 4) return refuse(error, "wrong packet asset size");
    Assets assets = {0};
    char *names[] = {assets.vertex, assets.fragment, assets.atlas, assets.lake};
    revision++;
    for (unsigned i = 0; i < PARTS; i++) snprintf(names[i], REND_PATH, "%c-%llu", "vfal"[i], (unsigned long long)revision);
    memcpy(assets.material, info + 7, sizeof assets.material);
    for (size_t i = 0; i < 4; ++i) {
        if (!isfinite(assets.material[i])) return refuse(error, "invalid material");
    }
    memcpy(staging, parts, sizeof staging);
    bool ready = renderer_prepare(renderer, &assets, error);
    memset(staging, 0, sizeof staging);
    if (ready) renderer_commit(renderer);
    return ready;
}
