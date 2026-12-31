// The Mac player in a room, driven from outside. Only a test app includes this file, tools/checks/src/window.blood for the
// check and benchmarks/net/browser/src/seat.blood for the lab.
//
// It says the same about each picture as a page does in benchmarks/net/browser/lab/src/evening.blood, 36 words on the standard
// output: when (the clock of this computer in microseconds), how many steps are recorded, how long the way to the room took
// since the picture before (in 10,000 to a millisecond), how long the picture took (in microseconds) and the last 32 words of
// the world. On the standard input it takes letters:
//   p presses, h hides the app, b puts a window in front of it, s shows it again, a says whether the system lets it go on
//   behind others, e keeps the recording in TAPE and ends
// Without WINDOW=1 it opens no window. Then its steps are its pictures.
#include <mach/mach_time.h>

static NSUserDefaults *const preferences = nil;
static const bool qa_controls = false, qa_finished = false;
static const uint32_t stop_at = UINT32_MAX;
static uint32_t calls;
static void qa_events(void) {}
static void qa_hidden(void) {}
static void qa_input(uint32_t *k, uint32_t *x, uint32_t *y) { (void)k; (void)x; (void)y; }
static void qa_ticked(uint32_t k, uint32_t x, uint32_t y) { (void)k; (void)x; (void)y; calls++; }

static void tick(void);
static void reset_game(void);
static void set_visible(bool visible);
static void room_start(void);
static const uint32_t *recorded(size_t *bytes);
static id<NSObject> room_awake;

// Everything that the player asks of its room, as the page counts it.
static double network;
#define TIMED(call) ({ const double from = CACurrentMediaTime(); const __typeof__(call) got = call; network += CACurrentMediaTime() - from; got; })
#define rend_room_step(room, news, most) TIMED(rend_room_step(room, news, most))
#define rend_room_said(room, words, count) TIMED(rend_room_said(room, words, count))
#define rend_room_rest(room) TIMED(rend_room_rest(room))
#define rend_room_door(room, words, count) TIMED(rend_room_door(room, words, count))

static void note(double work) {
    uint32_t row[36] = { (uint32_t)(clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1000), recording.length, (uint32_t)(network * 1e7), (uint32_t)(work * 1e6) };
    memcpy(row + 4, run + WORDS - 32, 32 * sizeof *run);
    network = 0;
    if (fwrite(row, sizeof row, 1, stdout) != 1 || fflush(stdout)) exit(0); // Nobody listens any more.
}

static void qa_frame(IOSurfaceRef surface, uint32_t alpha, double work, double target) { (void)surface; (void)alpha; (void)target; note(work); }

static bool with_window;

static void take_order(char order) {
    static NSWindow *cover;
    if (order == 'p') pace[TAPS] |= REND_PRIMARY;
    if (order == 'h') { if (with_window) [NSApp hide:nil]; else set_visible(false); }
    if (order == 'b') {
        cover = [[NSWindow alloc] initWithContentRect:NSInsetRect(window.frame, -20, -20) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        cover.releasedWhenClosed = NO;
        cover.backgroundColor = NSColor.blackColor;
        cover.ignoresMouseEvents = YES;
        cover.level = window.level + 1;
        [cover orderFrontRegardless];
    }
    if (order == 's') {
        [cover orderOut:nil];
        if (with_window) [NSApp unhideWithoutActivation]; else set_visible(true);
    }
    if (order == 'a') fprintf(stderr, "%s\n", room_awake ? "awake" : "asleep");
    if (order == 'e') {
        size_t bytes = 0;
        const uint32_t *data = recorded(&bytes);
        exit(data && [[NSData dataWithBytes:data length:bytes] writeToFile:@(getenv("TAPE")) atomically:YES] ? 0 : 8);
    }
}

static void qa_start(void) {
    static dispatch_source_t orders;
    with_window = getenv("WINDOW") && !strcmp(getenv("WINDOW"), "1");
    orders = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, STDIN_FILENO, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(orders, ^{
        char some[16];
        const ssize_t count = read(STDIN_FILENO, some, sizeof some);
        if (count <= 0) exit(0); // Whoever started it is gone.
        for (ssize_t i = 0; i < count; i++) take_order(some[i]);
    });
    dispatch_resume(orders);
    if (with_window) return;
    display_link = [NSScreen.mainScreen displayLinkWithTarget:host selector:@selector(displayRefreshed:)]; // It can be paused.
    room_start();
    reset_game();
    for (double next = CACurrentMediaTime();; next += 1.0 / TICK_RATE) {
        while (CACurrentMediaTime() < next) CFRunLoopRunInMode(kCFRunLoopDefaultMode, next - CACurrentMediaTime(), false);
        if (display_link.paused) continue;
        const double from = CACurrentMediaTime();
        tick();
        note(CACurrentMediaTime() - from);
    }
}
