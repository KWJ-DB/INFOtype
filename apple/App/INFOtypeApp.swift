import SwiftUI

@main
struct INFOtypeApp: App {
    @State private var isLoading = true

    var body: some Scene {
        WindowGroup {
            ZStack {
                INFOtypeWebView(url: Config.siteURL, isLoading: $isLoading)
                    .ignoresSafeArea()

                if isLoading {
                    ZStack {
                        Color(hex: 0xF5F6FC).ignoresSafeArea()
                        VStack(spacing: 14) {
                            SiteLogo(size: 76)
                            Text("INFOtype")
                                .font(.system(size: 25, weight: .bold))
                                .foregroundStyle(Color(hex: 0x20243A))
                        }
                    }
                    .transition(.opacity)
                    .zIndex(1)
                }
            }
            .animation(.easeOut(duration: 0.2), value: isLoading)
            .preferredColorScheme(.light)
        }
    }
}
