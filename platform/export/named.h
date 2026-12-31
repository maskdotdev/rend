// Shows the pictures of a game's library in the portable player. A thread opens what the policy in the game's module asks for, and
// their rows go to the renderer's card. It takes the part of createLibrary in platform/web/pictures.mjs and of pixel_named.m.
// Every call belongs to the thread with the OpenGL context. There is one library.
#pragma once
#include "../portable/session.h"
#include "quads.h"

// `folder` ends in a slash and has library.bin. `world` counts elements, as every call of a session does.
bool named_open(Game *game, Slice world, const char *folder, char *error);
// A renderer that is new, also after a lost context.
bool named_show(Quads *quads, char *error);
// Puts the places on the card into a list that the game just finished, for a screen of this many pixels.
bool named_settle(Slice list, uint32_t width, uint32_t height, char *error);
// Sends to the card what fits into one picture. `drawn` and `began` are those of library_fill. True if another picture would show more.
bool named_fill(bool drawn, uint64_t began, char *error);
void named_told(uint32_t counts[3], char *error); // how many in view are missing, less sharp than they should be, and how many are on the card
void named_close(void);
