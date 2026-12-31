// The way of a game in the native Mac player to its room. Everything that has to be decided is in the game's library, in
// packages/rooms/app and platform/net/apple/room. This asks at the door, keeps the time while nobody looks and passes the words on.
// Its other half in a page is platform/web/transport.mjs. Main thread only.
// pixels.m includes this file once, after the queue of messages. Only an app whose game has a room is built with it.
#pragma once

enum { ROOM_FINE = 1, ROOM_FETCH = 2, ROOM_STAYS = 4, NEWS = 16 }; // What the library answers, and the kind of its message.
static uint64_t room;
static NSURL *room_door; // From --room. Nothing in an app says yet where its room is.
static id<NSObject> room_awake;

static void room_does(uint32_t answer);

// Whoever sends the player on to another address could have the ticket sent unencrypted from there.
@interface RoomDoor : NSObject <NSURLSessionTaskDelegate>
@end
@implementation RoomDoor
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response
        newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))go {
    (void)session; (void)task; (void)response; (void)request;
    go(nil);
}
@end

// Only a whole invitation counts. For anything else the library asks again, a little later each time. The door hears the same
// as from its own page, so whoever keeps it needs no second rule for apps.
static void room_fetch(void) {
    if (!room_door) {
        NSLog(@"%s: No door was named, so nobody can let this player in. Start the game with --room ADDRESS.", REND_NAME);
        return;
    }
    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:room_door cachePolicy:NSURLRequestReloadIgnoringLocalCacheData timeoutInterval:10];
    request.HTTPMethod = @"POST";
    NSURLComponents *origin = [NSURLComponents new];
    origin.scheme = room_door.scheme;
    origin.host = room_door.host;
    origin.port = room_door.port;
    [request setValue:origin.string forHTTPHeaderField:@"Origin"];
    NSURLSessionDataTask *task = [NSURLSession.sharedSession dataTaskWithRequest:request completionHandler:^(NSData *said, NSURLResponse *response, NSError *error) {
        const long status = error ? 0 : ((NSHTTPURLResponse *)response).statusCode;
        if (status != 200) NSLog(@"%s: The door answered %ld %@", REND_NAME, status, error.localizedDescription ?: @"");
        else dispatch_async(dispatch_get_main_queue(), ^{ if (!closed) room_does(rend_room_door(room, said.bytes, said.length)); });
    }];
    task.delegate = [RoomDoor new];
    [task resume];
}

static void room_does(uint32_t answer) {
    if (!(answer & ROOM_FINE)) die(@"The way to the room broke.");
    // The system slows a hidden app down until the room takes its player for gone. The computer itself may still go to sleep.
    if (answer & ROOM_STAYS && !room_awake)
        room_awake = [NSProcessInfo.processInfo beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep reason:@"The player is in a room."];
    else if (!(answer & ROOM_STAYS) && room_awake) {
        [NSProcessInfo.processInfo endActivity:room_awake];
        room_awake = nil;
    }
    if (answer & ROOM_FETCH) room_fetch();
}

static void room_step(void *state) {
    static uint32_t news[TAPE_MESSAGE_WORDS];
    const uint32_t count = rend_room_step(room, news, TAPE_MESSAGE_WORDS);
    if (!count) die(@"The way to the room broke.");
    if (count > 1) rend_deliver(state, NEWS, news, count - 1);
}

static void room_said(void *state, const uint32_t *words, uint32_t count) {
    (void)state;
    room_does(rend_room_said(room, words, count));
}

// The system repeats this also behind other windows, and a moment after it wakes up.
static void room_start(void) {
    static dispatch_source_t rest;
    room = rend_room_open();
    if (!room) die(@"The system gives this game no way to its room.");
    rend_on_tick(NULL, room_step);
    rend_on_send(NULL, room_said);
    rest = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
    dispatch_source_set_timer(rest, DISPATCH_TIME_NOW, NSEC_PER_SEC / 4, NSEC_PER_SEC / 50);
    dispatch_source_set_event_handler(rest, ^{ if (!closed) room_does(rend_room_rest(room)); });
    dispatch_resume(rest);
}

static bool room_named(const char *address) {
    if (!rend_room_asks((const uint8_t *)address, strlen(address))) return false;
    room_door = [NSURL URLWithString:@(address)];
    return room_door != nil;
}
