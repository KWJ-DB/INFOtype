import AppKit
import CoreGraphics
import Foundation

guard CommandLine.arguments.count == 2 else {
    fputs("Usage: swift generate-app-icon.swift output.png\n", stderr)
    exit(2)
}
let output = CommandLine.arguments[1]
let size = 1024
guard let bitmap = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: size,
    pixelsHigh: size,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: false,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
), let context = NSGraphicsContext(bitmapImageRep: bitmap) else {
    fputs("Could not create icon bitmap.\n", stderr)
    exit(1)
}
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = context
context.imageInterpolation = .high
let cg = context.cgContext
cg.setFillColor(CGColor(red: 27.0/255.0, green: 29.0/255.0, blue: 33.0/255.0, alpha: 1))
cg.fill(CGRect(x: 0, y: 0, width: size, height: size))

func capsule(_ rect: CGRect) {
    let path = CGPath(roundedRect: rect, cornerWidth: min(rect.width, rect.height) / 2,
                      cornerHeight: min(rect.width, rect.height) / 2, transform: nil)
    cg.addPath(path)
    cg.setFillColor(CGColor(gray: 1, alpha: 1))
    cg.fillPath()
}
capsule(CGRect(x: 224, y: 690, width: 576, height: 80))
capsule(CGRect(x: 472, y: 338, width: 80, height: 432))
cg.setFillColor(CGColor(red: 47.0/255.0, green: 111.0/255.0, blue: 235.0/255.0, alpha: 1))
cg.fillEllipse(in: CGRect(x: 632, y: 248, width: 144, height: 144))

NSGraphicsContext.restoreGraphicsState()
guard let png = bitmap.representation(using: .png, properties: [:]) else {
    fputs("Could not encode icon PNG.\n", stderr)
    exit(1)
}
try Data(png).write(to: URL(fileURLWithPath: output), options: .atomic)
print("Generated opaque 1024x1024 INFOtype app icon at \(output)")
