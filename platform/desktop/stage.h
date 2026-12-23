#ifndef REND_STAGE_H
#define REND_STAGE_H
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include <SDL3/SDL.h>
#define REND_WORDS 12328u
#define REND_STATE 32u
#define REND_ERROR 512
#define REND_PATH 512
// All one-based counts/word offsets match docs/preview-protocol.md. Paths are UTF8 relative to working directory.
typedef struct {
    char vertex[REND_PATH], fragment[REND_PATH], lake[REND_PATH], atlas[REND_PATH];
    float material[4];
} Assets;
typedef struct Renderer Renderer;
Renderer *renderer_create(char *err);
bool renderer_prepare(Renderer *renderer, const Assets *assets, char *err); // stages only changed parts
void renderer_preview(Renderer *renderer); // draws use the staged revision until commit or abort
void renderer_commit(Renderer *renderer);  // makes staged active and frees what it replaced
void renderer_abort(Renderer *renderer);   // drops staged, active draws exactly as before
// Render to the drawable framebuffer. host swaps after draw. If png is non-null save actual framebuffer before swap.
bool renderer_draw(Renderer *renderer, const uint32_t *frame, int width, int height, const char *png, char *err);
void renderer_destroy(Renderer *renderer);
typedef struct Game Game;
Game *game_load(const char *path, char *err); // native cdylib, on the main thread
void game_destroy(Game *game);
bool game_frame(Game *game, const uint32_t *input, uint32_t *output, char *err); // validates result incl frame packets
uint32_t frame_hash(const uint32_t *frame);
#endif
