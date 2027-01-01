// What the Mac player makes of a mouse that leaves the picture, without a Mac. tools/checks/src/hover.blood takes these functions and
// the keys of a tick out of pixels.m as they are. Only AppKit is missing.
#include <assert.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>

#define MIN(a, b) ((a) < (b) ? (a) : (b))
#define MAX(a, b) ((a) > (b) ? (a) : (b))
enum { TAPS = 1, REND_PRIMARY = 1, REND_POINT = 2, REND_AWAY = 4, NSEventTypeLeftMouseDown = 1 };
typedef struct { double x, y; } NSPoint;
typedef struct { NSPoint at; int type; } Event;

static uint32_t pointer_x, pointer_y, pace[2];
static const double stage_width = 320, stage_height = 180;
static bool mouse_held, pointed, in_picture, in_view, hovered, dirty;
static NSPoint spot(Event event) { return event.at; }
static bool hover(Event event) { return in_picture = event.at.x >= 0 && event.at.x < stage_width && event.at.y >= 0 && event.at.y < stage_height; }
#include "pointer.h" // pointer_left(), point() and pointer_keys()

static void at(double x, double y) { point((Event){.at = {x, y}}); }
static uint32_t tick(void) {
    const uint32_t keys = pointer_keys() | pace[TAPS];
    pace[TAPS] = 0;
    return keys;
}

int main(void) {
    assert(tick() == REND_AWAY);
    at(0, 0);
    assert(tick() == REND_POINT && tick() == 0);
    at(0, -5);
    assert(tick() == REND_AWAY);
    at(0, 0);
    assert(tick() == REND_POINT && tick() == 0);
    at(9, 9);
    pointer_left();
    assert(tick() == (REND_POINT | REND_AWAY) && tick() == REND_AWAY && pointer_x == 9);
    at(9, 9);
    assert(tick() == REND_POINT);
    // A held button aims from outside and says so only once it is up.
    mouse_held = true;
    at(9, -5);
    assert(tick() == REND_PRIMARY && pointer_x == 9 && pointer_y == 0);
    pointer_left();
    assert(tick() == REND_PRIMARY);
    mouse_held = false;
    assert(tick() == REND_AWAY);
    return 0;
}
