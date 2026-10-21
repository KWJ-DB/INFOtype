import SwiftUI

/// Matches the site's web/public/favicon.svg using native shapes.
struct SiteLogo: View {
    var size: CGFloat = 38

    var body: some View {
        ZStack(alignment: .topLeading) {
            RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
                .fill(Color(hex: 0x1B1D21))
            Capsule()
                .fill(.white)
                .frame(width: size * 36 / 64, height: size * 5 / 64)
                .offset(x: size * 14 / 64, y: size * 16 / 64)
            Capsule()
                .fill(.white)
                .frame(width: size * 5 / 64, height: size * 27 / 64)
                .offset(x: size * 29.5 / 64, y: size * 21 / 64)
            Circle()
                .fill(Color(hex: 0x2F6FEB))
                .frame(width: size * 9 / 64, height: size * 9 / 64)
                .offset(x: size * 39.5 / 64, y: size * 39.5 / 64)
        }
        .frame(width: size, height: size)
        .accessibilityLabel("INFOtype")
    }
}
