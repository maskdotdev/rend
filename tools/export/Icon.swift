// Give iconutil the complete Mac icon set. Keep the pixel grid sharp at full sizes.
import Foundation
import CoreGraphics
import ImageIO

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data("Mac icon: \(message)\n".utf8))
    exit(1)
}

let args = CommandLine.arguments
guard args.count == 3 else { fail("expected an icon.png and a destination .iconset directory") }
let source = URL(fileURLWithPath: args[1])
let folder = URL(fileURLWithPath: args[2])
guard let images = CGImageSourceCreateWithURL(source as CFURL, nil),
      let icon = CGImageSourceCreateImageAtIndex(images, 0, nil),
      let space = CGColorSpace(name: CGColorSpace.sRGB) else { fail("cannot read \(source.path)") }

for base in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let size = base * scale
        let name = "icon_\(base)x\(base)" + (scale == 2 ? "@2x.png" : ".png")
        let file = folder.appendingPathComponent(name)
        if size == icon.width && size == icon.height {
            try FileManager.default.copyItem(at: source, to: file)
            continue
        }
        guard let canvas = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8,
                                     bytesPerRow: 0, space: space,
                                     bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            else { fail("cannot allocate \(name)") }
        canvas.interpolationQuality = size < 128 ? .high : .none
        canvas.draw(icon, in: CGRect(x: 0, y: 0, width: size, height: size))
        guard let raster = canvas.makeImage(),
              let png = CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil)
            else { fail("cannot create \(file.path)") }
        CGImageDestinationAddImage(png, raster, nil)
        guard CGImageDestinationFinalize(png) else { fail("cannot save \(file.path)") }
    }
}
