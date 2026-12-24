// Test double for the header emitted by Blood for a training library.
#include <stddef.h>
#include <stdint.h>

int32_t game_thread_enter(void);
void game_thread_leave(void);
int32_t game_last_trap_code(void);
uint32_t rend_world(uint32_t, const uint32_t *, size_t, uint32_t *, size_t, uint32_t *, size_t);
