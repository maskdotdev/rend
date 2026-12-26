// Draws packet frames from docs/preview-protocol.md with one instanced triangle strip.
// Every call needs the same current OpenGL context. The renderer owns all state in it.
// REND_PLAYER builds an exported game, which takes no captures. REND_SPRITES also leaves out the lake,
// the time and the material, for games that draw only with engine/shaders/sprites.vert and sprites.frag.
#include "stage.h"
#ifdef REND_PACKED
#include "packet_resources.h"
#else
#include "files.h"
#endif
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef REND_NATIVE
#include "../native/macos/image.h"
#include <OpenGL/OpenGL.h>
#endif
#if defined(REND_MOBILE) && defined(__APPLE__)
#define GLES_SILENCE_DEPRECATION
#include <OpenGLES/ES3/gl.h>
#elif defined(REND_MOBILE)
#include <GLES3/gl3.h>
#elif defined(__APPLE__)
#include <OpenGL/gl3.h>
#elif defined(_WIN32)
#include "../windows/gl.h"
static PFNGLUNIFORM2FPROC glUniform2f; // Not in that header's list, so renderer_create finds it.
#else
#define GL_GLEXT_PROTOTYPES
#include <SDL3/SDL_opengl.h>
#endif
#if defined(REND_LIBPNG) && !defined(REND_PLAYER) && !defined(REND_MOBILE) && !defined(_WIN32)
#include <png.h>
#if defined(PNG_WRITE_SUPPORTED) && defined(PNG_STDIO_SUPPORTED) && defined(PNG_SETJMP_SUPPORTED) && \
    defined(PNG_WRITE_FILTER_SUPPORTED) && defined(PNG_WRITE_CUSTOMIZE_COMPRESSION_SUPPORTED)
#define REND_FAST_PNG
#include <errno.h>
#include <zlib.h>
#endif
#endif

#ifdef REND_MOBILE
#define GL_NAME "OpenGL ES 3.0"
#define SHADER_PREFIX "#version 300 es\nprecision highp float;\nprecision highp int;\n"
#define PIXEL_FORMAT SDL_PIXELFORMAT_RGBX32
enum { GL_MINOR = 0, READ_FORMAT = GL_RGBA, PIXEL_BYTES = 4 }; // ES need not support reading RGB.
#else
#define GL_NAME "OpenGL 3.3"
#define SHADER_PREFIX "#version 150\n"
#define PIXEL_FORMAT SDL_PIXELFORMAT_RGB24
enum { GL_MINOR = 3, READ_FORMAT = GL_RGB, PIXEL_BYTES = 3 }; // 3.3 added glVertexAttribDivisor.
#endif

#ifdef REND_SPRITES
enum { SPRITES = 1, ATLAS_WIDTH = 512, ATLAS_HEIGHT = 256 }; // As in frame.c.
#else
enum { SPRITES = 0, ATLAS_WIDTH = 1024, ATLAS_HEIGHT = 512 };
#endif

enum {
    MAX_IMAGE = 4096,
    MAX_SHADER_BYTES = 256 * 1024,
    MAX_DRAWABLE = 16384,
    COUNT_WORD = 32,
    FIRST_PACKET = 40,
    PACKET_WORDS = 12,
    MAX_PACKETS = 1024
};
#define PACKET_BYTES (PACKET_WORDS * sizeof(uint32_t))
_Static_assert(FIRST_PACKET + MAX_PACKETS * PACKET_WORDS == REND_WORDS, "frame layout");

typedef struct {
    GLuint vertex, fragment, program, lake, atlas;
    GLint time, material, stage; // stage is -1 in a shader for the fixed stage.
    Assets assets;
} Revision; // With SPRITES, lake, time and material stay zero and unused.

// Between calls staged either equals active or holds a complete, validated revision.
struct Renderer {
    Revision active, staged;
    bool previewing; // Draws use staged. Active is intact, but not bound.
    GLuint vertex_array, buffer;
    uint32_t max_image;
};

typedef struct {
    const char *name;
    GLenum type;
    bool required;
} Input;

static const Input attributes[] = {
    {"aRect", GL_UNSIGNED_INT_VEC4, true},
    {"aSource", GL_UNSIGNED_INT_VEC4, true},
    {"aStyle", GL_UNSIGNED_INT_VEC4, true}};
static const Input uniforms[] = {
#ifdef REND_SPRITES
    {"uAtlas", GL_SAMPLER_2D, true},
    {"uStage", GL_FLOAT_VEC2, true}};
#else
    {"uLake", GL_SAMPLER_2D, true},
    {"uAtlas", GL_SAMPLER_2D, true},
    {"uTime", GL_FLOAT, true},
    {"uMaterial", GL_FLOAT_VEC4, true},
    {"uStage", GL_FLOAT_VEC2, false}}; // Whether it belongs depends on the game. See renderer_draw.
#endif

__attribute__((format(printf, 2, 3))) static bool fail(char *err, const char *format, ...) {
    if (err) {
        va_list args;
        va_start(args, format);
        vsnprintf(err, REND_ERROR, format, args);
        va_end(args);
    }
    return false;
}

// Bounded because a lost context can report errors forever.
static void clear_gl_errors(void) {
    for (int i = 0; i < 16 && glGetError() != GL_NO_ERROR; i++) {}
}

// Files, images and the current context come from macOS in the native player and from SDL elsewhere.
#ifdef REND_PACKED
#ifdef REND_NATIVE
static bool has_context(void) { return CGLGetCurrentContext(); }
#else
static bool has_context(void) { return SDL_GL_GetCurrentContext(); }
#endif
#define read_shader packet_shader
#define read_image packet_image
#else
#ifdef REND_NATIVE
static Image *decode_image(File *file, const char *path, char *err) {
    (void)file; // Only its header was needed.
    Image *image = image_load(path);
    if (!image) fail(err, "%s: could not decode it as an 8-bit RGBA PNG", path);
    return image;
}

static bool has_context(void) { return CGLGetCurrentContext(); }
#else
typedef SDL_Surface Image;
static Image *decode_image(File *file, const char *path, char *err) {
    SDL_Surface *image = SDL_SeekIO(file, 0, SDL_IO_SEEK_SET) == 0 ? SDL_LoadPNG_IO(file, false) : NULL;
    if (image && image->format != SDL_PIXELFORMAT_RGBA32) {
        SDL_Surface *decoded = image;
        image = SDL_ConvertSurface(decoded, SDL_PIXELFORMAT_RGBA32);
        SDL_DestroySurface(decoded);
    }
    if (!image) fail(err, "%s: %s", path, SDL_GetError());
    return image;
}
static void image_free(Image *image) { SDL_DestroySurface(image); }

static bool has_context(void) { return SDL_GL_GetCurrentContext(); }
#endif

static char *read_shader(const char *path, GLint *length, char *err) {
    File *file = open_file(path, "rb");
    if (!file) {
        fail(err, "%s: %s", path, file_error());
        return NULL;
    }
    int64_t size = file_size(file);
    char *source = NULL;
    if (size < 1 || size > MAX_SHADER_BYTES) {
        fail(err, "%s: shader must be 1 to %d bytes", path, MAX_SHADER_BYTES);
    } else if (!(source = malloc((size_t)size))) {
        fail(err, "%s: out of memory", path);
    } else if (!read_file(file, source, (size_t)size)) {
        fail(err, "%s: could not read the whole shader", path);
        free(source);
        source = NULL;
    }
    close_file(file);
    *length = (GLint)size;
    return source;
}

#endif

static GLuint compile_shader(GLenum stage, const char *path, char *err) {
    GLint length;
    char *source = read_shader(path, &length, err);
    if (!source) return 0;
    const GLchar *parts[] = {SHADER_PREFIX, source};
    const GLint lengths[] = {-1, length};
    GLuint shader = glCreateShader(stage);
    glShaderSource(shader, 2, parts, lengths);
    free(source);
    glCompileShader(shader);
    GLint compiled = GL_FALSE;
    glGetShaderiv(shader, GL_COMPILE_STATUS, &compiled);
    if (compiled) return shader;
    char log[REND_ERROR] = "";
    glGetShaderInfoLog(shader, sizeof log, NULL, log);
    fail(err, "%s: %s", path, log[0] ? log : "shader did not compile");
    glDeleteShader(shader);
    return 0;
}

typedef void ReadInput(GLuint, GLuint, GLsizei, GLsizei *, GLint *, GLenum *, GLchar *);

// The program must use every required input, and nothing outside the list, each with its exact type.
static bool check_inputs(GLuint program, const char *kind, GLenum count_name, ReadInput *read,
                         const Input *wanted, int wanted_count, char *err) {
    GLint count = 0;
    unsigned found = 0;
    glGetProgramiv(program, count_name, &count);
    for (GLint i = 0; i < count; i++) {
        char name[64] = "";
        GLint size = 0;
        GLenum type = 0;
        read(program, (GLuint)i, sizeof name, NULL, &size, &type, name);
        if (strncmp(name, "gl_", 3) == 0) continue;
        int at = 0;
        while (at < wanted_count && strcmp(name, wanted[at].name) != 0) at++;
        if (at == wanted_count) return fail(err, "unexpected shader %s %s", kind, name);
        if (type != wanted[at].type || size != 1) return fail(err, "shader %s %s has the wrong type", kind, name);
        found |= 1u << at;
    }
    for (int i = 0; i < wanted_count; i++) {
        if (wanted[i].required && !(found & 1u << i)) return fail(err, "shader %s %s is missing or unused", kind, wanted[i].name);
    }
    return true;
}

static bool link_program(Revision *next, char *err) {
    GLuint program = next->program = glCreateProgram();
    glAttachShader(program, next->vertex);
    glAttachShader(program, next->fragment);
    for (GLuint i = 0; i < REND_COUNT(attributes); i++) glBindAttribLocation(program, i, attributes[i].name);
    glLinkProgram(program);
    GLint linked = GL_FALSE;
    glGetProgramiv(program, GL_LINK_STATUS, &linked);
    if (!linked) {
        char log[REND_ERROR] = "";
        glGetProgramInfoLog(program, sizeof log, NULL, log);
        return fail(err, "shader link: %s", log[0] ? log : "failed");
    }
    if (!check_inputs(program, "attribute", GL_ACTIVE_ATTRIBUTES, glGetActiveAttrib, attributes,
                      REND_COUNT(attributes), err) ||
        !check_inputs(program, "uniform", GL_ACTIVE_UNIFORMS, glGetActiveUniform, uniforms,
                      REND_COUNT(uniforms), err)) {
        return false;
    }
    // A layout qualifier in the source would override the bound location.
    for (GLint i = 0; i < (GLint)REND_COUNT(attributes); i++) {
        if (glGetAttribLocation(program, attributes[i].name) != i) {
            return fail(err, "shader attribute %s must use location %d", attributes[i].name, i);
        }
    }
    next->stage = glGetUniformLocation(program, "uStage");
    if (!SPRITES) {
        next->time = glGetUniformLocation(program, "uTime");
        next->material = glGetUniformLocation(program, "uMaterial");
    }
    return true;
}

#ifndef REND_PACKED
static uint32_t big_endian(const uint8_t *bytes) {
    return (uint32_t)bytes[0] << 24 | (uint32_t)bytes[1] << 16 | (uint32_t)bytes[2] << 8 | bytes[3];
}

// Reads the size from the PNG header first, so a bad file cannot cause a huge decode.
static Image *read_image(const char *path, bool atlas, uint32_t max_image, char *err) {
    static const char signature[] = "\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
    uint8_t header[24];
    File *file = open_file(path, "rb");
    if (!file) {
        fail(err, "%s: %s", path, file_error());
        return NULL;
    }
    if (!read_file(file, header, sizeof header) || memcmp(header, signature, 16) != 0) {
        fail(err, "%s: not a PNG image", path);
        close_file(file);
        return NULL;
    }
    uint32_t width = big_endian(header + 16), height = big_endian(header + 20);
    if (atlas ? width != ATLAS_WIDTH || height != ATLAS_HEIGHT
              : width < 1 || height < 1 || width > max_image || height > max_image) {
        if (atlas) fail(err, "%s: atlas is %ux%u, expected %dx%d", path, width, height, ATLAS_WIDTH, ATLAS_HEIGHT);
        else fail(err, "%s: lake is %ux%u, limit is %ux%u", path, width, height, max_image, max_image);
        close_file(file);
        return NULL;
    }
    Image *image = decode_image(file, path, err);
    close_file(file);
    if (image && ((uint32_t)image->w != width || (uint32_t)image->h != height)) {
        fail(err, "%s: decoded size does not match its header", path);
        image_free(image);
        return NULL;
    }
    return image;
}

#endif

static GLuint load_texture(const char *path, bool atlas, GLint filter, uint32_t max_image, char *err) {
    Image *image = read_image(path, atlas, max_image, err);
    if (!image) return 0;
    GLuint texture = 0;
    glGenTextures(1, &texture);
    glBindTexture(GL_TEXTURE_2D, texture); // unit 2, which drawing never samples
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, filter);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, filter);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glPixelStorei(GL_UNPACK_ROW_LENGTH, image->pitch / 4);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, image->w, image->h, 0, GL_RGBA, GL_UNSIGNED_BYTE, image->pixels);
    image_free(image);
    return texture;
}

// Delete only live names. Some ES drivers report INVALID_VALUE for a zero shader or program.
static void release(const Revision *old, const Revision *keep) {
    if (old->program && old->program != keep->program) glDeleteProgram(old->program);
    if (old->vertex && old->vertex != keep->vertex) glDeleteShader(old->vertex);
    if (old->fragment && old->fragment != keep->fragment) glDeleteShader(old->fragment);
    if (old->lake && old->lake != keep->lake) glDeleteTextures(1, &old->lake);
    if (old->atlas && old->atlas != keep->atlas) glDeleteTextures(1, &old->atlas);
}

static bool valid_path(const char *path) {
    return path[0] && memchr(path, 0, REND_PATH);
}

static bool stage_revision(Renderer *renderer, const Assets *assets, char *err) {
    const Revision *active = &renderer->active;
    Revision *next = &renderer->staged;
    if (!valid_path(assets->vertex) || !valid_path(assets->fragment) || !valid_path(assets->atlas) ||
        (!SPRITES && !valid_path(assets->lake))) {
        return fail(err, "an asset path is empty or too long");
    }
    for (int i = 0; i < 4; i++) {
        if (!isfinite(assets->material[i])) return fail(err, "material values must be finite");
    }
    next->assets = *assets;
    bool first = !active->program;
    bool vertex = first || strcmp(assets->vertex, active->assets.vertex) != 0;
    bool fragment = first || strcmp(assets->fragment, active->assets.fragment) != 0;
    clear_gl_errors();
    if (vertex && !(next->vertex = compile_shader(GL_VERTEX_SHADER, assets->vertex, err))) return false;
    if (fragment && !(next->fragment = compile_shader(GL_FRAGMENT_SHADER, assets->fragment, err))) return false;
    if ((vertex || fragment) && !link_program(next, err)) return false;
    if (!SPRITES && (first || strcmp(assets->lake, active->assets.lake) != 0) &&
        !(next->lake = load_texture(assets->lake, false, next->stage >= 0 ? GL_LINEAR : GL_NEAREST, renderer->max_image, err))) {
        return false;
    }
    if ((first || strcmp(assets->atlas, active->assets.atlas) != 0) &&
        !(next->atlas = load_texture(assets->atlas, true, GL_NEAREST, renderer->max_image, err))) {
        return false;
    }
    GLenum error = glGetError();
    return error == GL_NO_ERROR || fail(err, "OpenGL could not prepare the revision (0x%04x)", error);
}

Renderer *renderer_create(char *err) {
    if (!has_context()) {
        fail(err, "no current OpenGL context");
        return NULL;
    }
    GLint major = 0, minor = 0, max_texture = 0;
    clear_gl_errors();
    glGetIntegerv(GL_MAJOR_VERSION, &major);
    glGetIntegerv(GL_MINOR_VERSION, &minor);
    if (major < 3 || (major == 3 && minor < GL_MINOR)) {
        fail(err, GL_NAME " or newer is required, found %d.%d", major, minor);
        return NULL;
    }
#if defined(_WIN32) && !defined(REND_MOBILE)
    const char *missing = load_gl();
    glUniform2f = (PFNGLUNIFORM2FPROC)SDL_GL_GetProcAddress("glUniform2f");
    if (!missing && (uintptr_t)glUniform2f + 1 <= 4) missing = "glUniform2f"; // As in load_gl.
    if (missing) {
        fail(err, "the OpenGL driver has no %s", missing);
        return NULL;
    }
#endif
    Renderer *renderer = calloc(1, sizeof *renderer);
    if (!renderer) {
        fail(err, "out of memory");
        return NULL;
    }
    glGetIntegerv(GL_MAX_TEXTURE_SIZE, &max_texture);
    renderer->max_image = (uint32_t)(max_texture < MAX_IMAGE ? max_texture : MAX_IMAGE);
    glGenVertexArrays(1, &renderer->vertex_array);
    glBindVertexArray(renderer->vertex_array);
    glGenBuffers(1, &renderer->buffer);
    glBindBuffer(GL_ARRAY_BUFFER, renderer->buffer);
    for (GLuint i = 0; i < REND_COUNT(attributes); i++) {
        glEnableVertexAttribArray(i);
        glVertexAttribIPointer(i, 4, GL_UNSIGNED_INT, PACKET_BYTES, (const void *)(i * 4 * sizeof(uint32_t)));
        glVertexAttribDivisor(i, 1);
    }
    glDisable(GL_DITHER);
    glEnable(GL_BLEND);
    glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
    glClearColor(0, 0, 0, 1);
    glActiveTexture(GL_TEXTURE2);
    GLenum error = glGetError();
    if (error != GL_NO_ERROR) {
        fail(err, "OpenGL setup failed (0x%04x)", error);
        renderer_destroy(renderer);
        return NULL;
    }
    return renderer;
}

bool renderer_prepare(Renderer *renderer, const Assets *assets, char *err) {
    renderer_abort(renderer);
    if (stage_revision(renderer, assets, err)) return true;
    renderer_abort(renderer);
    return false;
}

// Binds everything a draw needs, so drawing only uploads packets, the time and the stage.
static void bind(const Revision *next) {
    glUseProgram(next->program);
    if (!next->program) return;
    if (!SPRITES) {
        glUniform1i(glGetUniformLocation(next->program, "uLake"), 0);
        glUniform4fv(next->material, 1, next->assets.material);
        glActiveTexture(GL_TEXTURE0);
        glBindTexture(GL_TEXTURE_2D, next->lake);
    }
    glUniform1i(glGetUniformLocation(next->program, "uAtlas"), 1);
    glActiveTexture(GL_TEXTURE1);
    glBindTexture(GL_TEXTURE_2D, next->atlas);
    glActiveTexture(GL_TEXTURE2);
}

void renderer_preview(Renderer *renderer) {
    bind(&renderer->staged);
    renderer->previewing = true;
}

void renderer_commit(Renderer *renderer) {
    if (!renderer->previewing) bind(&renderer->staged);
    renderer->previewing = false;
    release(&renderer->active, &renderer->staged);
    renderer->active = renderer->staged;
}

void renderer_abort(Renderer *renderer) {
    // Revisions may share a program, so this also restores the material set in it.
    if (renderer->previewing) bind(&renderer->active);
    renderer->previewing = false;
    release(&renderer->staged, &renderer->active);
    renderer->staged = renderer->active;
}

#ifndef REND_PLAYER
#ifdef REND_FAST_PNG
// The caller is waiting on the render thread. Filter adjacent colors and skip
// zlib's match search. Stream bottom-up GL rows in display order without a copy.
static bool save_pixels(int width, int height, int pitch, Uint8 *pixels, const char *path, char *err) {
    FILE *file = fopen(path, "wb");
    if (!file) return fail(err, "%s: %s", path, strerror(errno));
    png_structp png = png_create_write_struct(PNG_LIBPNG_VER_STRING, NULL, NULL, NULL);
    png_infop info = png ? png_create_info_struct(png) : NULL;
    bool saved = false;
    if (!info) {
        fail(err, "%s: could not create PNG writer", path);
    } else if (setjmp(png_jmpbuf(png))) {
        fail(err, "%s: could not write PNG", path);
    } else {
        png_init_io(png, file);
        png_set_IHDR(png, info, width, height, 8, PNG_COLOR_TYPE_RGB, PNG_INTERLACE_NONE,
                     PNG_COMPRESSION_TYPE_DEFAULT, PNG_FILTER_TYPE_DEFAULT);
        png_set_filter(png, PNG_FILTER_TYPE_BASE, PNG_FILTER_SUB);
        png_set_compression_level(png, 1);
        png_set_compression_strategy(png, Z_HUFFMAN_ONLY);
        png_write_info(png, info);
        for (int y = height - 1; y >= 0; --y) png_write_row(png, pixels + (size_t)y * pitch);
        png_write_end(png, info);
        saved = true;
    }
    png_destroy_write_struct(&png, &info);
    if (fclose(file) != 0) return fail(err, "%s: %s", path, strerror(errno));
    return saved;
}
#else
static bool save_pixels(int width, int height, int pitch, Uint8 *pixels, const char *path, char *err) {
    SDL_Surface *image = SDL_CreateSurfaceFrom(width, height, PIXEL_FORMAT, pixels, pitch);
    SDL_IOStream *io = image && SDL_FlipSurface(image, SDL_FLIP_VERTICAL) ? open_file(path, "wb") : NULL;
    bool saved = io && SDL_SavePNG_IO(image, io, true);
    if (!saved) fail(err, "%s: %s", path, SDL_GetError());
    SDL_DestroySurface(image);
    return saved;
}
#endif

static bool save_framebuffer(int width, int height, const char *path, char *err) {
    int pitch = (width * PIXEL_BYTES + 3) & ~3; // default GL_PACK_ALIGNMENT is 4
    void *pixels = SDL_malloc((size_t)pitch * (size_t)height);
    if (!pixels) return fail(err, "%s: out of memory", path);
    clear_gl_errors();
    glReadPixels(0, 0, width, height, READ_FORMAT, GL_UNSIGNED_BYTE, pixels);
    GLenum error = glGetError();
    bool saved = false;
    if (error != GL_NO_ERROR) {
        fail(err, "%s: could not read the framebuffer (0x%04x)", path, error);
    } else {
        saved = save_pixels(width, height, pitch, pixels, path, err);
    }
    SDL_free(pixels);
    return saved;
}
#endif

bool renderer_draw(Renderer *renderer, const uint32_t *frame, int width, int height, const char *png, char *err) {
    const Revision *shown = renderer->previewing ? &renderer->staged : &renderer->active;
    uint32_t count = frame[COUNT_WORD];
    if (!shown->program) return fail(err, "no active revision to draw");
    if (count < 1 || count > MAX_PACKETS) return fail(err, "frame has %u packets, expected 1 to %d", count, MAX_PACKETS);
    if (width < 1 || height < 1 || width > MAX_DRAWABLE || height > MAX_DRAWABLE) {
        return fail(err, "cannot draw to a %dx%d framebuffer", width, height);
    }
#ifdef REND_PACKED
    // Session dimensions come from the project. Word zero is opaque here,
    // even when it happens to match an older cartridge's schema number.
    bool dynamic = shown->stage >= 0;
    StagePoint stage = {(int)frame[STAGE_W_WORD], (int)frame[STAGE_H_WORD]};
#else
    // The game and its shader have to agree about who sets the stage size.
    bool dynamic = dynamic_stage(frame);
    if (dynamic && shown->stage < 0) return fail(err, "shader uniform uStage is missing or unused");
    if (!dynamic && shown->stage >= 0) return fail(err, "unexpected shader uniform uStage, this game's stage is fixed");
    StagePoint stage = frame_stage(frame);
#endif
    if (stage.x < 1 || stage.y < 1 || stage.x > STAGE_MAX || stage.y > STAGE_MAX) {
        return fail(err, "cannot draw a %dx%d stage", stage.x, stage.y);
    }
    StageRect view = stage_viewport(stage, width, height);
    glViewport(view.x, height - view.y - view.h, view.w, view.h);
    glClear(GL_COLOR_BUFFER_BIT);
    glBufferData(GL_ARRAY_BUFFER, (GLsizeiptr)(count * PACKET_BYTES), frame + FIRST_PACKET, GL_STREAM_DRAW);
    if (!SPRITES) glUniform1f(shown->time, (float)(frame[1] / 60.0));
    if (dynamic) glUniform2f(shown->stage, (float)stage.x, (float)stage.y);
    glDrawArraysInstanced(GL_TRIANGLE_STRIP, 0, 4, (GLsizei)count);
    if (renderer->previewing) { // Reading errors can stall, so ordinary frames do not.
        GLenum error = glGetError();
        if (error != GL_NO_ERROR) return fail(err, "OpenGL could not draw the revision (0x%04x)", error);
    }
#ifdef REND_PLAYER
    return !png || fail(err, "%s: an exported game takes no captures", png);
#else
    return !png || save_framebuffer(width, height, png, err);
#endif
}

// After a context reset there are no GL objects to delete. A new context may even reuse the names.
void renderer_forget(Renderer *renderer) {
    free(renderer);
}

void renderer_destroy(Renderer *renderer) {
    if (!renderer) return;
    static const Revision none;
    renderer_abort(renderer);
    glUseProgram(0);
    release(&renderer->active, &none);
    glDeleteBuffers(1, &renderer->buffer);
    glDeleteVertexArrays(1, &renderer->vertex_array);
    free(renderer);
}
