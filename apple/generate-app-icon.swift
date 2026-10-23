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
guard let cg = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: size * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
    fputs("Could not create Core Graphics icon context.\n", stderr)
    exit(1)
}
cg.setAllowsAntialiasing(true)
cg.setShouldAntialias(true)
cg.interpolationQuality = .high
func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat) -> CGColor { CGColor(red: r / 255, green: g / 255, blue: b / 255, alpha: 1) }
func rounded(_ rect: CGRect, radius: CGFloat, fill: CGColor) {
    cg.addPath(CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil))
    cg.setFillColor(fill); cg.fillPath()
}
func line(_ points: [CGPoint], width: CGFloat, stroke: CGColor) {
    let p = CGMutablePath()
    guard let first = points.first else { return }
    p.move(to: first)
    for point in points.dropFirst() { p.addLine(to: point) }
    cg.addPath(p); cg.setStrokeColor(stroke); cg.setLineWidth(width); cg.setLineCap(.round); cg.setLineJoin(.round); cg.strokePath()
}
let tile = CGPath(roundedRect: CGRect(x: 0, y: 0, width: size, height: size), cornerWidth: 300, cornerHeight: 300, transform: nil)
cg.addPath(tile); cg.clip()
let colors = [color(248, 250, 255), color(232, 238, 255)] as CFArray
let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1])!
cg.drawLinearGradient(gradient, start: CGPoint(x: 0, y: CGFloat(size)), end: CGPoint(x: CGFloat(size), y: 0), options: [])
cg.resetClip()
rounded(CGRect(x: 10.5 * scale, y: 9.5 * scale, width: 43 * scale, height: 45 * scale), radius: 13 * scale, fill: color(255, 255, 255))
cg.setFillColor(color(83, 111, 220))
cg.fillEllipse(in: CGRect(x: (22 - 3.5) * scale, y: (64 - 22.5 - 3.5) * scale, width: 7 * scale, height: 7 * scale))
rounded(CGRect(x: (22 - 2.75) * scale, y: (64 - 45) * scale, width: 5.5 * scale, height: 15 * scale), radius: 2.75 * scale, fill: color(64, 89, 199))
line([CGPoint(x: 30 * scale, y: (64 - 23) * scale), CGPoint(x: 42 * scale, y: (64 - 23) * scale)], width: 3.5 * scale, stroke: color(215, 222, 248))
line([CGPoint(x: 30 * scale, y: (64 - 36) * scale), CGPoint(x: 35 * scale, y: (64 - 41) * scale), CGPoint(x: 45 * scale, y: (64 - 30) * scale)], width: 4.5 * scale, stroke: color(37, 185, 148))
guard let image = cg.makeImage() else { fputs("Could not render icon.\n", stderr); exit(1) }
let bitmap = NSBitmapImageRep(cgImage: image)
guard let png = bitmap.representation(using: .png, properties: [:]) else { fputs("Could not encode PNG.\n", stderr); exit(1) }
try Data(png).write(to: URL(fileURLWithPath: output), options: .atomic)
print("Generated 1024x1024 INFOtype checklist icon at \(output)")
