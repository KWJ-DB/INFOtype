import AppKit
import CoreGraphics
import Foundation

guard CommandLine.arguments.count == 2 else {
    fputs("Usage: swift generate-app-icon.swift output.png\n", stderr)
    exit(2)
}
let output = CommandLine.arguments[1]
let size = 1024
let scale = CGFloat(size) / 64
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
let cg = context.cgContext
cg.setAllowsAntialiasing(true)
cg.setShouldAntialias(true)
cg.interpolationQuality = .high

func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat) -> CGColor {
    CGColor(red: r / 255, green: g / 255, blue: b / 255, alpha: 1)
}
func rounded(_ rect: CGRect, radius: CGFloat, fill: CGColor) {
    let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
    cg.addPath(path)
    cg.setFillColor(fill)
    cg.fillPath()
}

// Pale, full-bleed app tile so the iOS mask never reveals a dark corner.
let tileRect = CGRect(x: 0, y: 0, width: CGFloat(size), height: CGFloat(size))
let tilePath = CGPath(roundedRect: tileRect, cornerWidth: 280, cornerHeight: 280, transform: nil)
cg.addPath(tilePath)
cg.clip()
let colors = [color(247, 248, 255), color(234, 242, 255)] as CFArray
let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1])!
cg.drawLinearGradient(gradient, start: CGPoint(x: 0, y: CGFloat(size)), end: CGPoint(x: CGFloat(size), y: 0), options: [])
cg.resetClip()

// Mint open page bracket, drawn as a single clean stroke.
let mark = CGMutablePath()
mark.move(to: CGPoint(x: 32 * scale, y: (64 - 15.5) * scale))
mark.addLine(to: CGPoint(x: 42.5 * scale, y: (64 - 15.5) * scale))
mark.addCurve(
    to: CGPoint(x: 50 * scale, y: (64 - 23) * scale),
    control1: CGPoint(x: 50 * scale, y: (64 - 15.5) * scale),
    control2: CGPoint(x: 50 * scale, y: (64 - 18.5) * scale)
)
mark.addLine(to: CGPoint(x: 50 * scale, y: (64 - 40) * scale))
mark.addCurve(
    to: CGPoint(x: 42.5 * scale, y: (64 - 47.5) * scale),
    control1: CGPoint(x: 50 * scale, y: (64 - 44.5) * scale),
    control2: CGPoint(x: 47 * scale, y: (64 - 47.5) * scale)
)
mark.addLine(to: CGPoint(x: 32 * scale, y: (64 - 47.5) * scale))
cg.addPath(mark)
cg.setStrokeColor(color(112, 202, 180))
cg.setLineWidth(7 * scale)
cg.setLineCap(.round)
cg.setLineJoin(.round)
cg.strokePath()

// Blue i-stem and dot.
rounded(
    CGRect(x: 16.5 * scale, y: (64 - 47.8) * scale, width: 8 * scale, height: 19 * scale),
    radius: 4 * scale,
    fill: color(109, 137, 221)
)
cg.setFillColor(color(112, 140, 224))
cg.fillEllipse(in: CGRect(x: (20.5 - 5.2) * scale, y: (64 - 17.5 - 5.2) * scale, width: 10.4 * scale, height: 10.4 * scale))

NSGraphicsContext.restoreGraphicsState()
guard let png = bitmap.representation(using: .png, properties: [:]) else {
    fputs("Could not encode icon PNG.\n", stderr)
    exit(1)
}
try Data(png).write(to: URL(fileURLWithPath: output), options: .atomic)
print("Generated 1024x1024 INFOtype page-mark app icon at \(output)")
