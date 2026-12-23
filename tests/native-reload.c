// macOS failure injection. Use a real offscreen GL framebuffer with a controlled
// swap so a failed candidate can be checked against the previous rendered pixels.
// Built and launched in a private staging directory by tools/check-preview.
#include <SDL3/SDL.h>
static bool fake_swap(SDL_Window *w);
static bool fake_size(SDL_Window *w, int *x, int *y);
static bool fake_title(SDL_Window *w, const char *t) { (void)w; (void)t; return true; }
static SDL_DisplayID fake_display(SDL_Window *w) { (void)w; return 7; }
static const SDL_DisplayMode *fake_mode(SDL_DisplayID id);
#define SDL_GetDisplayForWindow fake_display
#define SDL_GetCurrentDisplayMode fake_mode
#define SDL_GL_SwapWindow fake_swap
#define SDL_GetWindowSizeInPixels fake_size
#define SDL_SetWindowTitle fake_title
#define main host_main
#include "../platform/desktop/main.c"
#undef main
#include <OpenGL/OpenGL.h>
#include <OpenGL/gl3.h>

static const SDL_DisplayMode *mode_now; // Null when the display is missing.
static const SDL_DisplayMode *fake_mode(SDL_DisplayID id) { return id == 7 ? mode_now : NULL; }
static bool swap_fails, gl_fails;
static int swaps, checks;
static uint32_t pixels;
SDL_GLContext probe_context(void) { return (SDL_GLContext)CGLGetCurrentContext(); }
static uint32_t read_pixels(void) {
    static uint32_t p[960 * 540];
    glReadPixels(0, 0, 960, 540, GL_RGBA, GL_UNSIGNED_BYTE, p);
    uint32_t h = 2166136261u;
    for (int i = 0; i < 960 * 540; i++) h = (h ^ p[i]) * 16777619u;
    return h;
}
static bool fake_swap(SDL_Window *w) {
    (void)w;
    if (swap_fails) return SDL_SetError("injected swap failure");
    swaps++;
    pixels = read_pixels();
    return true;
}
static bool fake_size(SDL_Window *w, int *x, int *y) {
    (void)w; *x = 960; *y = 540;
    if (gl_fails) glEnable(0xffff);
    return true;
}
#define CHECK(ok) do { checks++; if (!(ok)) { fprintf(stderr, "FAIL line %d: %s (%s)\n", __LINE__, #ok, err); exit(1); } } while (0)

static char err[REND_ERROR];
#define GAME "1111111111111111"
static LoadCommand load_of(const char *rev, const char *game, const char *frag, const char *lake, float glow) {
    LoadCommand l = {.material = {1, glow, 1, 0}};
    strcpy(l.revision, rev); strcpy(l.game, game); strcpy(l.vertex, "2222222222222222");
    strcpy(l.fragment, frag); strcpy(l.lake, lake); strcpy(l.atlas, "5555555555555555");
    return l;
}
static CallCommand call_of(uint32_t op, uint32_t x, uint32_t y, uint32_t pointer) {
    return (CallCommand){.op = op, .x = x, .y = y, .pointer = pointer, .expected = ANY_TICK, .paused = 2};
}
static bool load_for_test(Host *h, const LoadCommand *load, char *err) {
    void *library = NULL;
    if (strcmp(load->game, h->module)) {
        char path[REND_PATH];
        snprintf(path, sizeof path, "./%s%s", load->game, MODULE_SUFFIX);
        library = game_open(path, err);
    }
    return load_revision(h, load, library, err);
}

int main(void) {
    CGLPixelFormatAttribute want[] = {kCGLPFAOpenGLProfile, (CGLPixelFormatAttribute)kCGLOGLPVersion_GL4_Core, 0};
    CGLPixelFormatObj format; GLint n; CGLContextObj context;
    CHECK(!CGLChoosePixelFormat(want, &format, &n) && !CGLCreateContext(format, NULL, &context));
    CGLSetCurrentContext(context);
    GLuint fbo, rb;
    glGenFramebuffers(1, &fbo); glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glGenRenderbuffers(1, &rb); glBindRenderbuffer(GL_RENDERBUFFER, rb);
    glRenderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, 960, 540);
    glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, rb);
    CHECK(glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE);

    Host host = {.frame = frames[0], .next = frames[1]}, *h = &host;
    h->paused = h->at_120hz = true;
    CHECK((h->renderer = renderer_create(err)));

    // A first load that cannot be shown leaves nothing loaded.
    LoadCommand a = load_of("aaaaaaaaaaaaaaaa", GAME, "3333333333333333", "4444444444444444", 1);
    swap_fails = true;
    CHECK(!load_for_test(h, &a, err) && !h->game && !h->revision[0] && !h->dirty && strstr(err, "injected"));
    swap_fails = false;
    CHECK(load_for_test(h, &a, err) && h->game && !strcmp(h->revision, a.revision) && h->paused);

    // Failed loads: material only, then lake and shader and module as well.
    LoadCommand bad[] = {load_of("bbbbbbbbbbbbbbbb", GAME, "3333333333333333", "4444444444444444", 0.2f),
                         load_of("bbbbbbbbbbbbbbbb", "6666666666666666", "7777777777777777", "8888888888888888", 0.2f)};
    CallCommand render = call_of(OP_RENDER, 0, 0, 0);
    CHECK(call_game(h, 1, &render, err));
    uint32_t before = pixels;
    static uint32_t saved[REND_WORDS];
    for (int i = 0; i < 4; i++) {
        memcpy(saved, h->frame, sizeof saved);
        Game *game = h->game;
        swap_fails = i & 1; gl_fails = !(i & 1);
        err[0] = 0;
        CHECK(!load_for_test(h, &bad[i / 2], err) && strstr(err, i & 1 ? "injected" : "could not draw"));
        swap_fails = gl_fails = false;
        while (glGetError()) {}
        CHECK(h->game == game && !strcmp(h->revision, a.revision) && !strcmp(h->module, GAME) && h->dirty);
        CHECK(!memcmp(saved, h->frame, sizeof saved));
        int count = swaps;
        present_active(h);
        CHECK(swaps == count + 1 && pixels == before && !glGetError());
        // Only a successful swap moves the pacing time.
        Uint64 swapped = h->swapped;
        CHECK(swapped);
        swap_fails = true; present_active(h); swap_fails = false;
        CHECK(h->swapped == swapped);
    }
    // Other display modes never record one.
    h->at_120hz = false; h->swapped = 0;
    present_active(h);
    CHECK(!h->swapped);
    for (int i = 0; i < 2; i++) {
        CHECK(load_for_test(h, &bad[i], err) && !strcmp(h->revision, bad[i].revision));
        CHECK(pixels != before && !glGetError());
    }
    CHECK(load_for_test(h, &a, err) && pixels == before);

    // The pause button through CALL, both ways, from a running and a paused host.
    uint32_t hashes[2] = {0, 0}, shots[2] = {0, 0};
    for (int mode = 0; mode < 2; mode++) {
        render.paused = (uint32_t)mode;
        CHECK(call_game(h, 2, &render, err) && h->paused == mode);
        hashes[mode] = frame_hash(h->frame); shots[mode] = pixels;
    }
    CHECK(hashes[0] != hashes[1] && shots[0] != shots[1]);
    for (int i = 0; i < 4; i++) {
        bool was = h->paused;
        CallCommand down = call_of(OP_DOWN, 906, 48, 9), up = call_of(OP_UP, 906, 48, 9);
        CHECK(call_game(h, 3, &down, err) && h->paused == was && h->frame[HELD_POINTER] == 9);
        CHECK(call_game(h, 4, &up, err) && h->paused == !was);
        CHECK(h->activated == 3 && h->command == 0 && !h->frame[PAUSE_REQUEST]);
        CHECK(frame_hash(h->frame) == hashes[h->paused] && pixels == shots[h->paused]);
        CHECK(call_game(h, 5, &(CallCommand){.expected = ANY_TICK, .paused = 2}, err) && !h->activated);
    }
    // The same through a device.
    CHECK(interact(h, (Request){.op = OP_DOWN, .x = 906, .y = 48, .pointer = 1}, h->paused));
    CHECK(interact(h, (Request){.op = OP_UP, .x = 906, .y = 48, .pointer = 1}, h->paused));
    CHECK(h->activated == 3 && frame_hash(h->frame) == hashes[h->paused]);
    // A spirit reports its command, and a failed swap keeps the old state and results.
    CallCommand down = call_of(OP_DOWN, 345, 290, 9), up = call_of(OP_UP, 345, 290, 9);
    CHECK(call_game(h, 6, &down, err));
    memcpy(saved, h->frame, sizeof saved);
    swap_fails = true;
    CHECK(!call_game(h, 7, &up, err) && !memcmp(saved, h->frame, sizeof saved) && !h->activated && h->dirty);
    swap_fails = false;
    CHECK(call_game(h, 7, &up, err) && h->activated == 1 && h->command == 1);

    // Clock: a new game and a resume start without earlier time. Suspension stops it.
    render.paused = 0;
    CHECK(call_game(h, 8, &render, err));
    h->clock = SDL_GetTicksNS(); h->clock -= 60 * SDL_NS_PER_MS;
    CallCommand fresh = call_of(OP_NEW_GAME, 0, 0, 0);
    CHECK(call_game(h, 9, &fresh, err));
    advance_clock(h);
    CHECK(h->frame[1] == 0);
    h->clock -= 40 * SDL_NS_PER_MS; advance_clock(h);
    CHECK(h->frame[1] >= 2 && h->frame[1] <= 8);
    CallCommand suspend = call_of(6, 0, 0, 0), resume = call_of(7, 0, 0, 0);
    CHECK(call_game(h, 10, &suspend, err));
    uint32_t tick = h->frame[1];
    h->clock -= 60 * SDL_NS_PER_MS; advance_clock(h);
    CHECK(h->frame[1] == tick && call_game(h, 11, &resume, err));
    advance_clock(h);
    CHECK(h->frame[1] == tick);
    toggle_pause(h); h->clock -= 60 * SDL_NS_PER_MS; advance_clock(h);
    CHECK(h->paused && h->frame[1] == tick);
    toggle_pause(h); advance_clock(h);
    CHECK(!h->paused && h->frame[1] == tick);
    toggle_pause(h);

    // Only the 120 Hz family gets the extra wait. Both display events refresh the cached answer.
    const struct { float hz; bool wanted; } rates[] = {
        {0, false}, {59.94f, false}, {60, false}, {75, false}, {100, false}, {118.9f, false}, {119, true},
        {119.88f, true}, {120, true}, {121, true}, {121.1f, false}, {144, false}, {240, false}};
    const Uint32 changes[] = {SDL_EVENT_WINDOW_DISPLAY_CHANGED, SDL_EVENT_DISPLAY_CURRENT_MODE_CHANGED};
    Host shown = {0};
    for (size_t i = 0; i < SDL_arraysize(rates); i++) {
        SDL_DisplayMode mode = {.refresh_rate = rates[i].hz};
        for (size_t j = 0; j < SDL_arraysize(changes); j++) {
            mode_now = &mode;
            shown.at_120hz = !rates[i].wanted;
            on_event(&shown, &(SDL_Event){.type = changes[j]});
            CHECK(shown.at_120hz == rates[i].wanted);
            mode_now = NULL;
            shown.at_120hz = true;
            on_event(&shown, &(SDL_Event){.type = changes[j]});
            CHECK(!shown.at_120hz);
        }
    }

    // Pacing at 120 Hz: a tick waits for its time and for half a tick after the last swap, unless already due.
    const Uint64 ms = SDL_NS_PER_MS, start = 1000 * ms;
    Host pace = {.clock = start, .at_120hz = true};
    CHECK(tick_wait(&pace, start + 4 * ms) == (Sint64)(TICK_NS - 4 * ms)); // No swap yet.
    pace.swapped = start + 3 * ms; // Early, so the tick decides.
    CHECK(tick_wait(&pace, start + 4 * ms) == (Sint64)(TICK_NS - 4 * ms));
    pace.swapped = start + 15 * ms; // Late, so the swap decides.
    CHECK(tick_wait(&pace, start + 15 * ms) == (Sint64)(TICK_NS / 2));
    CHECK(tick_wait(&pace, start + 16 * ms) == (Sint64)(TICK_NS / 2 - ms));
    CHECK(!tick_wait(&pace, start + TICK_NS) && !tick_wait(&pace, start + 40 * ms)); // Due and overdue.
    pace.at_120hz = false; // Elsewhere the same late swap changes nothing.
    CHECK(tick_wait(&pace, start + 15 * ms) == (Sint64)(TICK_NS - 15 * ms) && !tick_wait(&pace, start + TICK_NS));
    pace = (Host){.clock = 0 - 10 * ms, .swapped = 0 - 2 * ms, .at_120hz = true}; // Times just before a wrap.
    CHECK(tick_wait(&pace, 0) == (Sint64)(TICK_NS - 10 * ms) && !tick_wait(&pace, 7 * ms));
    pace.swapped = 0 - ms; // Late enough to decide, first across the wrap and then after it.
    CHECK(tick_wait(&pace, 0) == (Sint64)(TICK_NS / 2 - ms));
    pace.swapped = 2 * ms;
    CHECK(tick_wait(&pace, 3 * ms) == (Sint64)(TICK_NS / 2 - ms) && !tick_wait(&pace, 7 * ms));
    printf("ok: %d checks\n", checks);

    game_destroy(h->game);
    renderer_destroy(h->renderer);
    glDeleteRenderbuffers(1, &rb);
    glDeleteFramebuffers(1, &fbo);
    CGLSetCurrentContext(NULL);
    CGLDestroyContext(context);
    CGLDestroyPixelFormat(format);
    return 0;
}
