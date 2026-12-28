// Stream one Blood-packed page at a time. Only the player thread owns GL,
// VM views and recorded arrivals. The loader owns its file and Blood decoder.
#pragma once
#include "quads.h"

typedef struct Pictures Pictures;
Pictures *pictures_open(const char *folder, Quads *renderer, char *error);
void pictures_resize(Pictures *s, int w, int h, int pressure);
void pictures_close(Pictures *s);
void pictures_follow(Pictures *s, const uint32_t *wanted);
bool pictures_upload(Pictures *s, char *error);
uint32_t pictures_arrivals(Pictures *s, const uint32_t *wanted, uint32_t *inbox);
// A negative result is an impossible arrival. Zero means to hold the cursor.
int pictures_ready(Pictures *s, const uint32_t *wanted, const uint32_t *batch, uint32_t n);
