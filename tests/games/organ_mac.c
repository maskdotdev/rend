// What the Mac player does with a key, without a Mac. tools/checks/src/keyboard.blood takes keyDown and the condition of the practice
// hint out of pixels.m as they are, and the rules behind them are the machine code of the organ. Only AppKit is missing.
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "game.h"

enum { HARDWARE_KEYS = 128, WORDS = 14, HISTORY = 43, ARRIVED = 32, INBOX = 34, TAPS = 1, FLAGS = 0, HOME = 4096 };
enum { kVK_ANSI_A = 0, kVK_ANSI_F = 3, kVK_ANSI_V = 9, kVK_ANSI_Q = 12, kVK_ANSI_R = 15, kVK_ANSI_RightBracket = 30, kVK_ANSI_LeftBracket = 33,
       kVK_Space = 49, kVK_Escape = 53 };
enum { NSEventModifierFlagShift = 1 << 17, NSEventModifierFlagControl = 1 << 18, NSEventModifierFlagOption = 1 << 19, NSEventModifierFlagCommand = 1 << 20 };
enum { PRACTICE_REWIND = 1, PRACTICE_FORWARD };
#define REND_TYPED_PRACTICE 1
#define REND_CONFIRM 1u
#define SHORTCUT_KEYS (NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption)
typedef struct { unsigned short keyCode; unsigned modifierFlags; bool ARepeat; } Event;

static uint32_t history[HISTORY], run[WORDS], previous[WORDS], out[16], pace[2], flags;
static const uint32_t key_masks[HARDWARE_KEYS] = {[kVK_Space] = 1};
static uint32_t key_held[HARDWARE_KEYS];
static bool demo, watching, practice, at_loss, fullscreen;
static unsigned saves, retries, homes;
#include "pixel_keyboard.h"
#define APART(code) apart_masks[code]
void save_replay(void) { saves++; } // not static, since a game with V never calls it
static void take_over(bool home) { demo = watching = false; homes += home; board_release(); }
static void practice_start(void) { retries++; }
static void practice_seek(uint32_t way) { (void)way; }
static void practice_cancel(void) { at_loss = true; }
static void toggle_fullscreen(void) { fullscreen = !fullscreen; }
#include "key_down.h" // key_down() and hides_keys()

static void press(unsigned short code, unsigned with) { key_down((Event){.keyCode = code, .modifierFlags = with}); }

// Plays a tick of these ordinary keys and returns what the world knows of the keyboard.
static uint32_t tick(uint32_t keys) {
    history[ARRIVED] = 0;
    board_add(board_look());
    assert(rend_advance(keys, 0, 0, 0, run, 1, history, HISTORY, previous, 1, out, 16) == 1);
    return run[4];
}

int main(void) {
    enum { A = 1 << 0, Q = 1 << 16 };
    assert(rend_open(1, 0, 1, 0, run, 1, history, HISTORY, previous, 1, out, 16) == 1);
    assert(tick(0) == 0 && run[0] == 0);
    press(kVK_ANSI_A, 0);
    assert(tick(0) == A && run[0] == 1);
    press(kVK_Space, 0);
    press(kVK_ANSI_Q, 0);
    assert(key_held[kVK_Space] == 1 && pace[TAPS] == 1 && tick(1) == (A | Q));
    press(kVK_ANSI_A, 0);
    assert(tick(1) == Q && tick(1) == (A | Q));
    board_press(kVK_ANSI_Q, Q); // as the other key on its bit, which holds it
    assert(tick(0) == (A | Q));
    board_release();
    assert(tick(0) == 0);

    // A key of the keyboard takes over a replay or a demo and counts. A shortcut does neither, and an ordinary key takes over as before.
    for (int i = 0; i < 2; i++) {
        watching = !i, demo = i;
        press(kVK_ANSI_Q, NSEventModifierFlagControl);
        assert(watching == !i && demo == i && !board[TAPS]);
        press(kVK_ANSI_Q, 0);
        assert(!watching && !demo && !homes && tick(0) == Q);
        board_release();
        assert(tick(0) == 0);
    }
    watching = true;
    press(kVK_Escape, 0);
    assert(!watching && homes == 1);

    // A paste saves nothing, whoever has V.
    press(kVK_ANSI_V, NSEventModifierFlagControl);
    press(kVK_ANSI_V, NSEventModifierFlagOption);
    press(kVK_ANSI_V, NSEventModifierFlagCommand);
    assert(!saves && !board[TAPS]);
    press(kVK_ANSI_V, 0);
#ifdef REND_SAVER
    assert(!saves && board[TAPS] == 1 << 21);
#else
    assert(saves == 1 && !board[TAPS]);
#endif
    board_release();

    // R belongs to the game here, so a practice asks for Option with it and has to say so.
    practice = true;
    press(kVK_ANSI_R, 0);
    assert(!retries && board[TAPS] == 1 << 17 && hides_keys());
    board_release();
    press(kVK_ANSI_R, NSEventModifierFlagOption);
    assert(retries == 1 && !board[TAPS]);

    // As in practice_start, give the next recorded batch to the session before offering the live controls.
    const uint32_t batches[][7] = {{8, 2, 5, 6, 9, 1, 3}, {9, 1, 3, 8, 2, 5, 6}};
    for (int i = 0; i < 2; i++) {
        history[ARRIVED] = 0;
        assert(rend_open(1, 0, 1, 3, run, 1, history, HISTORY, previous, 1, out, 16) == 1);
        memcpy(history + INBOX, batches[i], sizeof batches[i]);
        history[ARRIVED] = 7;
        assert(rend_practice(history, HISTORY, out, 16) == 1 && !history[ARRIVED]);
        press(kVK_ANSI_A, 0);
        assert(tick(0) == A && run[0] == 1 && !run[7]);
        board_release();
    }
    return 0;
}
