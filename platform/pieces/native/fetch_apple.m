// Apple's own loading brings the tiles. It unpacks what a server said is packed and refuses plain HTTP to other computers.
#import <Foundation/Foundation.h>
#include "fetch.h"

@interface Fetch : NSObject
@property NSURLSessionDataTask *task;
@property Tile *tile; // NULL once it ended
@property uint32_t ticket;
@end
@implementation Fetch
@end

@interface Fetches : NSObject <NSURLSessionDataDelegate>
@property NSMutableDictionary<NSNumber *, Fetch *> *running; // Both threads use it, one at a time.
@property dispatch_semaphore_t gone;
@end

@implementation Fetches
- (Fetch *)of:(NSURLSessionTask *)task {
    @synchronized(self) { return self.running[@(task.taskIdentifier)]; }
}

- (void)end:(NSURLSessionTask *)task status:(int)status {
    Fetch *fetch = [self of:task];
    if (!fetch) return;
    @synchronized(self) { [self.running removeObjectForKey:@(task.taskIdentifier)]; }
    tile_end(fetch.tile, status);
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveResponse:(NSURLResponse *)response
    completionHandler:(void (^)(NSURLSessionResponseDisposition))go {
    (void)session;
    const NSInteger status = [response isKindOfClass:NSHTTPURLResponse.class] ? ((NSHTTPURLResponse *)response).statusCode : 0;
    if (status != 200) [self end:task status:(int)status];
    go(status == 200 ? NSURLSessionResponseAllow : NSURLSessionResponseCancel);
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
    (void)session;
    Fetch *fetch = [self of:task];
    if (!fetch) return;
    __block bool room = true;
    [data enumerateByteRangesUsingBlock:^(const void *bytes, NSRange range, BOOL *stop) {
        room = tile_add(fetch.tile, bytes, range.length);
        *stop = !room;
    }];
    if (!room) {
        [self end:task status:0];
        [task cancel];
    }
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    (void)session;
    [self end:task status:error ? 0 : 200];
}

- (void)URLSession:(NSURLSession *)session didBecomeInvalidWithError:(NSError *)error {
    (void)session;
    (void)error;
    dispatch_semaphore_signal(self.gone);
}
@end

static NSURLSession *session;
static Fetches *fetches;

bool fetch_open(void) {
    NSURLSessionConfiguration *how = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    how.URLCache = nil; // The desk keeps the tiles.
    how.HTTPShouldSetCookies = NO;
    how.HTTPMaximumConnectionsPerHost = 16;
    how.timeoutIntervalForRequest = how.timeoutIntervalForResource = FETCH_SECONDS;
    NSOperationQueue *queue = [NSOperationQueue new];
    queue.maxConcurrentOperationCount = 1;
    queue.qualityOfService = NSQualityOfServiceUserInitiated;
    fetches = [Fetches new];
    fetches.running = [NSMutableDictionary new];
    fetches.gone = dispatch_semaphore_create(0);
    session = [NSURLSession sessionWithConfiguration:how delegate:fetches delegateQueue:queue];
    return session != nil;
}

void fetch_start(Tile *tile, uint32_t ticket, const char *address) {
    NSURL *url = [NSURL URLWithString:@(address)];
    Fetch *fetch = [Fetch new];
    fetch.task = url ? [session dataTaskWithURL:url] : nil;
    if (!fetch.task) {
        tile_end(tile, 0);
        return;
    }
    fetch.tile = tile;
    fetch.ticket = ticket;
    @synchronized(fetches) { fetches.running[@(fetch.task.taskIdentifier)] = fetch; }
    [fetch.task resume];
}

void fetch_stop(uint32_t ticket) {
    @synchronized(fetches) {
        for (Fetch *fetch in fetches.running.objectEnumerator) if (fetch.ticket == ticket) [fetch.task cancel];
    }
}

void fetch_close(void) {
    [session invalidateAndCancel];
    dispatch_semaphore_wait(fetches.gone, DISPATCH_TIME_FOREVER);
    session = nil;
    fetches = nil;
}
