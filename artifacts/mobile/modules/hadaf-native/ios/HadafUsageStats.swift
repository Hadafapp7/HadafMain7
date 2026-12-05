import ExpoModulesCore
import DeviceActivity
import ManagedSettings
import FamilyControls
import UIKit

/**
 * HadafUsageStatsModule — Full iOS 16+ Swift native module with 1:1 API parity to Android UsageStatsModule.kt
 *
 * Uses Apple's FamilyControls + DeviceActivity framework (iOS 16.0+, iPhone X through iPhone 18).
 * Reads shared Screen Time summaries written to the App Group UserDefaults by Hadaf extensions.
 */
@available(iOS 16.0, *)
public class HadafUsageStatsModule: Module {
  private let suiteName = "group.in.co.hadaf.app"
  private let keyFcAuthorized = "hadaf_fc_authorized"

  private var sharedDefaults: UserDefaults {
    UserDefaults(suiteName: suiteName) ?? UserDefaults.standard
  }

  public func definition() -> ModuleDefinition {
    Name("HadafUsageStats")

    // Check if FamilyControls authorization has been granted
    Function("hasUsagePermission") { () -> Bool in
      return AuthorizationCenter.shared.authorizationStatus == .approved
    }

    // Request Screen Time authorization — presents Apple's native system consent sheet
    AsyncFunction("requestUsagePermission") { (promise: Promise) in
      Task {
        do {
          try await AuthorizationCenter.shared.requestAuthorization(for: .individual)
          UserDefaults.standard.set(true, forKey: self.keyFcAuthorized)
          promise.resolve(true)
        } catch {
          promise.reject("ERR_AUTH", error.localizedDescription)
        }
      }
    }

    // Fallback to iOS Settings (API parity with Android)
    Function("openUsageAccessSettings") { () in
      DispatchQueue.main.async {
        if let url = URL(string: UIApplication.openSettingsURLString),
           UIApplication.shared.canOpenURL(url) {
          UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
      }
    }

    // Return per-app usage stats for the last N days stored in App Group UserDefaults
    AsyncFunction("getUsageStats") { (days: Int, promise: Promise) in
      let key = "hadaf_usage_\(days)d"
      if let data = self.sharedDefaults.data(forKey: key),
         let decoded = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
        promise.resolve(decoded)
      } else {
        promise.resolve([[String: Any]]())
      }
    }

    // Return per-day app usage breakdown for the last N days (parity with Android UsageStatsModule)
    AsyncFunction("getDailyUsageBreakdown") { (days: Int, promise: Promise) in
      let key = "hadaf_daily_breakdown_\(days)d"
      if let data = self.sharedDefaults.data(forKey: key),
         let decoded = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
        promise.resolve(decoded)
      } else {
        promise.resolve([[String: Any]]())
      }
    }

    // Return installed/selected app metadata (iOS sandboxes installed app enumeration;
    // returns any cached metadata or empty array so JS falls back to Apple's FamilyActivityPicker)
    AsyncFunction("getInstalledApps") { (promise: Promise) in
      if let data = self.sharedDefaults.data(forKey: "hadaf_installed_apps"),
         let decoded = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
        promise.resolve(decoded)
      } else {
        promise.resolve([[String: Any]]())
      }
    }

    // Return peak continuous social usage window if recorded by DeviceActivity extension
    AsyncFunction("getPeakSocialUsageWindow") { (promise: Promise) in
      if let data = self.sharedDefaults.data(forKey: "hadaf_peak_window"),
         let decoded = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
        promise.resolve(decoded)
      } else {
        promise.resolve(nil)
      }
    }
  }
}
