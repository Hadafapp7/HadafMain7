package com.hadaf.hadafnative

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.text.TextUtils
import android.view.accessibility.AccessibilityEvent
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * HadafAccessibilityService
 *
 * Persistent background engine for Hadaf:
 *  1. Enforces Focus Session, Scheduled Goal, and Penalty Timer app blocking (even if Hadaf is removed from recents, offline, or after reboot).
 *  2. Deep-links blocked app attempts directly to the exact active screen:
 *       - Penalty active  -> mobile://penalty
 *       - Focus active    -> mobile://focus
 *       - Goal active     -> mobile://goals
 *  3. Auto-expires Focus Sessions & Penalty Timers on a 1-second background ticker and fires the completion alarm + notification even when Hadaf is closed.
 *  4. Runs the Continuous DoomScore Engine (+1 pt/min while continuously using social media, -0.5 pt/min when off social media).
 *  5. Renders the dynamic Black & White DoomScore Mini-Player ONLY on doomscrolling social media apps.
 *  6. Enforces the 1-minute quit warning (with 3x vibration & duration warning) -> 1h (1st/2nd) or 3h (3rd+) Social Media + Browser Penalty.
 */
class HadafAccessibilityService : AccessibilityService() {

  companion object {
    var instance: HadafAccessibilityService? = null
      private set

    // Doomscrolling social media apps where the Mini-Player appears & DoomScore rises
    val DOOMSCROLL_SOCIAL_PACKAGES = setOf(
      "com.instagram.android",
      "com.snapchat.android",
      "com.google.android.youtube",
      "com.zhiliaoapp.musically",
      "com.ss.android.ugc.trill",
      "com.facebook.katana",
      "com.facebook.lite",
      "com.twitter.android",
      "com.reddit.frontpage",
      "com.instagram.barcelona", // Threads
      "tv.twitch.android.app",
      "com.pinterest",
      "com.discord",
      "in.mohalla.sharechat",
      "in.mohalla.video" // Moj
    )

    // Social media packages blocked during Forfeit Penalty (30m + 5m per repeat)
    val ALL_SOCIAL_PACKAGES = DOOMSCROLL_SOCIAL_PACKAGES + setOf(
      "com.whatsapp",
      "com.whatsapp.w4b",
      "org.telegram.messenger",
      "com.linkedin.android"
    )

    // Browser packages additionally blocked during DoomScore Penalty (1h / 3h)
    val ALL_BROWSER_PACKAGES = setOf(
      "com.android.chrome",
      "com.brave.browser",
      "org.mozilla.firefox",
      "com.sec.android.app.sbrowser",
      "com.opera.browser",
      "com.opera.mini.native",
      "com.microsoft.emmx",
      "com.duckduckgo.mobile.android",
      "com.UCMobile.intl",
      "com.kiwibrowser.browser",
      "com.vivaldi.browser"
    )

    fun isEnabled(ctx: Context): Boolean {
      val expectedComponent = ComponentName(ctx, HadafAccessibilityService::class.java)
      val enabledServices = Settings.Secure.getString(
        ctx.contentResolver,
        Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
      ) ?: return false
      val colonSplitter = TextUtils.SimpleStringSplitter(':')
      colonSplitter.setString(enabledServices)
      while (colonSplitter.hasNext()) {
        val componentName = ComponentName.unflattenFromString(colonSplitter.next())
        if (componentName != null && componentName == expectedComponent) return true
      }
      return false
    }
  }

  private var blockedPackages: Set<String> = emptySet()
  private var sessionEndMs: Long = 0L
  private var penaltyBlockedPackages: Set<String> = emptySet()
  private var penaltyEndMs: Long = 0L
  private var lastRedirectMs: Long = 0L

  private var currentForegroundPkg: String = ""
  private var doomScoreFloat: Float = 0f
  private var doomTarget: Int = 60
  private var lastDoomPersistMs: Long = 0L

  // 1-minute quit warning state
  private var warningActive: Boolean = false
  private var warningDeadlineMs: Long = 0L
  private var warningPenaltyHours: Int = 1

  private lateinit var prefs: SharedPreferences
  private lateinit var miniPlayer: HadafDoomMiniPlayer
  private val mainHandler = Handler(Looper.getMainLooper())
  private val prefChangeListener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ ->
    syncStateFromPrefs()
  }

  private val backgroundTicker = object : Runnable {
    override fun run() {
      try {
        onOneSecondTick()
      } catch (_: Exception) {}
      mainHandler.postDelayed(this, 1000L)
    }
  }

  override fun onCreate() {
    super.onCreate()
    instance = this
    prefs = getSharedPreferences(AppBlockerModule.PREFS_NAME, Context.MODE_PRIVATE)
    prefs.registerOnSharedPreferenceChangeListener(prefChangeListener)
    miniPlayer = HadafDoomMiniPlayer(this) {
      // Tapping the mini-player redirects the user directly into Hadaf!
      lastRedirectMs = 0L
      val now = System.currentTimeMillis()
      val targetUri = when {
        penaltyEndMs > now -> "mobile://penalty"
        sessionEndMs > now -> "mobile://(tabs)/focus"
        else -> "mobile://(tabs)"
      }
      redirectToHadaf(targetUri, now)
    }
    syncStateFromPrefs()
    restoreDoomScoreWithOfflineDecay()
    mainHandler.post(backgroundTicker)
  }

  override fun onServiceConnected() {
    val info = AccessibilityServiceInfo().apply {
      eventTypes = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED or
                   AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED
      feedbackType = AccessibilityServiceInfo.FEEDBACK_GENERIC
      flags = AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS
      notificationTimeout = 50
    }
    serviceInfo = info
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    val evType = event?.eventType ?: return
    if (evType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
        evType != AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED) return
    val pkg = event.packageName?.toString() ?: return

    // CRITICAL: Ignore events emitted by our own floating mini-player overlay!
    // Only treat Hadaf as the active app when rootInActiveWindow confirms Hadaf's Activity is actually in front.
    if (pkg == packageName) {
      val rootPkg = try { rootInActiveWindow?.packageName?.toString() } catch (_: Exception) { null }
      if (rootPkg == packageName) {
        currentForegroundPkg = packageName
        miniPlayer.hide(immediate = true)
      }
      return
    }

    // Ignore transient system UI / keyboard / popup packages so they never overwrite foreground app or flicker the pill
    if (isTransientSystemPkg(pkg)) {
      return
    }

    // Only update foreground app & mini-player visibility on real window switches (TYPE_WINDOW_STATE_CHANGED)
    if (evType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
      currentForegroundPkg = pkg
    }

    val now = System.currentTimeMillis()

    // 1) Active Penalty Timer (highest priority -> deep link straight to /penalty)
    if (penaltyEndMs > 0L) {
      if (now >= penaltyEndMs) {
        onPenaltyExpired()
      } else if (penaltyBlockedPackages.contains(pkg)) {
        miniPlayer.hide(immediate = true)
        redirectToHadaf("mobile://penalty", now)
        return
      }
    }

    // 2) Active Focus Session (-> deep link straight to /(tabs)/focus)
    if (sessionEndMs > 0L) {
      if (now >= sessionEndMs) {
        onSessionExpiredInBackground()
      } else if (blockedPackages.contains(pkg)) {
        miniPlayer.hide(immediate = true)
        redirectToHadaf("mobile://(tabs)/focus", now)
        return
      }
    }

    // 3) Scheduled Goal Window (-> deep link straight to /(tabs)/goals)
    if (isInScheduledWindow(pkg, now)) {
      miniPlayer.hide(immediate = true)
      redirectToHadaf("mobile://(tabs)/goals", now)
      return
    }

    // 4) Show/hide dynamic DoomScore Mini-Player ONLY on real window state changes (never on noisy content events!)
    if (evType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
      if (isDoomscrollApp(pkg)) {
        val warnLeft = if (warningActive) max(0, ((warningDeadlineMs - now + 500L) / 1000L).toInt()) else 0
        miniPlayer.showOrUpdate(doomScoreFloat.roundToInt(), doomTarget, warnLeft)
      } else {
        miniPlayer.hide(immediate = false)
      }
    }
  }

  override fun onInterrupt() {}

  override fun onDestroy() {
    mainHandler.removeCallbacks(backgroundTicker)
    try { prefs.unregisterOnSharedPreferenceChangeListener(prefChangeListener) } catch (_: Exception) {}
    miniPlayer.destroy()
    persistDoomScore()
    instance = null
    super.onDestroy()
  }

  // ── 1-Second Background Ticker (survives recents kill, offline, screen off/on) ──

  private fun onOneSecondTick() {
    val now = System.currentTimeMillis()

    // 1. Auto-expire Penalty Timer at exact end timestamp
    if (penaltyEndMs > 0L && now >= penaltyEndMs) {
      onPenaltyExpired()
    }

    // 2. Auto-expire Focus Session at exact end timestamp (even if Hadaf was swiped from recents!)
    if (sessionEndMs > 0L && now >= sessionEndMs) {
      onSessionExpiredInBackground()
    }

    // 2.5 Keep persistent, un-dismissable live timer notification firmly pinned in the status bar
    // (survives removing Hadaf from recents, offline mode, and immediately re-pins if user tries to swipe it away!)
    if (penaltyEndMs > now) {
      val remSecs = ((penaltyEndMs - now + 500L) / 1000L).toInt().coerceAtLeast(1)
      updatePinnedTimerNotification(isPenalty = true, remSecs = remSecs, endMs = penaltyEndMs)
    } else if (sessionEndMs > now) {
      val remSecs = ((sessionEndMs - now + 500L) / 1000L).toInt().coerceAtLeast(1)
      updatePinnedTimerNotification(isPenalty = false, remSecs = remSecs, endMs = sessionEndMs)
    }

    // 3. Re-enforce block if user somehow lingered in a blocked app
    val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
    val screenOn = pm.isInteractive

    // Refresh foreground package from rootInActiveWindow if available & non-transient
    if (screenOn) {
      val rootPkg = try { rootInActiveWindow?.packageName?.toString() } catch (_: Exception) { null }
      if (!rootPkg.isNullOrEmpty() && !isTransientSystemPkg(rootPkg)) {
        currentForegroundPkg = rootPkg
      }
    }

    if (screenOn && currentForegroundPkg.isNotEmpty() && currentForegroundPkg != packageName) {
      if (penaltyEndMs > now && penaltyBlockedPackages.contains(currentForegroundPkg)) {
        miniPlayer.hide(immediate = true)
        redirectToHadaf("mobile://penalty", now)
        return
      }
      if (sessionEndMs > now && blockedPackages.contains(currentForegroundPkg)) {
        miniPlayer.hide(immediate = true)
        redirectToHadaf("mobile://(tabs)/focus", now)
        return
      }
    }

    // 4. Continuous DoomScore Engine (Point 6):
    //    - Increases ONLY while screen is ON and user is continuously using a social media app (+1 pt/min)
    //    - Decreases when user is NOT using a social media app (-0.5 pt/min)
    val inSocialApp = screenOn && isDoomscrollApp(currentForegroundPkg) && penaltyEndMs <= now

    if (inSocialApp) {
      doomScoreFloat = min(100f, doomScoreFloat + (1f / 60f))
      val scoreInt = doomScoreFloat.roundToInt()

      if (scoreInt > doomTarget) {
        if (!warningActive) {
          startOneMinuteQuitWarning(now)
        } else if (now >= warningDeadlineMs) {
          // User failed to quit social media within 1 minute -> Activate escalating Penalty!
          triggerDoomScorePenalty(now)
          return
        }
      } else if (warningActive) {
        warningActive = false
        warningDeadlineMs = 0L
      }

      val warnSecsLeft = if (warningActive) max(0, ((warningDeadlineMs - now + 500L) / 1000L).toInt()) else 0
      miniPlayer.showOrUpdate(scoreInt, doomTarget, warnSecsLeft)
    } else {
      // User is off social media (or screen is off) -> hide mini-player, cancel warning, decay DoomScore
      miniPlayer.hide()
      if (warningActive) {
        warningActive = false
        warningDeadlineMs = 0L
      }
      if (doomScoreFloat > 0f) {
        // Asymmetric decay: decreases slower than increasing (-0.4 pt/min vs +1.0 pt/min)
        // so short breaks don't wipe DoomScore, while real 30-60m breaks steadily recover it.
        doomScoreFloat = max(0f, doomScoreFloat - (0.4f / 60f))
      }
    }

    if (now - lastDoomPersistMs >= 5000L) {
      persistDoomScore()
      lastDoomPersistMs = now
    }
  }

  private fun startOneMinuteQuitWarning(now: Long) {
    warningActive = true
    warningDeadlineMs = now + 60_000L

    val strikes = prefs.getInt(AppBlockerModule.KEY_DOOM_STRIKES, 0)
    // 1st & 2nd offense: 1 hour; 3rd+ offense: 3 hours
    warningPenaltyHours = if (strikes >= 2) 3 else 1

    // Vibrate phone 3 times!
    vibrateThreeTimes()

    val hrsText = if (warningPenaltyHours == 1) "1 hour" else "$warningPenaltyHours hours"
    postAlertNotification(
      notifId = 996,
      title = "⚠️ Quit Now — 1 Min Left!",
      body = "DoomScore target exceeded! Close this app within 60 seconds or Social Media & Browsers will be locked for $hrsText."
    )
  }

  private fun triggerDoomScorePenalty(now: Long) {
    warningActive = false
    warningDeadlineMs = 0L
    miniPlayer.hide()

    val strikes = prefs.getInt(AppBlockerModule.KEY_DOOM_STRIKES, 0)
    val durationMins = if (strikes >= 2) 180 else 60
    val nextStrikes = strikes + 1
    val endMs = now + durationMins * 60_000L
    val penaltyPkgs = ALL_SOCIAL_PACKAGES + ALL_BROWSER_PACKAGES

    val hrsText = if (durationMins >= 180) "3 hours" else "1 hour"
    val reason = "DoomScore exceeded ($hrsText lock · Strike #$nextStrikes)"

    prefs.edit()
      .putBoolean(AppBlockerModule.KEY_PENALTY_ACTIVE, true)
      .putLong(AppBlockerModule.KEY_PENALTY_END, endMs)
      .putStringSet(AppBlockerModule.KEY_PENALTY_BLOCKED, HashSet(penaltyPkgs))
      .putInt(AppBlockerModule.KEY_PENALTY_DURATION_MINS, durationMins)
      .putString(AppBlockerModule.KEY_PENALTY_REASON, reason)
      .putString(AppBlockerModule.KEY_PENALTY_TITLE, "PENALTY")
      .putInt(AppBlockerModule.KEY_DOOM_STRIKES, nextStrikes)
      .commit()

    penaltyBlockedPackages = penaltyPkgs
    penaltyEndMs = endMs

    HadafNotificationListenerService.instance?.purgeBlockedNotifications()

    postAlertNotification(
      notifId = 997,
      title = "PENALTY ACTIVE ($hrsText)",
      body = "Social Media & Browsers are locked for $hrsText. Serve your penalty timer in Hadaf."
    )
    redirectToHadaf("mobile://penalty", now)
  }

  private fun onPenaltyExpired() {
    penaltyBlockedPackages = emptySet()
    penaltyEndMs = 0L
    prefs.edit()
      .putBoolean(AppBlockerModule.KEY_PENALTY_ACTIVE, false)
      .remove(AppBlockerModule.KEY_PENALTY_BLOCKED)
      .putLong(AppBlockerModule.KEY_PENALTY_END, 0L)
      .commit()

    try {
      val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      mgr.cancel(997)
      mgr.cancel(999)
    } catch (_: Exception) {}

    postAlertNotification(
      notifId = 995,
      title = "Penalty Complete",
      body = "Your penalty timer has ended. Apps are unlocked — stay disciplined!"
    )
  }

  private fun onSessionExpiredInBackground() {
    val wasActive = prefs.getBoolean(AppBlockerModule.KEY_ACTIVE, false)
    blockedPackages = emptySet()
    sessionEndMs = 0L

    prefs.edit()
      .putBoolean(AppBlockerModule.KEY_ACTIVE, false)
      .remove(AppBlockerModule.KEY_BLOCKED)
      .putLong(AppBlockerModule.KEY_SESSION_END, 0L)
      .putBoolean(AppBlockerModule.KEY_PENDING_COMPLETED, wasActive)
      .commit()

    // Dismiss the sticky countdown notification immediately
    try {
      val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      mgr.cancel(999)
    } catch (_: Exception) {}

    if (wasActive) {
      // Ring completion alarm + notification even if Hadaf was removed from recents!
      postAlertNotification(
        notifId = 1001,
        title = "Focus Session Complete ⏰",
        body = "Your focus session is over and apps are unlocked! Open Hadaf to log your win."
      )
      playAlarmChime()
    }
  }

  // ── Smooth Cold-Start-Safe Redirect (never spams or freezes Expo Router!) ──

  private fun redirectToHadaf(deepLinkUri: String, now: Long) {
    // 1.5s cooldown prevents repeated re-launches while Hadaf is cold-starting from Recents kill
    if (now - lastRedirectMs < 1500L) return
    lastRedirectMs = now

    try {
      val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
                Intent.FLAG_ACTIVITY_SINGLE_TOP
      }
      if (launchIntent != null) {
        startActivity(launchIntent)
        return
      }
    } catch (_: Exception) {}

    try {
      val uriIntent = Intent(Intent.ACTION_VIEW, Uri.parse(deepLinkUri)).apply {
        setPackage(packageName)
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or
                Intent.FLAG_ACTIVITY_SINGLE_TOP
      }
      startActivity(uriIntent)
    } catch (_: Exception) {}
  }

  private fun updatePinnedTimerNotification(isPenalty: Boolean, remSecs: Int, endMs: Long) {
    try {
      val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val channelId = "hadaf_live_timer_channel_v3"
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val ch = NotificationChannel(channelId, "Hadaf Live Timer", NotificationManager.IMPORTANCE_LOW).apply {
          description = "Persistent countdown timer for Focus, Goal, and Penalty sessions"
          setShowBadge(false)
          setSound(null, null)
          enableVibration(false)
          lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
        }
        mgr.createNotificationChannel(ch)
      }

      val hrs = remSecs / 3600
      val mins = (remSecs % 3600) / 60
      val secs = remSecs % 60
      val clockStr = if (hrs > 0) {
        String.format("%02d:%02d:%02d", hrs, mins, secs)
      } else {
        String.format("%02d:%02d", mins, secs)
      }
      val endClockStr = java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault()).format(java.util.Date(endMs))
      val titleStr = if (isPenalty) "PENALTY · $clockStr" else clockStr
      val bodyStr = if (isPenalty) "Apps locked until $endClockStr" else "Focus active · Ends at $endClockStr"

      val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP
      }
      val pi = PendingIntent.getActivity(this, 999, launchIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

      val notif = NotificationCompat.Builder(this, channelId)
        .setSmallIcon(AppBlockerModule.getStatusBarSmallIcon(this))
        .setLargeIcon(AppBlockerModule.getHourglassBitmap())
        .setColor(if (isPenalty) 0xFF0A0A0A.toInt() else 0xFF5B5CEB.toInt())
        .setContentTitle(titleStr)
        .setContentText(bodyStr)
        .setPriority(NotificationCompat.PRIORITY_DEFAULT)
        .setCategory(NotificationCompat.CATEGORY_PROGRESS)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setOngoing(true)
        .setAutoCancel(false)
        .setShowWhen(false)
        .setOnlyAlertOnce(true)
        .setSound(null)
        .setDefaults(0)
        .setContentIntent(pi)
        .build()

      // Enforce non-clearable ongoing flags so sliding it away cannot dismiss it
      notif.flags = notif.flags or android.app.Notification.FLAG_NO_CLEAR or android.app.Notification.FLAG_ONGOING_EVENT
      mgr.notify(999, notif)
    } catch (_: Exception) {}
  }

  // ── Session & Penalty State Sync ──────────────────────────────────────────

  fun onSessionStarted(packages: Set<String>, endMs: Long) {
    blockedPackages = HashSet(packages)
    sessionEndMs = endMs
    HadafNotificationListenerService.instance?.purgeBlockedNotifications()
  }

  fun onSessionStopped() {
    blockedPackages = emptySet()
    sessionEndMs = 0L
    prefs.edit()
      .putBoolean(AppBlockerModule.KEY_ACTIVE, false)
      .remove(AppBlockerModule.KEY_BLOCKED)
      .putLong(AppBlockerModule.KEY_SESSION_END, 0L)
      .commit()
  }

  fun onPenaltyStarted(packages: Set<String>, endMs: Long) {
    penaltyBlockedPackages = HashSet(packages)
    penaltyEndMs = endMs
    warningActive = false
    warningDeadlineMs = 0L
    miniPlayer.hide()
    HadafNotificationListenerService.instance?.purgeBlockedNotifications()
  }

  fun updateDoomTarget(target: Int) {
    doomTarget = target.coerceIn(10, 90)
  }

  fun syncStateFromPrefs() {
    val now = System.currentTimeMillis()
    doomTarget = prefs.getInt(AppBlockerModule.KEY_DOOM_TARGET, 60).coerceIn(10, 90)

    val prefActive = prefs.getBoolean(AppBlockerModule.KEY_ACTIVE, false)
    val prefEnd = prefs.getLong(AppBlockerModule.KEY_SESSION_END, 0L)
    if (prefActive && prefEnd > 0L) {
      sessionEndMs = prefEnd
      val storedSet = prefs.getStringSet(AppBlockerModule.KEY_BLOCKED, emptySet())
      if (!storedSet.isNullOrEmpty()) {
        blockedPackages = HashSet(storedSet)
      }
    } else {
      sessionEndMs = 0L
      blockedPackages = emptySet()
    }

    val penActive = prefs.getBoolean(AppBlockerModule.KEY_PENALTY_ACTIVE, false)
    val penEnd = prefs.getLong(AppBlockerModule.KEY_PENALTY_END, 0L)
    if (penActive && penEnd > 0L) {
      penaltyEndMs = penEnd
      val storedPen = prefs.getStringSet(AppBlockerModule.KEY_PENALTY_BLOCKED, emptySet())
      if (!storedPen.isNullOrEmpty()) {
        penaltyBlockedPackages = HashSet(storedPen)
      }
    } else {
      penaltyEndMs = 0L
      penaltyBlockedPackages = emptySet()
    }
  }

  private fun restoreDoomScoreWithOfflineDecay() {
    val saved = prefs.getFloat(AppBlockerModule.KEY_DOOM_SCORE, 0f)
    val lastTick = prefs.getLong(AppBlockerModule.KEY_DOOM_LAST_TICK, 0L)
    val now = System.currentTimeMillis()
    if (lastTick > 0L && now > lastTick) {
      val elapsedMins = ((now - lastTick) / 60_000f).coerceAtMost(240f)
      doomScoreFloat = max(0f, saved - elapsedMins * 0.4f)
    } else {
      doomScoreFloat = saved.coerceIn(0f, 100f)
    }
    lastDoomPersistMs = now
  }

  private fun persistDoomScore() {
    prefs.edit()
      .putFloat(AppBlockerModule.KEY_DOOM_SCORE, doomScoreFloat)
      .putLong(AppBlockerModule.KEY_DOOM_LAST_TICK, System.currentTimeMillis())
      .apply()
  }

  private fun isDoomscrollApp(pkg: String): Boolean {
    if (pkg.isEmpty()) return false
    if (DOOMSCROLL_SOCIAL_PACKAGES.contains(pkg)) return true
    val lower = pkg.lowercase()
    return lower.contains("instagram") ||
      lower.contains("snapchat") ||
      lower.contains("youtube") ||
      lower.contains("tiktok") ||
      lower.contains("musically") ||
      lower.contains("reddit") ||
      lower.contains("twitter") ||
      lower.contains("facebook.katana")
  }

  private fun isTransientSystemPkg(pkg: String): Boolean {
    val lower = pkg.lowercase()
    return lower == "android" ||
      lower == "com.android.systemui" ||
      lower.contains("inputmethod") ||
      lower.contains("honeyboard") ||
      lower.contains("gboard") ||
      lower.contains("swiftkey") ||
      lower.contains("permissioncontroller") ||
      lower.contains("google.android.gms") ||
      lower.contains("miui.securitycenter") ||
      lower.contains("samsung.android.incallui")
  }

  private fun vibrateThreeTimes() {
    try {
      val pattern = longArrayOf(0, 350, 200, 350, 200, 350)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
        vm.defaultVibrator.vibrate(VibrationEffect.createWaveform(pattern, -1))
      } else {
        @Suppress("DEPRECATION")
        val v = getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          v.vibrate(VibrationEffect.createWaveform(pattern, -1))
        } else {
          @Suppress("DEPRECATION")
          v.vibrate(pattern, -1)
        }
      }
    } catch (_: Exception) {}
  }

  private fun playAlarmChime() {
    try {
      val alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
        ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
      val ringtone = RingtoneManager.getRingtone(this, alarmUri)
      if (ringtone != null) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
          ringtone.audioAttributes = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
        }
        ringtone.play()
        mainHandler.postDelayed({
          try { if (ringtone.isPlaying) ringtone.stop() } catch (_: Exception) {}
        }, 6000L)
      }
    } catch (_: Exception) {}
  }

  private fun postAlertNotification(notifId: Int, title: String, body: String) {
    try {
      val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val channelId = "hadaf_penalty_alerts_v1"
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val ch = NotificationChannel(channelId, "Hadaf Alerts & Penalties", NotificationManager.IMPORTANCE_HIGH).apply {
          enableVibration(true)
          vibrationPattern = longArrayOf(0, 350, 200, 350, 200, 350)
          lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
        }
        mgr.createNotificationChannel(ch)
      }
      val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      }
      val pi = PendingIntent.getActivity(this, notifId, launchIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      val notif = NotificationCompat.Builder(this, channelId)
        .setSmallIcon(AppBlockerModule.getStatusBarSmallIcon(this))
        .setContentTitle(title)
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setPriority(NotificationCompat.PRIORITY_MAX)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setAutoCancel(true)
        .setContentIntent(pi)
        .build()
      mgr.notify(notifId, notif)
    } catch (_: Exception) {}
  }

  private fun isInScheduledWindow(pkg: String, now: Long): Boolean {
    try {
      val raw = prefs.getString(AppBlockerModule.KEY_SCHEDULED, null)
      if (raw.isNullOrEmpty()) return false
      val windows = JSONArray(raw)
      for (i in 0 until windows.length()) {
        val window = windows.optJSONObject(i) ?: continue
        val start = window.optLong("start", 0L)
        val end = window.optLong("end", 0L)
        if (now < start || now >= end) continue
        val pkgs = window.optJSONArray("pkgs") ?: continue
        for (j in 0 until pkgs.length()) {
          if (pkgs.optString(j) == pkg) return true
        }
      }
    } catch (_: Exception) {}
    return false
  }
}
