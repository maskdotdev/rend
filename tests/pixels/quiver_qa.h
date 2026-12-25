// The part of the Quiver test that the shared replay hooks in tools/pixels/evidence.h leave out. A branch
// takes over from the replay with a real click, then holds and releases Space through AppKit.
static uint32_t qa_at;
static PixelTape qa_branch;

static void qa_open(void) {
    // Set before the window opens, so that windows running side by side never cover each other.
    const char *slot = getenv("QUIVER_SLOT"), *branch = getenv("QUIVER_BRANCH"), *at = getenv("QUIVER_AT");
    const NSRect area = NSScreen.mainScreen.visibleFrame;
    if (slot) [window setFrameOrigin:NSMakePoint(NSMinX(area) + 20 + atoi(slot) * (WIDTH + 20), NSMinY(area) + 20)];
    if (!branch) return;
    NSData *file = [NSData dataWithContentsOfFile:@(branch)];
    qa_at = at ? (uint32_t)atoi(at) : 0;
    if (!qa_at || qa_at >= replay.length || !tape_open(&qa_branch, file.bytes, file.length)) qa_fail("needs a branch");
    stop_at = qa_branch.length;
}

static void qa_events(void) {
    static bool held;
    uint32_t keys, x, y;
    if (!calls) qa_open();
    if (!qa_branch.length) return;
    if (!tape_next(&qa_branch, &keys, &x, &y)) qa_fail("the branch ended early");
    if (calls < qa_at) return;
    if (calls == qa_at) {
        if (!watching) qa_fail("the replay ended early");
        for (int up = 0; up < 2; up++) {
            NSEvent *event = [NSEvent mouseEventWithType:up ? NSEventTypeLeftMouseUp : NSEventTypeLeftMouseDown
                location:NSMakePoint(WIDTH / 2, HEIGHT / 2) modifierFlags:0 timestamp:CACurrentMediaTime()
                windowNumber:window.windowNumber context:nil eventNumber:up clickCount:1 pressure:!up];
            if (up) [stage mouseUp:event];
            else [stage mouseDown:event];
        }
        if (watching) qa_fail("a click did not take over");
    }
    const bool down = keys == key_masks[kVK_Space];
    if (keys && !down) qa_fail("the branch needs another key");
    if (down == held) return;
    held = down;
    NSEvent *event = [NSEvent keyEventWithType:down ? NSEventTypeKeyDown : NSEventTypeKeyUp
        location:NSZeroPoint modifierFlags:0 timestamp:CACurrentMediaTime() windowNumber:window.windowNumber
        context:nil characters:@" " charactersIgnoringModifiers:@" " isARepeat:NO keyCode:kVK_Space];
    if (down) [stage keyDown:event];
    else [stage keyUp:event];
}
