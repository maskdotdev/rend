// What a world hears from a server and asks of it, for games with messages in the native Mac player. The calls and their rules are
// those of platform/export/messages.h. There is one session, so `state` means nothing here. Main thread only.
// A message waits until a tick of live play takes it. Only rend_advance brings it into the world, and the recording gets the same
// words. Replays, demos and practice take nothing from here and ask for nothing.
// pixels.m includes this file once, before it opens a run.
#pragma once

static uint32_t pending[(2 + TAPE_MESSAGE_WORDS) * TAPE_QUEUE], pending_words, pending_count;
static RendSend on_send;
static RendRest on_rest;
static RendTick on_tick;
static bool resting = true; // What was reported last.
#ifdef REND_PREVIEW
static bool preview_paused;
#endif

// The adapter of a page is no part of this player.
#define NOBODY(name) (@"Register " name @" to handle the game's requests, or play it with --target web.")

static bool is_resting(void) {
#ifdef REND_TYPED_PRACTICE
    if (practice) return true;
#endif
#ifdef REND_PREVIEW
    if (preview_paused) return true;
#endif
    return closed || display_link.paused || demo || watching || (flags & (WAITING | WON | LOST));
}

static void report_rest(void) {
    const bool now = is_resting();
    if (now == resting) return;
    resting = now;
    if (on_rest) on_rest(NULL, now);
}

void rend_on_rest(void *state, RendRest rest) {
    (void)state;
    resting = is_resting();
    on_rest = rest;
    if (rest) rest(NULL, resting);
}

void rend_on_send(void *state, RendSend send) { (void)state; on_send = send; }

void rend_on_tick(void *state, RendTick tick) { (void)state; on_tick = tick; }

uint32_t rend_room(void *state) { (void)state; return TAPE_QUEUE - pending_count; }

bool rend_deliver(void *state, uint32_t kind, const uint32_t *words, uint32_t count) {
    (void)state;
    if (closed) return false; // An alert can still run its own event loop.
    if (kind < 16) die(@"Use a message kind of 16 or more.");
    if (count > TAPE_MESSAGE_WORDS || (count && !words)) die(@"Check the message length against messages.words.");
    if (pending_count == TAPE_QUEUE) die(@"The message queue is full. Slow the sender or increase messages.queue.");
    pending[pending_words++] = kind;
    pending[pending_words++] = count;
    if (count) memcpy(pending + pending_words, words, count * sizeof *words);
    pending_words += count;
    pending_count++;
    return true;
}

#ifdef REND_SERVER
// The session's part of the history, after the batch. See engine/src/server.blood.
#ifndef REND_POSED // How many words engine/src/poses.blood has before it.
#define REND_POSED 0
#endif
#ifdef REND_KEYBOARD
enum { TURN = INBOX + TAPE_BATCH + REND_POSED + 2, ASKED, ASKS, KNOWN = ASKS + REND_ASKS }; // engine/src/keyboard.blood keeps two words before it.
#else
enum { TURN = INBOX + TAPE_BATCH + REND_POSED, ASKED, ASKS, KNOWN = ASKS + REND_ASKS };
#endif
_Static_assert(HISTORY == TURN + REND_SERVER, "wrong message buffers");
static RendAsked on_ask;
static uint32_t runs; // Each one numbers its requests anew.

void rend_on_ask(void *state, RendAsked asked) { (void)state; on_ask = asked; }

bool rend_answer(void *state, uint32_t of, uint32_t number, uint32_t kind, const uint32_t *words, uint32_t count) {
    if (closed || of != runs) return false;
    uint32_t message[TAPE_MESSAGE_WORDS] = {number};
    if (count >= TAPE_MESSAGE_WORDS || (count && !words)) die(@"Check the length of the answer against messages.words.");
    if (count) memcpy(message + 1, words, count * sizeof *words);
    return rend_deliver(state, kind, message, count + 1);
}

static void dispatch_asks(void) {
    const uint32_t end = ASKS + history[ASKED];
    for (uint32_t at = ASKS; at < end;) {
        const RendAsk ask = {
            .run = runs, .number = history[at + 1], .count = history[at] & INT32_MAX, .latest = history[at] >> 31, .words = history + at + 2,
        };
        if (!on_ask) die(NOBODY(@"rend_on_ask"));
        at += 2 + ask.count;
        on_ask(NULL, &ask);
    }
}
#endif

#ifdef REND_FACTS
static const uint32_t rows_of[REND_FACTS] = REND_ROWS, wide_of[REND_FACTS] = REND_WIDE;
static uint32_t wanted[REND_FACT_WORDS], totals[REND_FACTS];
static uint32_t told, fresh; // One bit for each, ever and since the last tick.
static bool known;           // Whether the world is the one that `turn` counts for.
static uint32_t turn, turn_before, facts_sent;

bool rend_fact(void *state, uint32_t fact, const uint32_t *words, uint32_t rows) {
    (void)state;
    if (closed) return false;
    if (fact >= REND_FACTS || rows == UINT32_MAX || (rows && !words)) die(@"Check the number of the fact against messages.facts.");
    if (!rows_of[fact] && rows != 1) die(@"A fact that is no list has one row.");
    uint32_t at = 0;
    for (uint32_t i = 0; i < fact; i++) at += (rows_of[i] ?: 1) * wide_of[i];
    if (rows) memcpy(wanted + at, words, MIN(rows, rows_of[fact] ?: 1) * wide_of[fact] * sizeof *words);
    totals[fact] = rows;
    told |= 1u << fact;
    fresh |= 1u << fact;
    return true;
}

// Blood compares what is wanted with the world itself and adds a message to the batch of `n` words. Another turn means another
// world, such as after a restart or a replay.
static uint32_t add_facts(uint32_t n) {
    facts_sent = 0;
    turn_before = history[TURN];
    const uint32_t send = known && turn_before == turn ? fresh : told;
    if (!send) return n;
    uint32_t to = KNOWN + REND_FACTS, from = 0;
    for (uint32_t i = 0; i < REND_FACTS; i++) {
        const uint32_t room = (rows_of[i] ?: 1) * wide_of[i];
        if (send >> i & 1) {
            memcpy(history + to + from, wanted + from, MIN((uint64_t)totals[i] * wide_of[i], room) * sizeof *history);
            history[KNOWN + i] = totals[i] + 1;
        }
        from += room;
    }
    history[ARRIVED] = n;
    facts_sent = rend_facts(run, WORLD, history, HISTORY);
    return n + facts_sent;
}
#endif

// Before a run opens. What waits belongs to whoever sent it and stays.
static void messages_open(void) {
    history[ARRIVED] = 0;
#ifdef REND_SERVER
    runs++;
#endif
#ifdef REND_FACTS
    known = false;
#endif
}

// What a tick of live play gets. A tick that waits for a press leaves it here for the next one.
static uint32_t messages_take(uint32_t keys) {
    if (on_tick && !is_resting()) on_tick(NULL);
    if (pending_words) memcpy(history + INBOX, pending, pending_words * sizeof *pending);
    uint32_t n = pending_words;
#ifdef REND_FACTS
#ifdef REND_KEYBOARD
    const bool fresh = board[BOARD_FRESH] != 0;
#else
    enum { fresh = 0 };
#endif
    // A run that is over takes nothing, and one that waits goes on only with a new press.
    if (!(flags & (WON | LOST)) && (!(flags & WAITING) || (keys & ~(out[HELD] | REND_POINT | REND_BLUR)) || fresh)) n = add_facts(n);
#else
    (void)keys;
#endif
    return history[ARRIVED] = n;
}

// The world refused the tick. Its server part says so where it lost a request.
static void messages_refused(void) {
#ifdef REND_SERVER
    if (history[ASKED] == UINT32_MAX) die(@"World asked for more in one tick than messages.requests allows.");
    if (history[ASKED] == UINT32_MAX - 1) die(@"World asked for something with more words than messages.words allows.");
#endif
}

// The tick took everything and is recorded. The queue is empty before anybody hears of a request, so an answer can wait in it.
static void messages_taken(void) {
    pending_words = pending_count = 0;
#ifdef REND_FACTS
    known = true;
    turn = turn_before + (facts_sent != 0);
    fresh = 0;
#endif
    report_rest();
    if (history[SENT]) {
        if (!on_send) die(NOBODY(@"rend_on_send"));
        on_send(NULL, history + OUTBOX, history[SENT]);
    }
#ifdef REND_SERVER
    dispatch_asks();
#endif
}
