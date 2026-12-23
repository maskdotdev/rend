#define _POSIX_C_SOURCE 200809L
#include "io.h"
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define LINE_BYTES 1024
#define LOAD_FIELDS 12
#define CALL_FIELDS 10
#define MAX_FIELDS 12

static char buffer[LINE_BYTES];
static size_t buffered;
static bool discarding; // Inside the tail of a line that was too long.
static int stdin_flags = -1;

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
    // A terminal shares these flags with the shell that started us.
    if (stdin_flags >= 0) fcntl(STDIN_FILENO, F_SETFL, stdin_flags);
}

static bool parse_u32(const char *text, uint32_t *value) {
    uint64_t total = 0;
    if (!*text) return false;
    for (; *text; text++) {
        if (*text < '0' || *text > '9') return false;
        total = total * 10 + (uint64_t)(*text - '0');
        if (total > UINT32_MAX) return false;
    }
    *value = (uint32_t)total;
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

static bool parse_call(char **field, CallCommand *call, char *err) {
    struct { uint32_t *value, max; } rules[] = {
        {&call->ticks, 8}, {&call->op, 7}, {&call->x, UINT32_MAX}, {&call->y, UINT32_MAX},
        {&call->pointer, UINT32_MAX}, {&call->expected, UINT32_MAX}, {&call->paused, 2}, {&call->capture, 1},
    };
    for (int i = 0; i < 8; i++) {
        if (!parse_u32(field[2 + i], rules[i].value) || *rules[i].value > rules[i].max) {
            snprintf(err, REND_ERROR, "CALL field %d is not an integer from 0 to %u", 2 + i, rules[i].max);
            return false;
        }
    }
    return true;
}

static WireStatus parse_line(char *line, Command *command, char *err) {
    if (!strcmp(line, "STOP")) return WIRE_END;

    char *field[MAX_FIELDS];
    int count = 0;
    for (char *next = line; next; count++) {
        char *start = next;
        next = strchr(start, ' ');
        if (next) *next++ = '\0';
        if (count < MAX_FIELDS) field[count] = start;
    }

    bool load = !strcmp(field[0], "LOAD");
    if (!load && strcmp(field[0], "CALL")) {
        snprintf(err, REND_ERROR, "unknown command");
        return WIRE_INVALID;
    }
    // Read the id first so that any later complaint can still be matched to it.
    if (count < 2 || !parse_u32(field[1], &command->id) || !command->id) {
        snprintf(err, REND_ERROR, "%s needs a positive 32-bit id", field[0]);
        return WIRE_INVALID;
    }
    int wanted = load ? LOAD_FIELDS : CALL_FIELDS;
    if (count != wanted) {
        snprintf(err, REND_ERROR, "%s needs %d fields separated by single spaces, got %d", field[0], wanted, count);
        return WIRE_INVALID;
    }
    command->kind = load ? COMMAND_LOAD : COMMAND_CALL;
    bool valid = load ? parse_load(field, &command->load, err) : parse_call(field, &command->call, err);
    return valid ? WIRE_COMMAND : WIRE_INVALID;
}

static void consume(size_t bytes) {
    buffered -= bytes;
    memmove(buffer, buffer + bytes, buffered);
}

WireStatus wire_read(Command *command, char *err) {
    char *newline = memchr(buffer, '\n', buffered);
    if (!newline && buffered < LINE_BYTES) {
        ssize_t got = read(STDIN_FILENO, buffer + buffered, LINE_BYTES - buffered);
        if (got == 0) return WIRE_END;
        if (got < 0) return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR ? WIRE_IDLE : WIRE_END;
        newline = memchr(buffer + buffered, '\n', (size_t)got);
        buffered += (size_t)got;
    }

    if (discarding) {
        consume(newline ? (size_t)(newline - buffer) + 1 : buffered);
        discarding = !newline;
        return WIRE_IDLE;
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

bool wire_frame(uint32_t id, const char *revision, bool paused, const uint32_t *frame,
                uint32_t activated, uint32_t command) {
    printf("{\"type\":\"frame\",\"id\":%u,\"revision\":\"%s\",\"paused\":%s,\"state\":[",
           id, revision, paused ? "true" : "false");
    for (unsigned i = 0; i < REND_STATE; i++) printf(i ? ",%u" : "%u", frame[i]);
    printf("],\"hash\":%u,\"draws\":%u,\"activated\":%u,\"command\":%u}",
           frame_hash(frame), frame[32], activated, command);
    return finish_line();
}

bool wire_rejected(uint32_t id, const char *revision, const char *error) {
    printf("{\"type\":\"rejected\",\"id\":%u,\"revision\":\"%s\",\"error\":", id, revision);
    put_string(error);
    putchar('}');
    return finish_line();
}
