import ExpoModulesCore
import ManagedSettings
import FamilyControls
import DeviceActivity
import UserNotifications
import AVFoundation
import AudioToolbox
import Network
import SwiftUI
import UIKit

/**
 * HadafAppBlockerModule — Full iOS 16+ Swift native module with 1:1 API parity to Android AppBlockerModule.kt
 *
 * Supports iPhone X (iOS 16.0+) through latest iPhone models:
 *   - Screen Time app blocking via FamilyControls + ManagedSettingsStore
 *   - Scheduled goal blocking windows via DeviceActivityCenter
 *   - Native SwiftUI FamilyActivityPicker modal for choosing blocked apps/categories
 *   - Local notifications & focus timer alerts via UNUserNotificationCenter
 *   - 6-second completion alarm sound + vibration via AudioToolbox & UNUserNotificationCenter
 *   - Real-time network connectivity check via NWPathMonitor
 */
@available(iOS 16.0, *)
public class HadafAppBlockerModule: Module {
  private let store = ManagedSettingsStore()
  private let activityCenter = DeviceActivityCenter()
  private let suiteName = "group.in.co.hadaf.app"

  private let keySessionActive = "hadaf_session_active"
  private let keyBlockedBundles = "hadaf_blocked_bundles"
  private let keySessionEndMs = "hadaf_session_end_ms"
  private let keySelection = "hadaf_selection"
  private let keyScheduledBlocks = "hadaf_scheduled_blocks"
  private let keyFcAuthorized = "hadaf_fc_authorized"

  private let networkMonitor = NWPathMonitor()
  private let networkQueue = DispatchQueue(label: "in.co.hadaf.network.monitor")
  private var isNetworkReachable: Bool = true
  private var alarmWorkItem: DispatchWorkItem?
  private var alarmTimer: Timer?

  private var sharedDefaults: UserDefaults {
    UserDefaults(suiteName: suiteName) ?? UserDefaults.standard
  }

  public func definition() -> ModuleDefinition {
    Name("HadafAppBlocker")

    Events("onPhoneNumberFetched")

    OnCreate {
      self.networkMonitor.pathUpdateHandler = { [weak self] path in
        self?.isNetworkReachable = (path.status == .satisfied)
      }
      self.networkMonitor.start(queue: self.networkQueue)
    }

    OnDestroy {
      self.networkMonitor.cancel()
      self.stopAlarmInternal()
    }

    // ── Permission checks (1:1 parity with Android) ────────────────────────

    Function("hasAccessibilityPermission") { () -> Bool in
      return AuthorizationCenter.shared.authorizationStatus == .approved
    }

    Function("openAccessibilitySettings") { () in
      DispatchQueue.main.async {
        if let url = URL(string: UIApplication.openSettingsURLString),
           UIApplication.shared.canOpenURL(url) {
          UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
      }
    }

    // iOS renders native ManagedSettings shields — no overlay permission needed
    Function("hasOverlayPermission") { () -> Bool in true }
    Function("openOverlaySettings")  { () in }

    // ── iOS Native FamilyActivityPicker (Screen Time App Chooser) ──────────

    AsyncFunction("presentAppPicker") { (promise: Promise) in
      DispatchQueue.main.async {
        guard let rootVC = self.topViewController() else {
          promise.reject("ERR_NO_VIEW", "Unable to find active view controller to present app picker")
          return
        }

        let initialSelection = self.loadSavedSelection() ?? FamilyActivitySelection()
        var resolved = false

        let pickerView = HadafFamilyPickerSheet(
          initialSelection: initialSelection,
          onDone: { [weak self] newSelection in
            guard !resolved else { return }
            resolved = true
            self?.saveSelection(newSelection)
            rootVC.dismiss(animated: true) {
              promise.resolve([
                "appCount": newSelection.applicationTokens.count,
                "categoryCount": newSelection.categoryTokens.count,
                "webDomainCount": newSelection.webDomainTokens.count
              ])
            }
          },
          onCancel: {
            guard !resolved else { return }
            resolved = true
            rootVC.dismiss(animated: true) {
              promise.resolve([
                "cancelled": true
              ])
            }
          }
        )

        let hosting = UIHostingController(rootView: pickerView)
        hosting.modalPresentationStyle = .pageSheet
        rootVC.present(hosting, animated: true)
      }
    }

    // ── Session management ─────────────────────────────────────────────────

    AsyncFunction("startSession") { (bundleIds: [String], durationMinutes: Int, promise: Promise) in
      Task {
        // Apply shields from the user's FamilyActivitySelection (selected via Apple's Screen Time picker)
        self.applyStoredShields()

        let now = Date()
        let endDate = now.addingTimeInterval(TimeInterval(max(1, durationMinutes) * 60))
        let endMs = endDate.timeIntervalSince1970 * 1000.0

        self.sharedDefaults.set(true, forKey: self.keySessionActive)
        self.sharedDefaults.set(bundleIds, forKey: self.keyBlockedBundles)
        self.sharedDefaults.set(endMs, forKey: self.keySessionEndMs)

        // Schedule a DeviceActivity interval so iOS automatically ends shields when the timer expires
        let cal = Calendar.current
        let startComps = cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: now)
        let endComps = cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: endDate)
        let schedule = DeviceActivitySchedule(
          intervalStart: startComps,
          intervalEnd: endComps,
          repeats: false
        )
        let activityName = DeviceActivityName("hadaf_focus_session")
        self.activityCenter.stopMonitoring([activityName])
        try? self.activityCenter.startMonitoring(activityName, during: schedule)

        promise.resolve(true)
      }
    }

    AsyncFunction("stopSession") { (promise: Promise) in
      self.clearShields()
      self.activityCenter.stopMonitoring([DeviceActivityName("hadaf_focus_session")])
      self.sharedDefaults.set(false, forKey: self.keySessionActive)
      self.sharedDefaults.removeObject(forKey: self.keyBlockedBundles)
      self.sharedDefaults.removeObject(forKey: self.keySessionEndMs)
      self.dismissNotificationsInternal()
      promise.resolve(true)
    }

    Function("isSessionActive") { () -> Bool in
      let active = self.sharedDefaults.bool(forKey: self.keySessionActive)
      let endMs = self.sharedDefaults.double(forKey: self.keySessionEndMs)
      let nowMs = Date().timeIntervalSince1970 * 1000.0
      if active && nowMs >= endMs {
        self.clearShields()
        self.sharedDefaults.set(false, forKey: self.keySessionActive)
        return false
      }
      return active && nowMs < endMs
    }

    Function("getBlockedPackages") { () -> [String] in
      return self.sharedDefaults.stringArray(forKey: self.keyBlockedBundles) ?? []
    }

    // ── Scheduled blocking windows (Goals) ─────────────────────────────────

    Function("setScheduledBlocks") { (json: String) in
      self.sharedDefaults.set(json, forKey: self.keyScheduledBlocks)
      self.syncScheduledDeviceActivities(from: json)
    }

    Function("clearScheduledBlocks") { () in
      self.sharedDefaults.removeObject(forKey: self.keyScheduledBlocks)
      self.stopAllGoalSchedules()
    }

    Function("getScheduledBlocks") { () -> String in
      return self.sharedDefaults.string(forKey: self.keyScheduledBlocks) ?? "[]"
    }

    // ── Notifications & Completion Alarm ───────────────────────────────────

    Function("requestNotificationPermission") { () in
      UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    }

    Function("showNotification") { (title: String, body: String, sticky: Bool, secondsRemaining: Int) in
      let center = UNUserNotificationCenter.current()
      let safeTitle = title.isEmpty ? "Hadaf" : title

      if !sticky || secondsRemaining <= 0 {
        let content = UNMutableNotificationContent()
        content.title = safeTitle
        content.body = body
        content.sound = .default
        let req = UNNotificationRequest(
          identifier: "hadaf_alert_\(Int(Date().timeIntervalSince1970))",
          content: content,
          trigger: UNTimeIntervalNotificationTrigger(timeInterval: 1, repeats: false)
        )
        center.add(req, withCompletionHandler: nil)
        return
      }

      // Schedule a completion notification at `secondsRemaining` so the user is notified even in background
      let completeContent = UNMutableNotificationContent()
      completeContent.title = "Session Complete ⏰"
      completeContent.body = body.isEmpty ? "Your Hadaf focus timer has finished!" : body
      completeContent.sound = .default
      let completeReq = UNNotificationRequest(
        identifier: "hadaf_timer_complete",
        content: completeContent,
        trigger: UNTimeIntervalNotificationTrigger(timeInterval: TimeInterval(max(1, secondsRemaining)), repeats: false)
      )
      center.removePendingNotificationRequests(withIdentifiers: ["hadaf_timer_complete"])
      center.add(completeReq, withCompletionHandler: nil)
    }

    Function("dismissNotification") { () in
      self.dismissNotificationsInternal()
    }

    Function("playCompletionAlarm") { (title: String, body: String) in
      self.stopAlarmInternal()

      // Play iOS system alarm chime + vibration (auto-stops after 6 seconds like Android)
      DispatchQueue.main.async {
        try? AVAudioSession.sharedInstance().setCategory(.playback, options: [.mixWithOthers])
        try? AVAudioSession.sharedInstance().setActive(true)

        let playBeat = {
          AudioServicesPlaySystemSound(1005) // Standard iOS alarm alert sound
          AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
        }
        playBeat()

        self.alarmTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { _ in
          playBeat()
        }

        let stopWork = DispatchWorkItem { [weak self] in
          self?.stopAlarmInternal()
        }
        self.alarmWorkItem = stopWork
        DispatchQueue.main.asyncAfter(deadline: .now() + 6.0, execute: stopWork)
      }

      // Also post a high-priority local notification
      let content = UNMutableNotificationContent()
      content.title = title.isEmpty ? "Session Completed ⏰" : title
      content.body = body.isEmpty ? "Your timer is complete!" : body
      content.sound = .default
      let req = UNNotificationRequest(
        identifier: "hadaf_completion_alarm",
        content: content,
        trigger: UNTimeIntervalNotificationTrigger(timeInterval: 0.5, repeats: false)
      )
      UNUserNotificationCenter.current().add(req, withCompletionHandler: nil)
    }

    Function("stopCompletionAlarm") { () in
      self.stopAlarmInternal()
    }

    // ── Phone Number Hint (Android-only; safe no-ops on iOS) ───────────────

    Function("getDevicePhoneNumber") { () -> String in "" }
    Function("requestPhoneNumberHint") { () -> Bool in false }

    // ── Network connectivity check (1:1 parity with Android) ───────────────

    Function("isNetworkConnected") { () -> Bool in
      return self.isNetworkReachable
    }
  }

  // ── Private Helpers ──────────────────────────────────────────────────────

  private func loadSavedSelection() -> FamilyActivitySelection? {
    guard let data = sharedDefaults.data(forKey: keySelection) else { return nil }
    return try? JSONDecoder().decode(FamilyActivitySelection.self, from: data)
  }

  private func saveSelection(_ selection: FamilyActivitySelection) {
    if let data = try? JSONEncoder().encode(selection) {
      sharedDefaults.set(data, forKey: keySelection)
    }
  }

  private func applyStoredShields() {
    guard let selection = loadSavedSelection() else { return }
    if !selection.applicationTokens.isEmpty {
      store.shield.applications = selection.applicationTokens
    }
    if !selection.categoryTokens.isEmpty {
      store.shield.applicationCategories = .specific(selection.categoryTokens)
    }
    if !selection.webDomainTokens.isEmpty {
      store.shield.webDomains = selection.webDomainTokens
    }
  }

  private func clearShields() {
    store.shield.applications = nil
    store.shield.applicationCategories = nil
    store.shield.webDomains = nil
  }

  private func dismissNotificationsInternal() {
    let ids = ["hadaf_live_timer", "hadaf_timer_complete"]
    let center = UNUserNotificationCenter.current()
    center.removePendingNotificationRequests(withIdentifiers: ids)
    center.removeDeliveredNotifications(withIdentifiers: ids)
  }

  private func stopAlarmInternal() {
    DispatchQueue.main.async {
      self.alarmWorkItem?.cancel()
      self.alarmWorkItem = nil
      self.alarmTimer?.invalidate()
      self.alarmTimer = nil
    }
  }

  private func stopAllGoalSchedules() {
    let existing = activityCenter.activities.filter { $0.rawValue.hasPrefix("hadaf_goal_") }
    if !existing.isEmpty {
      activityCenter.stopMonitoring(existing)
    }
  }

  private func syncScheduledDeviceActivities(from json: String) {
    stopAllGoalSchedules()
    guard let data = json.data(using: .utf8),
          let items = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]
    else { return }

    let nowMs = Date().timeIntervalSince1970 * 1000.0
    let cal = Calendar.current

    for (idx, item) in items.prefix(15).enumerated() {
      guard let startMs = item["start"] as? Double,
            let endMs = item["end"] as? Double,
            endMs > nowMs
      else { continue }

      let startDate = Date(timeIntervalSince1970: max(startMs, nowMs) / 1000.0)
      let endDate = Date(timeIntervalSince1970: endMs / 1000.0)
      let startComps = cal.dateComponents([.year, .month, .day, .hour, .minute], from: startDate)
      let endComps = cal.dateComponents([.year, .month, .day, .hour, .minute], from: endDate)

      let schedule = DeviceActivitySchedule(
        intervalStart: startComps,
        intervalEnd: endComps,
        repeats: false
      )
      let id = (item["id"] as? String) ?? "w\(idx)"
      let name = DeviceActivityName("hadaf_goal_\(id)")
      try? activityCenter.startMonitoring(name, during: schedule)
    }
  }

  private func topViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let keyWindow = scenes.flatMap { $0.windows }.first { $0.isKeyWindow }
    var top = keyWindow?.rootViewController
    while let presented = top?.presentedViewController {
      top = presented
    }
    return top
  }
}

// ── SwiftUI Sheet Wrapper for Apple's FamilyActivityPicker ──────────────────

@available(iOS 16.0, *)
private struct HadafFamilyPickerSheet: View {
  @State private var selection: FamilyActivitySelection
  let onDone: (FamilyActivitySelection) -> Void
  let onCancel: () -> Void

  init(
    initialSelection: FamilyActivitySelection,
    onDone: @escaping (FamilyActivitySelection) -> Void,
    onCancel: @escaping () -> Void
  ) {
    _selection = State(initialValue: initialSelection)
    self.onDone = onDone
    self.onCancel = onCancel
  }

  var body: some View {
    NavigationView {
      FamilyActivityPicker(selection: $selection)
        .navigationTitle("Apps to Block")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel", action: onCancel)
          }
          ToolbarItem(placement: .confirmationAction) {
            Button("Save") {
              onDone(selection)
            }
            .fontWeight(.bold)
          }
        }
    }
  }
}
