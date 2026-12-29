// Interrupt only this disposable writer at the Mac player's actual commit boundary.
#import <Foundation/Foundation.h>
#include <signal.h>
#include <unistd.h>

// macOS may deliver the signal to another thread. Never enter the rename while it is pending.
static void stop_writer(void) {
    if (kill(getpid(), SIGKILL)) _exit(4);
    for (;;) pause();
}

static int interrupted_rename(int from, const char *old, int to, const char *next) {
    if (getenv("BEFORE_RENAME")) stop_writer();
    int result = renameat(from, old, to, next);
    if (!result) stop_writer();
    return result;
}

#define REND_QA 1
#define REND_GAME_ID "games.test.satchel"
#define REND_SAVE "SatchelTrial"
#define REND_SAVE_SCHEMA 2
#define TAPE_BAG 7
#define TAPE_MESSAGE_WORDS 16
#define renameat interrupted_rename
#include "../../platform/native/macos/pixel_saves.h"
#undef renameat

static void bag_failed(const char *why) { fprintf(stderr, "%s\n", why); }

int main(void) {
    @autoreleasepool {
        uint32_t opening[2 + TAPE_MESSAGE_WORDS], length;
        bool recovered = false;
        if (bag_load(opening, &length, &recovered) || recovered || length != 7 || opening[2] != 1) return 2;
        const uint32_t migrated[16] = {2, 3, 9, 0, 1, 5, 2, 1};
        bag_save(migrated, 16);
        bag_flush();
        return 3; // It should have died at the rename.
    }
}
