#include "image.h"
#include <CoreGraphics/CoreGraphics.h>
#include <stdlib.h>

// Takes the decoder's own pixels. Drawing into a bitmap context instead would match colors to the
// context's color space and premultiply alpha, and both change bytes.
#ifndef REND_PACKED
static
#endif
Image *image_pixels(CGImageRef source) {
    uint32_t layout = CGImageGetBitmapInfo(source);
    if (CGImageGetBitsPerComponent(source) != 8 || CGImageGetBitsPerPixel(source) != 32 ||
        CGColorSpaceGetModel(CGImageGetColorSpace(source)) != kCGColorSpaceModelRGB ||
        (layout & ~(uint32_t)kCGBitmapByteOrder32Big) != kCGImageAlphaLast) return NULL; // The default order is big too.
    size_t width = CGImageGetWidth(source), height = CGImageGetHeight(source), pitch = CGImageGetBytesPerRow(source);
    CFDataRef data = CGDataProviderCopyData(CGImageGetDataProvider(source));
    if (!data) return NULL;
    Image *image = (size_t)CFDataGetLength(data) >= pitch * height ? malloc(sizeof *image) : NULL;
    if (image) *image = (Image){(int)width, (int)height, (int)pitch, CFDataGetBytePtr(data), data};
    else CFRelease(data);
    return image;
}

Image *image_load(const char *path) {
    CGDataProviderRef file = CGDataProviderCreateWithFilename(path);
    CGImageRef source = file ? CGImageCreateWithPNGDataProvider(file, NULL, false, kCGRenderingIntentDefault) : NULL;
    Image *image = source ? image_pixels(source) : NULL;
    CGImageRelease(source); // Both accept null.
    CGDataProviderRelease(file);
    return image;
}

void image_free(Image *image) {
    if (!image) return;
    CFRelease(image->data);
    free(image);
}
