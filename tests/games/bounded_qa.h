// A real window, private save directory and three ticks. Check the world before giving the player a key.
static NSUserDefaults *const preferences = nil;
static const bool qa_controls = false, qa_finished = false;
static const uint32_t stop_at = 3;
static uint32_t calls;
static void qa_start(void) { seed = 1; }
static void qa_events(void) {}
static void qa_hidden(void) {}
static void qa_input(uint32_t *k, uint32_t *x, uint32_t *y) {
    (void)x; (void)y;
    if (!calls && (!persistent || tape_hash(run, WORDS) != strtoul(getenv("EXPECTED_START"), NULL, 10))) exit(3);
    *k = calls == 1 ? 0 : REND_PRIMARY;
}
static void qa_ticked(uint32_t k, uint32_t x, uint32_t y) {
    (void)k; (void)x; (void)y;
    calls++;
}
static void qa_frame(IOSurfaceRef surface, uint32_t alpha, double work, double target) {
    (void)surface; (void)alpha; (void)work; (void)target;
    if (calls < stop_at) return;
    if (bag_flush()) exit(4);
    size_t length = 0;
    const uint32_t *bytes = tape_bytes(&recording, run, &length);
    if (!bytes || ![[NSData dataWithBytes:bytes length:length] writeToFile:@(getenv("RECORDING")) atomically:YES]) exit(5);
    exit(0);
}
