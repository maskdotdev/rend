#include "pixel_packets.h"
#include "../../desktop/packet_resources.h"
#include "../../desktop/stage.h"
#include <CoreGraphics/CoreGraphics.h>
#include <ImageIO/ImageIO.h>
#include <OpenGL/OpenGL.h>
#include <OpenGL/gl3.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static CGLContextObj context;
static Renderer *renderer;
static GLuint framebuffer, color;
static uint32_t pixel_width, pixel_height;

static bool refuse(char *error, const char *why) {
    snprintf(error, REND_ERROR, "%s", why);
    return false;
}

// Ask ImageIO for the dimensions before decoding. Keep 8-bit straight RGBA exactly
// when available. Indexed images, RGB backgrounds and WebP need a bitmap conversion.
Image *packet_decode(PacketFile file, const char *name, bool atlas, uint32_t limit, char *error) {
    CFDataRef data = CFDataCreateWithBytesNoCopy(NULL, file.bytes, file.size, kCFAllocatorNull);
    CGImageSourceRef source = data ? CGImageSourceCreateWithData(data, NULL) : NULL;
    if (data) CFRelease(data);
    CFDictionaryRef info = source ? CGImageSourceCopyPropertiesAtIndex(source, 0, NULL) : NULL;
    int w = 0, h = 0;
    if (info) {
        CFNumberRef width = CFDictionaryGetValue(info, kCGImagePropertyPixelWidth);
        CFNumberRef height = CFDictionaryGetValue(info, kCGImagePropertyPixelHeight);
        if (width) CFNumberGetValue(width, kCFNumberIntType, &w);
        if (height) CFNumberGetValue(height, kCFNumberIntType, &h);
        CFRelease(info);
    }
    CGImageRef image = source && packet_dimensions(w, h, atlas, (int)limit) ? CGImageSourceCreateImageAtIndex(source, 0, NULL) : NULL;
    if (source) CFRelease(source);
    Image *result = NULL;
    if (image && CGImageGetWidth(image) == (size_t)w && CGImageGetHeight(image) == (size_t)h) {
        result = image_pixels(image);
        if (!result) {
            const size_t size = (size_t)w * h * 4;
            CFMutableDataRef storage = CFDataCreateMutable(NULL, (CFIndex)size);
            if (storage) CFDataSetLength(storage, (CFIndex)size);
            uint8_t *bytes = storage ? CFDataGetMutableBytePtr(storage) : NULL;
            CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
            CGContextRef bitmap = bytes ? CGBitmapContextCreate(bytes, w, h, 8, w * 4, space,
                kCGBitmapByteOrder32Big | kCGImageAlphaPremultipliedLast) : NULL;
            if (space) CGColorSpaceRelease(space);
            if (bitmap) {
                CGContextSetBlendMode(bitmap, kCGBlendModeCopy);
                CGContextDrawImage(bitmap, CGRectMake(0, 0, w, h), image);
                CGContextRelease(bitmap);
                for (size_t i = 0; i < size; i += 4) {
                    unsigned a = bytes[i + 3];
                    if (a && a < 255) {
                        for (int c = 0; c < 3; c++) bytes[i + c] = (uint8_t)((bytes[i + c] * 255 + a / 2) / a);
                    }
                }
                result = malloc(sizeof *result);
                if (result) *result = (Image){w, h, w * 4, bytes, storage};
            }
            if (!result && storage) CFRelease(storage);
        }
    }
    if (image) CGImageRelease(image);
    if (!result) snprintf(error, REND_ERROR, "could not decode %s (%dx%d)", name, w, h);
    return result;
}

static bool setup(char *error) {
    CGLPixelFormatAttribute attributes[] = {
        kCGLPFAOpenGLProfile, (CGLPixelFormatAttribute)kCGLOGLPVersion_GL4_Core,
        kCGLPFAAccelerated, kCGLPFAAllowOfflineRenderers, 0
    };
    CGLPixelFormatObj format = NULL;
    GLint count = 0;
    if (CGLChoosePixelFormat(attributes, &format, &count) || !format) return refuse(error, "no OpenGL pixel format");
    CGLError status = CGLCreateContext(format, NULL, &context);
    CGLReleasePixelFormat(format);
    if (status || CGLSetCurrentContext(context)) return refuse(error, "could not open the packet graphics context");
    glGenFramebuffers(1, &framebuffer);
    glBindFramebuffer(GL_FRAMEBUFFER, framebuffer);
    glGenRenderbuffers(1, &color);
    glBindRenderbuffer(GL_RENDERBUFFER, color);
    glRenderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, pixel_width, pixel_height);
    glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, color);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) return refuse(error, "could not make a packet surface");
    renderer = renderer_create(error);
    return renderer != NULL;
}

bool packet_prepare(const uint32_t *art, uint32_t words, uint32_t width, uint32_t height, char error[512]) {
    if (!width || width > STAGE_MAX || !height || height > STAGE_MAX) return refuse(error, "invalid packet dimensions");
    if (renderer && (width != pixel_width || height != pixel_height)) return refuse(error, "packet dimensions changed");
    pixel_width = width;
    pixel_height = height;
    if (!renderer && !setup(error)) return false;
    if (CGLSetCurrentContext(context)) return refuse(error, "lost the packet graphics context");
    return packet_assets(renderer, art, words, error);
}

bool packet_present(const uint32_t *frame, uint32_t *bgra, char error[512]) {
    if (CGLSetCurrentContext(context)) return refuse(error, "lost the packet graphics context");
    if (!renderer_draw(renderer, frame, pixel_width, pixel_height, NULL, error)) return false;
    glReadPixels(0, 0, pixel_width, pixel_height, GL_BGRA, GL_UNSIGNED_INT_8_8_8_8_REV, bgra);
    if (glGetError() != GL_NO_ERROR) return refuse(error, "could not read the packet surface");
    uint32_t row[STAGE_MAX];
    const size_t pitch = pixel_width * sizeof(*bgra);
    for (unsigned y = 0; y < pixel_height / 2; y++) {
        uint32_t *top = bgra + y * pixel_width, *bottom = bgra + (pixel_height - 1 - y) * pixel_width;
        memcpy(row, top, pitch);
        memcpy(top, bottom, pitch);
        memcpy(bottom, row, pitch);
    }
    return true;
}

void packet_close(void) {
    if (!context) return;
    CGLSetCurrentContext(context);
    if (renderer) renderer_destroy(renderer);
    renderer = NULL;
    glDeleteRenderbuffers(1, &color);
    glDeleteFramebuffers(1, &framebuffer);
    CGLSetCurrentContext(NULL);
    CGLReleaseContext(context);
    context = NULL;
}
