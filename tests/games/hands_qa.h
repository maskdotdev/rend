// The real Mac player with fingers on its trackpad, a wheel and a window that changes its size. The window never opens and the clock
// stands still, so each of them has a known tick. The calls are those that AppKit makes, so nobody's pointer is touched. Only the
// Mac test app includes this file, for tools/checks/src/hands_mac.blood, which knows what the recordings have to hold.
//   CASE=play      somebody plays with all of it, and the recording goes to FIRST
//   CASE=follow    a recording from a phone (--replay FILE), then the player takes over
//   CASE=over      a run that is lost, and the next one in another window
//   CASE=demo      the bot plays (--demo)
//   CASE=practice  a build for practice with a recording (--rematch FILE --at N) from a phone
//   CASE=fixed     a game with a wheel whose stage always has the same size
//   CASE=typed     a game with text fields as well
#undef NDEBUG
#include <assert.h>
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunused-function" // Each game has only some of the cases.

static NSUserDefaults *const preferences = nil;
static const bool qa_controls = false, qa_finished = false;
static const uint32_t stop_at = UINT32_MAX;
static uint32_t calls;
static void qa_events(void) {}
static void qa_hidden(void) {}
static void qa_input(uint32_t *k, uint32_t *x, uint32_t *y) { (void)k; (void)x; (void)y; }
static void qa_ticked(uint32_t k, uint32_t x, uint32_t y) { (void)k; (void)x; (void)y; calls++; }
static void qa_frame(IOSurfaceRef surface, uint32_t alpha, double work, double target) { (void)surface; (void)alpha; (void)work; (void)target; }

// A case that fails ends quietly, without a report of a crash.
static void stop(int number) { (void)number; _exit(3); }
__attribute__((constructor)) static void end_quietly(void) { signal(SIGABRT, stop); }

static void tick(void);
static void reset_game(void);
static bool present(uint32_t alpha, CFTimeInterval until);
static void open_window(void);
static hands_Hands hands;
#ifdef TAPE_SCREEN
static void follow_window(void);
#endif
#ifdef REND_TYPED_PRACTICE
static void practice_open(void);
static bool at_loss;
#endif

// What AppKit would hand to the stage.
@interface HandsTouch : NSObject
@property(copy) id<NSCopying> identity;
@property NSPoint normalizedPosition;
@end
@implementation HandsTouch
@end

@interface HandsEvent : NSObject
@property NSEventModifierFlags modifierFlags;
@property NSPoint locationInWindow;
@property BOOL hasPreciseScrollingDeltas;
@property CGFloat scrollingDeltaX, scrollingDeltaY, magnification;
@property HandsTouch *touch;
@property NSTouchPhase phase;
@property NSEventType type;
@end
@implementation HandsEvent
- (NSSet *)touchesMatchingPhase:(NSTouchPhase)phase inView:(NSView *)view {
    assert(view == (NSView *)stage);
    return phase == self.phase ? [NSSet setWithObject:self.touch] : [NSSet set];
}
@end

// The stage takes the size of a picture when it is drawn, here for nobody.
static void look(void) {
    const BOOL rests = display_link.paused;
    display_link.paused = YES;
    assert(present(WHOLE, CACurrentMediaTime()));
    display_link.paused = rests;
}

// As a refresh of the display does it. Without `drawn` there was no surface for a picture.
static void step_once(bool drawn) {
#ifdef TAPE_SCREEN
    follow_window();
#endif
    tick();
    if (drawn) look();
}
static void go(unsigned ticks) { while (ticks--) step_once(true); }

static void press_key(unsigned short code) {
    for (int i = 0; i < 2; i++) {
        NSEvent *event = [NSEvent keyEventWithType:i ? NSEventTypeKeyUp : NSEventTypeKeyDown location:NSZeroPoint modifierFlags:0 timestamp:0
            windowNumber:window.windowNumber context:nil characters:@"" charactersIgnoringModifiers:@"" isARepeat:NO keyCode:code];
        if (i) [(NSView *)stage keyUp:event];
        else [(NSView *)stage keyDown:event];
    }
}
static void press(void) { press_key(kVK_Space); }

// Another size, and nobody pulls at the window any more.
static void size(double width, double height) {
    [window setContentSize:NSMakeSize(width, height)];
    assert(NSWidth(((NSView *)stage).bounds) == width && NSHeight(((NSView *)stage).bounds) == height);
    usleep(160000);
}

static HandsEvent *over(double x, double y) {
    const double scale = NSWidth(viewport) / stage_width;
    HandsEvent *event = [HandsEvent new];
    event.locationInWindow = [(NSView *)stage convertPoint:NSMakePoint(NSMinX(viewport) + (x + 0.5) * scale, NSMaxY(viewport) - (y + 0.5) * scale) toView:nil];
    return event;
}

// Turns a trackpad by so many points, or a wheel by so many lines, in the direction that AppKit gives.
static void turn(double x, double y, double across, double down, bool lines, NSEventModifierFlags with) {
    HandsEvent *event = over(x, y);
    event.hasPreciseScrollingDeltas = !lines;
    event.scrollingDeltaX = across;
    event.scrollingDeltaY = down;
    event.modifierFlags = with;
    [(NSView *)stage scrollWheel:(NSEvent *)event];
}

static void magnify(double x, double y, double by) {
    HandsEvent *event = over(x, y);
    event.magnification = by;
    [(NSView *)stage magnifyWithEvent:(NSEvent *)event];
}

// A finger on the trackpad, from its lower left corner.
static void finger(int who, NSTouchPhase phase, double x, double y, bool option) {
    HandsEvent *event = [HandsEvent new];
    event.touch = [HandsTouch new];
    event.touch.identity = @(who);
    event.touch.normalizedPosition = NSMakePoint(x, y);
    event.phase = phase;
    event.modifierFlags = option ? NSEventModifierFlagOption : 0;
    if (phase == NSTouchPhaseBegan) [(NSView *)stage touchesBeganWithEvent:(NSEvent *)event];
    else if (phase == NSTouchPhaseMoved) [(NSView *)stage touchesMovedWithEvent:(NSEvent *)event];
    else if (phase == NSTouchPhaseEnded) [(NSView *)stage touchesEndedWithEvent:(NSEvent *)event];
    else [(NSView *)stage touchesCancelledWithEvent:(NSEvent *)event];
}

static void away(void) {
    NSNotification *here = [NSNotification notificationWithName:@"" object:window];
    [host windowDidResignKey:here];
    if ([host respondsToSelector:@selector(windowDidBecomeKey:)]) [host windowDidBecomeKey:here];
}

static void keep(void) {
    size_t bytes = 0;
    const uint32_t *data = tape_bytes(&recording, run, &bytes);
    assert(data && [[NSData dataWithBytes:data length:bytes] writeToFile:@(getenv("FIRST")) atomically:YES]);
}

enum { STAGE_W, STAGE_H, TICK = 6, HEARD }; // In the world of tests/games/pinch.
static bool staged(uint32_t width, uint32_t height) { return stage_width == width && stage_height == height && run[STAGE_W] == width && run[STAGE_H] == height; }

#if TAPE_QUEUE
static void play(void) {
    assert(((NSView *)stage).allowedTouchTypes == NSTouchTypeMaskIndirect);
    // Until the first input the run begins once more with every size that stays.
    assert(staged(640, 360));
    go(2);
    const double began = CACurrentMediaTime();
    [window setContentSize:NSMakeSize(700, 500)];
    step_once(true);
    assert(staged(640, 360) || CACurrentMediaTime() - began >= 0.15);
    size(800, 450);
    go(1);
    assert(staged(800, 450) && !recording.length);

    // A server, the size and a finger in the first tick. Without Option a finger only moves the pointer.
    const uint32_t word = 9;
    assert(rend_deliver(NULL, 16, &word, 1));
    press();
    finger(1, NSTouchPhaseBegan, 0.25, 0.5, true);
    finger(2, NSTouchPhaseBegan, 0.5, 0.5, false);
    go(1);
    assert(recording.length == 1);

    // A finger lands and moves within a tick. The wheel rests while fingers play.
    finger(3, NSTouchPhaseBegan, 0.75, 0.5, true);
    finger(3, NSTouchPhaseMoved, 0.76, 0.5, false);
    finger(2, NSTouchPhaseMoved, 0.6, 0.5, true);
    turn(100, 50, 0, -30, false, 0);
    go(3);

    // A new size waits for the fingers. One of them lifts beyond the edge.
    size(1000, 500);
    go(1);
    finger(2, NSTouchPhaseEnded, 0.6, 0.5, false);
    finger(1, NSTouchPhaseEnded, 1.2, -0.1, false);
    finger(3, NSTouchPhaseCancelled, 0.76, 0.5, false);
    go(1);
    assert(staged(800, 450));
    go(1);
    assert(staged(1000, 500));

    // A trackpad has fractions, a wheel has lines, and Control or two fingers pinch.
    turn(100, 50, 0, -12.6, false, 0);
    go(1);
    turn(100, 50, 0, -0.6, false, 0);
    go(1);
    turn(101, 51, 1, 2, true, 0);
    go(1);
    turn(102, 52, -7, 0, false, 0);
    turn(103, 53, 0, -5, false, NSEventModifierFlagControl);
    go(1);
    magnify(104, 54, 0.5);
    go(1);
    magnify(104, 54, -1);
    turn(999, 499, 0, -3, false, 0);
    go(1);

    // A finger that comes and goes between two ticks, with the wheel right after it.
    finger(4, NSTouchPhaseBegan, 0.1, 0.875, true);
    finger(4, NSTouchPhaseEnded, 0.1, 0.875, true);
    turn(5, 6, 0, -8, false, 0);
    go(3);

    // Another window ends all of it, and the game waits for a press. What moves until then is lost.
    finger(5, NSTouchPhaseBegan, 0.5, 0.5, true);
    go(1);
    finger(6, NSTouchPhaseBegan, 0.4, 0.4, true);
    away();
    finger(5, NSTouchPhaseMoved, 0.7, 0.7, true);
    turn(5, 6, 0, -8, false, 0);
    size(900, 500);
    const uint32_t before = recording.length;
    go(3);
    finger(7, NSTouchPhaseBegan, 0.3, 0.3, true);
    go(1);
    turn(5, 6, 0, -8, false, 0);
    assert(recording.length == before && staged(1000, 500));
    press();
    go(3);
    assert(recording.length == before + 3 && staged(900, 500));
    for (int who = 5; who < 8; who++) finger(who, NSTouchPhaseEnded, 0.5, 0.5, true);

    // The picture stays as it is as long as the game waits, and nobody's first press is for another one.
    away();
    size(850, 500);
    go(2);
    press();
    go(1);
    assert(recording.length == before + 4 && staged(900, 500));
    go(1);
    assert(staged(850, 500));

    // Nothing changes under a press, and the pointer has no place in a picture of another size.
    size(900, 500);
    press();
    go(1);
    assert(staged(850, 500));
    go(1);
    assert(staged(900, 500));
    [(NSView *)stage mouseMoved:[NSEvent mouseEventWithType:NSEventTypeMouseMoved location:over(850, 10).locationInWindow modifierFlags:0
        timestamp:0 windowNumber:window.windowNumber context:nil eventNumber:0 clickCount:0 pressure:0]];
    go(1);
    mouse_held = true;
    size(500, 400);
    go(2);
    assert(staged(900, 500));
    mouse_held = false;

    // A picture can come late. Until then a touch belongs to the one before, and still lies on the stage.
    step_once(false);
    assert(stage_width == 900 && run[STAGE_W] == 500);
    finger(8, NSTouchPhaseBegan, 0.99, 0.01, true);
    pointer_x = 899;
    pointer_y = 499;
    go(1);
    assert(staged(500, 400));
    finger(8, NSTouchPhaseEnded, 0, 0.999, true);
    pointer_x = pointer_y = 0;
    go(2);

    // Beside the largest picture there is nothing to scroll, and a window that is hidden hears nothing.
    size(2000, 300);
    go(1);
    assert(staged(1920, 300) && NSMinX(viewport) > 30);
    turn(-10, 10, 0, -8, false, 0);
    turn(1930, 10, 0, -8, false, 0);
    go(1);
    display_link.paused = YES;
    turn(10, 10, 0, -8, false, 0);
    finger(8, NSTouchPhaseBegan, 0.5, 0.5, true);
    display_link.paused = NO;
    go(1);
    keep();

    // Another run knows nothing of a finger that is still there, and neither does the wheel.
    const uint32_t told = run[HEARD];
    finger(9, NSTouchPhaseBegan, 0.5, 0.5, true);
    go(1);
    assert(run[HEARD] == told + 1);
    reset_game();
    look();
    press();
    go(1);
    finger(9, NSTouchPhaseMoved, 0.6, 0.5, true);
    turn(10, 10, 0, -8, false, 0);
    assert(hands.turned);
    go(1);
    assert(!hands.turned && recording.length == 2 && !run[HEARD]);
}

static void follow(void) {
    // Whoever only looks changes nothing, and the picture has the size of the phone.
    size(700, 400);
    const PixelTape whole = replay;
    for (int again = 0; again < 2; again++) { // The second time nothing happens to the window.
        replay = whole;
        played = 0;
        reset_game();
        look();
        for (uint32_t i = 0; watching && (again || i < 15); i++) {
            assert(played == i && staged(390, 844));
            if (!again && i == 5) size(800, 400);
            if (!again && i == 10) size(700, 400);
            turn(10, 10, 0, -8, false, 0);
            finger(1, NSTouchPhaseBegan, 0.5, 0.5, true);
            assert(!hands.turned);
            go(1);
        }
    }
    assert(staged(390, 844) && played == 30);
    // The run goes on with a press, first in the picture that it had. Nobody holds the finger of the recording.
    usleep(160000);
    go(2);
    assert(staged(390, 844));
    press();
    go(3);
    assert(staged(700, 400));
    finger(1, NSTouchPhaseMoved, 0.6, 0.5, true); // It landed while the recording played.
    go(1);
    keep();
    reset_game();
    look();
    assert(staged(700, 400));
}

static void over_and_again(void) {
    press();
    finger(1, NSTouchPhaseBegan, 0.5, 0.5, true);
    go(600);
    assert(flags & (WON | LOST) && recording.length == 600);
    // There is nothing to scroll in a run that is over, and its picture stays.
    turn(10, 10, 0, -8, false, 0);
    finger(1, NSTouchPhaseEnded, 0.5, 0.5, true);
    size(700, 400);
    go(120); // A press right after the end would be for the run that is over.
    assert(recording.length == 600 && staged(640, 360));
    press();
    go(3); // The first tick only begins another run.
    assert(recording.length == 2 && staged(700, 400) && !run[HEARD]);
    keep();
}

static void bot(void) {
    size(700, 400);
    go(1);
    assert(staged(700, 400));
    turn(10, 10, 0, -8, false, 0);
    finger(1, NSTouchPhaseBegan, 0.5, 0.5, true);
    go(1);
    assert(!hands.turned && !run[HEARD]);
    size(800, 400);
    go(1);
    assert(staged(800, 400) && !run[HEARD]);
}
#endif

#ifdef REND_TYPED_PRACTICE
// The recording's batch comes first and alone, in the picture of the phone. Then the window has its say, and each try begins anew.
static void practise(void) {
    practice_open();
    rematch = false;
    look();
    size(700, 400);
    const uint32_t at = run[TICK], heard = run[HEARD];
    for (int i = 0; i < 2; i++) {
        assert(run[TICK] == at && run[HEARD] == heard && staged(390, 844));
        finger(1, NSTouchPhaseBegan, 0.5, 0.5, true);
        go(2);
        assert(run[TICK] == at && run[HEARD] == heard && staged(390, 844));
        finger(1, NSTouchPhaseEnded, 0.5, 0.5, true);
        press();
        usleep(160000);
        go(1);
        assert(run[TICK] == at + 1 && run[HEARD] == heard + 1 && staged(390, 844));
        go(1); // Nobody holds the finger that landed with the recording's batch.
        assert(run[TICK] == at + 2 && run[HEARD] == heard + 2);
        go(1);
        assert(staged(700, 400) && run[HEARD] == heard + 2);
        finger(1, NSTouchPhaseBegan, 0.5, 0.5, true);
        go(2);
        assert(run[TICK] == at + 5 && run[HEARD] == heard + 3);
        press_key(kVK_ANSI_R);
        look();
    }
    assert(!recording.length);
}
#endif

#if defined TAPE_WHEEL && !defined TAPE_SCREEN
static void fixed(void) {
    size(900, 600);
    assert(fabs(NSHeight(viewport) - 506.25) < 1 && NSMinY(viewport) > 40);
    press();
    go(1);
    turn(10, -20, 0, -8, false, 0); // In the bar over the picture.
    go(1);
    for (int i = 0; i < 3; i++) { turn(320, 180, -20, -11, false, 0); go(1); }
    keep();
}
#endif

#ifdef REND_TYPING
@class Line;
static NSMutableArray<Line *> *lines;
static Line *editing;
static NSTextView *editor;
static void typing_show(void);
static NSString *line_text(Line *line);

// Somebody writes while the window gets its size. The text stays, and the wheel turns the game's list also over a field.
static void typed(void) {
    typing_show();
    assert(lines.count == 2 && [window makeFirstResponder:(NSView *)lines[0]] && editing == lines[0]);
    [editor insertText:@"!" replacementRange:NSMakeRange(NSNotFound, 0)];
    NSString *said = line_text(editing);
    assert([said hasSuffix:@"!"]);
    size(800, 450);
    follow_window();
    look();
    assert(stage_width == 800 && !recording.length);
    typing_show();
    assert(editing && [line_text(editing) isEqual:said]);
    press();
    go(1);
    // AppKit's own views see this one first, so it has to be real. Without a window its place counts from the corner of the display.
    const NSPoint at = over(100, 76).locationInWindow;
    CGEventRef wheel = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 1, -5);
    CGEventSetLocation(wheel, CGPointMake(at.x, NSMaxY(NSScreen.screens[0].frame) - at.y));
    [editor scrollWheel:[NSEvent eventWithCGEvent:wheel]];
    CFRelease(wheel);
    HandsEvent *pinch = over(100, 76);
    pinch.type = NSEventTypeMagnify;
    pinch.magnification = 1;
    [editor magnifyWithEvent:(NSEvent *)pinch];
    go(1);
    keep();
}
#endif

static void run_case(void) {
    const char *name = getenv("CASE") ?: "";
    open_window();
    // It never reaches a run loop, but it can be paused.
    display_link = [NSScreen.mainScreen displayLinkWithTarget:host selector:@selector(displayRefreshed:)];
    if (!watching) seed = 7;
    reset_game();
    look();
    if (!name[0]) abort();
#if TAPE_QUEUE
    else if (!strcmp(name, "play")) play();
    else if (!strcmp(name, "follow")) follow();
    else if (!strcmp(name, "over")) over_and_again();
    else if (!strcmp(name, "demo")) bot();
#endif
#ifdef REND_TYPED_PRACTICE
    else if (!strcmp(name, "practice")) practise();
#endif
#if defined TAPE_WHEEL && !defined TAPE_SCREEN
    else if (!strcmp(name, "fixed")) fixed();
#endif
#ifdef REND_TYPING
    else if (!strcmp(name, "typed")) typed();
#endif
    else abort();
}

static void qa_start(void) {
    @try { run_case(); } @catch (NSException *wrong) { // AppKit would go on after it.
        fprintf(stderr, "%s\n", wrong.reason.UTF8String);
        abort();
    }
    exit(0);
}
#pragma clang diagnostic pop
