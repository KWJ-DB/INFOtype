import SwiftUI

/// INFOtype mark: white "i" and a mint check on an indigo tile. Keep in sync with web/public/favicon.svg.
struct SiteLogo: View {
    var size: CGFloat = 38

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.24, style: .continuous)
                .fill(LinearGradient(colors: [Color(hex: 0x6A7DF5), Color(hex: 0x3D4FC4)], startPoint: .topLeading, endPoint: .bottomTrailing))
            Circle().fill(Color.white)
                .frame(width: size * 0.163, height: size * 0.163)
                .offset(x: -size * 0.262, y: -size * 0.215)
            Capsule().fill(Color.white)
                .frame(width: size * 0.127, height: size * 0.466)
                .offset(x: -size * 0.262, y: size * 0.17)
            Capsule().fill(Color.white.opacity(0.42))
                .frame(width: size * 0.354, height: size * 0.082)
                .offset(x: size * 0.124, y: -size * 0.204)
            Image(systemName: "checkmark")
                .font(.system(size: size * 0.42, weight: .heavy, design: .rounded))
                .foregroundStyle(Color(hex: 0x6BF0C8))
                .offset(x: size * 0.105, y: size * 0.09)
        }
        .frame(width: size, height: size)
        .accessibilityLabel("INFOtype")
    }
}
