import SwiftUI

/// Current INFOtype checklist mark. Keep in sync with web/public/favicon.svg.
struct SiteLogo: View {
    var size: CGFloat = 38

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.30, style: .continuous)
                .fill(LinearGradient(colors: [Color(hex: 0xF8FAFF), Color(hex: 0xE8EEFF)], startPoint: .topLeading, endPoint: .bottomTrailing))
            RoundedRectangle(cornerRadius: size * 0.20, style: .continuous)
                .fill(Color.white)
                .overlay(RoundedRectangle(cornerRadius: size * 0.20, style: .continuous).stroke(Color(hex: 0xDFE6FF), lineWidth: max(0.7, size * 0.019)))
                .frame(width: size * 0.672, height: size * 0.703)
            Circle()
                .fill(LinearGradient(colors: [Color(hex: 0x637FF0), Color(hex: 0x4059C7)], startPoint: .topLeading, endPoint: .bottomTrailing))
                .frame(width: size * 0.109, height: size * 0.109)
                .offset(x: -size * 0.156, y: -size * 0.148)
            Capsule().fill(Color(hex: 0x5069D8))
                .frame(width: size * 0.086, height: size * 0.234)
                .offset(x: -size * 0.156, y: size * 0.203)
            Capsule().fill(Color(hex: 0xD7DEF8))
                .frame(width: size * 0.188, height: size * 0.055)
                .offset(x: size * 0.156, y: -size * 0.148)
            Image(systemName: "checkmark")
                .font(.system(size: size * 0.27, weight: .bold, design: .rounded))
                .foregroundStyle(LinearGradient(colors: [Color(hex: 0x55D9B7), Color(hex: 0x25B994)], startPoint: .topLeading, endPoint: .bottomTrailing))
                .offset(x: size * 0.125, y: size * 0.063)
        }
        .frame(width: size, height: size)
        .accessibilityLabel("INFOtype")
    }
}
