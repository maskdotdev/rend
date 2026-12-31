// Draws the list of rend.Canvas with Metal. docs/drawing.md describes the list and the rules for every pixel, and
// platform/web/quads.mjs is the same renderer for a browser. metal.blood in tools/export/projects/src translates the
// shaders for the build and app_metal.blood compiles them.
#import <Metal/Metal.h>
#include "pixel_quads.h"
#include "../../desktop/quad_art.h"
#include "image.h"
#include "project.h"
#include "quads_metal.h" // The translated shaders, and a sum of those they came from.
#include <CoreGraphics/CoreGraphics.h>
#include <ImageIO/ImageIO.h>
#include <mach-o/getsect.h>
#include <mach-o/ldsyms.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <zlib.h>

enum { SCHEMA, CLOCK, WALL = 17, COUNT = 32, LIGHTS, LIT, DUSK, WIDTH, HEIGHT, BOXES, FIRST = 40, QUAD = 8, QUAD_BYTES = QUAD * 4 };
enum {
    MASK_FITS = REND_FRAME_WORDS >= FIRST + QUAD * QUAD_MASK_AT, // Omit the pipeline in players with shorter lists.
    FRAMES = 2, // The card may still read the list of the picture before.
    LEVELS = 3, // Smaller copies of the atlas.
    COARSE = 4, // The light has a pixel for this many of the screen, along each side.
    LARGEST = 16384,
#ifdef REND_REPEATS
    REPEATS = 1, // One texture more, behind the pages.
#else
    REPEATS = 0,
#endif
#if defined(REND_PIECES) && REND_PIECES_BESIDE
    PIECES = 2, // and what the game paints behind those
#elif defined(REND_PIECES)
    PIECES = 1,
#else
    PIECES = 0,
#endif
#ifdef REND_LIBRARY
    NAMED = 1, // and the pictures of a library behind all of them
#else
    NAMED = 0,
#endif
    MORE = REPEATS + PIECES + NAMED
};
#if defined(REND_PIECES) || defined(REND_LIBRARY)
#define REND_ASIDE // Something goes to the card while the game plays.
#endif

typedef struct { float stage[2], screen[2], time, unused; } Uniforms; // Metal rounds its size up to 8 bytes.

static id<MTLDevice> card;
static id<MTLCommandQueue> queue;
static id<MTLRenderPipelineState> quads, lights, cover, masked;
static id<MTLDepthStencilState> mark, outside;
static id<MTLTexture> stencil;
static id<MTLSamplerState> samplers[MAX_PAGES + 1 + PIECES + NAMED]; // For the atlas and its copies, and for a picture without any.
static id<MTLTexture> pictures[MAX_PAGES + 1 + PIECES + NAMED], light, away;
static unsigned pages;
#ifdef REND_PIECES
static id<MTLTexture> painted[2];
static id<MTLSamplerState> joined; // One level, and the edge holds.
#endif
#ifdef REND_ASIDE
static dispatch_group_t aside; // Copies that the card still makes.
static double copied; // The last of them.
#endif
static NSArray<NSData *> *backgrounds; // Compressed views into the session's artwork.
static uint32_t page;
static id<MTLBuffer> lists[FRAMES];
static dispatch_group_t reading[FRAMES]; // Each list becomes writable when its own command completes.
static unsigned turn;
static bool taken; // The game has the memory of this turn, and the card does not know it yet.
static bool strips;
static uint32_t away_width, away_height;
static double sent; // Last display submission, for spacing pictures and retiring the idle command queue.
static dispatch_queue_t asking; // Asks the layer for a picture, because nextDrawable can block for a second.
static dispatch_group_t answered; // The asking thread owns the drawable until its group finishes.
static id<CAMetalDrawable> drawable;
static enum { NO_REQUEST, ASKED, WAITING_FOR_LIST, DEFERRED, LATE } request; // A request can outlive several refreshes.
static bool surface_ready; // Acquiring a surface and using it before the deadline are separate events.
enum { FAST_MISS = 16, FULL_PRESSURE = 80 };
static unsigned surface_pressure, quiet_left, quiet_goal;
static double present_by; // Three periods from the start of this callback, only above 80 Hz.
static double checked; // Submission whose reported presentation can still postpone a reduction.
static double reduced; // Last reduction on this active layer. Growth and trimming clear it.
static dispatch_block_t pending_draw;
static double pending_deadline;
static bool listening_for_frame;
#ifdef REND_QA
void (^quads_timed)(double seconds);
void (*quads_watch)(id<MTLCommandBuffer>, id<CAMetalDrawable>);
void (*quads_sample)(double submission, void (^report)(id<MTLDrawable>));
double quads_waited;
QuadDelays quads_delays;
unsigned quads_masked;
static bool resuming;
static long waited(dispatch_group_t resource, dispatch_time_t until) {
    const double began = CACurrentMediaTime();
    const long missed = dispatch_group_wait(resource, until);
    const double elapsed = CACurrentMediaTime() - began;
    quads_waited += elapsed;
    quads_delays.longest = MAX(quads_delays.longest, elapsed);
    if (resource != answered) {
        quads_delays.list += elapsed;
        if (missed) ++quads_delays.list_misses;
    } else {
        ++quads_delays.picture_checks;
        if (missed) ++quads_delays.picture_misses;
    }
    return missed;
}
#else
#define waited dispatch_group_wait
#endif

static bool refuse(char *error, NSString *why) {
    snprintf(error, 512, "%s", why.UTF8String);
    return false;
}

id<MTLDevice> quads_card(void) { return card; }

void quads_fit(uint32_t across, uint32_t down, uint32_t width, uint32_t height, uint32_t place[4]) {
    const uint64_t w = MAX(1, MIN(across, (uint64_t)down * width / height));
    const uint64_t h = MAX(1, MIN(down, (uint64_t)across * height / width));
    place[0] = (uint32_t)(across - w) / 2;
    place[1] = (uint32_t)(down - h) / 2;
    place[2] = (uint32_t)w;
    place[3] = (uint32_t)h;
}

// Decodes to premultiplied RGBA without matching any colors, like the browsers do for the same bytes.
static uint8_t *decode(NSData *file, size_t *width, size_t *height) {
    CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)file, NULL);
    CGImageRef image = source ? CGImageSourceCreateImageAtIndex(source, 0,
        (__bridge CFDictionaryRef)@{(__bridge NSString *)kCGImageSourceShouldCache: @NO}) : NULL;
    if (source) CFRelease(source);
    if (!image) return NULL;
    const size_t w = *width = CGImageGetWidth(image), h = *height = CGImageGetHeight(image);
    uint8_t *bytes = w && h && w <= LARGEST && h <= LARGEST ? calloc(w * h, 4) : NULL;
    Image *plain = bytes ? image_pixels(image) : NULL;
    if (plain) {
        for (size_t y = 0; y < h; y++) {
            const uint8_t *from = (const uint8_t *)plain->pixels + y * (size_t)plain->pitch;
            uint8_t *to = bytes + y * w * 4;
            for (size_t i = 0; i < w * 4; i++) to[i] = i % 4 == 3 ? from[i] : (uint8_t)((from[i] * from[i | 3] + 127) / 255);
        }
        image_free(plain);
    } else if (bytes) {
        // Its own colors on both sides leave nothing to convert.
        CGColorSpaceRef own = CGImageGetColorSpace(image), other = CGColorSpaceCreateDeviceRGB();
        const bool rgb = own && CGColorSpaceGetModel(own) == kCGColorSpaceModelRGB && CGColorSpaceSupportsOutput(own);
        CGContextRef bitmap = CGBitmapContextCreate(bytes, w, h, 8, w * 4, rgb ? own : other,
                                                    kCGBitmapByteOrder32Big | kCGImageAlphaPremultipliedLast);
        if (bitmap) {
            CGContextSetBlendMode(bitmap, kCGBlendModeCopy);
            CGContextDrawImage(bitmap, CGRectMake(0, 0, w, h), image);
            CGContextRelease(bitmap);
        } else {
            free(bytes);
            bytes = NULL;
        }
        CGColorSpaceRelease(other);
    }
    CGImageRelease(image);
    return bytes;
}

static id<MTLTexture> texture(NSData *file, NSUInteger levels) {
    size_t w = 0, h = 0;
    uint8_t *bytes = decode(file, &w, &h);
    if (!bytes) return nil;
    MTLTextureDescriptor *form = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                                    width:w height:h mipmapped:NO];
    form.mipmapLevelCount = levels + 1;
    id<MTLTexture> made = [card newTextureWithDescriptor:form];
    [made replaceRegion:MTLRegionMake2D(0, 0, w, h) mipmapLevel:0 withBytes:bytes bytesPerRow:w * 4];
    free(bytes);
    return made;
}

#ifdef REND_REPEATS
// A shader takes the numbers as they are, so no color is multiplied by its alpha. Whoever asks makes the smaller copies.
static id<MTLTexture> repeating(const QuadArt *packed, id<MTLSamplerState> *how) {
    id<MTLTexture> made = nil;
    for (unsigned i = 0; i < packed->repeating; i++) {
        const Part file = packed->repeats[i];
        CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)[NSData dataWithBytesNoCopy:(void *)file.bytes
                                                              length:file.size freeWhenDone:NO], NULL);
        CGImageRef image = source ? CGImageSourceCreateImageAtIndex(source, 0,
            (__bridge CFDictionaryRef)@{(__bridge NSString *)kCGImageSourceShouldCache: @NO}) : NULL;
        if (source) CFRelease(source);
        Image *plain = image ? image_pixels(image) : NULL;
        const NSUInteger side = image ? CGImageGetWidth(image) : 0;
        const bool square = plain && side == CGImageGetHeight(image) && (!made || side == made.width);
        CGImageRelease(image);
        if (square && !made) {
            MTLTextureDescriptor *form = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                                            width:side height:side mipmapped:YES];
            form.textureType = MTLTextureType2DArray;
            form.arrayLength = packed->repeating;
            made = [card newTextureWithDescriptor:form];
        }
        if (square) [made replaceRegion:MTLRegionMake2D(0, 0, side, side) mipmapLevel:0 slice:i withBytes:plain->pixels
                            bytesPerRow:(NSUInteger)plain->pitch bytesPerImage:0];
        if (plain) image_free(plain);
        if (!square || !made) return nil;
    }
    MTLSamplerDescriptor *form = [MTLSamplerDescriptor new];
    form.minFilter = form.magFilter = MTLSamplerMinMagFilterLinear;
    form.mipFilter = MTLSamplerMipFilterLinear;
    form.sAddressMode = form.tAddressMode = MTLSamplerAddressModeRepeat;
    *how = [card newSamplerStateWithDescriptor:form];
    return made;
}
#endif

// The library that the build put into this executable. It needs no compiler here, only the translation for this card,
// which macOS keeps. The signature covers it together with the code, so it never belongs to another build. The sum is
// checked all the same, because Metal can abort the whole process over a damaged library instead of refusing it.
static id<MTLLibrary> built(NSError **error) {
#ifdef REND_QUADS_BUILT
    unsigned long size = 0;
    const uint8_t *bytes = getsectiondata(&_mh_execute_header, "__TEXT", "__rend_quads", &size);
    if (bytes && crc32(0, bytes, (uInt)size) == REND_QUADS_BUILT) return [card newLibraryWithData:dispatch_data_create(bytes, size, NULL, ^{}) error:error];
#endif
    (void)error;
    return nil;
}

static id<MTLLibrary> library(NSString *source, MTLMathMode mode, NSError **error) {
    MTLCompileOptions *options = [MTLCompileOptions new];
    options.mathMode = mode;
    return [card newLibraryWithSource:source options:options error:error];
}

// The last opaque panels write both their color and a 1. Everything behind them
// keeps its own blend order but only passes where the stencil is still clear.
static id<MTLDepthStencilState> stencil_state(bool writing) {
    MTLStencilDescriptor *test = [MTLStencilDescriptor new];
    test.stencilCompareFunction = writing ? MTLCompareFunctionAlways : MTLCompareFunctionNotEqual;
    if (writing) test.depthStencilPassOperation = MTLStencilOperationReplace;
    MTLDepthStencilDescriptor *form = [MTLDepthStencilDescriptor new];
    form.frontFaceStencil = form.backFaceStencil = test;
    return [card newDepthStencilStateWithDescriptor:form];
}

static id<MTLRenderPipelineState> pipeline(id<MTLLibrary> places, id<MTLLibrary> colors, NSString *name, MTLPixelFormat format,
                                           MTLBlendFactor source, MTLBlendFactor under, NSError **error) {
    MTLRenderPipelineDescriptor *form = [MTLRenderPipelineDescriptor new];
    form.vertexFunction = [places newFunctionWithName:[name stringByAppendingString:@"_vertex"]];
    form.fragmentFunction = [colors newFunctionWithName:[name stringByAppendingString:@"_fragment"]];
    MTLRenderPipelineColorAttachmentDescriptor *color = form.colorAttachments[0];
    color.pixelFormat = format;
    color.blendingEnabled = YES;
    color.sourceRGBBlendFactor = color.sourceAlphaBlendFactor = source;
    color.destinationRGBBlendFactor = color.destinationAlphaBlendFactor = under;
    if ([name isEqual:@"rend"]) {
        MTLVertexDescriptor *quad = [MTLVertexDescriptor new];
        for (unsigned i = 0; i < 2; i++) {
            quad.attributes[i].format = MTLVertexFormatUInt4;
            quad.attributes[i].offset = i * 16;
            quad.attributes[i].bufferIndex = 1;
        }
        quad.layouts[1].stride = QUAD_BYTES;
        quad.layouts[1].stepFunction = MTLVertexStepFunctionPerInstance;
        form.vertexDescriptor = quad;
    }
    id<MTLRenderPipelineState> state = [card newRenderPipelineStateWithDescriptor:form error:error];
    if (MASK_FITS && state && [name isEqual:@"rend"] && format == MTLPixelFormatBGRA8Unorm && [card supportsFamily:MTLGPUFamilyApple1]) {
        // Optional, with exactly the same shaders and blend. A device without tile storage uses the ordinary pass.
        form.stencilAttachmentPixelFormat = MTLPixelFormatStencil8;
        masked = [card newRenderPipelineStateWithDescriptor:form error:NULL];
        mark = stencil_state(true);
        outside = stencil_state(false);
    }
    return state;
}

static bool open_queue(char *error) {
    if (!queue) queue = [card newCommandQueue];
    if (!queue) return refuse(error, @"no graphics card with Metal");
    return true;
}

// The queue alone can retain much more memory than the pictures. Finish the current
// rotation before opening another queue. Completion order across queues is not guaranteed.
bool quads_trim(bool hidden, double now) {
    if (!hidden && now - sent < 2) return false;
#ifdef REND_ASIDE
    if (!hidden && now - copied < 2) return false;
#endif
    checked = reduced = 0; // A hidden or idle layer gets a fresh assessment on its return.
    pending_draw = nil;
    // A request may still own the layer, even before a trimmed queue has reopened.
    // Never detach the device under nextDrawable or keep an old picture through a hide.
    if (request) {
        if (dispatch_group_wait(answered, DISPATCH_TIME_NOW)) return false;
        request = NO_REQUEST;
        drawable = nil;
    }
    if (!queue || !answered) return true;
#ifdef REND_ASIDE
    // The order of two queues is not known, and a picture may need what this one still copies.
    if (aside && dispatch_group_wait(aside, DISPATCH_TIME_NOW)) return false;
#endif
    for (unsigned i = 0; i < FRAMES; ++i) if (dispatch_group_wait(reading[i], DISPATCH_TIME_NOW)) return false;
    queue = nil;
    light = nil;
    if (MASK_FITS) stencil = nil;
    away = nil;
    return true;
}

static bool pipelines(id<MTLLibrary> places, id<MTLLibrary> colors, id<MTLLibrary> laying, NSError **error) {
    const MTLPixelFormat screen = MTLPixelFormatBGRA8Unorm; // Colors blend as they are stored.
    quads = pipeline(places, colors, @"rend", screen, MTLBlendFactorOne, MTLBlendFactorOneMinusSourceAlpha, error);
    if (quads) lights = pipeline(places, colors, @"rend", MTLPixelFormatRGB10A2Unorm, MTLBlendFactorBlendColor, MTLBlendFactorOne, error);
    // Twice the color times the light.
    if (lights) cover = pipeline(laying, laying, @"cover", screen, MTLBlendFactorDestinationColor, MTLBlendFactorSourceColor, error);
    return cover != nil;
}

static bool setup(char *error) {
    card = MTLCreateSystemDefaultDevice();
    if (!open_queue(error)) return false;
    NSError *problem = nil;
    id<MTLLibrary> ready = built(&problem);
    if (!ready || !pipelines(ready, ready, ready, &problem)) {
#ifdef REND_QUADS_BUILT
        NSLog(@"%s: compiling the shaders, because the built ones do not load: %@", REND_NAME, problem.localizedDescription ?: @"they are damaged");
#endif
        problem = nil;
        // The place of an edge decides which pixels a quad has, so it is computed exactly as written. Colors may take the
        // short way. It moves none by more than a step or two, and the card is done about three times as fast. app_metal.blood
        // in tools/export/projects/src keeps the same rules.
        NSString *const source = @REND_QUADS_SOURCE;
        id<MTLLibrary> places = library(source, MTLMathModeSafe, &problem);
        id<MTLLibrary> colors = places ? library(source, MTLMathModeRelaxed, &problem) : nil;
        id<MTLLibrary> laying = colors ? library(@REND_COVER_SOURCE, MTLMathModeSafe, &problem) : nil;
        if (laying) pipelines(places, colors, laying, &problem);
    }
    if (!cover) {
        // A warning can fill the host's entire 512-byte diagnostic before
        // the first error. Keep its source location and the compiler's text.
        NSString *log = problem.localizedDescription ?: @"";
        const NSRange failure = [log rangeOfString:@": error:"];
        if (failure.location != NSNotFound) log = [log substringFromIndex:[log lineRangeForRange:failure].location];
        return refuse(error, [@"the shaders do not compile: " stringByAppendingString:log]);
    }
    for (unsigned i = 0; i < 2; i++) {
        MTLSamplerDescriptor *form = [MTLSamplerDescriptor new];
        form.minFilter = form.magFilter = MTLSamplerMinMagFilterLinear;
        form.mipFilter = i ? MTLSamplerMipFilterNotMipmapped : MTLSamplerMipFilterLinear;
        samplers[i] = [card newSamplerStateWithDescriptor:form]; // It holds a place at the edges by itself.
    }
    for (unsigned i = 2; i <= MAX_PAGES; i++) samplers[i] = samplers[0];
    for (unsigned i = 0; i < FRAMES; i++) {
        reading[i] = dispatch_group_create();
        lists[i] = [card newBufferWithLength:REND_FRAME_WORDS * sizeof(uint32_t) options:MTLResourceStorageModeShared];
        if (!lists[i]) return refuse(error, @"not enough memory for the list of quads");
    }
    answered = dispatch_group_create();
    asking = dispatch_queue_create("drawables", dispatch_queue_attr_make_with_qos_class(NULL, QOS_CLASS_USER_INTERACTIVE, 0));
    return true;
}

// The worker exclusively owns the device and pipelines until packet_prepare joins it.
// It never sees the session, artwork, display layer or input.
static dispatch_block_t starting;
static char start_error[512];

void quads_start(void) {
    if (starting || answered) return;
    starting = dispatch_block_create(0, ^{
        @autoreleasepool { setup(start_error); }
    });
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), starting);
}

static void join_start(void) {
    dispatch_block_wait(starting, DISPATCH_TIME_FOREVER);
    starting = nil;
}

static bool read_art(const uint32_t *art, uint32_t words, QuadArt *packed, char error[512]) {
    if (!quad_art(art, words, packed)) return refuse(error, @"Invalid artwork for quads. Rebuild the game.");
    uLong sum = 0;
    for (unsigned i = VERTEX; i <= FRAGMENT; i++) sum = crc32(sum, packed->parts[i].bytes, packed->parts[i].size);
    // The player holds the translated ones, so a reload cannot bring others.
    if (sum != REND_QUADS_SUM) return refuse(error, @"The shaders changed. Restart the preview to draw with them on the Mac.");
    return true;
}

static NSArray<NSData *> *read_backgrounds(const QuadArt *packed) {
    // Each view borrows the immutable session art until reload or close.
    NSMutableArray<NSData *> *bank = [NSMutableArray arrayWithCapacity:packed->rooms];
    for (unsigned i = 0; i < packed->rooms; i++) {
        const Part image = packed->backgrounds[i];
        [bank addObject:[NSData dataWithBytesNoCopy:(void *)image.bytes length:image.size freeWhenDone:NO]];
    }
    // Check every image before committing a reload. Release the scratch pixels one page at a time.
    for (NSUInteger i = 1; i < bank.count; ++i) @autoreleasepool {
        size_t w, h;
        uint8_t *bytes = decode(bank[i], &w, &h);
        if (!bytes) return nil;
        free(bytes);
    }
    return bank;
}

bool packet_prepare(const uint32_t *art, uint32_t words, uint32_t width, uint32_t height, char error[512]) {
    QuadArt packed;
    const bool valid = read_art(art, words, &packed, error);
    NSArray<NSData *> *bank = valid ? read_backgrounds(&packed) : nil;
    if (starting) {
        // Join on failure too. No shader job can outlive a refused load.
        join_start();
        if (valid && !answered) {
            strlcpy(error, start_error, 512);
            return false;
        }
    }
    if (!valid) return false;
    if (!answered && !setup(error)) return false;
    if (!bank) return refuse(error, @"could not decode a background page");
    if ((REPEATS || !packed.sharp) && !open_queue(error)) return false;
    // Texture 0 is page 0 and 1 the background, as before. Every other page uses the filter of page 0.
    id<MTLTexture> next[MAX_PAGES + 1];
    for (unsigned i = 0; i <= packed.count; i++) {
        if (i == 1) continue;
        const Part image = packed.pages[i ? i - 1 : 0];
        next[i] = texture([NSData dataWithBytesNoCopy:(void *)image.bytes length:image.size freeWhenDone:NO],
                          packed.sharp ? 0 : LEVELS);
        if (!next[i]) return refuse(error, @"Could not load an atlas page. Check the pictures.");
    }
#ifdef REND_REPEATS
    id<MTLSamplerState> wrapping = nil;
    id<MTLTexture> repeats = repeating(&packed, &wrapping);
    if (!repeats || !wrapping) return refuse(error, @"Could not load the pictures that repeat.");
#endif
    // Prepare all smaller copies in one pass while the CPU decodes the first background.
    id<MTLCommandBuffer> work = nil;
    if (REPEATS || !packed.sharp) {
        work = [queue commandBuffer];
        id<MTLBlitCommandEncoder> copies = [work blitCommandEncoder];
        if (!copies) return refuse(error, @"Could not start the atlas copies.");
        if (!packed.sharp) for (unsigned i = 0; i <= packed.count; ++i) if (i != 1) [copies generateMipmapsForTexture:next[i]];
#ifdef REND_REPEATS
        [copies generateMipmapsForTexture:repeats];
#endif
        [copies endEncoding];
        [work commit];
    }
    next[1] = texture(bank.firstObject, 0);
    // A reload must know whether the entire batch worked before replacing any live texture.
    if (work) {
        [work waitUntilCompleted];
        if (work.status != MTLCommandBufferStatusCompleted) return refuse(error, @"Could not finish the atlas copies.");
    }
    if (!next[1]) return refuse(error, @"Could not load the background. Check the picture.");
#ifdef REND_REPEATS
    // A reload can bring more or fewer pages, and the place behind the old ones may hold a page now.
    if (pages) samplers[pages + 1] = samplers[0];
    pictures[packed.count + 1] = repeats;
    samplers[packed.count + 1] = wrapping;
#endif
    for (unsigned i = packed.count + 1 + REPEATS; i <= pages + REPEATS; ++i) pictures[i] = nil;
    pages = packed.count;
    strips = packed.strips;
    for (unsigned i = 0; i <= pages; i++) pictures[i] = next[i];
    backgrounds = bank;
    page = 0;
    away_width = width;
    away_height = height;
    return true;
}

#ifdef REND_PIECES
bool quads_stacks(id<MTLTexture> colors, id<MTLTexture> soft, char error[512]) {
    MTLSamplerDescriptor *form = [MTLSamplerDescriptor new];
    form.minFilter = form.magFilter = MTLSamplerMinMagFilterLinear;
    joined = [card newSamplerStateWithDescriptor:form];
    if (!joined) return refuse(error, @"no memory for the painted pieces");
    painted[0] = colors;
    painted[1] = soft;
    for (unsigned i = 0; i < PIECES; i++) {
        pictures[pages + 1 + REPEATS + i] = painted[i];
        samplers[pages + 1 + REPEATS + i] = joined;
    }
    return true;
}
#endif

#ifdef REND_LIBRARY
void quads_library(id<MTLTexture> sheet) {
    pictures[pages + 1 + REPEATS + PIECES] = sheet;
    samplers[pages + 1 + REPEATS + PIECES] = samplers[0]; // It has smaller copies like the atlas.
}
#endif

#ifdef REND_ASIDE
id<MTLCommandBuffer> quads_aside(atomic_bool *spoiled, char error[512]) {
    if (!open_queue(error)) return nil;
    id<MTLCommandBuffer> work = [queue commandBuffer];
    if (!work) {
        refuse(error, @"the graphics card takes no copies");
        return nil;
    }
    if (!aside) aside = dispatch_group_create();
    dispatch_group_t done = aside;
    copied = CACurrentMediaTime();
    dispatch_group_enter(done);
    [work addCompletedHandler:^(id<MTLCommandBuffer> finished) {
        if (finished.error) {
            NSLog(@"%s: %@", REND_NAME, finished.error);
            atomic_store(spoiled, true);
        }
        dispatch_group_leave(done);
    }];
    return work;
}
#endif

static id<MTLRenderCommandEncoder> onto(id<MTLCommandBuffer> work, id<MTLTexture> target, MTLClearColor color,
                                          id<MTLTexture> mask) {
    MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
    pass.colorAttachments[0].texture = target;
    pass.colorAttachments[0].loadAction = MTLLoadActionClear;
    pass.colorAttachments[0].storeAction = MTLStoreActionStore;
    pass.colorAttachments[0].clearColor = color;
    if (mask) {
        pass.stencilAttachment.texture = mask;
        pass.stencilAttachment.loadAction = MTLLoadActionClear;
        pass.stencilAttachment.storeAction = MTLStoreActionDontCare;
    }
    return [work renderCommandEncoderWithDescriptor:pass];
}

static void place(id<MTLRenderCommandEncoder> to, id<MTLRenderPipelineState> with, const Uniforms *uniforms) {
    [to setRenderPipelineState:with];
    [to setVertexBuffer:lists[turn] offset:FIRST * sizeof(uint32_t) atIndex:1];
#ifdef REND_CLIPS
    // The box table follows the last light in the same shared buffer. Bind a valid address even with no boxes.
    const uint32_t *list = lists[turn].contents;
    const NSUInteger boxes = list[BOXES] ? FIRST + (list[COUNT] + list[LIGHTS]) * QUAD : 0;
    [to setVertexBuffer:lists[turn] offset:boxes * sizeof(uint32_t) atIndex:2];
#endif
    [to setVertexBytes:uniforms length:sizeof *uniforms atIndex:0];
    [to setFragmentBytes:uniforms length:sizeof *uniforms atIndex:0];
    [to setVertexTextures:pictures withRange:NSMakeRange(0, pages + 1 + MORE)];
    [to setVertexSamplerStates:samplers withRange:NSMakeRange(0, pages + 1 + MORE)];
    [to setFragmentTextures:pictures withRange:NSMakeRange(0, pages + 1 + MORE)];
    [to setFragmentSamplerStates:samplers withRange:NSMakeRange(0, pages + 1 + MORE)];
}

static void draw(id<MTLRenderCommandEncoder> to, uint32_t from, uint32_t count, bool glows) {
    if (count) [to drawPrimitives:MTLPrimitiveTypeTriangleStrip vertexStart:(glows ? 4 : 0) vertexCount:(glows ? 8 : 4)
                    instanceCount:count baseInstance:from];
}

// 0x80 leaves a color alone, which is half of what the light can hold.
static double part(uint32_t dusk, unsigned shift) {
    const uint32_t c = dusk >> shift & 255;
    return c <= 128 ? c / 256.0 : 0.5 + (c - 128) / 254.0;
}

// The dark is drawn first, into a small picture of its own.
static void shine(id<MTLCommandBuffer> work, Uniforms uniforms, uint32_t from, uint32_t count, uint32_t dusk) {
    const NSUInteger across = ((NSUInteger)uniforms.screen[0] + COARSE - 1) / COARSE;
    const NSUInteger down = ((NSUInteger)uniforms.screen[1] + COARSE - 1) / COARSE;
    if (light.width != across || light.height != down) {
        MTLTextureDescriptor *form = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGB10A2Unorm
                                                                                        width:across height:down mipmapped:NO];
        form.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
        form.storageMode = MTLStorageModePrivate;
        light = [card newTextureWithDescriptor:form];
    }
    uniforms.screen[0] = across;
    uniforms.screen[1] = down;
    id<MTLRenderCommandEncoder> to = onto(work, light, MTLClearColorMake(part(dusk, 24), part(dusk, 16), part(dusk, 8), 1), nil);
    place(to, lights, &uniforms);
    [to setBlendColorRed:0.5 green:0.5 blue:0.5 alpha:0.5];
    draw(to, from, count, false);
    [to endEncoding];
}

// Validate and switch pages before encoding.
static bool prepare_list(char *error) {
    const uint32_t *words = lists[turn].contents, width = words[WIDTH], height = words[HEIGHT], count = words[COUNT];
    const uint64_t all = (uint64_t)count + words[LIGHTS];
    if (!taken || words[SCHEMA] != 5 || words[BOXES] > 255 ||
        FIRST + all * QUAD + 4 * words[BOXES] > REND_FRAME_WORDS || !width || !height) {
        return refuse(error, @"The game drew no valid picture");
    }
    if (!open_queue(error)) return false;
    const uint32_t index = words[WALL] & 0xffff;
    if (index != page) {
        // A queued command retains the previous texture. Do not overwrite it while it is on screen.
        id<MTLTexture> next = index < backgrounds.count ? texture(backgrounds[index], 0) : nil;
        if (!next) return refuse(error, @"missing background page");
        pictures[1] = next;
        page = index;
    }
    return true;
}

typedef struct { uint32_t first, length; } Panels;
static Panels panels(const uint32_t *words, uint32_t count, id<MTLTexture> target) {
    const Panels none = {count, 0};
    if (!masked || !mark || !outside) return none;
    uint32_t i, end;
    if (!quad_panels(words + FIRST, count, words[WIDTH], words[HEIGHT], &i, &end)) return none;
    if (stencil.width != target.width || stencil.height != target.height) {
        MTLTextureDescriptor *form = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatStencil8
                                                                                         width:target.width height:target.height mipmapped:NO];
        form.storageMode = MTLStorageModeMemoryless;
        form.usage = MTLTextureUsageRenderTarget;
        stencil = [card newTextureWithDescriptor:form];
    }
    return stencil ? (Panels){i, end - i} : none;
}

// On screen the layer already fits the stage. Fitting it twice can lose a pixel on odd sizes.
// A capture keeps the requested rectangle, including the bars.
static id<MTLCommandBuffer> encode(id<MTLTexture> target, bool screen, char *error) {
    const uint32_t *words = lists[turn].contents, width = words[WIDTH], height = words[HEIGHT], count = words[COUNT];
    uint32_t at[4] = {0, 0, (uint32_t)target.width, (uint32_t)target.height};
    if (!screen) quads_fit(at[2], at[3], width, height, at);
    const Uniforms uniforms = {{width, height}, {at[2], at[3]}, words[CLOCK] / 60.0f, 0};
    const uint32_t dusk = words[DUSK], lit = dusk ? MIN(words[LIT], count) : 0;
    id<MTLCommandBuffer> work = [queue commandBuffer];
    if (!work) {
        refuse(error, @"could not start the picture");
        return nil;
    }
    if (lit) shine(work, uniforms, count, words[LIGHTS], dusk);
    // The load action also clears the bars of a capture. Keep those black.
    const uint32_t fill = count && at[2] == target.width && at[3] == target.height ?
        quad_stage_fill(words + FIRST, width, height) : 0;
    const uint32_t start = fill ? 1 : 0;
    const bool glows = strips && quad_glows(words + FIRST, count, width, height, at[2], at[3]);
    // Never move an opaque panel through the lighting pass.
    Panels front = {count, 0};
    if (MASK_FITS && !lit && strips && count >= QUAD_MASK_AT && quad_crowd(words + FIRST, count, width, height, at[2], glows)) {
        front = panels(words, count, target);
    }
#ifdef REND_QA
    quads_masked = front.length;
#endif
    id<MTLRenderCommandEncoder> to = onto(work, target, MTLClearColorMake(
        (fill >> 24) / 255.0, (fill >> 16 & 255) / 255.0, (fill >> 8 & 255) / 255.0, 1), front.length ? stencil : nil);
    [to setViewport:(MTLViewport){at[0], at[1], at[2], at[3], 0, 1}];
    place(to, front.length ? masked : quads, &uniforms);
    if (front.length) {
        [to setStencilReferenceValue:1];
        [to setDepthStencilState:mark];
        draw(to, front.first, front.length, glows);
        [to setDepthStencilState:outside];
    }
    if (lit) {
        draw(to, start, lit - start, glows);
        [to setRenderPipelineState:cover];
        [to setFragmentTexture:light atIndex:0];
        [to setFragmentSamplerState:samplers[1] atIndex:0];
        [to drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
        place(to, quads, &uniforms);
    }
    const uint32_t from = lit ? lit : start;
    draw(to, from, front.first - from, glows);
    const uint32_t overlay = front.first + front.length;
    if (overlay < count) {
        // Only 0 and 1 exist in the mask. The same read-only test now admits every pixel.
        [to setStencilReferenceValue:2];
        draw(to, overlay, count - overlay, glows);
    }
    [to endEncoding];
    dispatch_group_t done = reading[turn];
    [work addCompletedHandler:^(id<MTLCommandBuffer> finished) {
        if (finished.error) NSLog(@"%s: %@", REND_NAME, finished.error);
#ifdef REND_QA
        if (quads_timed) quads_timed(finished.GPUEndTime - finished.GPUStartTime);
#endif
        dispatch_group_leave(done);
    }];
    return work;
}

// A rejected trial never commits its work. Keep its list available for another attempt.
static void submit(id<MTLCommandBuffer> work) {
    dispatch_group_enter(reading[turn]);
    taken = false;
    [work commit];
}

#ifdef REND_TRIAL
void (*quads_receipt)(const uint32_t *, size_t);

// An updater needs proof of an actual displayed image. Copy just the requested drawable,
// after drawing and before presentation. Never confirm a dropped or failed submission.
static bool receipt(id<MTLCommandBuffer> work, id<CAMetalDrawable> next, char *error) {
    const NSUInteger w = next.texture.width, h = next.texture.height, bytes = w * h * sizeof(uint32_t);
    id<MTLBuffer> copy = [card newBufferWithLength:bytes options:MTLResourceStorageModeShared];
    id<MTLBlitCommandEncoder> blit = [work blitCommandEncoder];
    if (!copy || !blit) return refuse(error, @"could not copy the trial picture");
    [blit copyFromTexture:next.texture sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0)
               sourceSize:MTLSizeMake(w, h, 1) toBuffer:copy destinationOffset:0
    destinationBytesPerRow:w * sizeof(uint32_t) destinationBytesPerImage:bytes];
    [blit endEncoding];
    const __auto_type done = quads_receipt;
    quads_receipt = NULL;
    [next addPresentedHandler:^(id<MTLDrawable> seen) {
        bool shown = seen.presentedTime > 0 && !work.error;
        dispatch_async(dispatch_get_main_queue(), ^{ done(shown ? copy.contents : NULL, w * h); });
    }];
    return true;
}
#endif

void quads_ask(CAMetalLayer *layer) {
    if (request) return;
    request = ASKED;
    surface_ready = false;
    dispatch_group_async(answered, asking, ^{
        @autoreleasepool { drawable = [layer nextDrawable]; }
    });
}

double quads_deadline(double timestamp, double target, double arrived, bool first) {
    const double interval = target - timestamp;
    // The surface is already in use while we prepare and submit the picture.
    present_by = interval > 0 && interval < 1.0 / 80 ? arrived + 3 * interval : 0;
    if (request && request != ASKED) return arrived;
    const double period = MIN(interval, 1.0 / 60.0); // A display slowdown must not lengthen the stall.
    // Opening or resuming has no prefetch. Give the first picture its usual startup allowance.
    if (first) return arrived + 0.8 * period;
    // Leave most of this refresh for drawing and input. Even after the target we still take ready resources.
    return MIN(target, arrived + period / 6);
}

QuadWindow quads_window(double timestamp, double target, bool first) {
    // There is no prefetched surface at startup. Once running, even a slow display should
    // let the main thread take input while the previous picture is still in use.
    if (first || !(target > timestamp)) return (QuadWindow){timestamp, 0};
    const double period = target - timestamp;
    // Leave a little over half a refresh between submissions. Never spend more than the first third of
    // this refresh on the previous picture, even if it went out right before the callback.
    const double earliest = MAX(timestamp, MIN(sent + period * 9 / 16, timestamp + period / 3));
    return (QuadWindow){earliest, target - period / 4};
}

static bool trying_two(void) { return reduced > 0 && sent - reduced <= 2; }

static void missed_surface(void) {
    // A late surface counts once no matter how many refreshes the request outlives.
    // At 120 Hz, three misses every 24 submissions would erase their own pressure
    // between bursts. Give each initial miss the same weight in time as at 60 Hz.
    const bool fast = present_by && !quiet_left && !trying_two();
    // A deferred request has already cost a refresh with a free list. If a
    // whole previous miss remains (one point spent on its submission), open
    // the third surface now. A short acquisition timeout alone is weaker evidence.
    if (fast && request == DEFERRED && surface_pressure >= FAST_MISS - 1) surface_pressure = FULL_PRESSURE;
    surface_pressure += fast ? FAST_MISS : 8;
    request = LATE;
}

// Two pictures show a key sooner than three and take less memory. A player
// that repeatedly runs out of surfaces gets a third until the pressure eases.
static void size_pool(CAMetalLayer *layer) {
    if (surface_pressure) surface_pressure--;
    // A ready third surface can hide a compositor that still needs it. On a
    // recent reduction, two consecutive misses (8 - 1 each) are enough to
    // restore it. One stalled request still counts once, however long it lasts.
    const bool trial = trying_two();
    if (surface_pressure > FULL_PRESSURE || (trial && surface_pressure >= 14)) {
        surface_pressure = FULL_PRESSURE;
        if (layer.maximumDrawableCount < 3) {
            layer.maximumDrawableCount = 3;
            // If the smaller pool immediately fell behind, back off before trying again.
            quiet_goal = trial ? MIN(quiet_goal * 4, 1920u) : 120;
            reduced = 0;
            quiet_left = quiet_goal;
        }
    }
    if (quiet_left) {
        // Only count a ready surface with both lists free. The current list is already
        // ours. Poll the other without waiting, after nextDrawable has returned.
        if (surface_pressure || !drawable) quiet_left = quiet_goal;
        else if (request != ASKED || dispatch_group_wait(reading[(turn + 1) % FRAMES], DISPATCH_TIME_NOW))
            quiet_left = MIN(quiet_goal, quiet_left + 8); // A recovery within this refresh cancels eight good answers.
        else if (!--quiet_left) {
            layer.maximumDrawableCount = 2;
            checked = 0;
            reduced = sent;
        }
    }
}

static bool answer(CAMetalLayer *layer, dispatch_time_t latest) {
    if (!surface_ready && waited(answered, latest)) {
        if (request == ASKED) missed_surface();
        else request = LATE;
        return false;
    }
    const CGSize size = layer.drawableSize; // After a resize the first answer can still have the old one.
    if (drawable.texture.width != size.width || drawable.texture.height != size.height) drawable = nil;
#ifdef REND_TRIAL
    // A request from before the trial started can still return a display-only texture.
    if (quads_receipt && drawable.texture.framebufferOnly) drawable = nil;
#endif
    if (surface_pressure || quiet_left) size_pool(layer);
    request = NO_REQUEST;
    return drawable != nil;
}

static bool take_list(dispatch_time_t latest) {
    if (taken) return true;
    const unsigned next = (turn + 1) % FRAMES;
    if (waited(reading[next], latest)) return false;
    turn = next;
    taken = true;
    return true;
}

static dispatch_group_t needed_resource(double surface_deadline) {
    if (!take_list(DISPATCH_TIME_NOW)) return reading[(turn + 1) % FRAMES];
    if (surface_deadline > 0 && request && !surface_ready) {
        if (waited(answered, DISPATCH_TIME_NOW)) {
            // Once the list is free the surface alone can cost this picture, but only if time remains to draw it.
            if (request == ASKED || (request == WAITING_FOR_LIST && CACurrentMediaTime() < surface_deadline))
                request = DEFERRED;
            return answered;
        }
        // Keep DEFERRED until the draw takes this answer. A late callback can still miss its deadline.
        surface_ready = true;
    }
    return nil;
}

// A capture or a newer refresh can change which resource we need while the notification is queued.
// Recheck on the main thread. There is at most one listener, even when both resources are late.
static void listen_for_frame(dispatch_group_t resource) {
    listening_for_frame = true;
    dispatch_group_notify(resource, dispatch_get_main_queue(), ^{
        listening_for_frame = false;
        if (!pending_draw) return;
        dispatch_group_t next = needed_resource(pending_deadline);
        if (next) { listen_for_frame(next); return; }
        dispatch_block_t latest = pending_draw;
        pending_draw = nil;
#ifdef REND_QA
        resuming = true;
#endif
        latest();
#ifdef REND_QA
        resuming = false;
#endif
    });
}

bool quads_defer(CAMetalLayer *layer, double surface_deadline, dispatch_block_t draw) {
    // A request recovered within its own refresh costs no miss. Count a longer delay just once.
    if (request == DEFERRED) missed_surface();
    if (surface_deadline > 0) quads_ask(layer);
    dispatch_group_t resource = needed_resource(surface_deadline);
    if (!resource) { pending_draw = nil; return false; }
    if (resource != answered) {
        quads_ask(layer);
        if (request != LATE) request = surface_deadline > 0 ? WAITING_FOR_LIST : LATE;
    }
    pending_draw = draw;
    pending_deadline = surface_deadline;
    if (!listening_for_frame) listen_for_frame(resource);
    return true;
}

uint32_t *quads_list(CAMetalLayer *layer, double seconds) {
    const dispatch_time_t latest = seconds > 0 ? dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC)) : DISPATCH_TIME_NOW;
    if (layer) quads_ask(layer);
    if (!take_list(latest)) {
        if (layer) request = LATE;
        return NULL;
    }
    // The other list stays on screen. If the layer is late, keep this reservation for the next refresh or a capture.
    if (layer && !answer(layer, latest)) return NULL;
    return lists[turn].contents;
}

// Both lists can be free while the compositor still holds three refreshes of
// work. Sample once near the end of a quiet spell, with time for the answer.
// No wait, retained drawable, or callback on the ordinary two-surface path.
static void sample_display(id<CAMetalDrawable> next) {
    const double start = checked = sent;
    const double late = present_by;
    void (^report)(id<MTLDrawable>) = ^(id<MTLDrawable> frame) {
        if (frame.presentedTime < late) return;
        dispatch_async(dispatch_get_main_queue(), ^{
            if (checked == start && present_by && quiet_left) quiet_left = quiet_goal;
        });
    };
#ifdef REND_QA
    if (quads_sample) { quads_sample(start, report); return; }
#endif
    [next addPresentedHandler:report];
}

bool quads_show(char error[512]) {
    @autoreleasepool {
        *error = 0;
        id<CAMetalDrawable> next = drawable;
        drawable = nil;
        if (!prepare_list(error)) return false;
        id<MTLCommandBuffer> work = encode(next.texture, true, error);
        if (!work) return false;
#ifdef REND_TRIAL
        if (quads_receipt && !receipt(work, next, error)) return false;
#endif
        sent = CACurrentMediaTime();
        if (quiet_left == 16 && present_by) sample_display(next);
#ifdef REND_QA
        if (resuming) ++quads_delays.resumed;
        if (quads_watch) quads_watch(work, next);
#endif
        [work presentDrawable:next];
        submit(work);
        return true;
    }
}

// Both whole-frame and test readbacks wait for the same completed Metal picture.
static bool draw_away(const uint32_t *frame, char error[512]) {
    uint32_t *list = quads_list(nil, 1);
    if (!list) return refuse(error, @"the graphics card does not answer");
    const uint64_t used = FIRST + ((uint64_t)frame[COUNT] + frame[LIGHTS]) * QUAD + 4ull * frame[BOXES];
    memmove(list, frame, MIN(used, REND_FRAME_WORDS) * sizeof *list);
    if (!prepare_list(error)) return false;
    if (away.width != away_width || away.height != away_height) {
        MTLTextureDescriptor *form = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                        width:away_width height:away_height mipmapped:NO];
        form.usage = MTLTextureUsageRenderTarget;
        form.storageMode = MTLStorageModeShared;
        away = [card newTextureWithDescriptor:form];
    }
    id<MTLCommandBuffer> work = away ? encode(away, false, error) : nil;
    if (!work) return away ? false : refuse(error, @"could not make a picture away from the screen");
    submit(work);
    [work waitUntilCompleted];
    if (work.error) return refuse(error, work.error.localizedDescription);
    return true;
}

bool packet_present(const uint32_t *frame, uint32_t *bgra, char error[512]) {
    @autoreleasepool {
        if (!draw_away(frame, error)) return false;
        [away getBytes:bgra bytesPerRow:away_width * 4 fromRegion:MTLRegionMake2D(0, 0, away_width, away_height) mipmapLevel:0];
        return true;
    }
}

#ifdef REND_PREVIEW
void quads_away(uint32_t width, uint32_t height) { away_width = width; away_height = height; }
#endif

#ifdef REND_QA
id<MTLTexture> quads_snapshot(const uint32_t *frame, char error[512]) {
    if (!draw_away(frame, error)) return nil;
    id<MTLTexture> image = away;
    away = nil; // A single screenshot need not pin a render target until the next one.
    return image;
}
#endif

void packet_close(void) {
    if (starting) join_start();
    backgrounds = nil;
    // The card may still read its own resources. The system takes them back with the process.
}
