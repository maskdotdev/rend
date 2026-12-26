// PNG decoding for the native player. platform/desktop/draw.c checks the header first.
#ifndef REND_IMAGE_H
#define REND_IMAGE_H

typedef struct {
    int w, h, pitch;    // Pixels, and bytes from one row to the next.
    const void *pixels; // RGBA bytes exactly as in the file: top row first, straight alpha.
    const void *data;   // Owns pixels.
} Image;

// Null unless the file is a PNG with 8-bit RGBA pixels. Other kinds would need a conversion.
Image *image_load(const char *path);
#ifdef REND_PACKED
#include <CoreGraphics/CoreGraphics.h>
Image *image_pixels(CGImageRef source);
#endif
void image_free(Image *image);
#endif
