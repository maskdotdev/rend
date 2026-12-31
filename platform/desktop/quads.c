// Draws the list of rend.Canvas with OpenGL 3.3 or OpenGL ES 3, at the size of the screen. platform/web/quads.mjs does
// the same with WebGL 2, so change both. docs/drawing.md has the rules for every pixel.
#include "quads.h"
#include "quad_art.h"
#include <stdio.h>
#include <stdlib.h>
#if defined(REND_MOBILE) && defined(__APPLE__)
#define GLES_SILENCE_DEPRECATION
#include <OpenGLES/ES3/gl.h>
#elif defined(REND_MOBILE)
#include <GLES3/gl3.h>
#elif defined(__APPLE__)
#include <OpenGL/gl3.h>
#elif defined(_WIN32)
#if defined(REND_PIECES) || defined(REND_LIBRARY)
#define PIECE_FUNCTIONS(X) \
    X(PFNGLCOMPRESSEDTEXIMAGE3DPROC, glCompressedTexImage3D) \
    X(PFNGLCOMPRESSEDTEXSUBIMAGE3DPROC, glCompressedTexSubImage3D)
#else
#define PIECE_FUNCTIONS(X)
#endif
#if defined(REND_BLOCKS) || defined(REND_ATLAS_BLOCKS)
#define BLOCK_FUNCTIONS(X) \
    X(PFNGLCOMPRESSEDTEXIMAGE2DPROC, glCompressedTexImage2D) \
    X(PFNGLCOMPRESSEDTEXSUBIMAGE2DPROC, glCompressedTexSubImage2D)
#else
#define BLOCK_FUNCTIONS(X)
#endif
#if defined(REND_REPEATS) || defined(REND_PIECES) || defined(REND_LIBRARY)
#define REPEAT_FUNCTIONS(X) \
    X(PFNGLTEXIMAGE3DPROC, glTexImage3D) \
    X(PFNGLTEXSUBIMAGE3DPROC, glTexSubImage3D)
#else
#define REPEAT_FUNCTIONS(X)
#endif
#define GL_FUNCTIONS(X) \
    BLOCK_FUNCTIONS(X) \
    REPEAT_FUNCTIONS(X) \
    PIECE_FUNCTIONS(X) \
    X(ActiveTextureProc, glActiveTexture) \
    X(PFNGLATTACHSHADERPROC, glAttachShader) \
    X(PFNGLBINDATTRIBLOCATIONPROC, glBindAttribLocation) \
    X(PFNGLBINDBUFFERBASEPROC, glBindBufferBase) \
    X(PFNGLBINDBUFFERPROC, glBindBuffer) \
    X(PFNGLBINDFRAMEBUFFERPROC, glBindFramebuffer) \
    X(PFNGLBINDVERTEXARRAYPROC, glBindVertexArray) \
    X(PFNGLBLENDCOLORPROC, glBlendColor) \
    X(PFNGLBUFFERDATAPROC, glBufferData) \
    X(PFNGLBUFFERSUBDATAPROC, glBufferSubData) \
    X(PFNGLCOMPILESHADERPROC, glCompileShader) \
    X(PFNGLCREATEPROGRAMPROC, glCreateProgram) \
    X(PFNGLCREATESHADERPROC, glCreateShader) \
    X(PFNGLDELETEBUFFERSPROC, glDeleteBuffers) \
    X(PFNGLDELETEFRAMEBUFFERSPROC, glDeleteFramebuffers) \
    X(PFNGLDELETEPROGRAMPROC, glDeleteProgram) \
    X(PFNGLDELETESHADERPROC, glDeleteShader) \
    X(PFNGLDELETEVERTEXARRAYSPROC, glDeleteVertexArrays) \
    X(PFNGLDRAWARRAYSINSTANCEDPROC, glDrawArraysInstanced) \
    X(PFNGLENABLEVERTEXATTRIBARRAYPROC, glEnableVertexAttribArray) \
    X(PFNGLFRAMEBUFFERTEXTURE2DPROC, glFramebufferTexture2D) \
    X(PFNGLGENBUFFERSPROC, glGenBuffers) \
    X(PFNGLGENERATEMIPMAPPROC, glGenerateMipmap) \
    X(PFNGLGENFRAMEBUFFERSPROC, glGenFramebuffers) \
    X(PFNGLGENVERTEXARRAYSPROC, glGenVertexArrays) \
    X(PFNGLGETPROGRAMINFOLOGPROC, glGetProgramInfoLog) \
    X(PFNGLGETPROGRAMIVPROC, glGetProgramiv) \
    X(PFNGLGETSHADERINFOLOGPROC, glGetShaderInfoLog) \
    X(PFNGLGETSHADERIVPROC, glGetShaderiv) \
    X(PFNGLGETUNIFORMBLOCKINDEXPROC, glGetUniformBlockIndex) \
    X(PFNGLGETUNIFORMLOCATIONPROC, glGetUniformLocation) \
    X(PFNGLLINKPROGRAMPROC, glLinkProgram) \
    X(PFNGLSHADERSOURCEPROC, glShaderSource) \
    X(PFNGLUNIFORM1FPROC, glUniform1f) \
    X(PFNGLUNIFORM1IPROC, glUniform1i) \
    X(PFNGLUNIFORM2FPROC, glUniform2f) \
    X(PFNGLUSEPROGRAMPROC, glUseProgram) \
    X(PFNGLVERTEXATTRIBDIVISORPROC, glVertexAttribDivisor) \
    X(PFNGLVERTEXATTRIBIPOINTERPROC, glVertexAttribIPointer)
#include "../windows/gl.h"
#else
#define GL_GLEXT_PROTOTYPES
#include <SDL3/SDL_opengl.h>
#endif

#ifdef REND_MOBILE
#define HEAD "#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\n"
#else
#define HEAD "#version 330 core\n"
#endif

enum { SCHEMA = 5, CLOCK = 1, COUNT = 32, LIGHTS, LIT, DUSK, WIDTH, HEIGHT, BOXES }; // Words of the header.
enum {
    FIRST = 40, WORDS = 8, BYTES = WORDS * 4,
    FRAMES = 3, // The card may still read the list of an earlier picture, so every picture in a row has its own.
    LEVELS = 3, // Smaller copies of the atlas.
    COARSE = 4, // The light has a pixel for this many of the screen, along each side.
};

typedef struct { GLuint program, shaders[2]; } Link;

struct Quads {
    GLuint program, cover, atlas[MAX_PAGES], back, light, target;
#ifdef REND_OPENING
    Link pending;
    bool compact, parallel, polling;
#endif
#if defined(REND_STREAM) && defined(REND_BAKED)
    GLuint previous[MAX_PAGES];
    unsigned base[MAX_PAGES], places;
    uint8_t published[MAX_PAGES], until[MAX_PAGES];
    GLuint parked[PARKED];
    bool simple, hint;
    bool staging[MAX_PAGES];
#endif
    unsigned pages;
#ifdef REND_REPEATS
    GLuint repeats;
#endif
#ifdef REND_PIECES
    GLuint pieces[2]; // Their colors and what lies beside them.
    uint32_t pack[2];
#endif
#ifdef REND_LIBRARY
    GLuint library;
    uint32_t library_pack;
#endif
#ifdef REND_STREAM
    GLuint blank;
#endif
    GLint stage, screen, time, shown; // Three uniforms, then the framebuffer of the window, which is not 0 on iOS.
    int across, down; // The size of the light.
    struct { GLuint array, buffer, clips; uint64_t room; } lists[FRAMES];
    unsigned turn, background;
    bool strips;
#ifdef REND_QUAD_STENCIL
    bool stencil;
#endif
};

static bool fail(char *error, const char *why, const char *more) {
    snprintf(error, REND_ERROR, "%s%s", why, more);
    return false;
}

static Link submit(Part vertex, Part fragment, bool simple) {
    const Part sources[] = {vertex, fragment};
    Link job = {.program = glCreateProgram()};
    for (int i = 0; i < 2; i++) {
        GLuint shader = glCreateShader(i ? GL_FRAGMENT_SHADER : GL_VERTEX_SHADER);
        const char *prefix = simple && i ? HEAD "#define REND_SIMPLE 1\n" : HEAD;
        glShaderSource(shader, 2, (const GLchar *[]){prefix, sources[i].bytes}, (GLint[]){-1, (GLint)sources[i].size});
        glCompileShader(shader);
        job.shaders[i] = shader;
        glAttachShader(job.program, shader);
        glDeleteShader(shader); // It goes along with the program.
    }
    glBindAttribLocation(job.program, 0, "aPlace");
    glBindAttribLocation(job.program, 1, "aStyle");
    glLinkProgram(job.program);
    return job;
}

static GLuint finish_link(Link job, char *error) {
    char log[REND_ERROR - 64] = "";
    const GLuint program = job.program;
    GLint fine = GL_FALSE;
    glGetProgramiv(program, GL_LINK_STATUS, &fine);
    if (fine) return program;
    // A successful link implies both shaders compiled. Avoid draining the
    // driver queue between vertex and fragment compilation on the hot path.
    for (int i = 0; i < 2 && !log[0]; i++) {
        glGetShaderiv(job.shaders[i], GL_COMPILE_STATUS, &fine);
        if (!fine) glGetShaderInfoLog(job.shaders[i], sizeof log, NULL, log);
    }
    if (!log[0]) glGetProgramInfoLog(program, sizeof log, NULL, log);
    glDeleteProgram(program);
    fail(error, "A shader does not compile. ", log);
    return 0;
}

static GLuint link_variant(Part vertex, Part fragment, bool simple, char *error) {
    return finish_link(submit(vertex, fragment, simple), error);
}

static GLuint new_texture(GLenum unit, GLint smaller) {
    GLuint made = 0;
    glGenTextures(1, &made);
    glActiveTexture(unit);
    glBindTexture(GL_TEXTURE_2D, made);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, smaller);
    return made;
}

#if defined(REND_BLOCKS) || defined(REND_ATLAS_BLOCKS)
// ES 3 guarantees ETC2. Desktop GL may emulate it in RGBA memory,
// so prefer BC3 and otherwise leave the original pixels alone.
unsigned quads_blocks(void) {
#ifdef REND_MOBILE
    return SDL_GL_ExtensionSupported("GL_KHR_texture_compression_astc_ldr") ? 3 : 2;
#else
    return SDL_GL_ExtensionSupported("GL_EXT_texture_compression_s3tc") ? 1 : 0;
#endif
}

static GLenum block_format(unsigned mode) {
    return mode == 3 ? 0x93B0 : mode == 2 ? 0x9278 : 0x83F3; // ASTC 4x4, ETC2 RGBA or BC3
}
#endif

#ifdef REND_ATLAS_BLOCKS
// The original packet is still the reference for simulations and updates.
// Read just a band at a time and discard the texture if either CRC fails.
static GLuint load_blocks(const char *folder, unsigned page, GLenum unit, Part png, unsigned levels) {
    const unsigned mode = quads_blocks();
    char name[REND_PATH];
    if (!folder || !mode || SDL_snprintf(name, sizeof name, "%sa%u.rgt", folder, page+1) >= REND_PATH) return 0;
    SDL_IOStream *in = SDL_IOFromFile(name, "rb");
    if (!in) return 0;
    GLuint made = 0;
    uint32_t header[6], checksum;
    uint8_t *band = NULL;
    if (SDL_ReadIO(in, header, sizeof header) != sizeof header || SDL_memcmp(header, "RGT1", 4) ||
        header[3] != mode || header[4] != levels+1 || header[5] != SDL_crc32(0, png.bytes, png.size)) goto done;
    const unsigned w = header[1], h = header[2];
    if (!w || !h || w > 4096 || h > 4096 || w%32 || h%32 ||
        SDL_GetIOSize(in) != 28 + (levels ? w*h/64*85 : w*h)) goto done;
    band = SDL_malloc(SDL_min(65536u, w*h));
    if (!band) goto done;
    uint32_t crc = SDL_crc32(0, header, sizeof header);
    made = new_texture(unit, levels ? GL_LINEAR_MIPMAP_LINEAR : GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAX_LEVEL, levels);
    glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
    const GLenum format = block_format(mode);
    for (unsigned i = 0; i <= levels; ++i) {
        const unsigned width = w>>i, height = h>>i;
        glCompressedTexImage2D(GL_TEXTURE_2D, i, format, width, height, 0, width*height, NULL);
        for (unsigned y = 0; y < height;) {
            unsigned rows = SDL_min(height-y, (65536 / width) & ~3u);
            unsigned bytes = rows*width;
            if (SDL_ReadIO(in, band, bytes) != bytes) goto reject;
            crc = SDL_crc32(crc, band, bytes);
            glCompressedTexSubImage2D(GL_TEXTURE_2D, i, 0, y, width, rows, format, bytes, band);
            y += rows;
        }
        if (glGetError() != GL_NO_ERROR) goto reject;
    }
    if (SDL_ReadU32LE(in, &checksum) && checksum == crc) goto done;
reject:
    glDeleteTextures(1, &made);
    made = 0;
done:
    SDL_free(band);
    SDL_CloseIO(in);
    return made;
}
#endif

static GLuint load_picture(GLenum unit, Part png, int levels, char *error) {
    SDL_Surface *decoded = SDL_LoadPNG_IO(SDL_IOFromConstMem(png.bytes, png.size), true);
    SDL_Surface *image = decoded ? SDL_ConvertSurface(decoded, SDL_PIXELFORMAT_RGBA32) : NULL;
    SDL_DestroySurface(decoded);
    GLuint made = 0;
    if (image) {
        // Rounded as a browser does. SDL_PremultiplySurfaceAlpha rounds down, which darkens a crowd of soft edges.
        uint8_t *bytes = image->pixels;
        for (int i = 0; i < image->pitch * image->h; i++)
            if (i % 4 != 3) bytes[i] = (uint8_t)((bytes[i] * bytes[i | 3] + 127) / 255);
        made = new_texture(unit, levels ? GL_LINEAR_MIPMAP_LINEAR : GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAX_LEVEL, levels);
        glPixelStorei(GL_UNPACK_ROW_LENGTH, image->pitch / 4);
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, image->w, image->h, 0, GL_RGBA, GL_UNSIGNED_BYTE, image->pixels);
        if (levels) glGenerateMipmap(GL_TEXTURE_2D);
        if (glGetError() != GL_NO_ERROR || !made) {
            glDeleteTextures(1, &made);
            made = 0;
            fail(error, "The graphics card refused a picture", "");
        }
    } else fail(error, "A picture does not decode. ", SDL_GetError());
    SDL_DestroySurface(image);
    return made;
}

#ifdef REND_REPEATS
enum { REPEATS = 13 }; // Their unit, behind the last page that such a game may have.

// A shader takes the numbers as they are, so no color is multiplied by its alpha. GL repeats a texture by itself.
static GLuint load_repeats(const QuadArt *packed, char *error) {
    GLuint made = 0;
    glGenTextures(1, &made);
    glActiveTexture(GL_TEXTURE0 + REPEATS);
    glBindTexture(GL_TEXTURE_2D_ARRAY, made);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MIN_FILTER, GL_LINEAR_MIPMAP_LINEAR);
    int side = 0;
    for (unsigned i = 0; i < packed->repeating; i++) {
        SDL_Surface *decoded = SDL_LoadPNG_IO(SDL_IOFromConstMem(packed->repeats[i].bytes, packed->repeats[i].size), true);
        SDL_Surface *image = decoded;
        if (decoded && decoded->format != SDL_PIXELFORMAT_RGBA32) {
            image = SDL_ConvertSurface(decoded, SDL_PIXELFORMAT_RGBA32);
            SDL_DestroySurface(decoded);
        }
        if (image && !i) {
            side = image->w;
            glTexImage3D(GL_TEXTURE_2D_ARRAY, 0, GL_RGBA8, side, side, (GLsizei)packed->repeating, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
        }
        const bool fits = image && image->w == side && image->h == side;
        if (fits) {
            glPixelStorei(GL_UNPACK_ROW_LENGTH, image->pitch / 4);
            glTexSubImage3D(GL_TEXTURE_2D_ARRAY, 0, 0, 0, (GLint)i, side, side, 1, GL_RGBA, GL_UNSIGNED_BYTE, image->pixels);
        }
        SDL_DestroySurface(image);
        if (!fits) {
            glDeleteTextures(1, &made);
            fail(error, "A picture that repeats does not decode. ", SDL_GetError());
            return 0;
        }
    }
    glGenerateMipmap(GL_TEXTURE_2D_ARRAY);
    if (glGetError() == GL_NO_ERROR) return made;
    glDeleteTextures(1, &made);
    fail(error, "The graphics card refused the pictures that repeat", "");
    return 0;
}
#endif

#ifdef REND_PIECES
enum { PIECES = 14 }; // Their unit. What lies beside them has the next one, the last that every card has.

// BC7, ASTC, BC4 and EAC by the numbers of blocks.blood.
static GLenum piece_format(uint32_t pack) { return pack == 4 ? 0x8E8C : pack == 3 ? 0x93B0 : pack == 5 ? 0x8DBB : 0x9270; }

void quads_pack(uint32_t pack[2]) {
#ifdef REND_MOBILE
    pack[0] = SDL_GL_ExtensionSupported("GL_KHR_texture_compression_astc_ldr") ? 3 : 0;
    pack[1] = 6;
#else
    pack[0] = SDL_GL_ExtensionSupported("GL_ARB_texture_compression_bptc") ? 4 : 0;
    pack[1] = 5;
#endif
}

bool quads_cells(Quads *q, unsigned side, unsigned cells, const uint32_t pack[2], bool beside) {
    while (glGetError() != GL_NO_ERROR) {}
    glGenTextures(beside ? 2 : 1, q->pieces);
    for (unsigned i = 0; i < (beside ? 2 : 1); i++) {
        q->pack[i] = pack[i];
        glActiveTexture(GL_TEXTURE0 + PIECES + i);
        glBindTexture(GL_TEXTURE_2D_ARRAY, q->pieces[i]);
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MAX_LEVEL, 0);
#ifdef REND_MOBILE // Some phones find room for other textures only when they are drawn, too late to ask for less.
        glTexStorage3D(GL_TEXTURE_2D_ARRAY, 1, pack[i] ? piece_format(pack[i]) : i ? GL_R8 : GL_RGBA8, (GLsizei)side, (GLsizei)side, (GLsizei)cells);
#else
        if (pack[i]) {
            const GLsizei bytes = (GLsizei)(side * side / (i ? 2 : 1) * cells);
            glCompressedTexImage3D(GL_TEXTURE_2D_ARRAY, 0, piece_format(pack[i]), (GLsizei)side, (GLsizei)side, (GLsizei)cells, 0, bytes, NULL);
        } else glTexImage3D(GL_TEXTURE_2D_ARRAY, 0, i ? GL_R8 : GL_RGBA8, (GLsizei)side, (GLsizei)side, (GLsizei)cells, 0, i ? GL_RED : GL_RGBA, GL_UNSIGNED_BYTE, NULL);
#endif
    }
    if (glGetError() == GL_NO_ERROR) return true;
    glDeleteTextures(2, q->pieces);
    q->pieces[0] = q->pieces[1] = 0;
    return false;
}

void quads_piece(Quads *q, bool beside, unsigned cell, unsigned y, unsigned width, unsigned rows, const void *data) {
    const uint32_t pack = q->pack[beside];
    glActiveTexture(GL_TEXTURE0 + PIECES + beside);
    glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
    if (pack) {
        glCompressedTexSubImage3D(GL_TEXTURE_2D_ARRAY, 0, 0, (GLint)y, (GLint)cell, (GLsizei)width, (GLsizei)rows, 1, piece_format(pack),
                                  (GLsizei)(width * rows / (beside ? 2 : 1)), data);
        return;
    }
    if (beside) glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexSubImage3D(GL_TEXTURE_2D_ARRAY, 0, 0, (GLint)y, (GLint)cell, (GLsizei)width, (GLsizei)rows, 1, beside ? GL_RED : GL_RGBA, GL_UNSIGNED_BYTE, data);
    if (beside) glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
}
#endif

#ifdef REND_LIBRARY
enum { LIBRARY = 12, COPIES = 4 }; // Its unit, in front of the pictures that repeat.

// BC7, ASTC, BC3 and ETC2 by the numbers of blocks.blood. A texel takes one byte in each.
static GLenum library_format(uint32_t pack) { return pack == 4 ? 0x8E8C : pack == 3 ? 0x93B0 : pack == 1 ? 0x83F3 : 0x9278; }

// A driver may name blocks that it refuses, or lose without a word all that are not sent from the top of a layer. So one goes below
// the top of a small array and comes back through a shader. These bytes are white in every kind.
static bool library_keeps(uint32_t pack) {
    static const char place[] = "void main() { gl_Position = vec4(0.0, 0.0, 0.0, 1.0); gl_PointSize = 1.0; }";
    static const char color[] = "uniform highp sampler2DArray uTrial; out vec4 color; void main() { color = texelFetch(uTrial, ivec3(33, 33, 2), 0); }";
    uint8_t white[16], pixel[4] = {0};
    char error[REND_ERROR];
    GLint shown;
    GLuint trial, room, target, array;
    memset(white, 255, sizeof white);
    white[0] = 252;
    white[1] = 253;
    while (glGetError() != GL_NO_ERROR) {}
    glGetIntegerv(GL_FRAMEBUFFER_BINDING, &shown);
    glGenTextures(1, &trial);
    glActiveTexture(GL_TEXTURE0 + LIBRARY);
    glBindTexture(GL_TEXTURE_2D_ARRAY, trial);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MAX_LEVEL, 0);
#ifdef REND_MOBILE
    glTexStorage3D(GL_TEXTURE_2D_ARRAY, 1, library_format(pack), 64, 64, 4);
#else
    glCompressedTexImage3D(GL_TEXTURE_2D_ARRAY, 0, library_format(pack), 64, 64, 4, 0, 64 * 64 * 4, NULL);
#endif
    glCompressedTexSubImage3D(GL_TEXTURE_2D_ARRAY, 0, 32, 32, 2, 4, 4, 1, library_format(pack), sizeof white, white);
    const GLuint program = glGetError() == GL_NO_ERROR ? link_variant((Part){place, sizeof place - 1}, (Part){color, sizeof color - 1}, false, error) : 0;
    if (program) {
        glUseProgram(program);
        glUniform1i(glGetUniformLocation(program, "uTrial"), LIBRARY);
        room = new_texture(GL_TEXTURE0, GL_NEAREST);
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, 1, 1, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
        glGenFramebuffers(1, &target);
        glBindFramebuffer(GL_FRAMEBUFFER, target);
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, room, 0);
        glGenVertexArrays(1, &array);
        glBindVertexArray(array);
        glViewport(0, 0, 1, 1);
        glDrawArrays(GL_POINTS, 0, 1);
        glReadPixels(0, 0, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, pixel);
        glBindFramebuffer(GL_FRAMEBUFFER, (GLuint)shown);
        glDeleteVertexArrays(1, &array);
        glDeleteFramebuffers(1, &target);
        glDeleteTextures(1, &room);
        glDeleteProgram(program);
    }
    glDeleteTextures(1, &trial);
    return pixel[1] && pixel[3];
}

uint32_t quads_library_pack(void) {
#ifdef REND_MOBILE
    const uint32_t pack = SDL_GL_ExtensionSupported("GL_KHR_texture_compression_astc_ldr") ? 3 : 2;
#else
    const uint32_t pack = SDL_GL_ExtensionSupported("GL_ARB_texture_compression_bptc") ? 4 : SDL_GL_ExtensionSupported("GL_EXT_texture_compression_s3tc") ? 1 : 0;
#endif
    return pack && library_keeps(pack) ? pack : 0;
}

bool quads_library(Quads *q, unsigned wide, unsigned high, unsigned layers, uint32_t pack) {
    while (glGetError() != GL_NO_ERROR) {}
    q->library_pack = pack;
    glGenTextures(1, &q->library);
    glActiveTexture(GL_TEXTURE0 + LIBRARY);
    glBindTexture(GL_TEXTURE_2D_ARRAY, q->library);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MIN_FILTER, GL_LINEAR_MIPMAP_LINEAR);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MAX_LEVEL, COPIES - 1);
#ifdef REND_MOBILE // As for the pieces, all of it is there now or never.
    glTexStorage3D(GL_TEXTURE_2D_ARRAY, COPIES, pack ? library_format(pack) : GL_RGBA8, (GLsizei)wide, (GLsizei)high, (GLsizei)layers);
#else
    for (int k = 0; k < COPIES; k++) {
        const GLsizei w = (GLsizei)(wide >> k), h = (GLsizei)(high >> k);
        if (pack) glCompressedTexImage3D(GL_TEXTURE_2D_ARRAY, k, library_format(pack), w, h, (GLsizei)layers, 0, w * h * (GLsizei)layers, NULL);
        else glTexImage3D(GL_TEXTURE_2D_ARRAY, k, GL_RGBA8, w, h, (GLsizei)layers, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    }
#endif
    if (glGetError() == GL_NO_ERROR) return true;
    glDeleteTextures(1, &q->library);
    q->library = 0;
    return false;
}

void quads_library_part(Quads *q, unsigned level, unsigned x, unsigned y, unsigned layer, unsigned width, unsigned rows, const void *data) {
    const GLenum pack = q->library_pack ? library_format(q->library_pack) : 0;
    glActiveTexture(GL_TEXTURE0 + LIBRARY);
    glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
    if (pack) glCompressedTexSubImage3D(GL_TEXTURE_2D_ARRAY, (GLint)level, (GLint)x, (GLint)y, (GLint)layer, (GLsizei)width, (GLsizei)rows, 1, pack, (GLsizei)(width * rows), data);
    else glTexSubImage3D(GL_TEXTURE_2D_ARRAY, (GLint)level, (GLint)x, (GLint)y, (GLint)layer, (GLsizei)width, (GLsizei)rows, 1, GL_RGBA, GL_UNSIGNED_BYTE, data);
}
#endif

static GLuint link_program(Part vertex, Part fragment, char *error) {
    return link_variant(vertex, fragment, false, error);
}

static void use_program(Quads *q, GLuint program) {
    glUseProgram(program);
    if (q->program) glDeleteProgram(q->program);
    q->program = program;
    q->stage = glGetUniformLocation(program, "uStage");
    q->screen = glGetUniformLocation(program, "uScreen");
    q->time = glGetUniformLocation(program, "uTime");
    glUniform1i(glGetUniformLocation(program, "uBack"), 1);
#ifdef REND_REPEATS
    glUniform1i(glGetUniformLocation(program, "uRepeats"), REPEATS);
#endif
#ifdef REND_PIECES
    glUniform1i(glGetUniformLocation(program, "uPieces"), PIECES);
    glUniform1i(glGetUniformLocation(program, "uBeside"), PIECES + 1);
#endif
#ifdef REND_LIBRARY
    glUniform1i(glGetUniformLocation(program, "uLibrary"), LIBRARY);
#endif
    for (unsigned i = 0; i < q->pages; i++) {
        char name[24] = "uAtlas";
        if (i) snprintf(name, sizeof name, "uPage%u", i);
        glUniform1i(glGetUniformLocation(program, name), i ? (GLint)i + 2 : 0);
    }
}

#if defined(REND_STREAM) && defined(REND_BAKED)
void quads_hint(Quads *q, bool simple) {
    q->hint = simple;
}

#ifdef REND_OPENING
bool quads_first(const Quads *q) { return !q->program && !q->pending.program; }

bool quads_clear(const uint32_t *plan, unsigned count, StageRect view, int width, int height) {
    if (!count || count > CLEAR_WORDS / 5) return false;
    // Nothing crosses the VM boundary unchecked, including an updated
    // module's final command. Keep GL state untouched on any refusal.
    for (unsigned i = 0; i < count; i++) {
        const uint32_t *p = plan + 5 * i;
        if (p[0] >= p[2] || p[2] > (unsigned)view.w || p[1] >= p[3] ||
            p[3] > (unsigned)view.h || (p[4] & 255) != 255) return false;
    }
    // The first command may cover the entire framebuffer by itself.
    const unsigned scissor_from = !view.x && !view.y && !plan[0] && !plan[1] &&
                                  plan[2] == (unsigned)width && plan[3] == (unsigned)height ? 1 : 0;
    if (!scissor_from) {
        glClearColor(0, 0, 0, 1);
        glClear(GL_COLOR_BUFFER_BIT);
    }
    for (unsigned i = 0; i < count; i++) {
        const uint32_t *p = plan + 5 * i;
        if (i == scissor_from) glEnable(GL_SCISSOR_TEST);
        if (i >= scissor_from) glScissor(view.x + (int)p[0], height - view.y - (int)p[3],
                                         (int)(p[2] - p[0]), (int)(p[3] - p[1]));
        const uint32_t color = p[4];
        glClearColor((color >> 24) / 255.f, ((color >> 16) & 255) / 255.f, ((color >> 8) & 255) / 255.f, 1);
        glClear(GL_COLOR_BUFFER_BIT);
    }
    if (count > scissor_from) glDisable(GL_SCISSOR_TEST);
    return true;
}

static void cancel_link(Quads *q) {
    glDeleteProgram(q->pending.program);
    q->pending.program = 0;
    q->polling = false;
}

bool quads_submit(Quads *q, const uint32_t *art, uint32_t words, bool simple, char *error) {
    if (q->program && (!q->simple || simple)) return true;
    if (q->pending.program) {
        if (!q->compact || simple) return true;
        // The first demand already needs effects. Don't install a
        // superseded compact shader or carry any of its sampler bindings.
        cancel_link(q);
    }
    QuadArt packed;
    if (!quad_art(art, words, &packed)) return fail(error, "Invalid artwork for quads", "");
    q->compact = simple;
    q->pending = submit(packed.parts[VERTEX], packed.parts[FRAGMENT], simple);
    if (!q->pending.program) return fail(error, "Cannot create the quad program", "");
    q->polling = q->parallel;
    glFlush();
    return true;
}

bool quads_waiting(Quads *q) {
    if (!q->polling) return false;
    // GL_COMPLETION_STATUS_KHR and _ARB are the same token. Older SDKs
    // need not define either. No link status or uniform queries here.
    GLint done = GL_TRUE;
    glGetProgramiv(q->pending.program, 0x91B1, &done);
    if (done) q->polling = false;
    return q->polling;
}
#endif

static bool select_program(Quads *q, const uint32_t *art, uint32_t words, bool simple, char *error) {
    // The VM may move its artwork. Borrow it only during the link.
    QuadArt packed;
    if (!quad_art(art, words, &packed)) return fail(error, "Invalid artwork for quads", "");
    const Part *parts = packed.parts;
    GLuint program;
#ifdef REND_OPENING
    // A synchronous caller can demand effects after submitting a compact
    // opening, too. Never install that compact program for this list.
    if (q->pending.program && q->compact && !simple) cancel_link(q);
    if (q->pending.program) {
        simple = q->compact;
        program = finish_link(q->pending, error);
        q->pending.program = 0;
        q->polling = false;
    } else
#endif
    program = link_variant(parts[VERTEX], parts[FRAGMENT], simple, error);
    if (!program && simple) {
        simple = false;
        error[0] = 0;
        program = link_program(parts[VERTEX], parts[FRAGMENT], error);
    }
    if (!program) return false;
    use_program(q, program);
    q->simple = simple;
    for (unsigned i = q->pages; i < q->pages + q->places; i++) {
        char name[24];
        snprintf(name, sizeof name, "uPage%u", i);
        glUniform1i(glGetUniformLocation(program, name), (GLint)i + 2);
        // During refinement the sampled texture may still be the old one.
        unsigned base = q->published[i];
        snprintf(name, sizeof name, "uMip%u", i);
        glUniform2f(glGetUniformLocation(program, name), (1u << base) - 1, base);
    }
    return true;
}
#endif

static bool prepare_cover(Quads *q, char *error) {
    // The light covers the whole picture. 0.5 in it leaves a color alone and 1 doubles it.
    static const char cover[] = "out vec2 vAt; void main() { vAt = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); "
        "gl_Position = vec4(vAt * 2.0 - 1.0, 0.0, 1.0); }";
    static const char lay[] = "uniform sampler2D uLight; in vec2 vAt; out vec4 oColor; "
        "void main() { oColor = vec4(textureLod(uLight, vAt, 0.0).rgb, 1.0); }";
    q->cover = link_program((Part){cover, sizeof cover - 1}, (Part){lay, sizeof lay - 1}, error);
    if (!q->cover) return false;
    glUseProgram(q->cover);
    glUniform1i(glGetUniformLocation(q->cover, "uLight"), 2);
    return true;
}

static bool prepare(Quads *q, const uint32_t *art, uint32_t words, const char *folder, char *error) {
#ifndef REND_ATLAS_BLOCKS
    (void)folder;
#endif
    QuadArt packed;
    if (!quad_art(art, words, &packed)) return fail(error, "Invalid artwork for quads", "");
    q->strips = packed.strips;
    const Part *parts = packed.parts;
    GLint limit = 0;
    glGetIntegerv(GL_MAX_TEXTURE_SIZE, &limit);
    for (unsigned i = 1; i < packed.rooms; ++i) {
        const Part image = packed.backgrounds[i];
        SDL_Surface *page = SDL_LoadPNG_IO(SDL_IOFromConstMem(image.bytes, image.size), true);
        if (!page) return fail(error, "Could not decode a background page. ", SDL_GetError());
        const bool fits = page->w <= limit && page->h <= limit;
        SDL_DestroySurface(page);
        if (!fits) return fail(error, "A background page is too large for the graphics card", "");
    }
    q->pages = packed.count;
    glGetIntegerv(GL_FRAMEBUFFER_BINDING, &q->shown);
#ifdef REND_QUAD_STENCIL
    GLint bits = 0;
    glGetIntegerv(GL_STENCIL_BITS, &bits);
    q->stencil = bits > 0;
#endif
    bool deferred = false;
#if defined(REND_STREAM) && defined(REND_BAKED)
    static const char marker[] = "#define REND_VARIANTS 1\n";
    deferred = parts[FRAGMENT].size >= sizeof marker - 1 &&
               !memcmp(parts[FRAGMENT].bytes, marker, sizeof marker - 1);
#ifdef REND_OPENING
    if (deferred) q->parallel = SDL_GL_ExtensionSupported("GL_KHR_parallel_shader_compile") ||
                                SDL_GL_ExtensionSupported("GL_ARB_parallel_shader_compile");
#endif
#endif
    if (!deferred) {
        GLuint program = link_program(parts[VERTEX], parts[FRAGMENT], error);
        if (!program) return false;
        use_program(q, program);
    }
    q->back = load_picture(GL_TEXTURE1, packed.backgrounds[0], 0, error);
    if (!q->back) return false;
#ifdef REND_REPEATS
    q->repeats = load_repeats(&packed, error);
    if (!q->repeats) return false;
#endif
    for (unsigned i = 0; i < q->pages; i++) {
        const unsigned unit = i ? i + 2 : 0;
        const unsigned levels = packed.sharp ? 0 : LEVELS;
#ifdef REND_ATLAS_BLOCKS
        q->atlas[i] = load_blocks(folder, i, GL_TEXTURE0 + unit, packed.pages[i], levels);
#endif
        if (!q->atlas[i]) q->atlas[i] = load_picture(GL_TEXTURE0 + unit, packed.pages[i], levels, error);
        if (!q->atlas[i]) return false;
    }
    const bool clips = !deferred && glGetUniformBlockIndex(q->program, "Clips") != GL_INVALID_INDEX;
    for (int i = 0; i < FRAMES; i++) {
        if (clips) {
            glGenBuffers(1, &q->lists[i].clips);
            glBindBuffer(GL_UNIFORM_BUFFER, q->lists[i].clips);
            glBufferData(GL_UNIFORM_BUFFER, 255 * 16, NULL, GL_DYNAMIC_DRAW);
        }
        glGenVertexArrays(1, &q->lists[i].array);
        glGenBuffers(1, &q->lists[i].buffer);
        glBindVertexArray(q->lists[i].array);
        // A clear can replace the only lit quad. The cover then draws first,
        // and every enabled attribute must already point to a buffer.
        glBindBuffer(GL_ARRAY_BUFFER, q->lists[i].buffer);
        for (GLuint at = 0; at < 2; at++) {
            glVertexAttribIPointer(at, 4, GL_UNSIGNED_INT, BYTES, (const void *)(uintptr_t)(at * (BYTES / 2)));
            glEnableVertexAttribArray(at);
            glVertexAttribDivisor(at, 1);
        }
    }
    glDisable(GL_DITHER);
    glEnable(GL_BLEND);
    return glGetError() == GL_NO_ERROR || fail(error, "The graphics card refused the artwork", "");
}

Quads *quads_open(const uint32_t *art, uint32_t words, const char *folder, char *error) {
#if defined(_WIN32) && !defined(REND_MOBILE)
    const char *missing = load_gl();
    if (missing) {
        fail(error, "The OpenGL driver has no ", missing);
        return NULL;
    }
#endif
    Quads *q = calloc(1, sizeof *q);
    if (!q) fail(error, "Out of memory for the renderer", "");
    else if (!prepare(q, art, words, folder, error)) {
        quads_close(q);
        q = NULL;
    }
    return q;
}

#ifdef REND_STREAM
bool quads_places(Quads *q, unsigned first, unsigned count, char *error) {
    if (first != q->pages || count > MAX_PAGES - first) return fail(error, "Wrong number of picture places", "");
#ifdef REND_BAKED
    q->places = count;
#endif
    if (q->program) glUseProgram(q->program);
    const uint32_t clear = 0;
    q->blank = new_texture(GL_TEXTURE0 + first + 2, GL_LINEAR);
    glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, 1, 1, 0, GL_RGBA, GL_UNSIGNED_BYTE, &clear);
    for (unsigned i = first; i < first + count; i++) {
        char name[24];
        snprintf(name, sizeof name, "uPage%u", i);
        if (q->program) glUniform1i(glGetUniformLocation(q->program, name), (GLint)i + 2);
        quads_drop(q, i);
    }
    return (q->blank && glGetError() == GL_NO_ERROR) || fail(error, "Cannot bind picture places", "");
}

#ifdef REND_BAKED
void quads_rebase(Quads *q, unsigned page, unsigned base, unsigned until) {
    if (q->staging[page]) glDeleteTextures(1, &q->atlas[page]);
    else q->previous[page] = q->atlas[page];
    q->atlas[page] = 0;
    q->staging[page] = true;
    q->base[page] = base;
    q->until[page] = (uint8_t)until;
}

bool quads_replacing(const Quads *q, unsigned page) { return q->staging[page]; }

// Forget an unfinished replacement. What is on screen stays.
void quads_undo(Quads *q, unsigned page) {
    if (!q->staging[page]) return;
    glDeleteTextures(1, &q->atlas[page]);
    q->atlas[page] = q->previous[page];
    q->previous[page] = 0;
    q->base[page] = q->published[page];
    q->staging[page] = false;
}

static void publish_base(Quads *q, unsigned page) {
    char name[24];
    snprintf(name, sizeof name, "uMip%u", page);
    q->published[page] = (uint8_t)q->base[page];
    if (q->program) {
        glUseProgram(q->program);
        glUniform2f(glGetUniformLocation(q->program, name), (1u << q->base[page])-1, q->base[page]);
    }
    glDeleteTextures(1, &q->previous[page]);
    q->previous[page] = 0;
    q->staging[page] = false;
}
#endif

#ifdef REND_BAKED
void quads_park(Quads *q, unsigned page, unsigned spare) {
    quads_undo(q, page);
    q->parked[spare] = q->atlas[page];
    q->atlas[page] = 0;
    quads_drop(q, page);
}

void quads_unpark(Quads *q, unsigned page, unsigned spare, unsigned base) {
    q->atlas[page] = q->parked[spare];
    q->parked[spare] = 0;
    glActiveTexture(GL_TEXTURE0 + page + 2);
    glBindTexture(GL_TEXTURE_2D, q->atlas[page]);
    q->base[page] = base;
    publish_base(q, page);
}

void quads_discard(Quads *q, unsigned spare) {
    glDeleteTextures(1, &q->parked[spare]);
    q->parked[spare] = 0;
}
#endif

void quads_drop(Quads *q, unsigned page) {
#ifdef REND_BAKED
    if (q->base[page] || q->staging[page]) {
        q->base[page] = 0;
        publish_base(q, page);
    }
#endif
    glActiveTexture(GL_TEXTURE0 + page + 2);
    glBindTexture(GL_TEXTURE_2D, q->blank);
    glDeleteTextures(1, &q->atlas[page]);
    q->atlas[page] = 0;
}

bool quads_strip(Quads *q, unsigned page, unsigned channels, unsigned width, unsigned height,
                 unsigned compression, unsigned level, unsigned y, unsigned rows, const void *pixels, bool visible, int lod, char *error) {
    const GLenum unit = GL_TEXTURE0 + page + 2;
    GLenum format = channels == 1 ? GL_RED : GL_RGBA;
    unsigned count = channels;
#ifdef REND_BAKED
    unsigned base = q->base[page];
    count -= base;
    width >>= base;
    height >>= base;
    level -= base;
    if (lod >= 0) lod -= (int)base;
#endif
#ifdef REND_BLOCKS
    const GLenum compressed = block_format(compression);
#else
    (void)compression;
#endif
    glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
    if (!q->atlas[page]) {
        q->atlas[page] = new_texture(unit, channels == 1 ? GL_LINEAR : GL_LINEAR_MIPMAP_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAX_LEVEL, (GLint)count - 1);
        for (unsigned i = 0; i < count; ++i) {
#ifdef REND_BLOCKS
            if (compression) {
                glCompressedTexImage2D(GL_TEXTURE_2D, i, compressed, width >> i, height >> i, 0,
                                       (width >> i) * (height >> i), NULL);
                continue;
            }
#endif
            glTexImage2D(GL_TEXTURE_2D, (GLint)i, channels == 1 ? GL_R8 : GL_RGBA8,
                         width >> i, height >> i, 0, format, GL_UNSIGNED_BYTE, NULL);
        }
    } else {
        glActiveTexture(unit);
        glBindTexture(GL_TEXTURE_2D, q->atlas[page]);
    }
#ifdef REND_BLOCKS
    if (compression) {
        glCompressedTexSubImage2D(GL_TEXTURE_2D, level, 0, y, width >> level, rows, compressed,
                                  (width >> level) * rows, pixels);
    } else
#endif
    glTexSubImage2D(GL_TEXTURE_2D, level, 0, y, width >> level, rows, format, GL_UNSIGNED_BYTE, pixels);
    // MIN_LOD is relative to the physical base. Publish only complete previews.
#ifdef REND_BAKED
    if (lod >= 0) glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_LOD, lod);
    if (q->staging[page]) {
        if (lod >= 0 && (unsigned)lod + base <= q->until[page]) publish_base(q, page);
        else {
            glBindTexture(GL_TEXTURE_2D, q->previous[page] ? q->previous[page] : q->blank);
            visible = true;
        }
    }
#else
    (void)lod;
#endif
    if (!visible) glBindTexture(GL_TEXTURE_2D, q->blank);
    return (q->atlas[page] && glGetError() == GL_NO_ERROR) || fail(error, "The graphics card refused a picture strip", "");
}
#endif

static void draw_quads(uint32_t from, uint32_t count, bool glows) {
    if (!count) return;
    const uintptr_t at = (uintptr_t)from * BYTES;
    glVertexAttribIPointer(0, 4, GL_UNSIGNED_INT, BYTES, (const void *)at);
    glVertexAttribIPointer(1, 4, GL_UNSIGNED_INT, BYTES, (const void *)(at + BYTES / 2));
    glDrawArraysInstanced(GL_TRIANGLE_STRIP, glows ? 4 : 0, glows ? 8 : 4, (GLsizei)count);
}

// 0x80 leaves a color alone, which is half of what the light can hold.
static float half_light(uint32_t channel) { return channel <= 128 ? channel / 256.0f : 0.5f + (channel - 128) / 254.0f; }

// The dark is drawn first, into a small picture of its own.
static void shine(Quads *q, uint32_t from, uint32_t count, uint32_t dusk, StageRect view) {
    // A picture that is no whole number of these pixels stretches them a little.
    const int across = (view.w + COARSE - 1) / COARSE, down = (view.h + COARSE - 1) / COARSE;
    if (q->across != across || q->down != down) {
        glDeleteTextures(1, &q->light);
        if (!q->target) glGenFramebuffers(1, &q->target);
        q->light = new_texture(GL_TEXTURE2, GL_LINEAR);
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB10_A2, across, down, 0, GL_RGBA, GL_UNSIGNED_INT_2_10_10_10_REV, NULL);
        glBindFramebuffer(GL_FRAMEBUFFER, q->target);
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, q->light, 0);
        q->across = across;
        q->down = down;
    }
    glBindFramebuffer(GL_FRAMEBUFFER, q->target);
    glViewport(0, 0, across, down);
    glClearColor(half_light(dusk >> 24), half_light(dusk >> 16 & 255), half_light(dusk >> 8 & 255), 1);
    glClear(GL_COLOR_BUFFER_BIT);
    glUniform2f(q->screen, (float)across, (float)down);
    glBlendColor(0.5f, 0.5f, 0.5f, 0.5f);
    glBlendFunc(GL_CONSTANT_COLOR, GL_ONE);
    draw_quads(from, count, false);
    glBindFramebuffer(GL_FRAMEBUFFER, (GLuint)q->shown);
}

bool quads_draw(Quads *q, const uint32_t *art, uint32_t art_words, const uint32_t *list, uint32_t words, int width, int height, char *error) {
    if (words < FIRST) return fail(error, "The game drew no valid picture", "");
    const uint32_t count = list[COUNT], lights = list[LIGHTS], w = list[WIDTH], h = list[HEIGHT];
    const uint64_t all = (uint64_t)count + lights;
    if (list[0] != SCHEMA || FIRST + all * WORDS > words || !w || !h || w > STAGE_MAX || h > STAGE_MAX)
        return fail(error, "The game drew no valid picture", "");
    const uint32_t boxes = list[BOXES];
    if (boxes > 255 || FIRST + all * WORDS + 4 * boxes > words || (boxes && !q->lists[0].clips))
        return fail(error, "Check the clip boxes and enable presentation.clips.", "");
#if defined(REND_STREAM) && defined(REND_BAKED)
    const bool simple = q->hint;
    q->hint = false;
    if ((!q->program || (q->simple && !simple)) &&
        !select_program(q, art, art_words, simple, error)) return false;
#endif
    const uint32_t background = list[17] & 0xffff;
    if (background != q->background) {
        QuadArt packed;
        if (!quad_art(art, art_words, &packed) || background >= packed.rooms) return fail(error, "Missing background page", "");
        GLuint next = load_picture(GL_TEXTURE1, packed.backgrounds[background], 0, error);
        if (!next) {
            // Uploading a new page also binds it. Keep the previous room usable after a failed upload.
            glActiveTexture(GL_TEXTURE1);
            glBindTexture(GL_TEXTURE_2D, q->back);
            return false;
        }
        glDeleteTextures(1, &q->back);
        q->back = next;
        q->background = background;
    }
    const StageRect view = stage_viewport((StagePoint){(int)w, (int)h}, width, height);
    q->turn = (q->turn + 1) % FRAMES;
    glBindVertexArray(q->lists[q->turn].array);
    glBindBuffer(GL_ARRAY_BUFFER, q->lists[q->turn].buffer);
    if (q->lists[q->turn].room < all) {
        q->lists[q->turn].room = SDL_max(256, all + all / 2); // A crowd that grows does not ask for more memory every time.
        glBufferData(GL_ARRAY_BUFFER, (GLsizeiptr)(q->lists[q->turn].room * BYTES), NULL, GL_DYNAMIC_DRAW);
    }
    if (all) glBufferSubData(GL_ARRAY_BUFFER, 0, (GLsizeiptr)(all * BYTES), list + FIRST);
    if (q->lists[q->turn].clips) {
        glBindBufferBase(GL_UNIFORM_BUFFER, 0, q->lists[q->turn].clips);
        if (boxes) glBufferSubData(GL_UNIFORM_BUFFER, 0, boxes * 16, list + FIRST + all * WORDS);
    }

    glUseProgram(q->program);
    glUniform2f(q->stage, (float)w, (float)h);
    glUniform1f(q->time, (float)(list[CLOCK] / 60.0));
    const uint32_t dusk = list[DUSK], lit = dusk ? SDL_min(list[LIT], count) : 0;
    if (lit) shine(q, count, lights, dusk, view);
    glUniform2f(q->screen, (float)view.w, (float)view.h);
    glViewport(view.x, height - view.y - view.h, view.w, view.h);
    glBlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
    // glClear also touches the bars outside the viewport. Keep those black.
    const uint32_t fill = count && view.w == width && view.h == height ? quad_stage_fill(list + FIRST, w, h) : 0;
    const uint32_t start = fill ? 1 : 0;
    const bool glows = q->strips && quad_glows(list + FIRST, count, w, h, view.w, view.h);
    glClearColor((fill >> 24) / 255.0f, (fill >> 16 & 255) / 255.0f, (fill >> 8 & 255) / 255.0f, 1);
#ifdef REND_QUAD_STENCIL
    uint32_t begin, end;
    if (q->stencil && !lit && q->strips && count >= QUAD_MASK_AT &&
        quad_crowd(list + FIRST, count, w, h, view.w, glows) && quad_panels(list + FIRST, count, w, h, &begin, &end)) {
        // Paint the opaque run once, marking just the samples it covers.
        // Earlier glows keep their order outside that mask. Later effects see the whole stage.
        glClear(GL_COLOR_BUFFER_BIT | GL_STENCIL_BUFFER_BIT);
        glEnable(GL_STENCIL_TEST);
        glStencilFunc(GL_ALWAYS, 1, 1);
        glStencilOp(GL_KEEP, GL_KEEP, GL_REPLACE);
        draw_quads(begin, end - begin, glows);
        glStencilFunc(GL_NOTEQUAL, 1, 1);
        glStencilOp(GL_KEEP, GL_KEEP, GL_KEEP);
        draw_quads(start, begin - start, glows);
        glDisable(GL_STENCIL_TEST);
        draw_quads(end, count - end, glows);
        // Drop the temporary mask before a tile-based GPU writes it to memory.
        const GLenum mask = q->shown ? GL_STENCIL_ATTACHMENT : GL_STENCIL;
        glInvalidateFramebuffer(GL_FRAMEBUFFER, 1, &mask);
        return true;
    }
#endif
    glClear(GL_COLOR_BUFFER_BIT);
    if (lit) {
        draw_quads(start, lit - start, glows);
        if (!q->cover && !prepare_cover(q, error)) return false;
        glUseProgram(q->cover);
        glBlendFunc(GL_DST_COLOR, GL_SRC_COLOR); // Twice the color times the light.
        glDrawArrays(GL_TRIANGLES, 0, 3);
        glUseProgram(q->program);
        glBlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
    }
    const uint32_t from = lit ? lit : start;
    draw_quads(from, count - from, glows);
    return true;
}

void quads_close(Quads *q) {
    if (!q) return;
    for (int i = 0; i < FRAMES; i++) {
        glDeleteVertexArrays(1, &q->lists[i].array);
        glDeleteBuffers(1, &q->lists[i].buffer);
        glDeleteBuffers(1, &q->lists[i].clips);
    }
#ifdef REND_STREAM
    glDeleteTextures(1, &q->blank);
    glDeleteTextures(MAX_PAGES, q->atlas);
#ifdef REND_BAKED
    glDeleteTextures(MAX_PAGES, q->previous);
    glDeleteTextures(PARKED, q->parked);
#endif
#else
    glDeleteTextures((GLsizei)q->pages, q->atlas);
#endif
    glDeleteTextures(2, (GLuint[]){q->back, q->light});
#ifdef REND_REPEATS
    glDeleteTextures(1, &q->repeats);
#endif
#ifdef REND_PIECES
    glDeleteTextures(2, q->pieces);
#endif
#ifdef REND_LIBRARY
    glDeleteTextures(1, &q->library);
#endif
    glDeleteFramebuffers(1, &q->target);
#ifdef REND_OPENING
    if (q->pending.program) cancel_link(q);
#endif
    if (q->program) glDeleteProgram(q->program);
    if (q->cover) glDeleteProgram(q->cover);
    free(q);
}

// After a context reset there are no GL objects to delete. A new context may even reuse the names.
void quads_forget(Quads *q) { free(q); }
