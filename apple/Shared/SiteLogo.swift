import SwiftUI

/// INFOtype's compact two-tone page mark, mirrored by web/public/favicon.svg.
struct SiteLogo: View {
    var size: CGFloat = 38

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
                .fill(
                    LinearGradient(
                        colors: [Color(hex: 0xF7F8FF), Color(hex: 0xEAF2FF)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )

            LogoPageBracket()
                .stroke(
                    LinearGradient(
                        colors: [Color(hex: 0x91DCC8), Color(hex: 0x69C4AF)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    style: StrokeStyle(lineWidth: size * 0.105, lineCap: .round, lineJoin: .round)
                )
                .frame(width: size * 0.43, height: size * 0.51)
                .offset(x: size * 0.18, y: size * 0.015)

            Circle()
                .fill(
                    LinearGradient(
                        colors: [Color(hex: 0x7897EC), Color(hex: 0x647FD0)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
                .frame(width: size * 0.165, height: size * 0.165)
                .offset(x: -size * 0.18, y: -size * 0.23)

            Capsule()
                .fill(Color(hex: 0x6D89DD))
                .frame(width: size * 0.125, height: size * 0.31)
                .offset(x: -size * 0.18, y: size * 0.16)
        }
        .frame(width: size, height: size)
        .accessibilityLabel("INFOtype")
    }
}

private struct LogoPageBracket: Shape {
    func path(in rect: CGRect) -> Path {
        let left = rect.minX + rect.width * 0.04
        let top = rect.minY + rect.height * 0.06
        let right = rect.maxX - rect.width * 0.04
        let bottom = rect.maxY - rect.height * 0.06
        let radius = min(rect.width, rect.height) * 0.23
        var path = Path()
        path.move(to: CGPoint(x: left, y: top))
        path.addLine(to: CGPoint(x: right - radius, y: top))
        path.addQuadCurve(to: CGPoint(x: right, y: top + radius), control: CGPoint(x: right, y: top))
        path.addLine(to: CGPoint(x: right, y: bottom - radius))
        path.addQuadCurve(to: CGPoint(x: right - radius, y: bottom), control: CGPoint(x: right, y: bottom))
        path.addLine(to: CGPoint(x: left, y: bottom))
        return path
    }
}
