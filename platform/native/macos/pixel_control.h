// Private exchange with ./rend live GAME. Included only in the local preview.
// Replaying a checkpoint reconstructs the game's history through normal inputs.
static NSString *apply_command(NSDictionary *command, NSMutableDictionary *reply) {
    NSString *op = command[@"op"];
    const char *revision = *preview_installed ? preview_installed : getenv("REND_REVISION");
    if (!revision) return @"No preview revision.";
    reply[@"revision"] = @(revision);
    if (![op isEqual:@"status"] && ![command[@"revision"] isEqual:@(revision)])
        return @"The latest revision has not loaded. Wait for a reload or undo the edit.";
    if (persistent || demo || watching) return @"Start a seeded preview first.";
    if ([op isEqual:@"step"] && !preview_paused) return @"Pause before stepping.";
    if (![op isEqual:@"status"]) {
        preview_paused = ![op isEqual:@"resume"];
#if TAPE_QUEUE
        report_rest();
#endif
        last = 0;
        release_inputs(false);
#ifdef REND_HANDS
        if (preview_paused) hands_interrupt();
        else hands_changed(); // It may go on with the size of another window.
#endif
        if ([op isEqual:@"reset"] || [op isEqual:@"restore"]) {
            PixelTape source = {0};
            NSString *tape = command[@"tape"];
            if (tape.length) {
                NSData *data = [[NSData alloc] initWithBase64EncodedString:tape options:0];
                if (!tape_open(&source, data.bytes, data.length) ||
                    source.seed != seed || source.version != REND_TAPE_VERSION) {
                    tape_clear(&source);
                    return @"Different starting world.";
                }
            }
            profile = source.profile;
#ifdef TAPE_SCREEN
            NSArray *size = tape.length ? nil : command[@"first"];
            hands_first_words = size.count == 8 ? 8 : 0;
            for (uint32_t i = 0; i < hands_first_words; i++) hands_first[i] = [size[i] unsignedIntValue];
            hands_from = tape.length ? &source : NULL;
#endif
            reset_game();
#ifdef TAPE_SCREEN
            hands_first_words = 0;
            hands_from = NULL;
#endif
            for (uint32_t i = 0; i < source.length; i++) {
                if (!tape_next(&source, &preview_keys, &preview_x, &preview_y)) {
                    tape_clear(&source);
                    return @"Incomplete checkpoint.";
                }
#ifdef TAPE_MESSAGE_WORDS
                preview_words = tape_messages(&source, i, preview_batch);
#endif
                tick();
            }
#ifdef TAPE_MESSAGE_WORDS
            preview_words = 0;
#endif
            tape_clear(&source);
            if ([op isEqual:@"restore"] && tape_hash(run, WORDS) != [command[@"hash"] unsignedIntValue])
                return @"Restore diverged.";
        } else if ([op isEqual:@"step"]) {
            if (flags & DISPOSABLE) return @"Leave practice before stepping a recording.";
            NSArray *input = command[@"input"];
            unsigned count = [command[@"count"] unsignedIntValue];
            if (input.count != 3 || count < 1 || count > 600) return @"Invalid step.";
            preview_keys = [input[0] unsignedIntValue];
            preview_x = [input[1] unsignedIntValue];
            preview_y = [input[2] unsignedIntValue];
            if (!tape_input_valid(preview_keys, preview_x, preview_y)) return @"Invalid step.";
#ifdef REND_KEYBOARD
            preview_board = [command[@"keyboard"] unsignedIntValue];
            preview_stepping = true;
#endif
            for (unsigned i = 0; i < count; ++i) tick();
#ifdef REND_KEYBOARD
            preview_stepping = false;
#endif
        }
        if (preview_paused) {
            CFTimeInterval until = CACurrentMediaTime();
#ifdef REND_QUADS
            until += 0.1; // A paused step or capture needs its picture even when the display is slow.
#endif
            dirty = !present(WHOLE, until);
        }
    }
    reply[@"seed"] = @(seed);
    reply[@"paused"] = @(preview_paused);
    reply[@"suspended"] = @((bool)display_link.paused);
    reply[@"practice"] = @((bool)(flags & DISPOSABLE));
    reply[@"inputs"] = @(recording.length);
    reply[@"hash"] = @(tape_hash(run, WORDS));
    if ([op isEqual:@"record"] || [op isEqual:@"verify"]) {
        if (recording.failed || (flags & DISPOSABLE)) return @"Reset before recording after a reload, full tape or practice.";
        if (recording.length) {
            size_t n = 0;
            const uint32_t *data = recorded(&n);
            if (!data) return @"Could not record the world.";
            reply[@"tape"] = [[NSData dataWithBytes:data length:n] base64EncodedStringWithOptions:0];
        }
#ifdef TAPE_SCREEN
        else { // No tape has it yet.
            uint32_t size[8];
            NSMutableArray *first = [NSMutableArray new];
            const uint32_t n = HANDS(shown, size, 8);
            for (uint32_t i = 0; i < n; i++) [first addObject:@(size[i])];
            reply[@"first"] = first;
        }
#endif
    }
    if ([op isEqual:@"verify"] || [op isEqual:@"capture"]) {
        const size_t width = stage_width, height = stage_height;
        NSMutableData *data = [NSMutableData dataWithLength:width * height * 4];
#ifdef TAPE_SCREEN
        quads_away(stage_width, stage_height);
#endif
        const bool read = !dirty && read_front(data.mutableBytes);
#ifdef TAPE_SCREEN
        quads_away(WIDTH, HEIGHT);
#endif
        if (!read) return @"No fresh surface available. Try again.";
        reply[@"width"] = @(width);
        reply[@"height"] = @(height);
        reply[@"image"] = [data base64EncodedStringWithOptions:0];
    }
    return nil;
}

static void preview_control(void) {
    const char *home = getenv("REND_PREVIEW");
    if (!home) return;
    char path[PATH_MAX];
    snprintf(path, sizeof path, "%s/command", home);
    if (access(path, F_OK)) return;
    NSData *data = [NSData dataWithContentsOfFile:@(path)];
    if (!data || unlink(path)) return;
    NSDictionary *command = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if (![command isKindOfClass:NSDictionary.class] || !command[@"id"]) return;
    NSMutableDictionary *reply = [NSMutableDictionary dictionaryWithObject:command[@"id"] forKey:@"id"];
    NSString *problem = apply_command(command, reply);
    if (problem) reply[@"error"] = problem;
    NSData *json = [NSJSONSerialization dataWithJSONObject:reply options:0 error:NULL];
    snprintf(path, sizeof path, "%s/answer", home);
    [json writeToFile:@(path) atomically:YES];
}

// A hidden window stops its display link. Keep explicit commands on the main
// queue between frames, independently of the game clock. Watching the directory
// catches each atomic rename, including a request already waiting at launch.
static dispatch_source_t control_source;

static void preview_listen(void) {
    const char *home = getenv("REND_PREVIEW");
    if (!home) return;
    int fd = open(home, O_EVTONLY | O_CLOEXEC);
    if (fd < 0) die(@"Cannot open the preview directory.");
    control_source = dispatch_source_create(DISPATCH_SOURCE_TYPE_VNODE, fd, DISPATCH_VNODE_WRITE,
                                             dispatch_get_main_queue());
    if (!control_source) {
        close(fd);
        die(@"Cannot watch the preview directory.");
    }
    dispatch_block_t respond = ^{ if (!closed) preview_control(); };
    dispatch_source_set_registration_handler(control_source, respond);
    dispatch_source_set_event_handler(control_source, respond);
    dispatch_source_set_cancel_handler(control_source, ^{ close(fd); });
    dispatch_activate(control_source);
}
