// Developer preview only. Moves a running session into a newly built game library. Include after
// game.h and before the first use of the game, since the entry names become calls through a table.
// tools/kiln/deliver/src/dev_mac.blood names the exchange folder in REND_PREVIEW. Main thread only.
#pragma once
#include <dlfcn.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

enum {
    PREVIEW_POLL = 16,   // Refreshes between checks for a revision.
    PREVIEW_TRIAL = 60,  // Ticks a revision must survive on a copy of the session.
    PREVIEW_OUTPUT = 16, PREVIEW_SHARED = 8, // Output words, of which the first are public.
    PREVIEW_ROUTE = 5, PREVIEW_BUTTONS = 6, // The word that names a screen, and the answers a button can have.
    PREVIEW_PANEL = 120 * 54, // Pixels of the standard buttons at 1x.
    PREVIEW_RESTART = 128, PREVIEW_WHOLE = 256,
    PREVIEW_ARRIVED = 32 // The word of the history with the length of the messages, in a typed world that has any.
};

// Only a world that keeps facts of a server has this one.
#ifdef REND_FACTS
#define PREVIEW_FACTS(X) X(facts)
#else
#define PREVIEW_FACTS(X)
#endif
#ifdef REND_TYPING
#define PREVIEW_TYPING(X) X(fields) X(desk_close) X(desk_turn) X(desk_accept) X(desk_focus) X(desk_edit) X(desk_take) X(desk_taken) \
    X(desk_shows)
#else
#define PREVIEW_TYPING(X)
#endif
#ifdef REND_HANDS
#define PREVIEW_HANDS(X) X(hands_open) X(hands_shown) X(hands_follow) X(hands_changed) X(hands_resize) X(hands_finger) X(hands_turn) \
    X(hands_interrupt) X(hands_take) X(hands_heard)
#else
#define PREVIEW_HANDS(X)
#endif
#ifdef REND_AXES
#define PREVIEW_AXES(X) X(axes_pad) X(axes_take) X(axes_heard)
#else
#define PREVIEW_AXES(X)
#endif
#ifdef REND_KEYBOARD
#define PREVIEW_KEYBOARD(X) X(keyboard)
#else
#define PREVIEW_KEYBOARD(X)
#endif
#if defined REND_REELS && !defined REND_TYPED_PRACTICE
#define PREVIEW_REEL(X) X(reel_size) X(reel) X(reel_note) X(reel_cut)
#else
#define PREVIEW_REEL(X)
#endif
#define PREVIEW_ENTRIES(X) X(open) X(advance) X(prepare) X(draw) X(agent) X(route) X(profile) \
    X(buttons_at) X(buttons_draw) X(window_draw) PREVIEW_FACTS(X) PREVIEW_TYPING(X) PREVIEW_HANDS(X) PREVIEW_AXES(X) \
    PREVIEW_KEYBOARD(X) PREVIEW_REEL(X)

typedef struct {
#define X(name) __typeof__(&rend_##name) name;
    PREVIEW_ENTRIES(X)
#undef X
    __typeof__(&game_last_trap_msg) trap;
    void *library; // Null for the one inside the app.
} PreviewGame;

static PreviewGame preview_game = {
#define X(name) .name = rend_##name,
    PREVIEW_ENTRIES(X)
#undef X
    .trap = game_last_trap_msg,
};

#define rend_open preview_game.open
#define rend_advance preview_game.advance
#define rend_prepare preview_game.prepare
#define rend_draw preview_game.draw
#define rend_agent preview_game.agent
#define rend_route preview_game.route
#define rend_profile preview_game.profile
#define rend_buttons_at preview_game.buttons_at
#define rend_buttons_draw preview_game.buttons_draw
#define rend_window_draw preview_game.window_draw
#ifdef REND_FACTS
#define rend_facts preview_game.facts
#endif
#ifdef REND_TYPING
#define rend_fields preview_game.fields
#define rend_desk_close preview_game.desk_close
#define rend_desk_turn preview_game.desk_turn
#define rend_desk_accept preview_game.desk_accept
#define rend_desk_focus preview_game.desk_focus
#define rend_desk_edit preview_game.desk_edit
#define rend_desk_take preview_game.desk_take
#define rend_desk_taken preview_game.desk_taken
#define rend_desk_shows preview_game.desk_shows
#endif
#ifdef REND_HANDS
#define rend_hands_open preview_game.hands_open
#define rend_hands_shown preview_game.hands_shown
#define rend_hands_follow preview_game.hands_follow
#define rend_hands_changed preview_game.hands_changed
#define rend_hands_resize preview_game.hands_resize
#define rend_hands_finger preview_game.hands_finger
#define rend_hands_turn preview_game.hands_turn
#define rend_hands_interrupt preview_game.hands_interrupt
#define rend_hands_take preview_game.hands_take
#define rend_hands_heard preview_game.hands_heard
#endif
#ifdef REND_AXES
#define rend_axes_pad preview_game.axes_pad
#define rend_axes_take preview_game.axes_take
#define rend_axes_heard preview_game.axes_heard
#endif
#ifdef REND_KEYBOARD
#define rend_keyboard preview_game.keyboard
#endif
#if defined REND_REELS && !defined REND_TYPED_PRACTICE
#define rend_reel_size preview_game.reel_size
#define rend_reel preview_game.reel
#define rend_reel_note preview_game.reel_note
#define rend_reel_cut preview_game.reel_cut
#endif

// The host's own buffers. A reload replaces the art, the wall and the output in place.
typedef struct {
    uint32_t *run, *history, *previous, *output, *wall;
    uint32_t **art, *art_words;
    uint32_t words, world, history_words, wall_words, pixels; // `world` is the length a session expects.
    uint32_t seed, profile, version, access;
} PreviewSession;

static char preview_error[512];

static bool preview_refuse(const PreviewGame *g, const char *entry) {
    const char *trap = g->trap();
    snprintf(preview_error, sizeof preview_error, "rend_%s refused the session%s%s", entry,
             trap && *trap ? ": " : "", trap ? trap : "");
    return false;
}

// Whether the revision can say what its pieces and pictures are, which a host asks for after drawing.
static bool preview_settle(const PreviewGame *g, const uint32_t *run, uint32_t *list) {
    const char *wrong = NULL;
#ifdef REND_PIECES
    wrong = pieces_try(g->library, run, list, REND_FRAME_WORDS);
#endif
#ifdef REND_LIBRARY
    if (!wrong) wrong = named_try(g->library, run, list, REND_FRAME_WORDS);
#endif
    (void)run;
    (void)list;
    if (!wrong || !strchr(wrong, ' ')) return !wrong || preview_refuse(g, wrong);
    snprintf(preview_error, sizeof preview_error, "%s", wrong); // It is no name of a call.
    return false;
}

// Runs the revision on a copy of the live session. On success the copy's wall is ready to show
// and `output` holds the live public words with this library's own private ones.
static bool preview_try(const PreviewSession *s, const PreviewGame *g, uint32_t *art, uint32_t art_words,
                        uint32_t *copy, uint32_t *output, uint32_t *wall) {
    uint32_t *run = copy, *history = run + s->words, *previous = history + s->history_words;
    uint32_t *o = previous + s->words, *scratch = o + PREVIEW_OUTPUT;
    uint32_t *pixels = (uint32_t *)(((uintptr_t)(scratch + s->wall_words) + 15) & ~(uintptr_t)15); // A list needs that.
    const size_t word = sizeof(uint32_t);
    if (g->prepare(art, art_words, wall, s->wall_words) != 1) return preview_refuse(g, "prepare");
    if (g->open(s->seed, s->profile, s->version, s->access, run, s->world, history, s->history_words,
                previous, s->world, o, PREVIEW_OUTPUT) != 1) return preview_refuse(g, "open");
    memcpy(o, s->output, PREVIEW_SHARED * word);
    memcpy(output, o, PREVIEW_OUTPUT * word);
    memcpy(run, s->run, s->words * word);
    if (s->history_words) memcpy(history, s->history, s->history_words * word);
    if (REND_WORLD_SPAN == 1 && s->history_words > PREVIEW_ARRIVED) history[PREVIEW_ARRIVED] = 0; // The last tick took them.
    memcpy(previous, s->previous, s->words * word);
    if (s->wall_words) memcpy(scratch, wall, s->wall_words * word);

    // The same state must hold the same save, or its layout has moved.
    if (g->profile(run, s->world) != preview_game.profile(s->run, s->world)) {
        snprintf(preview_error, sizeof preview_error, "the state layout or the save format changed");
        return false;
    }
    const uint32_t source = s->access > 1 ? s->access - 1 : 0;
    for (unsigned tick = 0;; tick++) {
        const bool last = tick == PREVIEW_TRIAL || o[0] & PREVIEW_RESTART;
        if ((!tick || last) && g->draw(run, s->world, history, s->history_words, previous, s->world, art, art_words,
                scratch, s->wall_words, PREVIEW_WHOLE, pixels, REND_FRAME_SPAN, o, PREVIEW_OUTPUT) != 1)
            return preview_refuse(g, "draw");
        if ((!tick || last) && !preview_settle(g, run, pixels)) return false;
        if (!tick || last) { // Every button under the pointer, in a window and in full screen.
            uint32_t *picture = calloc(s->pixels, word);
            bool drawn = picture != NULL;
            for (uint32_t i = 0; drawn && i < 2 * PREVIEW_BUTTONS; i++)
                drawn = g->window_draw(o[PREVIEW_ROUTE], i / 2, i % 2, picture, s->pixels) == 1;
            free(picture);
            if (!drawn) return preview_refuse(g, "window_draw");
        }
        static uint32_t panel[PREVIEW_PANEL];
        for (uint32_t i = 0; !tick && i < 4 * PREVIEW_BUTTONS; i++) { // Pressed in or not as well.
            if (g->buttons_draw(i / 4, i % 2, i / 2 % 2, 1, panel, PREVIEW_PANEL) != 1)
                return preview_refuse(g, "buttons_draw");
        }
#ifdef REND_TYPING
        static rend_Form form;
        if (!tick) memset(&form, 0, sizeof form);
        if (g->fields(run, s->world, &form, 1) > 1 || (g->trap() && *g->trap())) return preview_refuse(g, "fields");
#endif
        if (last) return true;
        if (g->advance(0, 0, 0, source, run, s->world, history, s->history_words, previous, s->world,
                       o, PREVIEW_OUTPUT) != 1) return preview_refuse(g, "advance");
    }
}

static bool preview_open(const char *path, PreviewGame *g) {
    void *library = dlopen(path, RTLD_NOW | RTLD_LOCAL);
    bool found = library != NULL;
#define X(name) found = found && (g->name = (__typeof__(g->name))dlsym(library, "rend_" #name));
    PREVIEW_ENTRIES(X)
#undef X
    found = found && (g->trap = (__typeof__(g->trap))dlsym(library, "game_last_trap_msg"));
    g->library = library;
    // Libraries stay mapped until exit, because each one registers its own thread cleanup.
    if (!found) snprintf(preview_error, sizeof preview_error, "%s", dlerror() ?: "the library is incomplete");
    return found;
}

static uint32_t *preview_art(const char *path, uint32_t *words) {
    FILE *file = fopen(path, "rb");
    long bytes = file && !fseek(file, 0, SEEK_END) ? ftell(file) : -1;
    uint32_t *art = bytes >= 0 && bytes % 4 == 0 && bytes / 4 <= UINT32_MAX ? malloc((size_t)bytes + 4) : NULL;
    if (art && (fseek(file, 0, SEEK_SET) || fread(art, 1, (size_t)bytes, file) != (size_t)bytes)) {
        free(art);
        art = NULL;
    }
    if (file) fclose(file);
    if (art) *words = (uint32_t)(bytes / 4);
    else snprintf(preview_error, sizeof preview_error, "could not read the artwork");
    return art;
}

static bool preview_load(const PreviewSession *s, const char *base) {
    static uint32_t *ours, *retired; // Sound may still read the art it started with.
    char path[PATH_MAX];
    PreviewGame g = {0};
    uint32_t art_words = 0, output[PREVIEW_OUTPUT];
    if (s->access == 1) {
        snprintf(preview_error, sizeof preview_error, "a preview must not use the player's save");
        return false;
    }
    snprintf(path, sizeof path, "%s.dylib", base);
    if (!preview_open(path, &g)) return false;
    snprintf(path, sizeof path, "%s.art", base);
    uint32_t *art = preview_art(path, &art_words);
    if (!art) return false;

    const size_t copied = 2 * (size_t)s->words + s->history_words + PREVIEW_OUTPUT + s->wall_words + REND_FRAME_WORDS + 4;
    uint32_t *copy = calloc(copied + s->wall_words + 1, sizeof *copy);
    uint32_t *wall = copy ? copy + copied : NULL;
    if (!copy) snprintf(preview_error, sizeof preview_error, "not enough memory for a trial");
    bool ready = copy && preview_try(s, &g, art, art_words, copy, output, wall);
#ifdef REND_PACKED
    // The new graphics commit only after the game proved it can resume our world.
    if (ready) ready = packet_prepare(art, art_words, REND_WIDTH, REND_HEIGHT, preview_error);
#endif
    if (ready) {
        if (s->wall_words) memcpy(s->wall, wall, s->wall_words * sizeof *wall);
        memcpy(s->output, output, sizeof output);
        *s->art = art;
        *s->art_words = art_words;
        preview_game = g;
        free(retired);
        retired = ours;
        ours = art;
    } else {
        free(art);
    }
    free(copy);
    return ready;
}

// Only a successful trial changes the revision reported to live commands.
static char preview_installed[65];

// Call once per display refresh, between ticks. Returns true after a reload. The host then exchanges
// its pieces and its library, restarts sound from the new art, stops recording and redraws. A refused revision changes nothing.
static bool preview_refresh(const PreviewSession *s) {
    static unsigned refreshes;
    static char seen[65];
    const char *home = getenv("REND_PREVIEW");
    if (!home || refreshes++ % PREVIEW_POLL) return false;
    char path[PATH_MAX], temporary[PATH_MAX], revision[65] = "";
    snprintf(path, sizeof path, "%s/next", home);
    FILE *file = fopen(path, "r");
    if (!file) return false;
    const bool fresh = fscanf(file, "%64[a-f0-9]", revision) == 1 && strcmp(revision, seen);
    fclose(file);
    if (!fresh) return false;
    memcpy(seen, revision, sizeof seen);

    snprintf(path, sizeof path, "%s/%s", home, revision);
    const bool loaded = preview_load(s, path);
    if (loaded) memcpy(preview_installed, revision, sizeof preview_installed);
    snprintf(temporary, sizeof temporary, "%s/receipt.tmp", home);
    snprintf(path, sizeof path, "%s/receipt", home);
    if ((file = fopen(temporary, "w"))) {
        fprintf(file, "%s\n%s", revision, loaded ? "" : preview_error);
        if (!fclose(file)) rename(temporary, path);
    }
    return loaded;
}

// A test creates `ask` in the exchange folder to learn what the player sees. The answer, in `state`,
// is the world followed by the picture on screen.
static bool preview_asked(void) {
    const char *home = getenv("REND_PREVIEW");
    char path[PATH_MAX];
    snprintf(path, sizeof path, "%s/ask", home ?: "");
    return home && !unlink(path);
}

static void preview_answer(const PreviewSession *s, const uint32_t *picture) {
    const char *home = getenv("REND_PREVIEW");
    char path[PATH_MAX], temporary[PATH_MAX];
    snprintf(temporary, sizeof temporary, "%s/state.tmp", home);
    snprintf(path, sizeof path, "%s/state", home);
    FILE *file = fopen(temporary, "wb");
    if (!file) return;
    const bool written = fwrite(s->run, sizeof *s->run, s->words, file) == s->words &&
                         fwrite(picture, sizeof *picture, s->pixels, file) == s->pixels;
    if (!fclose(file) && written) rename(temporary, path);
}
