// Asset interface for draw.c when the presentation is in a packed session. All
// memory belongs to the caller and is borrowed only until renderer_prepare returns.
#pragma once
#include "stage.h"
#ifdef REND_NATIVE
#include "../native/macos/image.h"
#else
typedef SDL_Surface Image;
static inline void image_free(Image *image) { SDL_DestroySurface(image); }
#endif

typedef struct { const uint8_t *bytes; uint32_t size; } PacketFile;
bool packet_assets(Renderer *renderer, const uint32_t *art, uint32_t words, char *error);
char *packet_shader(const char *name, int *length, char *error);
Image *packet_image(const char *name, bool atlas, uint32_t limit, char *error);
bool packet_dimensions(int width, int height, bool atlas, int limit);
#ifdef REND_NATIVE
Image *packet_decode(PacketFile file, const char *name, bool atlas, uint32_t limit, char *error);
#endif
