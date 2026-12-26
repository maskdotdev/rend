// Plays one round of an exported Sunskip app with real key presses and records its memory from outside.
//   xcrun swiftc -O tests/light-play.swift -o .rend/light-play
//   .rend/light-play Sunskip.app EMPTY-TRIAL-DIR
// Needs an unlocked desktop, a layout with an R key and Accessibility permission for the terminal. The game has
// to stay in front for about seven seconds, so leave the Mac alone. The save stays in the trial folder.
// Prints one JSON object and exits 0 for a complete trial. Otherwise stdout is empty, stderr has the reason, and
// it exits 1, or 2 on misuse. Setting a memory budget is up to the caller.
import AppKit

let gameID = "org.rend.sunskip"
let keySpace: CGKeyCode = 49, keyUp: CGKeyCode = 126
let sampleEvery = 0.05, settleTime = 0.4, playTime = 5.0, longestGap = 0.25
/// Active memory counts between these times after Space. The round ends at about 4000 ms.
let activeMs = (from: 250.0, to: 3750.0), leastActive = 53 // Over 75% of the 70 samples due.
var interrupted = false // Set by a signal.
var lostFront = false // Set by macOS, so a loss between two checks counts too.
var answer: (app: NSRunningApplication?, error: Error?)? // From macOS, to the launch.

struct Failure: Error, CustomStringConvertible { let description: String }
func require(_ held: Bool, _ why: @autoclosure () -> String) throws { if !held { throw Failure(description: why()) } }
func now() -> Double { ProcessInfo.processInfo.systemUptime }

/// Turns the run loop, because NSRunningApplication only updates there.
func turn(until end: Double) {
    let ran = RunLoop.main.run(mode: .default, before: Date(timeIntervalSinceNow: max(0, end - now())))
    if !ran { Thread.sleep(forTimeInterval: 0.001) }
}

/// Unlike URL, this keeps /private, as the kernel does.
func realPath(_ path: String) throws -> String {
    guard let real = realpath(path, nil) else { throw Failure(description: "\(path): \(String(cString: strerror(errno)))") }
    defer { free(real) }
    return String(cString: real)
}

/// The key that types a letter in the current layout. Some layouts change while Command is down.
func key(typing letter: String, with flags: CGEventFlags = []) throws -> CGKeyCode {
    let match = (0..<128).map(CGKeyCode.init).first { code in
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true) else { return false }
        event.flags = flags
        guard let key = NSEvent(cgEvent: event), key.type == .keyDown else { return false }
        return key.characters?.lowercased() == letter
    }
    guard let found = match else { throw Failure(description: "no \(letter.uppercased()) in the active keyboard layout") }
    return found
}

struct Sample: Encodable {
    let ms: Double, bytes: UInt64, peakBytes: UInt64
    // When the first high-water mark lagged the footprint, keep both readings.
    struct Recheck: Encodable { let firstPeakBytes: UInt64, secondBytes: UInt64 }
    let recheck: Recheck?
}

/// `ms` counts from the moment macOS handed over the process, as do `beganMs`, when Space went down, and
/// `elapsedMs`, when Command-Q did. `playMs` runs from R, which sets the ticks to zero, to Command-Q.
/// `activeBytes` is the median during the round. `peakBytes` and the samples also cover launch and exit.
struct Report: Encodable {
    let pid: Int32, activeBytes: UInt64, peakBytes: UInt64, ticks: Int, score: UInt32, best: UInt32, phase: UInt32
    let beganMs: Double, elapsedMs: Double, playMs: Double, samples: [Sample]
}

/// A settled checkpoint: nothing held, not suspended. examples/sunskip/src/arcade.blood lists the words.
struct State: CustomStringConvertible {
    let tick: Int, score: UInt32, best: UInt32, phase: UInt32 // 0 title, 1 playing, 2 over.
    var description: String { "phase \(phase), tick \(tick), score \(score), best \(best)" }

    init(_ file: URL) throws {
        guard let data = try? Data(contentsOf: file) else { throw Failure(description: "the game left no save at \(file.path)") }
        try require(data.count == 128, "the save has \(data.count) bytes, expected 128")
        let w = data.withUnsafeBytes { bytes in
            (0..<32).map { UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: $0 * 4, as: UInt32.self)) }
        }
        let zeros = ([4, 5, 8, 9, 10] + Array(19..<32)).allSatisfy { w[$0] == 0 }
        try require(w[0] == 3 && w[2] <= w[3] && w[6] <= 2 && w[7] <= w[1] && zeros, "the save is not a settled checkpoint: \(w)")
        (tick, score, best, phase) = (Int(w[1]), w[2], w[3], w[6])
    }
}

final class Trial {
    let app: NSRunningApplication, pid: pid_t, saves: URL, start: Double
    var samples: [Sample] = []
    /// From here on, losing the front ends the trial.
    var guarded = false

    /// Only throws before macOS hands over a process or when it is not ours, so there is nothing to clean up.
    init(_ bundle: URL, executable: String, home: URL) throws {
        saves = home.appendingPathComponent("Library/Application Support/Rend/\(gameID)")
        let before = NSRunningApplication.runningApplications(withBundleIdentifier: gameID).map(\.processIdentifier)
        let options = NSWorkspace.OpenConfiguration()
        options.createsNewApplicationInstance = true
        options.activates = true
        options.addsToRecentItems = false
        options.environment = ["HOME": home.path, "CFFIXED_USER_HOME": home.path]
        NSWorkspace.shared.openApplication(at: bundle, configuration: options) { app, error in
            DispatchQueue.main.async { answer = (app, error) }
        }
        // Even after Control-C, wait to learn which process to close.
        let end = now() + 20
        while answer == nil && now() < end { turn(until: now() + 0.02) }
        guard let reply = answer else { throw Failure(description: "macOS did not open the game in 20 seconds. Close it if it appears") }
        guard let app = reply.app else { throw Failure(description: "macOS refused: \(String(describing: reply.error))") }
        start = now()
        self.app = app
        pid = app.processIdentifier
        var buffer = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
        let length = Int(proc_pidpath(pid, &buffer, UInt32(buffer.count)))
        let running = String(decoding: buffer.prefix(max(0, length)).map { UInt8(bitPattern: $0) }, as: UTF8.self)
        try require(!before.contains(pid) && running == executable,
                    "macOS answered with pid \(pid) running \"\(running)\", left alone. Expected a new \(executable)")
        let lost = NSWorkspace.didDeactivateApplicationNotification
        _ = NSWorkspace.shared.notificationCenter.addObserver(forName: lost, object: nil, queue: nil) { [pid] note in
            let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            if app?.processIdentifier == pid { lostFront = true }
        }
    }

    func milliseconds(_ time: Double) -> Double { ((time - start) * 1e6).rounded() / 1e3 }

    func readUsage() throws -> rusage_info_v4? {
        var usage = rusage_info_v4()
        let failure = withUnsafeMutablePointer(to: &usage) {
            $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
                proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) == 0 ? 0 : errno
            }
        }
        if failure == ESRCH { return nil }
        try require(failure == 0, "could not measure the game: \(String(cString: strerror(failure)))")
        return usage
    }

    /// Returns false once the process has exited. A zombie still answers, with its exit time. Just before that an
    /// exiting process can have no footprint left, which gives no sample but is not yet the end.
    func sample(exiting: Bool = false) throws -> Bool {
        guard let usage = try readUsage() else { return false }
        let ms = milliseconds(now())
        let bytes = usage.ri_phys_footprint, peak = usage.ri_lifetime_max_phys_footprint
        let running = usage.ri_proc_exit_abstime == 0
        if exiting && (bytes == 0 || peak == 0) { return running }
        try require(bytes > 0 && peak > 0, "macOS reported an empty footprint for pid \(pid)")
        // At launch or quit the footprint can be one page ahead of the kernel peak.
        // Keep the original footprint. Require a real peak covering both reads, never clamp a value.
        if bytes > peak {
            guard let next = try readUsage(), next.ri_proc_start_abstime == usage.ri_proc_start_abstime,
                  next.ri_lifetime_max_phys_footprint >= max(bytes, next.ri_phys_footprint) else {
                throw Failure(description: "macOS could not confirm the peak for \(bytes) bytes at \(ms) ms")
            }
            let extra = Sample.Recheck(firstPeakBytes: peak, secondBytes: next.ri_phys_footprint)
            samples.append(Sample(ms: ms, bytes: bytes, peakBytes: next.ri_lifetime_max_phys_footprint, recheck: extra))
            return next.ri_proc_exit_abstime == 0
        }
        samples.append(Sample(ms: ms, bytes: bytes, peakBytes: peak, recheck: nil))
        return running
    }

    /// The game has the keyboard and nothing covers its window. Its own alerts count as covering it.
    func checkFront() throws {
        try require(!app.isTerminated, "the game exited early")
        try require(app.isActive && !lostFront, "the game is not the active app, or was not for a moment")
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        let rows = list as? [[String: Any]] ?? [] // Front to back.
        func layer(_ row: [String: Any]) -> Int { row[kCGWindowLayer as String] as? Int ?? 0 }
        func bounds(_ row: [String: Any]) -> CGRect {
            (row[kCGWindowBounds as String] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0 as CFDictionary) } ?? .null
        }
        let own = rows.firstIndex { $0[kCGWindowOwnerPID as String] as? Int32 == pid && layer($0) == 0 }
        guard let ours = own else { throw Failure(description: "the game has no window on screen") }
        // The Dock, the menu bar and invisible overlays of the system start at layer 20.
        let cover = rows[..<ours].first {
            (0..<20).contains(layer($0)) && $0[kCGWindowAlpha as String] as? Double != 0
                && !bounds($0).intersection(bounds(rows[ours])).isEmpty
        }
        if let cover { throw Failure(description: "a window of \(cover[kCGWindowOwnerName as String] ?? "another app") covers the game") }
    }

    /// Samples on schedule meanwhile.
    func pause(until end: Double) throws {
        while true {
            try require(!interrupted, "interrupted")
            let due = start + (samples.last.map { $0.ms / 1000 + sampleEvery } ?? 0)
            if now() >= due {
                try require(sample(), "the game exited early")
                if guarded { try checkFront() }
            } else if now() >= end {
                return
            } else {
                turn(until: min(end, due))
            }
        }
    }

    /// The game makes its save folder just before its loop starts. Without one here it may be using the real home,
    /// so no key may reach it, and it has to go before its first idle save at five seconds.
    /// An app can lose the front for a moment while it opens, so wait until it has kept it for a while. That also
    /// takes long enough for the final tick to show whether R arrived.
    func waitUntilReady() throws {
        let end = now() + 10
        var settled = now()
        while now() < settled + settleTime {
            try pause(until: now() + 0.02) // Comes first, so that sampling starts at once.
            let isolated = FileManager.default.fileExists(atPath: saves.path)
            try require(isolated || now() < start + 4, "the game made no save folder in the trial's home within 4 seconds")
            do {
                try checkFront()
                try require(isolated, "it has not made its save folder")
            } catch {
                try require(now() < end && !app.isTerminated, "the game did not start: \(error)")
                lostFront = false
                settled = now()
            }
        }
        guarded = true
    }

    func post(_ key: CGKeyCode, down: Bool, flags: CGEventFlags = []) throws {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down) else {
            throw Failure(description: "could not make a key event")
        }
        event.flags = flags
        event.postToPid(pid)
    }

    /// Returns when the key went down.
    @discardableResult func press(_ key: CGKeyCode) throws -> Double {
        try checkFront()
        let pressed = now()
        try post(key, down: true)
        try pause(until: now() + 0.03)
        try checkFront()
        try post(key, down: false)
        try pause(until: now() + 0.03)
        return pressed
    }

    /// Returns when Command-Q went down, but only after the process is gone. Samples about every millisecond
    /// meanwhile, because the last save and the teardown can raise the peak.
    func quit(_ key: CGKeyCode) throws -> Double {
        try checkFront()
        // A small app can exit before postToPid returns. Pin the last pre-quit reading and poll
        // independently while the keyboard events are delivered.
        let pid = self.pid
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: false) else {
            throw Failure(description: "could not make Command-Q")
        }
        down.flags = .maskCommand
        up.flags = .maskCommand
        try require(sample(), "the game exited before Command-Q")
        let ended = now()
        DispatchQueue.global(qos: .userInitiated).async {
            down.postToPid(pid)
            up.postToPid(pid)
        }
        var gone = false
        while !gone || !app.isTerminated {
            try require(!interrupted, "interrupted")
            try require(now() < ended + 5, "Command-Q did not close the game\(access)")
            let due = start + samples.last!.ms / 1000 + 0.001
            if !gone && now() >= due {
                gone = try !sample(exiting: true)
                try require(now() < due + longestGap, "the game could not be measured while it closed")
            }
            turn(until: gone ? now() + 0.02 : max(due, now() + 0.001))
        }
        return ended
    }

    /// Clears the first crab and runs into the second. Only a takeoff on ticks 117 to 134 clears the first, and
    /// the second arrives at 4.0 seconds.
    func play(keyR: CGKeyCode, keyQ: CGKeyCode) throws -> Report {
        try waitUntilReady()
        let restarted = try press(keyR), began = try press(keySpace)
        try pause(until: began + 2.09)
        try press(keyUp)
        try pause(until: began + playTime)
        let ended = try quit(keyQ)

        let last = try State(saves.appendingPathComponent("checkpoint.bin"))
        // A hidden game stops its clock, and one that missed R counts from its launch.
        let expected = Int((ended - restarted) * 60)
        try require(last.phase == 2 && last.score == 1 && last.best == 1,
                    "the round did not end on the second crab: \(last)\(access)")
        try require(abs(last.tick - expected) <= 15, "the game missed time or a key: \(last), expected about tick \(expected)")
        let beganMs = milliseconds(began), counted = (beganMs + activeMs.from)...(beganMs + activeMs.to)
        let active = samples.filter { counted.contains($0.ms) }.map(\.bytes).sorted(), middle = active.count / 2
        try require(active.count >= leastActive, "only \(active.count) samples during the round")
        return Report(
            pid: pid, activeBytes: active.count % 2 == 1 ? active[middle] : (active[middle - 1] + active[middle]) / 2,
            peakBytes: samples.map(\.peakBytes).max()!, ticks: last.tick, score: last.score, best: last.best, phase: last.phase,
            beganMs: beganMs, elapsedMs: milliseconds(ended), playMs: ((ended - restarted) * 1e6).rounded() / 1e3,
            samples: samples)
    }

    var access: String { CGPreflightPostEventAccess() ? "" : ". This terminal lacks Accessibility permission" }

    /// Leaves nothing running. A failed trial needs no save, and one in the wrong home must not make any.
    func close() {
        if app.isTerminated { return }
        app.forceTerminate()
        let end = now() + 5
        while !app.isTerminated && now() < end { turn(until: now() + 0.02) }
        if !app.isTerminated { fputs("light-play: pid \(pid) is still running\n", stderr) }
    }
}

func run(_ app: String, _ folder: String) throws -> Report {
    let bundle = URL(fileURLWithPath: try realPath(app)), files = FileManager.default
    guard let info = Bundle(url: bundle), info.bundleIdentifier == gameID, let executable = info.executablePath else {
        throw Failure(description: "\(app) is not Sunskip")
    }
    try files.createDirectory(atPath: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let out = URL(fileURLWithPath: try realPath(folder)), home = out.appendingPathComponent("home")
    try require(try files.contentsOfDirectory(atPath: out.path).isEmpty, "\(out.path) is not empty")
    try files.createDirectory(at: home.appendingPathComponent("Library/Application Support"), withIntermediateDirectories: true)
    // Before launch, because finding a key can take longer than the longest gap between samples.
    let keyR = try key(typing: "r"), keyQ = try key(typing: "q", with: .maskCommand)
    let trial = try Trial(bundle, executable: try realPath(executable), home: home)
    defer { trial.close() }
    return try trial.play(keyR: keyR, keyQ: keyQ)
}

guard CommandLine.arguments.count == 3 else { fputs("usage: light-play Sunskip.app EMPTY-TRIAL-DIR\n", stderr); exit(2) }
for number in [SIGINT, SIGTERM] { signal(number) { _ in interrupted = true } }
do {
    let report = try run(CommandLine.arguments[1], CommandLine.arguments[2]), encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    print(String(decoding: try encoder.encode(report), as: UTF8.self))
} catch {
    fputs("FAIL: \(error)\n", stderr)
    exit(1)
}
