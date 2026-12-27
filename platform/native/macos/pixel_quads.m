// Draws the list of rend.Canvas with Metal. docs/drawing.md describes the list and the rules for every pixel, and
// platform/web/quads.mjs is the same renderer for a browser. tools/shade/metal.mjs translates the shaders for the build.
#import <Metal/Metal.h>
#include "pixel_quads.h"
#include "../../desktop/quad_art.h"
#include "image.h"
#include "project.h"
#include "quads_metal.h" // The translated shaders, and a sum of those they came from.
#include <CoreGraphics/CoreGraphics.h>
#include <ImageIO/ImageIO.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <zlib.h>

enum { SCHEMA, CLOCK, COUNT = 32, LIGHTS, LIT, DUSK, WIDTH, HEIGHT, BOXES, FIRST = 40, QUAD = 8, QUAD_BYTES = QUAD * 4 };
enum {
    FRAMES = 2, // The card may still read the list of the picture before.
    LEVELS = 3, // Smaller copies of the atlas.
    COARSE = 4, // The light has a pixel for this many of the screen, along each side.
    LARGEST = 16384
};

// The light covers the whole picture. 0.5 in it leaves a color alone and 1 doubles it.
static NSString *const cover_source = @"#include <metal_stdlib>\n"
    "using namespace metal;\n"
    "struct Cover { float4 place [[position]]; float2 at; };\n"
    "vertex Cover cover_vertex(uint index [[vertex_id]]) {\n"
    "    float2 at = float2((index << 1) & 2, index & 2);\n"
    "    return {float4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0), at};\n"
    "}\n"
    "fragment float4 cover_fragment(Cover in [[stage_in]], texture2d<float> light [[texture(0)]],\n"
    "                               sampler smooth [[sampler(0)]]) {\n"
    "    return float4(light.sample(smooth, in.at, level(0.0)).rgb, 1.0);\n"
    "}\n";

typedef struct { float stage[2], screen[2], time, unused; } Uniforms; // Metal rounds its size up to 8 bytes.

static id<MTLDevice> card;
static id<MTLCommandQueue> queue;
static id<MTLRenderPipelineState> quads, lights, cover;
static id<MTLSamplerState> samplers[MAX_PAGES + 1]; // For the atlas and its copies, and for a picture without any.
static id<MTLTexture> pictures[MAX_PAGES + 1], light, away;
static unsigned pages;
static id<MTLBuffer> lists[FRAMES];
static dispatch_semaphore_t unread; // Counts the lists that the card no longer needs.
static unsigned turn;
static bool taken; // The game has the memory of this turn, and the card does not know it yet.
static uint32_t away_width, away_height;
static dispatch_queue_t asking; // Asks the layer for a picture, because nextDrawable can block for a second.
static dispatch_semaphore_t answered; // Counts its answers. Until then `drawable` belongs to that thread.
static id<CAMetalDrawable> drawable;
static bool asked, fresh; // Whether a question is open, and whether this refresh asked it.
#ifdef REND_QA
void (^quads_timed)(double seconds);
double quads_waited;
#define WAITED(call) ({ const double began = CACurrentMediaTime(); __auto_type result = call; \
    quads_waited += CACurrentMediaTime() - began; result; })
#else
#define WAITED(call) call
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
    CGImageRef image = source ? CGImageSourceCreateImageAtIndex(source, 0, NULL) : NULL;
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
    if (levels && made) {
        id<MTLCommandBuffer> work = [queue commandBuffer];
        id<MTLBlitCommandEncoder> copies = [work blitCommandEncoder];
        [copies generateMipmapsForTexture:made];
        [copies endEncoding];
        [work commit];
    }
    return made;
}

static id<MTLLibrary> library(NSString *source, MTLMathMode mode, NSError **error) {
    MTLCompileOptions *options = [MTLCompileOptions new];
    options.mathMode = mode;
    return [card newLibraryWithSource:source options:options error:error];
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
    return [card newRenderPipelineStateWithDescriptor:form error:error];
}

static bool setup(char *error) {
    card = MTLCreateSystemDefaultDevice();
    queue = [card newCommandQueue];
    if (!queue) return refuse(error, @"no graphics card with Metal");
    NSError *problem = nil;
    // The place of an edge decides which pixels a quad has, so it is computed exactly as written. Colors may take the
    // short way. It moves none by more than a step or two, and the card is done about three times as fast.
    NSString *const source = @REND_QUADS_SOURCE;
    id<MTLLibrary> places = library(source, MTLMathModeSafe, &problem);
    id<MTLLibrary> colors = places ? library(source, MTLMathModeRelaxed, &problem) : nil;
    id<MTLLibrary> laying = colors ? library(cover_source, MTLMathModeSafe, &problem) : nil;
    const MTLPixelFormat screen = MTLPixelFormatBGRA8Unorm; // Colors blend as they are stored.
    if (laying) quads = pipeline(places, colors, @"rend", screen, MTLBlendFactorOne, MTLBlendFactorOneMinusSourceAlpha, &problem);
    if (quads) lights = pipeline(places, colors, @"rend", MTLPixelFormatRGB10A2Unorm, MTLBlendFactorBlendColor, MTLBlendFactorOne, &problem);
    // Twice the color times the light.
    if (lights) cover = pipeline(laying, laying, @"cover", screen, MTLBlendFactorDestinationColor, MTLBlendFactorSourceColor, &problem);
    if (!cover) return refuse(error, [@"the shaders do not compile: " stringByAppendingString:problem.localizedDescription ?: @""]);
    for (unsigned i = 0; i < 2; i++) {
        MTLSamplerDescriptor *form = [MTLSamplerDescriptor new];
        form.minFilter = form.magFilter = MTLSamplerMinMagFilterLinear;
        form.mipFilter = i ? MTLSamplerMipFilterNotMipmapped : MTLSamplerMipFilterLinear;
        samplers[i] = [card newSamplerStateWithDescriptor:form]; // It holds a place at the edges by itself.
    }
    for (unsigned i = 2; i <= MAX_PAGES; i++) samplers[i] = samplers[0];
    for (unsigned i = 0; i < FRAMES; i++) {
        lists[i] = [card newBufferWithLength:REND_FRAME_WORDS * sizeof(uint32_t) options:MTLResourceStorageModeShared];
        if (!lists[i]) return refuse(error, @"not enough memory for the list of quads");
    }
    unread = dispatch_semaphore_create(FRAMES);
    answered = dispatch_semaphore_create(0);
    asking = dispatch_queue_create("drawables", dispatch_queue_attr_make_with_qos_class(NULL, QOS_CLASS_USER_INTERACTIVE, 0));
    return true;
}

bool packet_prepare(const uint32_t *art, uint32_t words, uint32_t width, uint32_t height, char error[512]) {
    away_width = width;
    away_height = height;
    QuadArt packed;
    if (!quad_art(art, words, &packed)) return refuse(error, @"Invalid artwork for quads. Rebuild the game.");
    uLong sum = 0;
    for (unsigned i = VERTEX; i <= FRAGMENT; i++) sum = crc32(sum, packed.parts[i].bytes, packed.parts[i].size);
    // The player holds the translated ones, so a reload cannot bring others.
    if (sum != REND_QUADS_SUM) return refuse(error, @"The shaders changed. Restart the preview to draw with them on the Mac.");
    if (!unread && !setup(error)) return false;
    // Texture 0 is page 0 and 1 the background, as before. Every other page uses the filter of page 0.
    id<MTLTexture> next[MAX_PAGES + 1];
    for (unsigned i = 0; i <= packed.count; i++) {
        const Part image = i == 1 ? packed.parts[BACK] : packed.pages[i ? i - 1 : 0];
        next[i] = texture([NSData dataWithBytes:image.bytes length:image.size], i == 1 ? 0 : LEVELS);
        if (!next[i]) return refuse(error, @"Could not load the atlas pages and background. Check the pictures.");
    }
    pages = packed.count;
    for (unsigned i = 0; i <= pages; i++) pictures[i] = next[i];
    return true;
}

uint32_t *quads_list(double seconds) {
    if (!taken) {
        const dispatch_time_t latest = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC));
        if (WAITED(dispatch_semaphore_wait(unread, latest))) return NULL;
        turn = (turn + 1) % FRAMES;
        taken = true;
    }
    return lists[turn].contents;
}

static id<MTLRenderCommandEncoder> onto(id<MTLCommandBuffer> work, id<MTLTexture> target, MTLClearColor color) {
    MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
    pass.colorAttachments[0].texture = target;
    pass.colorAttachments[0].loadAction = MTLLoadActionClear;
    pass.colorAttachments[0].storeAction = MTLStoreActionStore;
    pass.colorAttachments[0].clearColor = color;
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
    [to setVertexTextures:pictures withRange:NSMakeRange(0, pages + 1)];
    [to setVertexSamplerStates:samplers withRange:NSMakeRange(0, pages + 1)];
    [to setFragmentTextures:pictures withRange:NSMakeRange(0, pages + 1)];
    [to setFragmentSamplerStates:samplers withRange:NSMakeRange(0, pages + 1)];
}

static void draw(id<MTLRenderCommandEncoder> to, uint32_t from, uint32_t count) {
    if (count) [to drawPrimitives:MTLPrimitiveTypeTriangleStrip vertexStart:0 vertexCount:4 instanceCount:count baseInstance:from];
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
    id<MTLRenderCommandEncoder> to = onto(work, light, MTLClearColorMake(part(dusk, 24), part(dusk, 16), part(dusk, 8), 1));
    place(to, lights, &uniforms);
    [to setBlendColorRed:0.5 green:0.5 blue:0.5 alpha:0.5];
    draw(to, from, count);
    [to endEncoding];
}

// Encodes the list of this turn. The caller commits. After that the memory belongs to the card until it is done.
static id<MTLCommandBuffer> encode(id<MTLTexture> target, char *error) {
    const uint32_t *words = lists[turn].contents, width = words[WIDTH], height = words[HEIGHT], count = words[COUNT];
    const uint64_t all = (uint64_t)count + words[LIGHTS];
    if (!taken || words[SCHEMA] != 5 || words[BOXES] > 255 ||
        FIRST + all * QUAD + 4 * words[BOXES] > REND_FRAME_WORDS || !width || !height) {
        refuse(error, @"The game drew no valid picture");
        return nil;
    }
    uint32_t at[4];
    quads_fit((uint32_t)target.width, (uint32_t)target.height, width, height, at);
    const Uniforms uniforms = {{width, height}, {at[2], at[3]}, words[CLOCK] / 60.0f, 0};
    const uint32_t dusk = words[DUSK], lit = dusk ? MIN(words[LIT], count) : 0;
    id<MTLCommandBuffer> work = [queue commandBuffer];
    if (lit) shine(work, uniforms, count, words[LIGHTS], dusk);
    id<MTLRenderCommandEncoder> to = onto(work, target, MTLClearColorMake(0, 0, 0, 1));
    [to setViewport:(MTLViewport){at[0], at[1], at[2], at[3], 0, 1}];
    place(to, quads, &uniforms);
    draw(to, 0, lit);
    if (lit) {
        [to setRenderPipelineState:cover];
        [to setFragmentTexture:light atIndex:0];
        [to setFragmentSamplerState:samplers[1] atIndex:0];
        [to drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
        place(to, quads, &uniforms);
    }
    draw(to, lit, count - lit);
    [to endEncoding];
    dispatch_semaphore_t done = unread;
    [work addCompletedHandler:^(id<MTLCommandBuffer> finished) {
        if (finished.error) NSLog(@"%s: %@", REND_NAME, finished.error);
#ifdef REND_QA
        if (quads_timed) quads_timed(finished.GPUEndTime - finished.GPUStartTime);
#endif
        dispatch_semaphore_signal(done);
    }];
    taken = false;
    return work;
}

void quads_ask(CAMetalLayer *layer) {
    fresh = !asked;
    if (asked) return; // After a wait in vain the question stays open.
    asked = true;
    dispatch_async(asking, ^{
        @autoreleasepool { drawable = [layer nextDrawable]; }
        dispatch_semaphore_signal(answered);
    });
}

// Waits for the answer. Two pictures show a key sooner than three and take less memory. A game that draws for long needs
// the third, or it would miss every other refresh. It gets one when more than about one refresh in nine went without a
// picture for a while. However long the display stalls, that is one miss, because one more picture would not help.
static bool answer(CAMetalLayer *layer, double seconds) {
    static int missed;
    if (WAITED(dispatch_semaphore_wait(answered, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC))))) {
        if (fresh) missed += 8;
        return false;
    }
    asked = false;
    if (missed) missed--;
    if (missed > 80 && layer.maximumDrawableCount < 3) layer.maximumDrawableCount = 3;
    const CGSize size = layer.drawableSize; // After a resize the first answer can still have the old one.
    if (drawable.texture.width != size.width || drawable.texture.height != size.height) drawable = nil;
    return drawable != nil;
}

bool quads_show(CAMetalLayer *layer, double seconds, char error[512]) {
    @autoreleasepool {
        *error = 0;
        id<MTLCommandBuffer> work = answer(layer, seconds) ? encode(drawable.texture, error) : nil;
        if (!work) return false;
        [work presentDrawable:drawable];
        [work commit];
        drawable = nil;
        return true;
    }
}

bool packet_present(const uint32_t *frame, uint32_t *bgra, char error[512]) {
    @autoreleasepool {
        uint32_t *list = quads_list(1);
        if (!list) return refuse(error, @"the graphics card does not answer");
        const uint64_t used = FIRST + ((uint64_t)frame[COUNT] + frame[LIGHTS]) * QUAD + 4ull * frame[BOXES];
        memmove(list, frame, MIN(used, REND_FRAME_WORDS) * sizeof *list);
        if (away.width != away_width || away.height != away_height) {
            MTLTextureDescriptor *form = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                            width:away_width height:away_height mipmapped:NO];
            form.usage = MTLTextureUsageRenderTarget;
            form.storageMode = MTLStorageModeShared;
            away = [card newTextureWithDescriptor:form];
        }
        id<MTLCommandBuffer> work = away ? encode(away, error) : nil;
        if (!work) return away ? false : refuse(error, @"could not make a picture away from the screen");
        [work commit];
        [work waitUntilCompleted];
        if (work.error) return refuse(error, work.error.localizedDescription);
        [away getBytes:bgra bytesPerRow:away_width * 4 fromRegion:MTLRegionMake2D(0, 0, away_width, away_height) mipmapLevel:0];
        return true;
    }
}

void packet_close(void) {
    // The card may still read all of it. The system takes it back with the process.
}
