// The sticks and triggers of controllers, for games that ask for them in the native Mac player. engine/src/axes.blood decides what
// the game hears of them. pixels.m includes this file once, before it opens a run. Main thread only.
#pragma once

enum { AXES_KNOWN = 3, AXES_MESSAGE = 5, AXES = 9 }; // What the rules keep for a host, and where.
static uint32_t axes[AXES];

// Nobody steers while another window or a text field has the keyboard, and a controller that is gone rests.
static void axes_look(void) {
    memset(axes, 0, AXES_KNOWN * sizeof *axes);
    if (!window.keyWindow) return;
#ifdef REND_TYPING
    if (editing) return;
#endif
    int32_t now[PADS][6];
    pixel_pad_axes(now);
    for (unsigned i = 0; i < PADS; i++)
        rend_axes_pad(now[i][0], now[i][1], now[i][2], now[i][3], now[i][4], now[i][5], axes, AXES);
}

// Puts what changed behind the messages of a tick.
static uint32_t axes_take(void) {
    axes_look();
    const uint32_t before = history[ARRIVED], news = rend_axes_take(axes, AXES);
    memcpy(history + INBOX + before, axes + AXES_MESSAGE, news * sizeof *axes);
    return history[ARRIVED] = before + news;
}

// This tick counted, also one of a recording.
static void axes_heard(uint32_t n) { rend_axes_heard(history + INBOX, n, axes, AXES); }

// A new world knows of none.
static void axes_open(void) { memset(axes + AXES_KNOWN, 0, (AXES_MESSAGE - AXES_KNOWN) * sizeof *axes); }
