// Compare the two exported Blood ABIs through their generated header.
// Deliberately include stale ticks, wrong pointers and damaged checkpoints.
#include "game.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

enum { State = 32, Header = 40, Words = 12328 };
static uint32_t request[Header] = {2}, drawn[Words], step[Header + 1];

static void compare(uint32_t code) {
    memset(step, 0xa5, sizeof step);
    assert(rend_frame(request, Header, drawn, Words) == code);
    assert(rend_step(request, Header, step, Header) == code);
    assert(step[Header] == 0xa5a5a5a5);
    if (code != 1) {
        for (unsigned i = 0; i < Header; ++i) assert(step[i] == 0xa5a5a5a5);
        return;
    }
    assert(drawn[State] >= 1 && drawn[State] <= 1024 && step[State] == 0);
    drawn[State] = 0;
    assert(memcmp(step, drawn, Header * sizeof(uint32_t)) == 0);
    memcpy(request + 8, step, State * sizeof(uint32_t));
    request[7] ^= step[35];
}

int main(void) {
    (void)blood_thread_enter();
    // Repeatedly play a tune. Interrupt holds with a stale release, a panel,
    // a second contact, a pause or a suspension, then resume at the same tick.
    static const uint32_t centers[] = {345, 615, 615, 345, 615, 906, 838, 838};
    for (unsigned i = 0; i < 4096; ++i) {
        unsigned spot = i % 8;
        request[1] = i % 9;
        request[2] = 1;
        request[3] = centers[spot];
        request[4] = spot < 5 ? 290 : 48;
        request[5] = i + 1;
        request[6] = request[9];
        compare(1);
        request[1] = 0;
        request[2] = 2;
        request[6] = request[9] + 1;
        compare(5);
        request[6] = request[9];
        request[39] = 1;
        compare(4);
        request[39] = 0;
        if (i % 17 == 9) {
            request[2] = 6;
            compare(1);
            request[2] = 7;
            compare(1);
        }
        request[2] = 2;
        request[5] = i + 2;
        compare(1);
        request[5] = i + 1;
        compare(1);
    }
    assert(rend_step(request, Header, step, Header - 1) == 2);
    assert(rend_step(request, Header, step, Header + 1) == 2);
    blood_thread_leave();
    puts("ok: native rend_step matches rend_frame across 4096 contacts and rejected calls");
    return 0;
}
