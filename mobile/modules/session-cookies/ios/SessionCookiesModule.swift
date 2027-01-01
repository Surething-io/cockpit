import ExpoModulesCore
import WebKit

public class SessionCookiesModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SessionCookies")

    AsyncFunction("clear") { (url: URL, promise: Promise) in
      DispatchQueue.main.async {
        let store = WKWebsiteDataStore.default().httpCookieStore
        store.getAllCookies { cookies in
          let group = DispatchGroup()
          for cookie in cookies where cookie.domain == url.host {
            group.enter()
            store.delete(cookie) { group.leave() }
          }
          group.notify(queue: .main) { promise.resolve() }
        }
      }
    }
  }
}
