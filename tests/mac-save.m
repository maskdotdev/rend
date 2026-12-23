// Exercise the macOS adapter's real disk operations in a new directory. No AppKit event loop.
#define main mac_player_main
#include "../platform/native/macos/player.m"
#undef main
#include <sys/stat.h>
#include <unistd.h>

#define CHECK(condition) do { if (!(condition)) { \
    fprintf(stderr, "mac-save.m:%d: %s\n", __LINE__, #condition); return 1; } } while (0)

int main(int argc, char **argv) {
    @autoreleasepool {
        CHECK(argc == 2);
        NSString *folder = @(argv[1]);
        CHECK(mkdir(folder.fileSystemRepresentation, 0700) == 0);
        NSString *path = [folder stringByAppendingPathComponent:@"checkpoint.bin"];
        NSString *aside = [folder stringByAppendingPathComponent:@"checkpoint.rejected"];
        const char *name = path.fileSystemRepresentation;
        save_file = path;
        uint32_t state[REND_STATE] = {3, 120, 1, 4}, copy[REND_STATE] = {0};
        CHECK(rp_read(copy, REND_STATE) == RP_NO_SAVE);
        CHECK(!rp_write(copy, REND_STATE) && !rp_write(state, REND_STATE - 1));
        CHECK([[NSData dataWithBytes:copy length:sizeof copy] writeToFile:path atomically:YES]);
        CHECK(rp_read(copy, REND_STATE) == RP_BAD_SAVE);
        rp_reject();
        CHECK(rp_write(state, REND_STATE));
        CHECK(rp_read(copy, REND_STATE) == RP_FOUND && !memcmp(copy, state, sizeof state));
        CHECK(rp_write(state, REND_STATE));
        state[1]++;
        CHECK(rp_write(state, REND_STATE));
        CHECK(rp_read(copy, REND_STATE) == RP_FOUND && copy[1] == 121);
        CHECK(truncate(name, 7) == 0 && rp_read(copy, REND_STATE) == RP_BAD_SAVE);
        rp_reject();
        CHECK([NSData dataWithContentsOfFile:aside].length == 7 && access(name, F_OK) != 0);
        CHECK(rp_write(state, REND_STATE));
        CHECK(truncate(name, 20000) == 0 && rp_read(copy, REND_STATE) == RP_BAD_SAVE);
        // Failure to quarantine a broken file must leave the original intact.
        CHECK(unlink(aside.fileSystemRepresentation) == 0 && mkdir(aside.fileSystemRepresentation, 0700) == 0);
        rp_reject();
        CHECK(!rp_write(state, REND_STATE) && [NSData dataWithContentsOfFile:path].length == 20000);
        // A directory at the save path is unreadable. Never try to move or replace it.
        save_file = aside;
        CHECK(rp_read(copy, REND_STATE) == RP_UNAVAILABLE && !rp_write(state, REND_STATE));
        CHECK(unlink(name) == 0 && mkfifo(name, 0600) == 0);
        save_file = path;
        CHECK(rp_read(copy, REND_STATE) == RP_UNAVAILABLE && !rp_write(state, REND_STATE));
        puts("macOS checkpoint I/O passed");
    }
}
