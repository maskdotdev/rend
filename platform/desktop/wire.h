#ifndef REND_WIRE_H
#define REND_WIRE_H
#include "stage.h"

// The line protocol in docs/preview-protocol.md: commands on stdin, receipts on stdout.

#define WIRE_TOKEN 17 // 16 lowercase hex characters and a terminator.
#define WIRE_MAX_OP 10
#define WIRE_INPUT 6 // Words of a reported input: ticks, op, x, y, pointer, paused.

typedef enum { COMMAND_LOAD, COMMAND_CALL, COMMAND_HOLD, COMMAND_RESTORE } CommandKind;

typedef struct {
    char revision[WIRE_TOKEN], game[WIRE_TOKEN], vertex[WIRE_TOKEN];
    char fragment[WIRE_TOKEN], lake[WIRE_TOKEN], atlas[WIRE_TOKEN];
    float material[4];
} LoadCommand;

typedef struct {
    uint32_t ticks, op, x, y, pointer, expected;
    uint32_t paused; // 0 run, 1 pause, 2 keep the current mode.
    uint32_t capture;
} CallCommand;

// Private to the preview service. While held, only commands may change the game.
typedef struct {
    uint32_t held; // 0 or 1.
#ifdef REND_OTA
    uint64_t sequence; // Set the window title on release. Zero uses the revision.
#endif
} HoldCommand;

typedef struct {
    char revision[WIRE_TOKEN]; // Must be the active one.
    uint32_t paused;           // 0 or 1.
    uint32_t state[REND_STATE];
} RestoreCommand;

typedef struct {
    CommandKind kind;
    uint32_t id; // 0 when an invalid line had no readable id.
    union {
        LoadCommand load;
        CallCommand call;
        HoldCommand hold;
        RestoreCommand restore;
    };
} Command;

// WIRE_END covers both STOP and a closed pipe.
typedef enum { WIRE_IDLE, WIRE_COMMAND, WIRE_INVALID, WIRE_END } WireStatus;

bool wire_open(char *err);
void wire_close(void); // Also ends the watch, so call it before SDL_Quit.
WireStatus wire_read(Command *command, char *err); // Never blocks. Returns at most one command.

// SDL cannot wait on stdin, so a thread does and queues an SDL event to wake the main thread.
bool wire_watch(char *err); // Starts it. SDL must be initialized.
void wire_arm(void);        // Main thread, after WIRE_IDLE. Asks for one wake once stdin has more.
void wire_wake(void);       // Any thread. Wakes the main thread now.

// Each sends one flushed line and returns false once the reader is gone.
bool wire_ready(void);
// The results are separate because a frame redrawn after a pause request no longer carries them.
bool wire_frame(uint32_t id, const char *revision, bool paused, const uint32_t *frame,
                uint32_t activated, uint32_t command);
// The same line with id 0, plus the one device request that made the frame.
bool wire_input_frame(const char *revision, bool paused, const uint32_t *frame, uint32_t activated,
                      uint32_t command, const uint32_t input[WIRE_INPUT]);
bool wire_rejected(uint32_t id, const char *revision, const char *error);

#endif
