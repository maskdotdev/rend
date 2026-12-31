// Text fields over the picture, for games with typed text in the native Mac player. AppKit owns the focus, the selection, undo and
// what an input method has not decided yet. engine/editing decides what the game hears of it and when the game's own text belongs
// into a field, by the rules of platform/web/typing.mjs. Only the field that somebody edits is visible. The game draws the others.
// pixels.m includes this file once, before it opens a run. Main thread only.
#pragma once

_Static_assert(sizeof(rend_Line) == 48 && sizeof(editing_Desk) % 4 == 0, "wrong text fields");
enum { TEXT_AWAY, TEXT_WRITING, TEXT_CHOOSING };               // What somebody does with a field.
enum { TEXT_EDITING, TEXT_FINISHED, TEXT_LEFT };               // What the game hears. See engine/src/typing.blood.
enum { TEXT_KIND = 255, TEXT_SEARCH = 2, TEXT_MIDDLE = 256, TEXT_BOLD = 512, TEXT_FRAMED = 1024 };

#ifdef REND_PREVIEW
#define TRAPPED preview_game.trap()
#else
#define TRAPPED game_last_trap_msg()
#endif

@interface Line : NSTextField {
@public
    rend_Line place; // As the game wants it, in pixels of its stage.
}
@end

// Lies over the stage and holds the fields in the order of the game.
@interface Paper : NSView <NSTextFieldDelegate>
@end

static union { rend_Form form; uint32_t words[sizeof(rend_Form) / sizeof(uint32_t)]; } asked_for; // Blood notices what changed.
static uint32_t asked_status;
static bool asked_anew;
static editing_Desk desk;
static NSMutableArray<Line *> *lines;
static Line *editing; // Nil while the window is not the key window, although AppKit keeps the focus.
static bool finished, elsewhere;
static Paper *paper;
static NSView *rim; // The color of the field that somebody edits and the line around it. AppKit would only paint behind the letters.
static NSTextView *editor; // One for all fields. It exists before anybody types.

#define FORM asked_for.words, sizeof asked_for / sizeof(uint32_t)

static NSColor *text_color(uint32_t rgba) {
    return [NSColor colorWithSRGBRed:(rgba >> 24) / 255.0 green:(rgba >> 16 & 255) / 255.0 blue:(rgba >> 8 & 255) / 255.0 alpha:(rgba & 255) / 255.0];
}

// AppKit puts the line at the top and leaves two points at its sides.
@interface LineCell : NSTextFieldCell
@end
@implementation LineCell
- (NSRect)drawingRectForBounds:(NSRect)box {
    const CGFloat height = MIN(ceil(self.font.ascender - self.font.descender + self.font.leading), NSHeight(box));
    return NSMakeRect(NSMinX(box), NSMinY(box) + floor((NSHeight(box) - height) / 2), NSWidth(box), height);
}
- (void)editWithFrame:(NSRect)box inView:(NSView *)view editor:(NSText *)text delegate:(id)to event:(NSEvent *)event {
    [super editWithFrame:[self drawingRectForBounds:box] inView:view editor:text delegate:to event:event];
}
- (void)selectWithFrame:(NSRect)box inView:(NSView *)view editor:(NSText *)text delegate:(id)to start:(NSInteger)start length:(NSInteger)length {
    [super selectWithFrame:[self drawingRectForBounds:box] inView:view editor:text delegate:to start:start length:length];
}
- (NSText *)setUpFieldEditorAttributes:(NSText *)text {
    NSTextView *view = (NSTextView *)[super setUpFieldEditorAttributes:text];
    view.textContainer.lineFragmentPadding = 0;
    view.drawsBackground = NO;
    view.insertionPointColor = self.textColor;
    return view;
}
@end

// Never tells the game. The game asked for this text, or its rules shortened what somebody wrote.
static void line_set(Line *line, NSString *text) {
    if (!line.currentEditor) { line.stringValue = text; return; }
    const NSRange chosen = editor.selectedRange;
    const bool end = NSMaxRange(chosen) == editor.string.length;
    editor.string = text;
    editor.selectedRange = NSMakeRange(end ? text.length : MIN(chosen.location, text.length), 0);
    [editor scrollRangeToVisible:editor.selectedRange];
    [editor.undoManager removeAllActions]; // Its places belong to the text of before.
}

static NSString *line_text(Line *line) { return line.currentEditor ? editor.string : line.stringValue; }

static void line_room(bool left) { if (!left) die(@"Too many text fields are waiting. Resume play before typing more."); }

static void line_send(Line *line, uint32_t state) {
    NSString *text = [line_text(line) copy];
    const NSUInteger count = text.length;
    uint16_t *units = malloc((count + 1) * sizeof *units); // Somebody may paste a book.
    if (!units || count >= UINT32_MAX) die(@"Not enough memory for this text.");
    [text getCharacters:units range:NSMakeRange(0, count)];
    const uint32_t left = rend_desk_edit(&desk, 1, FORM, line->place.id, state, units, count + 1, (uint32_t)count);
    line_room(left <= count);
    NSString *kept = [NSString stringWithCharacters:units length:left];
    free(units);
    if (![kept isEqualToString:text]) line_set(line, kept);
}

static void line_show(Line *line, bool shown) {
    const CGFloat around = line->place.kind & TEXT_FRAMED ? 0 : 2;
    line.alphaValue = shown;
    rim.hidden = !shown;
    rim.frame = NSInsetRect(line.frame, -around, -around);
    rim.layer.borderWidth = around;
    rim.layer.borderColor = line.textColor.CGColor;
    rim.layer.backgroundColor = text_color(line->place.background).CGColor;
}

static void line_begin(Line *line) {
    if (editing == line || elsewhere) return;
    release_inputs(false); // The game gets no key-up from here on.
    editing = line;
    finished = false;
    line_room(rend_desk_focus(&desk, 1, line->place.id) == 1);
    line_show(line, true);
}

static void line_end(Line *line) {
    if (!line || editing != line) return;
    // What an input method shows but has not decided is what somebody wrote.
    if (editor.hasMarkedText) {
        [editor.inputContext discardMarkedText];
        [editor unmarkText];
    }
    editing = nil;
    line_send(line, finished ? TEXT_FINISHED : TEXT_LEFT);
    [editor.undoManager removeAllActions];
    line_show(line, false);
}

static NSTextAlignment line_alignment(Line *line) { return line->place.kind & TEXT_MIDDLE ? NSTextAlignmentCenter : NSTextAlignmentNatural; }

// Tab leads through the fields and back to the game.
static void line_next(Line *from, bool back) {
    const NSInteger at = from ? (NSInteger)[lines indexOfObject:from] : back ? (NSInteger)lines.count : -1, to = back ? at - 1 : at + 1;
    [window makeFirstResponder:to >= 0 && to < (NSInteger)lines.count ? lines[to] : stage];
}

@implementation Line
+ (Class)cellClass { return LineCell.class; }
- (BOOL)becomeFirstResponder {
    self.alignment = line_alignment(self); // During the editing this would end it.
    if (![super becomeFirstResponder]) return NO;
    line_begin(self);
    return YES;
}
- (void)textDidEndEditing:(NSNotification *)note {
    line_end(self);
    [super textDidEndEditing:note];
}
@end

@implementation Paper
// A click between the fields is for the game, and so is one on a button of the window.
- (NSView *)hitTest:(NSPoint)point {
    NSView *hit = [super hitTest:point];
    if (hit == self || hit == rim) return nil;
    const NSPoint at = [self convertPoint:point fromView:self.superview];
    const NSSize size = self.bounds.size;
    const uint32_t button = !hit || guarded ? 0
        : rend_buttons_at(flags, (uint32_t)MAX(0, at.x), (uint32_t)MAX(0, size.height - at.y), (uint32_t)size.width, (uint32_t)size.height);
    return button && button != NEAR_BUTTONS && button != MOVE_WINDOW ? nil : hit;
}
- (NSArray *)accessibilityChildren { return NSAccessibilityUnignoredChildren(lines); } // In the order of the game.
- (void)controlTextDidChange:(NSNotification *)note {
    (void)note;
    if (editing && !editor.hasMarkedText) line_send(editing, TEXT_EDITING);
}
- (BOOL)control:(NSControl *)control textView:(NSTextView *)view doCommandBySelector:(SEL)action {
    (void)view;
    if (action == @selector(insertTab:) || action == @selector(insertBacktab:)) line_next((Line *)control, action == @selector(insertBacktab:));
    else if (action == @selector(insertNewline:) || action == @selector(cancelOperation:)) {
        finished = action == @selector(insertNewline:);
        [window makeFirstResponder:stage];
    } else return NO;
    return YES;
}
#ifdef TAPE_WHEEL
// AppKit passes on what a field has no use for, except for a pinch.
- (void)magnifyWithEvent:(NSEvent *)event { [stage magnifyWithEvent:event]; }
#endif
@end

// Where the fields are, whenever the picture moves.
static void typing_fit(void) {
    const CGFloat scale = NSWidth(viewport) / stage_width;
    for (Line *line in lines) {
        const rend_Line *at = &line->place;
        const NSRect box = NSMakeRect(NSMinX(viewport) + at->x * scale, NSMaxY(viewport) - (at->y + at->h) * scale, at->w * scale, at->h * scale);
        NSFont *font = [NSFont systemFontOfSize:at->size * scale weight:at->kind & TEXT_BOLD ? NSFontWeightBold : NSFontWeightRegular];
        if (![line.font isEqual:font]) {
            line.font = font;
            if (line.currentEditor) editor.font = font;
        }
        const NSRect frame = [paper backingAlignedRect:box options:NSAlignAllEdgesNearest];
        if (!NSEqualRects(line.frame, frame)) line.frame = frame;
        if (line == editing) line_show(line, true);
    }
}

static void line_look(Line *line, const rend_Line *want) {
    if (!memcmp(&line->place, want, offsetof(rend_Line, label))) return;
    line->place = *want;
    const uint32_t paint = want->background;
    const bool dark = 299 * (paint >> 24) + 587 * (paint >> 16 & 255) + 114 * (paint >> 8 & 255) < 128000;
    // The selection and the menu of an input method have to be readable on it.
    line.appearance = [NSAppearance appearanceNamed:dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    line.textColor = text_color(want->color);
    line.cell.accessibilitySubrole = (want->kind & TEXT_KIND) == TEXT_SEARCH ? NSAccessibilitySearchFieldSubrole : nil;
    if (!line.currentEditor) return;
    editor.textColor = editor.insertionPointColor = line.textColor;
    editor.alignment = line_alignment(line);
}

static Line *line_new(void) {
    Line *line = [[Line alloc] initWithFrame:NSZeroRect];
    line.delegate = paper;
    line.bordered = line.bezeled = NO;
    line.drawsBackground = NO;
    line.usesSingleLineMode = NO; // It would make two spaces of a line break from Windows. The rules make one line of any text.
    line.cell.scrollable = YES;
    line.cell.wraps = NO;
    line.focusRingType = NSFocusRingTypeNone;
    line.automaticTextCompletionEnabled = NO;
    if (@available(macOS 15.2, *)) line.allowsWritingTools = NO;
    line.alphaValue = 0; // Hidden, it would also be hidden from VoiceOver.
    [paper addSubview:line];
    return line;
}

// The game took it away. The rules know that by now, so nobody left it.
static void line_remove(Line *line) {
    if (line.currentEditor) [window makeFirstResponder:stage];
    [line removeFromSuperview];
}

// Before a run opens, and when somebody else begins to play it. Nothing that was typed belongs to it.
static void typing_open(void) {
    must("rend_desk_close", rend_desk_close(&desk, 1));
    for (Line *line in lines) line_remove(line);
    [lines removeAllObjects];
    memset(&asked_for, 0, sizeof asked_for);
    asked_status = 0;
    asked_anew = false;
}

// After every tick that counted. A recording and a demo have no fields, since nobody can type there.
static void typing_read(void) {
    if (demo || watching) return;
    if (rend_desk_turn(&desk, 1, out[ROUTE])) {
        for (Line *line in lines) line_remove(line);
        [lines removeAllObjects];
        asked_anew = true;
    }
    const uint32_t status = rend_fields(run, WORLD, &asked_for.form, 1);
    const char *trap = status ? NULL : TRAPPED;
    if (trap && *trap) die([NSString stringWithFormat:@"rend_fields: %s", trap]);
    asked_status |= status;
    if (status) asked_anew = true;
}

// Once for each refresh.
static void typing_show(void) {
    if (!asked_anew || closed) return;
    asked_anew = false;
    uint8_t why[160];
    const uint32_t wrong = rend_desk_accept(&desk, 1, FORM, asked_status, stage_width, stage_height, why, sizeof why);
    asked_status = 0;
    if (wrong) die([[NSString alloc] initWithBytes:why length:wrong encoding:NSUTF8StringEncoding]);
    const rend_Form *form = &asked_for.form;
    NSMutableArray<Line *> *next = [NSMutableArray new];
    for (uint32_t i = 0; i < form->count; i++) {
        Line *line = nil;
        for (Line *old in lines) if (old->place.id == form->lines[i].id) line = old;
        if (!line) line = line_new();
        else [lines removeObject:line];
        line_look(line, form->lines + i);
        [next addObject:line];
    }
    for (Line *line in lines) line_remove(line);
    lines = next;
    typing_fit();
    for (uint32_t i = 0, start = 0; i < form->count; start = form->lines[i++].end) {
        const uint32_t middle = form->lines[i].label, end = form->lines[i].end;
        NSString *label = [[NSString alloc] initWithBytes:form->text + start length:middle - start encoding:NSUTF8StringEncoding];
        NSString *text = [[NSString alloc] initWithBytes:form->text + middle length:end - middle encoding:NSUTF8StringEncoding];
        Line *line = lines[i];
        if (![line.cell.accessibilityLabel isEqualToString:label]) line.cell.accessibilityLabel = label; // VoiceOver reads the cell.
        const uint32_t hand = line != editing ? TEXT_AWAY : editor.hasMarkedText ? TEXT_CHOOSING : TEXT_WRITING;
        if (rend_desk_shows(&desk, 1, FORM, i, hand) && ![line_text(line) isEqualToString:text]) line_set(line, text);
    }
}

// Puts what somebody typed behind the messages of a tick. It waits here until that tick counted.
static uint32_t typing_take(void) {
    const uint32_t before = history[ARRIVED];
    return history[ARRIVED] = before + rend_desk_take(&desk, 1, history + INBOX + before, TAPE_BATCH - before);
}

static void typing_taken(void) {
    must("rend_desk_taken", rend_desk_taken(&desk, 1));
    asked_anew = true; // The game may have answered with a text of its own.
}

// Another window has the keyboard. The field stays chosen and goes on with this one, but the game hears of both.
static void typing_leave(bool away) {
    elsewhere = away;
    if (away) line_end(editing);
    else for (Line *line in lines) if (line.currentEditor) line_begin(line);
}

static void typing_menu(NSMenu *bar) {
    NSMenu *edit = [[NSMenu alloc] initWithTitle:@"Edit"]; // AppKit adds dictation and emoji to a menu with this name.
    [bar addItemWithTitle:@"Edit" action:nil keyEquivalent:@""].submenu = edit;
    [edit addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    [edit addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
    [edit addItem:NSMenuItem.separatorItem];
    [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
}

// The stage hosts layers of its own and may have no views inside, so both lie in one more view. The buttons of the window come
// above a field, in a view that no click finds.
@interface Glass : NSView
@end
@implementation Glass
- (NSView *)hitTest:(NSPoint)point { (void)point; return nil; }
@end

static NSView *typing_views(NSRect content) {
    NSView *all = [[NSView alloc] initWithFrame:content], *glass = [[Glass alloc] initWithFrame:content];
    all.wantsLayer = YES;
    paper = [[Paper alloc] initWithFrame:content];
    rim = [[NSView alloc] initWithFrame:NSZeroRect];
    rim.wantsLayer = YES;
    rim.hidden = YES;
    [paper addSubview:rim];
    glass.layer = [CALayer layer];
    glass.wantsLayer = YES;
    [glass.layer addSublayer:buttons];
    for (NSView *view in @[stage, paper, glass]) {
        view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [all addSubview:view];
    }
    lines = [NSMutableArray new];
    // AppKit does not call undo and redo a change.
    for (NSString *name in @[NSUndoManagerDidUndoChangeNotification, NSUndoManagerDidRedoChangeNotification])
        [NSNotificationCenter.defaultCenter addObserver:paper selector:@selector(controlTextDidChange:) name:name object:nil];

    // The text arrives as somebody wrote it.
    editor = [[NSTextView alloc] initWithFrame:NSZeroRect];
    editor.fieldEditor = YES;
    editor.richText = editor.importsGraphics = editor.usesFontPanel = NO;
    editor.allowsUndo = YES;
    editor.continuousSpellCheckingEnabled = editor.grammarCheckingEnabled = NO;
    editor.automaticSpellingCorrectionEnabled = editor.automaticTextReplacementEnabled = editor.automaticQuoteSubstitutionEnabled = NO;
    editor.automaticDashSubstitutionEnabled = editor.automaticLinkDetectionEnabled = editor.automaticDataDetectionEnabled = NO;
    editor.automaticTextCompletionEnabled = editor.smartInsertDeleteEnabled = NO;
    editor.inlinePredictionType = editor.mathExpressionCompletionType = NSTextInputTraitTypeNo;
    editor.writingToolsBehavior = NSWritingToolsBehaviorNone;
    return all;
}
