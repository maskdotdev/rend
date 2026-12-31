// Opens the pictures of a game's library on a thread of its own, for players without a browser. The policy in
// platform/pieces/src/library.blood says which ones, and the host carries what it says to its card. Neither is known here. The first group
// of calls belongs to this file and the second to the host. Except for library_read and the rooms, all of them are on one thread.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// `size` is the length of the file that library_packed in tools/export/projects/src/library_native.blood wrote. False if it is no such file.
bool library_open(size_t size);
const uint32_t *library_table(size_t *words);
// A card that is new. What was opened for the one before is dropped. `format` is the encoder's number for blocks or 0 for pixels.
void library_card(uint32_t format);
// Once for every picture on the screen, or for none. It sends to the card what fits into one picture. `drawn` says that one was shown since
// the last call, and `began` when the host began to upload other things for this one, or 0. True if another picture would show more.
bool library_fill(bool drawn, uint64_t began);
// For a host that hands its copies over after library_fill, whose time counts too.
void library_sent(void);
// The policy just learned what the next picture needs. What it asks for begins at once.
void library_settled(void);
// Whether nothing is on its way and the policy wanted nothing more, which it says after each picture.
bool library_resting(void);
// Waits for the strip that is being opened.
void library_close(void);

// Reads from that file. After library_open only the thread asks, so nothing holds more of the file than the picture it opens.
bool library_read(size_t at, size_t size, void *to);

// Memory for one strip, which the thread asks for and the host may give away once its last copy was made.
typedef struct { uint8_t *bytes; void *own; } LibraryRoom;
bool library_room(size_t size, LibraryRoom *room);
void library_leave(LibraryRoom room);

// Rows of one smaller copy, from `at` in a room to a place of a layer, all in texels. `row` is the bytes of one row, or of four in blocks.
typedef struct { size_t at, row, size; uint32_t level, x, y, layer, width, height; } LibraryCopy;
void library_copy(LibraryRoom room, const LibraryCopy *copy);

// Asks the policy in the game's module. `act` has eight words for LIBRARY_NEXT. After an error everything is 0.
typedef enum { LIBRARY_BUDGET, LIBRARY_NEXT, LIBRARY_DECODE, LIBRARY_ARRIVED, LIBRARY_FAILED } LibraryCall;
uint32_t library_ask(LibraryCall call, uint32_t a, uint32_t b, uint32_t act[8]);
uint64_t library_clock(void); // Nanoseconds.
// Once for each kind of trouble until the library is opened again. `damaged` is the fault of a picture or of the opener, and otherwise this
// computer has no memory or cannot read.
void library_say(const char *what, bool damaged);
