// The course on an iPhone. The app plays it once, away from the main thread, and says on the screen how it went. When
// `./rend devices` starts it, with the word print, it also writes the line of JSON to stdout and ends.
#import <UIKit/UIKit.h>
#include "../app.h"

static uint32_t world_at; // a tick whose world to print instead, or 0
static bool print;

@interface SceneDelegate : UIResponder <UIWindowSceneDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation SceneDelegate {
    UILabel *label;
}

- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
    (void)session, (void)options;
    UIViewController *controller = [UIViewController new];
    UIView *view = controller.view;
    view.backgroundColor = [UIColor colorWithRed:0.02 green:0.035 blue:0.07 alpha:1];
    label = [UILabel new];
    label.numberOfLines = 0;
    label.font = [UIFont preferredFontForTextStyle:UIFontTextStyleTitle3];
    label.textColor = [UIColor colorWithRed:1 green:0.93 blue:0.8 alpha:1];
    label.translatesAutoresizingMaskIntoConstraints = NO;
    [view addSubview:label];
    UILayoutGuide *safe = view.safeAreaLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[
        [label.topAnchor constraintEqualToAnchor:safe.topAnchor constant:24],
        [label.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:20],
        [label.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-20],
    ]];
    self.window = [[UIWindow alloc] initWithWindowScene:(UIWindowScene *)scene];
    self.window.rootViewController = controller;
    [self.window makeKeyAndVisible];
    [self say:@"It is playing. Keep the app open."];
    UIApplication.sharedApplication.idleTimerDisabled = YES; // A phone that locks stops the app.
    NSThread *player = [[NSThread alloc] initWithTarget:self selector:@selector(play) object:nil];
    player.stackSize = 8 << 20; // as much as a program has on a computer
    player.qualityOfService = NSQualityOfServiceUserInteractive;
    [player start];
}

- (void)say:(NSString *)text {
    label.text = [NSString stringWithFormat:@"%@\n\n%@", NSBundle.mainBundle.infoDictionary[@"CFBundleDisplayName"], text];
}

- (void)play {
    NSBundle *bundle = NSBundle.mainBundle;
    char said[512];
    char *text = play_course([bundle pathForResource:@"course" ofType:@"bin"].fileSystemRepresentation,
                             [bundle pathForResource:@"art" ofType:@"bin"].fileSystemRepresentation, world_at, said, sizeof said);
    if (print) {
        fputs(text ? text : "{\"error\":\"no memory left\"}\n", stdout);
        exit(0);
    }
    free(text);
    NSString *words = @(said);
    dispatch_async(dispatch_get_main_queue(), ^{ [self say:words]; });
}
@end

@interface AppDelegate : UIResponder <UIApplicationDelegate>
@end
@implementation AppDelegate
@end

int main(int count, char **args) {
    print = count > 1 && !strcmp(args[1], "print");
    world_at = print && count > 2 ? (uint32_t)strtoul(args[2], NULL, 10) : 0;
    @autoreleasepool { return UIApplicationMain(count, args, nil, NSStringFromClass(AppDelegate.class)); }
}
