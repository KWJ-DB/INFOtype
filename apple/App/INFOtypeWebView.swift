import SwiftUI
import UIKit
import WebKit
import AuthenticationServices

/// Loads INFOtype and performs passkey authentication with Apple's native AuthenticationServices UI.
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
        configuration.userContentController.add(context.coordinator, name: "infotypeAppAuthResult")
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
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "infotypeAppAuthResult")
        uiView.navigationDelegate = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler,
                             ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
        @Binding private var isLoading: Bool
        weak var webView: WKWebView?
        var lastExchangeTicket: String?
        private var authorizationController: ASAuthorizationController?

        init(isLoading: Binding<Bool>) {
            _isLoading = isLoading
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.name == "infotypeAppAuth" {
                startNativeAuthentication()
                return
            }
            guard message.name == "infotypeAppAuthResult",
                  let body = message.body as? [String: Any],
                  let type = body["type"] as? String else { return }
            if type == "error" {
                showError(body["message"] as? String ?? "패스키 요청에 실패했어요.")
            } else if type == "options", let options = body["options"] as? [String: Any] {
                startNativeAssertion(options: options)
            }
        }

        /// Fetch the server challenge in the WKWebView session, then pass the JSON result
        /// back through a script message (evaluateJavaScript doesn't await a Promise).
        private func startNativeAuthentication() {
            let script = """
            (async () => {
              try {
                const response = await fetch('/api/auth/passkey/options', {
                  method: 'POST',
                  credentials: 'include',
                  headers: { 'Content-Type': 'application/json' },
                  body: '{}'
                });
                const body = await response.json();
                if (!response.ok) throw new Error(body.error || '인증 요청을 만들지 못했어요.');
                window.webkit.messageHandlers.infotypeAppAuthResult.postMessage({ type: 'options', options: body });
              } catch (error) {
                window.webkit.messageHandlers.infotypeAppAuthResult.postMessage({
                  type: 'error',
                  message: error && error.message ? error.message : '인증 요청을 만들지 못했어요.'
                });
              }
            })();
            """
            webView?.evaluateJavaScript(script, completionHandler: nil)
        }

        private func startNativeAssertion(options: [String: Any]) {
            guard let challengeString = options["challenge"] as? String,
                  let challenge = Data(base64URLEncoded: challengeString),
                  let rpID = options["rpId"] as? String,
                  rpID == "infotype.pages.dev" else {
                showError("서버의 패스키 설정을 확인할 수 없어요.")
                return
            }

            let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpID)
            let request = provider.createCredentialAssertionRequest(challenge: challenge)
            request.userVerificationPreference = .required
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            authorizationController = controller
            controller.performRequests()
        }

        func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
            guard let assertion = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion else {
                showError("지원하지 않는 패스키 응답이에요.")
                return
            }

            var response: [String: Any] = [
                "clientDataJSON": assertion.rawClientDataJSON.base64URLEncodedString(),
                "authenticatorData": assertion.rawAuthenticatorData.base64URLEncodedString(),
                "signature": assertion.signature.base64URLEncodedString()
            ]
            if let userID = assertion.userID, !userID.isEmpty {
                response["userHandle"] = userID.base64URLEncodedString()
            }
            let credentialID = assertion.credentialID.base64URLEncodedString()
            let payload: [String: Any] = [
                "id": credentialID,
                "rawId": credentialID,
                "type": "public-key",
                "response": response,
                "clientExtensionResults": [:] as [String: Any],
                "authenticatorAttachment": "platform"
            ]

            guard let data = try? JSONSerialization.data(withJSONObject: payload),
                  let json = String(data: data, encoding: .utf8),
                  let jsonLiteralData = try? JSONSerialization.data(withJSONObject: json),
                  let jsonLiteral = String(data: jsonLiteralData, encoding: .utf8) else {
                showError("패스키 응답을 준비하지 못했어요.")
                return
            }

            let script = """
            fetch('/api/auth/passkey/verify', {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: (jsonLiteral)
            }).then(async response => {
              const body = await response.json().catch(() => ({}));
              if (!response.ok) throw new Error(body.error || '패스키 인증에 실패했어요.');
              window.location.replace('/');
            }).catch(error => {
              window.alert(error.message || '패스키 인증에 실패했어요.');
            });
            """
            webView?.evaluateJavaScript(script, completionHandler: nil)
            authorizationController = nil
        }

        func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
            authorizationController = nil
            let nsError = error as NSError
            if nsError.code == ASAuthorizationError.canceled.rawValue {
                showError("패스키 로그인이 취소되었어요.")
            } else {
                showError("패스키 로그인을 완료하지 못했어요.\n\(error.localizedDescription)")
            }
        }

        func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
            if let window = webView?.window { return window }
            return UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }
                .first(where: \.isKeyWindow) ?? UIWindow()
        }

        private func showError(_ message: String) {
            let literalData = try? JSONSerialization.data(withJSONObject: message)
            let literal = literalData.flatMap { String(data: $0, encoding: .utf8) } ?? "\"패스키 인증에 실패했어요.\""
            webView?.evaluateJavaScript("window.alert(\(literal));", completionHandler: nil)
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

private extension Data {
    init?(base64URLEncoded value: String) {
        var base64 = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let remainder = base64.count % 4
        if remainder != 0 { base64 += String(repeating: "=", count: 4 - remainder) }
        self.init(base64Encoded: base64)
    }

    func base64URLEncodedString() -> String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
