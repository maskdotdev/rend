// macOS only. Draws a game that sizes its own stage into an offscreen GL framebuffer and checks pixels,
// shader requirements, rollback and captures. tests/native-stage.sh builds it and starts it in a
// private directory with the modules, shaders and images named as LOAD names them.
#include <SDL3/SDL.h>
static bool fake_swap(SDL_Window *window);
static bool fake_size(SDL_Window *window, int *width, int *height);
static bool fake_title(SDL_Window *window, const char *title) { (void)window, (void)title; return true; }
#define SDL_GL_SwapWindow fake_swap
#define SDL_GetWindowSizeInPixels fake_size
#define SDL_SetWindowTitle fake_title
#define main host_main
#include "../platform/desktop/main.c"
#undef main
#include <OpenGL/OpenGL.h>
#include <OpenGL/gl3.h>
#include <sys/stat.h>
#include <unistd.h>

enum { SIDE = 1000 }; // The framebuffer is square. The host is told about a part of it.
static int width = STAGE_W, height = STAGE_H;
static uint32_t shown[SIDE * SIDE]; // What the last swap showed, bottom row first.
static unsigned checks, swaps;
static char err[REND_ERROR];
static Host host = {.frame = frames[0], .next = frames[1], .paused = true};

#define CHECK(ok) do { checks++; if (!(ok)) { \
    fprintf(stderr, "native-stage-gl.c:%d: %s (%s)\n", __LINE__, #ok, err); exit(1); } } while (0)

SDL_GLContext probe_context(void) { return (SDL_GLContext)CGLGetCurrentContext(); }

static bool fake_size(SDL_Window *window, int *w, int *h) {
    (void)window;
    *w = width, *h = height;
    return true;
}

static bool fake_swap(SDL_Window *window) {
    (void)window;
    glReadPixels(0, 0, width, height, GL_RGBA, GL_UNSIGNED_BYTE, shown);
    swaps++;
    return true;
}

static uint32_t at(int x, int y) { return shown[(height - 1 - y) * width + x]; }

enum { BLACK = 0xff000000u, RED = 0xff0000ffu, GREEN = 0xff00ff00u }; // As little-endian RGBA.

// The stage covers exactly this part of the framebuffer, with its green corner at the bottom right.
static void covers(int left, int top, int right, int bottom) {
    CHECK(at(left, top) == RED && at(right - 1, top) == RED && at(left, bottom - 1) == RED);
    CHECK(at(right - 1, bottom - 1) == GREEN);
    if (left) CHECK(at(left - 1, top) == BLACK && at(right, bottom - 1) == BLACK);
    if (top) CHECK(at(left, top - 1) == BLACK && at(right - 1, bottom) == BLACK);
    CHECK(!glGetError());
}

static bool load(char game, char vertex, char fragment) {
    LoadCommand load = {.material = {1, 1, 1, 0}};
    memset(load.revision, vertex, 16);
    memset(load.game, game, 16);
    memset(load.vertex, vertex, 16);
    memset(load.fragment, fragment, 16);
    memset(load.lake, '4', 16);
    memset(load.atlas, '5', 16);
    char path[REND_PATH];
    snprintf(path, sizeof path, "./%s%s", load.game, MODULE_SUFFIX);
    void *library = strcmp(load.game, host.module) ? game_open(path, err) : NULL;
    return load_revision(&host, &load, library, err);
}

static bool call(uint32_t op, uint32_t x, uint32_t y, bool capture) {
    CallCommand call = {.op = op, .x = x, .y = y, .expected = ANY_TICK, .paused = 2, .capture = capture};
    return call_game(&host, 1, &call, err);
}

static void refused(char game, char vertex, char fragment, const char *reason) {
    static uint32_t before[SIDE * SIDE];
    memcpy(before, shown, sizeof before);
    err[0] = '\0';
    CHECK(!load(game, vertex, fragment) && strstr(err, reason));
    if (!host.game) return;
    present_active(&host);
    CHECK(!host.error[0] && !memcmp(before, shown, sizeof before) && !glGetError());
}

int main(void) {
    CGLPixelFormatAttribute want[] = {kCGLPFAOpenGLProfile, (CGLPixelFormatAttribute)kCGLOGLPVersion_GL4_Core, 0};
    CGLPixelFormatObj format;
    CGLContextObj context;
    GLint count;
    CHECK(!CGLChoosePixelFormat(want, &format, &count) && !CGLCreateContext(format, NULL, &context));
    CGLSetCurrentContext(context);
    GLuint framebuffer, color;
    glGenFramebuffers(1, &framebuffer);
    glBindFramebuffer(GL_FRAMEBUFFER, framebuffer);
    glGenRenderbuffers(1, &color);
    glBindRenderbuffer(GL_RENDERBUFFER, color);
    glRenderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, SIDE, SIDE);
    glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, color);
    CHECK(glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE);
    CHECK((host.renderer = renderer_create(err)));

    // Vertex shaders: 2 uses uStage, 3 ignores it, 6 gives it another type, 7 is the fixed stage's.
    refused('a', '7', '7', "uStage is missing");
    refused('a', '3', '2', "uStage is missing");
    refused('a', '6', '2', "uStage has the wrong type");
    refused('d', '2', '2', "unexpected shader uniform uStage");
    CHECK(!host.game && !swaps);

    CHECK(load('a', '2', '2') && swaps == 1);
    covers(0, 0, 960, 540);

    // A command can put the tall stage in a wide window.
    CHECK(call(OP_STAGE, TALL_W, TALL_H, false));
    covers(355, 0, 604, 540);
    refused('b', '3', '2', "uStage is missing");
    refused('b', '6', '2', "wrong type");
    refused('d', '7', '7', "restart required");
    CHECK(load('b', '2', '2'));
    covers(355, 0, 604, 540);

    // A restored checkpoint brings back its own stage, and a refused one never reaches the screen.
    RestoreCommand saved = {.revision = "2222222222222222", .paused = 1};
    memcpy(saved.state, host.frame, sizeof saved.state);
    uint32_t hash = frame_hash(host.frame);
    CHECK(call(OP_STAGE, STAGE_W, STAGE_H, false));
    covers(0, 0, 960, 540);
    CHECK(hold_game(&host, &(HoldCommand){1}, err) && restore_game(&host, &saved, err));
    CHECK(frame_hash(host.frame) == hash);
    covers(355, 0, 604, 540);
    saved.state[HELD_POINTER] = 1;
    unsigned before = swaps;
    CHECK(!restore_game(&host, &saved, err) && swaps == before && frame_hash(host.frame) == hash);
    host.held = false;

    // The window turns. Until the game answers, its last stage is fitted to the new shape.
    width = 390, height = 844;
    CHECK(call(OP_STAGE, STAGE_W, STAGE_H, false));
    covers(0, 312, 390, 531);
    on_event(&host, &(SDL_Event){.type = SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED});
    CHECK(host.notify && host.dirty && frame_stage(host.frame).x == TALL_W);
    present(&host, host.frame, NULL, err);
    covers(0, 0, 390, 844);

    // A blocked destination must reject the capture and allow the next attempt.
    CHECK(mkdir("1.png", 0700) == 0);
    err[0] = '\0';
    CHECK(!call(OP_RENDER, 0, 0, true) && strstr(err, "1.png") && host.dirty);
    CHECK(rmdir("1.png") == 0);
    CHECK(call(OP_RENDER, 0, 0, true) && !host.dirty);
    SDL_Surface *capture = SDL_LoadPNG("1.png");
    CHECK(capture && capture->w == 390 && capture->h == 844);
    // The RGB readback has two padding bytes per row at this width. Check every
    // decoded pixel against the actual swap, including the green bottom corner.
    SDL_Surface *rgba = SDL_ConvertSurface(capture, SDL_PIXELFORMAT_RGBA32);
    CHECK(rgba);
    for (int y = 0; y < height; ++y) {
        const Uint8 *row = (const Uint8 *)rgba->pixels + (size_t)y * rgba->pitch;
        CHECK(!memcmp(row, shown + (height - 1 - y) * width, (size_t)width * sizeof *shown));
    }
    SDL_DestroySurface(rgba);
    SDL_DestroySurface(capture);
    CHECK(remove("1.png") == 0);

    // The fixed stage still draws with the shared shaders.
    game_destroy(host.game);
    renderer_destroy(host.renderer);
    memset(frames, 0, sizeof frames);
    host = (Host){.frame = frames[0], .next = frames[1], .paused = true};
    CHECK((host.renderer = renderer_create(err)) && load('d', '7', '7'));
    covers(0, 312, 390, 531);
    printf("ok: %u checks\n", checks);

    game_destroy(host.game);
    renderer_destroy(host.renderer);
    glDeleteRenderbuffers(1, &color);
    glDeleteFramebuffers(1, &framebuffer);
    CGLSetCurrentContext(NULL);
    CGLDestroyContext(context);
    CGLDestroyPixelFormat(format);
    return 0;
}
