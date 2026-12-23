#ifndef _WIN32
#define _POSIX_C_SOURCE 200809L
#endif
#include "wire.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef SDL_PLATFORM_IOS
#include <dispatch/dispatch.h>
#endif

#define LINE_BYTES 1024
#define MAX_SEQUENCE UINT64_C(9007199254740991) // The largest integer that JavaScript counts exactly.
#define RESTORE_STATE 4 // The field with state word 0.
#define MAX_FIELDS (RESTORE_STATE + (int)REND_STATE)

// Fields include the name and the id.
static const struct { const char *name; int fields; } forms[] = {
    [COMMAND_LOAD] = {"LOAD", 12},
    [COMMAND_CALL] = {"CALL", 10},
    [COMMAND_HOLD] = {"HOLD", 3},
    [COMMAND_RESTORE] = {"RESTORE", MAX_FIELDS},
};

static char buffer[LINE_BYTES];
static size_t buffered;
static bool discarding; // Inside the tail of a line that was too long.

// The watcher turns signals from stdin and other threads into SDL events for the main thread.
typedef enum { SIGNAL_NONE, SIGNAL_TIMEOUT, SIGNAL_WAKE, SIGNAL_END } Signal;
static SDL_Thread *watcher;
static Uint32 wake_event;

// Each platform defines these, and the calls in wire.h that open, close, arm and wake.
static bool open_signals(char *err);
static Signal next_signal(int timeout); // Watcher only. Milliseconds, negative to wait for good.
static ptrdiff_t read_input(char *to, size_t space); // 0 at the end, -1 if nothing is there yet.

#ifdef SDL_PLATFORM_WINDOWS
#include "../windows/pipe.h"
#else
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <unistd.h>

// The watcher here never reads stdin, so commands stay in the pipe until the main thread wants them.
enum { ARM = 'a', WAKE = 'w' };
static int stdin_flags = -1;
static int control[2] = {-1, -1}; // Bytes from above to the watcher. Closing it ends the thread.
static SDL_AtomicInt armed;       // Set by the main thread, cleared by the wake it asked for.

static Signal next_signal(int timeout) {
    // poll ignores a negative descriptor, so unread input cannot spin the watcher.
    struct pollfd ready[] = {
        {.fd = control[0], .events = POLLIN},
        {.fd = SDL_GetAtomicInt(&armed) ? STDIN_FILENO : -1, .events = POLLIN},
    };
    int count = poll(ready, 2, timeout);
    if (count < 0) return errno == EINTR ? SIGNAL_NONE : SIGNAL_END;
    if (count == 0) return SIGNAL_TIMEOUT;

    char request = 0;
    if (ready[0].revents && read(control[0], &request, 1) != 1) return SIGNAL_END;
    bool readable = ready[1].revents != 0;
    if (readable) SDL_SetAtomicInt(&armed, 0);
    return readable || request == WAKE ? SIGNAL_WAKE : SIGNAL_NONE;
}

static bool open_signals(char *err) {
    if (!pipe(control)) return true;
    snprintf(err, REND_ERROR, "watching stdin: %s", strerror(errno));
    return false;
}

static void tell_watcher(char request) {
    while (write(control[1], &request, 1) < 0 && errno == EINTR) {}
}

void wire_arm(void) {
    if (!SDL_SetAtomicInt(&armed, 1)) tell_watcher(ARM);
}

void wire_wake(void) { tell_watcher(WAKE); }

static void end_watch(void) {
    if (control[1] >= 0) close(control[1]);
    SDL_WaitThread(watcher, NULL); // It only ever waits in poll, so this is immediate.
    if (control[0] >= 0) close(control[0]);
    watcher = NULL;
    control[0] = control[1] = -1;
}

bool wire_open(char *err) {
    signal(SIGPIPE, SIG_IGN); // A vanished reader becomes a failed write.
    stdin_flags = fcntl(STDIN_FILENO, F_GETFL);
    if (stdin_flags < 0 || fcntl(STDIN_FILENO, F_SETFL, stdin_flags | O_NONBLOCK) < 0) {
        snprintf(err, REND_ERROR, "stdin: %s", strerror(errno));
        return false;
    }
    return true;
}

void wire_close(void) {
    end_watch();
    // A terminal shares these flags with the shell that started us.
    if (stdin_flags >= 0) fcntl(STDIN_FILENO, F_SETFL, stdin_flags);
}

static ptrdiff_t read_input(char *to, size_t space) {
    ssize_t got = read(STDIN_FILENO, to, space);
    if (got < 0) return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR ? -1 : 0;
    return got;
}
#endif

#ifdef SDL_PLATFORM_IOS
static void SDLCALL end_run_loop_wait(void *unused) { (void)unused; }
#endif

// Leaves one wake event in the queue. It skips event watches, which expect the main thread.
static bool queue_wake(void) {
    SDL_Event event = {.type = wake_event};
    SDL_FlushEvent(wake_event);
    bool queued = SDL_PeepEvents(&event, 1, SDL_ADDEVENT, 0, 0) == 1;
#ifdef SDL_PLATFORM_IOS
    // SDL cannot interrupt a run loop. A main queue block does, even one queued before the wait.
    dispatch_async_f(dispatch_get_main_queue(), NULL, end_run_loop_wait);
#endif
    return queued;
}

// SDL loses a wake that lands between its last look at the queue and its sleep, and drops events
// when the queue is full. So the watcher looks again, ever less often, until its event is taken.
static int SDLCALL watch(void *unused) {
    (void)unused;
    int retry = -1; // Milliseconds. Negative once the main thread took the event.
    bool queued = false;
    for (;;) {
        switch (next_signal(retry)) {
        case SIGNAL_END: return 0;
        case SIGNAL_NONE: continue;
        case SIGNAL_WAKE: retry = 4; break;
        case SIGNAL_TIMEOUT:
            retry = queued && !SDL_HasEvent(wake_event) ? -1 : SDL_min(retry * 2, 1000);
            if (retry < 0) continue;
            break;
        }
        queued = queue_wake();
    }
}

bool wire_watch(char *err) {
    if (!open_signals(err)) return false;
    wake_event = SDL_RegisterEvents(1);
    if (!wake_event) {
        snprintf(err, REND_ERROR, "SDL ran out of user events");
        return false;
    }
#ifdef SDL_PLATFORM_ANDROID
    // Here every pump queues this marker, and queuing anything ends SDL's wait, so it would spin.
    SDL_SetEventEnabled(SDL_EVENT_POLL_SENTINEL, false);
#endif
    watcher = SDL_CreateThread(watch, "rend-stdin", NULL);
    if (!watcher) snprintf(err, REND_ERROR, "watching stdin: %s", SDL_GetError());
    return watcher != NULL;
}

// No max here is near UINT64_MAX, so the total cannot wrap.
static bool parse_decimal(const char *text, uint64_t max, uint64_t *value) {
    uint64_t total = 0;
    if (!*text) return false;
    for (; *text; text++) {
        if (*text < '0' || *text > '9') return false;
        total = total * 10 + (uint64_t)(*text - '0');
        if (total > max) return false;
    }
    *value = total;
    return true;
}

static bool parse_u32(const char *text, uint32_t *value) {
    uint64_t wide;
    if (!parse_decimal(text, UINT32_MAX, &wide)) return false;
    *value = (uint32_t)wide;
    return true;
}

static bool parse_float(const char *text, float *value) {
    // strtof alone would also accept hex, nan, inf and leading spaces.
    if (!*text || text[strspn(text, "0123456789+-.eE")]) return false;
    char *end;
    *value = strtof(text, &end);
    return !*end && isfinite(*value);
}

// Tokens become file names, so nothing but the exact hash form may pass.
static bool parse_token(const char *text, char token[WIRE_TOKEN]) {
    if (strlen(text) != WIRE_TOKEN - 1 || text[strspn(text, "0123456789abcdef")]) return false;
    memcpy(token, text, WIRE_TOKEN);
    return true;
}

static bool parse_load(char **field, LoadCommand *load, char *err) {
    char *tokens[] = {load->revision, load->game, load->vertex, load->fragment, load->lake, load->atlas};
    for (int i = 0; i < 6; i++) {
        if (!parse_token(field[2 + i], tokens[i])) {
            snprintf(err, REND_ERROR, "LOAD field %d is not 16 lowercase hex characters", 2 + i);
            return false;
        }
    }
    for (int i = 0; i < 4; i++) {
        if (!parse_float(field[8 + i], &load->material[i])) {
            snprintf(err, REND_ERROR, "LOAD field %d is not a finite decimal", 8 + i);
            return false;
        }
    }
    return true;
}

static bool parse_word(char **field, int index, uint32_t max, uint32_t *value, char *err) {
    if (parse_u32(field[index], value) && *value <= max) return true;
    snprintf(err, REND_ERROR, "%s field %d is not an integer from 0 to %u", field[0], index, max);
    return false;
}

static bool parse_call(char **field, CallCommand *call, char *err) {
    struct { uint32_t *value, max; } rules[] = {
        {&call->ticks, 8}, {&call->op, WIRE_MAX_OP}, {&call->x, UINT32_MAX}, {&call->y, UINT32_MAX},
        {&call->pointer, UINT32_MAX}, {&call->expected, UINT32_MAX}, {&call->paused, 2}, {&call->capture, 1},
    };
    for (int i = 0; i < 8; i++)
        if (!parse_word(field, 2 + i, rules[i].max, rules[i].value, err)) return false;
    return true;
}

static bool parse_hold(char **field, HoldCommand *hold, char *err) {
    if (!parse_word(field, 2, 1, &hold->held, err)) return false;
#ifdef REND_OTA
    if (!field[3]) return true;
    if (hold->held) {
        snprintf(err, REND_ERROR, "HOLD takes a release only when it lets go");
        return false;
    }
    if (parse_decimal(field[3], MAX_SEQUENCE, &hold->sequence) && hold->sequence) return true;
    snprintf(err, REND_ERROR, "HOLD field 3 is not an integer from 1 to %" SDL_PRIu64, MAX_SEQUENCE);
    return false;
#else
    return true;
#endif
}

static bool parse_restore(char **field, RestoreCommand *restore, char *err) {
    if (!parse_token(field[2], restore->revision)) {
        snprintf(err, REND_ERROR, "RESTORE field 2 is not 16 lowercase hex characters");
        return false;
    }
    if (!parse_word(field, 3, 1, &restore->paused, err)) return false;
    for (int i = 0; i < (int)REND_STATE; i++)
        if (!parse_word(field, RESTORE_STATE + i, UINT32_MAX, &restore->state[i], err)) return false;
    return true;
}

static bool parse_fields(char **field, Command *command, char *err) {
    switch (command->kind) {
    case COMMAND_LOAD: return parse_load(field, &command->load, err);
    case COMMAND_CALL: return parse_call(field, &command->call, err);
    case COMMAND_HOLD: return parse_hold(field, &command->hold, err);
    case COMMAND_RESTORE: return parse_restore(field, &command->restore, err);
    }
    return false;
}

static WireStatus parse_line(char *line, Command *command, char *err) {
    if (!strcmp(line, "STOP")) return WIRE_END;

    char *field[MAX_FIELDS] = {NULL};
    int count = 0;
    for (char *next = line; next; count++) {
        char *start = next;
        next = strchr(start, ' ');
        if (next) *next++ = '\0';
        if (count < MAX_FIELDS) field[count] = start;
    }

    size_t kind = 0;
    while (kind < SDL_arraysize(forms) && strcmp(field[0], forms[kind].name)) kind++;
    if (kind == SDL_arraysize(forms)) {
        snprintf(err, REND_ERROR, "unknown command");
        return WIRE_INVALID;
    }
    // Read the id first so that any later complaint can still be matched to it.
    if (count < 2 || !parse_u32(field[1], &command->id) || !command->id) {
        snprintf(err, REND_ERROR, "%s needs a positive 32-bit id", field[0]);
        return WIRE_INVALID;
    }
    int wanted = forms[kind].fields;
#ifdef REND_OTA
    if (kind == COMMAND_HOLD && count == wanted + 1) wanted = count; // With the release.
#endif
    if (count != wanted) {
        snprintf(err, REND_ERROR, "%s needs %d fields separated by single spaces, got %d", field[0], wanted, count);
        return WIRE_INVALID;
    }
    command->kind = (CommandKind)kind;
    return parse_fields(field, command, err) ? WIRE_COMMAND : WIRE_INVALID;
}

static void consume(size_t bytes) {
    buffered -= bytes;
    memmove(buffer, buffer + bytes, buffered);
}

WireStatus wire_read(Command *command, char *err) {
    char *newline = memchr(buffer, '\n', buffered);
    if (!newline && buffered < LINE_BYTES) {
        ptrdiff_t got = read_input(buffer + buffered, LINE_BYTES - buffered);
        if (got <= 0) return got ? WIRE_IDLE : WIRE_END;
        newline = memchr(buffer + buffered, '\n', (size_t)got);
        buffered += (size_t)got;
    }

    if (discarding) {
        consume(newline ? (size_t)(newline - buffer) + 1 : buffered);
        discarding = !newline;
        // A command may already be buffered behind that line, where no watch on stdin would see it.
        return newline ? wire_read(command, err) : WIRE_IDLE;
    }
    if (!newline && buffered < LINE_BYTES) return WIRE_IDLE;

    char line[LINE_BYTES + 1];
    size_t length = newline ? (size_t)(newline - buffer) : buffered;
    memcpy(line, buffer, length);
    line[length] = '\0';
    consume(newline ? length + 1 : length);
    discarding = !newline;

    *command = (Command){0};
    bool embedded_nul = strlen(line) != length;
    WireStatus status = parse_line(line, command, err);
    if (discarding || embedded_nul) {
        snprintf(err, REND_ERROR, discarding ? "line is too long" : "line contains a NUL byte");
        return WIRE_INVALID;
    }
    return status;
}

static bool finish_line(void) {
    putchar('\n');
    return fflush(stdout) == 0 && !ferror(stdout);
}

static void put_string(const char *text) {
    putchar('"');
    for (; *text; text++) {
        unsigned char c = (unsigned char)*text;
        if (c == '"' || c == '\\') printf("\\%c", c);
        else if (c < 0x20) printf("\\u%04x", c);
        else putchar(c);
    }
    putchar('"');
}

bool wire_ready(void) {
    fputs("{\"type\":\"ready\"}", stdout);
    return finish_line();
}

static void put_words(const char *name, const uint32_t *words, unsigned count) {
    printf(",\"%s\":[", name);
    for (unsigned i = 0; i < count; i++) printf(i ? ",%u" : "%u", words[i]);
    putchar(']');
}

// A null input is left out.
static bool send_frame(uint32_t id, const char *revision, bool paused, const uint32_t *frame,
                       uint32_t activated, uint32_t command, const uint32_t *input) {
    printf("{\"type\":\"frame\",\"id\":%u,\"revision\":\"%s\",\"paused\":%s",
           id, revision, paused ? "true" : "false");
    put_words("state", frame, REND_STATE);
    if (input) put_words("input", input, WIRE_INPUT);
    printf(",\"hash\":%u,\"draws\":%u,\"activated\":%u,\"command\":%u}",
           frame_hash(frame), frame[32], activated, command);
    return finish_line();
}

bool wire_frame(uint32_t id, const char *revision, bool paused, const uint32_t *frame,
                uint32_t activated, uint32_t command) {
    return send_frame(id, revision, paused, frame, activated, command, NULL);
}

bool wire_input_frame(const char *revision, bool paused, const uint32_t *frame, uint32_t activated,
                      uint32_t command, const uint32_t input[WIRE_INPUT]) {
    return send_frame(0, revision, paused, frame, activated, command, input);
}

bool wire_rejected(uint32_t id, const char *revision, const char *error) {
    printf("{\"type\":\"rejected\",\"id\":%u,\"revision\":\"%s\",\"error\":", id, revision);
    put_string(error);
    putchar('}');
    return finish_line();
}
