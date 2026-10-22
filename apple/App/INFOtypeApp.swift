import SwiftUI

@main
struct INFOtypeApp: App {
    @State private var isLoading = true
    @State private var authTicket: String?

    init() {
        FeedSync.shared.start()
        Task { await FeedSync.shared.refreshAndSend() }
    }

    var body: some Scene {
        WindowGroup {
            ZStack {
                INFOtypeWebView(url: Config.siteURL, isLoading: $isLoading, authTicket: $authTicket)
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
            .task {
                while !Task.isCancelled {
                    await FeedSync.shared.refreshAndSend()
                    try? await Task.sleep(nanoseconds: 900_000_000_000)
                }
            }
            .onOpenURL { url in
                guard url.scheme == "infotype",
                      url.host == "auth",
                      let ticket = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                        .queryItems?.first(where: { $0.name == "ticket" })?.value,
                      !ticket.isEmpty else { return }
                authTicket = ticket
            }
        }
    }
}
