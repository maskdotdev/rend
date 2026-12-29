// The macOS half of an exported game: its bundle, frames, save and messages. Blood owns the loop and
// every decision in it. window.m owns the window, clock and input. Everything runs on the main thread.
#import <AppKit/AppKit.h>
#include "../../desktop/stage.h"
#include "../bridge.h"
#include "window.h"
#include "cartridge.h"
#ifdef REND_LIGHT
#include "light.h"
#endif
#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

_Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "saves are little endian");

enum { HEADER = 40, PAUSED = 7, SAVE_BYTES = REND_STATE * sizeof(uint32_t) };

// From the Blood runtime. A trap makes rp_run return 0, like a clean quit, but leaves a code here.
extern int32_t blood_last_trap_code(void);
extern const char *blood_last_trap_msg(void);

#ifdef REND_LINKED
#include "../linked_game.h"
#else
static Game *game;
#endif

static uint32_t frames[2][REND_WORDS];
#ifdef REND_LIGHT
_Static_assert(sizeof frames == 98624, "update the frame budget in tools/export/projects/src/cartridge_light.blood");
#endif
static uint32_t *shown = frames[0], *next = frames[1]; // The published frame, and space for a candidate.
static bool paused; // The mode the published frame was drawn in.

static NSString *save_file; // Nil when there is nowhere safe to save.
static uint32_t saved[REND_STATE]; // What the file holds, or zeros if unknown.
static bool unsaved; // Blood reported that progress is not being saved.

static char error[REND_ERROR];      // Why a frame, the screen or reading the save last failed.
static char save_error[REND_ERROR]; // Why there is no saving.
static char rejected[REND_ERROR];   // Why the save was set aside.

// Messages

// NSLog reads %s in a legacy encoding, so UTF-8 has to go through a string.
static void note(const char *what, const char *why) {
    @autoreleasepool { NSLog(@"rend: %s: %@", what, @(why)); }
}

static void show_message(NSAlertStyle style, const char *summary, const char *why) {
    note(summary, why);
    @autoreleasepool {
        [NSApplication sharedApplication]; // The window may have failed before making it.
        NSAlert *alert = [NSAlert new];
        alert.alertStyle = style;
        alert.messageText = @(summary);
        alert.informativeText = @(why) ?: @"";
        [alert runModal];
    }
}

static void show_fatal(const char *why) { show_message(NSAlertStyleCritical, "The game has to close.", why); }

static void update_title(void) {
    static int titled; // The window opens with the plain title.
    int title = paused + 2 * unsaved;
    if (title == titled) return;
    char text[REND_ERROR];
    snprintf(text, sizeof text, "%s%s%s", REND_TITLE, paused ? " | Paused" : "",
             unsaved ? " | Progress is not being saved" : "");
    window_title(text);
    titled = title;
}

void rp_report(uint32_t code) {
    switch (code) {
    case RP_SAVE_FAILED:
        // The game can also refuse to settle its state for a save. Then only it gave a reason.
        note("progress is not being saved", save_error[0] ? save_error : error);
        unsaved = true;
        update_title();
        break;
    case RP_SAVE_OK:
        unsaved = false;
        update_title();
        break;
    case RP_REJECTED:
        show_message(NSAlertStyleWarning, "Your game could not be continued, so a new one has started.", rejected);
        break;
    case RP_GAME_FAILED:
    case RP_SCREEN_FAILED: show_fatal(error); break;
    default: NSLog(@"rend: unknown report %u", code);
    }
}

// Screen

static bool bundle_path(char *path, NSString *name) {
    NSString *file = [NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:[@"game" stringByAppendingPathComponent:name]];
    if ([file getFileSystemRepresentation:path maxLength:REND_PATH]) return true;
    snprintf(error, sizeof error, "the path of the game's folder is too long");
    return false;
}

#ifdef REND_LIGHT
static bool open_screen(void) {
    char atlas[REND_PATH];
    return bundle_path(atlas, @"atlas.r8") && light_open(atlas, error);
}

static uint32_t present(void) {
    @autoreleasepool { return light_present(shown, error); }
}
#else
static Renderer *renderer;
static bool previewing; // The renderer has yet to show its first frame.

// The renderer checks its first frame in full, so that one is a preview until it is on screen.
static bool open_screen(void) {
    Assets assets = {.material = REND_MATERIAL};
    if (!bundle_path(assets.vertex, @"stage.vert") || !bundle_path(assets.fragment, @"stage.frag") ||
        !bundle_path(assets.atlas, @"atlas.png")) return false;
    renderer = renderer_create(error);
    if (!renderer || !renderer_prepare(renderer, &assets, error)) return false;
    renderer_preview(renderer);
    previewing = true;
    return true;
}

static bool present(void) {
    int width, height;
    if (!window_size(&width, &height)) {
        snprintf(error, sizeof error, "the window has no size");
        return false;
    }
    if (!renderer_draw(renderer, shown, width, height, NULL, error)) return false;
    if (!window_swap()) {
        snprintf(error, sizeof error, "the window did not take a frame");
        return false;
    }
    if (previewing) renderer_commit(renderer);
    previewing = false;
    return true;
}
#endif

// Frames

static bool evaluate(const uint32_t *request) {
#ifdef REND_LINKED
    return linked_frame(request, next, error);
#else
    return game_frame(game, request, next, error);
#endif
}

uint32_t rp_evaluate(uint32_t publish, const uint32_t *request, size_t count, uint32_t *header, size_t capacity) {
    if (count != REND_INPUT || capacity < HEADER) {
        snprintf(error, sizeof error, "a frame request needs %u words and room for %d", REND_INPUT, HEADER);
        return 0;
    }
    if (!evaluate(request)) {
        note("frame refused", error);
        return 0;
    }
    memcpy(header, next, HEADER * sizeof *header);
    if (publish) {
        uint32_t *old = shown;
        shown = next;
        next = old;
        paused = request[PAUSED];
    }
    return 1;
}

uint32_t rp_show(void) {
    uint32_t result = shown[0] ? present() : RP_NOT_SHOWN; // An early resize can precede the first frame.
    if (result == RP_SHOWN) update_title(); // Until then the title goes with the old picture.
    return result;
}

// Saves: exactly REND_STATE little-endian words in the folder the SDL players use. Blood owns what they mean.

static void open_saves(void) {
    NSString *support = NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES).firstObject;
    NSString *folder = [support stringByAppendingPathComponent:@"Rend/" REND_ID];
    NSError *failure;
    if (folder && [NSFileManager.defaultManager createDirectoryAtPath:folder withIntermediateDirectories:YES
                                                           attributes:@{NSFilePosixPermissions: @0700} error:&failure])
        save_file = [folder stringByAppendingPathComponent:@"checkpoint.bin"];
    else
        snprintf(save_error, sizeof save_error, "no folder for saves: %s", failure.localizedDescription.UTF8String ?: "none found");
}

// Do not overwrite a file we could not read or move. Allow play for the rest of this session.
static uint32_t preserve_save(const char *operation, int reason) {
    snprintf(save_error, sizeof save_error, "could not %s the save: %s", operation, strerror(reason));
    save_file = nil;
    return RP_UNAVAILABLE;
}

uint32_t rp_read(uint32_t *state, size_t count) {
    error[0] = '\0';
    if (!save_file || count != REND_STATE) return RP_UNAVAILABLE;
    int fd = open(save_file.fileSystemRepresentation, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return errno == ENOENT ? RP_NO_SAVE : preserve_save("open", errno);
    struct stat info;
    int failure = fstat(fd, &info) ? errno : !S_ISREG(info.st_mode) ? EINVAL : 0;
    if (!failure && info.st_size == SAVE_BYTES) {
        // Bound the read even if a damaged file is huge. A short read may be transient.
        ssize_t bytes = read(fd, saved, SAVE_BYTES);
        if (bytes != SAVE_BYTES) failure = bytes < 0 ? errno : EIO;
    }
    close(fd);
    if (failure) return preserve_save("read", failure);
    if (info.st_size != SAVE_BYTES) {
        snprintf(error, sizeof error, "the save has %lld bytes, expected %d", info.st_size, SAVE_BYTES);
        return RP_BAD_SAVE;
    }
    if (!saved[0]) { // All zeros would silently ask for a new game.
        snprintf(error, sizeof error, "the save has no schema");
        return RP_BAD_SAVE;
    }
    memcpy(state, saved, SAVE_BYTES);
    return RP_FOUND;
}

// Replaces the file in one step, so a player killed at any point leaves the old save or the new one.
uint32_t rp_write(const uint32_t *state, size_t count) {
    if (!save_file || count != REND_STATE || !state[0]) return 0;
    if (!memcmp(saved, state, SAVE_BYTES)) return 1;
    @autoreleasepool {
        NSError *failure;
        if (![[NSData dataWithBytesNoCopy:(void *)state length:SAVE_BYTES freeWhenDone:NO]
                writeToFile:save_file options:NSDataWritingAtomic error:&failure]) {
            snprintf(save_error, sizeof save_error, "%s", failure.localizedDescription.UTF8String);
            return 0;
        }
    }
    memcpy(saved, state, SAVE_BYTES);
    save_error[0] = '\0';
    return 1;
}

// Keeps a save the game cannot use, out of the way of the next one.
void rp_reject(void) {
    snprintf(rejected, sizeof rejected, "%s", error[0] ? error : "The game did not accept the save.");
    memset(saved, 0, sizeof saved);
    @autoreleasepool {
        NSString *aside = [save_file.stringByDeletingPathExtension stringByAppendingPathExtension:@"rejected"];
        if (save_file && rename(save_file.fileSystemRepresentation, aside.fileSystemRepresentation) && errno != ENOENT) {
            preserve_save("move", errno);
            snprintf(rejected, sizeof rejected, "The original save is untouched. Progress cannot be saved this session.");
        }
    }
}

// Lifetime

static bool start(void) {
    @autoreleasepool { // What loading leaves behind would otherwise last as long as the game.
        if (!open_screen()) return false;
#ifndef REND_LINKED
        char module[REND_PATH];
        if (!bundle_path(module, @"game.wasm")) return false;
        game = game_load(module, error);
        if (!game) return false;
#endif
        open_saves(); // A game with nowhere to save still plays.
        return true;
    }
}

int main(void) {
    @autoreleasepool {
        bool failed = true, opened = window_open(REND_TITLE, error);
        if (opened && start()) {
            failed = rp_run() != 0; // Blood has reported why.
            if (blood_last_trap_code()) {
                const char *why = blood_last_trap_msg();
                show_fatal(why ? why : "The player stopped unexpectedly.");
                failed = true;
            }
        } else {
            show_fatal(error);
        }
#ifndef REND_LINKED
        game_destroy(game);
#endif
#ifndef REND_LIGHT
        renderer_destroy(renderer);
#endif
        if (opened) window_close();
        return failed;
    }
}
