// Kitty graphics and keyboard protocols over the controlling terminal. See terminal.h.
#include "terminal.h"
#include "../../platform/native/bridge.h"
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/select.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>
#include <zlib.h>

#define MS 1000000ull
#define ST "\033\\"
#define FINISH_IMAGE "\033_Gq=2,m=0;" ST // Ends a partial image, which the terminal then drops.

enum { CHUNK_BYTES = 3072 }; // Base64 encodes this many bytes to Kitty's 4096 character limit.
enum { KEY_ESCAPE = 27, KEY_PAD_ENTER = 57414, KEY_UP = 0x110000 }; // Up has no code point of its own.
enum { SHIFT = 1, CONTROL = 4, LOCKS = 64 | 128 };

// The alternate screen has its own keyboard mode. 11 reports every key as an escape code with its repeats and releases.
static const char enter[] = "\033[?1049h\033[?25l\033[?1004h\033[>11u";
// Whatever was cut off has to end first.
static const char leave[] = ST FINISH_IMAGE "\033_Ga=d,d=I,i=1,q=2" ST "\033[?2026l\033[<u\033[?1004l\033[?25h\033[?1049l";

static const int signals[] = {SIGHUP, SIGINT, SIGQUIT, SIGTERM, SIGWINCH};
enum { SIGNALS = sizeof signals / sizeof *signals };
static struct sigaction old_actions[SIGNALS];
static struct termios old_mode;
static volatile sig_atomic_t stopping, resized;
static bool active;
static z_stream stream;
static int tty;
static bool lost;         // Hung up or stalled.
static unsigned next_row; // Nonzero inside a frame.
static unsigned char keys[64]; // Unread input. It can end inside an escape sequence.
static size_t key_count;
static uint64_t typed_at;
static bool release_space; // Only plain characters arrive without a key-up.

static uint64_t now_ns(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }

// Can return early, so that a signal just before it is noticed soon.
static bool wait_tty(bool writing, uint64_t until) {
    uint64_t now = now_ns(), left = now < until ? until - now : 0;
    struct timespec limit = {0, (long)(left < 50 * MS ? left : 50 * MS)};
    fd_set set;
    FD_ZERO(&set);
    FD_SET(tty, &set);
    return pselect(tty + 1, writing ? NULL : &set, writing ? &set : NULL, NULL, &limit, NULL) > 0;
}

static bool write_all(const char *bytes, size_t count, uint64_t patience) {
    uint64_t until = now_ns() + patience;
    while (count) {
        if (active && stopping) return false;
        ssize_t sent = write(tty, bytes, count);
        if (sent > 0) bytes += sent, count -= (size_t)sent;
        else if (sent < 0 && errno != EAGAIN && errno != EINTR) return false;
        else if (!stopping || !active) wait_tty(true, until);
        if (count && now_ns() >= until) return false;
    }
    return true;
}

void term_end(void) {
    if (!active) return;
    active = 0;
    if (lost || stopping) tcflush(tty, TCOFLUSH);
    write_all(leave, sizeof leave - 1, 250 * MS);
    tcflush(tty, TCIFLUSH); // Keys meant for the game must not reach the shell.
    tcsetattr(tty, TCSANOW, &old_mode);
    for (int i = 0; i < SIGNALS; i++) sigaction(signals[i], &old_actions[i], NULL);
    close(tty);
    deflateEnd(&stream);
}

// Only assign flags here. The player settles any held contact before normal cleanup.
static void on_signal(int sig) {
    if (sig == SIGWINCH) resized = 1;
    else stopping = 1;
}

bool term_stopping(void) { return stopping != 0; }

static bool supported(void) {
    const char *term = getenv("TERM"), *program = getenv("TERM_PROGRAM");
    if (!term) return false;
    if (!strcmp(term, "xterm-kitty") || !strcmp(term, "xterm-ghostty")) return true;
    return program && !strcmp(program, "ghostty") && !strncmp(term, "xterm", 5); // screen inherits TERM_PROGRAM.
}

static int refuse(const char *why) {
    fprintf(stderr, "terminal: %s\n", why);
    return 0;
}

int term_begin(void) {
    static bool registered;
    if (active) return 1;
    if (!supported()) return refuse("this needs Ghostty or Kitty, without tmux or screen");
    if (!isatty(STDIN_FILENO) || !isatty(STDOUT_FILENO)) return refuse("input and output must be a terminal");
    // The shell shares its descriptors, so O_NONBLOCK needs one of our own.
    const char *name = ttyname(STDOUT_FILENO);
    tty = name ? open(name, O_RDWR | O_NONBLOCK | O_NOCTTY | O_CLOEXEC) : -1;
    if (tty < 0) return refuse("cannot open the terminal");
    if (tty >= FD_SETSIZE || tcgetattr(tty, &old_mode)) {
        close(tty);
        return refuse("cannot read the terminal settings");
    }
    if (!registered) registered = !atexit(term_end);
    // Reuse a 2 KiB history for each image. Only a band and one compressed chunk are live.
    if (!registered || deflateInit2(&stream, 1, Z_DEFLATED, 11, 4, Z_DEFAULT_STRATEGY) != Z_OK) {
        close(tty);
        return refuse("cannot prepare the image stream");
    }
    stopping = 0, resized = 1, lost = false, next_row = 0, key_count = 0, release_space = false;
    for (int i = 0; i < SIGNALS; i++) {
        struct sigaction action = {.sa_handler = on_signal};
        if (sigaction(signals[i], &action, &old_actions[i])) {
            while (i-- > 0) sigaction(signals[i], &old_actions[i], NULL);
            deflateEnd(&stream);
            close(tty);
            return refuse("cannot install terminal signal handlers");
        }
    }
    active = 1;
    struct termios raw = old_mode;
    cfmakeraw(&raw);
    raw.c_cc[VMIN] = 1, raw.c_cc[VTIME] = 0; // An empty read then means a hangup.
    if (!tcsetattr(tty, TCSANOW, &raw) && write_all(enter, sizeof enter - 1, 1000 * MS)) return 1;
    lost = true;
    term_end();
    return refuse("the terminal does not respond");
}

// Input

static uint32_t press(unsigned key, unsigned modifiers) {
    if (key == KEY_ESCAPE || key == 3 || (key == 'c' && modifiers & CONTROL)) return RP_QUIT;
    if (modifiers & ~(unsigned)(SHIFT | LOCKS)) return RP_NONE;
    switch (key) {
    case ' ': case '\r': case KEY_PAD_ENTER: return RP_SPACE_DOWN;
    case KEY_UP: return RP_UP_DOWN;
    case 'r': case 'R': return RP_RESTART;
    case 'q': case 'Q': return RP_QUIT;
    default: return RP_NONE;
    }
}

// ESC [ key ; modifiers : event u, where an arrow has a letter instead of the u. A missing number is a plain press.
static uint32_t read_sequence(const unsigned char *at, size_t end) {
    if (end == 2 && at[1] == '[' && at[2] == 'O') return RP_BLUR;
    unsigned number[2][2] = {{0}}, field = 0, part = 0;
    for (size_t i = 2; i < end; i++) {
        if (at[i] == ';') field++, part = 0;
        else if (at[i] == ':') part++;
        else if (at[i] >= '0' && at[i] <= '9' && field < 2 && part < 2)
            number[field][part] = number[field][part] * 10 + at[i] - '0';
    }
    unsigned key = at[end] == 'u' ? number[0][0] : at[end] == 'A' ? KEY_UP : 0;
    if (number[1][1] == 3) {
        if (key == ' ' || key == '\r' || key == KEY_PAD_ENTER) return RP_SPACE_UP;
        return key == KEY_UP ? RP_UP_UP : RP_NONE;
    }
    if (number[1][1] > 1) return RP_NONE; // Ignore repeats, including of R.
    return press(key, number[1][0] ? number[1][0] - 1 : 0);
}

// Takes keys until one matters. What stays after RP_NONE is an unfinished sequence.
static uint32_t take_fact(void) {
    uint32_t fact = RP_NONE;
    size_t used = 0;
    while (!fact && used < key_count) {
        const unsigned char *at = keys + used;
        size_t left = key_count - used, end = 2;
        if (at[0] != KEY_ESCAPE) {
            fact = press(at[0], 0);
            if (fact == RP_SPACE_DOWN) release_space = true;
            do used++; while (used < key_count && keys[used] == at[0]); // Queued repeats.
            continue;
        }
        if (left < 2) break;
        if (at[1] != '[' && at[1] != 'O') { // Two escapes, or Alt with a key.
            fact = at[1] == KEY_ESCAPE ? RP_QUIT : RP_NONE;
            used += 2;
            continue;
        }
        while (end < left && (at[end] < '@' || at[end] > '~')) end++;
        if (end == left) break;
        fact = read_sequence(at, end);
        used += end + 1;
    }
    key_count -= used;
    memmove(keys, keys + used, key_count);
    return fact;
}

uint32_t term_event(uint64_t wait_ns) {
    uint64_t now = now_ns(), deadline = wait_ns > UINT64_MAX - now ? UINT64_MAX : now + wait_ns;
    while (active && !stopping && !lost) {
        if (release_space) { release_space = false; return RP_SPACE_UP; }
        uint32_t fact = take_fact();
        if (fact) return fact;
        if (key_count == sizeof keys) key_count = 0; // No key is this long.
        uint64_t cut_off = key_count ? typed_at + 50 * MS : UINT64_MAX;
        if (wait_tty(false, deadline < cut_off ? deadline : cut_off)) {
            ssize_t got = read(tty, keys + key_count, sizeof keys - key_count);
            if (got > 0) key_count += (size_t)got, typed_at = now_ns();
            else if (!got || (errno != EAGAIN && errno != EINTR)) lost = true;
            continue;
        }
        now = now_ns();
        if (now >= cut_off) {
            bool escape = key_count == 1; // The key itself, from a terminal without the keyboard protocol.
            key_count = 0;
            if (escape) return RP_QUIT;
        }
        if (now >= deadline && !stopping) return RP_NONE;
    }
    return RP_QUIT;
}

// Output

// The largest centered 16:9 area, in whole cells. Terminals differ on the size when only one side is given.
static int start_image(char *out, size_t capacity, bool last) {
    static struct winsize size;
    if (resized) {
        resized = 0;
        ioctl(tty, TIOCGWINSZ, &size);
    }
    if (!size.ws_col || !size.ws_row) size = (struct winsize){.ws_col = 80, .ws_row = 24};
    uint64_t columns = size.ws_col, rows = size.ws_row, width = size.ws_xpixel, height = size.ws_ypixel;
    if (!width || !height) width = columns, height = rows * 2; // The usual cell.
    if (width * 9 > height * 16) columns = (height * 16 * columns + width * 9 / 2) / (width * 9);
    else rows = (width * 9 * rows + height * 16 / 2) / (height * 16);
    if (!columns) columns = 1;
    if (!rows) rows = 1;
    // The terminal holds the old picture until the last band. C=1 keeps the cursor, and so the screen, in place.
    return snprintf(out, capacity, "\033[?2026h\033[%llu;%lluH\033_Ga=T,t=d,f=24,o=z,s=%d,v=%d,i=1,p=1,c=%llu,r=%llu,C=1,q=2,m=%d;",
                    (size.ws_row - rows) / 2 + 1, (size.ws_col - columns) / 2 + 1,
                    TERM_WIDTH, TERM_HEIGHT, columns, rows, !last);
}

// The first chunk sets the dimensions. Only the last chunk may have padding.
static bool send_chunk(const uint8_t *src, unsigned len, bool first, bool last) {
    static const char digits[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    char out[4096 + 256];
    int head = first ? start_image(out, sizeof out, last) : snprintf(out, sizeof out, "\033_Gq=2,m=%d;", !last);
    if (head <= 0 || head > 220 || len > CHUNK_BYTES) return false;
    char *to = out + head;
    for (unsigned i = 0; i < len; i += 3) {
        unsigned triple = (unsigned)src[i] << 16;
        if (i + 1 < len) triple |= (unsigned)src[i + 1] << 8;
        if (i + 2 < len) triple |= src[i + 2];
        *to++ = digits[triple >> 18];
        *to++ = digits[triple >> 12 & 63];
        *to++ = i + 1 < len ? digits[triple >> 6 & 63] : '=';
        *to++ = i + 2 < len ? digits[triple & 63] : '=';
    }
    const char *end = last ? ST "\033[?2026l" : ST;
    memcpy(to, end, strlen(end));
    return write_all(out, (size_t)(to - out) + strlen(end), 1000 * MS);
}

// Keep one byte of lookahead. Even if the zlib trailer ends exactly on a chunk boundary,
// the terminal has to receive the last nonempty chunk with m=0.
static bool compress_band(uint32_t *pixels, unsigned row) {
    static uint8_t chunk[CHUNK_BYTES + 1];
    if (row == 0) {
        if (deflateReset(&stream) != Z_OK) return false;
        stream.next_out = chunk;
        stream.avail_out = sizeof chunk;
    }
    uint8_t *rgb = (uint8_t *)pixels;
    for (int i = 0; i < TERM_WIDTH * TERM_BAND; i++) {
        uint32_t pixel = pixels[i]; // Output trails the input, so the current band can hold both.
        rgb[3 * i] = pixel >> 16;
        rgb[3 * i + 1] = pixel >> 8;
        rgb[3 * i + 2] = pixel;
    }
    bool finish = row + TERM_BAND == TERM_HEIGHT;
    stream.next_in = rgb;
    stream.avail_in = TERM_WIDTH * TERM_BAND * 3;
    while (stream.avail_in || finish) {
        int result = deflate(&stream, finish ? Z_FINISH : Z_NO_FLUSH);
        if (result != Z_OK && result != Z_STREAM_END) return false;
        unsigned used = sizeof chunk - stream.avail_out;
        if (used > CHUNK_BYTES) {
            if (!send_chunk(chunk, CHUNK_BYTES, stream.total_out == used, false)) return false;
            chunk[0] = chunk[CHUNK_BYTES];
            stream.next_out = chunk + 1;
            stream.avail_out = CHUNK_BYTES;
            used = 1;
        }
        if (result == Z_STREAM_END) return send_chunk(chunk, used, stream.total_out == used, true);
    }
    return true;
}

int term_band(uint32_t *pixels, unsigned first_row) {
    if (!active || lost || !pixels || first_row != next_row) return 0;
    if (!compress_band(pixels, first_row)) {
        lost = true;
        return 0;
    }
    next_row = (first_row + TERM_BAND) % TERM_HEIGHT;
    return 1;
}
