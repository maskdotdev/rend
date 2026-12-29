// Blood draws straight into a small shared surface. The compositor scales it, so nothing here is window sized.
#include "light.h"
#include "../bridge.h"
#include "../../desktop/stage.h"
#include "../../raster/raster.h"
#import <IOSurface/IOSurface.h>
#import <QuartzCore/QuartzCore.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

enum {
    WIDTH = RP_RASTER_WIDTH, HEIGHT = RP_RASTER_HEIGHT, PITCH = WIDTH * 4,
    COLORS = RP_RASTER_COLORS, TEXELS = RP_RASTER_TEXELS,
    SURFACES = 3, MAX_SURFACE_BYTES = 245760,
    FIRST_RESUBMIT = 4, RESUBMIT_INTERVAL = 16 // Busy frames in a row before submitting the picture again, and between repeats.
};

#ifdef REND_METAL
#include "gpu.h" // Generated from the Blood exports.
static uint64_t gpu[12];
extern const uint8_t shader[] __asm("section$start$__TEXT$__rend_shader");
extern const uint8_t shader_end[] __asm("section$end$__TEXT$__rend_shader");
#else
extern int32_t raster_last_trap_code(void);
extern const char *raster_last_trap_msg(void);
#endif

typedef struct {
    uint32_t palette[COLORS];
    uint8_t texels[TEXELS];
} Atlas;
_Static_assert(sizeof(Atlas) == 132096, "atlas layout");
_Static_assert(SURFACES * MAX_SURFACE_BYTES == 737280, "update the display budget in tools/export/projects/src/cartridge_light.blood");

static NSView *stage;
static CALayer *picture; // Covers the viewport. The black layer behind it shows as bars.
#ifdef REND_METAL
static bool ready;
#else
static const Atlas *atlas;
#endif
static IOSurfaceRef surfaces[SURFACES]; // Most recently shown first.
static unsigned surface_count;
static unsigned busy_frames; // In a row.

static int fail(char *err, const char *what, const char *why) {
    snprintf(err, REND_ERROR, "%s: %s", what, why);
    return 0;
}

#ifdef REND_METAL
static bool submitted(uint32_t result, char *err) {
    if (gpu_last_trap_code()) return fail(err, "Metal", gpu_last_trap_msg() ?: "Blood trap");
    if (result == 1) return true;
    const char *steps[] = {"input", "", "device", "queue", "library", "function", "pipeline",
                           "atlas", "surface count", "texture", "command buffer", "encoder", "completion"};
    return fail(err, "Metal", result < REND_COUNT(steps) ? steps[result] : "unknown error");
}
#endif

int light_attach(NSView *view, char *err) {
    if (!view || stage) return fail(err, "screen", view ? "already attached" : "no view");
    @autoreleasepool {
        CALayer *bars = [CALayer layer];
        bars.backgroundColor = CGColorGetConstantColor(kCGColorBlack);
        bars.opaque = YES;
        picture = [CALayer layer];
        picture.opaque = YES;
        picture.magnificationFilter = picture.minificationFilter = kCAFilterNearest;
        picture.actions = @{@"contents": NSNull.null, @"bounds": NSNull.null, @"position": NSNull.null}; // No fades.
        [bars addSublayer:picture];
        // Set in this order, the view hosts our layer and AppKit makes no bitmap for it.
        view.layer = bars;
        view.wantsLayer = YES;
        stage = view;
    }
    light_resize();
    return 1;
}

void light_resize(void) {
    if (!stage) return;
    @autoreleasepool {
        NSSize size = [stage convertRectToBacking:stage.bounds].size;
        int height = (int)size.height;
        StageRect area = stage_viewport((StagePoint){STAGE_W, STAGE_H}, (int)size.width, height);
        // Whole backing pixels, counted from the bottom as AppKit does.
        picture.frame = [stage convertRectFromBacking:NSMakeRect(area.x, height - area.y - area.h, area.w, area.h)];
    }
}

int light_open(const char *path, char *err) {
    int fd = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return fail(err, path, strerror(errno));
    struct stat info;
    void *map = MAP_FAILED;
    int reason = fstat(fd, &info) ? errno : 0;
    bool valid = !reason && S_ISREG(info.st_mode) && info.st_size == sizeof(Atlas);
    if (valid && (map = mmap(NULL, sizeof(Atlas), PROT_READ, MAP_PRIVATE, fd, 0)) == MAP_FAILED) reason = errno;
    close(fd);
    if (reason) return fail(err, path, strerror(reason));
    if (!valid) return fail(err, path, "expected an atlas file of 132096 bytes");
#ifdef REND_METAL
    size_t bytes = (uintptr_t)shader_end - (uintptr_t)shader;
    bool opened = submitted(rp_metal_open(shader, bytes, map, sizeof(Atlas), gpu, REND_COUNT(gpu)), err);
    munmap(map, sizeof(Atlas)); // The Metal buffer owns its copy.
    if (opened) ready = true;
    return opened;
#else
    if (atlas) munmap((void *)atlas, sizeof(Atlas));
    atlas = map;
    return 1;
#endif
}

static IOSurfaceRef create_surface(void) {
    NSDictionary *layout = @{
        (__bridge NSString *)kIOSurfaceWidth: @(WIDTH),
        (__bridge NSString *)kIOSurfaceHeight: @(HEIGHT),
        (__bridge NSString *)kIOSurfaceBytesPerElement: @4,
        (__bridge NSString *)kIOSurfaceBytesPerRow: @(PITCH),
        (__bridge NSString *)kIOSurfacePixelFormat: @((uint32_t)'BGRA'),
    };
    IOSurfaceRef surface = IOSurfaceCreate((__bridge CFDictionaryRef)layout);
    if (!surface) return NULL;
    if (IOSurfaceGetBytesPerRow(surface) != PITCH || IOSurfaceGetAllocSize(surface) > MAX_SURFACE_BYTES) {
        CFRelease(surface);
        return NULL;
    }
    // A wide display would oversaturate untagged colors.
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CFPropertyListRef profile = space ? CGColorSpaceCopyPropertyList(space) : NULL;
    if (profile) {
        IOSurfaceSetValue(surface, kIOSurfaceColorSpace, profile);
        CFRelease(profile);
    }
    if (space) CGColorSpaceRelease(space);
    return surface;
}

// Returns the index of a surface nobody reads, or SURFACES. The first two are never candidates: one is
// showing, and the compositor may not have picked up the change from the other yet.
static unsigned free_surface(void) {
    for (unsigned i = surface_count; i-- > 2;)
        if (!IOSurfaceIsInUse(surfaces[i])) return i;
    if (surface_count == SURFACES || !(surfaces[surface_count] = create_surface())) return SURFACES;
    return surface_count++;
}

// Blood may not return to the run loop soon. During a live resize AppKit commits this along with the window.
static void commit_picture(void) {
    if (!stage.inLiveResize) [CATransaction flush];
}

// A burst of frames right after opening can leave the compositor holding every surface for good. It lets go
// once the picture is submitted again. A flush alone changes nothing, and setting the same contents may not
// count as a change. Both assignments share a transaction, so the screen never goes blank.
static void resubmit(void) {
    id current = picture.contents;
    picture.contents = nil;
    picture.contents = current;
    commit_picture();
}

int light_present(const uint32_t *frame, char *err) {
#ifdef REND_METAL
    if (!picture || !ready) return fail(err, "screen", "not open");
#else
    if (!picture || !atlas) return fail(err, "screen", "not open");
#endif
    @autoreleasepool {
        unsigned index = free_surface();
        if (index == SURFACES) {
            if (surface_count < SURFACES) return fail(err, "screen", "could not create a surface within the memory limit");
            if (!picture.contents) return fail(err, "screen", "every surface is still in use");
            // Holding the previous picture is normal for a moment. Preserve any earlier diagnostic.
            if (++busy_frames % RESUBMIT_INTERVAL == FIRST_RESUBMIT) resubmit();
            return RP_BUSY;
        }
        busy_frames = 0;
        IOSurfaceRef surface = surfaces[index];
#ifdef REND_METAL
        // The GPU writes this same surface. Never lock it for the CPU while submitting Metal work.
        if (!submitted(rp_metal_draw(gpu, REND_COUNT(gpu), (uintptr_t)surface, frame, REND_WORDS), err))
            return RP_NOT_SHOWN;
#else
        if (IOSurfaceLock(surface, 0, NULL)) return fail(err, "screen", "could not lock a surface");
        bool drawn = rp_raster(frame, REND_WORDS, atlas->palette, COLORS, atlas->texels, TEXELS,
                               IOSurfaceGetBaseAddress(surface), WIDTH * HEIGHT);
        if (IOSurfaceUnlock(surface, 0, NULL)) return fail(err, "screen", "could not unlock a surface");
        if (raster_last_trap_code()) return fail(err, "renderer", raster_last_trap_msg() ?: "Blood trap");
        if (!drawn) return fail(err, "screen", "could not draw the frame");
#endif

        memmove(surfaces + 1, surfaces, index * sizeof *surfaces);
        surfaces[0] = surface;
        picture.contents = (__bridge id)surface;
        commit_picture();
        return RP_SHOWN;
    }
}

void light_close(void) {
    @autoreleasepool {
        picture.contents = nil;
        [picture removeFromSuperlayer];
        picture = nil;
        stage = nil;
#ifdef REND_METAL
        rp_metal_close(gpu, REND_COUNT(gpu));
        ready = false;
#else
        if (atlas) munmap((void *)atlas, sizeof(Atlas));
        atlas = NULL;
#endif
        while (surface_count) CFRelease(surfaces[--surface_count]);
        busy_frames = 0;
    }
}

size_t light_surface_bytes(void) {
    size_t bytes = 0;
    for (unsigned i = 0; i < surface_count; i++) bytes += IOSurfaceGetAllocSize(surfaces[i]);
    return bytes;
}

unsigned light_surface_count(void) { return surface_count; }
