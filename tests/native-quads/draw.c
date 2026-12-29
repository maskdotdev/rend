// Draws lists of rend.Canvas with platform/desktop/quads.c in a hidden window and writes each picture as RGBA from the
// top left. quads ART TIMES [LIST WIDTH HEIGHT OUT]... With TIMES above 0 it also times that many pictures of the first.
#include "quads.h"
#ifdef REND_QUAD_STENCIL
#define GL_GLEXT_PROTOTYPES
#endif
#include <SDL3/SDL_opengl.h>
#include <stdio.h>
#include <stdlib.h>

static _Noreturn void stop(const char *why) {
    fprintf(stderr, "%s\n", why);
    exit(1);
}

static uint32_t *load(const char *path, uint32_t *words) {
    size_t bytes = 0;
    void *data = SDL_LoadFile(path, &bytes);
    if (!data) stop(SDL_GetError());
    *words = (uint32_t)(bytes / 4);
    return data;
}

static int by_size(const void *a, const void *b) {
    const double x = *(const double *)a, y = *(const double *)b;
    return (x > y) - (x < y);
}

// In stencil tests the first letter selects a buffer layout. Each subsequent
// digit says whether the corresponding picture should use the mask.
static const char *masks;
#ifdef REND_QUAD_STENCIL
static GLenum attachment, format;
#endif

static void resize_screen(int width, int height) {
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, width, height, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
#ifdef REND_QUAD_STENCIL
    if (masks) glRenderbufferStorage(GL_RENDERBUFFER, format, width, height);
#endif
}

// A framebuffer of its own takes any size, whatever the desktop does to the window.
static void open_screen(void) {
    PFNGLGENFRAMEBUFFERSPROC generate = (PFNGLGENFRAMEBUFFERSPROC)SDL_GL_GetProcAddress("glGenFramebuffers");
    PFNGLBINDFRAMEBUFFERPROC bind = (PFNGLBINDFRAMEBUFFERPROC)SDL_GL_GetProcAddress("glBindFramebuffer");
    PFNGLFRAMEBUFFERTEXTURE2DPROC attach = (PFNGLFRAMEBUFFERTEXTURE2DPROC)SDL_GL_GetProcAddress("glFramebufferTexture2D");
    GLuint target, color;
    glGenTextures(1, &color);
    glBindTexture(GL_TEXTURE_2D, color);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    generate(1, &target);
    bind(GL_FRAMEBUFFER, target);
    attach(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, color, 0);
#ifdef REND_QUAD_STENCIL
    if (masks) {
        GLuint stencil;
        glGenRenderbuffers(1, &stencil);
        glBindRenderbuffer(GL_RENDERBUFFER, stencil);
        glFramebufferRenderbuffer(GL_FRAMEBUFFER, attachment, GL_RENDERBUFFER, stencil);
    }
#endif
    // The renderer checks the available stencil bits only when it opens.
    resize_screen(64, 64);
}

static Quads *start(SDL_Window *window, SDL_GLContext *context, const uint32_t *art, uint32_t words) {
    char error[REND_ERROR] = "";
    if (!(*context = SDL_GL_CreateContext(window))) stop(SDL_GetError());
    void (APIENTRY *unit)(GLenum) = (void (APIENTRY *)(GLenum))SDL_GL_GetProcAddress("glActiveTexture");
    unit(GL_TEXTURE0 + 16); // The renderer has the ones before it.
    open_screen();
    Quads *quads = quads_open(art, words, NULL, error);
    if (!quads) stop(error);
    unit(GL_TEXTURE0 + 16);
    return quads;
}

static void draw(Quads *quads, const uint32_t *art, uint32_t art_words, const uint32_t *list, uint32_t words, int width, int height) {
    char error[REND_ERROR] = "";
    if (!quads_draw(quads, art, art_words, list, words, width, height, error)) stop(error);
}

int main(int argc, char **argv) {
    if (argc < 7 || argc % 4 != 3) stop("Usage: quads ART TIMES [LIST WIDTH HEIGHT OUT]...");
    masks = SDL_getenv("REND_TEST_STENCIL");
    if (masks) {
#ifdef REND_QUAD_STENCIL
        switch (*masks++) {
        case 'D': attachment = GL_DEPTH_ATTACHMENT; format = GL_DEPTH_COMPONENT24; break;
        case 'S': attachment = GL_STENCIL_ATTACHMENT; format = GL_STENCIL_INDEX8; break;
        case 'P': attachment = GL_DEPTH_STENCIL_ATTACHMENT; format = GL_DEPTH24_STENCIL8; break;
        default: stop("Unknown buffer layout");
        }
        if (SDL_strlen(masks) != (size_t)(argc - 3) / 4) stop("Wrong stencil expectation count");
#else
        stop("Rebuild with -DREND_MOBILE=ON for stencil checks");
#endif
    }
    if (!SDL_Init(SDL_INIT_VIDEO)) stop(SDL_GetError());
#ifdef REND_MOBILE
    const int profile = SDL_GL_CONTEXT_PROFILE_ES, minor = 0;
#else
    const int profile = SDL_GL_CONTEXT_PROFILE_CORE, minor = 3;
#endif
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, profile);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, minor);
    SDL_Window *window = SDL_CreateWindow("quads", 64, 64, SDL_WINDOW_OPENGL | SDL_WINDOW_HIDDEN);
    if (!window) stop(SDL_GetError());
    uint32_t art_words, words;
    uint32_t *art = load(argv[1], &art_words), *list = load(argv[3], &words);

    // The first context is lost after one picture. Nothing of it may be needed later.
    SDL_GLContext context;
    Quads *quads = start(window, &context, art, art_words);
    draw(quads, art, art_words, list, words, 64, 64);
    SDL_GL_DestroyContext(context);
    quads_forget(quads);
    SDL_free(list);

    quads = start(window, &context, art, art_words);
    void (APIENTRY *unit)(GLenum) = (void (APIENTRY *)(GLenum))SDL_GL_GetProcAddress("glActiveTexture");
    printf("%s, %s\n", (const char *)glGetString(GL_RENDERER), (const char *)glGetString(GL_VERSION));
    glPixelStorei(GL_PACK_ALIGNMENT, 1);
    // Simulate an upload failure after a valid load. The next draw must still show the original page.
    const char *changed = SDL_getenv("REND_TEST_CHANGED_ART");
    if (changed) {
        uint32_t other_words;
        uint32_t *other = load(changed, &other_words);
        list = load(argv[3], &words);
        if (words < 40 || list[17]) stop("the test must start on the first page");
        list[17] = 1;
        char error[REND_ERROR] = "";
        if (quads_draw(quads, other, other_words, list, words, 64, 64, error) ||
            !SDL_strstr(error, "refused a picture")) stop("expected a failed page upload");
        SDL_free(other);
        SDL_free(list);
    }
    const int times = atoi(argv[2]);
    for (int i = 3; i < argc; i += 4) {
        const int width = atoi(argv[i + 1]), height = atoi(argv[i + 2]);
        const size_t row = (size_t)width * 4;
        list = load(argv[i], &words);
        unit(GL_TEXTURE0 + 16);
        resize_screen(width, height);
        if (masks) glStencilFunc(GL_ALWAYS, 0, 255);
        draw(quads, art, art_words, list, words, width, height);
        if (masks) {
            GLint test;
            glGetIntegerv(GL_STENCIL_FUNC, &test);
            if (glIsEnabled(GL_STENCIL_TEST)) stop("The stencil test leaked out of a picture");
            if (test != (masks[(i - 3) / 4] == '1' ? GL_NOTEQUAL : GL_ALWAYS)) stop("Unexpected stencil test");
        }
        uint8_t *pixels = malloc(row * height);
        if (!pixels) stop("out of memory");
        glReadPixels(0, 0, width, height, GL_RGBA, GL_UNSIGNED_BYTE, pixels);
        if (glGetError() != GL_NO_ERROR) stop("OpenGL reports an error");
        FILE *file = fopen(argv[i + 3], "wb");
        if (!file) stop("cannot write the picture");
        for (int y = height; y--;) fwrite(pixels + row * y, 1, row, file);
        if (fclose(file)) stop("cannot write the picture");
        free(pixels);
        if (i == 3 && times > 0) {
            double *spent = malloc(sizeof *spent * times);
            if (!spent) stop("out of memory");
            for (int n = 0; n < times; n++) {
                const uint64_t from = SDL_GetPerformanceCounter();
                draw(quads, art, art_words, list, words, width, height);
                spent[n] = (double)(SDL_GetPerformanceCounter() - from) * 1000 / (double)SDL_GetPerformanceFrequency();
                glFinish(); // The card ends each picture outside the measured time, so only the calls themselves count.
            }
            qsort(spent, times, sizeof *spent, by_size);
            printf("%u quads take %.3f ms at the median and %.3f ms at the 95th percentile\n", list[32], spent[times / 2],
                   spent[times * 95 / 100]);
            free(spent);
        }
        SDL_free(list);
    }
    quads_close(quads);
    SDL_GL_DestroyContext(context);
    SDL_DestroyWindow(window);
    SDL_Quit();
    return 0;
}
