// The portable SDL shell for a game session. Blood owns the clock, controls, game
// and decisions about what to save or record. The host owns devices and files.
#define SDL_MAIN_USE_CALLBACKS 1
#include "stage.h"
#include "cartridge.h"
#include "../portable/session.h"
#include "../native/macos/pixel_tape.h"
_Static_assert(TAPE_WORLD_WORDS == SESSION_WORDS && SESSION_WORDS > 0, "the recording must hash the complete world");
#ifdef TAPE_MESSAGE_WORDS
#include "messages.h"
#ifdef REND_STREAM
#include "pictures.h"
#else
#define SESSION_PLACES 0
#endif
enum { NOTES = 32, REQUEST = NOTES + 2, INBOX = REQUEST + TAPE_MESSAGE_WORDS };
#ifndef SESSION_POSED // how many words engine/src/poses.blood has behind the inbox
#define SESSION_POSED 0
#endif
#ifdef REND_KEYBOARD // engine/src/keyboard.blood keeps two words behind those
enum { KEPT = INBOX + TAPE_BATCH + SESSION_POSED + 2 };
#else
enum { KEPT = INBOX + TAPE_BATCH + SESSION_POSED };
#endif
#ifdef SESSION_SERVER // after the inbox and before the picture places, as engine/src/server.blood lays it out
enum { TURN = KEPT, ASKED, ASKS, FACTS = ASKS + SESSION_ASKS };
_Static_assert(SESSION_HISTORY == TURN + SESSION_SERVER + SESSION_PLACES, "wrong message buffers");
#else
_Static_assert(SESSION_HISTORY == KEPT + SESSION_PLACES, "wrong message buffers");
#endif
#endif
#ifdef SESSION_FACTS
static const uint32_t rows_of[SESSION_FACTS] = SESSION_ROWS, wide_of[SESSION_FACTS] = SESSION_WIDE;
#endif
#if defined(REND_QUADS)
#include "quads.h"
#ifdef REND_PIECES
#include "pieces.h"
#endif
#ifdef REND_LIBRARY
#include "named.h"
#endif
#elif defined(REND_PACKED)
#include "packet_resources.h"
#endif
#include <SDL3/SDL_main.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

enum { FLAGS, KEYS, PROFILE, CUES, VISIBLE, ROUTE, HELD };
enum { RECORD = 1, SAVE = 2, RELEASE = 4, DIRTY = 8, SMOOTH = 16, MUTED = 64, RESTART = 128, CANCEL = 2048 };
enum { SEEDED, LIVE, DEMO, REPLAY };
enum { PLAYER, SPECTATOR, RECORDING };
enum { WIDTH = SESSION_WIDTH, HEIGHT = SESSION_HEIGHT, PACE = 2, TAPS = 1, OUTPUTS = 16 };
static const uint32_t bindings[SDL_SCANCODE_COUNT] = SESSION_KEYS;

typedef struct {
    SDL_FingerID id;
    bool active, stick, pointer;
    int x, y;
    uint32_t keys;
} Finger;

#ifdef TAPE_FINGERS
// A short tap can still be waiting for two ticks after the device has let go.
typedef struct {
    SDL_TouchID device;
    SDL_FingerID id;
    uint32_t first, now, sent;
} Contact;
enum { TOUCHES = 2, DOWN = 1 << 28, LEFT = 2 << 28, CANCELED = 3 << 28 };
#endif

#ifdef TAPE_WHEEL
typedef struct {
    uint32_t place;
    double across, down;
} Turn;
#endif

#ifdef REND_AXES
enum { AXES = 9, AXES_KNOWN = 3, AXES_MESSAGE = 5 }; // What engine/src/axes.blood keeps for a host, and where.
#endif

#ifdef REND_KEYBOARD
static const uint32_t apart[SDL_SCANCODE_COUNT] = SESSION_KEYBOARD; // The keys with a word of their own.
enum { BOARD_FRESH, BOARD_MESSAGE = 2, BOARD_KEYS = 4, BOARD }; // What engine/src/keyboard.blood leaves for a host. Presses are at TAPS.
#endif

typedef struct {
    Game *game;
    Slice run, history, previous, output, wall, frame, art, pace;
#ifdef REND_AXES
    Slice axes;
    bool away; // Another window has the focus.
#endif
#ifdef REND_KEYBOARD
    Slice board;
#endif
#ifdef REND_OPENING
    Slice clears;
    bool presented;
#endif
    uint32_t out[OUTPUTS], seed, access, source, x, y, route, shown, pad, locked;
    bool dirty, suspended, mouse, fixed_seed, down[SDL_SCANCODE_COUNT], until_end, done, use_timer;
#if SESSION_AWAY
    bool pointed; // The mouse is known to be at x and y.
#endif
#if defined(SDL_PLATFORM_ANDROID) && defined(REND_PACKED)
    bool repost;
#endif
    Finger fingers[10];
#ifdef TAPE_FINGERS
    Contact contacts[TAPE_FINGERS];
#endif
#ifdef TAPE_WHEEL
    Turn turns[2]; // scroll, then pinch
#endif
    PixelTape capture, watch;
#ifdef TAPE_MESSAGE_WORDS
#ifdef TAPE_SCREEN
    int width, height;
#endif
    uint32_t pending[(2 + TAPE_MESSAGE_WORDS) * TAPE_QUEUE + 1], used, count; // zero without a queue
    RendSend send;
    RendRest rest;
    bool resting;
#endif
#if TAPE_QUEUE
    RendTick asks; // before a tick of live play takes what waits
#endif
#ifdef SESSION_SERVER
    RendAsked asked;
    uint32_t runs;
#endif
#ifdef SESSION_FACTS
    uint32_t wanted[SESSION_FACT_WORDS], totals[SESSION_FACTS];
    uint32_t told, fresh; // one bit for each, ever and since the last tick
    bool known; // whether the world is the one that `turn` counts for
    uint32_t turn, before, sent;
#endif
    uint32_t played, saved;
    char error[REND_ERROR], folder[REND_PATH];
    SDL_Window *window;
    SDL_Gamepad *controller;
    uint64_t last;
    double interval;
    unsigned fast_left, fast_pairs;
#ifdef REND_PACKED
    SDL_GLContext gl;
#ifdef REND_QUADS
    Quads *renderer;
#ifdef REND_STREAM
    Pictures *pictures;
#endif
#ifdef REND_PIECES
    Pieces *pieces;
#endif
#if defined(REND_PIECES) || defined(REND_LIBRARY)
    bool drawn; // by the last callback
#endif
#else
    Renderer *renderer;
#endif
#else
    SDL_Renderer *renderer;
    SDL_Texture *texture;
#endif
#if SESSION_CUES
    SDL_AudioStream *audio[SESSION_CUES];
#endif
} Player;

#ifdef TAPE_MESSAGE_WORDS
static bool is_resting(Player *p) {
    enum { WAIT = 1024, WON = 16384, LOST = 32768 };
    return p->suspended || p->error[0] || p->source != PLAYER || (p->out[FLAGS] & (WAIT | WON | LOST));
}

static void report_rest(Player *p) {
    bool resting = is_resting(p);
    if (resting == p->resting) return;
    p->resting = resting;
    if (p->rest) p->rest(p, resting);
}

void rend_on_rest(void *state, RendRest rest) {
    Player *p = state;
    p->resting = is_resting(p);
    p->rest = rest;
    if (rest) rest(p, p->resting);
}
#endif

static bool problem(Player *p, const char *why) {
    if (!p->error[0]) SDL_snprintf(p->error, sizeof p->error, "%s", why);
#ifdef TAPE_MESSAGE_WORDS
    report_rest(p);
#endif
    return false;
}

static bool path(char *dst, const char *leaf) {
#ifdef SDL_PLATFORM_ANDROID
    const char *base = "";
#else
    const char *base = SDL_GetBasePath();
#endif
    return base && SDL_snprintf(dst, REND_PATH, "%sgame/%s", base, leaf) < REND_PATH;
}

// The VM checks each method's signature. Do not retain any guest pointer across
// a call, since allocating a buffer can move the whole linear memory.
static uint32_t ask(Player *p, Method method, uint32_t *cells, size_t count) {
    if (p->error[0] || !vm_call(p->game, method, cells, count, p->error)) return 0;
    return cells[0];
}

#define PART(slice) (slice).at, (slice).words
#define WORLD(slice) (slice).at, SESSION_WORLD_SPAN // A struct counts as one element, a world of words as all of them.
#define STATE WORLD(p->run), PART(p->history), WORLD(p->previous), PART(p->output)
#define CALL(method, ...) ask(p, method, (uint32_t[]){__VA_ARGS__}, sizeof((uint32_t[]){__VA_ARGS__}) / sizeof(uint32_t))

static bool load_game(Player *p) {
    char file[REND_PATH];
    if (!path(file, "game.wasm")) return problem(p, "Cannot locate game.wasm");
    p->game = game_load(file, p->error);
    if (!p->game) return false;
    size_t bytes = 0;
    void *data = NULL;
    if (SESSION_ART) {
        if (!path(file, "game.bin")) return problem(p, "Cannot locate game.bin");
        SDL_IOStream *in = SDL_IOFromFile(file, "rb");
        Sint64 size = in ? SDL_GetIOSize(in) : -1;
        if (size > 0 && size <= 16 * 1024 * 1024 && size % 4 == 0) data = SDL_LoadFile_IO(in, &bytes, false);
        if (in) SDL_CloseIO(in);
        if (!data || bytes != (size_t)size) {
            SDL_free(data);
            return problem(p, "Invalid session artwork");
        }
    }
#define BUFFER(name, words) vm_slice(p->game, #name, (words), &p->name, p->error)
    unsigned wall = SESSION_BACKDROP ? WIDTH * HEIGHT : 0;
#ifdef SESSION_RESIDENCY
    wall = 1; // Typed quad games have no backdrop in this buffer.
#endif
    bool ready =
#ifdef REND_OPENING
        BUFFER(clears, CLEAR_WORDS) &&
#endif
#ifdef REND_AXES
        BUFFER(axes, AXES) &&
#endif
#ifdef REND_KEYBOARD
        BUFFER(board, BOARD) &&
#endif
        BUFFER(run, SESSION_WORDS) && BUFFER(history, SESSION_HISTORY) &&
        BUFFER(previous, SESSION_WORDS) && BUFFER(output, OUTPUTS) && BUFFER(pace, PACE) &&
        BUFFER(wall, wall) && BUFFER(frame, SESSION_FRAME_WORDS) &&
        BUFFER(art, (uint32_t)(bytes / 4));
#undef BUFFER
    if (ready && data) memcpy(vm_view(p->game, p->art), data, bytes);
    SDL_free(data);
    if (!ready) return false;
#ifdef REND_PIECES
    if (!path(file, "")) return problem(p, "Cannot locate pieces.bin");
    p->pieces = pieces_open(p->game, (Slice){WORLD(p->run)}, file, p->error);
    if (!p->pieces) return false;
#endif
#ifdef REND_LIBRARY
    if (!path(file, "")) return problem(p, "Cannot locate library.bin");
    if (!named_open(p->game, (Slice){WORLD(p->run)}, file, p->error)) return false;
#endif
    return CALL(VM_PREPARE, PART(p->art), PART(p->wall)) == 1 || problem(p, "rend_prepare refused the artwork");
}

static bool pref(Player *p, char *file, const char *name) {
    if (!p->folder[0]) {
        char *folder = SDL_GetPrefPath("Rend", SESSION_ID);
        if (folder && SDL_strlen(folder) < sizeof p->folder) SDL_strlcpy(p->folder, folder, sizeof p->folder);
        SDL_free(folder);
    }
    return p->folder[0] && SDL_snprintf(file, REND_PATH, "%s%s", p->folder, name) < REND_PATH;
}

static bool load_profile(Player *p) {
    char file[REND_PATH];
    if (!pref(p, file, "profile.bin")) return problem(p, "No profile folder");
    SDL_PathInfo info;
    if (!SDL_GetPathInfo(file, &info)) return true;
    uint32_t words[2];
    SDL_IOStream *in = SDL_IOFromFile(file, "rb");
    bool valid = in && info.size == sizeof words && SDL_ReadIO(in, words, sizeof words) == sizeof words;
    if (in) SDL_CloseIO(in);
    if (!valid || words[1] != ~words[0] || (words[0] & ~TAPE_MAX_PROFILE)) return problem(p, "Invalid saved profile");
    p->saved = words[0];
    return true;
}

static void save_profile(Player *p) {
    if (p->access != LIVE || p->out[PROFILE] == p->saved) return;
    uint32_t words[] = {p->out[PROFILE], ~p->out[PROFILE]};
    char file[REND_PATH], temp[REND_PATH];
    if (pref(p, file, "profile.bin") && pref(p, temp, "profile.tmp") &&
        SDL_SaveFile(temp, words, sizeof words) && SDL_RenamePath(temp, file)) p->saved = words[0];
    else SDL_Log("Rend could not save progress: %s", SDL_GetError());
}

static void recording(Player *p) {
    char file[REND_PATH], leaf[80];
    size_t bytes = 0;
    const uint32_t *data = tape_bytes(&p->capture, vm_view(p->game, p->run), &bytes);
    SDL_snprintf(leaf, sizeof leaf, "run-%08x-%llu.%s", p->seed, (unsigned long long)SDL_GetTicksNS(), SESSION_TAPE_EXTENSION);
    if (!data || !pref(p, file, leaf) || !SDL_SaveFile(file, data, bytes)) {
        SDL_ShowSimpleMessageBox(SDL_MESSAGEBOX_ERROR, SESSION_DISPLAY, "Could not save the recording.", p->window);
        return;
    }
    SDL_Log("Saved %s", file);
    SDL_ShowSimpleMessageBox(SDL_MESSAGEBOX_INFORMATION, "Recording saved", file, p->window);
}

#ifdef SESSION_SERVER
void rend_on_ask(void *state, RendAsked asked) {
    Player *p = state;
    p->asked = asked;
}

bool rend_answer(void *state, uint32_t run, uint32_t number, uint32_t kind, const uint32_t *words, uint32_t count) {
    Player *p = state;
    if (run != p->runs) return false;
    uint32_t message[TAPE_MESSAGE_WORDS] = { number };
    if (count >= TAPE_MESSAGE_WORDS || (count && !words)) return problem(p, "Check the length of the answer against messages.words.");
    if (count) memcpy(message + 1, words, count * sizeof *words);
    return rend_deliver(p, kind, message, count + 1);
}

static bool dispatch(Player *p) {
    const uint32_t *h = vm_view(p->game, p->history), end = ASKS + h[ASKED];
    for (uint32_t at = ASKS; at < end;) {
        RendAsk ask = { .run = p->runs, .number = h[at + 1], .count = h[at] & INT32_MAX, .latest = h[at] >> 31, .words = h + at + 2 };
        if (!p->asked) return problem(p, "Register rend_on_ask to handle the game's requests.");
        at += 2 + ask.count;
        p->asked(p, &ask);
    }
    return true;
}
#endif

#ifdef SESSION_FACTS
bool rend_fact(void *state, uint32_t fact, const uint32_t *words, uint32_t rows) {
    Player *p = state;
    if (fact >= SESSION_FACTS || rows == UINT32_MAX || (rows && !words)) return problem(p, "Check the number of the fact against messages.facts.");
    if (!rows_of[fact] && rows != 1) return problem(p, "A fact that is no list has one row.");
    uint32_t at = 0, room = rows_of[fact] ? rows_of[fact] : 1;
    for (uint32_t i = 0; i < fact; i++) at += (rows_of[i] ? rows_of[i] : 1) * wide_of[i];
    if (rows) memcpy(p->wanted + at, words, SDL_min(rows, room) * wide_of[fact] * sizeof *words);
    p->totals[fact] = rows;
    p->told |= 1u << fact;
    p->fresh |= 1u << fact;
    return true;
}

// Blood compares what is wanted with the world itself and adds a message to the batch of `n` words. Another turn means another
// world, such as after a restart or a replay.
static uint32_t queue_facts(Player *p, uint32_t n) {
    uint32_t *h = vm_view(p->game, p->history), at = FACTS + SESSION_FACTS, from = 0;
    p->sent = 0;
    p->before = h[TURN];
    const uint32_t send = p->known && p->before == p->turn ? p->fresh : p->told;
    if (!send) return n;
    for (uint32_t i = 0; i < SESSION_FACTS; i++) {
        uint32_t room = (rows_of[i] ? rows_of[i] : 1) * wide_of[i];
        if (send >> i & 1) {
            memcpy(h + at + from, p->wanted + from, SDL_min((uint64_t)p->totals[i] * wide_of[i], room) * sizeof *h);
            h[FACTS + i] = p->totals[i] + 1;
        }
        from += room;
    }
    h[NOTES] = n;
    p->sent = CALL(VM_FACTS, WORLD(p->run), PART(p->history));
    return n + p->sent;
}
#endif

#ifdef REND_STREAM
static uint32_t *wanted(Player *p) {
    return vm_view(p->game, p->history) + SESSION_HISTORY - SESSION_PLACES;
}

// Peek at the validated tape without consuming a run, message or input edge.
static int ready(Player *p) {
    PixelTape *t = &p->watch;
    const uint32_t *batch = NULL;
    uint32_t count = 0;
    if (p->source == RECORDING && t->cursor < t->used && t->messages[t->cursor] == p->played) {
        batch = t->messages + t->cursor + 2;
        count = batch[-1];
    }
    return pictures_ready(p->pictures, wanted(p), batch, count);
}
#endif

#if SESSION_AWAY
#define POINTED(p, now) ((p)->pointed = (now))
#define IS_AWAY(p) ((p)->pointed ? 0 : SESSION_AWAY)
#ifdef TAPE_SCREEN // Another run begins at 0,0, where nothing points.
#define BEGINS(keys) ((keys) & ~(SESSION_AWAY | SESSION_POINT))
#else
#define BEGINS(keys) ((keys) & ~SESSION_AWAY)
#endif
#else
#define BEGINS(keys) (keys)
#define POINTED(p, now) ((void)0)
#define IS_AWAY(p) 0
#endif

static bool restart(Player *p) {
#ifdef REND_AXES
    memset(vm_view(p->game, p->axes) + AXES_KNOWN, 0, (AXES_MESSAGE - AXES_KNOWN) * sizeof(uint32_t));
#endif
#ifdef TAPE_WHEEL
    memset(p->turns, 0, sizeof p->turns);
#endif
#ifdef TAPE_FINGERS
    memset(p->contacts, 0, sizeof p->contacts);
#endif
    const uint32_t profile = p->source == RECORDING ? p->watch.profile : p->saved;
    const uint32_t version = p->source == RECORDING ? p->watch.version : SESSION_TAPE_VERSION;
#ifdef TAPE_SCREEN
    uint32_t *h = vm_view(p->game, p->history);
    h[NOTES] = p->source == RECORDING ? tape_first(&p->watch, TAPE_SCREEN, h + INBOX) : 0;
    p->width = h[NOTES] ? (int)h[INBOX + 2] : WIDTH;
    p->height = h[NOTES] ? (int)h[INBOX + 3] : HEIGHT;
    p->x = p->y = 0;
    POINTED(p, false);
#elif defined(TAPE_MESSAGE_WORDS)
    vm_view(p->game, p->history)[NOTES] = 0;
#endif
    if (CALL(VM_OPEN, p->seed, profile, version, p->access, STATE) != 1) return problem(p, "rend_open refused the profile");
    memcpy(p->out, vm_view(p->game, p->output), sizeof p->out);
#ifdef SESSION_SERVER
    p->runs++; // another run numbers its requests anew
#endif
#ifdef SESSION_FACTS
    p->known = false;
#endif
    uint32_t start = CALL(VM_PROFILE, WORLD(p->run));
    if (p->error[0]) return false;
    tape_start(&p->capture, p->seed, start);
    p->capture.version = version;
#ifdef TAPE_MESSAGE_WORDS
    report_rest(p);
#endif
#ifdef REND_STREAM
    if (p->pictures) pictures_follow(p->pictures, wanted(p));
#endif
    p->played = 0;
    p->dirty = true;
    return true;
}

#ifdef TAPE_FINGERS
static void interrupt_contacts(Player *p) {
    for (unsigned i = 0; i < TAPE_FINGERS; i++) {
        Contact *c = &p->contacts[i];
        if (!c->sent) *c = (Contact){0};
        else if (c->now < LEFT) c->now |= CANCELED;
    }
}

static void contact(Player *p, const SDL_TouchFingerEvent *event, bool inside, int x, int y) {
    if (p->source != PLAYER) return;
    uint32_t place = (uint32_t)x | (uint32_t)y << 12;
    for (unsigned i = 0; i < TAPE_FINGERS; i++) {
        Contact *c = &p->contacts[i];
        if (event->type == SDL_EVENT_FINGER_DOWN) {
            if (!inside || c->now) continue;
            *c = (Contact){ .device = event->touchID, .id = event->fingerID, .first = place, .now = place | DOWN };
            return;
        }
        if (!c->now || c->now >= LEFT || c->device != event->touchID || c->id != event->fingerID) continue;
        if (event->type == SDL_EVENT_FINGER_CANCELED) c->now |= CANCELED;
        else c->now = place | (event->type == SDL_EVENT_FINGER_UP ? LEFT : DOWN);
        return;
    }
}

static uint32_t queue_contacts(Player *p, uint32_t *data) {
    bool changed = false;
    uint32_t n = 0;
    for (unsigned i = 0; i < TAPE_FINGERS; i++) {
        Contact *c = &p->contacts[i];
        if (!c->now) continue;
        uint32_t word = c->sent ? c->now : c->first;
        if (!c->sent || word != c->sent) changed = true;
        data[2 + n++] = word | i << 24;
    }
    if (!changed) return 0;
    data[0] = TOUCHES;
    data[1] = n;
    return n + 2;
}

// A replay has no live fingers. If the player takes over, cancel any that were still down.
static void consumed_contacts(Player *p, const uint32_t *data, uint32_t n) {
    for (uint32_t at = 0; at < n; at += 2 + data[at + 1]) {
        if (data[at] != TOUCHES) continue;
        for (uint32_t j = 0; j < data[at + 1]; j++) {
            uint32_t word = data[at + 2 + j];
            Contact *c = &p->contacts[(word >> 24) & 15];
            if (word >= LEFT) *c = (Contact){0};
            else {
                c->sent = (word & 0xffffff) | DOWN;
                if (p->source == RECORDING) c->now = c->sent | CANCELED;
            }
        }
    }
}
#endif

static void release(Player *p, bool leaving) {
    p->mouse = false;
    p->locked = 0xfff;
    memset(p->fingers, 0, sizeof p->fingers);
    if (leaving) memset(p->down, 0, sizeof p->down);
    CALL(VM_CANCEL, SESSION_BLUR, leaving && p->source == PLAYER && (p->out[FLAGS] & CANCEL), PART(p->pace));
#ifdef REND_KEYBOARD
    CALL(VM_CANCEL, 0, 0, PART(p->board));
#endif
}

static void tap(Player *p, uint32_t keys) {
    if (!p->error[0]) vm_view(p->game, p->pace)[TAPS] |= keys;
}

// A typed world has no pause of its own and waits for the next press. For any other game this does nothing.
static void leave(Player *p) {
#ifdef TAPE_WHEEL
    memset(p->turns, 0, sizeof p->turns);
#endif
#ifdef TAPE_FINGERS
    interrupt_contacts(p);
#endif
    release(p, true);
    if (p->source == PLAYER && !SESSION_BLUR && !SESSION_CONTINUOUS) {
        CALL(VM_REST, PART(p->output));
#ifdef TAPE_MESSAGE_WORDS
        p->out[FLAGS] = vm_view(p->game, p->output)[FLAGS];
#endif
    }
#ifdef TAPE_MESSAGE_WORDS
    report_rest(p);
#endif
}

static void play_sound(Player *p) {
#if SESSION_CUES
    if (p->out[FLAGS] & MUTED) return;
    const uint32_t *a = vm_view(p->game, p->art);
    for (unsigned i = 0; i < SESSION_CUES; i++) {
        if (!(p->out[CUES] & (1u << i))) continue;
        uint32_t table = SESSION_CUE_TABLE + 2 * i;
        if (table + 1 >= p->art.words) continue;
        uint32_t at = a[table], count = a[table + 1];
        if (!count || count > 2 * p->art.words || at > p->art.words - (count + 1) / 2) continue;
        if (!p->audio[i]) {
            SDL_AudioSpec spec = { SDL_AUDIO_S16, 1, SESSION_CUE_RATE };
            p->audio[i] = SDL_OpenAudioDeviceStream(SDL_AUDIO_DEVICE_DEFAULT_PLAYBACK, &spec, NULL, NULL);
            if (!p->audio[i]) continue;
            SDL_ResumeAudioStreamDevice(p->audio[i]);
        }
        SDL_ClearAudioStream(p->audio[i]);
        SDL_PutAudioStreamData(p->audio[i], a + at, (int)count * 2);
    }
#else
    (void)p;
#endif
}

#ifdef TAPE_MESSAGE_WORDS
void rend_on_send(void *state, RendSend send) {
    Player *p = state;
    p->send = send;
}

bool rend_deliver(void *state, uint32_t kind, const uint32_t *words, uint32_t count) {
    Player *p = state;
    if (kind < 16) return problem(p, "Use a message kind of 16 or more.");
    if (count > TAPE_MESSAGE_WORDS || (count && !words)) return problem(p, "Check the message length against messages.words.");
    if (p->count == TAPE_QUEUE) return problem(p, "The message queue is full. Slow the sender or increase messages.queue.");
    p->pending[p->used++] = kind;
    p->pending[p->used++] = count;
    if (count) memcpy(p->pending + p->used, words, count * sizeof *words);
    p->used += count;
    p->count++;
    return true;
}
#endif

#if TAPE_QUEUE
void rend_on_tick(void *state, RendTick tick) {
    Player *p = state;
    p->asks = tick;
}

uint32_t rend_room(void *state) {
    const Player *p = state;
    return TAPE_QUEUE - p->count;
}
#endif

#ifdef TAPE_WHEEL
static uint32_t queue_wheel(Player *p, uint32_t *data) {
    uint32_t n = 2;
    for (unsigned i = 0; i < 2; ++i) {
        Turn *turn = &p->turns[i];
        double x = trunc(turn->across), y = trunc(turn->down);
        if (!x && !y) continue;
        turn->across -= x;
        turn->down -= y;
        int across = (int)SDL_clamp(x, -32767, 32767), down = (int)SDL_clamp(y, -32767, 32767);
        data[n++] = turn->place | i << 24;
        data[n++] = (uint16_t)across | (uint32_t)down << 16;
    }
    if (n == 2) return 0;
    data[0] = TAPE_WHEEL;
    data[1] = n - 2;
    return n;
}
#endif

#ifdef REND_AXES
// Looks at the controller right before a live tick. While it rests and the world knows so, this never enters the game.
static uint32_t queue_axes(Player *p, uint32_t at) {
    uint32_t now[6] = {0}, pushed = 0;
    if (p->controller && !p->away) for (int i = 0; i < 6; ++i) // Sticks, then triggers.
        pushed |= now[i] = (uint32_t)(int32_t)SDL_GetGamepadAxis(p->controller, (SDL_GamepadAxis)i);
    uint32_t *a = vm_view(p->game, p->axes);
    memset(a, 0, AXES_KNOWN * sizeof *a);
    if (!(pushed | a[AXES_KNOWN] | a[AXES_KNOWN + 1])) return 0;
    if (pushed) CALL(VM_AXES_PAD, now[0], now[1], now[2], now[3], now[4], now[5], PART(p->axes));
    const uint32_t news = CALL(VM_AXES_TAKE, PART(p->axes));
    memcpy(vm_view(p->game, p->history) + at, vm_view(p->game, p->axes) + AXES_MESSAGE, news * sizeof *a);
    return news;
}
#endif

#ifdef REND_KEYBOARD
static void tap_apart(Player *p, uint32_t keys) {
    if (!p->error[0]) vm_view(p->game, p->board)[TAPS] |= keys;
}

// Leaves what is new about these keys as a message in the board and returns its length.
static uint32_t take_board(Player *p, uint32_t held) {
    const uint32_t *kept = vm_view(p->game, p->history) + KEPT - 2;
    uint32_t *board = vm_view(p->game, p->board);
    // Nobody pressed a key, and the last tick and the world know what is down. Then this never enters the game.
    if (!board[TAPS] && held == kept[0] && held == kept[1]) {
        board[BOARD_FRESH] = 0;
        board[BOARD_KEYS] = held;
        return 0;
    }
    return CALL(VM_KEYBOARD, held, PART(p->history), PART(p->board));
}
#endif

static bool step(Player *p) {
    uint32_t x = p->x, y = p->y, keys = 0;
#ifdef REND_KEYBOARD
    uint32_t typed = 0; // these keys, then the length of the message about them
#endif
    if (p->source == RECORDING) {
        if (!tape_next(&p->watch, &keys, &x, &y)) return problem(p, "Incomplete recording");
    } else if (p->source == PLAYER) {
        uint32_t held = p->pad | (p->mouse ? SESSION_PRIMARY : IS_AWAY(p));
#ifdef REND_KEYBOARD
        for (size_t i = 0; i < SDL_SCANCODE_COUNT; i++) if (p->down[i]) held |= bindings[i], typed |= apart[i];
        typed = take_board(p, typed);
#else
        for (size_t i = 0; i < SDL_SCANCODE_COUNT; i++) if (p->down[i]) held |= bindings[i];
#endif
        for (size_t i = 0; i < REND_COUNT(p->fingers); i++) held |= p->fingers[i].keys;
        keys = CALL(VM_KEYS, held, p->out[HELD], SESSION_POINT, PART(p->pace));
    }
#if TAPE_QUEUE
    if (p->asks && !is_resting(p)) {
        p->asks(p);
        if (p->error[0]) return false; // It said too much.
    }
#endif
#ifdef TAPE_MESSAGE_WORDS
    uint32_t *h = vm_view(p->game, p->history);
    uint32_t n = p->source == PLAYER ? p->used : 0;
    if (p->source == RECORDING) n = tape_messages(&p->watch, p->played, h + INBOX);
    else if (n) memcpy(h + INBOX, p->pending, n * sizeof *h);
#ifdef TAPE_FINGERS
    if (p->source == PLAYER) n += queue_contacts(p, h + INBOX + n);
#endif
#ifdef TAPE_WHEEL
    if (p->source == PLAYER) n += queue_wheel(p, h + INBOX + n);
#endif
#ifdef REND_AXES
    if (p->source == PLAYER) {
        n += queue_axes(p, INBOX + n);
        h = vm_view(p->game, p->history);
    }
#endif
#ifdef REND_KEYBOARD
    memcpy(h + INBOX + n, vm_view(p->game, p->board) + BOARD_MESSAGE, typed * sizeof *h);
    n += typed;
#endif
#ifdef REND_STREAM
    if (p->source != RECORDING) n += pictures_arrivals(p->pictures, wanted(p), h + INBOX + n);
#endif
#ifdef SESSION_FACTS
    enum { WAITS = 1024, OVER = 16384 | 32768 }; // A run that is over takes nothing, and one that waits goes on only with a new press.
#ifdef REND_KEYBOARD
    const uint32_t fresh = vm_view(p->game, p->board)[BOARD_FRESH];
#else
    enum { fresh = 0 };
#endif
    if (p->source == PLAYER && !(p->out[FLAGS] & OVER) &&
        (!(p->out[FLAGS] & WAITS) || (keys & ~(p->out[HELD] | SESSION_POINT | SESSION_AWAY | SESSION_BLUR)) || fresh)) {
        n = queue_facts(p, n);
        h = vm_view(p->game, p->history);
    }
#endif
    h[NOTES] = n;
#endif
    if (CALL(VM_ADVANCE, keys, x, y, p->source, STATE) != 1) {
#ifdef SESSION_SERVER
        const uint32_t lost = vm_view(p->game, p->history)[ASKED];
        if (lost == UINT32_MAX) return problem(p, "World asked for more in one tick than messages.requests allows.");
        if (lost == UINT32_MAX - 1) return problem(p, "World asked for something with more words than messages.words allows.");
#endif
        return problem(p, "rend_advance refused the input");
    }
    memcpy(p->out, vm_view(p->game, p->output), sizeof p->out);
    uint32_t flags = p->out[FLAGS];
    if (flags & RESTART) {
        // Only a typed world restarts at a press. It gets a new course, and the press begins it.
        const bool again = p->source == PLAYER;
        if (again && !p->fixed_seed) p->seed = SDL_rand_bits();
        if (!restart(p)) return false;
        if (again) tap(p, BEGINS(keys));
#ifdef REND_KEYBOARD
        if (again) tap_apart(p, vm_view(p->game, p->board)[BOARD_KEYS]);
#endif
        return true;
    }
#ifdef TAPE_MESSAGE_WORDS
    if (flags & RECORD) {
        h = vm_view(p->game, p->history);
        tape_record(&p->capture, p->out[KEYS], x, y, h + INBOX, n);
#ifdef REND_STREAM
        pictures_follow(p->pictures, wanted(p));
#endif
#ifdef TAPE_FINGERS
        consumed_contacts(p, h + INBOX, n);
#endif
#ifdef REND_AXES
        if (n) {
            CALL(VM_AXES_HEARD, p->history.at + INBOX * (uint32_t)sizeof *h, n, PART(p->axes));
            h = vm_view(p->game, p->history);
        }
#endif
        if (p->source == PLAYER) {
            p->used = p->count = 0;
#ifdef SESSION_FACTS
            p->known = true;
            p->turn = p->before + (p->sent != 0);
            p->fresh = 0;
#endif
            report_rest(p);
            if (h[NOTES + 1]) {
                if (!p->send) return problem(p, "Register rend_on_send to handle the game's requests.");
                p->send(p, h + REQUEST, h[NOTES + 1]);
            }
#ifdef SESSION_SERVER
            if (!dispatch(p)) return false;
#endif
        }
    }
#else
    if (flags & RECORD) tape_append(&p->capture, p->out[KEYS], x, y);
#endif
#ifdef TAPE_FINGERS
    if (!(flags & RECORD)) interrupt_contacts(p);
#endif
    if (flags & SAVE) save_profile(p);
    play_sound(p);
    if (p->source == RECORDING && ++p->played == p->watch.length) {
        uint32_t hash = tape_hash(vm_view(p->game, p->run), SESSION_WORDS);
        if (hash != p->watch.final_hash) return problem(p, "Replay diverged from its final state");
        SDL_Log("Verified %u recorded inputs, hash %u, in %s", p->played, hash,
                game_compiled(p->game) ? "machine code" : "the interpreter");
        p->source = PLAYER;
        p->done = p->until_end;
#ifdef TAPE_MESSAGE_WORDS
        // The end of a recording alone must never start sending requests.
        CALL(VM_REST, PART(p->output));
        p->out[FLAGS] = vm_view(p->game, p->output)[FLAGS];
        report_rest(p);
#endif
        release(p, false);
    }
    if (flags & RELEASE) release(p, false);
    p->dirty |= (flags & DIRTY) != 0;
    return !p->error[0];
}

static uint32_t heading(float x, float y, float dead) {
    if (x * x + y * y < dead * dead) return 0;
    float across = SDL_fabsf(y) * 0.41421356f, along = SDL_fabsf(x) * 0.41421356f;
    return (x < -across ? SESSION_LEFT : x > across ? SESSION_RIGHT : 0) |
           (y < -along ? SESSION_UP : y > along ? SESSION_DOWN : 0);
}

#ifdef TAPE_SCREEN
#define STAGE_WIDTH p->width
#define STAGE_HEIGHT p->height
#define ROUTE_X(x) ((uint32_t)(x) | (uint32_t)p->width << 16)
#define ROUTE_Y(y) ((uint32_t)(y) | (uint32_t)p->height << 16)
#else
#define STAGE_WIDTH WIDTH
#define STAGE_HEIGHT HEIGHT
#define ROUTE_X(x) (x)
#define ROUTE_Y(y) (y)
#endif

static void pads(Player *p) {
    SDL_Gamepad *pad = p->controller;
    if (!pad || p->source != PLAYER) return;
    static const SDL_GamepadButton buttons[] = {
        SDL_GAMEPAD_BUTTON_SOUTH, SDL_GAMEPAD_BUTTON_EAST, SDL_GAMEPAD_BUTTON_WEST, SDL_GAMEPAD_BUTTON_NORTH,
        SDL_GAMEPAD_BUTTON_LEFT_SHOULDER, SDL_GAMEPAD_BUTTON_RIGHT_SHOULDER, SDL_GAMEPAD_BUTTON_INVALID,
        SDL_GAMEPAD_BUTTON_INVALID, SDL_GAMEPAD_BUTTON_BACK, SDL_GAMEPAD_BUTTON_START, SDL_GAMEPAD_BUTTON_LEFT_STICK,
        SDL_GAMEPAD_BUTTON_RIGHT_STICK, SDL_GAMEPAD_BUTTON_DPAD_UP, SDL_GAMEPAD_BUTTON_DPAD_DOWN,
        SDL_GAMEPAD_BUTTON_DPAD_LEFT, SDL_GAMEPAD_BUTTON_DPAD_RIGHT
    };
    uint32_t pressed = 0;
    for (uint32_t i = 0; i < REND_COUNT(buttons); ++i) {
        if (buttons[i] != SDL_GAMEPAD_BUTTON_INVALID && SDL_GetGamepadButton(pad, buttons[i])) pressed |= 1u << i;
    }
    if (SDL_GetGamepadAxis(pad, SDL_GAMEPAD_AXIS_LEFT_TRIGGER) > 14745) pressed |= 64;
    if (SDL_GetGamepadAxis(pad, SDL_GAMEPAD_AXIS_RIGHT_TRIGGER) > 14745) pressed |= 128;
    p->locked &= pressed;
    pressed &= ~p->locked;
    uint32_t keys = heading(SDL_GetGamepadAxis(pad, SDL_GAMEPAD_AXIS_LEFTX),
                            SDL_GetGamepadAxis(pad, SDL_GAMEPAD_AXIS_LEFTY), 14745);
    for (uint32_t i = 0; i < 16; ++i)
        if (pressed & (1u << i)) keys |= CALL(VM_ROUTE, p->route, 2, ROUTE_X(i), ROUTE_Y(0));
    tap(p, keys & ~p->pad);
    p->pad = keys;
}

// Input and presentation use the same fitted rectangle, including high DPI windows.
static bool locate(Player *p, float x, float y, bool finger, int *gx, int *gy) {
    int w, h, dw, dh;
    if (!SDL_GetWindowSize(p->window, &w, &h) || !SDL_GetWindowSizeInPixels(p->window, &dw, &dh) ||
        w < 1 || h < 1 || dw < 1 || dh < 1) return false;
    StageRect r = stage_viewport((StagePoint){STAGE_WIDTH, STAGE_HEIGHT}, dw, dh);
    x = x * dw / (finger ? 1 : w) - r.x;
    y = y * dh / (finger ? 1 : h) - r.y;
    *gx = SDL_clamp((int)(x * STAGE_WIDTH / r.w), 0, STAGE_WIDTH - 1);
    *gy = SDL_clamp((int)(y * STAGE_HEIGHT / r.h), 0, STAGE_HEIGHT - 1);
    return x >= 0 && y >= 0 && x < r.w && y < r.h;
}

static bool takeover(Player *p) {
    if (p->source == PLAYER) return false;
    if (!p->until_end) {
        p->source = PLAYER;
        release(p, true);
    }
    return true;
}

#ifdef SESSION_SAVER
// V belongs to the game, so the usual shortcut saves, and the title says so.
#ifdef SDL_PLATFORM_APPLE
#define SESSION_WINDOW SESSION_DISPLAY " · ⌘S saves a replay"
enum { SHORTCUT = SDL_KMOD_GUI };
#else
#define SESSION_WINDOW SESSION_DISPLAY " · Ctrl+S saves a replay"
enum { SHORTCUT = SDL_KMOD_CTRL };
#endif
#else
#define SESSION_WINDOW SESSION_DISPLAY
#endif

#ifdef SESSION_SHIFT
// A release can get lost, also in a dialog. Every key and the mouse know which Shift is still down.
static void check_shift(Player *p, SDL_Keymod mod) {
    if (!(mod & SDL_KMOD_LSHIFT)) p->down[SDL_SCANCODE_LSHIFT] = false;
    if (!(mod & SDL_KMOD_RSHIFT)) p->down[SDL_SCANCODE_RSHIFT] = false;
}
#endif

#if defined(SESSION_SHIFT) || defined(SESSION_SAVER)
// Whether a key saves or belongs to a shortcut. As in a page, a paste or another shortcut is no press.
static bool shortcut(Player *p, const SDL_KeyboardEvent *key) {
    const SDL_Keymod held = key->mod & (SDL_KMOD_CTRL | SDL_KMOD_ALT | SDL_KMOD_GUI);
    if (!key->down) return false;
#ifdef SESSION_SAVER
    // Another key on top makes it another shortcut.
    const bool save = key->key == SDLK_S && (held & SHORTCUT) && !((held | (key->mod & SDL_KMOD_SHIFT)) & ~SHORTCUT);
#else
    const bool save = key->scancode == SDL_SCANCODE_V && !held;
#endif
    if (save && !p->until_end) {
        recording(p);
        leave(p); // The dialog had the keyboard.
        return true;
    }
    return held != 0;
}
#endif

static void pointer(Player *p, int x, int y, bool press) {
    if (p->x != (uint32_t)x || p->y != (uint32_t)y) tap(p, SESSION_POINT);
    p->x = (uint32_t)x;
    p->y = (uint32_t)y;
    if (press) {
        if (CALL(VM_ROUTE, p->route, 0, ROUTE_X(p->x), ROUTE_Y(p->y)) == 1) {
            SDL_SetWindowFullscreen(p->window, !(SDL_GetWindowFlags(p->window) & SDL_WINDOW_FULLSCREEN));
            return;
        }
        p->mouse = true;
        tap(p, SESSION_PRIMARY | SESSION_POINT);
    }
}

static void touch(Player *p, const SDL_TouchFingerEvent *event) {
#ifdef TAPE_FINGERS
    if (p->suspended || event->touchID == SDL_MOUSE_TOUCHID) return;
#endif
    int x = 0, y = 0;
    bool inside = locate(p, event->x, event->y, true, &x, &y);
#ifdef TAPE_FINGERS
    contact(p, event, inside, x, y);
#endif
    for (size_t i = 0; i < REND_COUNT(p->fingers); ++i) {
        Finger *f = &p->fingers[i];
        if (event->type == SDL_EVENT_FINGER_DOWN) {
            if (!inside || takeover(p)) return;
            if (f->active) continue;
            uint32_t action = SESSION_TOUCH ? CALL(VM_ROUTE, p->route, 1, ROUTE_X(x), ROUTE_Y(y)) : 0;
#ifdef TAPE_SCREEN
            if (action) {
                p->x = (uint32_t)x;
                p->y = (uint32_t)y;
                POINTED(p, false);
            }
#endif
            *f = (Finger){ .id = event->fingerID, .active = true, .stick = action == UINT32_MAX, .x = x, .y = y };
            if (!action && !p->mouse) {
                pointer(p, x, y, true);
                POINTED(p, false); // A finger that lifts points nowhere.
                f->pointer = p->mouse;
            } else if (!f->stick) {
                f->keys = action;
                tap(p, action);
            }
            return;
        }
        if (!f->active || f->id != event->fingerID) continue;
        if (f->pointer) pointer(p, x, y, false);
        if (event->type == SDL_EVENT_FINGER_MOTION) {
            if (f->stick) {
                float dx = (float)(x - f->x), dy = (float)(y - f->y);
                f->keys = heading(dx, dy, STAGE_WIDTH / 80.0f);
                float distance = SDL_sqrtf(dx * dx + dy * dy), reach = STAGE_WIDTH * (7.0f / 120.0f);
                if (distance > reach) {
                    f->x = x - (int)(dx * reach / distance);
                    f->y = y - (int)(dy * reach / distance);
                }
            }
        } else {
            if (f->pointer) p->mouse = false;
            *f = (Finger){0};
        }
        return;
    }
}

#ifdef SESSION_RESIDENCY
static void picture_budget(Player *p, int pressure) {
    int w = 0, h = 0;
    SDL_GetWindowSizeInPixels(p->window, &w, &h);
    pictures_resize(p->pictures, w, h, pressure);
}
#endif

static void new_surface(Player *p) {
    p->dirty = true;
#if defined(SDL_PLATFORM_ANDROID) && defined(REND_PACKED)
    // Android can drop the first swap on a new EGL surface. A paused world might
    // never draw again. Coalesce lifecycle events and post once more on the next callback.
    p->repost = true;
#endif
}

static bool display(Player *p) {
#if defined(REND_QUADS)
#if defined(REND_STREAM) || defined(REND_ATLAS_BLOCKS)
    char folder[REND_PATH];
    if (!path(folder, "")) return problem(p, "Cannot locate pictures");
#else
    const char *folder = NULL;
#endif
    p->renderer = quads_open(vm_view(p->game, p->art), p->art.words, folder, p->error);
    if (!p->renderer) return false;
#ifdef REND_STREAM
    p->pictures = pictures_open(folder, p->renderer, p->error);
    if (!p->pictures) return false;
#ifdef SESSION_RESIDENCY
    picture_budget(p, 0);
#endif
    pictures_follow(p->pictures, wanted(p));
#endif
#ifdef REND_PIECES
    if (!pieces_show(p->pieces, p->renderer, p->error)) return false;
#endif
#ifdef REND_LIBRARY
    if (!named_show(p->renderer, p->error)) return false;
#endif
#elif defined(REND_PACKED)
    p->renderer = renderer_create(p->error);
    if (!p->renderer || !packet_assets(p->renderer, vm_view(p->game, p->art), p->art.words, p->error)) return false;
#else
    p->texture = SDL_CreateTexture(p->renderer, game_compiled(p->game) ? SDL_PIXELFORMAT_BGRA32 : SDL_PIXELFORMAT_RGBA32,
                                   SDL_TEXTUREACCESS_STREAMING, WIDTH, HEIGHT);
    if (!p->texture || !SDL_SetTextureScaleMode(p->texture, SDL_SCALEMODE_NEAREST) ||
        !SDL_SetTextureBlendMode(p->texture, SDL_BLENDMODE_NONE)) return problem(p, SDL_GetError());
#endif
    new_surface(p);
    return true;
}

// A driver can refuse vertical sync. An unpaced loop would then draw every intermediate blend as fast as it can.
// Let SDL pace callbacks on systems that support it. Keep explicit rate hints and the Blood clock in charge.
static void follow_display(Player *p) {
    if (!p->use_timer) return;
    const SDL_DisplayMode *mode = SDL_GetCurrentDisplayMode(SDL_GetDisplayForWindow(p->window));
    const float hz = mode && isfinite(mode->refresh_rate) && mode->refresh_rate > 0 ? mode->refresh_rate : 60;
    char rate[32];
    SDL_snprintf(rate, sizeof rate, "%.3f", (double)hz);
    SDL_SetHintWithPriority(SDL_HINT_MAIN_CALLBACK_RATE, rate, SDL_HINT_DEFAULT);
}

static void start_pacing(Player *p) {
#ifdef REND_PACKED
    p->use_timer = !SDL_GL_SetSwapInterval(1);
#else
    p->use_timer = !SDL_SetRenderVSync(p->renderer, 1);
#endif
    follow_display(p);
}

static bool open_surface(Player *p, SDL_WindowFlags flags, int w, int h) {
    p->window = SDL_CreateWindow(SESSION_WINDOW, w, h, flags);
    if (!p->window) return false;
#ifdef REND_PACKED
    p->gl = SDL_GL_CreateContext(p->window);
    return p->gl != NULL;
#else
    p->renderer = SDL_CreateRenderer(p->window, NULL);
    return p->renderer != NULL;
#endif
}

static bool open_window(Player *p) {
    SDL_WindowFlags flags = SDL_WINDOW_RESIZABLE | SDL_WINDOW_HIGH_PIXEL_DENSITY;
#ifdef SDL_PLATFORM_IOS
    // SDL installs a new UIKit view for either graphics backend. Finish the
    // replacement before the first appearance transition begins.
    flags |= SDL_WINDOW_HIDDEN;
#endif
#ifdef REND_MOBILE
    flags |= SDL_WINDOW_FULLSCREEN;
    SDL_SetHint(SDL_HINT_ORIENTATIONS, WIDTH >= HEIGHT ? "LandscapeLeft LandscapeRight" : "Portrait");
#endif
#ifdef REND_PACKED
    flags |= SDL_WINDOW_OPENGL;
    SDL_GL_SetAttribute(SDL_GL_DEPTH_SIZE, 0);
#ifdef REND_MOBILE
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_ES);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 0);
#else
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_CORE);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_FLAGS, SDL_GL_CONTEXT_FORWARD_COMPATIBLE_FLAG);
#ifdef SDL_PLATFORM_MACOS
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 4);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 1);
#else
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
    SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 3);
#endif
#endif
#endif
    int w = WIDTH >= HEIGHT ? 960 : 540;
    int h = (int)SDL_clamp((int64_t)w * HEIGHT / WIDTH, 180, 810);
#ifdef REND_QUAD_STENCIL
    SDL_GL_SetAttribute(SDL_GL_STENCIL_SIZE, 1);
#endif
    bool opened = open_surface(p, flags, w, h);
#ifdef REND_QUAD_STENCIL
    // EGL chooses the buffer layout when it creates the window. A phone may
    // have no matching surface or fail to allocate the extra attachment.
    if (!opened) {
        if (p->window) SDL_DestroyWindow(p->window);
        SDL_GL_SetAttribute(SDL_GL_STENCIL_SIZE, 0);
        opened = open_surface(p, flags, w, h);
    }
#endif
    if (!opened) return problem(p, SDL_GetError());
    start_pacing(p);
    if (!display(p)) return false;
#ifdef SDL_PLATFORM_IOS
    if (!SDL_ShowWindow(p->window)) return problem(p, SDL_GetError());
#endif
    return true;
}

#ifdef REND_PACE
#include "pace.h" // times the calls below
#endif

static bool present(Player *p, uint32_t alpha) {
#ifdef REND_OPENING
    // Keep ticking while the driver links. Leave both the last visible
    // picture and its input route alone. Always finish a replay's last draw.
    if (!p->done && quads_waiting(p->renderer)) { SDL_Delay(2); return true; }
#endif
    int w, h;
    if (!SDL_GetWindowSizeInPixels(p->window, &w, &h) || w < 1 || h < 1) {
        SDL_Delay(2);
        return true;
    }
    if (CALL(VM_DRAW, WORLD(p->run), PART(p->history), WORLD(p->previous), PART(p->art), PART(p->wall),
            alpha, p->frame.at, SESSION_FRAME_SPAN, PART(p->output)) != 1) return problem(p, "rend_draw refused the frame");
#ifdef REND_PIECES
    if (!pieces_settle(p->pieces, p->frame, p->error)) return false;
#endif
#ifdef REND_LIBRARY
    // As many pixels as the picture itself has. A list with another size of the stage is refused.
    const uint32_t *stage = (const uint32_t *)vm_view(p->game, p->frame) + 36;
    const StageRect fit = stage_viewport((StagePoint){(int)(stage[0] & 0xffff) ?: 1, (int)(stage[1] & 0xffff) ?: 1}, w, h);
    if (!named_settle(p->frame, (uint32_t)fit.w, (uint32_t)fit.h, p->error)) return false;
#endif
#ifdef REND_PIECES_COVERS
    if (!pieces_cover(p->pieces, p->frame, w, h, p->error)) return false;
#endif
    const uint32_t *pixels = vm_view(p->game, p->frame);
#if defined(REND_QUADS)
#ifdef SESSION_RESIDENCY
    const bool simple = vm_view(p->game, p->wall)[0] == 1;
    quads_hint(p->renderer, simple);
#endif
    bool cleared = false;
#ifdef REND_OPENING
    if (simple && quads_first(p->renderer) && p->frame.words >= 40 &&
        pixels[36] && pixels[36] <= STAGE_MAX && pixels[37] && pixels[37] <= STAGE_MAX) {
        const StageRect view = stage_viewport((StagePoint){(int)pixels[36], (int)pixels[37]}, w, h);
        const unsigned count = CALL(VM_OPENING, PART(p->frame), PART(p->clears), view.w, view.h);
        if (p->error[0]) return false;
        pixels = vm_view(p->game, p->frame);
        cleared = quads_clear(vm_view(p->game, p->clears), count, view, w, h);
    }
#endif
    const uint32_t *art = vm_view(p->game, p->art);
#ifdef REND_OPENING
    if (!cleared) {
        if (!quads_submit(p->renderer, art, p->art.words, simple, p->error)) return false;
        if (!p->done && quads_waiting(p->renderer)) { p->dirty = true; return true; }
    }
#endif
    if (!cleared && !quads_draw(p->renderer, art, p->art.words, pixels, p->frame.words, w, h, p->error))
        return problem(p, SDL_GetError());
    if (!SDL_GL_SwapWindow(p->window)) return problem(p, SDL_GetError());
#ifdef REND_OPENING
    p->presented = true;
    if (cleared && !quads_submit(p->renderer, art, p->art.words, true, p->error)) return false;
#endif
#elif defined(REND_PACKED)
    if (!pixels[32] || pixels[32] > 1024) return problem(p, "Invalid draw count");
    if (!renderer_draw(p->renderer, pixels, w, h, NULL, p->error) ||
        !SDL_GL_SwapWindow(p->window)) return problem(p, SDL_GetError());
#else
    StageRect r = stage_viewport((StagePoint){WIDTH, HEIGHT}, w, h);
    SDL_FRect dst = {(float)r.x, (float)r.y, (float)r.w, (float)r.h};
    if (!SDL_UpdateTexture(p->texture, NULL, pixels, WIDTH * 4) ||
        !SDL_SetRenderDrawColor(p->renderer, 0, 0, 0, 255) || !SDL_RenderClear(p->renderer) ||
        !SDL_RenderTexture(p->renderer, p->texture, NULL, &dst) ||
        !SDL_RenderPresent(p->renderer)) return problem(p, SDL_GetError());
#endif
#ifdef TAPE_SCREEN
    p->width = (int)pixels[36];
    p->height = (int)pixels[37];
#endif
    p->route = vm_view(p->game, p->output)[ROUTE];
#if defined(SDL_PLATFORM_ANDROID) && defined(REND_PACKED)
    p->dirty = p->repost;
    p->repost = false;
#else
    p->dirty = false;
#endif
    p->shown = alpha;
    return true;
}

static SDL_AppResult failure(Player *p) {
#ifdef TAPE_MESSAGE_WORDS
    report_rest(p);
#endif
    SDL_Log("%s: %s", SESSION_DISPLAY, p->error);
    if (!p->until_end) SDL_ShowSimpleMessageBox(SDL_MESSAGEBOX_ERROR, SESSION_DISPLAY, p->error, p->window);
    return SDL_APP_FAILURE;
}

SDL_AppResult SDL_AppInit(void **state, int argc, char **argv) {
    Player *p = SDL_calloc(1, sizeof *p);
    if (!p) return SDL_APP_FAILURE;
    *state = p;
    SDL_SetHint(SDL_HINT_TOUCH_MOUSE_EVENTS, "0");
    SDL_SetHint(SDL_HINT_MOUSE_TOUCH_EVENTS, "0");
    if (!SDL_Init(SDL_INIT_VIDEO)) {
        problem(p, SDL_GetError());
        return failure(p);
    }
    if (SESSION_PAD) SDL_InitSubSystem(SDL_INIT_GAMEPAD);
    if (SESSION_CUES) SDL_InitSubSystem(SDL_INIT_AUDIO);
    p->seed = SDL_rand_bits();
    p->access = SESSION_SAVE[0] ? LIVE : SEEDED;
    for (int i = 1; i < argc; i++) {
        if (SESSION_DEMO && !SDL_strcmp(argv[i], "--demo")) {
            p->access = DEMO;
            p->source = SPECTATOR;
        } else if (!SDL_strcmp(argv[i], "--seed") && i + 1 < argc) {
            char *end = NULL;
            unsigned long long n = SDL_strtoull(argv[++i], &end, 10);
            if (!argv[i][0] || !end || *end || n > UINT32_MAX) return SDL_APP_FAILURE;
            p->seed = (uint32_t)n;
            p->fixed_seed = true;
            if (p->access == LIVE) p->access = SEEDED;
        } else if ((!SDL_strcmp(argv[i], "--replay") || !SDL_strcmp(argv[i], "--watch")) && i + 1 < argc) {
            p->until_end = !SDL_strcmp(argv[i], "--watch");
            SDL_IOStream *in = SDL_IOFromFile(argv[++i], "rb");
            Sint64 length = in ? SDL_GetIOSize(in) : -1;
            size_t bytes = 0;
            Sint64 limit = 2 * 1024 * 1024;
#ifdef TAPE_MESSAGE_WORDS
            limit += 4 * TAPE_MESSAGE_LIMIT;
#endif
            void *file = length > 0 && length <= limit ? SDL_LoadFile_IO(in, &bytes, false) : NULL;
            if (in) SDL_CloseIO(in);
            bool ok = file && (size_t)length == bytes && tape_open(&p->watch, file, bytes) && p->watch.length;
            SDL_free(file);
            if (!ok || i + 1 != argc || p->source != PLAYER) {
                problem(p, "Invalid recording or playback arguments");
                return failure(p);
            }
            p->access = REPLAY;
            p->source = RECORDING;
            p->seed = p->watch.seed;
        }
    }
#ifdef REND_PACE
    if (!pace_start(p)) return failure(p);
#endif
    if (!load_game(p) || (p->access == LIVE && !load_profile(p)) || !restart(p) || !open_window(p)) return failure(p);
    CALL(VM_START, PART(p->pace));
    p->shown = 256;
    if (p->error[0] || !present(p, 256)) return failure(p);
    return SDL_APP_CONTINUE;
}

SDL_AppResult SDL_AppEvent(void *state, SDL_Event *event) {
    Player *p = state;
    if (p->error[0]) return failure(p);
    switch (event->type) {
        case SDL_EVENT_QUIT:
        case SDL_EVENT_WINDOW_CLOSE_REQUESTED:
            return p->until_end && !p->done ? SDL_APP_FAILURE : SDL_APP_SUCCESS;
#ifdef SESSION_RESIDENCY
        case SDL_EVENT_LOW_MEMORY: picture_budget(p, 1); break;
#endif
        case SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED:
#ifdef SESSION_RESIDENCY
            picture_budget(p, -1);
#endif
            POINTED(p, false); // Under a mouse at rest lies another pixel now.
            new_surface(p); break;
        case SDL_EVENT_WINDOW_EXPOSED: p->dirty = true; break;
        case SDL_EVENT_WINDOW_DISPLAY_CHANGED:
        case SDL_EVENT_DISPLAY_CURRENT_MODE_CHANGED: follow_display(p); break;
#ifdef REND_AXES
        case SDL_EVENT_WINDOW_FOCUS_GAINED: p->away = false; break;
        case SDL_EVENT_WINDOW_FOCUS_LOST: p->away = true; leave(p); break;
#else
        case SDL_EVENT_WINDOW_FOCUS_LOST: leave(p); break;
#endif
        case SDL_EVENT_WILL_ENTER_BACKGROUND:
        case SDL_EVENT_WINDOW_MINIMIZED: p->suspended = true; leave(p); break;
        case SDL_EVENT_DID_ENTER_FOREGROUND:
        case SDL_EVENT_WINDOW_RESTORED:
#ifdef SESSION_RESIDENCY
            picture_budget(p, 0);
#endif
            p->suspended = false;
            follow_display(p);
            p->last = 0;
            new_surface(p);
#ifdef TAPE_MESSAGE_WORDS
            report_rest(p);
#endif
            break;
        case SDL_EVENT_RENDER_DEVICE_RESET:
#if defined(REND_QUADS)
#ifdef REND_STREAM
            pictures_close(p->pictures);
            p->pictures = NULL;
#endif
            quads_forget(p->renderer);
            p->renderer = NULL;
#elif defined(REND_PACKED)
            renderer_forget(p->renderer);
            p->renderer = NULL;
#else
            SDL_DestroyTexture(p->texture);
            p->texture = NULL;
#endif
            if (!display(p)) return failure(p);
            break;
        case SDL_EVENT_KEY_UP:
        case SDL_EVENT_KEY_DOWN: {
            SDL_Scancode code = event->key.scancode;
#ifdef SESSION_SHIFT
            check_shift(p, event->key.mod);
#endif
            if (event->key.repeat || (unsigned)code >= SDL_SCANCODE_COUNT) break;
#ifdef SESSION_SHIFT
            const SDL_Scancode other = code == SDL_SCANCODE_LSHIFT ? SDL_SCANCODE_RSHIFT :
                                       code == SDL_SCANCODE_RSHIFT ? SDL_SCANCODE_LSHIFT : SDL_SCANCODE_UNKNOWN;
            // It may begin a shortcut of the system, so it leaves a replay running.
            if (other && p->source != PLAYER) break;
            // The second Shift on a bit holds it on. As a new press it would let go of a chord for a tick.
            const uint32_t kept = p->down[other] ? bindings[other] : 0;
#else
            enum { kept = 0 };
#endif
#ifdef REND_KEYBOARD
            // A key of the keyboard takes over and counts, as in a page. Shift and shortcuts never come here.
#define TAKE_OVER() if (event->key.down && apart[code]) takeover(p)
#else
#define TAKE_OVER() (void)0
#endif
#if defined(SESSION_SHIFT) || defined(SESSION_SAVER)
            if (shortcut(p, &event->key)) break;
            TAKE_OVER();
#else
            TAKE_OVER();
            if (event->key.down && code == SDL_SCANCODE_V && !p->until_end) recording(p);
            else
#endif
            if (event->key.down && (code == SDL_SCANCODE_RETURN || bindings[code]) && takeover(p)) break;
            else if (p->source == PLAYER) {
                p->down[code] = event->key.down;
                if (event->key.down) tap(p, bindings[code] & ~kept);
#ifdef REND_KEYBOARD
#ifdef SESSION_SHIFT
                if (event->key.down) tap_apart(p, apart[code] & ~(p->down[other] ? apart[other] : 0));
#else
                if (event->key.down) tap_apart(p, apart[code]);
#endif
#endif
            }
            break;
        }
#ifdef TAPE_WHEEL
        case SDL_EVENT_WINDOW_HIDDEN: memset(p->turns, 0, sizeof p->turns); break;
        case SDL_EVENT_MOUSE_WHEEL: {
            const SDL_MouseWheelEvent *e = &event->wheel;
            int x, y;
            if (is_resting(p) || SDL_GetWindowFlags(p->window) & SDL_WINDOW_HIDDEN) break;
            if (!locate(p, e->mouse_x, e->mouse_y, false, &x, &y)) break;
            Turn *turn = &p->turns[(SDL_GetModState() & SDL_KMOD_CTRL) != 0];
            turn->place = (uint32_t)x | (uint32_t)y << 12;
            // SDL counts up. Give one notch three lines of 16 stage pixels.
            double unit = e->direction == SDL_MOUSEWHEEL_FLIPPED ? -48 : 48;
            turn->across += e->x * unit;
            turn->down -= e->y * unit;
            break;
        }
#endif
        case SDL_EVENT_WINDOW_MOUSE_LEAVE: POINTED(p, false); break;
        case SDL_EVENT_MOUSE_MOTION:
        case SDL_EVENT_MOUSE_BUTTON_DOWN:
        case SDL_EVENT_MOUSE_BUTTON_UP: {
            bool move = event->type == SDL_EVENT_MOUSE_MOTION;
            bool press = event->type == SDL_EVENT_MOUSE_BUTTON_DOWN;
#ifdef SESSION_SHIFT
            check_shift(p, SDL_GetModState());
#endif
            if (p->source != PLAYER && (!press || takeover(p))) break;
            int x = 0, y = 0;
            bool inside = locate(p, move ? event->motion.x : event->button.x,
                                move ? event->motion.y : event->button.y, false, &x, &y);
            if (inside && IS_AWAY(p)) tap(p, SESSION_POINT); // Back, maybe on the very same pixel.
            POINTED(p, inside);
            // As in a page, the button is up before a release outside could aim.
            if (SESSION_AWAY && !move && !press && event->button.button == SDL_BUTTON_LEFT) p->mouse = false;
            if (inside || p->mouse) {
                pointer(p, x, y, press && event->button.button == SDL_BUTTON_LEFT);
                if (press && event->button.button == SDL_BUTTON_RIGHT) tap(p, SESSION_SECONDARY);
            }
            if (!move && !press && event->button.button == SDL_BUTTON_LEFT) p->mouse = false;
            break;
        }
        case SDL_EVENT_FINGER_DOWN:
        case SDL_EVENT_FINGER_MOTION:
        case SDL_EVENT_FINGER_UP:
        case SDL_EVENT_FINGER_CANCELED: touch(p, &event->tfinger); break;
        case SDL_EVENT_GAMEPAD_ADDED:
            if (SESSION_PAD && !p->controller) p->controller = SDL_OpenGamepad(event->gdevice.which);
            break;
        case SDL_EVENT_GAMEPAD_REMOVED:
            if (p->controller && event->gdevice.which == SDL_GetGamepadID(p->controller)) {
                SDL_CloseGamepad(p->controller);
                p->controller = NULL;
                p->pad = 0;
            }
            break;
        case SDL_EVENT_GAMEPAD_BUTTON_DOWN:
            if (SESSION_PAD && takeover(p)) p->locked = 0xfff;
            break;
        default: break;
    }
    return p->error[0] ? failure(p) : SDL_APP_CONTINUE;
}

// A late refresh and its catch-up can make one pair of intervals look fast even at 60 Hz.
// Enter at 80 Hz or faster if the new interval is short or the previous pair was fast too.
// Otherwise wait for four pairs under 32 ms, so even a 64 Hz display can blend.
// A missed refresh spoils two pairs, so wait for a third slow pair before dropping interpolation.
static bool fast_display(Player *p, double elapsed) {
    if (elapsed <= 0 || elapsed >= 0.1) {
        p->interval = 0;
        p->fast_left = p->fast_pairs = 0;
        return false;
    }
    const double pair = p->interval + elapsed;
    if (!p->interval) p->fast_left = elapsed < 0.015;
    else if (pair < 0.032) {
        const bool fast = pair <= 2.0 / 80 && (elapsed < 0.015 || p->fast_pairs);
        if (p->fast_left || fast || ++p->fast_pairs == 4) p->fast_left = 3;
    } else {
        p->fast_pairs = 0;
        if (p->fast_left) --p->fast_left;
    }
    p->interval = elapsed;
    return p->fast_left != 0;
}

SDL_AppResult SDL_AppIterate(void *state) {
    Player *p = state;
    if (p->error[0]) return failure(p);
    if (p->suspended) { SDL_Delay(20); return SDL_APP_CONTINUE; }
#ifdef REND_OPENING
    // Keep servicing SDL and collecting presses, but don't consume the
    // first tick behind a blank window. A clear counts as a real picture.
    if (!p->presented) return present(p, 256) ? SDL_APP_CONTINUE : failure(p);
#endif
    uint64_t now = SDL_GetTicksNS();
    double elapsed = p->last ? (double)(now - p->last) / 1e9 : 0;
    p->last = now;
    uint32_t seconds[2];
    memcpy(seconds, &elapsed, sizeof elapsed);
    pads(p);
    uint32_t count = CALL(VM_TAKE, seconds[0], seconds[1], 0, PART(p->pace));
    if (p->error[0] || count > 5) return failure(p);
#ifdef REND_STREAM
    if (!pictures_upload(p->pictures, p->error)) return failure(p);
#endif
#ifdef REND_PIECES
    if (pieces_fill(p->pieces, p->drawn, p->error)) p->dirty = true;
    if (p->error[0]) return failure(p);
#endif
#ifdef REND_LIBRARY // Pieces and pictures share the time for one picture on the screen.
    if (named_fill(p->drawn, now, p->error)) p->dirty = true;
    if (p->error[0]) return failure(p);
#endif
#if defined(REND_PIECES) || defined(REND_LIBRARY)
    p->drawn = false;
#endif
    for (uint32_t i = 0; i < count && !p->done; ++i) {
#ifdef REND_STREAM
        int status = ready(p);
        if (status < 0) {
            problem(p, "Replay names a picture that was not requested");
            return failure(p);
        }
        if (!status) { count = i; break; }
#endif
        if (!step(p)) return failure(p);
    }
    bool smooth = fast_display(p, elapsed) && (p->out[FLAGS] & SMOOTH) && !p->done;
    uint32_t alpha = CALL(VM_BLEND, count, p->shown, smooth, PART(p->pace));
    if (p->error[0]) return failure(p);
    if (p->dirty || p->shown != alpha || p->done) {
        if (!present(p, alpha)) return failure(p);
#if defined(REND_PIECES) || defined(REND_LIBRARY)
        p->drawn = true;
#endif
    } else SDL_Delay(2);
    return p->done ? SDL_APP_SUCCESS : SDL_APP_CONTINUE;
}

void SDL_AppQuit(void *state, SDL_AppResult result) {
    (void)result;
    Player *p = state;
    if (!p) return;
    tape_clear(&p->watch);
    tape_clear(&p->capture);
    if (p->controller) SDL_CloseGamepad(p->controller);
#if SESSION_CUES
    for (unsigned i = 0; i < SESSION_CUES; ++i) if (p->audio[i]) SDL_DestroyAudioStream(p->audio[i]);
#endif
#ifdef REND_PACKED
#ifdef REND_QUADS
#ifdef REND_STREAM
    pictures_close(p->pictures);
#endif
#ifdef REND_PIECES
    pieces_close(p->pieces);
#endif
#ifdef REND_LIBRARY
    named_close();
#endif
    quads_close(p->renderer);
#else
    if (p->renderer) renderer_destroy(p->renderer);
#endif
    if (p->gl) SDL_GL_DestroyContext(p->gl);
#else
    if (p->texture) SDL_DestroyTexture(p->texture);
    if (p->renderer) SDL_DestroyRenderer(p->renderer);
#endif
    if (p->window) SDL_DestroyWindow(p->window);
    game_destroy(p->game);
    SDL_free(p);
}
