// What a call still brings that was answered after another one. No server can be made to do this at the right moment, so
// this plays the framework's part. Only the tests have this file, in the place of link.m.
#include "link.m"

/// Returns 1 for a datagram and 2 for a stream that counted and came from the chosen call, 4 and 8 for the same from the
/// other one, and 16 if a certificate that the other one showed ended the line.
uint32_t rend_quic_late(const uint8_t *certificate, size_t size);
uint32_t rend_quic_late(const uint8_t *certificate, size_t size) {
    @autoreleasepool {
        RendCall *call = [RendCall new];
        if (![call begin]) return 0;
        nw_endpoint_t nobody = nw_endpoint_create_host("127.0.0.1", "1");
        nw_connection_group_t (^made)(void) = ^{
            return nw_connection_group_create(nw_group_descriptor_create_multiplex(nobody), [call parameters:@"room.test" protocol:@"test" pins:[NSData data]]);
        };
        nw_connection_group_t chosen = made(), other = made();
        dispatch_data_t data = dispatch_data_create("x", 1, NULL, DISPATCH_DATA_DESTRUCTOR_DEFAULT);
        __block uint32_t all = 0;
        dispatch_sync(call->queue, ^{
            nw_connection_t (^stream)(void) = ^{ return nw_connection_create(nobody, nw_parameters_create_secure_udp(NW_PARAMETERS_DISABLE_PROTOCOL, NW_PARAMETERS_DEFAULT_CONFIGURATION)); };
            [call->tries addObjectsFromArray:@[chosen, other]];
            [call choose:chosen];
            [call drift:data of:other];
            if (call->pieces.count) all |= 4;
            [call accept:stream() of:other];
            if (call->streams_heard) all |= 8;
            NSUInteger before = call->pieces.count;
            uint64_t streams = call->streams_heard;
            [call drift:data of:chosen];
            if (call->pieces.count > before) all |= 1;
            [call accept:stream() of:chosen];
            if (call->streams_heard > streams) all |= 2;
            SecCertificateRef shown = SecCertificateCreateWithData(NULL, (__bridge CFDataRef)[NSData dataWithBytes:certificate length:size]);
            SecTrustRef trust = NULL;
            if (!shown || SecTrustCreateWithCertificates(shown, NULL, &trust) != errSecSuccess) all = 0;
            else [call judge:sec_trust_create(trust) name:@"room.test" pins:[NSMutableData dataWithLength:HASH] done:^(bool good) { if (good) all = 0; }];
            if (trust) CFRelease(trust);
            if (shown) CFRelease(shown);
        });
        if (rend_quic_state((uint64_t)(__bridge void *)call) != OPEN) all |= 16;
        rend_quic_close((uint64_t)CFBridgingRetain(call));
        return all;
    }
}
