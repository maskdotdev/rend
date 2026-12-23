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
