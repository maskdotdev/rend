// Keeps the bounded save of one typed game for pixels.m. Only projects that declare one include this file.
//
// Two files hold the last two generations in Application Support/GAME. A new one is written beside them, read
// back and renamed over the older, so a killed process always leaves the newest finished save in place:
//
//   magic, generation, count, count words of which the first is the game's schema, SHA-256
//
// The digest also covers the game and the slot, so a copied file never passes for a save of another game.
// Blood owns what the words mean. A later format needs other file names, or this one would call it damaged.
#pragma once
#include <CommonCrypto/CommonDigest.h>
#include <dispatch/dispatch.h>
#include <errno.h>
#include <fcntl.h>
#include <os/lock.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/file.h>
#include <unistd.h>

#ifdef REND_TRIAL
#error "The update trial cannot carry a bounded save yet. It would change the player's own."
#endif

enum {
    BAG_MAGIC = 0x31565352, // RSV1
    BAG_GENERATION = 1, BAG_COUNT, BAG_WORDS, // Places in a file.
    BAG_SUM = CC_SHA256_DIGEST_LENGTH / 4,
    BAG_LIMIT = 1023, // For every game, so that a longer save of a newer build still reads as whole.
    BAG_ROOM = BAG_WORDS + BAG_LIMIT + BAG_SUM + 1, // One more, to notice a file that is too long.
    BAG_NOTHING = -1, BAG_UNREADABLE = -2,
    BAG_TRIES = 200, BAG_PAUSE = 10000 // Two seconds in all for another window to finish its save.
};
_Static_assert(TAPE_MESSAGE_WORDS >= 1 && TAPE_MESSAGE_WORDS <= BAG_LIMIT, "a save has 1 to 1023 words");

typedef enum { BAG_NONE, BAG_WHOLE, BAG_DAMAGED, BAG_BLOCKED } BagStatus;

static const char *const bag_names[2] = { REND_SAVE "-0.save", REND_SAVE "-1.save" };
static const char *const bag_fresh = REND_SAVE ".tmp";

// Used by the main thread until bag_queue exists and only on that queue afterwards.
static int bag_folder = -1;
static uint32_t bag_files[2][BAG_ROOM];
static BagStatus bag_status[2];
static uint32_t bag_known[BAG_SUM]; // The digest of the save this process follows, or zeros before the first.
static const char *bag_problem;     // Why the last write failed. The main thread may read it after bag_flush.
static char bag_reason[256];

static dispatch_queue_t bag_queue;
static _Atomic bool bag_told; // The player knows that saving fails.

// The newest save not yet taken by the queue. Later ones replace it, so writes never pile up.
static os_unfair_lock bag_lock = OS_UNFAIR_LOCK_INIT;
static uint32_t bag_next[TAPE_MESSAGE_WORDS], bag_next_count;
static bool bag_queued;

static void bag_failed(const char *why); // In pixels.m. Runs on the queue.

static void bag_digest(const uint32_t *file, uint32_t *sum) {
    static const char owner[] = REND_GAME_ID "\0" REND_SAVE;
    CC_SHA256_CTX hash;
    CC_SHA256_Init(&hash);
    CC_SHA256_Update(&hash, owner, sizeof owner);
    CC_SHA256_Update(&hash, file, (CC_LONG)((BAG_WORDS + file[BAG_COUNT]) * sizeof *file));
    CC_SHA256_Final((unsigned char *)sum, &hash);
}

static BagStatus bag_read(const char *name, uint32_t *file) {
    const int fd = openat(bag_folder, name, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return errno == ENOENT ? BAG_NONE : BAG_BLOCKED;
    const ssize_t size = read(fd, file, BAG_ROOM * sizeof *file);
    close(fd);
    if (size < 0) return BAG_BLOCKED; // It may pass, so nobody may call this damaged.
    const size_t words = (size_t)size / sizeof *file;
    if (size % sizeof *file || words <= BAG_WORDS + BAG_SUM || file[0] != BAG_MAGIC || !file[BAG_GENERATION] ||
        file[BAG_COUNT] > BAG_LIMIT || words != BAG_WORDS + file[BAG_COUNT] + BAG_SUM) return BAG_DAMAGED;
    uint32_t sum[BAG_SUM];
    bag_digest(file, sum);
    return memcmp(sum, file + BAG_WORDS + file[BAG_COUNT], sizeof sum) ? BAG_DAMAGED : BAG_WHOLE;
}

// Reads both files. Returns the place of the newest whole save, BAG_NOTHING or BAG_UNREADABLE.
static int bag_scan(void) {
    int newest = BAG_NOTHING;
    for (int i = 0; i < 2; i++) {
        bag_status[i] = bag_read(bag_names[i], bag_files[i]);
        if (bag_status[i] == BAG_BLOCKED) return BAG_UNREADABLE;
        if (bag_status[i] != BAG_WHOLE) continue;
        if (newest < 0 || bag_files[i][BAG_GENERATION] > bag_files[newest][BAG_GENERATION]) newest = i;
    }
    return newest;
}

static bool bag_damaged(void) { return bag_status[0] == BAG_DAMAGED || bag_status[1] == BAG_DAMAGED; }

static const uint32_t *bag_sum(int place) {
    const uint32_t *file = bag_files[place];
    return file + BAG_WORDS + file[BAG_COUNT];
}

static bool bag_open_folder(void) {
#ifdef REND_QA
    const char *test = getenv("REND_SAVE_FOLDER"); // A test never touches the player's own.
    NSURL *base = test && *test ? [NSURL fileURLWithPath:@(test) isDirectory:YES] : nil;
#else
    NSURL *base = [NSFileManager.defaultManager URLForDirectory:NSApplicationSupportDirectory inDomain:NSUserDomainMask
                                              appropriateForURL:nil create:YES error:nil];
#endif
    NSURL *folder = [base URLByAppendingPathComponent:@REND_GAME_ID isDirectory:YES];
    if (!folder || ![NSFileManager.defaultManager createDirectoryAtURL:folder withIntermediateDirectories:YES
                                                            attributes:@{NSFilePosixPermissions: @0700} error:nil])
        return false;
    bag_folder = open(folder.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    return bag_folder >= 0;
}

// Fills `batch` with the message that opens a run, or leaves 0 words before the first save. Returns why the game
// must not start, and then nothing on disk has changed. `recovered` tells that one of the two files is damaged.
static const char *bag_load(uint32_t *batch, uint32_t *words, bool *recovered) {
    *words = 0;
    if (!bag_open_folder()) return "The folder for saves could not be opened. Nothing was changed.";
    const int newest = bag_scan();
    if (newest == BAG_UNREADABLE) return "The save could not be read. Nothing was changed. Try again.";
    *recovered = bag_damaged();
    if (newest < 0 && *recovered) return "The save is damaged and there is no earlier one. Nothing was changed.";
    if (newest >= 0) {
        const uint32_t *file = bag_files[newest], count = file[BAG_COUNT];
        if (file[BAG_WORDS] > REND_SAVE_SCHEMA)
            return "The save comes from a newer version of the game. Nothing was changed. Update the game to go on.";
        if (count > TAPE_MESSAGE_WORDS) return "The save is too long for this version of the game. Nothing was changed.";
        batch[0] = TAPE_BAG;
        batch[1] = count;
        memcpy(batch + 2, file + BAG_WORDS, count * sizeof *batch);
        *words = 2 + count;
        memcpy(bag_known, bag_sum(newest), sizeof bag_known);
    }
    bag_queue = dispatch_queue_create("rend.saves",
        dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_UTILITY, 0));
    return NULL;
}

static const char *bag_errno(const char *what) {
    snprintf(bag_reason, sizeof bag_reason, "%s: %s.", what, strerror(errno));
    return bag_reason;
}

// F_FULLFSYNC also empties the drive's own cache. Some file systems only know fsync.
static bool bag_sync(int fd) { return fcntl(fd, F_FULLFSYNC) != -1 || !fsync(fd); }

static bool bag_put(const uint32_t *file, size_t bytes) {
    const int fd = openat(bag_folder, bag_fresh, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (fd < 0) return false;
    errno = ENOSPC; // A short write sets nothing.
    const bool written = write(fd, file, bytes) == (ssize_t)bytes && bag_sync(fd);
    const int error = errno;
    close(fd);
    errno = error;
    return written;
}

// Needs the lock. Everything before the rename leaves the last save as it was.
static const char *bag_replace(const uint32_t *words, uint32_t count) {
    static const uint32_t none[BAG_SUM] = {0};
    const int newest = bag_scan();
    if (newest == BAG_UNREADABLE) return bag_errno("The last save could not be read");
    if (memcmp(newest < 0 ? none : bag_sum(newest), bag_known, sizeof bag_known) || (newest < 0 && bag_damaged()))
        return "The save changed outside this window, perhaps in a second one. To keep that progress, this window "
               "no longer saves. Open the game again to go on from it.";
    const uint32_t last = newest < 0 ? 0 : bag_files[newest][BAG_GENERATION];
    if (last == UINT32_MAX) return "There is no number left for another save.";

    const int place = newest < 0 ? 0 : !newest;
    uint32_t *file = bag_files[place], *back = bag_files[!place];
    file[0] = BAG_MAGIC;
    file[BAG_GENERATION] = last + 1;
    file[BAG_COUNT] = count;
    memcpy(file + BAG_WORDS, words, count * sizeof *file);
    bag_digest(file, file + BAG_WORDS + count);
    const size_t bytes = (BAG_WORDS + count + BAG_SUM) * sizeof *file;
    const char *problem = NULL;
    if (!bag_put(file, bytes)) problem = bag_errno("The save could not be written");
    else if (bag_read(bag_fresh, back) != BAG_WHOLE || memcmp(back, file, bytes)) problem = "The save read back differently.";
    else if (renameat(bag_folder, bag_fresh, bag_folder, bag_names[place])) problem = bag_errno("The save could not be put in place");
    if (problem) {
        unlinkat(bag_folder, bag_fresh, 0);
        return problem;
    }
    memcpy(bag_known, bag_sum(place), sizeof bag_known); // It counts from here on.
    bag_sync(bag_folder);
    return NULL;
}

static const char *bag_commit(const uint32_t *words, uint32_t count) {
    const int lock = openat(bag_folder, REND_SAVE ".lock", O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (lock < 0) return bag_errno("The save could not be locked");
    const char *problem = NULL;
    for (unsigned i = 0; !problem && flock(lock, LOCK_EX | LOCK_NB); i++) {
        if ((errno != EWOULDBLOCK && errno != EINTR) || i == BAG_TRIES) problem = bag_errno("The save could not be locked");
        else usleep(BAG_PAUSE);
    }
    if (!problem) problem = bag_replace(words, count);
    close(lock); // Unlocks it too.
    return problem;
}

static void bag_write(void *unused) {
    (void)unused;
    static uint32_t words[TAPE_MESSAGE_WORDS];
    os_unfair_lock_lock(&bag_lock);
    const uint32_t count = bag_next_count;
    memcpy(words, bag_next, count * sizeof *words);
    bag_queued = false;
    os_unfair_lock_unlock(&bag_lock);
    bag_problem = bag_commit(words, count);
    if (bag_problem) bag_failed(bag_problem);
    else bag_told = false;
}

static void bag_retry(void *unused) {
    if (bag_problem) bag_write(unused);
}

// Main thread. Copies the words and returns at once.
static void bag_save(const uint32_t *words, uint32_t count) {
    os_unfair_lock_lock(&bag_lock);
    memcpy(bag_next, words, count * sizeof *words);
    bag_next_count = count;
    const bool idle = !bag_queued;
    bag_queued = true;
    os_unfair_lock_unlock(&bag_lock);
    if (idle) dispatch_async_f(bag_queue, NULL, bag_write);
}

// Main thread, before exit. Waits for the last save, tries a failed one again and returns what is still wrong.
static const char *bag_flush(void) {
    if (!bag_queue) return NULL;
    dispatch_sync_f(bag_queue, NULL, bag_retry);
    return bag_problem;
}
