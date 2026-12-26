// What the course apps for iPhone and Android share. An app carries the computer's last digests, so it can say by itself
// whether this phone played the same game. The digests are carried on from tick to tick, so the last ones stand for all.
#pragma once
#include <inttypes.h>
#include <stdio.h>
#include <string.h>

int course(FILE *to, const char *module, const char *path, const char *art_path, uint32_t world_at);

/** Plays the course and returns its line of JSON, which the caller frees. `said` is what the line means to a person. */
static char *play_course(const char *path, const char *art, uint32_t world_at, char *said, size_t room) {
    char *text = NULL;
    size_t size = 0;
    FILE *to = open_memstream(&text, &size);
    snprintf(said, room, "There is no memory left to play the course.");
    if (!to) return NULL;
    const int status = course(to, "-", path, art, world_at);
    if (fclose(to) || !text) return text;
    unsigned ticks, frames;
    double tick, slowest, draw;
    const char *end = strstr(text, "\"ticks\":"), *why = strstr(text, "\"error\":\"");
    if (status || !end || sscanf(end, "\"ticks\":%u,\"frames\":%u,\"tickMs\":%lf,\"slowestMs\":%lf,\"drawMs\":%lf", &ticks, &frames, &tick, &slowest, &draw) != 5) {
        why = why ? why + 9 : "no reason given";
        snprintf(said, room, "It stopped. %.*s.", (int)strcspn(why, "\""), why);
    } else snprintf(said, room, "%s\n\nIt played %u ticks and drew %u pictures. A tick took %.1f \302\265s and a picture %.2f ms.",
        strstr(text, COURSE_LAST) ? "The same as on the computer in every tick." : "Not the same as on the computer.", ticks, frames, tick * 1000, draw);
    return text;
}
