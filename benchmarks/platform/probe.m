// Linked only into benchmark copies. Record the actual buffers and completed swaps. The players
// still pump their own events, read real clocks, choose ticks, run the game, draw, wait and save.
#import <AppKit/AppKit.h>
#include <CommonCrypto/CommonDigest.h>
#include <OpenGL/gl3.h>
#include <libproc.h>
#include <string.h>
#include <sys/resource.h>
#include "stage.h"
#ifdef REND_NATIVE
#include "macos/window.h"
#include "bridge.h"
#endif

static FILE *trace;
static int rounds, round_number, pixels, idle, swaps, surface_w, surface_h;
static NSWindow *game_window;
static uint64_t last_sample, drawing, swapping;
static const uint32_t *shown;
static bool jumping, starting, finished;
#ifdef REND_NATIVE
static const char *mode = "blood";
#else
static const char *mode = "missing";
#endif

static uint64_t now(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }

static void stop(const char *why) {
    fprintf(stderr, "%s\n", why);
    exit(1);
}

static uint64_t micros(struct timeval t) { return t.tv_sec * 1000000ull + t.tv_usec; }

static void sample(const char *name) {
    struct rusage_info_v4 usage;
    struct rusage cpu;
    if (getrusage(RUSAGE_SELF, &cpu) || proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&usage))
        stop("Cannot read CPU or memory use");
    last_sample = now();
    fprintf(trace, "%s %llu %llu %llu %llu %llu %d\n", name, last_sample,
            micros(cpu.ru_utime) + micros(cpu.ru_stime), usage.ri_phys_footprint,
            usage.ri_resident_size, usage.ri_interrupt_wkups, swaps);
}

// Inject button edges at each player's event queue, without requiring keyboard focus.
// The normal OS wait still runs between inputs. tests/mac-player.swift covers real keys.
enum Key { RESTART, START, JUMP };
#ifdef REND_NATIVE
static uint32_t pending[3];
static int count;
extern uint32_t window_event(uint64_t wait_ns);

uint32_t rp_event(uint64_t wait_ns) {
    if (!count) return window_event(wait_ns);
    uint32_t event = pending[0];
    memmove(pending, pending + 1, --count * sizeof *pending);
    return event;
}

static void tap(enum Key key) {
    if (count + (key == RESTART ? 1 : 2) > 3) stop("The previous input was not read");
    if (key == RESTART) pending[count++] = RP_RESTART;
    else {
        pending[count++] = key == START ? RP_SPACE_DOWN : RP_UP_DOWN;
        pending[count++] = key == START ? RP_SPACE_UP : RP_UP_UP;
    }
}
#else
static void tap(enum Key key) {
    static const SDL_Keycode keys[] = {SDLK_R, SDLK_SPACE, SDLK_UP};
    SDL_Event e = {0};
    e.key.key = keys[key];
    e.key.type = SDL_EVENT_KEY_DOWN;
    e.key.down = true;
    if (!SDL_PushEvent(&e)) stop(SDL_GetError());
    e.key.type = SDL_EVENT_KEY_UP;
    e.key.down = false;
    if (!SDL_PushEvent(&e)) stop(SDL_GetError());
}
#endif

static void finish(void) {
    finished = true;
    sample("end");
    fflush(trace);
    if (!idle) { [NSApp terminate:nil]; return; }
    [NSApp hide:nil];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (!NSApp.hidden) stop("The player did not hide");
        sample("hidden");
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, idle * (int64_t)NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            if (!NSApp.hidden) stop("The player was shown during idle measurement");
            sample("idle");
            fflush(trace);
            [NSApp terminate:nil];
        });
    });
}

static void setup(void) {
    if (!getenv("REND_TRACE") || !getenv("REND_ROUNDS") || !getenv("REND_IDLE")) {
        fprintf(stderr, "This is a measurement build. Run it with tools/check-platform.\n");
        exit(2);
    }
    trace = fopen(getenv("REND_TRACE"), "wx");
    if (!trace) { perror("REND_TRACE"); exit(2); }
    rounds = atoi(getenv("REND_ROUNDS"));
    idle = atoi(getenv("REND_IDLE"));
    pixels = getenv("REND_PIXELS") != NULL;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    game_window = NSOpenGLContext.currentContext.view.window;
#pragma clang diagnostic pop
    if (!game_window) stop("The OpenGL surface has no window");
    fprintf(trace, "surface %d %d %ld %s\n", surface_w, surface_h,
            (long)game_window.screen.maximumFramesPerSecond, mode);
    [NSNotificationCenter.defaultCenter addObserverForName:NSWindowDidChangeOcclusionStateNotification
        object:game_window queue:nil usingBlock:^(NSNotification *note) {
            NSWindow *window = note.object;
            if (!finished && round_number && !(window.occlusionState & NSWindowOcclusionStateVisible)) {
                fprintf(stderr, "Sunskip was covered during play. Leave the window visible for the comparison.\n");
                exit(3);
            }
        }];
}

static void after_swap(uint64_t at) {
    swaps++;
    if (finished) return;
    if (!trace) setup();
    const uint32_t tick = shown[1], phase = shown[6];
    if (starting && (phase != 1 || tick > 8)) {
        fprintf(stderr, "Missed the start of round %d.\n", round_number);
        exit(1);
    }
    starting = false;
    fprintf(trace, "swap %llu %d %u %u %u %u %u %u %llu %llu\n", at, round_number, tick, phase,
            shown[2], shown[11], shown[5], frame_hash(shown), drawing, swapping);
    if (round_number && at - last_sample >= NSEC_PER_SEC) sample("active");
    // Allow a second for window setup, then replay the same five seconds through the player.
    // R and Space start a fresh run. Up clears the first crab. The next crab ends the run.
    if ((!round_number && tick >= 60) || (round_number && tick >= 300)) {
        if (round_number == rounds) { finish(); return; }
        if (!round_number) sample("begin");
        round_number++;
        starting = true;
        jumping = false;
        tap(RESTART);
        tap(START);
    } else if (round_number && !jumping && tick >= 125) {
        jumping = true;
        fprintf(trace, "jump %llu %d %u\n", now(), round_number, tick);
        tap(JUMP);
    }
}

static void capture(uint32_t tick, int width, int height) {
    // Isolate readback stalls in a dedicated visual check, never in a timed run.
    size_t size = (size_t)width * height * 4;
    if (size > UINT32_MAX) stop("Window too large for a pixel sample");
    void *bytes = malloc(size);
    if (!bytes) stop("Cannot allocate pixel sample");
    glReadPixels(0, 0, width, height, GL_RGBA, GL_UNSIGNED_BYTE, bytes);
    if (glGetError()) stop("Cannot read the framebuffer");
    unsigned char hash[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(bytes, (CC_LONG)size, hash);
    free(bytes);
    fprintf(trace, "pixels %u ", tick);
    for (size_t i = 0; i < sizeof hash; i++) fprintf(trace, "%02x", hash[i]);
    fputc('\n', trace);
}

bool watch_draw(Renderer *renderer, const uint32_t *frame, int width, int height, const char *png, char *error) {
    drawing = now();
    if (!renderer_draw(renderer, frame, width, height, png, error)) return false;
    if (trace && (width != surface_w || height != surface_h)) {
        fprintf(stderr, "Sunskip was resized during the trial\n");
        exit(1);
    }
    surface_w = width;
    surface_h = height;
    shown = frame;
    if (pixels && round_number == 1) {
        switch (frame[1]) {
            case 30: case 70: case 115: case 134: case 140: case 146: case 165: case 210: case 265: case 290:
                capture(frame[1], width, height);
        }
    }
    swapping = now();
    return true;
}

#ifdef REND_NATIVE
int watch_swap(void) {
    if (!window_swap()) return 0;
#else
// The third test uses the same SDL binary with just the optional gamepad initialization skipped.
bool watch_init(SDL_InitFlags flags) {
    if (flags != SDL_INIT_GAMEPAD) return SDL_InitSubSystem(flags);
    if (getenv("REND_SKIP_PAD")) { mode = "keys"; return true; }
    bool ok = SDL_InitSubSystem(flags);
    mode = ok ? "sdl" : "failed";
    return ok;
}

bool watch_swap(SDL_Window *window) {
    if (!SDL_GL_SwapWindow(window)) return false;
#endif
    uint64_t at = now();
    @autoreleasepool { after_swap(at); }
    return true;
}
