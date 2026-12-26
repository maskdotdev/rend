import XCTest

final class Touch: XCTestCase {
    @MainActor
    func testTap() throws {
        let game = XCUIApplication(bundleIdentifier: "org.rend.preview")
        guard game.wait(for: .runningForeground, timeout: 5) else {
            XCTFail("Rend Preview must be in the foreground.")
            return
        }
        let screen = game.frame
        XCTAssertGreaterThan(screen.width, screen.height)
        let scale = min(screen.width / 960.0, screen.height / 540.0)
        let spot = game.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .withOffset(CGVector(dx: -135 * scale, dy: 20 * scale))
        spot.tap()
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.lifetime = .keepAlways
        add(shot)
    }
}

/// Plays the exported games as installed. tests/ios/export prepares the simulator and passes the
/// folders these tests use. Without it they are skipped.
final class Offline: XCTestCase {
    @MainActor
    func testSunskip() throws {
        let game = try Exported("sunskip")
        try game.open()
        try game.saved("the title") { $0[6] == 0 }
        try game.snap("1-title")
        game.tap()
        try game.saved("a run") { $0[6] == 1 && $0[2] == 0 }
        try game.snap("2-run")
        // Nobody jumps, so the first crab ends the run.
        var over = try game.saved("the end of the run") { $0[6] == 2 && $0[2] == 0 }
        XCTAssertTrue((1025..<1536).contains(over[13]), "The run ended \(over[13]) from the crab")
        try game.snap("3-over")

        // A jump 1.95 to 2.23 s into a run clears that crab. XCTest's own delay before a tap varies,
        // so try several waits. A point is not required. tests/ios/export reports the best score.
        for wait in stride(from: 1.9, to: 0.8, by: -0.15) where over[3] == 0 {
            Thread.sleep(forTimeInterval: 0.5) // A tap right after a crash is ignored.
            game.tap()
            Thread.sleep(forTimeInterval: wait)
            game.tap()
            let tick = over[1]
            over = try game.saved("the end of another run") { $0[6] == 2 && $0[1] > tick }
        }
        try game.reopen()
        try game.snap("4-reopened")
        try game.close()
    }

    @MainActor
    func testSunskipUpdate() throws {
        let game = try Exported("sunskip")
        let before = try game.update()
        game.tap()
        try game.saved("a new run with the old best score") {
            $0[6] == 1 && $0[2] == 0 && $0[3] == before[3]
        }
        try game.snap("6-retry")
        try game.close()
    }

    @MainActor
    func testWispwake() throws {
        let game = try Exported("wispwake")
        try game.open()
        try game.saved("a new game") { $0[2] == 0 && $0[9] == 1 }
        try game.snap("1-new")
        game.tap(spirit: 1)
        try game.saved("100 points for the first note") { $0[2] == 100 && $0[8] == 1 && $0[11] == 1 }
        try game.snap("2-hit")
        for spirit: UInt32 in [2, 2, 1, 2] { game.tap(spirit: spirit) }
        try game.saved("a finished tune") { $0[2] == 500 && $0[7] == 1 && $0[8] == 0 && $0[14] == 5 }
        try game.snap("3-tune")
        try game.reopen()
        try game.snap("4-reopened")
        try game.close()
    }

    @MainActor
    func testWispwakeUpdate() throws {
        let game = try Exported("wispwake")
        let before = try game.update()
        game.tap(spirit: before[9])
        try game.saved("the next note of the same game") {
            $0[2] == before[2] + 100 && $0[3] == before[3] + 1
        }
        try game.snap("6-played")
        try game.close()
    }
}

/// One installed game and its save. examples/sunskip/src/arcade.blood lists the save's words for Sunskip and
/// examples/wispwake/src/frame.blood for Wispwake. Word 1 of both counts ticks.
@MainActor
private struct Exported {
    struct Failure: Error, CustomStringConvertible { let description: String }

    let name: String
    let app: XCUIApplication
    let file: URL
    let evidence: URL
    let lasting: [Int] // Words that stay the same until the next tap.

    init(_ name: String) throws {
        let env = ProcessInfo.processInfo.environment
        guard let saves = env["REND_SAVES"], let evidence = env["REND_EVIDENCE"] else {
            throw XCTSkip("Run tests/ios/export to check the exported games.")
        }
        self.name = name
        self.evidence = URL(fileURLWithPath: evidence)
        app = XCUIApplication(bundleIdentifier: "org.rend." + name)
        file = URL(fileURLWithPath: saves).appendingPathComponent(name + "/checkpoint.bin")
        lasting = name == "sunskip" ? [2, 3, 6, 12, 13, 14] : [2, 3, 7, 8, 9, 11, 12, 14]
        XCUIDevice.shared.orientation = .landscapeLeft
    }

    func open() throws {
        app.launch()
        guard app.wait(for: .runningForeground, timeout: 20) else {
            throw Failure(description: "\(name) did not open")
        }
        guard app.frame.width > app.frame.height else {
            throw Failure(description: "\(name) is not in landscape")
        }
    }

    /// Taps a place on the 960 by 540 stage, which is centered on the screen.
    func tap(_ x: Double = 480, _ y: Double = 270) {
        let screen = app.frame
        let scale = min(screen.width / 960, screen.height / 540)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .withOffset(CGVector(dx: (x - 480) * scale, dy: (y - 270) * scale)).tap()
    }

    func tap(spirit: UInt32) { tap(spirit == 1 ? 345 : 615, 290) }

    func snap(_ shot: String) throws {
        try XCUIScreen.main.screenshot().pngRepresentation
            .write(to: evidence.appendingPathComponent("\(name)-\(shot).png"))
    }

    func read() throws -> [UInt32] {
        let data = try Data(contentsOf: file)
        guard data.count == 128 else {
            throw Failure(description: "\(file.path) has \(data.count) bytes, not 128")
        }
        return data.withUnsafeBytes { $0.bindMemory(to: UInt32.self).map { UInt32(littleEndian: $0) } }
    }

    /// Waits for a checkpoint that passes `test`. The player saves within a second
    /// or so of a tap, and every five seconds otherwise.
    @discardableResult
    func saved(_ what: String, _ test: ([UInt32]) -> Bool) throws -> [UInt32] {
        let end = Date().addingTimeInterval(20)
        while Date() < end {
            if let words = try? read(), test(words) { return words }
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        let last = try read()
        throw Failure(description: "\(name) did not save \(what). Its last save is \(last)")
    }

    /// The same round, with the clock running again.
    @discardableResult
    func continued(_ before: [UInt32], _ when: String) throws -> [UInt32] {
        try saved("the same round \(when)") { after in
            after[1] > before[1] && lasting.allSatisfy { after[$0] == before[$0] }
        }
    }

    /// Freeze the save before the installer compares it byte for byte. Even idle games save their clock.
    func close() throws {
        app.terminate()
        guard app.wait(for: .notRunning, timeout: 10) else {
            throw Failure(description: "\(name) was still running when its save was collected")
        }
    }

    /// Leaves and returns, then ends the app and opens it again.
    func reopen() throws {
        let before = try read()
        XCUIDevice.shared.press(.home)
        guard app.wait(for: .runningBackground, timeout: 3) ||
              app.wait(for: .runningBackgroundSuspended, timeout: 3) else {
            throw Failure(description: "\(name) did not go into the background (state \(app.state.rawValue))")
        }
        let left = try continued(before, "on leaving")
        app.activate()
        try continued(left, "after returning")
        try close()
        let closed = try read()
        try open()
        try continued(closed, "after reopening")
    }

    /// Opens the new version on the old version's save, which it returns.
    func update() throws -> [UInt32] {
        let before = try read()
        try open()
        try continued(before, "after the update")
        try snap("5-updated")
        return before
    }
}
