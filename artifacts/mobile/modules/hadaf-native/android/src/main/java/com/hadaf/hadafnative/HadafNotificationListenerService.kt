package com.hadaf.hadafnative

import android.content.ComponentName
import android.content.Context
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.text.TextUtils
import org.json.JSONArray

/**
 * HadafNotificationListenerService
 *
 * Silently cancels notifications from any app that is currently blocked by:
 *   1. An active Focus Session
 *   2. An active Penalty Timer (DoomScore or Mid-Session Forfeit)
 *   3. An active Scheduled Goal Window
 */
class HadafNotificationListenerService : NotificationListenerService() {

  companion object {
    var instance: HadafNotificationListenerService? = null
      private set

    fun isEnabled(ctx: Context): Boolean {
      val expected = ComponentName(ctx, HadafNotificationListenerService::class.java)
      val flat = Settings.Secure.getString(ctx.contentResolver, "enabled_notification_listeners")
        ?: return false
      val splitter = TextUtils.SimpleStringSplitter(':')
      splitter.setString(flat)
      while (splitter.hasNext()) {
        val cn = ComponentName.unflattenFromString(splitter.next())
        if (cn != null && cn == expected) return true
      }
      return false
    }
  }

  override fun onListenerConnected() {
    super.onListenerConnected()
    instance = this
    purgeBlockedNotifications()
  }

  override fun onListenerDisconnected() {
    instance = null
    super.onListenerDisconnected()
  }

  override fun onDestroy() {
    instance = null
    super.onDestroy()
  }

  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    val notification = sbn ?: return
    val pkg = notification.packageName ?: return
    if (pkg == packageName) return

    if (isPackageCurrentlyBlocked(pkg)) {
      try {
        cancelNotification(notification.key)
      } catch (_: Exception) {}
    }
  }

  /** Immediately sweeps any already-visible notifications from currently blocked apps. */
  fun purgeBlockedNotifications() {
    try {
      val active = activeNotifications ?: return
      for (sbn in active) {
        val pkg = sbn.packageName ?: continue
        if (pkg == packageName) continue
        if (isPackageCurrentlyBlocked(pkg)) {
          try {
            cancelNotification(sbn.key)
          } catch (_: Exception) {}
        }
      }
    } catch (_: Exception) {}
  }

  private fun isPackageCurrentlyBlocked(pkg: String): Boolean {
    val prefs = getSharedPreferences(AppBlockerModule.PREFS_NAME, Context.MODE_PRIVATE)
    val now = System.currentTimeMillis()

    // 1. Active Penalty Timer
    val penaltyActive = prefs.getBoolean(AppBlockerModule.KEY_PENALTY_ACTIVE, false)
    val penaltyEnd = prefs.getLong(AppBlockerModule.KEY_PENALTY_END, 0L)
    if (penaltyActive && now < penaltyEnd) {
      val penaltyPkgs = prefs.getStringSet(AppBlockerModule.KEY_PENALTY_BLOCKED, emptySet())
      if (penaltyPkgs != null && penaltyPkgs.contains(pkg)) return true
    }

    // 2. Active Focus Session
    val sessionActive = prefs.getBoolean(AppBlockerModule.KEY_ACTIVE, false)
    val sessionEnd = prefs.getLong(AppBlockerModule.KEY_SESSION_END, 0L)
    if (sessionActive && now < sessionEnd) {
      val blockedPkgs = prefs.getStringSet(AppBlockerModule.KEY_BLOCKED, emptySet())
      if (blockedPkgs != null && blockedPkgs.contains(pkg)) return true
    }

    // 2b. Active Goal Session
    val goalActive = prefs.getBoolean(AppBlockerModule.KEY_GOAL_ACTIVE, false)
    val goalEnd = prefs.getLong(AppBlockerModule.KEY_GOAL_END, 0L)
    if (goalActive && now < goalEnd) {
      val goalPkgs = prefs.getStringSet(AppBlockerModule.KEY_GOAL_BLOCKED, emptySet())
      if (goalPkgs != null && goalPkgs.contains(pkg)) return true
    }

    // 3. Scheduled Goal Windows
    try {
      val raw = prefs.getString(AppBlockerModule.KEY_SCHEDULED, null)
      if (!raw.isNullOrEmpty()) {
        val windows = JSONArray(raw)
        for (i in 0 until windows.length()) {
          val w = windows.optJSONObject(i) ?: continue
          val start = w.optLong("start", 0L)
          val end = w.optLong("end", 0L)
          if (now < start || now >= end) continue
          val pkgs = w.optJSONArray("pkgs") ?: continue
          for (j in 0 until pkgs.length()) {
            if (pkgs.optString(j) == pkg) return true
          }
        }
      }
    } catch (_: Exception) {}

    return false
  }
}
