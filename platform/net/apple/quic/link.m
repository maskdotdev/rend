// One line of a player over Apple's Network framework: a QUIC connection, or a WebSocket where UDP does not get through. It
// carries bytes and knows no rule about them.
//
// The framework calls back on a queue of its own. What comes waits here until the program takes it, and whoever rests is
// woken by it.
#import <CommonCrypto/CommonDigest.h>
#import <Foundation/Foundation.h>
#import <Network/Network.h>
#import <Security/Security.h>
#include <os/lock.h>
#include <sys/event.h>
#include <time.h>
#include <unistd.h>

enum { CALLING, OPEN, OVER };
enum { CHANNELS = 16, PIECE = 65536, LOOSE_KEPT = 256, WHOLE_KEPT = 64, LONGEST = 4096 + 1, HASH = CC_SHA256_DIGEST_LENGTH };
/// The first message of a call takes two packets. If the first of them gets lost, the system repeats it in a packet of
/// 1,038 bytes, which every server has to throw away (RFC 9000, 14.1), and the call never comes to anything. So another
/// call begins beside one that nobody has answered in this time, and the first to be answered stays.
enum { TRIES = 4, PATIENCE = 500 }; // milliseconds
#define LOOSE UINT64_MAX
#define WHOLE (UINT64_MAX - 1) // a message of a WebSocket. Its first byte is the channel

/// Goes on while the computer sleeps.
static uint64_t moment(void) { return clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW); }

@interface RendPiece : NSObject {
@public
    NSData *bytes;
    uint64_t from, came;
    dispatch_block_t next; // asks the stream for more, once this is out of the way
}
@end
@implementation RendPiece
@end

@interface RendCall : NSObject {
@public
    os_unfair_lock lock;
    dispatch_queue_t queue;
    NSMutableArray<nw_connection_group_t> *tries; // calls that nobody has answered yet
    nw_connection_group_t group; // the one that was answered
    nw_connection_t streams[CHANNELS], flow; // the flow takes the datagrams
    nw_connection_t web; // a WebSocket, which takes the place of all these
    NSMutableArray<nw_connection_t> *heard;
    NSMutableArray<RendPiece *> *pieces;
    int stage, wake, loose;
    size_t sending; // bytes of a WebSocket that the system has not taken yet, or 1 while a datagram has not left
    BOOL left;
    uint64_t streams_heard;
}
@end

@implementation RendCall

/// With the lock held.
- (void)wake {
    if (left) return;
    struct kevent64_s now;
    EV_SET64(&now, 1, EVFILT_USER, 0, NOTE_TRIGGER, 0, 0, 0, 0);
    kevent64(wake, &now, 1, NULL, 0, 0, NULL);
}

- (void)become:(int)now {
    os_unfair_lock_lock(&lock);
    // What is over stays over, whatever the framework still tells.
    if (stage != OVER && stage != now) { stage = now; [self wake]; }
    os_unfair_lock_unlock(&lock);
}

- (void)keep:(dispatch_data_t)data from:(uint64_t)from next:(dispatch_block_t)next {
    if (!data || !dispatch_data_get_size(data)) return;
    RendPiece *piece = [RendPiece new];
    piece->bytes = (NSData *)data;
    piece->from = from;
    piece->came = moment();
    piece->next = next;
    os_unfair_lock_lock(&lock);
    if (from == LOOSE && ++loose > LOOSE_KEPT) {
        // The program does not listen. Only the newest of what may get lost is worth keeping.
        NSUInteger old = [pieces indexOfObjectPassingTest:^BOOL(RendPiece *p, NSUInteger i, BOOL *stop) { (void)i; (void)stop; return p->from == LOOSE; }];
        [pieces removeObjectAtIndex:old];
        loose--;
    }
    [pieces addObject:piece];
    [self wake];
    os_unfair_lock_unlock(&lock);
}

/// Reads on only after the program has taken what came before, so the server can never fill the memory.
- (void)read:(nw_connection_t)stream from:(uint64_t)from {
    __weak RendCall *weak = self;
    nw_connection_receive(stream, 1, PIECE, ^(dispatch_data_t data, nw_content_context_t context, bool complete, nw_error_t error) {
        (void)context;
        RendCall *call = weak;
        BOOL more = !complete && !error;
        BOOL some = data && dispatch_data_get_size(data);
        [call keep:data from:from next:more ? ^{ [weak read:stream from:from]; } : nil];
        if (more && !some) [call read:stream from:from];
    });
}

/// Takes the messages of a WebSocket. A few may wait here, and only then does the server have to.
- (void)listen {
    __weak RendCall *weak = self;
    nw_connection_receive_message(web, ^(dispatch_data_t data, nw_content_context_t context, bool complete, nw_error_t error) {
        RendCall *call = weak;
        if (!call) return;
        nw_protocol_metadata_t about = context ? nw_content_context_copy_protocol_metadata(context, nw_protocol_copy_ws_definition()) : nil;
        nw_ws_opcode_t kind = about ? nw_ws_metadata_get_opcode(about) : nw_ws_opcode_invalid;
        // The framework has answered a ping before it shows it.
        if (!error && (kind == nw_ws_opcode_ping || kind == nw_ws_opcode_pong)) { [call listen]; return; }
        if (error || !complete || kind != nw_ws_opcode_binary || !data || !dispatch_data_get_size(data)) { [call become:OVER]; return; }
        os_unfair_lock_lock(&call->lock);
        BOOL full = call->pieces.count >= WHOLE_KEPT - 1;
        os_unfair_lock_unlock(&call->lock);
        [call keep:data from:WHOLE next:full ? ^{ [weak listen]; } : nil];
        if (!full) [call listen];
    });
}

/// This call was answered. The others are no longer needed.
- (void)choose:(nw_connection_group_t)answered {
    if (group || ![tries containsObject:answered]) return;
    group = answered;
    for (nw_connection_group_t other in tries) if (other != answered) nw_connection_group_cancel(other);
    [tries removeAllObjects];
    [self become:OPEN];
}

/// Whether this call is the one that counts. The first of them to be answered is. What a later one still brings belongs to
/// a line that the server is about to lose, and its bytes would end up in the middle of those of this one.
- (BOOL)counts:(nw_connection_group_t)answered {
    [self choose:answered];
    return group == answered;
}

- (void)accept:(nw_connection_t)stream of:(nw_connection_group_t)answered {
    if (![self counts:answered]) { nw_connection_cancel(stream); return; }
    uint64_t from = streams_heard++;
    [heard addObject:stream];
    nw_connection_set_queue(stream, queue);
    nw_connection_start(stream);
    [self read:stream from:from];
}

- (void)drift:(dispatch_data_t)data of:(nw_connection_group_t)answered {
    if ([self counts:answered]) [self keep:data from:LOOSE next:nil];
}

/// One more stream, or the flow of the datagrams. Only a copy of the connection's own options leads to the same connection.
- (nw_connection_t)more:(BOOL)datagrams {
    nw_parameters_t parameters = nw_connection_group_copy_parameters(group);
    nw_protocol_options_t options = nw_protocol_stack_copy_transport_protocol(nw_parameters_copy_default_protocol_stack(parameters));
    nw_quic_set_stream_is_datagram(options, datagrams);
    if (!datagrams) nw_quic_set_stream_is_unidirectional(options, true);
    nw_connection_t stream = nw_connection_group_extract_connection(group, NULL, options);
    if (!stream) { [self become:OVER]; return nil; }
    __weak RendCall *weak = self;
    nw_connection_set_queue(stream, queue);
    nw_connection_set_state_changed_handler(stream, ^(nw_connection_state_t state, nw_error_t error) {
        (void)error;
        if (state == nw_connection_state_failed) [weak become:OVER];
    });
    nw_connection_start(stream);
    return stream;
}

- (void)judge:(sec_trust_t)shown name:(NSString *)name pins:(NSData *)pins done:(sec_protocol_verify_complete_t)done {
    SecTrustRef trust = sec_trust_copy_ref(shown);
    __weak RendCall *weak = self;
    void (^say)(bool) = ^(bool good) {
        // Beside a call that counts already, another one has no say.
        RendCall *call = weak;
        if (!good && call && !call->group) [call become:OVER];
        done(good);
    };
    if (pins.length) {
        NSArray *chain = CFBridgingRelease(SecTrustCopyCertificateChain(trust));
        unsigned char hash[HASH] = {0};
        if (chain.count) {
            NSData *first = CFBridgingRelease(SecCertificateCopyData((__bridge SecCertificateRef)chain[0]));
            CC_SHA256(first.bytes, (CC_LONG)first.length, hash);
        }
        BOOL known = NO;
        for (NSUInteger at = 0; at < pins.length; at += HASH) known |= !memcmp(hash, (const char *)pins.bytes + at, HASH);
        say(chain.count && known);
    } else {
        SecPolicyRef policy = SecPolicyCreateSSL(true, (__bridge CFStringRef)name);
        OSStatus set = SecTrustSetPolicies(trust, policy);
        CFRelease(policy);
        if (set != errSecSuccess || SecTrustEvaluateAsyncWithError(trust, queue, ^(SecTrustRef judged, bool good, CFErrorRef error) { (void)judged; (void)error; say(good); }) != errSecSuccess) say(false);
    }
    CFRelease(trust);
}

/// Whom to believe, for both kinds of line.
- (void)guard:(sec_protocol_options_t)security name:(NSString *)name pins:(NSData *)pins {
    __weak RendCall *weak = self;
    sec_protocol_options_set_tls_server_name(security, name.UTF8String);
    sec_protocol_options_set_verify_block(security, ^(sec_protocol_metadata_t metadata, sec_trust_t trust, sec_protocol_verify_complete_t done) {
        (void)metadata;
        RendCall *call = weak;
        if (call) [call judge:trust name:name pins:pins done:done]; else done(false);
    }, queue);
}

- (nw_parameters_t)parameters:(NSString *)name protocol:(NSString *)protocol pins:(NSData *)pins {
    nw_parameters_t parameters = nw_parameters_create_quic(^(nw_protocol_options_t options) {
        nw_quic_add_tls_application_protocol(options, protocol.UTF8String);
        // The connection itself carries the datagrams, and streams are opened beside them. The other numbers are those of
        // `transport` in air.blood. The framework wants all of them if it gets one.
        nw_quic_set_stream_is_datagram(options, true);
        nw_quic_set_max_datagram_frame_size(options, 2048);
        nw_quic_set_idle_timeout(options, 10000);
        nw_quic_set_initial_max_streams_bidirectional(options, 0);
        nw_quic_set_initial_max_streams_unidirectional(options, 8);
        nw_quic_set_initial_max_stream_data_unidirectional(options, PIECE);
        nw_quic_set_initial_max_stream_data_bidirectional_local(options, PIECE);
        nw_quic_set_initial_max_stream_data_bidirectional_remote(options, PIECE);
        nw_quic_set_initial_max_data(options, PIECE * 4);
        [self guard:nw_quic_copy_sec_protocol_options(options) name:name pins:pins];
    });
    nw_parameters_set_service_class(parameters, nw_service_class_responsive_data);
    return parameters;
}

/// `fresh` makes parameters of their own for every try. The system takes two calls with the same for one.
- (BOOL)try:(nw_endpoint_t)to with:(nw_parameters_t (^)(void))fresh left:(int)more {
    nw_connection_group_t one = nw_connection_group_create(nw_group_descriptor_create_multiplex(to), fresh());
    if (!one) return NO;
    __weak RendCall *weak = self;
    __weak nw_connection_group_t this = one;
    nw_connection_group_set_queue(one, queue);
    nw_connection_group_set_new_connection_handler(one, ^(nw_connection_t stream) { [weak accept:stream of:this]; });
    nw_connection_group_set_receive_handler(one, PIECE, true, ^(dispatch_data_t data, nw_content_context_t context, bool complete) {
        (void)context;
        if (complete) [weak drift:data of:this];
    });
    nw_connection_group_set_state_changed_handler(one, ^(nw_connection_group_state_t state, nw_error_t error) {
        (void)error;
        RendCall *call = weak;
        if (!call) return;
        if (state == nw_connection_group_state_ready) [call choose:this];
        // One that had to make room for another says so too, and that is no end.
        BOOL counts = call->group ? call->group == this : [call->tries containsObject:this];
        if (counts && (state == nw_connection_group_state_failed || state == nw_connection_group_state_cancelled)) [call become:OVER];
    });
    [tries addObject:one];
    nw_connection_group_start(one);
    if (more) dispatch_after(dispatch_time(DISPATCH_TIME_NOW, PATIENCE * NSEC_PER_MSEC), queue, ^{
        RendCall *call = weak;
        if (call && !call->group && !call->left) [call try:to with:fresh left:more - 1];
    });
    return YES;
}

- (BOOL)begin {
    lock = OS_UNFAIR_LOCK_INIT;
    wake = kqueue();
    if (wake < 0) return NO;
    struct kevent64_s bell;
    EV_SET64(&bell, 1, EVFILT_USER, EV_ADD | EV_CLEAR, 0, 0, 0, 0, 0);
    kevent64(wake, &bell, 1, NULL, 0, 0, NULL);
    queue = dispatch_queue_create("rend.net", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
    pieces = [NSMutableArray new];
    heard = [NSMutableArray new];
    tries = [NSMutableArray new];
    return YES;
}

- (BOOL)call:(const char *)host port:(uint16_t)port name:(NSString *)name protocol:(NSString *)protocol pins:(NSData *)pins {
    __weak RendCall *weak = self;
    nw_endpoint_t to = nw_endpoint_create_host(host, [NSString stringWithFormat:@"%u", port].UTF8String);
    return [self try:to with:^{ return [weak parameters:name protocol:protocol pins:pins]; } left:TRIES - 1];
}

- (BOOL)web:(const char *)host port:(uint16_t)port path:(const char *)path name:(NSString *)name sealed:(BOOL)sealed pins:(NSData *)pins {
    NSString *there = [NSString stringWithFormat:strchr(host, ':') ? @"%@://[%s]:%u%s" : @"%@://%s:%u%s", sealed ? @"wss" : @"ws", host, port, path];
    nw_parameters_configure_protocol_block_t tls = NW_PARAMETERS_DISABLE_PROTOCOL;
    if (sealed) tls = ^(nw_protocol_options_t options) { [self guard:nw_tls_copy_sec_protocol_options(options) name:name pins:pins]; };
    nw_parameters_t parameters = nw_parameters_create_secure_tcp(tls, ^(nw_protocol_options_t options) { nw_tcp_options_set_no_delay(options, true); });
    nw_parameters_set_service_class(parameters, nw_service_class_responsive_data);
    nw_protocol_options_t options = nw_ws_create_options(nw_ws_version_13);
    nw_ws_options_set_auto_reply_ping(options, true);
    nw_ws_options_set_maximum_message_size(options, LONGEST);
    // The request would name the address. Whoever stands in front of several servers needs the name.
    NSString *site = port == (sealed ? 443 : 80) ? name : [NSString stringWithFormat:@"%@:%u", name, port];
    if (name.length) nw_ws_options_add_additional_header(options, "Host", site.UTF8String);
    nw_protocol_stack_prepend_application_protocol(nw_parameters_copy_default_protocol_stack(parameters), options);
    nw_endpoint_t to = nw_endpoint_create_url(there.UTF8String);
    if (!to || !(web = nw_connection_create(to, parameters))) return NO;
    __weak RendCall *weak = self;
    nw_connection_set_queue(web, queue);
    nw_connection_set_state_changed_handler(web, ^(nw_connection_state_t state, nw_error_t error) {
        (void)error;
        if (state == nw_connection_state_ready) { [weak become:OPEN]; [weak listen]; }
        // One that waits was refused. The framework would try again when the network changes, but when to call is a rule.
        if (state == nw_connection_state_waiting || state == nw_connection_state_failed) [weak become:OVER];
    });
    nw_connection_start(web);
    return YES;
}

/// Puts a whole message into the WebSocket, behind the byte that names its channel.
- (void)send:(NSData *)message {
    nw_content_context_t context = nw_content_context_create("message");
    nw_content_context_set_metadata_for_protocol(context, nw_ws_create_metadata(nw_ws_opcode_binary));
    dispatch_data_t data = dispatch_data_create(message.bytes, message.length, NULL, DISPATCH_DATA_DESTRUCTOR_DEFAULT);
    __weak RendCall *weak = self;
    nw_connection_send(web, data, context, true, ^(nw_error_t error) {
        RendCall *call = weak;
        if (!call) return;
        if (error) [call become:OVER];
        os_unfair_lock_lock(&call->lock);
        call->sending -= message.length;
        os_unfair_lock_unlock(&call->lock);
    });
}

/// How many bytes of a WebSocket the server has not confirmed yet.
- (uint64_t)waits {
    os_unfair_lock_lock(&lock);
    uint64_t here = sending;
    os_unfair_lock_unlock(&lock);
    nw_protocol_metadata_t tcp = nw_connection_copy_protocol_metadata(web, nw_protocol_copy_tcp_definition());
    // What it calls available are the bytes that nobody has confirmed, as its header says.
    return here + (tcp ? nw_tcp_get_available_send_buffer(tcp) : 0);
}
@end

static RendCall *call_of(uint64_t call) { return (__bridge RendCall *)(void *)call; }

static uint64_t begun(size_t pins_size, BOOL (^dial)(RendCall *)) {
    if (pins_size % HASH) return 0;
    RendCall *call = [RendCall new];
    if (![call begin]) return 0;
    if (dial(call)) return (uint64_t)CFBridgingRetain(call);
    close(call->wake);
    return 0;
}

uint64_t rend_quic_open(const char *host, uint16_t port, const char *name, const char *protocol, const uint8_t *pins, size_t pins_size);
uint64_t rend_quic_web(const char *host, uint16_t port, const char *path, const char *name, bool sealed, const uint8_t *pins, size_t pins_size);
void rend_quic_close(uint64_t call);
void rend_quic_rest(uint64_t call, uint64_t ns);
uint32_t rend_quic_state(uint64_t call);
int64_t rend_quic_take(uint64_t call, uint8_t *out, size_t room, uint64_t *from, uint64_t *age);
void rend_quic_say(uint64_t call, uint8_t channel, const uint8_t *bytes, size_t size);
bool rend_quic_loose(uint64_t call, const uint8_t *bytes, size_t size);
uint64_t rend_quic_waits(uint64_t call);
void rend_quic_hash(const uint8_t *bytes, size_t size, uint8_t *out, size_t room);
uint64_t rend_quic_now(void);

uint64_t rend_quic_open(const char *host, uint16_t port, const char *name, const char *protocol, const uint8_t *pins, size_t pins_size) {
    @autoreleasepool {
        return begun(pins_size, ^BOOL(RendCall *call) { return [call call:host port:port name:@(name) protocol:@(protocol) pins:[NSData dataWithBytes:pins length:pins_size]]; });
    }
}

uint64_t rend_quic_web(const char *host, uint16_t port, const char *path, const char *name, bool sealed, const uint8_t *pins, size_t pins_size) {
    @autoreleasepool {
        return begun(pins_size, ^BOOL(RendCall *call) { return [call web:host port:port path:path name:@(name) sealed:sealed pins:[NSData dataWithBytes:pins length:pins_size]]; });
    }
}

void rend_quic_close(uint64_t number) {
    @autoreleasepool {
        RendCall *call = CFBridgingRelease((void *)number);
        os_unfair_lock_lock(&call->lock);
        call->stage = OVER;
        call->left = YES;
        close(call->wake);
        os_unfair_lock_unlock(&call->lock);
        // Everything that touches the framework happens on its queue, also the end.
        dispatch_async(call->queue, ^{
            for (int i = 0; i < CHANNELS; i++) if (call->streams[i]) nw_connection_cancel(call->streams[i]);
            if (call->flow) nw_connection_cancel(call->flow);
            if (call->web) nw_connection_cancel(call->web);
            for (nw_connection_t stream in call->heard) nw_connection_cancel(stream);
            for (nw_connection_group_t one in call->tries) nw_connection_group_cancel(one);
            if (call->group) nw_connection_group_cancel(call->group);
        });
    }
}

/// Rests until something happens, or for so many nanoseconds. Without a call nothing can happen.
void rend_quic_rest(uint64_t call, uint64_t ns) {
    struct timespec most = {(time_t)(ns / NSEC_PER_SEC), (long)(ns % NSEC_PER_SEC)};
    struct kevent64_s rung;
    if (call) kevent64(call_of(call)->wake, NULL, 0, &rung, 1, 0, &most);
    else nanosleep(&most, NULL);
}

uint32_t rend_quic_state(uint64_t number) {
    RendCall *call = call_of(number);
    os_unfair_lock_lock(&call->lock);
    uint32_t state = (uint32_t)call->stage;
    os_unfair_lock_unlock(&call->lock);
    return state;
}

int64_t rend_quic_take(uint64_t number, uint8_t *out, size_t room, uint64_t *from, uint64_t *age) {
    @autoreleasepool {
        RendCall *call = call_of(number);
        RendPiece *piece;
        os_unfair_lock_lock(&call->lock);
        piece = call->pieces.firstObject;
        if (piece && piece->bytes.length <= room) {
            [call->pieces removeObjectAtIndex:0];
            if (piece->from == LOOSE) call->loose--;
        } else piece = nil;
        os_unfair_lock_unlock(&call->lock);
        if (!piece) return -1;
        [piece->bytes getBytes:out length:room];
        *from = piece->from;
        *age = moment() - piece->came;
        if (piece->next) dispatch_async(call->queue, piece->next);
        return (int64_t)piece->bytes.length;
    }
}

void rend_quic_say(uint64_t number, uint8_t channel, const uint8_t *bytes, size_t size) {
    @autoreleasepool {
        RendCall *call = call_of(number);
        if (call->web) {
            NSMutableData *message = [NSMutableData dataWithBytes:&channel length:1];
            [message appendBytes:bytes length:size];
            os_unfair_lock_lock(&call->lock);
            call->sending += message.length;
            os_unfair_lock_unlock(&call->lock);
            dispatch_async(call->queue, ^{ [call send:message]; });
            return;
        }
        if (channel >= CHANNELS || !size) return;
        dispatch_data_t data = dispatch_data_create(bytes, size, NULL, DISPATCH_DATA_DESTRUCTOR_DEFAULT);
        dispatch_async(call->queue, ^{
            nw_connection_t stream = call->streams[channel];
            if (!stream) stream = call->streams[channel] = [call more:NO];
            if (!stream) return;
            nw_connection_send(stream, data, NW_CONNECTION_DEFAULT_STREAM_CONTEXT, false, ^(nw_error_t error) { if (error) [call become:OVER]; });
        });
    }
}

bool rend_quic_loose(uint64_t number, const uint8_t *bytes, size_t size) {
    @autoreleasepool {
        RendCall *call = call_of(number);
        os_unfair_lock_lock(&call->lock);
        BOOL busy = call->sending > 0;
        call->sending = 1;
        os_unfair_lock_unlock(&call->lock);
        if (busy) return false;
        dispatch_data_t data = dispatch_data_create(bytes, size, NULL, DISPATCH_DATA_DESTRUCTOR_DEFAULT);
        dispatch_async(call->queue, ^{
            if (!call->flow) call->flow = [call more:YES];
            if (!call->flow) return;
            nw_connection_send(call->flow, data, NW_CONNECTION_DEFAULT_MESSAGE_CONTEXT, true, ^(nw_error_t error) {
                (void)error; // one that is lost is replaced by the next
                os_unfair_lock_lock(&call->lock);
                call->sending = 0;
                [call wake];
                os_unfair_lock_unlock(&call->lock);
            });
        });
        return true;
    }
}

uint64_t rend_quic_waits(uint64_t number) {
    @autoreleasepool { return [call_of(number) waits]; }
}

void rend_quic_hash(const uint8_t *bytes, size_t size, uint8_t *out, size_t room) {
    if (room >= HASH) CC_SHA256(bytes, (CC_LONG)size, out);
}

uint64_t rend_quic_now(void) { return moment(); }
