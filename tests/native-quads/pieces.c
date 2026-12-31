// Plays a game with painted pieces, a library or both through the portable player's own renderer, threads and session, without a
// visible window:
// pieces FOLDER EMPTY, then for each step KEYS TICKS PAUSE UNTIL PICTURE. FOLDER ends in a slash and has the files of an export.
// EMPTY is the color of a place without its piece, as RRGGBB. PAUSE are the milliseconds between two ticks. UNTIL says when to
// take the picture: "now", "draft" with something in every place, "rest", "idle", which is "rest" and before each tick the painters
// end all that they have to do, however busy this computer is, "lost", which is "rest" after the card lost everything, or a number,
// which waits until so many are unfinished. "lostnow" does not wait after that. With @WIDTHxHEIGHT
// at the end of UNTIL the screen has another size from this step on. The words of the world and the list go beside the picture. Each step prints how many pieces and pictures were empty, unfinished and on the
// card, the most empty ones of any tick, the most pixels of that color since the last one, which blocks the card has for the
// colors of pieces and for pictures, or 0, and how many pixels the card painted for the last picture, or 0 where it cannot count them.
#include "cartridge.h"
#ifdef REND_PIECES
#include "../../platform/export/pieces.h"
#endif
#ifdef REND_LIBRARY
#include "../../platform/export/named.h"
#endif
#include <SDL3/SDL_opengl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { MOST = 4096 * 4096, OUTPUTS = 16, REPLAY = 3, RECORDING = 2 };
static Game *game;
static Slice run, history, previous, output, wall, frame, art;
static SDL_Window *window;
static SDL_GLContext context;
static Quads *quads;
#ifdef REND_PIECES
static Pieces *pieces;
#endif
static const char *folder;
static int width = SESSION_WIDTH, height = SESSION_HEIGHT; // of the screen
static uint32_t *picture, hole, painted;
static GLuint color;
static char error[REND_ERROR];

static _Noreturn void stop(const char *why) {
    fprintf(stderr, "pieces: %s\n", why);
    exit(1);
}

static void check(bool good, const char *why) { if (!good || *error) stop(*error ? error : why); }

static uint32_t ask(Method method, uint32_t *cells, size_t count) {
    check(vm_call(game, method, cells, count, error), "a call failed");
    return cells[0];
}

#define PART(slice) (slice).at, (slice).words
#define WORLD(slice) (slice).at, SESSION_WORLD_SPAN
#define STATE WORLD(run), PART(history), WORLD(previous), PART(output)
#define CALL(method, ...) ask(method, (uint32_t[]){__VA_ARGS__}, sizeof((uint32_t[]){__VA_ARGS__}) / sizeof(uint32_t))

static void load(void) {
    char name[REND_PATH];
    SDL_snprintf(name, sizeof name, "%sgame.wasm", folder);
    game = game_load(name, error);
    check(game, "no game");
    SDL_snprintf(name, sizeof name, "%sgame.bin", folder);
    size_t bytes = 0;
    void *data = SDL_LoadFile(name, &bytes);
    check(data, "no artwork");
#define BUFFER(name, words) check(vm_slice(game, #name, (words), &name, error), "no memory")
    BUFFER(run, SESSION_WORDS);
    BUFFER(history, SESSION_HISTORY);
    BUFFER(previous, SESSION_WORDS);
    BUFFER(output, OUTPUTS);
    BUFFER(wall, SESSION_BACKDROP ? SESSION_WIDTH * SESSION_HEIGHT : 0);
    BUFFER(frame, SESSION_FRAME_WORDS);
    BUFFER(art, (uint32_t)(bytes / 4));
    memcpy(vm_view(game, art), data, bytes);
    SDL_free(data);
}

static void resize(int w, int h) {
    check(w > 0 && h > 0 && w <= MOST / h, "a screen of no size");
    width = w;
    height = h;
    SDL_free(picture);
    check((picture = SDL_calloc((size_t)w * h, 4)), "no memory");
}

static void make_screen(void) {
    GLint bound; // The renderer keeps its own textures in place between pictures.
    glGetIntegerv(GL_TEXTURE_BINDING_2D, &bound);
    glBindTexture(GL_TEXTURE_2D, color);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, width, height, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    glBindTexture(GL_TEXTURE_2D, (GLuint)bound);
}

// A context of its own with a framebuffer that takes any size, as after the start and after a phone lost the one before.
static void show(void) {
    if (context) {
        SDL_GL_DestroyContext(context);
        quads_forget(quads);
    }
    check((context = SDL_GL_CreateContext(window)), SDL_GetError());
#define FIND(type, name) type name = (type)SDL_GL_GetProcAddress("gl" #name)
    FIND(PFNGLGENFRAMEBUFFERSPROC, GenFramebuffers);
    FIND(PFNGLBINDFRAMEBUFFERPROC, BindFramebuffer);
    FIND(PFNGLFRAMEBUFFERTEXTURE2DPROC, FramebufferTexture2D);
    GLuint target;
    glGenTextures(1, &color);
    make_screen();
    GenFramebuffers(1, &target);
    BindFramebuffer(GL_FRAMEBUFFER, target);
    FramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, color, 0);
    glPixelStorei(GL_PACK_ALIGNMENT, 1);
    quads = quads_open(vm_view(game, art), art.words, folder, error);
    check(quads, "no renderer");
#ifdef REND_PIECES
    check(pieces_show(pieces, quads, error), "no pieces");
#endif
#ifdef REND_LIBRARY
    check(named_show(quads, error), "no library");
#endif
}

#ifdef REND_MOBILE // OpenGL ES only says whether there were any.
static void count_pixels(bool begin) { (void)begin; }
#else
static void count_pixels(bool begin) {
    FIND(PFNGLGENQUERIESPROC, GenQueries);
    FIND(PFNGLDELETEQUERIESPROC, DeleteQueries);
    FIND(PFNGLBEGINQUERYPROC, BeginQuery);
    FIND(PFNGLENDQUERYPROC, EndQuery);
    FIND(PFNGLGETQUERYOBJECTUIVPROC, GetQueryObjectuiv);
    static GLuint query;
    if (begin) {
        GenQueries(1, &query);
        BeginQuery(GL_SAMPLES_PASSED, query);
        return;
    }
    EndQuery(GL_SAMPLES_PASSED);
    GetQueryObjectuiv(query, GL_QUERY_RESULT, &painted);
    DeleteQueries(1, &query);
}
#endif

// One refresh in the order of session.c: what the threads finished goes to the card, and then the picture is drawn.
static void refresh(void) {
    SDL_Delay(1);
#ifdef REND_LIBRARY
    const uint64_t began = SDL_GetTicksNS();
#endif
#ifdef REND_PIECES
    pieces_fill(pieces, true, error);
#endif
#ifdef REND_LIBRARY
    named_fill(true, began, error);
#endif
    check(CALL(VM_DRAW, WORLD(run), PART(history), WORLD(previous), PART(art), PART(wall), 256, frame.at, SESSION_FRAME_SPAN, PART(output)) == 1,
          "the game drew nothing");
#ifdef REND_PIECES
    check(pieces_settle(pieces, frame, error), "no places");
#endif
#ifdef REND_LIBRARY
    check(named_settle(frame, (uint32_t)width, (uint32_t)height, error), "no places");
#endif
#ifdef REND_PIECES_COVERS
    check(pieces_cover(pieces, frame, width, height, error), "nothing says what stands in");
#endif
    count_pixels(true);
    check(quads_draw(quads, vm_view(game, art), art.words, vm_view(game, frame), frame.words, width, height, error), "no picture");
    count_pixels(false);
    glReadPixels(0, 0, width, height, GL_RGBA, GL_UNSIGNED_BYTE, picture);
    check(glGetError() == GL_NO_ERROR, "OpenGL reports an error");
}

// Whether no painter has anything left to do. A finished piece may still get a better version.
static bool still(void) {
#ifdef REND_PIECES
    return pieces_idle(pieces);
#else
    return true;
#endif
}

static void tell(uint32_t told[3]) {
    memset(told, 0, 12);
    uint32_t part[3];
#ifdef REND_PIECES
    pieces_told(pieces, part, error);
    for (int i = 0; i < 3; i++) told[i] += part[i];
#endif
#ifdef REND_LIBRARY
    named_told(part, error);
    for (int i = 0; i < 3; i++) told[i] += part[i];
#endif
}

// Shows pictures until every piece that is in view or comes soon lies on the card.
static void idle(void) {
#ifdef REND_PIECES
    const uint64_t end = SDL_GetTicks() + 20000;
    while (!pieces_idle(pieces)) {
        if (SDL_GetTicks() > end) stop("the painters found no end");
        refresh();
    }
#endif
}

static unsigned bare(void) {
    unsigned n = 0;
    for (int i = 0; i < width * height; i++) n += (picture[i] & 0xffffff) == hole;
    return n;
}

static void keep(const char *name, const char *more, const void *data, size_t bytes) {
    char path[REND_PATH];
    SDL_snprintf(path, sizeof path, "%s%s", name, more);
    check(SDL_SaveFile(path, data, bytes), SDL_GetError());
}

int main(int argc, char **argv) {
    if (argc < 8 || argc % 5 != 3) stop("expected a folder, a color and five words for every step");
    folder = argv[1];
    const uint32_t color = (uint32_t)strtoul(argv[2], NULL, 16);
    hole = (color >> 16 & 255) | (color & 0xff00) | (color & 255) << 16; // Red comes first in memory.
    check(SDL_Init(SDL_INIT_VIDEO), SDL_GetError());
#ifdef REND_MOBILE
    const int profile = SDL_GL_CONTEXT_PROFILE_ES, major = 3, minor = 0;
#elif defined(__APPLE__)
    const int profile = SDL_GL_CONTEXT_PROFILE_CORE, major = 4, minor = 1;
#else
    const int profile = SDL_GL_CONTEXT_PROFILE_CORE, major = 3, minor = 3;
#endif
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, profile);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, major);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, minor);
    window = SDL_CreateWindow("pieces", 64, 64, SDL_WINDOW_OPENGL | SDL_WINDOW_HIDDEN);
    check(window, SDL_GetError());
    load();
    resize(width, height);
#ifdef REND_PIECES
    pieces = pieces_open(game, (Slice){WORLD(run)}, folder, error);
    check(pieces, "no painters");
#endif
#ifdef REND_LIBRARY
    check(named_open(game, (Slice){WORLD(run)}, folder, error), "no library");
#endif
    check(CALL(VM_PREPARE, PART(art), PART(wall)) == 1, "rend_prepare refused the artwork");
    show();
    check(CALL(VM_OPEN, 5, 0, SESSION_TAPE_VERSION, REPLAY, STATE) == 1, "rend_open refused");
    for (int i = 3; i < argc; i += 5) {
        const uint32_t keys = (uint32_t)atoi(argv[i]), pause = (uint32_t)atoi(argv[i + 2]);
        const char *until = argv[i + 3];
        uint32_t told[3], worst = 0;
        unsigned most = 0;
        const char *size = strchr(until, '@');
        if (size) {
            int w = 0, h = 0;
            if (SDL_sscanf(size, "@%dx%d", &w, &h) != 2) stop("expected a size such as @640x360");
            resize(w, h);
            if (*until != 'l') make_screen();
        }
        if (*until == 'l') show();
        if (!strncmp(until, "lostnow", 7)) until += 4;
        for (int t = atoi(argv[i + 1]); t > 0; t--) {
            check(CALL(VM_ADVANCE, keys, 0, 0, RECORDING, STATE) == 1, "a tick failed");
            refresh();
            tell(told);
            worst = SDL_max(worst, told[0]);
            most = SDL_max(most, bare());
            if (pause) SDL_Delay(pause);
            if (*until == 'i') idle();
        }
        const uint64_t end = SDL_GetTicks() + 20000;
        for (bool first = true;; first = false) {
            refresh();
            most = SDL_max(most, bare());
            tell(told);
            // Something that came between two pictures shows in the next.
            if (*until == 'n' || (SDL_isdigit(*until) && told[1] == (uint32_t)atoi(until) && still()) || (!first && !SDL_isdigit(*until) && !told[*until == 'd' ? 0 : 1] && (*until == 'd' ? told[1] != 0 : still()))) break;
            if (SDL_GetTicks() > end) {
                SDL_snprintf(error, sizeof error, "%u stayed empty and %u unfinished", told[0], told[1]);
                stop(error);
            }
        }
        const size_t row = (size_t)width;
        uint32_t *turned = SDL_malloc(row * height * 4); // From the top.
        check(turned, "no memory");
        for (int y = 0; y < height; y++) memcpy(turned + y * row, picture + (height - 1 - y) * row, row * 4);
        keep(argv[i + 4], "", turned, row * height * 4);
        SDL_free(turned);
        keep(argv[i + 4], ".world", vm_view(game, run), SESSION_WORDS * 4);
        keep(argv[i + 4], ".list", vm_view(game, frame), (size_t)frame.words * 4);
        uint32_t pack[2] = {0}, named = 0;
#ifdef REND_PIECES
        quads_pack(pack);
#endif
#ifdef REND_LIBRARY
        named = quads_library_pack();
#endif
        printf("%u %u %u %u %u %u %u %u\n", told[0], told[1], told[2], worst, most, pack[0], named, painted);
        fflush(stdout); // A test may wait for the end of a step.
    }
#ifdef REND_PIECES
    pieces_close(pieces);
#endif
#ifdef REND_LIBRARY
    named_close();
#endif
    quads_close(quads);
    game_destroy(game);
    SDL_GL_DestroyContext(context);
    SDL_DestroyWindow(window);
    SDL_Quit();
    return 0;
}
