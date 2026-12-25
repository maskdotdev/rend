// Test-only hooks for the signed Quiver player. They stop at the end of a recording and keep the
// tape and some of the surfaces the window showed. A branch takes over from the replay with a real
// click, then holds and releases Space through AppKit. Nothing here reads the game's state.
enum { SHOT_EVERY = 45 }; // Inputs between captured surfaces.

static uint32_t calls, stop_at, qa_at, qa_next_shot;
static bool qa_finished, qa_controls;
static PixelTape qa_branch;
static NSUserDefaults *const preferences = nil; // Quiver has no save.

static _Noreturn void qa_fail(const char *why) {
    fprintf(stderr, "Quiver test: %s after input %u\n", why, calls);
    exit(2);
}

static void qa_write(const char *file, const void *data, size_t bytes) {
    FILE *f = fopen(file, "wx");
    if (!f || !data || fwrite(data, 1, bytes, f) != bytes || fclose(f)) qa_fail("could not write evidence");
}

static void qa_start(void) {
    const char *dir = getenv("QUIVER_PROOF"), *branch = getenv("QUIVER_BRANCH"), *at = getenv("QUIVER_AT");
    if (!watching || persistent || !dir || chdir(dir)) qa_fail("needs a replay and a folder");
    stop_at = replay.length;
    if (!branch) return;
    NSData *file = [NSData dataWithContentsOfFile:@(branch)];
    qa_at = at ? (uint32_t)atoi(at) : 0;
    if (!qa_at || qa_at >= replay.length || !tape_open(&qa_branch, file.bytes, file.length)) qa_fail("needs a branch");
    stop_at = qa_branch.length;
    qa_controls = true;
}

// Called before each tick.
static void qa_events(void) {
    static bool held;
    uint32_t keys, x, y;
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

static void qa_input(uint32_t *keys, uint32_t *x, uint32_t *y) { (void)keys; (void)x; (void)y; }

static void qa_ticked(uint32_t keys, uint32_t x, uint32_t y) {
    (void)keys; (void)x; (void)y;
    // Set before the window opens, so that windows running side by side never cover each other.
    const char *slot = getenv("QUIVER_SLOT");
    if (!calls && slot) {
        const NSRect area = NSScreen.mainScreen.visibleFrame;
        [window setFrameOrigin:NSMakePoint(NSMinX(area) + 20 + atoi(slot) * (WIDTH + 20), NSMinY(area) + 20)];
    }
    calls++;
}

// A hidden window has no display link and drops the held key, so the run cannot finish.
static void qa_hidden(void) {
    if (calls > 1 && !qa_finished) qa_fail("the window was hidden");
}

static void qa_frame(IOSurfaceRef surface, uint32_t alpha, double work, double target) {
    (void)work; (void)target;
    const bool done = calls >= stop_at;
    if (qa_finished || (!done && calls < qa_next_shot)) return;
    qa_next_shot = calls + SHOT_EVERY;
    char name[40];
    snprintf(name, sizeof name, "%u-%u.bgra", calls, alpha);
    if (IOSurfaceLock(surface, kIOSurfaceLockReadOnly, NULL)) qa_fail("could not lock a surface");
    qa_write(name, IOSurfaceGetBaseAddress(surface), PIXELS * 4);
    IOSurfaceUnlock(surface, kIOSurfaceLockReadOnly, NULL);
    if (!done) return;
    qa_finished = true;
    size_t bytes;
    const void *tape = tape_bytes(&recording, run, &bytes);
    qa_write("mac.qvr", tape, bytes);
    dispatch_async(dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });
}
