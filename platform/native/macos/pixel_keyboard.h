// The keys with a word of their own, for games that ask for them in the native Mac player. engine/src/keyboard.blood decides what the
// game hears and keeps how the keys are in the history. pixels.m includes this file once, before anything releases a key. Main thread only.
#pragma once

enum { BOARD_FRESH, BOARD_MESSAGE = 2, BOARD_KEYS = 4, BOARD }; // What the rules leave for a host. Presses are at TAPS.
static uint32_t board[BOARD];
static const uint32_t apart_masks[HARDWARE_KEYS] = REND_KEYBOARD;
static uint32_t apart_held[HARDWARE_KEYS];
#ifdef REND_PREVIEW
static uint32_t preview_board; // What the steps of a paused preview hold.
static bool preview_stepping;
#endif

static void board_release(void) {
    memset(apart_held, 0, sizeof apart_held);
    rend_cancel(0, false, board, BOARD);
}

// `kept` is the other key on the same bit that is still down, which a second one must not lift for a tick.
static void board_press(unsigned short code, uint32_t kept) {
    apart_held[code] = apart_masks[code];
    board[TAPS] |= apart_masks[code] & ~kept;
}

// Leaves what is new as a message in the board and returns its length.
static uint32_t board_look(void) {
    uint32_t held = 0;
#ifdef REND_PREVIEW
    if (preview_stepping) held = preview_board;
    else
#endif
    for (unsigned i = 0; i < HARDWARE_KEYS; i++) held |= apart_held[i];
    return rend_keyboard(held, history, HISTORY, board, BOARD);
}

// Puts the message behind those of a tick.
static uint32_t board_add(uint32_t typed) {
    const uint32_t before = history[ARRIVED];
    memcpy(history + INBOX + before, board + BOARD_MESSAGE, typed * sizeof *board);
    return history[ARRIVED] = before + typed;
}

#ifdef REND_TYPED_PRACTICE
// The keys that were recorded with the first input of a try are those of somebody else.
static void board_strip(void) {
    uint32_t *at = history + INBOX, *end = at + history[ARRIVED];
    while (at < end && at[0] != 9) at += 2 + at[1];
    if (at >= end) return;
    memmove(at, at + 3, (size_t)(end - at - 3) * sizeof *at);
    history[ARRIVED] -= 3;
}
#endif
