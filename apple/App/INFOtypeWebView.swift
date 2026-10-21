import AuthenticationServices
import SwiftUI
import UIKit
import WebKit

/// Loads INFOtype and provides a native authentication-session bridge for passkeys.
struct INFOtypeWebView: UIViewRepresentable {
    let url: URL
    @Binding var isLoading: Bool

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
        guard view.url == nil else { return }
        view.load(URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 45))
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "infotypeAppAuth")
        uiView.navigationDelegate = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler, ASWebAuthenticationPresentationContextProviding {
        @Binding private var isLoading: Bool
        weak var webView: WKWebView?
        private var authSession: ASWebAuthenticationSession?

        init(isLoading: Binding<Bool>) {
            _isLoading = isLoading
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "infotypeAppAuth" else { return }
            startNativeAuthentication()
        }

        private func startNativeAuthentication() {
            guard var components = URLComponents(url: Config.siteURL, resolvingAgainstBaseURL: false) else { return }
            components.queryItems = (components.queryItems ?? []) + [URLQueryItem(name: "native", value: "1")]
            guard let authURL = components.url else { return }

            let session = ASWebAuthenticationSession(url: authURL, callback: .customScheme("infotype")) { [weak self] callbackURL, error in
                guard let self, error == nil, let callbackURL,
                      let ticket = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false)?
                        .queryItems?.first(where: { $0.name == "ticket" })?.value,
                      !ticket.isEmpty,
                      var exchange = URLComponents(url: Config.siteURL.appendingPathComponent("api/auth/app-exchange"), resolvingAgainstBaseURL: false)
                else { return }

                exchange.queryItems = [URLQueryItem(name: "ticket", value: ticket)]
                guard let exchangeURL = exchange.url else { return }
                DispatchQueue.main.async {
                    self.webView?.load(URLRequest(url: exchangeURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45))
                }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            authSession = session
            if !session.start() {
                authSession = nil
            }
        }

        func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
            webView?.window ?? ASPresentationAnchor()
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
