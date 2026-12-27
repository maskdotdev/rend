// Test-only hooks for the ad hoc signed player. Inject AppKit events into
// this process, or ask Blood's agent for keys just before the normal tick.
// Record what actually reached Blood and sample actual submitted surfaces.
// The build copies this file to pixel_qa.h. Only a test may read Riftfall's state.
#include <libproc.h>
#include <sys/resource.h>
#ifdef REND_QUADS
#import <Metal/Metal.h>
static _Noreturn void die(NSString *why);
#endif

enum { MODE = 0, TIME = 3, AGE = 4, ROOM = 5 };
enum { PLAY = 1, DRAFT = 2, LOSS = 4, WIN = 5 };

static FILE *record, *times;
static uint32_t policy, qa_fall, calls, stop_at, old_mode = UINT32_MAX, old_wave, old_round;
static bool all_frames, qa_finished, qa_playback, qa_controls, qa_load, qa_turn, qa_turned;
static NSUserDefaults *preferences;
static NSString *suite;

// The world on screen, which is a disposable copy during practice.
static const uint32_t *qa_state(void) { return flags & DISPOSABLE ? history + out[VISIBLE] : run; }

static void qa_start(void) {
    const char *path = getenv("RIFT_PROOF");
    if (!path || chdir(path) || !(record = fopen("inputs.bin", "wx")) ||
        !(times = fopen("frames.csv", "wx"))) exit(2);
    policy = getenv("RIFT_POLICY") ? (uint32_t)atoi(getenv("RIFT_POLICY")) : 1;
    stop_at = getenv("RIFT_STOP") ? (uint32_t)atoi(getenv("RIFT_STOP")) : 16000;
    all_frames = getenv("RIFT_CAPTURE") != NULL;
    qa_playback = watching;
    qa_controls = getenv("RIFT_CONTROLS") != NULL;
    qa_load = getenv("RIFT_RESTORE") != NULL;
    if (qa_playback) stop_at = replay.length;
    if (rematch) {
        if (!qa_controls || !qa_playback) exit(2);
        qa_fall = stop_at;
        qa_turn = getenv("RIFT_TURN") != NULL;
        stop_at += qa_turn ? 175 : 640;
    }
    if (!qa_playback && policy == 5) profile = 1u << 22;
    fprintf(times, "input,mode,room,tick,alpha,work_ms,target,submitted,bytes,peak,shot\n");
    persistent = false;
    if (qa_controls) {
        // Both processes share one random private test domain, never the player's.
        const char *id = getenv("RIFT_SUITE");
        if (!id || (qa_playback && !rematch)) exit(2);
        NSUUID *uuid = [[NSUUID alloc] initWithUUIDString:[NSString stringWithUTF8String:id]];
        if (!uuid) exit(2);
        suite = [@"games.rend.riftfall.qa." stringByAppendingString:uuid.UUIDString];
        preferences = [[NSUserDefaults alloc] initWithSuiteName:suite];
        if (!preferences) exit(2);
        persistent = true;
    }
}

static void qa_key(uint16_t code, bool down) {
    NSEvent *event = [NSEvent keyEventWithType:down ? NSEventTypeKeyDown : NSEventTypeKeyUp
        location:NSZeroPoint modifierFlags:0 timestamp:CACurrentMediaTime() windowNumber:window.windowNumber
        context:nil characters:@"" charactersIgnoringModifiers:@"" isARepeat:NO keyCode:code];
    if (down) [stage keyDown:event];
    else [stage keyUp:event];
}
static void qa_tap(uint16_t code) {
    qa_key(code, true);
    qa_key(code, false);
}
static void qa_click(CGFloat x, CGFloat y) {
    NSRect area = viewport;
    NSPoint pos = NSMakePoint(NSMinX(area) + (x + .5) * NSWidth(area) / WIDTH,
                              NSMaxY(area) - (y + .5) * NSHeight(area) / HEIGHT);
    pos = [stage convertPoint:pos toView:nil];
    for (int i = 0; i < 2; ++i) {
        NSEvent *event = [NSEvent mouseEventWithType:i ? NSEventTypeLeftMouseUp : NSEventTypeLeftMouseDown
            location:pos modifierFlags:0 timestamp:CACurrentMediaTime() windowNumber:window.windowNumber
            context:nil eventNumber:i clickCount:1 pressure:i ? 0 : 1];
        if (i) [stage mouseUp:event];
        else [stage mouseDown:event];
    }
}

// Start from a genuine seed-46 death. Gameplay events below go through AppKit
// and the normal host even though the reproducible prelude was fast-forwarded.
static void qa_write(const char *file, const void *data, size_t bytes);

static void qa_snapshot(const char *name) {
    size_t bytes;
    const void *encoded = tape_bytes(&recording, run, &bytes);
    qa_write(name, encoded, bytes);
    const NSInteger saved = [preferences integerForKey:save_key];
    const uint32_t expected = qa_turn ? (1u << 22) + 6 : 219;
    if (run[MODE] != LOSS || saved != expected || rend_profile(run, WORDS) != expected) exit(2);
}

// The second defeat is a real Eclipse run. Release the direction four
// ticks early, while the old swing is still pointing northwest.
static void qa_turn_events(uint32_t frame) {
    const uint32_t *state = qa_state();
    switch (frame) {
        case 25:
            qa_snapshot("fall.rfr");
            qa_click(681, 504);
            break;
        case 40:
            if (state == run || state[18] != 2 || state[156] != 6) exit(2);
            qa_tap(kVK_LeftArrow);
            qa_tap(kVK_ANSI_X);
            break;
        case 41:
            if (state[67] != 5 || state[79] != 4) exit(2);
            break;
        case 46:
            if (state[18] != 2 || state[70] != 4 || state[32] != 8 || state[290] != 1) exit(2);
            qa_snapshot("during-turn.rfr");
            break;
        case 128: qa_tap(kVK_Escape); break;
        case 140:
            if (state != run || state[MODE] != LOSS) exit(2);
            qa_tap(kVK_ANSI_R);
            break;
    }
}

static void qa_practice_events(void) {
    if (calls < qa_fall) return;
    if (qa_turn) { qa_turn_events(calls - qa_fall); return; }
    const uint32_t *state = qa_state();
    switch (calls - qa_fall) {
        case 25:
            qa_snapshot("fall.rfr");
            qa_click(280, 501); // watch
            break;
        case 230:
            if (state == run || state[MODE] != LOSS) exit(2);
            qa_click(480, 502); // rewind
            break;
        case 245:
            if (state == run || state[TIME] + 180 != run[TIME]) exit(2);
            qa_tap(kVK_ANSI_D);
            break;
        case 260:
            if (state == run || state[TIME] + 180 <= run[TIME]) exit(2);
            qa_tap(kVK_ANSI_3);
            break;
        case 280:
            if (state == run || state[TIME] + 6 != run[TIME]) exit(2);
            qa_tap(kVK_ANSI_D);
            qa_tap(kVK_ANSI_W);
            qa_tap(kVK_ANSI_X);
            break;
        case 281: qa_key(kVK_ANSI_Z, true); break;
        case 550:
            qa_key(kVK_ANSI_Z, false);
            if (state == run || state[MODE] != WIN || state[18] != 13 ||
                rend_profile(state, WORDS) != 219) exit(2);
            qa_snapshot("during-victory.rfr");
            break;
        case 565: qa_tap(kVK_ANSI_3); break;
        case 580:
            if (state == run || state[TIME] + 6 != run[TIME]) exit(2);
            [host windowDidResignKey:[NSNotification notificationWithName:NSWindowDidResignKeyNotification
                object:window]];
            break;
        case 595:
            if (state != run || state[MODE] != LOSS) exit(2);
            qa_tap(kVK_ANSI_R); // ordinary retry
            break;
    }
}

static void qa_events(void) {
    if (qa_fall) { qa_practice_events(); return; }
    if (qa_load) {
        if (calls == 10) qa_tap(kVK_Return);
        return;
    }
    switch (calls) {
        case 10: qa_click(165, 390); break; // guide
        case 17: qa_tap(kVK_Escape); break;
        case 24: qa_tap(kVK_ANSI_M); break;
        case 32: qa_click(162, 295); break; // begin
        case 36: qa_key(kVK_ANSI_D, true); break;
        case 48: qa_tap(kVK_Space); break;
        case 58: qa_key(kVK_ANSI_D, false); break;
        case 62: qa_key(kVK_ANSI_Z, true); break;
        case 73: qa_tap(kVK_ANSI_C); break;
        case 78: qa_key(kVK_ANSI_Z, false); break;
        case 84: // pause on lost focus
            [host windowDidResignKey:[NSNotification notificationWithName:NSWindowDidResignKeyNotification
                object:window]];
            break;
        case 89: qa_tap(kVK_Escape); break; // resume
        case 98: qa_tap(kVK_Escape); break;
    }
}

static void qa_input(uint32_t *keys, uint32_t *px, uint32_t *py) {
    if (qa_playback || qa_controls || demo) return;
    *px = *py = 0;
    const bool draft = run[MODE] == DRAFT && run[AGE] < 40;
    *keys = calls >= 20 && !draft ? rend_agent(run, WORDS, policy, history, HISTORY) : 0;
}

// The demo chooses its keys during the tick, so log them afterwards.
static void qa_ticked(uint32_t keys, uint32_t px, uint32_t py) {
    const uint32_t input[] = {keys, px, py};
    if (fwrite(input, sizeof(input), 1, record) != 1) exit(2);
    ++calls;
}

static void qa_write(const char *file, const void *data, size_t bytes) {
    FILE *out = fopen(file, "wx");
    if (!out || !data || fwrite(data, 1, bytes, out) != bytes || fclose(out)) exit(2);
}

// A hidden window stops the real display link. Keep the full trace, including
// the gap, and mark the first interruption of the capture-free timing pass.
static void qa_hidden(void) {
    static bool reported;
    if (reported || all_frames || qa_finished || calls < 2) return;
    char message[96];
    int n = snprintf(message, sizeof message, "Mac timing window hidden after input %u", calls);
    qa_write("hidden.txt", message, (size_t)n);
    fprintf(stderr, "%s\n", message);
    reported = true;
}

static void qa_frame(IOSurfaceRef surface, uint32_t alpha, double work, double target) {
    if (qa_finished) return;
    const uint32_t *s = qa_state();
    const double submitted = CACurrentMediaTime();
    const bool done = calls >= stop_at ||
        (!qa_playback && !qa_controls && (s[0] == 4 || s[0] == 5) && s[4] >= 20);
    const bool turned = qa_turn && s[290] != 0;
    const bool shot = all_frames && (done || old_mode != s[0] || old_wave != s[13] || (turned && !qa_turned) ||
                     (s[0] == 1 && old_round < 85 && s[41] >= 85));
    if (shot) {
        char file[80];
        snprintf(file, sizeof file, "%u-%u.bgra", calls, alpha);
#ifdef REND_QUADS
        (void)surface;
        // Freeze the submitted list before doing a separate logical-size readback.
        const size_t length = 40 + ((size_t)packets[32] + packets[33]) * 8 + (size_t)packets[38] * 4;
        if (length > REND_FRAME_WORDS) exit(2);
        char commands[80];
        snprintf(commands, sizeof commands, "%u-%u.list", calls, alpha);
        qa_write(commands, packets, length * sizeof(uint32_t));
        // Read eight rows at a time. The CPU never holds a second full-size image.
        @autoreleasepool {
            char error[512];
            id<MTLTexture> image = quads_snapshot(packets, error);
            if (!image) die(@(error));
            if (image.width != WIDTH || image.height != HEIGHT) exit(2);
            FILE *output = fopen(file, "wx");
            if (!output) exit(2);
            enum { STRIP_ROWS = 8 };
            uint32_t strip[STRIP_ROWS * WIDTH];
            for (NSUInteger y = 0; y < HEIGHT; y += STRIP_ROWS) {
                NSUInteger n = MIN((NSUInteger)STRIP_ROWS, HEIGHT - y);
                [image getBytes:strip bytesPerRow:PITCH fromRegion:MTLRegionMake2D(0, y, WIDTH, n) mipmapLevel:0];
                if (fwrite(strip, PITCH, n, output) != n) exit(2);
            }
            if (fclose(output)) exit(2);
        }
#else
        if (IOSurfaceLock(surface, kIOSurfaceLockReadOnly, NULL)) exit(2);
        qa_write(file, IOSurfaceGetBaseAddress(surface), 4 * WIDTH * HEIGHT);
        if (IOSurfaceUnlock(surface, kIOSurfaceLockReadOnly, NULL)) exit(2);
#endif
    }
    // Sample after capture so the lifetime peak counts even the very last screenshot.
    struct rusage_info_v4 usage;
    if (proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&usage)) exit(2);
    qa_turned = turned;
    old_mode = s[0];
    old_wave = s[13];
    old_round = s[41];
    fprintf(times, "%u,%u,%u,%u,%u,%.6f,%.9f,%.9f,%llu,%llu,%u\n",
            calls, s[0], s[5], s[3], alpha, work * 1000, target, submitted,
            usage.ri_phys_footprint, usage.ri_lifetime_max_phys_footprint, shot);
    if (done) {
        qa_finished = true;
        qa_write("final.bin", s, sizeof run);
        size_t bytes;
        const void *encoded = tape_bytes(&recording, run, &bytes);
        qa_write("native.rfr", encoded, bytes);
        if (fclose(times) || fclose(record)) exit(2);
        if (qa_load || qa_fall) [preferences removePersistentDomainForName:suite];
        dispatch_async(dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });
    }
}
