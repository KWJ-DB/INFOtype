import SwiftUI

@main
struct INFOtypeApp: App {
    @State private var isLoading = true
    @State private var authTicket: String?
    @State private var authStepUpTicket: String?

    var body: some Scene {
        WindowGroup {
            ZStack {
                INFOtypeWebView(url: Config.siteURL, isLoading: $isLoading, authTicket: $authTicket, authStepUpTicket: $authStepUpTicket)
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
            .onOpenURL { url in
                guard url.scheme == "infotype", url.host == "auth",
                      let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return }
                if let stepUp = items.first(where: { $0.name == "stepUpTicket" })?.value, !stepUp.isEmpty {
                    authStepUpTicket = stepUp
                    return
                }
                if let ticket = items.first(where: { $0.name == "ticket" })?.value, !ticket.isEmpty {
                    authTicket = ticket
                }
            }
        }
    }
}
