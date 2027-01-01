// What the Mac player makes of a mouse that leaves the picture, without a Mac. tools/checks/src/hover.blood takes the handlers of the
// mouse, taking over and the keys of a tick out of pixels.m as they are. AppKit, and which events it sends, is missing.
#include <assert.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>

#define MIN(a, b) ((a) < (b) ? (a) : (b))
#define MAX(a, b) ((a) > (b) ? (a) : (b))
enum { TAPS = 1, REND_PRIMARY = 1, REND_POINT = 2, REND_SECONDARY = 16, NSEventTypeLeftMouseDown = 1, NSEventTypeOther = 2 };
#define REND_AWAY 4 // the source asks for it with #if
enum { MOVE_WINDOW = 2, CLOSE_WINDOW = 5, NEAR_BUTTONS = 6, SHIFT_PLAYS = 0, NSEventModifierFlagShift = 1 << 17 };
typedef struct { double x, y; } NSPoint;
typedef struct { NSPoint at; int type; unsigned modifierFlags; } Event;

static uint32_t pointer_x, pointer_y, pace[2], armed, profile;
static const double stage_width = 320, stage_height = 180;
static double fought;
static bool mouse_held, pointed, in_picture, in_view, hovered, dirty, guarded, fullscreen, demo, watching, replay;
static unsigned drags, closes;
static uint32_t chrome; // what the window's own buttons say about the place under the mouse

static double CACurrentMediaTime(void) { return 0; }
static NSPoint spot(Event event) { return event.at; }
static bool hover(Event event) { return in_picture = event.at.x >= 0 && event.at.x < stage_width && event.at.y >= 0 && event.at.y < stage_height; }
static uint32_t over_buttons(void) { return chrome; }
static uint32_t under_pointer(void) { return chrome == NEAR_BUTTONS ? 0 : chrome; }
static void press_window_button(uint32_t button) { closes += button == CLOSE_WINDOW; }
static void drag_window(void) { drags++; }
static void tape_clear(bool *tape) { *tape = false; }
static void release_inputs(bool leaving) { (void)leaving, mouse_held = false, pace[TAPS] = 0; }
static void reset_game(void) {}
static void hands_changed(void) {}
#include "pointer.h" // pointer_left(), take_over(), point(), the handlers and pointer_keys()

static Event at(double x, double y) { return (Event){.at = {x, y}, .type = NSEventTypeOther}; }
static Event down_at(double x, double y) { return (Event){.at = {x, y}, .type = NSEventTypeLeftMouseDown}; }
static uint32_t tick(void) {
    const uint32_t keys = pointer_keys() | pace[TAPS];
    pace[TAPS] = 0;
    return keys;
}
#define NEXT(keys, x, y) assert(tick() == (keys) && pointer_x == (x) && pointer_y == (y))

int main(void) {
    enum { PRIMARY = REND_PRIMARY, CAME = REND_POINT, AWAY = REND_AWAY };
    NEXT(AWAY, 0, 0);
    mouse_moved(at(0, 0));
    NEXT(CAME, 0, 0);
    NEXT(0, 0, 0);
    mouse_moved(at(0, -5));
    NEXT(AWAY, 0, 0);
    mouse_moved(at(0, 0));
    NEXT(CAME, 0, 0);
    mouse_moved(at(9, 9));
    pointer_left();
    NEXT(CAME | AWAY, 9, 9);
    mouse_moved(at(9, 9));
    NEXT(CAME, 9, 9);

    // A held button aims at the edge. Only another pixel there is a movement, as in the other players.
    mouse_down(down_at(100, 50));
    NEXT(PRIMARY | CAME, 100, 50);
    mouse_dragged(at(100, -10));
    NEXT(PRIMARY | CAME, 100, 0);
    mouse_dragged(at(100, -20));
    NEXT(PRIMARY, 100, 0);
    mouse_dragged(at(400, -20));
    NEXT(PRIMARY | CAME, 319, 0);
    pointer_left();
    NEXT(PRIMARY, 319, 0);
    mouse_up(at(400, -20));
    NEXT(AWAY, 319, 0);
    // Let go in a bar, with no drag in between, and a whole click with the way out behind it.
    mouse_moved(at(100, 50));
    mouse_down(down_at(100, 50));
    NEXT(PRIMARY | CAME, 100, 50);
    mouse_up(at(100, -10));
    NEXT(AWAY, 100, 50);
    mouse_moved(at(100, 50));
    (void)tick();
    mouse_down(down_at(100, 50));
    mouse_up(at(100, 50));
    pointer_left();
    NEXT(PRIMARY | CAME | AWAY, 100, 50);

    // The other button, in the picture and in a bar.
    right_down(at(60, 60));
    NEXT(REND_SECONDARY | CAME, 60, 60);
    right_dragged(at(60, -10));
    NEXT(AWAY, 60, 60);
    right_down(at(60, -10));
    NEXT(AWAY, 60, 60);

    // The window's own buttons lie over the picture. A press on them is none for the game, and close to them the picture is free.
    mouse_moved(at(40, 40));
    NEXT(CAME, 40, 40);
    chrome = CLOSE_WINDOW;
    mouse_moved(at(20, 20));
    NEXT(AWAY, 40, 40);
    mouse_down(down_at(20, 20));
    right_down(at(20, 20));
    NEXT(AWAY, 40, 40);
    mouse_up(at(20, 20));
    assert(closes == 1);
    NEXT(AWAY, 40, 40);
    mouse_down(down_at(20, 20));
    chrome = 0;
    mouse_up(at(50, 40));
    assert(closes == 1);
    NEXT(CAME, 50, 40);
    chrome = NEAR_BUTTONS;
    mouse_moved(at(45, 40));
    NEXT(CAME, 45, 40);
    chrome = 0;
    // A held button goes on below them.
    mouse_down(down_at(50, 40));
    (void)tick();
    chrome = MOVE_WINDOW;
    mouse_dragged(at(20, 20));
    NEXT(PRIMARY | CAME, 20, 20);
    mouse_up(at(20, 20));
    NEXT(AWAY, 20, 20);

    // Whoever moves the window may let go of it where nobody hears of it.
    mouse_down(down_at(20, 20));
    chrome = 0;
    assert(drags == 1);
    NEXT(AWAY, 20, 20);
    mouse_moved(at(20, 20));
    NEXT(CAME, 20, 20);
    Event shifted = down_at(20, 20);
    shifted.modifierFlags = NSEventModifierFlagShift;
    mouse_down(shifted);
    assert(drags == 2);
    NEXT(AWAY, 20, 20);

    // Whoever takes over has no mouse in the picture until its next event, with a key as with a click.
    watching = true;
    mouse_moved(at(70, 70));
    right_down(at(70, 70));
    take_over(false);
    NEXT(AWAY, 70, 70);
    mouse_moved(at(70, 70));
    NEXT(CAME, 70, 70);
    demo = true;
    mouse_moved(at(71, 70));
    mouse_down(down_at(80, 80));
    assert(!demo && !mouse_held && tick() == AWAY);
    mouse_up(at(80, 80));
    NEXT(CAME, 80, 80);
    // A release while a recording plays takes over nothing.
    watching = true;
    pointed = false;
    mouse_up(at(90, 90));
    assert(watching && !pointed && !pace[TAPS]);
    return 0;
}
