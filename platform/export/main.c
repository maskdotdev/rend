// The player in an exported game: one bundled cartridge, its window, clock, devices and save.
// The game module owns every rule. The generated cartridge.h names the game and picks its controls.
// REND_MOBILE builds the same player for iOS and Android.
#include "stage.h"
#include "save.h"
#include "cartridge.h"
#include <SDL3/SDL_main.h> // Supplies each platform's own entry point, which may rename main().
#include <string.h>
#ifdef REND_MOBILE
#define GLES_SILENCE_DEPRECATION
#include <SDL3/SDL_opengles2.h>
#endif
#ifdef SDL_PLATFORM_IOS
#include <CoreFoundation/CoreFoundation.h>
#include <stdlib.h>
#endif

#define TICK_NS (SDL_NS_PER_SECOND / 60)
#define MAX_TICKS 8 // Per call. Any longer backlog is dropped.
#define INPUT_SAVE_NS SDL_SECONDS_TO_NS(1) // Shortest time between saves while playing.
#define IDLE_SAVE_NS SDL_SECONDS_TO_NS(5)  // The same when only time has passed.
#define BLANK_NS SDL_SECONDS_TO_NS(2)      // Longest the screen may refuse frames.

// From docs/preview-protocol.md.
enum { ABI = 2, HEADER = 8, HELD_POINTER = 5, SUSPENDED = 10, PAUSE_REQUEST = 35 };
enum { OP_RENDER, OP_DOWN, OP_UP, OP_CANCEL, OP_NEW_GAME, OP_HELP, OP_SUSPEND, OP_RESUME };
#define OFFSTAGE UINT32_MAX
#define ANY_TICK UINT32_MAX

// Contact ids. Whatever can hold a press has its own, so nothing else can end it.
enum { MOUSE = 1, TAP = 2, SPACE_KEY = 3, UP_KEY = 4, FIRST_FINGER = 5 };
#define FIRST_PAD 0x80000000u // Fingers stay below.

typedef struct {
    uint32_t ticks, op, x, y, pointer;
} Request;

typedef struct {
    SDL_Window *window;
    SDL_GLContext context;
    Renderer *renderer;
    Game *game;
    Save save;

    uint32_t frames[2][REND_WORDS];
    uint32_t *frame, *next; // The accepted frame, all zeros before the first, and space for a candidate.
    Uint64 clock;           // Time already simulated.
#ifdef SDL_PLATFORM_MACOS
    Uint64 swapped;         // When the last swap finished.
    bool at_120hz;          // The window's display mode, cached because tick_wait() needs it.
#endif
    bool paused;
    bool suspended;  // Out of sight. The game has been told, and nothing runs or draws.
    bool dirty;      // The accepted frame is not on screen.
    bool previewing; // The renderer has yet to show its first frame.
    Uint64 blank_since; // First of the unbroken run of frames that failed to show, or 0.

    Uint64 saved_at;
    bool touched;  // Input was accepted since then.
    bool unsaved;  // The last save failed.
    int titled;    // Which title the window has.

    bool recovered; // A new game has already replaced one that stopped working.
    bool quit;
    char notice[REND_ERROR]; // To show once the game is on screen.
    char fatal[REND_ERROR];  // Why the player is closing, if something failed.
} Player;

static void give_up(Player *p, const char *why) {
    if (!p->fatal[0]) SDL_snprintf(p->fatal, sizeof p->fatal, "%s", why);
    p->quit = true;
}

static void show_message(Player *p, SDL_MessageBoxFlags kind, const char *summary, const char *why) {
    char text[REND_ERROR + 256];
    SDL_snprintf(text, sizeof text, "%s\n\n%s", summary, why);
    SDL_Log("rend: %s: %s", summary, why);
    if (!SDL_ShowSimpleMessageBox(kind, REND_TITLE, text, p->window)) SDL_Log("rend: no message box: %s", SDL_GetError());
}

// Game

static bool running(const Player *p) { return !p->paused && !p->suspended; }

// Runs the game into p->next. Nothing accepted changes. A null state starts a new game.
static bool evaluate(Player *p, const uint32_t *state, Request r, bool paused, char *err) {
    uint32_t input[HEADER + REND_STATE] = {ABI, r.ticks, r.op, r.x, r.y, r.pointer, ANY_TICK, paused};
    if (state) memcpy(input + HEADER, state, REND_STATE * sizeof *state);
    return game_frame(p->game, input, p->next, err);
}

// Makes the candidate in p->next the accepted frame.
static void adopt(Player *p, bool paused, bool new_game) {
    if (new_game || !running(p)) p->clock = SDL_GetTicksNS(); // Time before either belongs to neither.
    uint32_t *old = p->frame;
    p->frame = p->next;
    p->next = old;
    p->paused = paused;
    p->dirty = true;
}

// After a pause request the frame is drawn again in the new mode, as in the preview hosts.
static bool take_turn(Player *p, Request r, bool paused, char *err) {
    if (!evaluate(p, p->frame, r, paused, err)) return false;
    if (p->next[PAUSE_REQUEST]) {
        paused = !paused;
        if (!evaluate(p, p->next, (Request){0}, paused, err)) return false;
    }
    adopt(p, paused, r.op == OP_NEW_GAME);
    return true;
}

// Draws a state into p->next without its press or suspension. Those also live in a device or a
// window, which a save cannot bring back. The game does the ending, so its rules hold.
static bool settle(Player *p, const uint32_t *state, char *err) {
    Request r = {0};
    if (state[HELD_POINTER]) r = (Request){.op = OP_CANCEL, .x = OFFSTAGE, .y = OFFSTAGE, .pointer = state[HELD_POINTER]};
    if (!evaluate(p, state, r, p->paused, err)) return false;
    if (p->next[SUSPENDED] && !evaluate(p, p->next, (Request){.op = OP_RESUME}, p->paused, err)) return false;
    if (!p->next[HELD_POINTER] && !p->next[SUSPENDED]) return true;
    SDL_snprintf(err, REND_ERROR, "the game kept a held press or a suspension");
    return false;
}

static void save_game(Player *p) {
    if (!p->frame[0]) return;
    char err[REND_ERROR] = "";
    const uint32_t *state = p->frame;
    bool settled = !state[HELD_POINTER] && !state[SUSPENDED];
    if (!settled && (settled = settle(p, state, err))) state = p->next;
    bool saved = settled && save_write(&p->save, state);
    if (!saved && !p->unsaved) SDL_Log("rend: progress is not being saved: %s", settled ? SDL_GetError() : err);
    p->unsaved = !saved;
    p->touched = false;
    p->saved_at = SDL_GetTicksNS();
}

static void save_when_due(Player *p) {
    Uint64 age = SDL_GetTicksNS() - p->saved_at;
    if (age >= (p->touched ? INPUT_SAVE_NS : IDLE_SAVE_NS)) save_game(p);
}

static void new_game(Player *p) {
    char err[REND_ERROR] = "";
    if (evaluate(p, NULL, (Request){0}, p->paused, err)) adopt(p, p->paused, true);
    else give_up(p, err);
}

// Sets aside the save of a game that cannot go on, and starts a new one.
static void start_over(Player *p, const char *why) {
    SDL_snprintf(p->notice, sizeof p->notice, "%s", why);
    save_reject(&p->save);
    p->frame[0] = 0; // Never saved again, even if there is no new game.
    new_game(p);
}

static void continue_game(Player *p) {
    char err[REND_ERROR] = "";
    uint32_t state[REND_STATE];
    SaveStatus status = save_read(&p->save, state, err);
    if (status == SAVE_NONE) new_game(p);
    else if (status == SAVE_FOUND && settle(p, state, err)) adopt(p, p->paused, true);
    else start_over(p, err);
}

// Clock

#ifdef SDL_PLATFORM_MACOS
// Includes 119.88 Hz. An unknown rate is 0 and a missing mode is null.
static void update_display(Player *p) {
    const SDL_DisplayMode *mode = SDL_GetCurrentDisplayMode(SDL_GetDisplayForWindow(p->window));
    p->at_120hz = mode && mode->refresh_rate >= 119 && mode->refresh_rate <= 121;
}
#endif

// Nanoseconds until the next tick may run, or 0 if it may run now.
static Sint64 tick_wait(const Player *p, Uint64 now) {
    Uint64 elapsed = now - p->clock, ready = TICK_NS;
#ifdef SDL_PLATFORM_MACOS
    // At 120 Hz, starting too soon after a swap can alternate 8 and 25 ms frames. Half a tick after
    // it keeps them even, and a second due tick ends the wait. platform/desktop/main.c measured this.
    if (p->at_120hz && p->swapped) {
        Sint64 even = (Sint64)(p->swapped + TICK_NS / 2 - p->clock); // Negative for an old swap.
        if (even > (Sint64)TICK_NS) ready = SDL_min((Uint64)even, 2 * TICK_NS);
    }
#endif
    return elapsed < ready ? (Sint64)(ready - elapsed) : 0;
}

static void advance_clock(Player *p) {
    if (!running(p)) return; // adopt() and suspend() restart the clock.
    Uint64 now = SDL_GetTicksNS();
    if (tick_wait(p, now)) return;
    Uint64 ticks = (now - p->clock) / TICK_NS;
    p->clock += ticks * TICK_NS;
    if (ticks > MAX_TICKS) {
        ticks = MAX_TICKS;
        p->clock = now;
    }
    char err[REND_ERROR] = "";
    if (take_turn(p, (Request){.ticks = (uint32_t)ticks}, p->paused, err)) return;
    if (p->recovered) {
        give_up(p, err);
        return;
    }
    p->recovered = true;
    start_over(p, err);
}

// Screen

// The bundle sits beside the program, in an Apple app's resources, or among Android's assets.
static bool bundle_path(char *path, const char *name, char *err) {
#ifdef SDL_PLATFORM_ANDROID
    const char *base = ""; // SDL_IOFromFile looks up relative paths in the assets.
#else
    const char *base = SDL_GetBasePath();
    if (!base) {
        SDL_snprintf(err, REND_ERROR, "cannot find the game's folder: %s", SDL_GetError());
        return false;
    }
#endif
    if (SDL_snprintf(path, REND_PATH, "%sgame/%s", base, name) < REND_PATH) return true;
    SDL_snprintf(err, REND_ERROR, "the path of the game's folder is too long: %.400s", base);
    return false;
}

// The renderer checks its first frame in full, so that one is a preview until it is on screen.
static bool prepare_renderer(Player *p, char *err) {
    Assets assets = {.material = REND_MATERIAL};
    if (!bundle_path(assets.vertex, "stage.vert", err) || !bundle_path(assets.fragment, "stage.frag", err) ||
        !bundle_path(assets.atlas, "atlas.png", err)) return false;
#ifndef REND_SPRITES
    if (!bundle_path(assets.lake, "lake.png", err)) return false;
#endif
    p->renderer = renderer_create(err);
    if (!p->renderer || !renderer_prepare(p->renderer, &assets, err)) return false;
    renderer_preview(p->renderer);
    p->previewing = p->dirty = true;
    return true;
}

// Android made a new GL context, so everything in the old one is gone.
static void rebuild_renderer(Player *p) {
    char err[REND_ERROR] = "";
    renderer_forget(p->renderer);
    p->renderer = NULL;
    p->context = SDL_GL_GetCurrentContext();
    if (!p->context) {
        give_up(p, "Could not restore the graphics context.");
        return;
    }
    if (!prepare_renderer(p, err)) give_up(p, err);
}

static bool draw(Player *p, char *err) {
    int width, height;
    if (!SDL_GetWindowSizeInPixels(p->window, &width, &height)) {
        SDL_snprintf(err, REND_ERROR, "window size: %s", SDL_GetError());
        return false;
    }
    if (!renderer_draw(p->renderer, p->frame, width, height, NULL, err)) return false;
    if (SDL_GL_SwapWindow(p->window)) return true;
    SDL_snprintf(err, REND_ERROR, "window swap: %s", SDL_GetError());
    return false;
}

static void update_title(Player *p) {
    int title = 1 + p->paused + 2 * p->unsaved;
    if (title == p->titled) return;
    char text[REND_ERROR];
    SDL_snprintf(text, sizeof text, "%s%s%s", REND_TITLE, p->paused ? " | Paused" : "",
                 p->unsaved ? " | Progress is not being saved" : "");
    SDL_SetWindowTitle(p->window, text);
    p->titled = title;
}

// A window can refuse a frame while it changes. One that keeps refusing would stay black.
static void present(Player *p) {
    char err[REND_ERROR] = "";
    if (!draw(p, err)) {
        Uint64 now = SDL_GetTicksNS();
        if (!p->blank_since) {
            p->blank_since = now;
            SDL_Log("rend: %s", err);
        } else if (now - p->blank_since > BLANK_NS) {
            give_up(p, err);
        }
        return; // Still dirty, so it is tried again.
    }
#ifdef SDL_PLATFORM_MACOS
    p->swapped = SDL_GetTicksNS();
#endif
    if (p->previewing) renderer_commit(p->renderer);
    p->previewing = p->dirty = false;
    p->blank_since = 0;
    update_title(p);
}

// Device input

static bool interact(Player *p, Request r, bool paused) {
    if (p->suspended) return false;
    char err[REND_ERROR] = "";
    if (!take_turn(p, r, paused, err)) {
        SDL_Log("rend: input refused: %s", err);
        return false;
    }
    p->touched = true;
    return true;
}

// A press has to start on the stage. Only its own contact ends it, wherever that is by then.
static void contact(Player *p, uint32_t op, uint32_t pointer, uint32_t x, uint32_t y) {
    if (op == OP_DOWN ? x != OFFSTAGE : p->frame[HELD_POINTER] == pointer)
        interact(p, (Request){.op = op, .x = x, .y = y, .pointer = pointer}, p->paused);
}

// Takes window coordinates, not pixels. The black bars are OFFSTAGE, except in an arcade game. There
// the whole window is the button, and they count as the middle of the stage.
static void window_contact(Player *p, uint32_t op, uint32_t pointer, float x, float y) {
    uint32_t stage_x = REND_ARCADE ? STAGE_W / 2 : OFFSTAGE;
    uint32_t stage_y = REND_ARCADE ? STAGE_H / 2 : OFFSTAGE;
    int width, height, pixels_w, pixels_h;
    if (SDL_GetWindowSize(p->window, &width, &height) && width > 0 && height > 0 &&
        SDL_GetWindowSizeInPixels(p->window, &pixels_w, &pixels_h) && pixels_w > 0 && pixels_h > 0) {
        SDL_Point stage = frame_stage(p->frame);
        SDL_Rect view = stage_viewport(stage, pixels_w, pixels_h);
        double px = (double)x * pixels_w / width - view.x;
        double py = (double)y * pixels_h / height - view.y;
        if (px >= 0 && px < view.w && py >= 0 && py < view.h) {
            stage_x = (uint32_t)(px * stage.x / view.w);
            stage_y = (uint32_t)(py * stage.y / view.h);
        }
    }
    contact(p, op, pointer, stage_x, stage_y);
}

static void cancel_press(Player *p) {
    uint32_t pointer = p->frame[HELD_POINTER];
    if (pointer) contact(p, OP_CANCEL, pointer, OFFSTAGE, OFFSTAGE);
}

static void on_finger(Player *p, const SDL_TouchFingerEvent *e, uint32_t op) {
    // Trackpads report fingers too, but those already move the mouse.
    if (SDL_GetTouchDeviceType(e->touchID) != SDL_TOUCH_DEVICE_DIRECT) return;
    int width, height;
    if (!SDL_GetWindowSize(p->window, &width, &height)) return;
    // Some systems number fingers with 64-bit addresses. The remainder keeps those apart.
    uint32_t pointer = FIRST_FINGER + (uint32_t)(e->fingerID % (FIRST_PAD - FIRST_FINGER));
    window_contact(p, op, pointer, e->x * (float)width, e->y * (float)height);
}

// The one button of an arcade game, held for as long as this key or gamepad button is.
static void hold_button(Player *p, uint32_t pointer, bool down) {
    contact(p, down ? OP_DOWN : OP_UP, pointer, STAGE_W / 2, STAGE_H / 2);
}

static void tap(Player *p, uint32_t x, uint32_t y) {
    if (interact(p, (Request){.op = OP_DOWN, .x = x, .y = y, .pointer = TAP}, p->paused))
        interact(p, (Request){.op = OP_UP, .x = x, .y = y, .pointer = TAP}, p->paused);
}

// The two taps and their positions are part of the control contract for Wispwake.
static void tap_left(Player *p) { tap(p, 345, 290); }
static void tap_right(Player *p) { tap(p, 615, 290); }

static void toggle_pause(Player *p) { interact(p, (Request){.op = OP_RENDER}, !p->paused); }

static void on_key(Player *p, const SDL_KeyboardEvent *e) {
    uint32_t button = 0;
    if (REND_ARCADE) button = e->key == SDLK_SPACE ? SPACE_KEY : e->key == SDLK_UP ? UP_KEY : 0;
    if (!e->down) {
        if (button) hold_button(p, button, false);
        return;
    }
    // Leave system shortcuts such as Command-H alone.
    if (e->repeat || (e->mod & (SDL_KMOD_CTRL | SDL_KMOD_ALT | SDL_KMOD_GUI))) return;
    if (button) hold_button(p, button, true);
    else if (e->key == SDLK_R) interact(p, (Request){.op = OP_NEW_GAME}, p->paused);
    if (REND_ARCADE) return;
    switch (e->key) {
    case SDLK_A: case SDLK_LEFT: tap_left(p); break;
    case SDLK_D: case SDLK_RIGHT: tap_right(p); break;
    case SDLK_SPACE: toggle_pause(p); break;
    case SDLK_H: case SDLK_ESCAPE: interact(p, (Request){.op = OP_HELP}, p->paused); break;
    default: break;
    }
}

static void on_pad(Player *p, const SDL_GamepadButtonEvent *e) {
    if (REND_ARCADE) {
        if (e->button != SDL_GAMEPAD_BUTTON_SOUTH) return;
        // SDL also releases the buttons of an unplugged gamepad. Nobody let go, so off_pad() cancels instead.
        if (!e->down && !SDL_GamepadConnected(SDL_GetGamepadFromID(e->which))) return;
        hold_button(p, FIRST_PAD + e->which, e->down);
    } else if (e->down) {
        if (e->button == SDL_GAMEPAD_BUTTON_SOUTH) tap_left(p);
        else if (e->button == SDL_GAMEPAD_BUTTON_EAST) tap_right(p);
        else if (e->button == SDL_GAMEPAD_BUTTON_START) toggle_pause(p);
    }
}

static void off_pad(Player *p, SDL_JoystickID id) {
    contact(p, OP_CANCEL, FIRST_PAD + id, OFFSTAGE, OFFSTAGE);
    SDL_CloseGamepad(SDL_GetGamepadFromID(id));
}

static void on_event(Player *p, const SDL_Event *e) {
    switch (e->type) {
    case SDL_EVENT_QUIT: p->quit = true; break;
    case SDL_EVENT_RENDER_DEVICE_RESET: rebuild_renderer(p); break;
    case SDL_EVENT_WINDOW_EXPOSED:
    case SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED: p->dirty = true; break;
#ifdef SDL_PLATFORM_MACOS
    case SDL_EVENT_WINDOW_DISPLAY_CHANGED:
    case SDL_EVENT_DISPLAY_CURRENT_MODE_CHANGED: update_display(p); break;
#endif
    case SDL_EVENT_WINDOW_FOCUS_LOST: cancel_press(p); break;
    case SDL_EVENT_KEY_DOWN:
    case SDL_EVENT_KEY_UP: on_key(p, &e->key); break;
    case SDL_EVENT_MOUSE_BUTTON_DOWN:
    case SDL_EVENT_MOUSE_BUTTON_UP:
        if (e->button.button == SDL_BUTTON_LEFT)
            window_contact(p, e->button.down ? OP_DOWN : OP_UP, MOUSE, e->button.x, e->button.y);
        break;
    case SDL_EVENT_FINGER_DOWN: on_finger(p, &e->tfinger, OP_DOWN); break;
    case SDL_EVENT_FINGER_UP: on_finger(p, &e->tfinger, OP_UP); break;
    case SDL_EVENT_FINGER_CANCELED: on_finger(p, &e->tfinger, OP_CANCEL); break;
    case SDL_EVENT_GAMEPAD_ADDED: SDL_OpenGamepad(e->gdevice.which); break;
    case SDL_EVENT_GAMEPAD_REMOVED: off_pad(p, e->gdevice.which); break;
    case SDL_EVENT_GAMEPAD_BUTTON_DOWN:
    case SDL_EVENT_GAMEPAD_BUTTON_UP: on_pad(p, &e->gbutton); break;
    default: break;
    }
}

// Lifetime

static void suspend(Player *p, bool suspended) {
    if (p->suspended == suspended) return;
    p->suspended = false; // Or the game would not be told.
    interact(p, (Request){.op = suspended ? OP_SUSPEND : OP_RESUME}, p->paused);
    p->suspended = suspended;
    if (suspended) save_game(p); // A phone may end the player at any time from here.
    p->clock = SDL_GetTicksNS();
    p->blank_since = 0;
    p->dirty = true;
}

#ifdef REND_MOBILE
// Lifecycle events never reach the queue. SDL sends them on this thread, while it pumps events.
// Android's UI thread sends others through here too, which must not touch the player.
static bool SDLCALL watch_event(void *data, SDL_Event *e) {
    Player *p = data;
    switch (e->type) {
    case SDL_EVENT_WILL_ENTER_BACKGROUND:
        suspend(p, true);
#ifdef SDL_PLATFORM_IOS
        // iOS requires pending GL work to finish before the app enters the background.
        if (SDL_GL_GetCurrentContext()) glFinish();
#endif
        break;
    case SDL_EVENT_DID_ENTER_FOREGROUND: suspend(p, false); break;
    case SDL_EVENT_TERMINATING: p->quit = true; break;
    default: break;
    }
    return true;
}
#else
// Redraws exposed windows at once. macOS holds the event loop during a live resize,
// so waiting for the queue would leave the picture stretched.
static bool SDLCALL watch_event(void *data, SDL_Event *e) {
    Player *p = data;
    if (e->type == SDL_EVENT_WINDOW_EXPOSED && !p->suspended) present(p);
    return true;
}

static bool out_of_sight(const Player *p) {
    return SDL_GetWindowFlags(p->window) & (SDL_WINDOW_HIDDEN | SDL_WINDOW_MINIMIZED | SDL_WINDOW_OCCLUDED);
}
#endif

// Sleeps until the next tick may run or an event arrives, and at most a second, so that a save
// that is due is noticed.
static void wait_for_work(const Player *p) {
#ifdef REND_MOBILE
    if (p->suspended) {
#ifdef SDL_PLATFORM_IOS
        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 1.0, true); // Wake for a lifecycle event.
#endif
        // Android blocks in the next pump until the player returns.
        return;
    }
#endif
    Sint64 wait = running(p) ? tick_wait(p, SDL_GetTicksNS()) : SDL_NS_PER_SECOND;
    if (!wait) return;
#ifdef SDL_PLATFORM_IOS
    // SDL's own wait here polls every millisecond. Touches arrive through the run loop. SDL reads
    // keyboards and gamepads outside it, so look for those every tick.
    CFRunLoopRunInMode(kCFRunLoopDefaultMode, (double)SDL_min(wait, (Sint64)TICK_NS) / SDL_NS_PER_SECOND, true);
#else
    // SDL counts in milliseconds. Rounding up wakes once per tick, and the clock carries no error over.
    SDL_WaitEventTimeout(NULL, (Sint32)((wait + SDL_NS_PER_MS - 1) / SDL_NS_PER_MS));
#endif
}

static void show_notice(Player *p) {
    show_message(p, SDL_MESSAGEBOX_WARNING, "Your game could not be continued, so a new one has started.", p->notice);
    p->notice[0] = '\0';
    p->clock = SDL_GetTicksNS();
}

static void cycle(Player *p) {
    SDL_Event event;
    while (!p->quit && SDL_PollEvent(&event)) on_event(p, &event);
    if (p->quit) return;
#ifndef REND_MOBILE
    suspend(p, out_of_sight(p));
#endif
    advance_clock(p);
    if (!p->quit && !p->suspended) {
        if (p->dirty) present(p);
        if (p->notice[0] && !p->dirty) show_notice(p);
        save_when_due(p);
    }
    if (!p->quit) wait_for_work(p);
}

static bool open_window(Player *p, char *err) {
    SDL_SetHint(SDL_HINT_TOUCH_MOUSE_EVENTS, "0");
    SDL_SetHint(SDL_HINT_MOUSE_TOUCH_EVENTS, "0");
    SDL_SetHint(SDL_HINT_PEN_TOUCH_EVENTS, "0"); // A pen acts as the mouse.
    SDL_SetAppMetadata(REND_TITLE, NULL, REND_ID);
    if (!SDL_Init(SDL_INIT_VIDEO)) goto failed;
    // Both bundled control schemes use edges only. Motion must not wake a paused game.
    SDL_SetEventEnabled(SDL_EVENT_MOUSE_MOTION, false);
    SDL_SetEventEnabled(SDL_EVENT_FINGER_MOTION, false);
    if (!SDL_InitSubSystem(SDL_INIT_GAMEPAD)) SDL_Log("rend: no gamepads: %s", SDL_GetError());

    int width = STAGE_W, height = STAGE_H;
    SDL_WindowFlags flags = SDL_WINDOW_OPENGL | SDL_WINDOW_RESIZABLE | SDL_WINDOW_HIGH_PIXEL_DENSITY;
#if defined(SDL_PLATFORM_IOS) && TARGET_OS_SIMULATOR
    flags &= ~SDL_WINDOW_HIGH_PIXEL_DENSITY; // It draws OpenGL ES in software, too slowly for a 3x screen.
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
#ifdef SDL_PLATFORM_MACOS
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 4);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 1);
#else
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3); // All that draw.c needs.
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 3);
#endif
    SDL_Rect area;
    // Leave room for the title bar.
    if (SDL_GetDisplayUsableBounds(SDL_GetPrimaryDisplay(), &area) && area.w >= 1152 && area.h >= 648 + 40) {
        width = 1152;
        height = 648;
    }
#endif
    p->window = SDL_CreateWindow(REND_TITLE, width, height, flags);
    if (!p->window) goto failed;
#ifndef REND_MOBILE
    SDL_SetWindowMinimumSize(p->window, STAGE_W / 2, STAGE_H / 2);
#endif
    p->context = SDL_GL_CreateContext(p->window);
    if (!p->context) goto failed;
    if (!SDL_GL_SetSwapInterval(1)) SDL_Log("rend: no vertical sync: %s", SDL_GetError());
#ifdef SDL_PLATFORM_MACOS
    update_display(p);
#endif
    return true;

failed:
    SDL_snprintf(err, REND_ERROR, "window: %s", SDL_GetError());
    return false;
}

static bool start(Player *p, char *err) {
    char module[REND_PATH];
    if (!open_window(p, err) || !prepare_renderer(p, err) || !bundle_path(module, "game.wasm", err)) return false;
    p->game = game_load(module, err);
    if (!p->game) return false;
    // A game with nowhere to save still plays.
    char reason[REND_ERROR] = "";
    p->unsaved = !save_open(&p->save, REND_ID, reason);
    if (p->unsaved) SDL_Log("rend: progress is not being saved: %s", reason);
    continue_game(p);
    return true;
}

int main(int argc, char **argv) {
    (void)argc, (void)argv;
    static Player player;
    Player *p = &player;
    memset(p, 0, sizeof *p); // Android can run main again in the same process.
    p->frame = p->frames[0];
    p->next = p->frames[1];

    char err[REND_ERROR] = "";
    if (start(p, err)) {
        SDL_AddEventWatch(watch_event, p);
        while (!p->quit) cycle(p);
        SDL_RemoveEventWatch(watch_event, p);
        save_game(p);
    } else {
        give_up(p, err);
    }
    bool failed = p->fatal[0];
    if (failed) show_message(p, SDL_MESSAGEBOX_ERROR, "The game has to close.", p->fatal);

    if (p->game) game_destroy(p->game);
    if (p->renderer) {
        if (p->suspended || SDL_GL_GetCurrentContext() != p->context) renderer_forget(p->renderer);
        else renderer_destroy(p->renderer);
    }
    if (p->context) SDL_GL_DestroyContext(p->context);
    if (p->window) SDL_DestroyWindow(p->window);
    SDL_Quit();
#ifdef SDL_PLATFORM_IOS
    exit(failed); // SDL keeps an iOS app open after main() returns.
#endif
    return failed;
}
