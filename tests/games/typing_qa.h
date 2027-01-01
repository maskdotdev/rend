// The real Mac player and its text fields in a window that never opens, with the clock stopped so each letter has a known tick.
// The calls are those that AppKit makes for a keyboard, an input method and a paste, so nobody's keyboard, pointer or clipboard is
// touched. Plays tests/games/guestbook. Only the Mac test app includes this file.
//   CASE=play     somebody types, and the recording goes to FIRST
//   CASE=follow   a recording from elsewhere (--replay FILE), then the player takes over
//   CASE=practice a build for practice with a recording (--rematch FILE --at N) in which somebody empties the name at that input
//   CASE=both     a build with messages, whose server speaks while somebody types
//   CASE=look     a build whose name gets dark on light, bold, framed and in the middle after its second tick. A picture goes to PICTURE
//   CASE=full, form    what stops the player
#undef NDEBUG
#include <assert.h>

static NSUserDefaults *const preferences = nil;
static const bool qa_controls = false, qa_finished = false;
static const uint32_t stop_at = UINT32_MAX;
static uint32_t calls;
static void qa_events(void) {}
static void qa_hidden(void) {}
static void qa_input(uint32_t *k, uint32_t *x, uint32_t *y) { (void)k; (void)x; (void)y; }
static void qa_ticked(uint32_t k, uint32_t x, uint32_t y) { (void)k; (void)x; (void)y; calls++; }
static void qa_frame(IOSurfaceRef surface, uint32_t alpha, double work, double target) { (void)surface; (void)alpha; (void)work; (void)target; }

// A missing safeguard often ends a case with an assertion, a trap or a bad address. The app then says so and ends quietly, without a
// report of a crash. No case may end with 3.
static void fell(int number) {
    char line[] = "The test app ended by signal 00.\n";
    line[sizeof line - 5] = (char)('0' + number / 10);
    line[sizeof line - 4] = (char)('0' + number % 10);
    (void)!write(STDERR_FILENO, line, sizeof line - 1);
    _exit(3);
}
__attribute__((constructor)) static void end_quietly(void) {
    const int ends[] = { SIGABRT, SIGTRAP, SIGILL, SIGBUS, SIGSEGV };
    for (size_t i = 0; i < sizeof ends / sizeof *ends; i++) signal(ends[i], fell);
}

@class Line;
static NSMutableArray<Line *> *lines;
static Line *editing;
static NSTextView *editor;
static void tick(void);
static void reset_game(void);
static void open_window(void);
static void open_menus(void);
static void typing_show(void);
#ifdef REND_TYPED_PRACTICE
static void practice_open(void);
static bool at_loss;
#endif
static NSString *line_text(Line *line);

enum { NAME = 7, CHAT = 8 };
enum { TICK, HELD_KEYS, EDITS, SENT_LINES, LEFT_LINES, SCENE, NAME_LINE, CHAT_LINE = 12, SENT_LINE = 18, MET = 24, AT };

static void go(unsigned ticks) { while (ticks--) { tick(); typing_show(); } }
static NSString *heard(unsigned at) { return [[NSString alloc] initWithBytes:run + at + 1 length:run[at] encoding:NSUTF8StringEncoding]; }
static Line *field(uint32_t id) {
    for (Line *line in lines) if ([((NSTextField *)line).cell.accessibilityLabel isEqual:id == NAME ? @"Player name" : @"Chat"]) return line;
    return nil;
}
static NSString *shown(uint32_t id) { return line_text(field(id)); }
static bool visible(uint32_t id) { return ((NSView *)field(id)).alphaValue == 1; }
static void type(NSString *text) { [editor insertText:text replacementRange:NSMakeRange(NSNotFound, 0)]; }
static void compose(NSString *text) {
    [editor setMarkedText:text selectedRange:NSMakeRange(text.length, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
}
static void command(SEL action) { [editor doCommandBySelector:action]; }
static void press(unsigned short code, NSEventModifierFlags with) {
    for (int i = 0; i < 2; i++) {
        NSEvent *event = [NSEvent keyEventWithType:i ? NSEventTypeKeyUp : NSEventTypeKeyDown location:NSZeroPoint modifierFlags:with timestamp:0
            windowNumber:window.windowNumber context:nil characters:@"" charactersIgnoringModifiers:@"" isARepeat:NO keyCode:code];
        if (i) [(NSView *)stage keyUp:event];
        else [(NSView *)stage keyDown:event];
    }
}

// Clicks where a field is on the stage. AppKit gives the focus to whatever it finds there.
static NSView *under(CGFloat x, CGFloat y) {
    const CGFloat scale = NSWidth(viewport) / stage_width;
    return [window.contentView hitTest:NSMakePoint(NSMinX(viewport) + x * scale, NSMaxY(viewport) - y * scale)];
}
static void click(uint32_t id) {
    NSView *hit = under(120, id == NAME ? 76 : 166);
    assert(hit && [hit isDescendantOf:(NSView *)field(id)] && [window makeFirstResponder:(NSView *)field(id)]);
    assert(editing == field(id) && visible(id) && window.firstResponder == editor);
}

static void keep(void) {
    size_t bytes = 0;
    const uint32_t *data = tape_bytes(&recording, run, &bytes);
    assert(data && [[NSData dataWithBytes:data length:bytes] writeToFile:@(getenv("FIRST")) atomically:YES]);
}

static void paste(NSString *text) {
    NSPasteboard *board = [NSPasteboard pasteboardWithUniqueName];
    [board clearContents];
    assert([board setString:text forType:NSPasteboardTypeString] && [editor readSelectionFromPasteboard:board type:NSPasteboardTypeString]);
    [board releaseGlobally];
}

// Where the letters are, in the stage's pixels.
static void looks(void) {
    NSTextField *name = (NSTextField *)field(NAME);
    const CGFloat scale = NSWidth(viewport) / stage_width;
    assert(scale > 0 && fabs(NSMinX(name.frame) - (NSMinX(viewport) + 40 * scale)) < 1 && fabs(NSWidth(name.frame) - 400 * scale) < 1);
    assert(fabs(NSMaxY(name.frame) - (NSMaxY(viewport) - 56 * scale)) < 1 && fabs(NSHeight(name.frame) - 40 * scale) < 1);
    assert(fabs(name.font.pointSize - 24 * scale) < 0.01 && fabs(editor.font.pointSize - 24 * scale) < 0.01);
    [editor.textLayoutManager ensureLayoutForRange:editor.textLayoutManager.documentRange];
    const NSRect in_window = [window convertRectFromScreen:[editor firstRectForCharacterRange:NSMakeRange(0, 1) actualRange:NULL]];
    const NSRect letter = [name convertRect:in_window fromView:nil];
    assert(fabs(NSMinX(letter)) < 1 && fabs(NSMidY(letter) - NSMidY(name.bounds)) < 2);
}

static void play(void) {
    go(1);
    assert(lines.count == 2 && [shown(NAME) isEqual:@"Ada"] && !visible(NAME) && !editing);
    // A screen reader finds both in the order of the game, also while nobody edits them.
    NSMutableArray<NSString *> *told = [NSMutableArray new];
    for (id part in NSAccessibilityUnignoredChildren(window.contentView.accessibilityChildren))
        if ([[part accessibilityRole] isEqual:NSAccessibilityTextFieldRole])
            [told addObject:[NSString stringWithFormat:@"%@ %@ %@", [part accessibilityLabel], [part accessibilityValue], [part accessibilitySubrole]]];
    assert(([told isEqual:@[@"Player name Ada (null)", @"Chat  AXSearchField"]]));

    // A key that is held while somebody begins to write. The game hears of the visit before the first letter.
    key_held[kVK_ANSI_A] = 1;
    go(1);
    assert(run[HELD_KEYS] == 1);
    click(NAME);
    looks();
    go(2);
    assert(!run[HELD_KEYS] && run[MET] == 1 && run[AT] == NAME && !run[EDITS] && [heard(NAME_LINE) isEqual:@"Ada"]);

    // A second edit can start before the tick that accepts the first one.
    [editor selectAll:nil];
    type(@"old");
    command(@selector(insertNewline:));
    assert(!editing && !visible(NAME) && window.firstResponder == (NSView *)stage);
    click(NAME);
    [editor selectAll:nil];
    type(@"ava");
    while (![heard(NAME_LINE) isEqual:@"old"]) { go(1); assert(run[TICK] < 9 && [shown(NAME) isEqual:@"ava"]); }
    type(@" fast");
    go(3);
    assert(!run[HELD_KEYS] && [heard(NAME_LINE) isEqual:@"ava fast"] && [shown(NAME) isEqual:@"ava fast"]);
    assert(editor.undoManager.canUndo);

    // Tab leaves one field for the next and pastes more than a line.
    command(@selector(insertTab:));
    assert(editing == field(CHAT) && visible(CHAT) && !visible(NAME) && !editor.undoManager.canUndo);
    go(1);
    assert(run[LEFT_LINES] == 1);
    paste(@"ava\r\nfast");
    type(@"er");
    go(3);
    assert([heard(CHAT_LINE) isEqual:@"ava faster"] && [shown(CHAT) isEqual:@"ava faster"]);
    [editor.undoManager undo];
    go(2);
    assert(![heard(CHAT_LINE) isEqual:@"ava faster"] && [heard(CHAT_LINE) isEqual:shown(CHAT)]);
    [editor.undoManager redo];
    command(@selector(insertNewline:));
    go(2);
    assert(run[SENT_LINES] == 1 && [heard(SENT_LINE) isEqual:@"ava faster"] && ![shown(CHAT) length]);

    // Enter can clear the line even if the world never saw a partial word and somebody is back in it already.
    click(CHAT);
    type(@"quick");
    command(@selector(insertNewline:));
    click(CHAT);
    go(4);
    assert(run[SENT_LINES] == 2 && ![shown(CHAT) length] && !run[CHAT_LINE] && run[AT] == CHAT);
    const uint32_t left = run[LEFT_LINES];
    command(@selector(cancelOperation:));
    go(2);
    assert(!editing && run[LEFT_LINES] == left + 1 && !(flags & (1 << 10)));

    // The limit is in bytes and never cuts a letter in two.
    click(NAME);
    [editor selectAll:nil];
    type(@"12345678😀!");
    assert([shown(NAME) isEqual:@"12345678😀"] && editor.selectedRange.location == 10);
    [editor selectAll:nil];
    type(@"123456789😀");
    assert([shown(NAME) isEqual:@"123456789"] && !editor.undoManager.canUndo);
    command(@selector(cancelOperation:));
    go(2);
    assert([heard(NAME_LINE) isEqual:@"123456789"]);
    press(kVK_Space, 0); // The game writes a name of its own.
    go(1);
    assert([shown(NAME) isEqual:@"Guest"]);

    // An input method shows letters before they are a word. The game hears the word, and its own text waits.
    press(kVK_Tab, 0);
    assert(editing == field(NAME));
    [editor selectAll:nil];
    go(1);
    const uint32_t edits = run[EDITS];
    compose(@"にほ");
    [editor didChangeText]; // Other versions of macOS say so before the word is chosen.
    go(2);
    assert(run[EDITS] == edits && [shown(NAME) isEqual:@"にほ"] && [heard(NAME_LINE) isEqual:@"Guest"]);
    type(@"日本");
    go(1);
    assert(run[EDITS] == edits + 1 && [heard(NAME_LINE) isEqual:@"日本"] && !editor.hasMarkedText);
    compose(@"´");
    type(@"é");
    go(1);
    assert([heard(NAME_LINE) isEqual:@"日本é"]);

    // Another window takes the keyboard in the middle of a word and gives it back. The game waits for a press, and so does the word.
    const uint32_t met = run[MET], gone = run[LEFT_LINES], when = run[TICK];
    NSNotification *here = [NSNotification notificationWithName:@"" object:window];
    compose(@"ご");
    [host windowDidResignKey:here];
    assert(!editing && !visible(NAME) && window.firstResponder == editor && !editor.hasMarkedText);
    [window makeFirstResponder:(NSView *)field(CHAT)]; // As a screen reader could. Nobody writes there.
    [window makeFirstResponder:(NSView *)field(NAME)];
    assert(!editing && !visible(CHAT) && !visible(NAME));
    [host windowDidBecomeKey:here];
    assert(editing == field(NAME) && visible(NAME) && !editor.hasMarkedText);
    go(3);
    assert(run[TICK] == when && [heard(NAME_LINE) isEqual:@"日本é"] && [shown(NAME) isEqual:@"日本éご"]);
    press(kVK_ANSI_A, 0);
    go(1);
    assert(run[LEFT_LINES] == gone + 1 && [heard(NAME_LINE) isEqual:@"日本éご"] && run[MET] == met);
    go(1);
    assert(run[MET] == met + 1 && editing == field(NAME));

    // The name that the game writes at tick 45 waits for the word that somebody is choosing.
    [editor selectAll:nil];
    type(@"x");
    go(1);
    assert(run[TICK] < 44);
    compose(@"語");
    go(46 - run[TICK]);
    assert([heard(NAME_LINE) isEqual:@"World"] && [shown(NAME) isEqual:@"x語"]);
    compose(@"");
    [editor unmarkText];
    command(@selector(cancelOperation:));
    go(2);
    click(NAME);
    go(1);

    // Another scene closes a field with the same number, and nobody left it.
    const uint32_t before = run[LEFT_LINES];
    Line *was = field(NAME);
    go(61 - run[TICK]);
    assert(run[SCENE] == 2 && !editing && field(NAME) && field(NAME) != was && window.firstResponder == (NSView *)stage && run[LEFT_LINES] == before);
    press(kVK_Tab, NSEventModifierFlagShift);
    assert(editing == field(CHAT));
    command(@selector(insertBacktab:));
    assert(editing == field(NAME));
    command(@selector(insertBacktab:));
    assert(!editing && window.firstResponder == (NSView *)stage);
    click(NAME);
    const uint32_t then = run[LEFT_LINES] + 2; // The two visits on the way.
    go(92 - run[TICK]);
    assert(lines.count == 1 && !field(NAME) && !editing && window.firstResponder == (NSView *)stage && run[LEFT_LINES] == then);

    // A larger window moves the field and the letters in it.
    click(CHAT);
    type(@"wide");
    [window setContentSize:NSMakeSize(960, 600)];
    assert(NSWidth(((NSView *)field(CHAT)).frame) == 800 && editor.font.pointSize == 48 && NSWidth(editor.superview.frame) >= 799);
    // Between the fields a click is for the game, and on a button of the window it is for that one, also above a field.
    assert(under(200, 20) == (NSView *)stage && under(20, 160) == (NSView *)stage);
    flags &= ~(uint32_t)FAST;
    guarded = false;
    ((NSView *)field(CHAT)).frame = window.contentView.bounds;
    assert([under(200, 200) isDescendantOf:(NSView *)field(CHAT)] && under(14, 10) == (NSView *)stage);
    go(3);
    keep();

    // A new run has fields of its own and hears nothing from before.
    for (int i = 0; i < 2; i++) { // The second time in the same scene.
        click(CHAT);
        type(@"r");
        reset_game();
        typing_show();
        assert(!editing && lines.count == 2 && ![shown(CHAT) length] && window.firstResponder == (NSView *)stage);
        press(kVK_ANSI_A, 0);
        go(3);
        assert(run[TICK] && !run[EDITS] && !run[MET] && !run[LEFT_LINES]);
    }
}

static void follow(void) {
    while (watching) {
        assert(!lines.count);
        tick();
        typing_show();
    }
    keep();
    assert(lines.count && !editing);
}

#ifdef REND_TYPED_PRACTICE
// Somebody types before the first press. The recording's own line comes first and alone, then theirs, and each try begins anew.
// The recording has an empty line, since that leaves most room for a second message.
static void practise(void) {
    practice_open();
    rematch = false;
    typing_show();
    const uint32_t at = run[TICK], met = run[MET];
    assert(lines.count == 2 && [shown(NAME) isEqual:@"Ada"]);
    click(NAME);
    [editor selectAll:nil];
    type(@"mine");
    go(3);
    assert(run[TICK] == at);
    press(kVK_ANSI_A, 0);
    go(1);
    assert(run[TICK] == at + 1 && ![heard(NAME_LINE) length] && run[EDITS] && run[MET] == met && [shown(NAME) isEqual:@"mine"]);
    go(2);
    assert([heard(NAME_LINE) isEqual:@"mine"] && run[MET] == met + 1);
    type(@"!");
    press(kVK_ANSI_R, 0);
    typing_show();
    assert(run[TICK] == at && !editing && window.firstResponder == (NSView *)stage && [shown(NAME) isEqual:@"Ada"]);
    press(kVK_ANSI_A, 0);
    go(4);
    assert(run[TICK] == at + 4 && ![heard(NAME_LINE) length] && run[MET] == met);
    press(kVK_Escape, 0);
    go(1);
    assert(at_loss && !lines.count);
    press(kVK_ANSI_R, 0);
    typing_show();
    assert(lines.count == 2 && !recording.length);
}
#endif

static void full(void) {
    for (int i = 0; i < 65; i++) {
        [window makeFirstResponder:(NSView *)field(NAME)];
        [window makeFirstResponder:(NSView *)stage];
    }
}

// The color at a point of the stage, among the views. The picture of the game lies in a layer below and is not in here.
static uint32_t seen(CGFloat x, CGFloat y) {
    NSView *all = window.contentView;
    [all layoutSubtreeIfNeeded];
    NSBitmapImageRep *image = [all bitmapImageRepForCachingDisplayInRect:all.bounds];
    [all cacheDisplayInRect:all.bounds toBitmapImageRep:image];
    if (getenv("PICTURE")) [[image representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:@(getenv("PICTURE")) atomically:YES];
    const CGFloat scale = NSWidth(viewport) / stage_width * image.pixelsWide / NSWidth(all.bounds);
    NSColor *color = [image colorAtX:(NSInteger)(x * scale) y:(NSInteger)(y * scale)]; // As it stands in the picture, which is in sRGB.
    return (uint32_t)lround(color.redComponent * 15) << 8 | (uint32_t)lround(color.greenComponent * 15) << 4 | (uint32_t)lround(color.blueComponent * 15);
}

// The field covers all of its place with its color and has a line around it. The game changes its look while somebody chooses letters.
static void look(void) {
    [window setContentSize:NSMakeSize(960, 600)];
    click(NAME);
    [editor selectAll:nil];
    type(@"Zoé 日");
    compose(@"本");
    assert(seen(430, 57) == 0x234 && seen(430, 55.5) == 0xfff && seen(430, 95) == 0x234 && editor.alignment == NSTextAlignmentNatural);
    assert(!([NSFontManager.sharedFontManager traitsOfFont:editor.font] & NSBoldFontMask));
    press(kVK_ANSI_A, 0);
    go(4);
    assert(editing == field(NAME) && editor.hasMarkedText && [shown(NAME) isEqual:@"Zoé 日本"]);
    assert(seen(430, 57) == 0xfed && seen(430, 55.5) == 0 && editor.alignment == NSTextAlignmentCenter);
    assert([NSFontManager.sharedFontManager traitsOfFont:editor.font] & NSBoldFontMask);
    NSColor *ink = [editor.textColor colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
    assert(lround(ink.redComponent * 255) == 0x11 && [editor.insertionPointColor isEqual:editor.textColor]);
    assert([((NSView *)field(NAME)).appearance.name isEqual:NSAppearanceNameAqua]);
}

#if TAPE_QUEUE
// What a server says comes before what somebody typed, in the same tick.
static void both(void) {
    const uint32_t six[6] = {600, 400};
    press(kVK_ANSI_A, 0);
    go(1);
    click(NAME);
    type(@"!");
    assert(rend_deliver(NULL, 16, six, 6));
    go(1);
    assert(rend_deliver(NULL, 16, six, 6));
    go(2);
    keep();
}
#endif

static void qa_start(void) {
    const char *name = getenv("CASE") ?: "";
    open_window();
    open_menus();
    reset_game();
    typing_show();
    if (!strcmp(name, "play")) play();
    else if (!strcmp(name, "follow")) follow();
#ifdef REND_TYPED_PRACTICE
    else if (!strcmp(name, "practice")) practise();
#endif
#if TAPE_QUEUE
    else if (!strcmp(name, "both")) both();
#endif
    else if (!strcmp(name, "full")) full();
    else if (!strcmp(name, "look")) look();
    else assert(!strcmp(name, "form"));
    printf("%s\n", name);
    exit(0);
}
