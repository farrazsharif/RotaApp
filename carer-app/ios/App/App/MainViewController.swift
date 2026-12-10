import Capacitor
import UIKit
import WebKit

// Capacitor 8 does NOT scan the runtime for plugins: CapacitorBridge
// .registerPlugins() only registers the classes listed in the generated
// capacitor.config.json, and that list covers plugin *packages* only.
//
// A plugin defined inside the app target therefore has to be registered by
// hand, or the web layer just gets "plugin is not implemented on ios" - which
// is exactly what the Lock Screen timer hit.
class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(LiveActivityPlugin())
    }

    // Swipe from the left edge to go back, the way every other iOS app works.
    //
    // The app is one WKWebView, so there is no native navigation stack for iOS
    // to animate — but WKWebView keeps its own back/forward list, and React
    // Router's pushState entries go into it. Turning the gesture on therefore
    // walks the same history the on-screen back button does, and iOS renders
    // the interactive drag itself, which a JavaScript handler cannot.
    //
    // Deliberately set here rather than in capacitorDidLoad's bridge call:
    // the web view exists by viewDidLoad, and this is a view concern.
    override func viewDidLoad() {
        super.viewDidLoad()
        webView?.allowsBackForwardNavigationGestures = true
    }
}
