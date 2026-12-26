// Plays two exported Sunskip apps with real key presses, then opens each one's save in the other.
//   xcrun swiftc tests/mac-player.swift -o .rend/mac-player
//   .rend/mac-player SDL.app Blood.app EMPTY-OUTPUT-DIR
// Needs an unlocked desktop, a layout with an R key and Accessibility permission for the terminal. The game has
// to stay in front, so leave the Mac alone. Without Screen Recording permission, sdl.png and blood.png are
// skipped. Saves stay in the output folder. Exits 0 when everything held, 1 on a failure, 2 on misuse.
import AppKit

let gameID = "org.rend.sunskip"
let keySpace: CGKeyCode = 49, keyUp: CGKeyCode = 126
let restartKey = (0..<128).map(CGKeyCode.init).first { code in
    guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true) else { return false }
    event.flags = []
    guard let key = NSEvent(cgEvent: event), key.type == .keyDown else { return false }
    return key.charactersIgnoringModifiers?.lowercased() == "r"
}
var interrupted = false // Set by a signal.
var answer: (app: NSRunningApplication?, error: Error?)? // From macOS, to the last launch.

struct Failure: Error, CustomStringConvertible { let description: String }
func require(_ held: Bool, _ why: @autoclosure () -> String) throws { if !held { throw Failure(description: why()) } }
func now() -> Double { ProcessInfo.processInfo.systemUptime }

/// Turns the run loop meanwhile, because NSRunningApplication only updates there.
func pause(until end: Double) throws {
    while now() < end {
        try require(!interrupted, "interrupted")
        let ran = RunLoop.main.run(mode: .default, before: Date(timeIntervalSinceNow: min(end - now(), 0.1)))
        if !ran { Thread.sleep(forTimeInterval: 0.002) }
    }
}

func wait(_ seconds: Double, for what: @autoclosure () -> String, until done: () throws -> Bool) throws {
    let end = now() + seconds
    while try !done() {
        try require(now() < end, "timed out waiting for \(what())")
        try pause(until: now() + 0.02)
    }
}

/// A settled checkpoint: nothing held, not suspended. examples/sunskip/src/arcade.blood lists the words.
struct State: Equatable, CustomStringConvertible {
    let words: [UInt32]
    var tick: Int { Int(words[1]) }
    var score: UInt32 { words[2] }
    var best: UInt32 { words[3] }
    var phase: UInt32 { words[6] } // 0 title, 1 playing, 2 over.
    var description: String { "phase \(phase), tick \(tick), score \(score), best \(best)" }

    init(_ file: URL) throws {
        let data = try Data(contentsOf: file)
        try require(data.count == 128, "the save has \(data.count) bytes, expected 128")
        let w = data.withUnsafeBytes { bytes in
            (0..<32).map { UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: $0 * 4, as: UInt32.self)) }
        }
        let zeros = ([4, 5, 8, 9, 10] + Array(19..<32)).allSatisfy { w[$0] == 0 }
        try require(w[0] == 3 && w[2] <= w[3] && w[6] <= 2 && zeros, "the save is not a settled checkpoint: \(w)")
        words = w
    }
}

final class Player {
    let app: NSRunningApplication, save: URL
    /// The app's own window while it is on screen. Alerts are on a higher layer.
    var window: Int? {
        let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        return (rows as? [[String: Any]])?.first {
            $0[kCGWindowOwnerPID as String] as? Int == Int(app.processIdentifier) && $0[kCGWindowLayer as String] as? Int == 0
        }?[kCGWindowNumber as String] as? Int
    }

    init(_ bundle: URL, home: URL) throws {
        save = home.appendingPathComponent("Library/Application Support/Rend/\(gameID)/checkpoint.bin")
        let before = NSRunningApplication.runningApplications(withBundleIdentifier: gameID).map(\.processIdentifier)
        let options = NSWorkspace.OpenConfiguration()
        options.createsNewApplicationInstance = true
        options.activates = true
        options.addsToRecentItems = false
        options.environment = ["HOME": home.path, "CFFIXED_USER_HOME": home.path]
        answer = nil
        NSWorkspace.shared.openApplication(at: bundle, configuration: options) { app, error in
            DispatchQueue.main.async { answer = (app, error) }
        }
        try wait(20, for: "macOS to open \(bundle.path)") { answer != nil }
        guard let app = answer?.app else { throw Failure(description: "macOS refused: \(String(describing: answer?.error))") }
        let ours = !before.contains(app.processIdentifier) && app.bundleURL?.resolvingSymlinksInPath().path == bundle.path
        try require(ours, "macOS answered with another app, left alone as pid \(app.processIdentifier)")
        self.app = app
        do { try waitUntilInFront() } catch { close(); throw error }
    }

    func waitUntilInFront() throws {
        try wait(10, for: "the game to come to the front") { app.isActive && window != nil }
        try pause(until: now() + 0.5) // SDL takes the keyboard a little after the window appears.
    }

    func show() throws { app.unhide(); app.activate(options: []); try waitUntilInFront() }

    func press(_ key: CGKeyCode) throws {
        try require(app.isActive, "the game lost the keyboard to another app")
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: down) else {
                throw Failure(description: "could not make a key event")
            }
            event.flags = []
            event.postToPid(app.processIdentifier)
            try pause(until: now() + 0.03)
        }
    }

    /// Presses R and waits for the save of a new round, which keeps only the high score.
    func restart(best: UInt32) throws {
        guard let keyR = restartKey else { throw Failure(description: "no R in the active keyboard layout") }
        // An active NSApplication can precede keyboard focus in the SDL view.
        // A restart is idempotent until Space. Wait a full save interval before trying it again.
        var send = now()
        let access = CGPreflightPostEventAccess() ? "" : ". This terminal lacks Accessibility permission"
        try wait(5, for: "R to save a new round with best \(best), found \(Result { try State(save) })\(access)") {
            if now() >= send {
                try press(keyR)
                send = now() + 1.25
            }
            guard FileManager.default.fileExists(atPath: save.path) else { return false }
            let s = try State(save)
            return s.phase == 0 && s.tick <= 90 && s.score == 0 && s.best == best
        }
    }

    /// Jumps the first crab and hides before the second. Returns the save made on hiding.
    /// Only a takeoff on ticks 117 to 134 clears the first, and the second arrives at 4.0 seconds.
    func jump(shot: URL?) throws -> State {
        var best: UInt32 = 0
        for attempt in 1...3 {
            try restart(best: best)
            let start = now(), camera = Process()
            try press(keySpace)
            try pause(until: start + 2.08)
            try press(keyUp)
            if let shot, let window {
                camera.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
                camera.arguments = ["-x", "-o", "-l\(window)", shot.path]
                try camera.run()
            }
            try pause(until: start + 2.75)
            while camera.isRunning && now() < start + 3.5 { try pause(until: now() + 0.02) }
            app.hide()
            if camera.isRunning { camera.terminate() }
            try wait(3, for: "the game to hide") { app.isHidden && window == nil }
            try pause(until: now() + 1.5) // An idle player may take a second to notice.
            let hidden = try State(save)
            try require(hidden.phase != 0, "Space did not start a round: \(hidden)")
            if hidden.phase == 1 && hidden.score >= 1 {
                if let shot { try inspect(shot) }
                return hidden
            }
            print("  attempt \(attempt) missed: \(hidden)")
            best = hidden.best
            if let shot { try? FileManager.default.removeItem(at: shot) }
            try show()
        }
        throw Failure(description: "no attempt cleared the first crab")
    }

    func quit() throws { app.terminate(); try wait(5, for: "the game to quit") { app.isTerminated } }

    /// Leaves nothing running, even behind an alert or after Control-C.
    func close() {
        interrupted = false
        if !app.isTerminated { try? quit() }
        if !app.isTerminated { app.forceTerminate() }
    }
}

/// The middle of the picture must show a scene, not a blank window.
func inspect(_ file: URL) throws {
    guard let data = try? Data(contentsOf: file), let image = NSBitmapImageRep(data: data) else {
        throw Failure(description: "screencapture made no \(file.lastPathComponent)")
    }
    var colors = Set<[Int]>(), pixel = [Int](repeating: 0, count: max(4, image.samplesPerPixel))
    for y in stride(from: image.pixelsHigh / 4, to: image.pixelsHigh * 3 / 4, by: 8) {
        for x in stride(from: 0, to: image.pixelsWide, by: 8) { image.getPixel(&pixel, atX: x, y: y); colors.insert(pixel) }
    }
    try require(image.pixelsWide >= 320 && colors.count >= 8, "\(file.lastPathComponent) shows no game")
}

/// Plays a new game in an empty home and returns the high score it left there.
func play(_ bundle: URL, home: URL, shot: URL?) throws -> UInt32 {
    let player = try Player(bundle, home: home)
    defer { player.close() }
    let hidden = try player.jump(shot: shot)
    try pause(until: now() + 2)
    try require(try State(player.save) == hidden, "the save changed while the game was hidden")
    let shown = now()
    try player.show()
    try pause(until: now() + 0.5)
    try player.quit()
    let last = try State(player.save), ticks = last.tick - hidden.tick, limit = Int((now() - shown) * 60) + 15
    try require(ticks > 0, "the game did not resume, or quitting did not save: \(last)")
    try require(ticks <= limit, "the clock ran while hidden: \(ticks) ticks, at most \(limit) were visible")
    try require(last.best >= hidden.best, "quitting lost the high score: \(last)")
    print("  hid at \(hidden)\n  resumed for \(ticks) ticks and quit at \(last)")
    return last.best
}

/// Opens the other player's save. A new round that keeps its high score proves the game accepted it.
func restore(_ bundle: URL, home: URL, best: UInt32) throws {
    let player = try Player(bundle, home: home)
    defer { player.close() }
    try player.restart(best: best)
    try player.press(keySpace) // Too soon after the last save for another, so only quitting can keep it.
    try player.quit()
    let last = try State(player.save)
    try require(last.phase == 1 && last.best == best, "quitting did not save the last moment: \(last)")
    print("  restored best \(best), started a round and quit at \(last)")
}

func run(_ arguments: [String]) throws {
    let paths = arguments.map { URL(fileURLWithPath: $0).resolvingSymlinksInPath() }, out = paths[2]
    for app in paths[..<2] { try require(Bundle(url: app)?.bundleIdentifier == gameID, "\(app.path) is not Sunskip") }
    try require(paths[0].path != paths[1].path, "both arguments are the same app")
    try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
    try require(try FileManager.default.contentsOfDirectory(atPath: out.path).isEmpty, "\(out.path) is not empty")
    let captures = CGPreflightScreenCaptureAccess()
    if !captures { print("SKIP sdl.png and blood.png: this terminal lacks Screen Recording permission") }
    for (name, first, second) in [("sdl", paths[0], paths[1]), ("blood", paths[1], paths[0])] {
        let home = out.appendingPathComponent("home-\(name)"), support = home.appendingPathComponent("Library/Application Support")
        try FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)
        print("\(name) plays, then the other continues")
        let best = try play(first, home: home, shot: captures ? out.appendingPathComponent("\(name).png") : nil)
        try restore(second, home: home, best: best)
    }
}

setvbuf(stdout, nil, _IOLBF, 0)
guard CommandLine.arguments.count == 4 else { print("usage: mac-player SDL.app Blood.app EMPTY-OUTPUT-DIR"); exit(2) }
for number in [SIGINT, SIGTERM] { signal(number) { _ in interrupted = true } }
do { try run(Array(CommandLine.arguments.dropFirst())); print("PASS") } catch { print("FAIL: \(error)"); exit(1) }
