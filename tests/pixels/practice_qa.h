// Only the Mac test app includes this file. Exercise the window's input handlers after a real presentation.
// The independent Wasm player supplies world hashes, never offsets into a game.
static NSUserDefaults *const preferences = nil;
static const bool qa_controls = false, qa_finished = false;
static const uint32_t stop_at = UINT32_MAX;
static uint32_t calls;
static void qa_start(void) {}
static void qa_events(void) {}
static void qa_hidden(void) {}
static void qa_input(uint32_t *k, uint32_t *x, uint32_t *y) { (void)k; (void)x; (void)y; }
static void qa_expect(const char *name);
static bool check_press;
static void qa_ticked(uint32_t k, uint32_t x, uint32_t y) {
    (void)k; (void)x; (void)y;
    calls++;
    if (check_press) {
        qa_expect("PRESS_HASH");
        check_press = false;
    }
}

static void qa_press(unsigned short code) {
    for (int up = 0; up <= 1; up++) {
        NSEvent *key = [NSEvent keyEventWithType:up ? NSEventTypeKeyUp : NSEventTypeKeyDown
            location:NSZeroPoint modifierFlags:0 timestamp:CACurrentMediaTime() windowNumber:window.windowNumber
            context:nil characters:@" " charactersIgnoringModifiers:@" " isARepeat:NO keyCode:code];
        if (up) [stage keyUp:key];
        else [stage keyDown:key];
    }
}

static void qa_expect(const char *name) {
    const uint32_t wanted = (uint32_t)strtoul(getenv(name), NULL, 10);
    const uint32_t actual = tape_hash(run, WORDS);
    if (actual != wanted || persistent || flags & SAVE || recording.length || replay.length != (uint32_t)atoi(getenv("PARENT_LENGTH"))) {
        fprintf(stderr, "%s expected %u, got %u, flags %u, tape %u\n", name, wanted, actual, flags, recording.length);
        exit(2);
    }
}

static void qa_frame(IOSurfaceRef surface, uint32_t alpha, double work, double target) {
    (void)surface; (void)alpha; (void)work; (void)target;
    static bool tried;
    if (!tried) {
        qa_expect("START_HASH");
        qa_press(kVK_ANSI_LeftBracket);
        qa_expect("BACK_HASH");
        qa_press(kVK_ANSI_RightBracket);
        qa_expect("START_HASH");
#ifdef TAPE_SCREEN
        qa_press(kVK_Space);
#else
        qa_press(kVK_LeftArrow);
#endif
        check_press = tried = true;
        return;
    }
    if (tape_hash(run, WORDS) == (uint32_t)strtoul(getenv("START_HASH"), NULL, 10)) return;
    qa_press(kVK_ANSI_R);
    qa_expect("START_HASH");
    qa_press(kVK_Escape);
    qa_expect("LOSS_HASH");
    qa_press(kVK_ANSI_R);
    qa_expect("START_HASH");
    qa_press(kVK_ANSI_LeftBracket);
    qa_expect("BACK_HASH");
    qa_press(kVK_Escape);
    qa_expect("LOSS_HASH");
    if (![[NSData dataWithBytes:replay.words length:replay_bytes] isEqualToData:[NSData dataWithContentsOfFile:@(getenv("PARENT_FILE"))]]) exit(3);
    puts("verified rematch");
    exit(0);
}
