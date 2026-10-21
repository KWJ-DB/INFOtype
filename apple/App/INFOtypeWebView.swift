import SwiftUI
import UIKit
import WebKit

/// Loads INFOtype and hands passkey authentication off to Safari, where the existing website passkeys work.
struct INFOtypeWebView: UIViewRepresentable {
    let url: URL
    @Binding var isLoading: Bool
    @Binding var authTicket: String?

    func makeCoordinator() -> Coordinator {
        Coordinator(isLoading: $isLoading)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(context.coordinator, name: "infotypeAppAuth")
        let view = WKWebView(frame: .zero, configuration: configuration)
        context.coordinator.webView = view
        view.navigationDelegate = context.coordinator
        view.allowsBackForwardNavigationGestures = true
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.load(URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 45))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        if let ticket = authTicket, !ticket.isEmpty, context.coordinator.lastExchangeTicket != ticket {
            context.coordinator.lastExchangeTicket = ticket
            guard var exchange = URLComponents(
                url: Config.siteURL.appendingPathComponent("api/auth/app-exchange"),
                resolvingAgainstBaseURL: false
            ) else { return }
            exchange.queryItems = [URLQueryItem(name: "ticket", value: ticket)]
            if let exchangeURL = exchange.url {
                view.load(URLRequest(url: exchangeURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45))
                DispatchQueue.main.async { authTicket = nil }
            }
            return
        }
        guard view.url == nil else { return }
        view.load(URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 45))
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "infotypeAppAuth")
        uiView.navigationDelegate = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        @Binding private var isLoading: Bool
        weak var webView: WKWebView?
        var lastExchangeTicket: String?

        init(isLoading: Binding<Bool>) {
            _isLoading = isLoading
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "infotypeAppAuth" else { return }
            startNativeAuthentication()
        }

        /// Use the full Safari browser for WebAuthn, then return to the app through its one-use ticket URL.
        private func startNativeAuthentication() {
            guard var components = URLComponents(url: Config.siteURL, resolvingAgainstBaseURL: false) else { return }
            components.queryItems = (components.queryItems ?? []).filter { $0.name != "native" }
            components.queryItems?.append(URLQueryItem(name: "native", value: "1"))
            guard let authURL = components.url else { return }
            UIApplication.shared.open(authURL, options: [:])
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            isLoading = false
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            isLoading = false
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            isLoading = false
        }
    }
}
