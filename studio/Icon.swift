// Draw the R from docs/rend.svg on a Mac icon, sharp at each size that iconutil wants.
import CoreGraphics
import Foundation
import ImageIO

let folder = URL(fileURLWithPath: CommandLine.arguments[1])
let space = CGColorSpace(name: CGColorSpace.sRGB)!
func ink(_ rgb: Int) -> CGColor {
    CGColor(colorSpace: space, components: [16, 8, 0].map { CGFloat(rgb >> $0 & 255) / 255 } + [1])!
}

let outer: [(CGFloat, CGFloat)] = [(0, 0), (106, 0), (124, 17), (124, 44), (108, 61), (96, 61), (130, 100), (88, 100),
    (58, 70), (48, 100), (0, 100), (68, 41), (92, 41), (92, 24), (20, 24), (53, 40), (0, 93)]
let letter = CGMutablePath()
letter.addLines(between: outer.map { CGPoint(x: $0.0, y: $0.1) })
letter.closeSubpath()
var slant = CGAffineTransform(a: 1, b: 0, c: -0.32, d: 1, tx: 0, ty: 0)
let mark = letter.copy(using: &slant)!, bounds = mark.boundingBox

for base in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let size = base * scale
        let c = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        // Lay it out on Apple's 1024 grid with the origin at the top left.
        c.scaleBy(x: CGFloat(size) / 1024, y: -CGFloat(size) / 1024)
        c.translateBy(x: 0, y: -1024)
        c.saveGState()
        c.addPath(CGPath(roundedRect: CGRect(x: 100, y: 100, width: 824, height: 824), cornerWidth: 185, cornerHeight: 185, transform: nil))
        c.clip()
        let shade = CGGradient(colorsSpace: space, colors: [ink(0x30333d), ink(0x0f1116)] as CFArray, locations: [0, 1])!
        c.drawLinearGradient(shade, start: CGPoint(x: 0, y: 100), end: CGPoint(x: 0, y: 924), options: [])
        c.restoreGState()
        let zoom = 600 / bounds.width
        c.translateBy(x: 512 - bounds.midX * zoom, y: 512 - bounds.midY * zoom)
        c.scaleBy(x: zoom, y: zoom)
        c.addPath(mark)
        c.setFillColor(ink(0xff3349))
        c.fillPath()
        let file = folder.appendingPathComponent("icon_\(base)x\(base)" + (scale == 2 ? "@2x.png" : ".png"))
        let png = CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil)!
        CGImageDestinationAddImage(png, c.makeImage()!, nil)
        guard CGImageDestinationFinalize(png) else { fatalError("Could not write \(file.path)") }
    }
}
