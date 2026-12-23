// Shows sprite frames that Blood rasterizes at 320x180, scaled up by the compositor. Main thread only.
// Functions that return int give 1 on success. Otherwise err, of REND_ERROR bytes, says why.
#ifndef REND_MACOS_LIGHT_H
#define REND_MACOS_LIGHT_H
#import <AppKit/AppKit.h>
#include <stddef.h>
#include <stdint.h>

int light_attach(NSView *view, char *err); // Before the view joins its window. It must not be flipped.
void light_resize(void); // After the view's size or backing scale changed.
int light_open(const char *path, char *err); // Maps the atlas: 256 BGRA colors, then 512x256 indexed texels.
int light_present(const uint32_t *frame, char *err); // REND_WORDS words. Returns what rp_show does. Only RP_SHOWN changes the picture.
void light_close(void); // Safe at any point, also before light_attach.
size_t light_surface_bytes(void); // Allocated for all surfaces.
unsigned light_surface_count(void);
#endif
