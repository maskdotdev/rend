// Shows the painted pieces of a game in the portable player: threads paint what the desk in the game's module asks for, and
// their rows go to the renderer's card. It takes the part of createPieces in platform/web/pictures.mjs and of pixel_pieces.m.
// Every call belongs to the thread with the OpenGL context.
#pragma once
#include "../portable/session.h"
#include "quads.h"

typedef struct Pieces Pieces;
// `folder` ends in a slash and has pieces.bin. `world` counts elements, as every call of a session does.
Pieces *pieces_open(Game *game, Slice world, const char *folder, char *error);
// A renderer that is new, also after a lost context.
bool pieces_show(Pieces *p, Quads *quads, char *error);
// Puts the places on the card into a list that the game just finished.
bool pieces_settle(Pieces *p, Slice list, char *error);
#ifdef REND_PIECES_COVERS
// Takes out of that list what only stands in for pieces and what nobody would see on a framebuffer of this size. Call it for every
// picture, with the size that it is drawn in.
bool pieces_cover(Pieces *p, Slice list, int width, int height, char *error);
#endif
// Sends to the card what fits into one picture. `drawn` says that a picture was shown since the last call, so that the time between
// two of them says how fast this device is. True if another picture would show more. Only an error fills `error`.
bool pieces_fill(Pieces *p, bool drawn, char *error);
void pieces_told(Pieces *p, uint32_t counts[3], char *error); // how many in view are empty, unfinished and on the card
void pieces_close(Pieces *p);
#ifdef REND_PIECES_WATCHED // For tests: nothing is being painted or on its way to the card.
bool pieces_idle(const Pieces *p);
#endif
