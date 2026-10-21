import SwiftUI

/// INFOtype brand mark, drawn natively so it stays crisp at every size.
struct INFOtypeMark: View {
    var size: CGFloat = 38
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.30, style: .continuous)
                .fill(LinearGradient(colors: [Color(hex: 0x8B9CFF), Color(hex: 0x6B72E8), Color(hex: 0x56C9D6)], startPoint: .topLeading, endPoint: .bottomTrailing))
            VStack(spacing: size * 0.09) {
                HStack(spacing: size * 0.09) {
                    Capsule().fill(.white).frame(width: size * 0.13, height: size * 0.29)
                    Capsule().fill(.white.opacity(0.82)).frame(width: size * 0.13, height: size * 0.43)
                    Capsule().fill(.white).frame(width: size * 0.13, height: size * 0.23)
                }
                .frame(height: size * 0.43, alignment: .center)
                Circle().fill(.white.opacity(0.9)).frame(width: size * 0.12, height: size * 0.12)
            }
        }
        .frame(width: size, height: size)
        .accessibilityLabel("INFOtype")
    }
}
