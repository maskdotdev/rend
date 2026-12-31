// Confirms one launch of an updater build for ./rend ota game. The other side is
// tools/export/projects/src/trial_app.blood. Exported games are compiled without this file, and
// updater builds have a bundle id of their own.
//
//   REND_TRIAL_FILE   where to write {path, presented, save}. Every hook is idle without it.
//   REND_TRIAL_SAVE   the profile to start from, absent before the first save
//   REND_TRIAL_KEEP   stay open for the player and keep `save` current. Otherwise quit once confirmed.
//
// `presented` is the SHA-256 of a visible IOSurface or an actual presented Metal drawable. Saves go to
// the file, never to preferences. A failed trial prints one "trial: " line and exits.
#include <CommonCrypto/CommonDigest.h>

enum { TRIAL_REFRESHES = 60, TRIAL_PAINTED = 240, TRIAL_SECONDS = 15, TRIAL_UNSEEN = 75 }; // UNSEEN is an exit status.

static NSString *trial_file, *trial_presented;
static NSNumber *trial_saved;
static unsigned trial_refreshes; // Only visible windows count.
static id preferences;

static _Noreturn void die(NSString *why);

// Whether a failure is the trial's to report. Without KEEP it still is after the receipt, until the app has quit.
static bool trial_pending(void) { return getenv("REND_TRIAL_FILE") && (!trial_presented || !getenv("REND_TRIAL_KEEP")); }

static _Noreturn void trial_fail(NSString *why, int status) {
    fprintf(stderr, "trial: %s\n", why.UTF8String);
    exit(status);
}

static void trial_write(void) {
    NSDictionary *receipt = @{@"path": NSBundle.mainBundle.bundlePath, @"presented": trial_presented,
                              @"save": trial_saved ?: NSNull.null};
    NSData *json = [NSJSONSerialization dataWithJSONObject:receipt options:0 error:nil];
    NSError *error = nil;
    if (![json writeToFile:trial_file options:NSDataWritingAtomic error:&error]) die(error.localizedDescription);
}

// Stands in for NSUserDefaults.
@interface TrialSave : NSObject
@end
@implementation TrialSave
- (NSInteger)integerForKey:(NSString *)key { (void)key; return trial_saved.integerValue; }
- (void)setInteger:(NSInteger)value forKey:(NSString *)key {
    (void)key;
    trial_saved = @(value);
    if (trial_presented) trial_write();
}
@end

static void trial_start(void) {
    const char *file = getenv("REND_TRIAL_FILE"), *save = getenv("REND_TRIAL_SAVE");
    if (!file) {
        preferences = NSUserDefaults.standardUserDefaults;
        return;
    }
    trial_file = @(file);
    if (save) trial_saved = @(strtoull(save, NULL, 10));
    preferences = [TrialSave new];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, TRIAL_SECONDS * (int64_t)NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (trial_presented) return;
        if (trial_refreshes >= TRIAL_REFRESHES) trial_fail(@"the game drew nothing", 1);
        // Another space or window may have hidden it for the rest of the time, which is not the game's doing.
        trial_fail(trial_refreshes ? @"the window was not visible long enough" : @"the window was never visible", TRIAL_UNSEEN);
    });
}

// Shows a trial small and in a corner, so it neither takes focus from a running game nor covers it.
static bool trial_show(void) {
    if (!trial_file || getenv("REND_TRIAL_KEEP")) return false;
    const NSRect area = (window.screen ?: NSScreen.mainScreen).visibleFrame;
    [window setFrame:NSMakeRect(NSMinX(area) + 20, NSMinY(area) + 20, WIDTH / 2, HEIGHT / 2) display:YES];
    window.ignoresMouseEvents = YES;
    window.level = NSFloatingWindowLevel;
    [window orderFrontRegardless];
    return true;
}

static NSString *trial_digest(const uint32_t *pixels, size_t count) {
    if (!pixels || !count || count > UINT32_MAX / sizeof *pixels) return nil;
    size_t i = 1;
    while (i < count && pixels[i] == pixels[0]) i++;
    if (i == count) return nil;
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(pixels, (CC_LONG)(count * sizeof *pixels), digest);
    NSMutableString *hex = [NSMutableString string];
    for (unsigned j = 0; j < sizeof digest; j++) [hex appendFormat:@"%02x", digest[j]];
    return hex;
}

static void trial_confirm(NSString *digest) {
    if (!digest) return;
    trial_presented = digest;
    trial_write();
    if (!getenv("REND_TRIAL_KEEP")) dispatch_async(dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });
}

#ifdef REND_QUADS
static bool trial_copying;
static void trial_received(const uint32_t *pixels, size_t count) {
    trial_copying = false;
    picture.framebufferOnly = YES;
    if (window.occlusionState & NSWindowOcclusionStateVisible) trial_confirm(trial_digest(pixels, count));
}
#endif

// Called at the start of each refresh, before anything can draw over a surface on screen.
static void trial_refresh(void) {
    if (!trial_file || trial_presented || !(window.occlusionState & NSWindowOcclusionStateVisible)) return;
#ifdef REND_QUADS
    if (trial_copying || ++trial_refreshes < TRIAL_REFRESHES) return;
#ifdef REND_PIECES
    // A painter that fails does so while it paints. One that needs longer than this is not broken.
    uint32_t counts[3];
    pieces_told(counts);
    if (counts[1] && trial_refreshes < TRIAL_PAINTED) return;
#endif
#ifdef REND_LIBRARY
    if (!named_resting() && trial_refreshes < TRIAL_PAINTED) return; // Any of them may still turn out to be damaged.
#endif
    picture.framebufferOnly = NO;
    trial_copying = true;
    quads_receipt = trial_received;
    dirty = true; // Even a static title owes the trial a new drawable.
#else
    IOSurfaceRef shown = NULL;
    for (unsigned i = 0; i < MIN(surface_count, 2u) && !shown; i++) {
        if (IOSurfaceIsInUse(surfaces[i])) shown = surfaces[i];
    }
    if (!shown || ++trial_refreshes < TRIAL_REFRESHES) return;

    if (IOSurfaceLock(shown, kIOSurfaceLockReadOnly, NULL)) die(@"could not read a surface");
    NSString *digest = trial_digest(IOSurfaceGetBaseAddress(shown), PIXELS);
    IOSurfaceUnlock(shown, kIOSurfaceLockReadOnly, NULL);
    trial_confirm(digest);
#endif
}
