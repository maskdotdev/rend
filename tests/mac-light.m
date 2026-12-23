// Exercise the light presenter in a window that is never shown. Pass a scratch folder.
#include "../platform/native/macos/light.m"

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "mac-light.m:%d: %s (%s)\n", __LINE__, #x, err); exit(1); } } while (0)

static char err[REND_ERROR];
static uint32_t frame[REND_WORDS];
static uint32_t *target; // Where the last frame was drawn.
static bool refuse, trap;
int32_t raster_last_trap_code(void) { return trap; }
const char *raster_last_trap_msg(void) { return "test trap"; }

// Stands in for Blood.
uint32_t rp_raster(const uint32_t *words, size_t count, const uint32_t *palette, size_t colors,
                   const uint8_t *texels, size_t texel_count, uint32_t *dst, size_t capacity) {
    CHECK(words == frame && count == REND_WORDS && colors == 256 && texel_count == 131072 && capacity == 57600);
    CHECK(palette[255] == 0xff0000ff && texels[0] == 7 && texels[131071] == 9);
    target = dst;
    if (refuse) return 0;
    for (size_t i = 0; i < capacity; i++) dst[i] = 0xff000000 | (words[0] + (uint32_t)i);
    return 1;
}

@interface Screen : NSView // Stands in for a display of any density.
@property CGFloat scale;
@end
@implementation Screen
- (BOOL)wantsUpdateLayer { return YES; }
- (NSRect)convertRectToBacking:(NSRect)r {
    return NSMakeRect(r.origin.x * _scale, r.origin.y * _scale, r.size.width * _scale, r.size.height * _scale);
}
- (NSRect)convertRectFromBacking:(NSRect)r {
    return NSMakeRect(r.origin.x / _scale, r.origin.y / _scale, r.size.width / _scale, r.size.height / _scale);
}
@end

static void write_file(NSString *path, NSData *data) { CHECK([data writeToFile:path atomically:NO]); }

static void check_atlas(NSString *folder) {
    NSString *good = [folder stringByAppendingPathComponent:@"good.r8"], *bad = [folder stringByAppendingPathComponent:@"bad.r8"];
    NSMutableData *bytes = [NSMutableData dataWithLength:132096];
    ((uint32_t *)bytes.mutableBytes)[255] = 0xff0000ff;
    ((uint8_t *)bytes.mutableBytes)[1024] = 7;
    ((uint8_t *)bytes.mutableBytes)[132095] = 9;
    write_file(good, bytes);
    CHECK(!light_open([folder stringByAppendingPathComponent:@"none"].fileSystemRepresentation, err) && strstr(err, "No such file"));
    CHECK(!light_open(folder.fileSystemRepresentation, err) && strstr(err, "132096 bytes"));
    CHECK(!light_present(frame, err) && strstr(err, "not open"));
    CHECK(light_open(good.fileSystemRepresentation, err));
    for (NSUInteger size = 132095; size <= 132097; size += 2) {
        bytes.length = size;
        write_file(bad, bytes);
        CHECK(!light_open(bad.fileSystemRepresentation, err) && strstr(err, "bad.r8: ") && strstr(err, "132096 bytes"));
    }
    CHECK(atlas); // A refused file keeps the open one.
    CHECK(light_open(good.fileSystemRepresentation, err));
}

static void check_area(NSWindow *window, Screen *view, CGFloat w, CGFloat h, CGFloat scale, NSRect pixels) {
    view.scale = scale;
    [window setContentSize:NSMakeSize(w, h)];
    light_resize();
    CHECK(NSEqualSizes(view.layer.bounds.size, NSMakeSize(w, h)));
    CHECK(NSEqualRects([view convertRectToBacking:picture.frame], pixels));
}

static void check_viewport(NSWindow *window, Screen *view) {
    check_area(window, view, 960, 540, 1, NSMakeRect(0, 0, 960, 540));
    check_area(window, view, 1152, 648, 2, NSMakeRect(0, 0, 2304, 1296));
    check_area(window, view, 960, 960, 1, NSMakeRect(0, 210, 960, 540));
    check_area(window, view, 1440, 540, 2, NSMakeRect(480, 0, 1920, 1080));
    // An odd margin rounds down at the top, so the bottom bar gets the extra pixel.
    check_area(window, view, 960, 541, 1, NSMakeRect(0, 1, 960, 540));
    check_area(window, view, 963, 540, 1, NSMakeRect(1, 0, 960, 540));
    CHECK(!picture.animationKeys.count && !view.layer.animationKeys.count);
}

static void check_present(void) {
    frame[0] = 1;
    refuse = true;
    CHECK(!light_present(frame, err) && !picture.contents);
    refuse = false;
    for (; frame[0] <= 40; frame[0]++) {
        IOSurfaceRef before[2] = {surfaces[0], surfaces[1]};
        CHECK(light_present(frame, err));
        IOSurfaceRef surface = (__bridge IOSurfaceRef)picture.contents;
        CHECK(surface == surfaces[0] && target == IOSurfaceGetBaseAddress(surface));
        CHECK(frame[0] == 1 || (surface != before[0] && surface != before[1]));
        CHECK(target[0] == (0xff000000 | frame[0]) && target[57599] == (0xff000000 | (frame[0] + 57599)));
        CHECK(IOSurfaceGetPixelFormat(surface) == 'BGRA' && IOSurfaceGetBytesPerRow(surface) == 1280);
        [NSThread sleepForTimeInterval:0.017]; // The pace of play. The compositor needs time to let go.
    }
    CHECK(light_surface_count() == 3);
    CHECK(light_surface_bytes() <= light_surface_count() * (size_t)245760);

    // A failed frame leaves the picture alone, and its surface is not leaked.
    id showing = picture.contents;
    refuse = true;
    for (int i = 0; i < 10; i++) CHECK(!light_present(frame, err) && picture.contents == showing);
    refuse = false;
    trap = true;
    CHECK(!light_present(frame, err) && strstr(err, "test trap") && picture.contents == showing);
    trap = false;
    CHECK(light_present(frame, err));
}

// Hold surfaces the way the compositor does.
static void check_exhaustion(void) {
    IOSurfaceRef held[SURFACES];
    unsigned count = 0;
    while (count < surface_count) IOSurfaceIncrementUseCount(held[count] = surfaces[count]), count++;
    CHECK(count == SURFACES);
    id showing = picture.contents;
    target = NULL;
    CHECK(!light_present(frame, err) && strstr(err, "still in use"));
    CHECK(!target && picture.contents == showing && surface_count == SURFACES);
    IOSurfaceRef oldest = surfaces[SURFACES - 1];
    for (unsigned i = 0; i < count; i++) IOSurfaceDecrementUseCount(held[i]);
    for (int i = 0; i < 200 && IOSurfaceIsInUse(oldest); i++) [NSThread sleepForTimeInterval:0.005];
    CHECK(light_present(frame, err) && surfaces[0] == oldest && surface_count == SURFACES);
}

int main(int count, char **args) {
    @autoreleasepool {
        CHECK(count == 2);
        [NSApplication sharedApplication];
        light_close();
        light_resize();
        CHECK(!light_attach(nil, err) && strstr(err, "no view"));
        NSRect area = NSMakeRect(0, 0, 960, 540);
        NSWindow *window = [[NSWindow alloc] initWithContentRect:area styleMask:NSWindowStyleMaskBorderless
                                                         backing:NSBackingStoreBuffered defer:NO];
        window.releasedWhenClosed = NO;
        for (int round = 0; round < 2; round++) { // Closing leaves nothing behind.
            Screen *view = [[Screen alloc] initWithFrame:area];
            view.scale = 1;
            CHECK(light_attach(view, err) && !light_attach(view, err) && strstr(err, "already"));
            window.contentView = view;
            check_atlas(@(args[1]));
            check_viewport(window, view);
            CHECK(!light_surface_count() && !light_surface_bytes());
            check_present();
            check_exhaustion();
            [view display];
            CHECK(view.layer == picture.superlayer && !view.layer.contents); // AppKit made no bitmap.
            light_close();
            CHECK(!light_surface_count() && !light_surface_bytes() && !view.layer.sublayers.count);
        }
        [window close];
        puts("macOS light presenter passed");
    }
}
