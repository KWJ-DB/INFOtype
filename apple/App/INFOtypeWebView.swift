import SwiftUI
import UIKit
import WebKit
import AuthenticationServices

/// Hosts INFOtype and starts a system authentication session for web passkey sign-in.
/// This avoids the Associated Domains entitlement, which is unavailable to Personal Teams.
struct INFOtypeWebView: UIViewRepresentable {
    let url: URL
    @Binding var isLoading: Bool
    @Binding var authTicket: String?

    func makeCoordinator() -> Coordinator {
        Coordinator(isLoading: $isLoading, onAuthTicket: { ticket in authTicket = ticket })
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        // Cookies and storage survive app restarts, so the sign-in stays.
        configuration.websiteDataStore = .default()
        // Lets the site know it is inside the app (no per-visit sign-out), even on pages without ?native=1.
        configuration.applicationNameForUserAgent = "INFOtypeApp/1 Mobile/15E148"
        // The barcode scanner shows the camera inside the page, not full screen.
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.userContentController.add(context.coordinator, name: "infotypeAppAuth")
        // the kiosk: screen to black (backlight off) when the student leaves, back on when they return
        configuration.userContentController.add(context.coordinator, name: "infotypeScreen")
        let view = WKWebView(frame: .zero, configuration: configuration)
        context.coordinator.webView = view
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.allowsBackForwardNavigationGestures = true
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.load(URLRequest(url: Self.nativeURL(url), cachePolicy: .useProtocolCachePolicy, timeoutInterval: 45))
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
                print("[INFOtypeAuth] starting app session exchange")
                context.coordinator.isExchangingAppSession = true
                view.load(URLRequest(url: exchangeURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45))
                DispatchQueue.main.async { authTicket = nil }
            }
            return
        }
        guard view.url == nil else { return }
        view.load(URLRequest(url: Self.nativeURL(url), cachePolicy: .useProtocolCachePolicy, timeoutInterval: 45))
    }

    /// The site address with ?native=1, so the web app knows it is inside the app from the first page.
    static func nativeURL(_ url: URL) -> URL {
        guard var c = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url }
        var items = (c.queryItems ?? []).filter { $0.name != "native" }
        items.append(URLQueryItem(name: "native", value: "1"))
        c.queryItems = items
        return c.url ?? url
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "infotypeAppAuth")
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "infotypeScreen")
        uiView.navigationDelegate = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler,
                             ASWebAuthenticationPresentationContextProviding {
        @Binding private var isLoading: Bool
        private let onAuthTicket: (String) -> Void
        weak var webView: WKWebView?
        var lastExchangeTicket: String?
        var isExchangingAppSession = false
        private var webAuthenticationSession: ASWebAuthenticationSession?

        init(isLoading: Binding<Bool>, onAuthTicket: @escaping (String) -> Void) {
            _isLoading = isLoading
            self.onAuthTicket = onAuthTicket
        }

        /// brightness before the kiosk went dark, given back when it wakes
        private var litBrightness: CGFloat?

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.name == "infotypeScreen" {
                let off = (message.body as? [String: Any])?["off"] as? Bool ?? false
                DispatchQueue.main.async {
                    // the app never sleeps on its own: the camera keeps looking, so the screen can come back
                    UIApplication.shared.isIdleTimerDisabled = true
                    if off {
                        if self.litBrightness == nil { self.litBrightness = UIScreen.main.brightness }
                        UIScreen.main.brightness = 0
                    } else if let b = self.litBrightness {
                        UIScreen.main.brightness = max(b, 0.3)
                        self.litBrightness = nil
                    }
                }
                return
            }
            guard message.name == "infotypeAppAuth" else { return }
            print("[INFOtypeAuth] script message received: \(String(describing: message.body))")
            if let payload = message.body as? [String: Any],
               payload["action"] as? String == "sessionStatus" {
                handleSessionStatus(payload["data"] as? [String: Any] ?? [:])
                return
            }
            if let payload = message.body as? [String: Any],
               payload["action"] as? String == "sessionStatusError" {
                handleSessionStatusError(payload["message"] as? String ?? "상태 확인 요청에 실패했어요.")
                return
            }
            if let payload = message.body as? [String: Any],
               payload["action"] as? String == "stepUp",
               let ticket = payload["ticket"] as? String,
               !ticket.isEmpty {
                startWebStepUp(ticket: ticket)
                return
            }
            startWebAuthentication()
        }

        private func handleSessionStatus(_ status: [String: Any]) {
            DispatchQueue.main.async {
                guard self.isExchangingAppSession else { return }
                self.isExchangingAppSession = false
                if status["authenticated"] as? Bool == true {
                    // Keep native=1 in the page URL so the web app bypasses its
                    // browser-tab auto-lock/logout behavior inside this WKWebView.
                    var home = URLComponents(url: Config.siteURL, resolvingAgainstBaseURL: false)
                    var homeQueryItems = home?.queryItems ?? []
                    homeQueryItems.removeAll { $0.name == "native" }
                    homeQueryItems.append(URLQueryItem(name: "native", value: "1"))
                    home?.queryItems = homeQueryItems
                    let homeURL = home?.url ?? Config.siteURL
                    print("[INFOtypeAuth] session verified; loading native home: \(homeURL.absoluteString)")
                    self.webView?.load(URLRequest(url: homeURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45))
                } else {
                    let http = status["httpStatus"].map { String(describing: $0) } ?? "응답 없음"
                    let body = status["bodyPreview"] as? String ?? "응답 본문 없음"
                    self.showError("앱 로그인 세션 확인 실패\n상태 코드: \(http)\n응답: \(body)")
                }
            }
        }

        private func handleSessionStatusError(_ message: String) {
            DispatchQueue.main.async {
                guard self.isExchangingAppSession else { return }
                self.isExchangingAppSession = false
                self.showError("앱 로그인 세션 확인 실패\n\(message)")
            }
        }

        /// WebAuthn runs on the website in Apple's system authentication session.
        /// A one-use ticket returns the signed-in session to this WKWebView.
        private func startWebAuthentication() {
            guard var components = URLComponents(url: Config.siteURL, resolvingAgainstBaseURL: false) else {
                showError("로그인 주소를 준비하지 못했어요.")
                return
            }
            components.queryItems = (components.queryItems ?? []).filter { $0.name != "native" }
            components.queryItems?.append(URLQueryItem(name: "native", value: "1"))
            guard let authURL = components.url else {
                showError("로그인 주소를 준비하지 못했어요.")
                return
            }

            let session = ASWebAuthenticationSession(url: authURL, callbackURLScheme: "infotype") { [weak self] callbackURL, error in
                DispatchQueue.main.async {
                    guard let self else { return }
                    self.webAuthenticationSession = nil
                    print("[INFOtypeAuth] system auth callback. URL=\(callbackURL?.absoluteString ?? "nil"), error=\(error.map { String(describing: $0) } ?? "nil")")
                    if let callbackURL,
                       let ticket = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false)?
                        .queryItems?.first(where: { $0.name == "ticket" })?.value,
                       !ticket.isEmpty {
                        print("[INFOtypeAuth] callback ticket received")
                        self.onAuthTicket(ticket)
                        return
                    }
                    print("[INFOtypeAuth] callback did not contain a ticket")
                    if let error {
                        let nsError = error as NSError
                        if nsError.domain == ASWebAuthenticationSessionError.errorDomain,
                           nsError.code == ASWebAuthenticationSessionError.canceledLogin.rawValue {
                            // Do not silently treat a missing callback ticket as a normal cancel.
                            // Successful passkey verification must return a ticket to the app.
                            self.showError("시스템 로그인 창은 닫혔지만 앱에 로그인 완료 정보가 전달되지 않았어요.\n인증 연결을 다시 확인해야 해요.")
                            return
                        }
                        self.showError("패스키 로그인을 완료하지 못했어요.\n\(error.localizedDescription)")
                    } else {
                        self.showError("로그인 완료 정보를 받지 못했어요. 앱에서 다시 시도해 주세요.")
                    }
                }
            }
            session.presentationContextProvider = self
            print("[INFOtypeAuth] starting ASWebAuthenticationSession: \(authURL.absoluteString)")
            // A fresh browser context ensures the login page performs the app-ticket callback.
            session.prefersEphemeralWebBrowserSession = true
            webAuthenticationSession = session
            if !session.start() {
                webAuthenticationSession = nil
                showError("안전한 로그인 창을 열지 못했어요. 다시 시도해 주세요.")
            }
        }

        /// Run the fresh passkey check on INFOtype's website, then return a one-use result to WKWebView.
        private func startWebStepUp(ticket: String) {
            guard var components = URLComponents(
                url: Config.siteURL.appendingPathComponent("native-step-up"),
                resolvingAgainstBaseURL: false
            ) else {
                dispatchStepUpError("인증 사이트 주소를 준비하지 못했어요.")
                return
            }
            components.queryItems = [URLQueryItem(name: "ticket", value: ticket)]
            guard let authURL = components.url else {
                dispatchStepUpError("인증 사이트 주소를 준비하지 못했어요.")
                return
            }

            let session = ASWebAuthenticationSession(url: authURL, callbackURLScheme: "infotype") { [weak self] callbackURL, error in
                DispatchQueue.main.async {
                    guard let self else { return }
                    self.webAuthenticationSession = nil
                    if let callbackURL,
                       let components = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false),
                       components.host == "step-up",
                       let returnTicket = components.queryItems?.first(where: { $0.name == "ticket" })?.value,
                       !returnTicket.isEmpty {
                        self.dispatchStepUpReturn(returnTicket)
                        return
                    }
                    let message = error?.localizedDescription ?? "사이트에서 인증 완료 정보를 받지 못했어요."
                    self.dispatchStepUpError(message)
                }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = true
            webAuthenticationSession = session
            if !session.start() {
                webAuthenticationSession = nil
                dispatchStepUpError("사이트 인증 창을 열지 못했어요. 다시 저장해 주세요.")
            }
        }

        private func dispatchStepUpReturn(_ ticket: String) {
            guard let data = try? JSONSerialization.data(withJSONObject: ticket),
                  let literal = String(data: data, encoding: .utf8) else {
                dispatchStepUpError("인증 결과를 앱으로 전달하지 못했어요.")
                return
            }
            webView?.evaluateJavaScript(
                "window.dispatchEvent(new CustomEvent('infotype:app-step-up-return', { detail: { ticket: \(literal) } }));"
            ) { _, error in
                if let error {
                    print("[INFOtypeAuth] Could not deliver website step-up ticket: \(error.localizedDescription)")
                }
            }
        }

        private func dispatchStepUpError(_ message: String) {
            guard let data = try? JSONSerialization.data(withJSONObject: message),
                  let literal = String(data: data, encoding: .utf8) else { return }
            webView?.evaluateJavaScript(
                "window.dispatchEvent(new CustomEvent('infotype:app-step-up-error', { detail: { message: \(literal) } }));"
            ) { _, error in
                if let error {
                    print("[INFOtypeAuth] Could not deliver website step-up error: \(error.localizedDescription)")
                }
            }
        }

        func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
            if let window = webView?.window { return window }
            return UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }
                .first(where: \.isKeyWindow) ?? UIWindow()
        }

        /// Camera for the scanner: allowed for INFOtype's own pages (iOS still asks once, using the text in Info.plist).
        @available(iOS 15.0, *)
        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            decisionHandler(origin.host == Config.siteURL.host && type == .camera ? .grant : .prompt)
        }

        func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
            let alert = UIAlertController(title: "INFOtype", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "확인", style: .default) { _ in completionHandler() })
            let controller = webView.window?.rootViewController
            var presenter = controller
            while let presented = presenter?.presentedViewController { presenter = presented }
            if let presenter {
                presenter.present(alert, animated: true) { completionHandler() }
            } else {
                completionHandler()
            }
        }

        private func showError(_ message: String) {
            print("[INFOtypeAuth] ERROR: \(message)")
            DispatchQueue.main.async {
                let alert = UIAlertController(title: "INFOtype 로그인", message: message, preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "확인", style: .default))
                let root = self.webView?.window?.rootViewController
                    ?? UIApplication.shared.connectedScenes
                        .compactMap { $0 as? UIWindowScene }
                        .flatMap { $0.windows }
                        .first(where: \.isKeyWindow)?
                        .rootViewController
                var presenter = root
                while let presented = presenter?.presentedViewController { presenter = presented }
                guard let presenter else {
                    print("[INFOtypeAuth] Cannot present native error alert: no root view controller")
                    return
                }
                presenter.present(alert, animated: true)
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            isLoading = false
            guard isExchangingAppSession else { return }
            // The exchange endpoint redirects to the app's home page. Verify the
            // cookie actually reached WKWebView before silently returning to login.
            // WKWebView evaluateJavaScript cannot return a Promise as a native value.
            // Send the asynchronous fetch result through the script message handler.
            webView.evaluateJavaScript("""
                void fetch('/api/auth/status', { credentials: 'same-origin', cache: 'no-store' })
                  .then(async response => {
                    const body = await response.text();
                    let data = null;
                    try { data = JSON.parse(body); } catch (_) {}
                    window.webkit.messageHandlers.infotypeAppAuth.postMessage({
                      action: 'sessionStatus',
                      data: {
                        httpStatus: response.status,
                        authenticated: data?.authenticated === true,
                        bodyPreview: body.slice(0, 180)
                      }
                    });
                  })
                  .catch(error => {
                    window.webkit.messageHandlers.infotypeAppAuth.postMessage({
                      action: 'sessionStatusError',
                      message: String(error?.message || error)
                    });
                  });
                void 0;
                """) { [weak self] _, error in
                if let error {
                    self?.handleSessionStatusError(error.localizedDescription)
                }
            }
        }

        /// iOS may end the page's process while the app sits in the background. Reload only then,
        /// on the same page, instead of leaving a blank screen.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            if webView.url != nil { webView.reload() } else if let url = lastURL { webView.load(URLRequest(url: url)) }
        }
        var lastURL: URL?

        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
            lastURL = webView.url
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            isLoading = false
            if isExchangingAppSession {
                isExchangingAppSession = false
                showError("로그인 세션 연결에 실패했어요.\n\(error.localizedDescription)")
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            isLoading = false
            if isExchangingAppSession {
                isExchangingAppSession = false
                showError("로그인 세션 연결에 실패했어요.\n\(error.localizedDescription)")
            }
        }
    }
}
