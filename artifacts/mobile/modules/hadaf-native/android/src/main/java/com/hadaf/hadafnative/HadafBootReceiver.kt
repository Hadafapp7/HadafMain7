package com.hadaf.hadafnative

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * HadafBootReceiver
 *
 * Ensures that if the device restarts while a Penalty Timer or Focus Session is active,
 * the persisted end timestamp in SharedPreferences is preserved and re-checked as soon
 * as the system finishes booting.
 */
class HadafBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    val action = intent?.action ?: return
    if (action == Intent.ACTION_BOOT_COMPLETED || action == Intent.ACTION_LOCKED_BOOT_COMPLETED) {
      val prefs = context.getSharedPreferences(AppBlockerModule.PREFS_NAME, Context.MODE_PRIVATE)
      val now = System.currentTimeMillis()
      val penaltyActive = prefs.getBoolean(AppBlockerModule.KEY_PENALTY_ACTIVE, false)
      val penaltyEnd = prefs.getLong(AppBlockerModule.KEY_PENALTY_END, 0L)
      if (penaltyActive && now >= penaltyEnd) {
        prefs.edit().putBoolean(AppBlockerModule.KEY_PENALTY_ACTIVE, false).apply()
      }
      val sessionActive = prefs.getBoolean(AppBlockerModule.KEY_ACTIVE, false)
      val sessionEnd = prefs.getLong(AppBlockerModule.KEY_SESSION_END, 0L)
      if (sessionActive && now >= sessionEnd) {
        prefs.edit().putBoolean(AppBlockerModule.KEY_ACTIVE, false).apply()
      }
      val goalActive = prefs.getBoolean(AppBlockerModule.KEY_GOAL_ACTIVE, false)
      val goalEnd = prefs.getLong(AppBlockerModule.KEY_GOAL_END, 0L)
      if (goalActive && now >= goalEnd) {
        prefs.edit()
          .putBoolean(AppBlockerModule.KEY_GOAL_ACTIVE, false)
          .remove(AppBlockerModule.KEY_GOAL_BLOCKED)
          .putLong(AppBlockerModule.KEY_GOAL_END, 0L)
          .apply()
      }
      HadafAccessibilityService.instance?.syncStateFromPrefs()
    }
  }
}
