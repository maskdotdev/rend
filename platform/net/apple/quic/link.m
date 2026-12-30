// One QUIC connection of a player, over Apple's Network framework. It carries bytes and knows no rule about them.
//
// The framework calls back on a queue of its own. What comes waits here until the program takes it, and a byte in a pipe
// says that there is something, so the program can rest on it as on any socket.
#import <CommonCrypto/CommonDigest.h>
#import <Foundation/Foundation.h>
#import <Network/Network.h>
#import <Security/Security.h>
#include <fcntl.h>
#include <os/lock.h>
#include <unistd.h>

enum { CALLING, OPEN, OVER };
enum { CHANNELS = 16, PIECE = 65536, LOOSE_KEPT = 256, HASH = CC_SHA256_DIGEST_LENGTH };
/// The first message of a call takes two packets. If the first of them gets lost, the system repeats it in a packet of
/// 1,038 bytes, which every server has to throw away (RFC 9000, 14.1), and the call never comes to anything. So another
/// call begins beside one that nobody has answered in this time, and the first to be answered stays.
enum { TRIES = 4, PATIENCE = 500 }; // milliseconds
#define LOOSE UINT64_MAX

@interface RendPiece : NSObject {
@public
    NSData *bytes;
    uint64_t from;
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
    NSMutableArray<nw_connection_t> *heard;
    NSMutableArray<RendPiece *> *pieces;
    int stage, wake[2], loose; // the program owns the end of the pipe that it reads
    BOOL woken, sending, left;
    uint64_t streams_heard;
}
@end

@implementation RendCall
- (void)dealloc { close(wake[1]); }

/// With the lock held.
- (void)wake {
    if (woken || left) return;
    woken = write(wake[1], "", 1) == 1;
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

/// This call was answered. The others are no longer needed.
- (void)choose:(nw_connection_group_t)answered {
    if (group || ![tries containsObject:answered]) return;
    group = answered;
    for (nw_connection_group_t other in tries) if (other != answered) nw_connection_group_cancel(other);
    [tries removeAllObjects];
    [self become:OPEN];
}

- (void)accept:(nw_connection_t)stream {
    uint64_t from = streams_heard++;
    [heard addObject:stream];
    nw_connection_set_queue(stream, queue);
    nw_connection_start(stream);
    [self read:stream from:from];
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

- (void)judge:(sec_trust_t)shown name:(NSString *)name pin:(NSData *)pin done:(sec_protocol_verify_complete_t)done {
    SecTrustRef trust = sec_trust_copy_ref(shown);
    __weak RendCall *weak = self;
    void (^say)(bool) = ^(bool good) {
        if (!good) [weak become:OVER];
        done(good);
    };
    if (pin) {
        NSArray *chain = CFBridgingRelease(SecTrustCopyCertificateChain(trust));
        unsigned char hash[HASH] = {0};
        if (chain.count) {
            NSData *first = CFBridgingRelease(SecCertificateCopyData((__bridge SecCertificateRef)chain[0]));
            CC_SHA256(first.bytes, (CC_LONG)first.length, hash);
        }
        say(chain.count && !memcmp(hash, pin.bytes, HASH));
    } else {
        SecPolicyRef policy = SecPolicyCreateSSL(true, (__bridge CFStringRef)name);
        OSStatus set = SecTrustSetPolicies(trust, policy);
        CFRelease(policy);
        if (set != errSecSuccess || SecTrustEvaluateAsyncWithError(trust, queue, ^(SecTrustRef judged, bool good, CFErrorRef error) { (void)judged; (void)error; say(good); }) != errSecSuccess) say(false);
    }
    CFRelease(trust);
}

- (nw_parameters_t)parameters:(NSString *)name protocol:(NSString *)protocol pin:(NSData *)pin {
    __weak RendCall *weak = self;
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
        sec_protocol_options_t security = nw_quic_copy_sec_protocol_options(options);
        sec_protocol_options_set_tls_server_name(security, name.UTF8String);
        sec_protocol_options_set_verify_block(security, ^(sec_protocol_metadata_t metadata, sec_trust_t trust, sec_protocol_verify_complete_t done) {
            (void)metadata;
            RendCall *call = weak;
            if (call) [call judge:trust name:name pin:pin done:done]; else done(false);
        }, self->queue);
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
    nw_connection_group_set_new_connection_handler(one, ^(nw_connection_t stream) { [weak choose:this]; [weak accept:stream]; });
    nw_connection_group_set_receive_handler(one, PIECE, true, ^(dispatch_data_t data, nw_content_context_t context, bool complete) {
        (void)context;
        if (complete) [weak keep:data from:LOOSE next:nil];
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

- (BOOL)call:(const char *)host port:(uint16_t)port name:(NSString *)name protocol:(NSString *)protocol pin:(NSData *)pin {
    if (pipe(wake)) { wake[1] = -1; return NO; }
    for (int i = 0; i < 2; i++) { fcntl(wake[i], F_SETFL, O_NONBLOCK); fcntl(wake[i], F_SETFD, FD_CLOEXEC); fcntl(wake[i], F_SETNOSIGPIPE, 1); }
    queue = dispatch_queue_create("rend.net", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
    pieces = [NSMutableArray new];
    heard = [NSMutableArray new];
    tries = [NSMutableArray new];
    __weak RendCall *weak = self;
    nw_endpoint_t to = nw_endpoint_create_host(host, [NSString stringWithFormat:@"%u", port].UTF8String);
    if ([self try:to with:^{ return [weak parameters:name protocol:protocol pin:pin]; } left:TRIES - 1]) return YES;
    close(wake[0]);
    return NO;
}
@end

static RendCall *call_of(uint64_t call) { return (__bridge RendCall *)(void *)call; }

uint64_t rend_quic_open(const char *host, uint16_t port, const char *name, const char *protocol, const uint8_t *pin, size_t pin_size);
void rend_quic_close(uint64_t call);
int32_t rend_quic_wakes(uint64_t call);
uint32_t rend_quic_state(uint64_t call);
int64_t rend_quic_take(uint64_t call, uint8_t *out, size_t room, uint64_t *from);
void rend_quic_say(uint64_t call, uint8_t channel, const uint8_t *bytes, size_t size);
bool rend_quic_loose(uint64_t call, const uint8_t *bytes, size_t size);
void rend_quic_hash(const uint8_t *bytes, size_t size, uint8_t *out, size_t room);

uint64_t rend_quic_open(const char *host, uint16_t port, const char *name, const char *protocol, const uint8_t *pin, size_t pin_size) {
    @autoreleasepool {
        if (pin_size && pin_size != HASH) return 0;
        RendCall *call = [RendCall new];
        call->lock = OS_UNFAIR_LOCK_INIT;
        if (![call call:host port:port name:@(name) protocol:@(protocol) pin:pin_size ? [NSData dataWithBytes:pin length:pin_size] : nil]) return 0;
        return (uint64_t)CFBridgingRetain(call);
    }
}

void rend_quic_close(uint64_t number) {
    @autoreleasepool {
        RendCall *call = CFBridgingRelease((void *)number);
        os_unfair_lock_lock(&call->lock);
        call->stage = OVER;
        call->left = YES;
        os_unfair_lock_unlock(&call->lock);
        // Everything that touches the framework happens on its queue, also the end.
        dispatch_async(call->queue, ^{
            for (int i = 0; i < CHANNELS; i++) if (call->streams[i]) nw_connection_cancel(call->streams[i]);
            if (call->flow) nw_connection_cancel(call->flow);
            for (nw_connection_t stream in call->heard) nw_connection_cancel(stream);
            for (nw_connection_group_t one in call->tries) nw_connection_group_cancel(one);
            if (call->group) nw_connection_group_cancel(call->group);
        });
    }
}

int32_t rend_quic_wakes(uint64_t call) { return call_of(call)->wake[0]; }

uint32_t rend_quic_state(uint64_t number) {
    RendCall *call = call_of(number);
    os_unfair_lock_lock(&call->lock);
    uint32_t state = (uint32_t)call->stage;
    os_unfair_lock_unlock(&call->lock);
    return state;
}

int64_t rend_quic_take(uint64_t number, uint8_t *out, size_t room, uint64_t *from) {
    @autoreleasepool {
        RendCall *call = call_of(number);
        RendPiece *piece;
        os_unfair_lock_lock(&call->lock);
        if (call->woken) { char byte; if (read(call->wake[0], &byte, 1) == 1) call->woken = NO; }
        piece = call->pieces.firstObject;
        if (piece && piece->bytes.length <= room) {
            [call->pieces removeObjectAtIndex:0];
            if (piece->from == LOOSE) call->loose--;
        } else piece = nil;
        os_unfair_lock_unlock(&call->lock);
        if (!piece) return -1;
        [piece->bytes getBytes:out length:room];
        *from = piece->from;
        if (piece->next) dispatch_async(call->queue, piece->next);
        return (int64_t)piece->bytes.length;
    }
}

void rend_quic_say(uint64_t number, uint8_t channel, const uint8_t *bytes, size_t size) {
    @autoreleasepool {
        RendCall *call = call_of(number);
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
        BOOL busy = call->sending;
        call->sending = YES;
        os_unfair_lock_unlock(&call->lock);
        if (busy) return false;
        dispatch_data_t data = dispatch_data_create(bytes, size, NULL, DISPATCH_DATA_DESTRUCTOR_DEFAULT);
        dispatch_async(call->queue, ^{
            if (!call->flow) call->flow = [call more:YES];
            if (!call->flow) return;
            nw_connection_send(call->flow, data, NW_CONNECTION_DEFAULT_MESSAGE_CONTEXT, true, ^(nw_error_t error) {
                (void)error; // one that is lost is replaced by the next
                os_unfair_lock_lock(&call->lock);
                call->sending = NO;
                [call wake];
                os_unfair_lock_unlock(&call->lock);
            });
        });
        return true;
    }
}

void rend_quic_hash(const uint8_t *bytes, size_t size, uint8_t *out, size_t room) {
    if (room >= HASH) CC_SHA256(bytes, (CC_LONG)size, out);
}
