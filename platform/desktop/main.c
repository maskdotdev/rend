// Desktop development host. It owns the window, clock, devices and active revision.
// The game module owns everything it draws and every rule. REND_MOBILE builds the same host as an
// iOS or Android app. REND_OTA builds the desktop host for tools/build-ota-host, which plays .wasm
// games through platform/portable/interpreter.c and loads no native game code.
#include "wire.h"
#include "stage.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef REND_MOBILE
#define GLES_SILENCE_DEPRECATION
#include "connection.h"
#include <SDL3/SDL_main.h> // Renames main() and supplies the app's own entry point.
#include <SDL3/SDL_opengles2.h>
#endif
#ifdef SDL_PLATFORM_IOS
#include <CoreFoundation/CoreFoundation.h>
#endif

#define MAX_NAME 64 // Bytes of REND_GAME_TITLE.
#define TICK_NS (SDL_NS_PER_SECOND / 60)
#define MAX_TICKS 8      // Per call. Any longer backlog is dropped.
#define ABANDON_NS SDL_SECONDS_TO_NS(2) // Longest an unfinished load may hold up quitting.

#if defined(REND_MOBILE) || defined(REND_OTA) || defined(_WIN32)
#define MODULE_SUFFIX ".wasm"
#elif defined(__APPLE__)
#define MODULE_SUFFIX ".dylib"
#else
#define MODULE_SUFFIX ".so"
#endif

#ifdef REND_MOBILE
#define complain(...) SDL_Log(__VA_ARGS__) // Android discards stderr.
#else
#define complain(...) fprintf(stderr, __VA_ARGS__)
#endif

// From docs/preview-protocol.md.
enum { ABI = 2, HEADER = 8, HELD_POINTER = 5, SUSPENDED = 10, ACTIVATED = 33, COMMAND = 34, PAUSE_REQUEST = 35 };
enum { OP_RENDER, OP_DOWN, OP_UP, OP_CANCEL, OP_NEW_GAME, OP_HELP };
enum { OP_RESUME = 7, OP_STAGE = 9, OP_KEY = 10 }; // Those after OP_RESUME are for dynamic games only.
#define OFFSTAGE UINT32_MAX
#define ANY_TICK UINT32_MAX

// Contact ids. Fingers take FIRST_FINGER and up.
enum { MOUSE = 1, TAP = 2, FIRST_FINGER = 3, MAX_FINGERS = 10 };

typedef struct {
    uint32_t ticks, op, x, y, pointer, expected;
} Request;

// What an accepted request did, apart from its frame.
typedef struct {
    bool paused, new_game;
    uint32_t activated, command;
} Turn;

typedef struct {
    SDL_TouchID touch;
    SDL_FingerID id;
    bool down;
} Finger;

// Whether the game knows the window's shape. Only games with a dynamic stage are told.
typedef enum { FIT_DONE, FIT_DUE, FIT_REFUSED } Fit;

// A LOAD whose module is new. macOS checks each new library, which can take most of a second, so a
// worker opens it. The worker reads path and writes library and err, all its own until it sets opened.
typedef struct {
    SDL_Thread *thread; // Null when no load is pending.
    SDL_AtomicInt opened;
    Command command;
    void *library;
    char path[REND_PATH], err[REND_ERROR];
} Opening;

typedef struct {
    SDL_Window *window;
    SDL_GLContext context;
    Renderer *renderer;
    Game *game; // Null until the first LOAD succeeds.
    char revision[WIRE_TOKEN], module[WIRE_TOKEN];
#ifdef REND_OTA
    char release[32]; // The confirmed release label, empty until the first confirmation.
#endif
    Opening opening;

    uint32_t *frame, *next; // The accepted frame, and space for a candidate.
    uint32_t activated, command; // Results of the request behind the accepted frame.
    Uint64 clock;           // Time already simulated.
#ifdef SDL_PLATFORM_MACOS
    Uint64 swapped;         // When present_active() last finished a swap at 120 Hz.
    bool at_120hz;          // The window's display mode, cached because tick_wait() needs it.
#endif
    Fit fit;
    bool paused;
    bool stalled; // A tick failed. Wait for new code or an accepted input.
    bool dirty;  // The accepted frame is not on screen.
    bool notify;  // The accepted frame came from a device and needs a receipt.
    uint32_t input[WIRE_INPUT]; // The device request behind that receipt.
    bool gap; // An accepted input never got its receipt. The next one leaves out its own to say so.
    bool quit;
    bool held; // By the preview service. Until it lets go, only commands may change the game.
    uint32_t owed; // The contact of a press that ended during the hold, to cancel afterwards.
    bool background; // The app may not draw. Only ever set on mobile.
#ifdef REND_MOBILE
    LoadCommand loaded; // Rebuilds the renderer if Android drops the GL context.
#endif

    Finger fingers[MAX_FINGERS];
    const char *name; // From the launcher, or null.
    char error[REND_ERROR], title[REND_ERROR];
} Host;

static uint32_t frames[2][REND_WORDS];

// Title and errors

// A name that is too long or has control characters is ignored, not cut.
static const char *launcher_name(void) {
    const char *name = getenv("REND_GAME_TITLE");
    if (!name || !name[0] || strlen(name) > MAX_NAME) return NULL;
    for (const char *c = name; *c; c++)
        if ((unsigned char)*c < ' ' || *c == 0x7f) return NULL;
    return name;
}

static const char *game_name(const Host *h) {
    if (h->name) return h->name;
    return dynamic_stage(h->frame) ? "Fractara" : "Wispwake";
}

static void update_title(Host *h) {
    char title[REND_ERROR];
    const char *build = h->revision;
#ifdef REND_OTA
    if (h->release[0]) build = h->release;
#endif
    int used = snprintf(title, sizeof title, "%s | Rend%s%s%s", game_name(h), build[0] ? " | " : "", build,
                        h->paused ? " | Paused" : "");
    if (h->error[0]) {
        used += snprintf(title + used, sizeof title - (size_t)used, " | Error: ");
        // Window systems want one line of valid UTF-8, which a cut diagnostic may not be.
        for (const char *c = h->error; *c && *c != '\n' && used < 240; c++)
            title[used++] = *c >= ' ' && *c <= '~' ? *c : '?';
        title[used] = '\0';
    }
    if (!strcmp(title, h->title)) return;
    memcpy(h->title, title, sizeof title);
    SDL_SetWindowTitle(h->window, title);
}

static void set_error(Host *h, const char *error) {
    if (strcmp(h->error, error)) {
        snprintf(h->error, sizeof h->error, "%s", error);
        if (error[0]) complain("rend: %s\n", error);
    }
    update_title(h);
}

#ifdef SDL_PLATFORM_MACOS
// Includes 119.88 Hz. An unknown rate is 0 and a missing mode is null.
static bool is_120hz(const SDL_DisplayMode *mode) {
    return mode && mode->refresh_rate >= 119 && mode->refresh_rate <= 121;
}

static void update_display(Host *h) {
    h->at_120hz = is_120hz(SDL_GetCurrentDisplayMode(SDL_GetDisplayForWindow(h->window)));
}
#endif

// Frames

// Runs a module into h->next. Nothing active changes. A null state boots a new game.
static bool evaluate(Host *h, Game *game, const uint32_t *state, Request r, bool paused, char *err) {
    uint32_t input[HEADER + REND_STATE] = {ABI, r.ticks, r.op, r.x, r.y, r.pointer, r.expected, paused};
    if (state) memcpy(input + HEADER, state, REND_STATE * sizeof *state);
    return game_frame(game, input, h->next, err);
}

// Runs a request on the active game into h->next. After a pause request the frame is drawn again
// in the new mode, so mode, pixels and hash agree. That redraw has no results of its own, so the
// turn keeps the request's. platform/web/host.mjs does the same in advance().
static bool take_turn(Host *h, Request r, bool paused, Turn *turn, char *err) {
    if (!evaluate(h, h->game, h->frame, r, paused, err)) return false;
    *turn = (Turn){paused, r.op == OP_NEW_GAME, h->next[ACTIVATED], h->next[COMMAND]};
    if (!h->next[PAUSE_REQUEST]) return true;
    turn->paused = !paused;
    return evaluate(h, h->game, h->next, (Request){.expected = ANY_TICK}, turn->paused, err);
}

static bool is_tall(SDL_Point size) { return size.x < size.y; }

static bool running(const Host *h) {
    return h->game && !h->held && !h->paused && !h->stalled && !h->background && !h->frame[SUSPENDED];
}

// Makes the candidate in h->next the active frame.
static void adopt(Host *h, const Turn *turn) {
    // Time before a new game or a resume belongs to neither.
    if (turn->new_game || !running(h)) h->clock = SDL_GetTicksNS();
    // A new game that fell back to its default stage has forgotten the window's shape.
    if (turn->new_game && is_tall(frame_stage(h->frame)) != is_tall(frame_stage(h->next))) h->fit = FIT_DUE;
    uint32_t *old = h->frame;
    h->frame = h->next;
    h->next = old;
    h->paused = turn->paused;
    h->activated = turn->activated;
    h->command = turn->command;
    h->dirty = true;
    if (h->frame[HELD_POINTER] != h->owed) h->owed = 0; // A command has ended that press.
    if (h->stalled) {
        h->stalled = false;
        h->error[0] = '\0';
    }
}

static bool present(Host *h, const uint32_t *frame, const char *png, char *err) {
    int width, height;
    if (!SDL_GetWindowSizeInPixels(h->window, &width, &height)) {
        snprintf(err, REND_ERROR, "window size: %s", SDL_GetError());
        return false;
    }
    if (!renderer_draw(h->renderer, frame, width, height, png, err)) return false;
    if (!SDL_GL_SwapWindow(h->window)) {
        snprintf(err, REND_ERROR, "window swap: %s", SDL_GetError());
        return false;
    }
    return true;
}

// Only a dynamic stage includes the request, for replay.
static bool send_input_receipt(Host *h) {
    bool complete = dynamic_stage(h->frame) && !h->gap;
    h->gap = false;
    if (!complete) return wire_frame(0, h->revision, h->paused, h->frame, h->activated, h->command);
    return wire_input_frame(h->revision, h->paused, h->frame, h->activated, h->command, h->input);
}

static void present_active(Host *h) {
    char err[REND_ERROR] = "";
    bool notify = h->notify;
    h->dirty = h->notify = false;
    if (!present(h, h->frame, NULL, err)) {
        if (notify) h->gap = true;
        set_error(h, err);
        return;
    }
#ifdef SDL_PLATFORM_MACOS
    if (h->at_120hz) h->swapped = SDL_GetTicksNS();
#endif
    update_title(h);
    if (notify && !send_input_receipt(h)) h->quit = true;
}

// Nanoseconds until the next automatic tick may run, or 0 if it may run now. Times are compared as
// distances from the clock, which stay right if one wraps.
static Sint64 tick_wait(const Host *h, Uint64 now) {
    Uint64 elapsed = now - h->clock, ready = TICK_NS;
#ifdef SDL_PLATFORM_MACOS
    // At 120 Hz a tick that starts too soon after a swap can alternate between refreshes, showing
    // frames for 8 and 25 ms. Leaving half a tick after the swap keeps them near 16.7 ms. A second
    // due tick ends that wait. Other rates are unmeasured and wait for the tick alone.
    if (h->at_120hz && h->swapped) {
        Sint64 settled = (Sint64)(h->swapped + TICK_NS / 2 - h->clock); // Negative for an old swap.
        if (settled > (Sint64)TICK_NS) ready = SDL_min((Uint64)settled, 2 * TICK_NS);
    }
#endif
    return elapsed < ready ? (Sint64)(ready - elapsed) : 0;
}

static void advance_clock(Host *h) {
    if (!running(h)) return; // adopt() restarts the clock.
    Uint64 now = SDL_GetTicksNS();
    if (tick_wait(h, now)) return; // Any event can wake the host early.
    Uint64 ticks = (now - h->clock) / TICK_NS;
    h->clock += ticks * TICK_NS;
    if (ticks > MAX_TICKS) {
        ticks = MAX_TICKS;
        h->clock = now;
    }

    Turn turn;
    char err[REND_ERROR] = "";
    if (take_turn(h, (Request){.ticks = (uint32_t)ticks, .expected = ANY_TICK}, h->paused, &turn, err)) {
        adopt(h, &turn);
    } else {
        h->stalled = true;
        set_error(h, err);
    }
}

// Device input

static bool interact(Host *h, Request r, bool paused) {
    Turn turn;
    char err[REND_ERROR] = "";
    if (!h->game) return false;
    if (h->held) {
        if (r.op == OP_UP || r.op == OP_CANCEL) h->owed = r.pointer;
        return false;
    }
    r.expected = ANY_TICK;
    if (!take_turn(h, r, paused, &turn, err)) {
        set_error(h, err);
        return false;
    }
    adopt(h, &turn);
    h->notify = true;
    // The mode as sent. The receipt's own also reflects a pause the game asked for.
    const uint32_t input[WIRE_INPUT] = {r.ticks, r.op, r.x, r.y, r.pointer, paused};
    memcpy(h->input, input, sizeof input);
    return true;
}

// Tells the game when the window's shape stops matching its stage. The answer is up to the game, so
// one accepted request settles it. A refused one is tried again with new code or a new size.
static void fit_stage(Host *h) {
    SDL_Point window;
    if (!h->game || h->held || h->fit != FIT_DUE) return; // After a hold it is still due.
    if (!SDL_GetWindowSizeInPixels(h->window, &window.x, &window.y) || window.x <= 0 || window.y <= 0) return;
    h->fit = FIT_DONE;
    bool tall = is_tall(window);
    if (!dynamic_stage(h->frame) || tall == is_tall(frame_stage(h->frame))) return;
    Request r = {.op = OP_STAGE, .x = tall ? TALL_W : STAGE_W, .y = tall ? TALL_H : STAGE_H};
    if (!interact(h, r, h->paused)) h->fit = FIT_REFUSED;
}

static void tap(Host *h, uint32_t x, uint32_t y) {
    if (interact(h, (Request){.op = OP_DOWN, .x = x, .y = y, .pointer = TAP}, h->paused))
        interact(h, (Request){.op = OP_UP, .x = x, .y = y, .pointer = TAP}, h->paused);
}

// The two taps and their positions are part of the control contract for the fixed stage.
static void tap_left(Host *h) { tap(h, 345, 290); }
static void tap_right(Host *h) { tap(h, 615, 290); }

static void toggle_pause(Host *h) { interact(h, (Request){.op = OP_RENDER}, !h->paused); }

// Takes window coordinates, not pixels. Leaves OFFSTAGE in place over the black bars.
static bool stage_point(Host *h, float x, float y, Request *r) {
    int width, height, pixels_w, pixels_h;
    if (!SDL_GetWindowSize(h->window, &width, &height) || width <= 0 || height <= 0) return false;
    if (!SDL_GetWindowSizeInPixels(h->window, &pixels_w, &pixels_h) || pixels_w <= 0 || pixels_h <= 0) return false;
    SDL_Point stage = frame_stage(h->frame);
    SDL_Rect view = stage_viewport(stage, pixels_w, pixels_h);
    double px = (double)x * pixels_w / width - view.x;
    double py = (double)y * pixels_h / height - view.y;
    if (!(px >= 0 && px < view.w && py >= 0 && py < view.h)) return false;
    r->x = (uint32_t)(px * stage.x / view.w);
    r->y = (uint32_t)(py * stage.y / view.h);
    return true;
}

static void contact(Host *h, uint32_t op, uint32_t pointer, float x, float y) {
    Request r = {.op = op, .x = OFFSTAGE, .y = OFFSTAGE, .pointer = pointer};
    bool onstage = stage_point(h, x, y, &r);
    // A release offstage still has to end the press it belongs to.
    if (op == OP_DOWN ? onstage : h->frame[HELD_POINTER] == pointer) interact(h, r, h->paused);
}

static void cancel_press(Host *h) {
    memset(h->fingers, 0, sizeof h->fingers);
    uint32_t pointer = h->frame[HELD_POINTER];
    if (pointer) interact(h, (Request){.op = OP_CANCEL, .x = OFFSTAGE, .y = OFFSTAGE, .pointer = pointer}, h->paused);
}

static void on_finger(Host *h, const SDL_TouchFingerEvent *e, uint32_t op) {
    // Trackpads report fingers too, but those already move the mouse.
    if (SDL_GetTouchDeviceType(e->touchID) != SDL_TOUCH_DEVICE_DIRECT) return;
    int slot = -1;
    for (int i = 0; i < MAX_FINGERS; i++) {
        Finger *f = &h->fingers[i];
        if (op == OP_DOWN ? !f->down : f->down && f->touch == e->touchID && f->id == e->fingerID) {
            slot = i;
            break;
        }
    }
    int width, height;
    if (slot < 0 || !SDL_GetWindowSize(h->window, &width, &height)) return;
    h->fingers[slot] = (Finger){e->touchID, e->fingerID, op == OP_DOWN};
    contact(h, op, FIRST_FINGER + (uint32_t)slot, e->x * (float)width, e->y * (float)height);
}

// The ASCII code a dynamic game gets for a key, or 0. What each key means is up to the game.
static uint32_t shortcut(SDL_Keycode key) {
    switch (key) {
    case SDLK_A: case SDLK_B: case SDLK_C: case SDLK_I: case SDLK_P: case SDLK_T:
        return key - SDLK_A + 'A';
    case SDLK_1: case SDLK_2: case SDLK_ESCAPE: case SDLK_RETURN: return key; // Already ASCII.
    case SDLK_KP_ENTER: return SDLK_RETURN;
    default: return 0;
    }
}

static void on_key(Host *h, const SDL_KeyboardEvent *e) {
    // Leave system shortcuts such as Command-H alone.
    if (e->repeat || (e->mod & (SDL_KMOD_CTRL | SDL_KMOD_ALT | SDL_KMOD_GUI))) return;
    switch (e->key) {
    case SDLK_SPACE: toggle_pause(h); return;
    case SDLK_PERIOD: if (h->paused) interact(h, (Request){.ticks = 1}, true); return;
    case SDLK_H: interact(h, (Request){.op = OP_HELP}, h->paused); return;
    case SDLK_R: interact(h, (Request){.op = OP_NEW_GAME}, h->paused); return;
    default: break;
    }
    if (dynamic_stage(h->frame)) {
        uint32_t key = shortcut(e->key);
        if (key) interact(h, (Request){.op = OP_KEY, .x = key}, h->paused);
        return;
    }
    switch (e->key) {
    case SDLK_A: case SDLK_LEFT: tap_left(h); break;
    case SDLK_D: case SDLK_RIGHT: tap_right(h); break;
    case SDLK_ESCAPE: interact(h, (Request){.op = OP_HELP}, h->paused); break;
    default: break;
    }
}

static void on_event(Host *h, const SDL_Event *e) {
    switch (e->type) {
    case SDL_EVENT_QUIT: h->quit = true; break;
    case SDL_EVENT_GAMEPAD_ADDED: SDL_OpenGamepad(e->gdevice.which); break;
    case SDL_EVENT_GAMEPAD_REMOVED: SDL_CloseGamepad(SDL_GetGamepadFromID(e->gdevice.which)); break;
#ifdef SDL_PLATFORM_MACOS
    case SDL_EVENT_WINDOW_DISPLAY_CHANGED:
    case SDL_EVENT_DISPLAY_CURRENT_MODE_CHANGED: update_display(h); break;
#endif
    default: break;
    }
    if (!h->game) return;

    switch (e->type) {
#ifdef REND_MOBILE
    case SDL_EVENT_WINDOW_EXPOSED: h->dirty = true; break;
#endif
    case SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED:
        h->dirty = true;
        h->fit = FIT_DUE;
        fit_stage(h);
        break;
    case SDL_EVENT_WINDOW_FOCUS_LOST: cancel_press(h); break;
    case SDL_EVENT_KEY_DOWN: on_key(h, &e->key); break;
    case SDL_EVENT_MOUSE_BUTTON_DOWN:
    case SDL_EVENT_MOUSE_BUTTON_UP:
        if (e->button.button == SDL_BUTTON_LEFT)
            contact(h, e->button.down ? OP_DOWN : OP_UP, MOUSE, e->button.x, e->button.y);
        break;
    case SDL_EVENT_FINGER_DOWN: on_finger(h, &e->tfinger, OP_DOWN); break;
    case SDL_EVENT_FINGER_UP: on_finger(h, &e->tfinger, OP_UP); break;
    case SDL_EVENT_FINGER_CANCELED: on_finger(h, &e->tfinger, OP_CANCEL); break;
    case SDL_EVENT_GAMEPAD_BUTTON_DOWN:
        if (e->gbutton.button == SDL_GAMEPAD_BUTTON_START) toggle_pause(h);
        else if (dynamic_stage(h->frame)) break; // The two taps mean nothing on another stage.
        else if (e->gbutton.button == SDL_GAMEPAD_BUTTON_SOUTH) tap_left(h);
        else if (e->gbutton.button == SDL_GAMEPAD_BUTTON_EAST) tap_right(h);
        break;
    default: break;
    }
}

#ifndef REND_MOBILE
// Redraws exposed windows at once. macOS holds the event loop during a live resize,
// so waiting for the queue would leave the picture stretched.
static bool SDLCALL watch_event(void *data, SDL_Event *e) {
    Host *h = data;
    if (e->type == SDL_EVENT_WINDOW_EXPOSED && h->game) {
        char err[REND_ERROR] = "";
        if (!present(h, h->frame, NULL, err)) set_error(h, err);
    }
    return true;
}
#endif

// Commands

// Renders the active state on a candidate, which must reproduce that state exactly.
static bool restore(Host *h, Game *game, char *err) {
    const Request render = {.expected = ANY_TICK};
    const uint32_t *state = h->game ? h->frame : NULL;
    char reason[REND_ERROR] = "", ignored[REND_ERROR];
    if (!evaluate(h, game, state, render, h->paused, reason)) {
        // Code that can start fresh but not from here is refusing this state.
        bool boots = state && evaluate(h, game, NULL, render, h->paused, ignored);
        snprintf(err, REND_ERROR, "%s%.480s", boots ? "restart required: " : "", reason);
        return false;
    }
    if (state && memcmp(h->next, state, REND_STATE * sizeof *state)) {
        snprintf(err, REND_ERROR, "restart required: the new module changes the running state");
        return false;
    }
#ifdef REND_OTA
    if (h->next[ACTIVATED] || h->next[COMMAND] || h->next[PAUSE_REQUEST]) {
        snprintf(err, REND_ERROR, "the installed game acted on a plain render");
        return false;
    }
#endif
    return true;
}

static bool prepare_assets(Host *h, const LoadCommand *load, char *err) {
    Assets assets = {0};
    snprintf(assets.vertex, REND_PATH, "%s.vert", load->vertex);
    snprintf(assets.fragment, REND_PATH, "%s.frag", load->fragment);
    snprintf(assets.lake, REND_PATH, "%s.png", load->lake);
    snprintf(assets.atlas, REND_PATH, "%s.png", load->atlas);
    memcpy(assets.material, load->material, sizeof assets.material);
    return renderer_prepare(h->renderer, &assets, err);
}

// Nothing active changes until the candidate's frame is on screen. A new module comes already
// opened, or null with the reason in err.
static bool load_revision(Host *h, const LoadCommand *load, void *library, char *err) {
    Game *game = h->game;
    bool first = !game;
    bool replace = strcmp(load->game, h->module) != 0;
    if (replace) {
        game = library ? game_activate(library, err) : NULL;
        if (!game) return false;
    }
    bool shown = false;
    if (restore(h, game, err) && prepare_assets(h, load, err)) {
        renderer_preview(h->renderer);
        shown = present(h, h->next, NULL, err);
        if (!shown) {
            renderer_abort(h->renderer);
            h->dirty = h->game != NULL; // Put the accepted frame back on screen.
        }
    }
    if (!shown) {
        if (replace) game_destroy(game);
        return false;
    }

    renderer_commit(h->renderer);
    if (replace) {
        if (h->game) game_destroy(h->game);
        h->game = game;
        memcpy(h->module, load->game, WIRE_TOKEN);
    }
    memcpy(h->revision, load->revision, WIRE_TOKEN);
    if (first || h->fit == FIT_REFUSED) h->fit = FIT_DUE; // cycle() sees to it after this receipt.
#ifdef REND_MOBILE
    h->loaded = *load;
#else
    if (first && dynamic_stage(h->next)) SDL_SetWindowMinimumSize(h->window, TALL_W / 2, STAGE_H / 2);
#endif
    h->error[0] = '\0';
    adopt(h, &(Turn){.paused = h->paused, .activated = h->next[ACTIVATED], .command = h->next[COMMAND]});
    h->dirty = false;
    return true;
}

static bool call_game(Host *h, uint32_t id, const CallCommand *call, char *err) {
    if (!h->game) {
        snprintf(err, REND_ERROR, "no revision is loaded");
        return false;
    }
    Request r = {call->ticks, call->op, call->x, call->y, call->pointer, call->expected};
    if (r.op > OP_RESUME && !dynamic_stage(h->frame)) {
        snprintf(err, REND_ERROR, "this game does not support operation %u", r.op);
        return false;
    }
    bool paused = call->paused == 2 ? h->paused : call->paused == 1;
    char png[32];
#ifdef _WIN32
    // The local desktop and Windows hosts share a directory and their IDs can coincide.
    snprintf(png, sizeof png, "windows-%u.png", id);
#else
    snprintf(png, sizeof png, "%u.png", id);
#endif
    Turn turn;
    if (!take_turn(h, r, paused, &turn, err)) return false;
    if (!present(h, h->next, call->capture ? png : NULL, err)) {
        h->dirty = true; // Put the accepted frame back on screen.
        return false;
    }
    adopt(h, &turn);
    h->dirty = false;
    return true;
}

// Draws a state of the active game into h->next. accept_frame() refuses any changed state word.
static bool render_state(Host *h, const uint32_t *state, bool paused, char *err) {
    if (!evaluate(h, h->game, state, (Request){.expected = ANY_TICK}, paused, err)) return false;
    if (!h->next[ACTIVATED] && !h->next[PAUSE_REQUEST]) return true;
    snprintf(err, REND_ERROR, "the game acted on a plain render");
    return false;
}

// Shows what render_state() drew, then makes it active.
static bool show_state(Host *h, bool paused, char *err) {
    if (!present(h, h->next, NULL, err)) {
        h->dirty = true; // Put the accepted frame back on screen.
        return false;
    }
    adopt(h, &(Turn){.paused = paused, .command = h->next[COMMAND]});
    h->dirty = false;
    return true;
}

// Input from a hold may still be queued when it ends. Takes all of it while it is still ignored.
static void drain_events(Host *h) {
    SDL_Event event;
    SDL_PumpEvents();
    while (SDL_PeepEvents(&event, 1, SDL_GETEVENT, SDL_EVENT_FIRST, SDL_EVENT_LAST) == 1) on_event(h, &event);
}

static bool hold_game(Host *h, const HoldCommand *hold, char *err) {
    if (!h->game) {
        snprintf(err, REND_ERROR, "no revision is loaded");
        return false;
    }
    if (!render_state(h, h->frame, h->paused, err)) return false;
    bool draw = true;
#ifdef REND_OTA
    // LOAD and the independent health check still present. A hold around those frames can
    // acknowledge the last presentation when every word, including every draw, matches.
    draw = h->dirty || h->error[0] || h->activated || h->command || !same_frame(h->frame, h->next);
#endif
    if (draw && !show_state(h, h->paused, err)) return false;
    if (h->held && !hold->held) drain_events(h);
    h->held = hold->held;
#ifdef REND_OTA
    if (!h->held) {
        if (hold->sequence) snprintf(h->release, sizeof h->release, "Release %" SDL_PRIu64, hold->sequence);
        else h->release[0] = '\0';
    }
#endif
    return true;
}

// Why the running game may not take this checkpoint, or null. A press, a suspension or a pending
// command also lives in a device, a window or a server, which a checkpoint does not bring back.
static const char *restore_fault(const Host *h, const RestoreCommand *saved) {
    if (!h->game) return "no revision is loaded";
    if (!h->held) return "RESTORE needs a held game";
    if (strcmp(saved->revision, h->revision)) return "RESTORE is for another revision";
#ifndef REND_OTA // An update has to bring back a game with a fixed stage too.
    if (!dynamic_stage(h->frame)) return "this game does not support RESTORE";
#endif
    if (saved->state[0] != h->frame[0]) return "RESTORE has an unsupported state schema";
    if (saved->state[HELD_POINTER]) return "RESTORE has a held contact";
    if (saved->state[SUSPENDED]) return "RESTORE has a suspended game";
    return NULL;
}

static bool restore_game(Host *h, const RestoreCommand *saved, char *err) {
    const char *fault = restore_fault(h, saved);
    if (!fault) {
        if (!render_state(h, saved->state, saved->paused, err)) return false;
        if (!h->next[COMMAND]) return show_state(h, saved->paused, err);
        fault = "RESTORE has a pending command"; // Only the game knows which word that is.
    }
    snprintf(err, REND_ERROR, "%s", fault);
    return false;
}

static bool perform(Host *h, const Command *command, void *library, char *err) {
    switch (command->kind) {
    case COMMAND_LOAD: return load_revision(h, &command->load, library, err);
    case COMMAND_CALL: return call_game(h, command->id, &command->call, err);
    case COMMAND_HOLD: return hold_game(h, &command->hold, err);
    case COMMAND_RESTORE: return restore_game(h, &command->restore, err);
    }
    return false;
}

static void execute(Host *h, const Command *command, void *library, char *err) {
    bool done = perform(h, command, library, err);
    // A hold, exact steps, loading and image encoding must not turn into elapsed game time.
    if (command->kind != COMMAND_CALL || command->call.ticks || command->call.capture) h->clock = SDL_GetTicksNS();

    if (!done && command->kind == COMMAND_LOAD) set_error(h, err);
    update_title(h);
    bool sent = done ? wire_frame(command->id, h->revision, h->paused, h->frame, h->activated, h->command)
                     : wire_rejected(command->id, h->revision, err);
    if (!sent) h->quit = true;
}

static int SDLCALL open_module(void *data) {
    Opening *o = data;
    o->library = game_open(o->path, o->err);
    SDL_SetAtomicInt(&o->opened, 1);
    wire_wake();
    return 0;
}

// A new module opens on a worker while the old one keeps playing. Everything else runs at once.
static void run_command(Host *h, const Command *command) {
    if (command->kind != COMMAND_LOAD || !strcmp(command->load.game, h->module)) {
        char err[REND_ERROR] = "";
        execute(h, command, NULL, err);
        return;
    }
    Opening *o = &h->opening;
    *o = (Opening){.command = *command};
    // Without the slash, dlopen searches system directories instead.
    snprintf(o->path, sizeof o->path, "./%s%s", command->load.game, MODULE_SUFFIX);
    // Before the first load there is nothing to keep playing.
    if (h->game && (o->thread = SDL_CreateThread(open_module, "rend-open", o))) return;
    void *library = game_open(o->path, o->err);
    execute(h, command, library, o->err);
}

// Once the module is open, answers the pending load from the state the game has reached by now.
static bool finish_load(Host *h) {
    Opening *o = &h->opening;
    if (!SDL_GetAtomicInt(&o->opened)) return false;
    SDL_WaitThread(o->thread, NULL); // It has nothing left to do but return.
    o->thread = NULL;
    execute(h, &o->command, o->library, o->err);
    return true;
}

// Answers a load that quitting cut short. dlopen cannot be cancelled and SDL must outlive its
// thread, so if it is stuck the process ends here. Otherwise process exit closes the library.
static void abandon_load(Host *h) {
    Opening *o = &h->opening;
    if (!o->thread) return;
    wire_rejected(o->command.id, h->revision, "the preview closed while loading");
    SDL_HideWindow(h->window);
    Uint64 deadline = SDL_GetTicksNS() + ABANDON_NS;
    while (SDL_GetThreadState(o->thread) != SDL_THREAD_COMPLETE) {
        if (SDL_GetTicksNS() >= deadline) {
            wire_close();
            _Exit(0);
        }
        SDL_Delay(5);
    }
    SDL_WaitThread(o->thread, NULL);
    o->thread = NULL;
}

// Lifetime

#ifdef REND_MOBILE
// Android made a new GL context, so everything in the old one is gone.
static void rebuild_renderer(Host *h) {
    char err[REND_ERROR] = "";
    renderer_destroy(h->renderer);
    h->context = SDL_GL_GetCurrentContext();
    h->renderer = renderer_create(err);
    if (!h->renderer) h->quit = true;
    else if (h->game && prepare_assets(h, &h->loaded, err)) renderer_commit(h->renderer);
    if (err[0]) set_error(h, err);
}

// Lifecycle events never reach the queue. SDL sends them on the thread that runs cycle(), while it
// pumps events. Android's UI thread sends others through here too, which must not touch the host.
static bool SDLCALL watch_event(void *data, SDL_Event *e) {
    Host *h = data;
    switch (e->type) {
    case SDL_EVENT_WILL_ENTER_BACKGROUND:
        h->background = true;
        glFinish(); // iOS ends an app whose GL work runs on in the background.
        break;
    case SDL_EVENT_DID_ENTER_FOREGROUND:
        h->background = false;
        h->clock = SDL_GetTicksNS();
        h->dirty = h->game != NULL;
        break;
    case SDL_EVENT_RENDER_DEVICE_RESET: rebuild_renderer(h); break;
    case SDL_EVENT_TERMINATING: h->quit = true; break;
    default: break;
    }
    return true;
}
#endif

// Sleeps until the next tick may run. An event, a command or an opened module ends the wait early.
// An idle or paused host has no tick to wait for, so only those wake it.
static void wait_for_work(const Host *h) {
    if (!h->opening.thread) wire_arm(); // Commands behind a pending load are not wanted yet.
    Sint64 wait = -1;
    if (running(h)) {
        wait = tick_wait(h, SDL_GetTicksNS());
        if (!wait) return;
    }
#ifdef SDL_PLATFORM_IOS
    // SDL's own wait here polls every millisecond. Touches and wire_wake arrive through the run loop,
    // but SDL reads these devices outside it, so with one attached look for its events every tick.
    if ((wait < 0 || wait > (Sint64)TICK_NS) && (SDL_HasKeyboard() || SDL_HasMouse() || SDL_HasGamepad())) wait = TICK_NS;
    CFRunLoopRunInMode(kCFRunLoopDefaultMode, wait < 0 ? 1e10 : (double)wait / SDL_NS_PER_SECOND, true);
#else
    // SDL counts in milliseconds. Rounding up wakes once per tick, and the clock carries no error over.
    SDL_WaitEventTimeout(NULL, wait < 0 ? -1 : (Sint32)((wait + SDL_NS_PER_MS - 1) / SDL_NS_PER_MS));
#endif
}

static void cycle(Host *h) {
    SDL_Event event;
    Command command;
    char err[REND_ERROR] = "";

    if (h->owed && !h->held) {
        h->owed = 0;
        cancel_press(h); // Reported like any device input, after the receipt that ended the hold.
    }
    // In the background a receipt waits for the screen. On a dynamic stage it must still describe one
    // input when it goes out, so no tick or resize may run before it.
    if (!h->notify || !dynamic_stage(h->frame)) {
        advance_clock(h);
        fit_stage(h); // After a load or a new game. A resize does this itself.
    }
    // Stop at an accepted input so that each one is shown and reported.
    while (!h->notify && !h->quit && SDL_PollEvent(&event)) on_event(h, &event);
    if (h->quit) return;
    if (h->background) {
        // Commands and an unsent receipt wait for the screen. Android blocks in the pump until then.
        SDL_Delay(16);
        SDL_PumpEvents();
        return;
    }
    if (h->notify) {
        present_active(h);
        return;
    }
    // Commands are serial. Later lines stay in the pipe until the pending load is answered.
    if (h->opening.thread) {
        if (finish_load(h)) return;
    } else {
        switch (wire_read(&command, err)) {
        case WIRE_COMMAND: run_command(h, &command); return;
        case WIRE_INVALID: h->quit = !wire_rejected(command.id, h->revision, err); return;
        case WIRE_END: h->quit = true; return;
        case WIRE_IDLE: break;
        }
    }
    if (h->dirty) present_active(h);
    else wait_for_work(h);
}

static bool open_window(Host *h, char *err) {
    SDL_SetHint(SDL_HINT_TOUCH_MOUSE_EVENTS, "0");
    SDL_SetHint(SDL_HINT_MOUSE_TOUCH_EVENTS, "0");
    SDL_SetHint(SDL_HINT_PEN_TOUCH_EVENTS, "0"); // A pen acts as the mouse.
    snprintf(h->title, sizeof h->title, "%s | Rend", game_name(h));
    SDL_SetAppMetadata(h->title, NULL, NULL);
    if (!SDL_Init(SDL_INIT_VIDEO)) goto failed;
    if (!SDL_InitSubSystem(SDL_INIT_GAMEPAD)) complain("rend: no gamepads: %s\n", SDL_GetError());

    int width = STAGE_W, height = STAGE_H;
    SDL_WindowFlags flags = SDL_WINDOW_OPENGL | SDL_WINDOW_RESIZABLE | SDL_WINDOW_HIGH_PIXEL_DENSITY;
#if defined(SDL_PLATFORM_IOS) && TARGET_OS_SIMULATOR
    // The simulator draws OpenGL ES in software. A point-sized drawable avoids
    // paying for nine fragments per point on a 3x simulator screen.
    flags &= ~SDL_WINDOW_HIGH_PIXEL_DENSITY;
#endif
    SDL_GL_SetAttribute(SDL_GL_DEPTH_SIZE, 0);
#ifdef REND_MOBILE
    flags |= SDL_WINDOW_FULLSCREEN; // The system picks the size.
    SDL_SetHint(SDL_HINT_ORIENTATIONS, "LandscapeLeft LandscapeRight");
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_ES);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 0);
    SDL_GL_SetAttribute(SDL_GL_RETAINED_BACKING, 0); // Every draw covers the whole window.
#else
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_CORE);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_FLAGS, SDL_GL_CONTEXT_FORWARD_COMPATIBLE_FLAG);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 4);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 1);

    SDL_Rect area;
    // Leave room for the title bar.
    if (SDL_GetDisplayUsableBounds(SDL_GetPrimaryDisplay(), &area) && area.w >= 1152 && area.h >= 648 + 40) {
        width = 1152;
        height = 648;
    }
#endif
    h->window = SDL_CreateWindow(h->title, width, height, flags);
    if (!h->window) goto failed;
#ifndef REND_MOBILE
    SDL_SetWindowMinimumSize(h->window, STAGE_W / 2, STAGE_H / 2);
#endif
    h->context = SDL_GL_CreateContext(h->window);
    if (!h->context) goto failed;
    if (!SDL_GL_SetSwapInterval(1)) complain("rend: no vertical sync: %s\n", SDL_GetError());
#ifdef SDL_PLATFORM_MACOS
    update_display(h);
#endif
    return true;

failed:
    snprintf(err, REND_ERROR, "window: %s", SDL_GetError());
    return false;
}

#ifdef REND_MOBILE
int main(int argc, char **argv) {
    (void)argc, (void)argv;
#else
int main(void) {
#endif
    Host h = {.frame = frames[0], .next = frames[1], .name = launcher_name()};
    char err[REND_ERROR] = "";
    const char *start_paused = getenv("REND_START_PAUSED");
    h.paused = start_paused && !strcmp(start_paused, "1");

#ifdef REND_MOBILE
    bool started = open_window(&h, err) && mobile_connect(&h.paused, err) && wire_open(err);
#else
    bool started = wire_open(err) && open_window(&h, err);
#endif
    started = started && (h.renderer = renderer_create(err)) && wire_watch(err);
    if (started) {
        update_title(&h);
        SDL_AddEventWatch(watch_event, &h);
        if (wire_ready())
            while (!h.quit) cycle(&h);
        abandon_load(&h);
        SDL_RemoveEventWatch(watch_event, &h);
    } else {
        complain("rend: %s\n", err);
    }

    wire_close(); // First, because the watch wakes a window that must still exist.
    if (h.game) game_destroy(h.game);
    if (h.renderer && !h.background) renderer_destroy(h.renderer);
    if (h.context) SDL_GL_DestroyContext(h.context);
    if (h.window) SDL_DestroyWindow(h.window);
    SDL_Quit();
#if defined(REND_MOBILE) && defined(__APPLE__)
    exit(started ? 0 : 1); // SDL keeps an iOS app open after main() returns.
#endif
    return started ? 0 : 1;
}
