import SwiftUI

@main
struct INFOtypeApp: App {
    var body: some Scene {
        WindowGroup {
            INFOtypeWebView(url: Config.siteURL)
                .ignoresSafeArea()
                .preferredColorScheme(.light)
        }
    }
}
