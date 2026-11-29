import SwiftUI

@main
struct INFOtypeApp: App {
    @State private var isLoading = true
    @State private var authTicket: String?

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
                            Text("CheckIn")
                                .font(.system(size: 25, weight: .bold))
                                .foregroundStyle(Color(hex: 0x20243A))
                        }
                    }
                    .transition(.opacity)
                    .zIndex(1)
                }
            }
            .animation(.easeOut(duration: 0.2), value: isLoading)
            // the iPad is the kiosk at the study café: the whole screen, no clock or bar on top, no home bar
            .statusBarHidden(UIDevice.current.userInterfaceIdiom == .pad)
            .persistentSystemOverlays(UIDevice.current.userInterfaceIdiom == .pad ? .hidden : .automatic)
            .preferredColorScheme(.light)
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
