// No terminal. Send bytes to the same decoder that handles a live Ghostty or Kitty session.
#include "../benchmarks/micro/terminal.c"
#include <assert.h>

static uint32_t feed(const char *bytes) {
    size_t count = strlen(bytes);
    assert(count <= sizeof keys - key_count);
    memcpy(keys + key_count, bytes, count);
    key_count += count;
    return take_fact();
}

int main(void) {
    // Key presses persist until key-up. A repeat, focus change or shifted release is not another press.
    assert(feed("\033[32u") == RP_SPACE_DOWN && !release_space);
    assert(feed("\033[32;1:2u") == RP_NONE);
    assert(feed("\033[32;2:3u") == RP_SPACE_UP);
    assert(feed("\033[1;1:") == RP_NONE && key_count > 0);
    assert(feed("1A\033[1;1:3A") == RP_UP_DOWN);
    assert(feed("") == RP_UP_UP && !key_count);
    assert(feed("\033[A\033[O\033[I") == RP_UP_DOWN);
    assert(feed("") == RP_BLUR);
    assert(feed("") == RP_NONE);
    assert(feed("\033[114;1:1u") == RP_RESTART);
    assert(feed("\033[114;1:2u\033[114;1:3u") == RP_NONE);
    assert(feed("\033[113;1:3u") == RP_NONE);
    assert(feed("\033[113;1:1u") == RP_QUIT);
    assert(feed("\033[27u") == RP_QUIT);
    assert(feed("\033[99;5u") == RP_QUIT);
    // Legacy text input has no release. Collapse repeats and owe exactly one up event.
    assert(feed("   r") == RP_SPACE_DOWN && release_space);
    active = true;
    assert(term_event(0) == RP_SPACE_UP && !release_space);
    assert(term_event(0) == RP_RESTART);
    active = false;
    assert(term_event(0) == RP_QUIT);
    puts("Terminal input passed");
}
